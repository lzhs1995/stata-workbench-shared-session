"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { rcTransparent } = require("./stata_probe_shell_core");
const disk = require("./disk_admission_core");

const STATA_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/;
// Only a transport sanity check. Stata, not JavaScript's Unicode categories,
// decides whether a non-ASCII name is valid before restoration changes data.
const STATA_MACRO_WIRE_NAME = /^[A-Za-z_\P{ASCII}][A-Za-z0-9_\P{ASCII}]{0,31}$/u;

function globalRestoreLines(file) {
  const preflight = [];
  const restore = [];
  const seen = new Set();
  const bytes = fs.readFileSync(file);
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new Error("invalid checkpoint global encoding");
  }
  for (const row of text.split(/\r?\n/)) {
    if (!row) continue;
    const fields = row.split("\t");
    const [name, encoded] = fields;
    if (fields.length !== 2 || !STATA_MACRO_WIRE_NAME.test(name) || seen.has(name) ||
        Buffer.from(encoded, "base64").toString("base64") !== encoded) {
      throw new Error("invalid checkpoint global record");
    }
    seen.add(name);
    // Decode only inside Mata. Macro contents must never become Stata source,
    // and one expression per record survives the visible selection transport.
    const encodedName = Buffer.from(name, "utf8").toString("base64");
    preflight.push(
      `mata: st_local("__codex_global_valid", strofreal(st_isname(base64decode("${encodedName}"))))`,
      "if `__codex_global_valid' != 1 exit 459"
    );
    restore.push(`mata: st_global(base64decode("${encodedName}"), base64decode("${encoded}"))`);
  }
  return { preflight, restore };
}

function safeStataPath(value, stataString) {
  const text = typeof stataString === "function"
    ? stataString(value)
    : String(value || "").replace(/\\/g, "/").replace(/"/g, '""');
  return text;
}

function readNames(file) {
  if (!file || !fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8")
    .split(/\r?\n/)
    .map((name) => name.trim())
    .filter((name) => STATA_NAME.test(name));
}

const DATASET_RECORD_MAX_BYTES = 16384;

function checkpointPaths(snapshot) {
  const stateDir = snapshot.stateDir || `${snapshot.path}.state`;
  return {
    stateDir,
    snapshotReadyPath: path.join(stateDir, "snapshot.ready"),
    datasetPath: path.join(stateDir, "dataset.tsv"),
    globalsPath: path.join(stateDir, "globals.b64.tsv"),
    estimatesPath: path.join(stateDir, "estimates.txt"),
    activePath: path.join(stateDir, "active.tsv"),
    activeModel: path.join(stateDir, "active.ster"),
    activeMask: path.join(stateDir, "active-sample.dta"),
    graphsPath: path.join(stateDir, "graphs.txt"),
    currentGraphPath: path.join(stateDir, "current_graph.txt"),
    defaultGraphObjectPath: path.join(stateDir, "default_graph_object.txt"),
    peakPath: path.join(stateDir, "disk_peak.txt"),
  };
}

function readBinaryFlag(file) {
  if (!file || !fs.existsSync(file)) return null;
  try {
    const value = fs.readFileSync(file, "utf8").trim();
    return value === "0" || value === "1" ? Number(value) : null;
  } catch {
    return null;
  }
}

function checkpointNonce(snapshot) {
  const value = snapshot && snapshot.checkpointNonce;
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value) ? value : null;
}

function readyBinding(ready) {
  if (!ready || !ready.nonce || !ready.kind) return null;
  return `${ready.nonce}\t${ready.kind}\t${ready.kind === "obs" ? String(ready.obs) : ""}`;
}

function snapshotReadyRecord(snapshot) {
  const nonce = checkpointNonce(snapshot);
  if (!nonce) return null;
  const readyPath = checkpointPaths(snapshot).snapshotReadyPath;
  try {
    const stat = fs.statSync(readyPath);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 128) return null;
    const text = fs.readFileSync(readyPath, "utf8");
    // "obs" (no variables, N>0) carries its observation count; nothing else does.
    const match = /^ready\t([0-9a-f]{32})\t(?:(data|empty)|obs\t([1-9][0-9]{0,14}))\r?\n?$/.exec(text);
    if (!match || match[1] !== nonce) return null;
    if (match[3] !== undefined) {
      const obs = Number(match[3]);
      if (!Number.isSafeInteger(obs)) return null;
      return { nonce: match[1], kind: "obs", obs, path: readyPath };
    }
    return { nonce: match[1], kind: match[2], path: readyPath };
  } catch {
    return null;
  }
}

function normalizePathForOwnCheck(value) {
  const raw = String(value || "").trim();
  if (!raw) return null;
  const unix = raw.replace(/\\/g, "/");
  const resolved = /^[A-Za-z]:\//.test(unix)
    ? unix.replace(/\/+$/, "")
    : path.resolve(unix).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" || process.platform === "darwin"
    ? resolved.toLowerCase()
    : resolved;
}

function tryRealpathForOwnCheck(value) {
  try {
    return normalizePathForOwnCheck(fs.realpathSync(String(value || "")));
  } catch {
    return null;
  }
}

function isSameOrInsideOwnPath(candidate, target, isDir) {
  const candidates = new Set([normalizePathForOwnCheck(candidate), tryRealpathForOwnCheck(candidate)].filter(Boolean));
  const targets = new Set([normalizePathForOwnCheck(target), tryRealpathForOwnCheck(target)].filter(Boolean));
  for (const a of candidates) {
    for (const b of targets) {
      if (a === b) return true;
      if (isDir && a.startsWith(b + "/")) return true;
    }
  }
  return false;
}

function isOwnCheckpointFilename(snapshot, candidate) {
  if (!candidate) return false;
  const paths = checkpointPaths(snapshot);
  return isSameOrInsideOwnPath(candidate, snapshot.path, false) ||
    isSameOrInsideOwnPath(candidate, paths.stateDir, true);
}

// Dataset identity (frame, c(filename), c(filedate), c(changed)) is captured
// alongside the dataset copy so Soft Stop restore never leaves c(filename)
// pointing at the temporary checkpoint .dta that cleanup() deletes.
function datasetRecord(snapshot) {
  try {
    const nonce = checkpointNonce(snapshot);
    const { stateDir, datasetPath } = checkpointPaths(snapshot);
    if (!fs.lstatSync(stateDir).isDirectory()) return null;
    const stat = fs.lstatSync(datasetPath);
    if (!nonce || !stat.isFile() || stat.size <= 0 || stat.size > DATASET_RECORD_MAX_BYTES) return null;
    const bytes = fs.readFileSync(datasetPath);
    const text = bytes.toString("utf8");
    if (!Buffer.from(text, "utf8").equals(bytes)) return null;
    const m = /^dataset-v1\t([0-9a-f]{32})\t([A-Za-z0-9+/]+=*)\t([A-Za-z0-9+/]*=*)\t([A-Za-z0-9+/]*=*)\t([01])\r?\n$/.exec(text);
    if (!m || m[0] !== text || m[1] !== nonce) return null;
    const [, , frame, filename, filedate, changedStr] = m;
    for (const field of [frame, filename, filedate]) {
      if (Buffer.from(field, "base64").toString("base64") !== field) return null;
    }
    const decodedFrame = Buffer.from(frame, "base64").toString("utf8");
    if (!decodedFrame) return null;
    const decodedFilename = Buffer.from(filename, "base64").toString("utf8");
    const decodedFiledate = Buffer.from(filedate, "base64").toString("utf8");
    if (isOwnCheckpointFilename(snapshot, decodedFilename)) return null;
    const identity = [snapshot.path, datasetPath].map((file) => {
      const st = fs.lstatSync(file, { bigint: true });
      if (!st.isFile() || st.size < 1n) throw new Error("missing dataset identity component");
      return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join("/");
    }).join("|");
    const binding = crypto.createHash("sha256").update(text).update(identity).digest("hex");
    if (snapshot.datasetBinding && snapshot.datasetBinding !== binding) return null;
    return {
      version: "dataset-v1",
      nonce,
      frame,
      filename,
      filedate,
      changed: Number(changedStr),
      decodedFrame,
      decodedFilename,
      decodedFiledate,
      path: datasetPath,
      binding,
      bytes: stat.size,
    };
  } catch {
    return null;
  }
}

// Active e() is independent of the registered inventory. Never splice untrusted
// model names into Stata code. The new record is required even for no active e().
function activeRecord(snapshot) {
  try {
    const nonce = checkpointNonce(snapshot);
    const { stateDir, activePath, activeModel, activeMask } = checkpointPaths(snapshot);
    if (!fs.lstatSync(stateDir).isDirectory()) return null;
    const stat = fs.lstatSync(activePath);
    if (!nonce || !stat.isFile() || stat.size > 512) return null;
    const text = fs.readFileSync(activePath, 'utf8');
    const m = /^active-v1\t([0-9a-f]{32})\t(none|cmd|user|unset)\t([A-Za-z0-9+/]+=*)\t(0|[1-9]\d{0,14})\t([A-Za-z0-9+/]*=*)\t([A-Za-z0-9+/]*=*)\r?\n$/.exec(text);
    if (!m || m[0] !== text || m[1] !== nonce) return null;
    const [, , who, frame, n, cmd, name] = m;
    for (const field of [frame,cmd,name]) {
      if (Buffer.from(field, 'base64').toString('base64') !== field) return null;
    }
    if ((who === 'none') !== !cmd || (!cmd && name)) return null;
    if (name && !readNames(checkpointPaths(snapshot).estimatesPath).some(n => Buffer.from(n).toString('base64') === name)) return null;
    const masked = who === 'cmd' || who === 'user';
    const files = [activePath];
    if (cmd) files.push(activeModel);
    if (masked) files.push(activeMask);
    const identity = [snapshot.path, ...files].map(file => {
      const st = fs.lstatSync(file, {bigint:true});
      if (!st.isFile() || st.size < 1n) throw new Error('missing active component');
      return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
    }).join('|');
    const binding = crypto.createHash('sha256').update(text).update(identity).digest('hex');
    if (snapshot.activeBinding && snapshot.activeBinding !== binding) return null;
    return {who, frame, n, cmd, name, masked, files, binding,
      bytes:files.reduce((sum,file)=>sum+fs.statSync(file).size,0)};
  } catch { return null; }
}

function activeCapture(snapshot, paths, q) {
  const nonce = checkpointNonce(snapshot);
  if (!nonce) throw new Error('missing active nonce');
  return [
    'local __wb_am_who none',
    'mata: st_local("__wb_am_frame64", base64encode(st_framecurrent()))',
    'mata: st_local("__wb_am_cmd64", base64encode(st_global("e(cmd)")))',
    'mata: st_local("__wb_am_name64", base64encode(st_global("e(_estimates_name)")))',
    'local __wb_am_n = strtrim(string(c(N), "%20.0f"))',
    'if "`__wb_am_cmd64\'" != "" {',
    '    quietly estimates esample',
    '    local __wb_am_who "`r(who)\'"',
    '    if "`__wb_am_who\'" == "zero\'d" local __wb_am_who unset',
    '    if !inlist("`__wb_am_who\'", "cmd", "user", "unset") error 459',
    '    quietly estimates save "' + q(paths.activeModel) + '", replace',
    '    if "`__wb_am_who\'" != "unset" {',
    '        quietly generate byte `__wb_am_bit\' = e(sample)',
    '        quietly assert inlist(`__wb_am_bit\',0,1)',
    '        frame put `__wb_am_bit\', into(`__wb_am_frame\')',
    '        frame `__wb_am_frame\': rename `__wb_am_bit\' wb_sample',
    '        frame `__wb_am_frame\': quietly save "' + q(paths.activeMask) + '", replace',
    '        frame drop `__wb_am_frame\'',
    '        drop `__wb_am_bit\'',
    '    }',
    '}',
    'file open `__wb_am_fh\' using "' + q(paths.activePath) + '", write text replace',
    'file write `__wb_am_fh\' "active-v1" _tab "' + nonce + '" _tab "`__wb_am_who\'" _tab "`__wb_am_frame64\'" _tab "`__wb_am_n\'" _tab "`__wb_am_cmd64\'" _tab "`__wb_am_name64\'" _n',
    'file close `__wb_am_fh\'',
  ];
}

function activePreflight(record, paths, q, datasetOnly) {
  const lines = [];
  if (record.masked && !datasetOnly) {
    lines.push("tempname __wb_am_frame", "frame create `__wb_am_frame'");
    // Selection restore accepts single-line commands. Retain the original
    // validation error across frame cleanup, before touching the live state.
    for (const command of [
      'quietly use "' + q(paths.activeMask) + '", clear',
      'confirm byte variable wb_sample, exact',
      'if c(k) != 1 | c(N) != ' + record.n + ' error 459',
      'quietly assert inlist(wb_sample,0,1)',
    ]) lines.push(
      "capture frame `__wb_am_frame': " + command,
      "local __wb_am_rc = _rc",
      "if `__wb_am_rc' capture frame drop `__wb_am_frame'",
      "if `__wb_am_rc' exit `__wb_am_rc'"
    );
  }
  return lines;
}

// No multiline blocks in restore (selection replay). The final activation must
// follow every named estimate, graph and discard. Never refit the user's model.
function activeRestore(record, paths, q) {
  if (!record.cmd) return ['ereturn clear'];
  const lines = [
    'if c(N) != ' + record.n + ' error 459',
    'quietly estimates use "' + q(paths.activeModel) + '"',
    'mata: assert(st_global("e(cmd)") == base64decode("' + record.cmd + '"))',
  ];
  if (record.masked) {
    lines.push('quietly estimates esample: if _frval(`__wb_am_frame\',wb_sample,_n) == 1, replace');
    // estimates_sample.ado marks all manual resets as user. Undo only the
    // provenance marker it just added when the original source was cmd.
    if (record.who === 'cmd') lines.push('mata: st_global("e(_estimates_sample)", "")');
    lines.push('quietly assert e(sample) == _frval(`__wb_am_frame\',wb_sample,_n)',
      'frame drop `__wb_am_frame\'');
  }
  // Reposting e(sample) on Stata 19.5 removes the active result name.
  if (record.name) lines.push('mata: st_global("e(_estimates_name)", base64decode("' + record.name + '"), "hidden")');
  const who = record.who === 'unset' ? "zero'd" : record.who;
  lines.push('quietly estimates esample',
    'if "`r(who)\'" != "' + who + '" error 459',
    'mata: assert(st_global("e(_estimates_name)") == base64decode("' + record.name + '"))');
  return lines;
}

function checkpointCode(snapshot, stataString) {
  const paths = checkpointPaths(snapshot);
  const q = (value) => safeStataPath(value, stataString);
  const body = [
    // Base64 encoding is an expression, not a Mata top-level assignment:
    // existing Mata externals (including identically named objects) stay intact.
    "tempname __codex_gbl_fh",
    `file open \`__codex_gbl_fh' using "${q(paths.globalsPath)}", write text replace`,
    "local __codex_names : all globals",
    "foreach __codex_name of local __codex_names {",
    '    mata: st_local("__codex_global_valid", strofreal(st_isname(st_local("__codex_name"))))',
    "    if `__codex_global_valid' != 1 exit 459",
    `    if substr("\`__codex_name'",1,2)=="S_" | substr("\`__codex_name'",1,1)=="_" | substr("\`__codex_name'",1,3)=="mcp" | substr("\`__codex_name'",1,2)=="T_" | regexm("\`__codex_name'","^F[0-9]+$") continue`,
    '    mata: st_local("__codex_encoded", base64encode(st_global(st_local("__codex_name"))))',
    `    file write \`__codex_gbl_fh' "\`__codex_name'" _tab "\`__codex_encoded'" _n`,
    "}",
    "file close `__codex_gbl_fh'",
    ...activeCapture(snapshot, paths, q),
    // est_expand enumerates only registered estimates without the display
    // command's temporary activation of every model.
    "quietly est_expand _all",
    'local __codex_estimates `"`r(names)\'"\'',
    "tempname __codex_efh",
    `file open \`__codex_efh\' using "${q(paths.estimatesPath)}", write text replace`,
    "foreach __codex_name of local __codex_estimates {",
    "    quietly estimates restore `__codex_name'",
    `    quietly estimates save "${q(paths.stateDir)}/estimate_\`__codex_name\'.ster", replace`,
    "    file write `__codex_efh' \"`__codex_name'\" _n",
    "}",
    "file close `__codex_efh'",
    "capture quietly classutil describe Graph",
    "local __codex_had_graph_obj = (_rc == 0)",
    "tempname __codex_dfh",
    `file open \`__codex_dfh' using "${q(paths.defaultGraphObjectPath)}", write text replace`,
    "file write `__codex_dfh' \"`__codex_had_graph_obj'\" _n",
    "file close `__codex_dfh'",
    "quietly graph dir, memory",
    'local __codex_graphs `"`r(list)\'"\'',
    'local __codex_current_graph ""',
    "capture local __codex_current_graph = c(curgraph)",
    "tempname __codex_gfh __codex_cfh",
    `file open \`__codex_gfh\' using "${q(paths.graphsPath)}", write text replace`,
    `file open \`__codex_cfh\' using "${q(paths.currentGraphPath)}", write text replace`,
    "file write `__codex_cfh' \"`__codex_current_graph'\" _n",
    "file close `__codex_cfh'",
    "foreach __codex_name of local __codex_graphs {",
    `    quietly graph save \`__codex_name\' "${q(paths.stateDir)}/graph_\`__codex_name\'.gph", replace`,
    "    file write `__codex_gfh' \"`__codex_name'\" _n",
    "}",
    "file close `__codex_gfh'",
  ];
  const code = [
    // Keep holds, body-to-cleanup transitions and cleanup uninterruptible.
    // Only the expensive body below temporarily re-enables Break.
    "nobreak {",
    "tempname __codex_cp_r __codex_cp_e",
    "tempvar __codex_cp_esample",
    "tempname __wb_am_fh __wb_am_frame",
    "tempvar __wb_am_bit",
    "local __codex_cp_changed = c(changed)",
    // Locals belong to this checkpoint DO, never to Mata's external namespace.
    'mata: st_local("__codex_cp_snames", invtokens(st_dir("s()", "macro", "*")\'))',
    "local __codex_cp_si = 0",
    "foreach __codex_cp_sname of local __codex_cp_snames {",
    "    local ++__codex_cp_si",
    '    mata: st_local("__codex_cp_s" + st_local("__codex_cp_si"), st_global("s(" + st_local("__codex_cp_sname") + ")"))',
    "}",
    'mata: st_local("__codex_cp_estcleanup", st_global("estimates_save_cleanup"))',
    "_return hold `__codex_cp_r'",
    "local __codex_cp_eheld = 0",
    "capture noisily {",
    // A bare ereturn post can leave e(b) with no e(cmd). Test before hold:
    // neither the named registry nor estimates save can represent that state.
    '    mata: st_local("__wb_no_model", strofreal(st_global("e(cmd)")=="" & (rows(st_dir("e()","macro","*"))+rows(st_dir("e()","numscalar","*"))+rows(st_dir("e()","matrix","*")))>0))',
    "    if `__wb_no_model' == 1 error 459",
    // The sample holder is in the original frame. atomicCheckpointCode takes
    // its dataset snapshot BEFORE this block and never clears that frame.
    "    _estimates hold `__codex_cp_e', copy restore nullok varname(`__codex_cp_esample')",
    "    local __codex_cp_eheld = 1",
    "    break {",
    ...body.map((line) => `        ${line}`),
    "    }",
    "}",
    "local __codex_cp_rc = _rc",
    // Release transient sample objects on Break before restoring held state.
    "capture file close `__wb_am_fh'",
    "capture frame drop `__wb_am_frame'",
    "capture confirm variable `__wb_am_bit', exact",
    "if _rc == 0 capture drop `__wb_am_bit'",
    "local __codex_cp_e_rc = 0",
    "    if `__codex_cp_eheld' {",
    "        capture _estimates unhold `__codex_cp_e'",
    "        local __codex_cp_e_rc = _rc",
    "    }",
    '    capture mata: st_global("estimates_save_cleanup", st_local("__codex_cp_estcleanup"))',
    "    local __codex_cp_g_rc = _rc",
    "    capture noisily {",
    "        sreturn clear",
    "        local __codex_cp_si = 0",
    "        foreach __codex_cp_sname of local __codex_cp_snames {",
    "            local ++__codex_cp_si",
    '            mata: st_global("s(" + st_local("__codex_cp_sname") + ")", st_local("__codex_cp_s" + st_local("__codex_cp_si")))',
    "        }",
    "    }",
    "    local __codex_cp_s_rc = _rc",
    "    local __codex_cp_d_rc = 0",
    "    if `__codex_cp_e_rc' == 0 {",
    '        capture mata: st_updata(strtoreal(st_local("__codex_cp_changed")))',
    "        local __codex_cp_d_rc = _rc",
    "    }",
    "    capture _return restore `__codex_cp_r'",
    "    local __codex_cp_r_rc = _rc",
    "}",
    "if `__codex_cp_e_rc' != 0 exit `__codex_cp_e_rc'",
    "if `__codex_cp_g_rc' != 0 exit `__codex_cp_g_rc'",
    "if `__codex_cp_s_rc' != 0 exit `__codex_cp_s_rc'",
    "if `__codex_cp_d_rc' != 0 exit `__codex_cp_d_rc'",
    "if `__codex_cp_r_rc' != 0 exit `__codex_cp_r_rc'",
    "if `__codex_cp_rc' != 0 exit `__codex_cp_rc'",
    'display as text "___CODEX_CHECKPOINT_DONE___"',
    "",
  ].join("\n");
  // v0.2.2 A2: the next user run sees the rc the previous one left.
  return rcTransparent(code);
}

function snapshotCode(snapshot, stataString) {
  const paths = checkpointPaths(snapshot);
  const nonce = checkpointNonce(snapshot);
  if (!nonce) throw new Error("checkpoint nonce missing or malformed");
  const q = (value) => safeStataPath(value, stataString);
  const code = [
    // Saving in a copied frame leaves the caller's data, preserve stack,
    // active frame, and e(sample) alone, including a zero-variable dataset.
    "nobreak {",
    "tempname __codex_snap_frame __codex_snap_r __codex_sfh",
    "_return hold `__codex_snap_r'",
    'local __codex_snapshot_kind "data"',
    "capture noisily break {",
    '    mata: st_local("__wb_ds_frame64", base64encode(st_framecurrent()))',
    '    mata: st_local("__wb_ds_fn64", base64encode(st_global("c(filename)")))',
    '    mata: st_local("__wb_ds_fd64", base64encode(st_global("c(filedate)")))',
    "    local __wb_ds_changed = (c(changed) != 0)",
    "    frame copy `c(frame)' `__codex_snap_frame'",
    // save needs one variable. k=0 N=0 gets one placeholder observation;
    // k=0 N>0 keeps its N rows (set obs cannot shrink: r(198)) and records N
    // so restore can rebuild exactly N observations and no variables.
    // Two plain ifs instead of if/else: block replay has lost braces before.
    "    if c(k) == 0 & c(N) == 0 {",
    "        frame `__codex_snap_frame': quietly set obs 1",
    "        frame `__codex_snap_frame': generate byte __codex_empty_state = .",
    '        local __codex_snapshot_kind "empty"',
    "    }",
    "    if c(k) == 0 & c(N) > 0 {",
    '        local __codex_snapshot_obs = strtrim(string(c(N), "%20.0f"))',
    "        frame `__codex_snap_frame': generate byte __codex_empty_state = .",
    '        local __codex_snapshot_kind "obs"',
    "    }",
    `    frame \`__codex_snap_frame': quietly save "${q(snapshot.path)}", replace`,
    "}",
    "local __codex_snapshot_rc = _rc",
    "capture frame drop `__codex_snap_frame'",
    "local __codex_snap_drop_rc = _rc",
    "local __codex_snap_ready_rc = 0",
    // Publish dataset.tsv before snapshot.ready so a write failure never publishes ready.
    // File commands remain inside the r() guard, including failed writes.
    "if `__codex_snapshot_rc' == 0 & `__codex_snap_drop_rc' == 0 {",
    "    capture noisily {",
    `        file open \`__codex_sfh' using "${q(paths.datasetPath)}", write text replace`,
    `        file write \`__codex_sfh' "dataset-v1" _tab "${nonce}" _tab "\`__wb_ds_frame64'" _tab "\`__wb_ds_fn64'" _tab "\`__wb_ds_fd64'" _tab "\`__wb_ds_changed'" _n`,
    "        file close `__codex_sfh'",
    `        file open \`__codex_sfh' using "${q(paths.snapshotReadyPath)}", write text replace`,
    `        file write \`__codex_sfh' "ready" _tab "${nonce}" _tab "\`__codex_snapshot_kind'"`,
    `        if "\`__codex_snapshot_kind'" == "obs" file write \`__codex_sfh' _tab "\`__codex_snapshot_obs'"`,
    "        file write `__codex_sfh' _n",
    "        file close `__codex_sfh'",
    "    }",
    "    local __codex_snap_ready_rc = _rc",
    "    capture file close `__codex_sfh'",
    "}",
    "capture _return restore `__codex_snap_r'",
    "local __codex_snap_r_rc = _rc",
    "}",
    "if `__codex_snapshot_rc' != 0 exit `__codex_snapshot_rc'",
    "if `__codex_snap_drop_rc' != 0 exit `__codex_snap_drop_rc'",
    "if `__codex_snap_r_rc' != 0 exit `__codex_snap_r_rc'",
    "if `__codex_snap_ready_rc' != 0 exit `__codex_snap_ready_rc'",
    "",
  ].join("\n");
  return rcTransparent(code);
}

// v0.2.2 D0 peak gate. Runs first in the atomic checkpoint, bounds every byte
// the checkpoint is about to write, and lets it write only when that bound is
// below the budget Node computed from two free-space samples. It writes one
// record, `peak <nonce> <bytes|unknown> <go>`, and leaves _rc and r() as the
// user run left them. Calibrated on StataNow 19.5 MP macOS
// (lead-20261208/v022-d0-restore-throughput-20261210):
// - data: N x c(width) covers the observations (c(width) is the aligned
//   in-memory width, at least the file width), and memory's r(data_strl_u)
//   covers the strL blocks (2,000,000 obs, 200,000 strLs: .dta 119,293,290
//   bytes against 56,000,000 + 77,288,895). With unchanged data the source
//   file size is a lower bound too.
// - estimates: r(stata_sr_a) plus 64 KB per stored estimate (two 402-coefficient
//   .ster files, 1,499,630 bytes, against 1,992,189).
// - value labels and characteristics: twice r(data_etc_u) (7,316,604 in memory
//   for about 8.4 MB in the file).
// - graphs: twice each serset's N x width plus 64 KB per graph (2,000,000
//   points: 32,005,302 bytes).
// memory's r() values are hidden results; when they are missing the bound
// is unknown and nothing is written.
const PEAK_BYTES_PER_ARTIFACT = 65536;
const PEAK_BYTES_PER_GLOBAL = 256;
const SERSET_SCAN_GAP = 2000;
const SERSET_SCAN_MAX = 100000;

function peakGateCode(snapshot, stataString, budgetBytes) {
  const paths = checkpointPaths(snapshot);
  const nonce = checkpointNonce(snapshot);
  if (!nonce) throw new Error("checkpoint nonce missing or malformed");
  if (!Number.isSafeInteger(budgetBytes) || budgetBytes <= 0) throw new Error("peak gate needs a positive byte budget");
  const q = (value) => safeStataPath(value, stataString);
  const peak = "scalar(`__wb_dk_peak')";
  const add = (term) => `scalar \`__wb_dk_peak' = ${peak} + ${term}`;
  const code = [
    "nobreak {",
    "tempname __wb_dk_r __wb_dk_fh __wb_dk_peak __wb_dk_orig __wb_dk_frame",
    "_return hold `__wb_dk_r'",
    "local __wb_disk_go = 0",
    "capture noisily {",
    "    quietly memory",
    "    scalar `__wb_dk_peak' = r(stata_sr_a)",
    `    scalar \`__wb_dk_peak' = scalar(\`__wb_dk_peak') + ${65536 + DATASET_RECORD_MAX_BYTES}`,
    "    if \"`e(cmd)'\" != \"\" scalar `__wb_dk_peak' = scalar(`__wb_dk_peak') + r(stata_sr_a) + c(N) + 1114112",
    "    mata: st_local(\"__wb_dk_frames\", invtokens(st_framedir()'))",
    "    foreach __wb_dk_f of local __wb_dk_frames {",
    "        frame `__wb_dk_f' {",
    "            quietly memory",
    "            scalar `__wb_dk_orig' = max(c(N)*c(width), max(c(N), 1)) + 2048*c(k) + 1048576 + r(data_strl_u) + 2*r(data_etc_u)",
    "            if c(changed) == 0 {",
    '                mata: st_local("__wb_dk_fn", st_global("c(filename)"))',
    '                mata: st_local("__wb_dk_hasfn", strofreal(strlen(st_global("c(filename)")) > 0))',
    "                if `__wb_dk_hasfn' {",
    '                    mata: st_local("__wb_dk_isurl", strofreal(regexm(st_global("c(filename)"), "^[A-Za-z][A-Za-z0-9+.-]*://")))',
    "                    if `__wb_dk_isurl' error 601",
    // Normalize backslashes in Mata for drive, rooted and UNC paths.
    '                    mata: st_local("__wb_dk_isabs", strofreal(regexm(subinstr(st_local("__wb_dk_fn"),char(92),"/"), "^(/|[A-Za-z]:/)")))',
    '                    capture file open `__wb_dk_fh\' using `"`macval(__wb_dk_fn)\'"\', read binary',
    "                    local __wb_dk_open_rc = _rc",
    "                    if `__wb_dk_open_rc' == 0 {",
    "                        capture noisily {",
    "                            file seek `__wb_dk_fh' eof",
    "                            file seek `__wb_dk_fh' query",
    "                            if scalar(`__wb_dk_orig') < . scalar `__wb_dk_orig' = max(scalar(`__wb_dk_orig'), r(loc) + 1048576)",
    "                        }",
    "                        local __wb_dk_seek_rc = _rc",
    "                        capture file close `__wb_dk_fh'",
    "                        local __wb_dk_close_rc = _rc",
    "                        if `__wb_dk_seek_rc' error `__wb_dk_seek_rc'",
    "                        if `__wb_dk_close_rc' error `__wb_dk_close_rc'",
    "                    }",
    "                    else if `__wb_dk_open_rc' != 601 | `__wb_dk_isabs' error `__wb_dk_open_rc'",
    "                }",
    "            }",
    "            scalar `__wb_dk_peak' = scalar(`__wb_dk_peak') + scalar(`__wb_dk_orig')",
    "        }",
    "    }",
    "    local __wb_dk_names : all globals",
    "    foreach __wb_dk_name of local __wb_dk_names {",
    `        mata: st_numscalar(st_local("__wb_dk_peak"), st_numscalar(st_local("__wb_dk_peak")) + 2*strlen(st_global(st_local("__wb_dk_name"))) + ${PEAK_BYTES_PER_GLOBAL})`,
    "    }",
    "    quietly est_expand _all",
    "    local __wb_dk_n : word count `r(names)'",
    `    ${add(`${PEAK_BYTES_PER_ARTIFACT}*\`__wb_dk_n'`)}`,
    "    quietly graph dir, memory",
    "    local __wb_dk_n : word count `r(list)'",
    // Serset ids are reused lowest first but have holes after graph drop:
    // scan to the last id found (or the current one) plus a gap, and give up
    // (unknown) past the cap. StataNow 19.5 holds at most 2000 sersets (the
    // 2001st is r(1001) "too many sersets"), so ids 0-1999 are always covered
    // (calibration s8: 2000 graphs, 1999 dropped, the one left at id 1999).
    // Each serset is loaded into a scratch frame, so string marker labels
    // count at their real width.
    "    if `__wb_dk_n' > 0 {",
    `        ${add(`${PEAK_BYTES_PER_ARTIFACT}*\`__wb_dk_n'`)}`,
    "        local __wb_dk_cur = -1",
    "        capture serset",
    "        if _rc == 0 & r(id) < . local __wb_dk_cur = r(id)",
    "        local __wb_dk_i = 0",
    "        local __wb_dk_last = `__wb_dk_cur'",
    "        frame create `__wb_dk_frame'",
    `        while \`__wb_dk_i' <= \`__wb_dk_last' + ${SERSET_SCAN_GAP} & \`__wb_dk_i' <= ${SERSET_SCAN_MAX} {`,
    "            capture serset set `__wb_dk_i'",
    "            if _rc == 0 {",
    "                frame `__wb_dk_frame': quietly serset use, clear",
    `                frame \`__wb_dk_frame': ${add("2*c(N)*c(width)")}`,
    "                if `__wb_dk_i' > `__wb_dk_last' local __wb_dk_last = `__wb_dk_i'",
    "            }",
    "            local ++__wb_dk_i",
    "        }",
    "        frame drop `__wb_dk_frame'",
    `        if \`__wb_dk_i' <= \`__wb_dk_last' + ${SERSET_SCAN_GAP} scalar \`__wb_dk_peak' = .`,
    "        if `__wb_dk_cur' >= 0 capture serset set `__wb_dk_cur'",
    "    }",
    "}",
    "local __wb_dk_rc = _rc",
    // Bound simultaneous replacement copies, including saved estimates and graphs.
    "scalar `__wb_dk_peak' = 2*scalar(`__wb_dk_peak')",
    "capture file close `__wb_dk_fh'",
    "capture frame drop `__wb_dk_frame'",
    "local __wb_dk_known = (`__wb_dk_rc' == 0 & " + peak + " < .)",
    `if \`__wb_dk_known' & ${peak} < ${budgetBytes} local __wb_disk_go = 1`,
    "capture noisily {",
    `    file open \`__wb_dk_fh' using "${q(paths.peakPath)}", write text replace`,
    `    file write \`__wb_dk_fh' "peak" _tab "${nonce}" _tab`,
    `    if \`__wb_dk_known' file write \`__wb_dk_fh' %21.0f (${peak})`,
    "    if !`__wb_dk_known' file write `__wb_dk_fh' \"unknown\"",
    "    file write `__wb_dk_fh' _tab \"`__wb_disk_go'\" _n",
    "    file close `__wb_dk_fh'",
    "}",
    // Without the record Node cannot tell a gated skip from a lost one.
    "if _rc != 0 local __wb_disk_go = 0",
    "capture _return restore `__wb_dk_r'",
    "local __wb_dk_r_rc = _rc",
    "}",
    "if `__wb_dk_r_rc' != 0 exit `__wb_dk_r_rc'",
    "",
  ].join("\n");
  return rcTransparent(code);
}

const PEAK_RECORD = /^peak\t([0-9a-f]{32})\t *(?:([0-9]{1,21})|unknown)\t([01])\r?\n?$/;

function peakRecord(snapshot) {
  const nonce = checkpointNonce(snapshot);
  if (!nonce) return null;
  try {
    const file = checkpointPaths(snapshot).peakPath;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size <= 0 || stat.size > 128) return null;
    const match = PEAK_RECORD.exec(fs.readFileSync(file, "utf8"));
    if (!match || match[1] !== nonce) return null;
    const parsed = match[2] === undefined ? null : Number(match[2]);
    const peakBytes = Number.isSafeInteger(parsed) ? parsed : null;
    return { peakBytes, go: peakBytes !== null && match[3] === "1" };
  } catch {
    return null;
  }
}

// options.budgetBytes: the D0 write budget. Without it the checkpoint is
// unconditional, as before D0.
function atomicCheckpointCode(snapshot, stataString, options = {}) {
  const code = snapshotCode(snapshot, stataString) + checkpointCode(snapshot, stataString);
  if (options.budgetBytes === undefined) return code;
  return peakGateCode(snapshot, stataString, options.budgetBytes) + "if `__wb_disk_go' == 1 {\n" + code + "}\n";
}

function initializeCheckpoint(snapshot, options = {}) {
  const paths = checkpointPaths(snapshot);
  if (options.cleanStart) {
    if (fs.existsSync(snapshot.path)) fs.unlinkSync(snapshot.path);
    if (fs.existsSync(paths.stateDir)) fs.rmSync(paths.stateDir, { recursive: true, force: true });
  }
  Object.assign(snapshot, paths, {
    checkpointNonce: typeof options.checkpointNonce === "string"
      ? options.checkpointNonce
      : ((!options.cleanStart && checkpointNonce(snapshot)) ||
        crypto.randomBytes(16).toString("hex")),
    activeBinding: null, activePresent: false, activeBytes: 0,
    readyBinding: options.cleanStart ? null : (snapshot.readyBinding || null),
    datasetBinding: options.cleanStart ? null : (snapshot.datasetBinding || null),
    stateComplete: false,
    stateError: null,
    sourceMode: snapshot.sourceMode || options.sourceMode || null,
  });
  fs.mkdirSync(paths.stateDir, { recursive: true });
  return paths;
}

function finalizeCheckpoint(snapshot, result) {
  const paths = checkpointPaths(snapshot);
  const ready = snapshotReadyRecord(snapshot);
  const dataset = datasetRecord(snapshot);
  const active = activeRecord(snapshot);
  const estimates = readNames(paths.estimatesPath);
  const graphs = readNames(paths.graphsPath);
  const globals = fs.existsSync(paths.globalsPath)
    ? fs.readFileSync(paths.globalsPath, "utf8").split(/\r?\n/).filter(Boolean)
    : [];
  const defaultGraphObjectPreexisting = readBinaryFlag(paths.defaultGraphObjectPath);
  const ok = result?.success !== false && !result?.error && Number(result?.rc || 0) === 0;
  const readyKey = readyBinding(ready);
  const readyConsistent = Boolean(ready && (!snapshot.readyBinding || snapshot.readyBinding === readyKey));
  const frameConsistent = Boolean(dataset && active && dataset.frame === active.frame);
  const complete = ok && readyConsistent && !!dataset && !!active && frameConsistent &&
    fs.existsSync(paths.globalsPath) &&
    fs.existsSync(paths.estimatesPath) && fs.existsSync(paths.graphsPath) &&
    defaultGraphObjectPreexisting !== null;
  Object.assign(snapshot, {
    readyBinding: snapshot.readyBinding || readyKey,
    datasetBinding: snapshot.datasetBinding || dataset?.binding || null,
    activeBinding: active?.binding || null,
    activePresent: Boolean(active?.cmd),
    activeBytes: active?.bytes || 0,
    stateComplete: complete,
    stateError: complete
      ? null
      : (ok
        ? (!readyConsistent
          ? "atomic checkpoint state incomplete (missing or drifted snapshot ready record)"
          : (!dataset
            ? "atomic checkpoint state incomplete (missing or invalid dataset identity record)"
            : (!active
              ? "atomic checkpoint state incomplete (missing or invalid active estimate record)"
              : (!frameConsistent
                ? "atomic checkpoint state incomplete (dataset/active frame mismatch)"
                : "atomic checkpoint state incomplete"))))
        : (result?.error?.message || result?.error || result?.stderr || "checkpoint command failed")),
    defaultGraphObjectPreexisting: defaultGraphObjectPreexisting === null
      ? null
      : defaultGraphObjectPreexisting === 1,
    globalCount: globals.length,
    estimateCount: estimates.length,
    graphCount: graphs.length,
    checkpointLogPath: result?.logPath || null,
  });
  return snapshot;
}

// D0: the gate record decides whether a checkpoint is coming. While the
// checkpoint is still writing, its measured peak is reserved on the volume.
function settleDiskGate(snapshot, mayReserve) {
  const pending = snapshot && snapshot.diskPending;
  if (!pending) return null;
  const record = peakRecord(snapshot);
  if (!record) return null;
  snapshot.diskPending = null;
  const decision = disk.decide({ samples: pending.samples, reservedBytes: pending.reservedBytes,
    peak: record.peakBytes, route: pending.route, userAction: pending.userAction });
  if (record.go && decision.checkpoint !== "write") throw new Error("checkpoint exceeds reserved disk budget");
  if (record.go) {
    // Stata wrote against the same budget, so the decision agrees; the
    // checkpoint on disk is what counts either way.
    const { status, reason, warning, ...written } = decision;
    snapshot.disk = { ...written, dispatch: true, checkpoint: "write" };
    if (mayReserve && snapshot.diskReservation && record.peakBytes !== null) {
      // The full budget was reserved before dispatch. Keep it if shrinking fails.
      try { disk.updateReservation(snapshot.diskReservation, record.peakBytes); } catch { /* still reserved */ }
    }
  } else {
    if (decision.checkpoint === "write") throw new Error("checkpoint disk decision inconsistent");
    snapshot.disk = decision;
  }
  snapshot.checkpoint = snapshot.disk.checkpoint;
  return record;
}

// D0 second sample, right before the checkpoint writes. Returns the write
// budget for the peak gate and the same inputs for fallback re-admission.
function diskBudget(snapshot, admission) {
  if (!admission) return {};
  const pending = {
    route: admission.route,
    userAction: admission.userAction,
    volume: admission.volume,
    samples: Array.isArray(admission.samples) ? admission.samples.slice() : [],
    reservedBytes: admission.reservedBytes,
    reservationDir: admission.reservationDir,
    processAlive: admission.processAlive,
  };
  if (admission.decision && admission.decision.checkpoint === "write") {
    pending.samples.push(disk.sampleAvailableBytes(path.dirname(snapshot.path), admission));
    const proposed = disk.writeBudgetBytes(pending.samples, 0);
    if (Number.isSafeInteger(proposed) && proposed > 0) {
      // Publish an upper bound first. Every concurrent writer must now count
      // this claim, even while Stata is still measuring its own checkpoint.
      try {
        snapshot.diskReservation = disk.reserve(pending.volume, proposed, pending);
        if (!snapshot.diskReservation) throw new Error("checkpoint reservation unavailable");
        const others = disk.reservedBytes(pending.volume, { ...pending, excludeReservation: snapshot.diskReservation });
        pending.reservedBytes = others === null || admission.reservedBytes === null ? null : Math.max(others, admission.reservedBytes);
        const budget = disk.writeBudgetBytes(pending.samples, pending.reservedBytes);
        if (Number.isSafeInteger(budget) && budget > 0) {
          disk.updateReservation(snapshot.diskReservation, budget);
          snapshot.diskPending = pending;
          return { budgetBytes: budget, pending };
        }
      } catch { pending.reservedBytes = null; }
      disk.release(snapshot.diskReservation);
      snapshot.diskReservation = null;
    }
  }
  // Low already: nothing goes to Stata, and 0 is the peak's lower bound.
  snapshot.disk = {
    ...disk.decide({ samples: pending.samples, reservedBytes: pending.reservedBytes, peak: 0,
      route: pending.route, userAction: pending.userAction }),
    peakMeasured: false,
  };
  snapshot.checkpoint = snapshot.disk.checkpoint;
  return { skip: true, pending };
}

function waitForSnapshot(snapshot, workPromise, options = {}) {
  const pollMs = Number.isFinite(options.pollMs) ? Math.max(1, options.pollMs) : 20;
  let workSettled = false;
  let workError = null;
  Promise.resolve(workPromise).then(
    () => { workSettled = true; },
    (error) => { workSettled = true; workError = error; }
  );
  return new Promise((resolve, reject) => {
    const poll = () => {
      try {
        if (isSnapshotReady(snapshot)) {
          const stat = fs.statSync(snapshot.path);
          const ready = snapshotReadyRecord(snapshot);
          const dataset = datasetRecord(snapshot);
          if (!ready || !dataset) throw new Error("checkpoint dataset identity missing");
          settleDiskGate(snapshot, !workSettled);
          if (snapshot.diskPending) throw new Error("checkpoint disk decision missing");
          Object.assign(snapshot, {
            bytes: stat.size,
            at: new Date().toISOString(),
            provisional: false,
            snapshotKind: ready.kind,
            readyBinding: snapshot.readyBinding || readyBinding(ready),
            datasetBinding: snapshot.datasetBinding || dataset.binding,
          });
          if (snapshot.disk) snapshot.checkpoint = "write";
          resolve(snapshot);
          return;
        }
        // The D0 gate decided not to write: no snapshot is coming.
        const gate = settleDiskGate(snapshot, !workSettled);
        if (gate && !gate.go) {
          resolve(snapshot);
          return;
        }
      } catch (error) {
        reject(error);
        return;
      }
      if (workSettled) {
        reject(workError || new Error("atomic checkpoint completed without a restore-capable snapshot"));
        return;
      }
      setTimeout(poll, pollMs);
    };
    poll();
  });
}

function trackTransport(snapshot, promise, metadata = {}) {
  if (!snapshot || (typeof snapshot !== "object" && typeof snapshot !== "function")) {
    throw new Error("transport tracking requires a snapshot object");
  }
  const runId = metadata.runId == null
    ? (snapshot.runId == null ? null : String(snapshot.runId))
    : String(metadata.runId);
  const generation = Number(snapshot._transportGeneration || 0) + 1;
  const transportPromise = Promise.resolve(promise);
  Object.assign(snapshot, {
    _transportGeneration: generation,
    transportRunId: runId,
    transportSource: metadata.sourceMode || metadata.source || snapshot.sourceMode || null,
    transportPromiseAttached: true,
    transportPromiseSettled: false,
    transportPromiseOutcome: null,
    transportSettlementAt: null,
    transportPromiseError: null,
  });
  transportPromise.then(
    () => {
      if (snapshot._transportGeneration !== generation) return;
      Object.assign(snapshot, {
        transportPromiseSettled: true,
        transportPromiseOutcome: "fulfilled",
        transportSettlementAt: new Date().toISOString(),
        transportPromiseError: null,
      });
    },
    (error) => {
      if (snapshot._transportGeneration !== generation) return;
      Object.assign(snapshot, {
        transportPromiseSettled: true,
        transportPromiseOutcome: "rejected",
        transportSettlementAt: new Date().toISOString(),
        transportPromiseError: String((error && error.message) || error || "transport rejected"),
      });
    }
  );
  return transportPromise;
}

function transportSummary(snapshot, client, taskId) {
  const runId = snapshot && (snapshot.transportRunId ?? snapshot.runId);
  const runKey = runId == null ? null : String(runId);
  const taskKey = taskId == null || taskId === "" ? null : String(taskId);
  let trackedRun = null;
  if (client && taskKey && client._runsByTaskId instanceof Map) {
    trackedRun = client._runsByTaskId.get(taskKey) || null;
  }
  if (!trackedRun && client && client._activeRun) {
    const activeTaskId = client._activeRun.taskId ?? client._activeRun._taskDoneTaskId;
    if (taskKey && String(activeTaskId ?? "") === taskKey) trackedRun = client._activeRun;
  }
  const payload = trackedRun && trackedRun._taskDonePayload;
  const event = String((payload && payload.event) || "").toLowerCase();
  const status = String(
    (payload && (payload.status || payload.state || payload.result?.status)) || ""
  ).toLowerCase();
  const serverTaskTerminal = taskKey === null || Boolean(
    payload && (event === "task_done" ||
      ["done", "completed", "finished", "error", "failed", "cancelled", "canceled"]
        .includes(status))
  );
  const activeRunId = client && client._activeRun && client._activeRun._runId;
  const matchingActiveRunRemoved = !runKey || !client || !client._activeRun ||
    String(activeRunId ?? "") !== runKey;
  const cancellationSources = client && client._cancellationSourcesByRunId;
  const matchingCancellationSourceRemoved = !runKey ||
    (cancellationSources instanceof Map && !cancellationSources.has(runKey));
  const summary = {
    runId: runKey,
    taskId: taskKey,
    serverTaskRequired: taskKey !== null,
    serverTaskObserved: Boolean(payload),
    serverTaskTerminal,
    serverTaskStatus: status || event || null,
    transportPromiseAttached: snapshot?.transportPromiseAttached === true,
    transportPromiseSettled: snapshot?.transportPromiseSettled === true,
    transportPromiseOutcome: snapshot?.transportPromiseOutcome || null,
    transportSettlementAt: snapshot?.transportSettlementAt || null,
    transportPromiseError: snapshot?.transportPromiseError || null,
    clientInactive: Boolean(client && client._active === false),
    pendingZero: Boolean(client && Number(client._pending) === 0),
    matchingActiveRunRemoved,
    matchingCancellationSourceRemoved,
  };
  summary.safeForRestore = Boolean(
    summary.serverTaskTerminal &&
    summary.transportPromiseAttached &&
    summary.transportPromiseSettled &&
    summary.clientInactive &&
    summary.pendingZero &&
    summary.matchingActiveRunRemoved &&
    summary.matchingCancellationSourceRemoved
  );
  return summary;
}

function beginAtomic(options = {}) {
  const snapshot = options.snapshot;
  if (!snapshot || !snapshot.path || typeof options.runSelection !== "function") {
    throw new Error("atomic checkpoint requires snapshot.path and runSelection");
  }
  initializeCheckpoint(snapshot, { ...options, cleanStart: true });
  snapshot.fallbackDispatchCount = 0;
  const runId = `pre-run-full-state-${String(snapshot.runId || Date.now())}`;
  const budget = diskBudget(snapshot, options.disk);
  if (budget.skip) {
    const complete = Promise.resolve({ snapshot, result: null });
    trackTransport(snapshot, complete, { runId, sourceMode: options.sourceMode });
    return {
      runId,
      snapshot,
      snapshotReady: Promise.resolve(snapshot),
      complete,
      runSelection: options.runSelection,
      stataString: options.stataString,
      cwd: options.cwd,
      sourceMode: options.sourceMode,
      fallbackDispatchCount: 0,
    };
  }
  snapshot.atomicDispatchCount = Number(snapshot.atomicDispatchCount || 0) + 1;
  const workPromise = Promise.resolve().then(() => options.runSelection(
    atomicCheckpointCode(snapshot, options.stataString, { budgetBytes: budget.budgetBytes }),
    {
      normalizeResult: true,
      includeGraphs: false,
      cwd: options.cwd || undefined,
      runId,
    }
  ));
  trackTransport(snapshot, workPromise, { runId, sourceMode: options.sourceMode });
  workPromise.catch(() => {});
  const snapshotReady = waitForSnapshot(snapshot, workPromise, options);
  snapshotReady.catch(() => {});
  const complete = workPromise.then(
    (result) => {
      disk.release(snapshot.diskReservation);
      return { snapshot: finalizeCheckpoint(snapshot, result), result };
    },
    (error) => {
      disk.release(snapshot.diskReservation);
      snapshot.stateError = error?.message || String(error);
      throw error;
    }
  );
  complete.catch(() => {});
  return {
    runId,
    snapshot,
    snapshotReady,
    complete,
    diskAdmission: options.disk,
    runSelection: options.runSelection,
    stataString: options.stataString,
    cwd: options.cwd,
    sourceMode: options.sourceMode,
    fallbackDispatchCount: 0,
  };
}

async function completeAtomic(atomic, options = {}) {
  if (!atomic || !atomic.complete || !atomic.snapshot) {
    throw new Error("invalid atomic checkpoint handle");
  }
  const completed = await atomic.complete;
  settleDiskGate(completed.snapshot, false);
  if (completed.snapshot.diskPending) throw new Error("checkpoint disk decision missing");
  // D0 skipped the checkpoint on purpose; no fallback may write one.
  if (completed.snapshot.checkpoint === disk.SKIPPED_LOW_DISK) return completed.snapshot;
  if (completed.snapshot.stateComplete) return completed.snapshot;
  const fallback = typeof options.legacyRunSelection === "function"
    ? options.legacyRunSelection
    : (options.allowFallback === false ? null : atomic.runSelection);
  const snap = completed.snapshot;
  if (atomic.diskAdmission) {
    // The original transport has settled and released its budget. Re-admit
    // regardless of whether fallback enrichment is allowed, so low disk always
    // maps to 507/skip-low-disk and cleans up any incomplete snapshot files.
    const peak = snap.disk && snap.disk.peakBytes;
    const peakKnown = Number.isSafeInteger(peak) && peak >= 0;
    let admission;
    try {
      admission = disk.admit({ ...atomic.diskAdmission, sourceMode: snap.sourceMode, runId: snap.runId });
    } catch (error) {
      if (error && error.code === disk.REFUSED_NOT_DISPATCHED) {
        cleanup(snap);
        snap.diskReservation = null;
        snap.bytes = null;
        snap.checkpoint = disk.SKIPPED_LOW_DISK;
        // Admission failed on the first sample. The earlier successful
        // checkpoint budget cannot describe this refusal.
        const refusal = error.__codexPreRunTimeout;
        snap.disk = {
          ...disk.decide({ samples: [refusal.availableBytes], reservedBytes: refusal.reservedBytes,
            peak: peakKnown ? peak : null, route: atomic.diskAdmission.route }),
          peakMeasured: peakKnown,
        };
      }
      throw error;
    }
    const budget = diskBudget(snap, admission);
    // Reuse both samples and the larger peer reservation measured while
    // holding our claim. A third reading after release can hide a low point.
    const decision = disk.decide({ ...budget.pending, peak: peakKnown ? peak : null });
    snap.diskPending = null;
    if (budget.skip || decision.checkpoint !== "write") {
      disk.release(snap.diskReservation);
      snap.diskReservation = null;
      cleanup(snap);
      snap.bytes = null;
      if (decision.checkpoint === "write") throw new Error("checkpoint fallback missing disk reservation");
      snap.disk = { ...decision, peakMeasured: peakKnown };
      snap.checkpoint = disk.SKIPPED_LOW_DISK;
      if (!decision.dispatch) {
        throw disk.refusalError(decision, { runId: snap.runId, sourceMode: snap.sourceMode });
      }
      return snap;
    }
    snap.disk = { ...decision, peakMeasured: true };
    if (typeof fallback !== "function") {
      disk.release(snap.diskReservation);
      snap.diskReservation = null;
    }
  }
  if (typeof fallback === "function") {
    atomic.fallbackDispatchCount += 1;
    completed.snapshot.fallbackDispatchCount = atomic.fallbackDispatchCount;
    try {
      await enrich({
        snapshot: completed.snapshot,
        runSelection: fallback,
        stataString: options.stataString || atomic.stataString,
        cwd: options.cwd || atomic.cwd,
        sourceMode: options.sourceMode || atomic.sourceMode,
      });
    } finally {
      disk.release(snap.diskReservation);
      snap.diskReservation = null;
    }
  }
  if (!completed.snapshot.stateComplete) {
    completed.snapshot.checkpoint = "failed";
    throw new Error(completed.snapshot.stateError || "atomic checkpoint state incomplete");
  }
  return completed.snapshot;
}

async function enrich(options = {}) {
  const snapshot = options.snapshot;
  if (!snapshot || !snapshot.path || typeof options.runSelection !== "function") {
    return snapshot;
  }
  const paths = initializeCheckpoint(snapshot, options);
  try {
    const result = await options.runSelection(
      checkpointCode(snapshot, options.stataString),
      {
        normalizeResult: true,
        includeGraphs: false,
        cwd: options.cwd || undefined,
        runId: `pre-run-full-state-${String(snapshot.runId || Date.now())}`,
      }
    );
    finalizeCheckpoint(snapshot, result);
  } catch (error) {
    snapshot.stateError = error?.message || String(error);
  }
  return snapshot;
}

function restoreCode(snapshot, stataString, options = {}) {
  if (!snapshot?.path) return "";
  if (snapshot.checkpoint === "failed" || (snapshot.stateComplete === false && Boolean(snapshot.stateError))) return REFUSED_RESTORE_CODE;
  const paths = checkpointPaths(snapshot);
  const q = (value) => safeStataPath(value, stataString);
  const ready = snapshotReadyRecord(snapshot);
  if (!ready) return "";
  if (snapshot.readyBinding && readyBinding(ready) !== snapshot.readyBinding) return REFUSED_RESTORE_CODE;
  if (snapshot.stateComplete === true && !snapshot.readyBinding) return REFUSED_RESTORE_CODE;
  const dataset = datasetRecord(snapshot);
  if (!dataset) return REFUSED_RESTORE_CODE;
  if (snapshot.datasetBinding && dataset.binding !== snapshot.datasetBinding) return REFUSED_RESTORE_CODE;
  if (snapshot.stateComplete === true && !snapshot.datasetBinding) return REFUSED_RESTORE_CODE;
  const active = activeRecord(snapshot);
  if (!active || active.frame !== dataset.frame) return REFUSED_RESTORE_CODE;
  const defaultGraphObjectPreexisting = readBinaryFlag(paths.defaultGraphObjectPath);
  if (defaultGraphObjectPreexisting === null) return REFUSED_RESTORE_CODE;
  // datasetOnly：升级路径（L2）专用的降级恢复。只做数据集 + 全局，
  // 跳过 estimates/graphs 的逐条重建 —— 那是 PF-4 里真正耗时的部分。
  const datasetOnly = options && options.datasetOnly === true;
  const estimateNames = readNames(paths.estimatesPath);
  const graphNames = readNames(paths.graphsPath);
  let globalLines;
  try {
    globalLines = globalRestoreLines(paths.globalsPath);
  } catch {
    // Validate even degraded restores before emitting clear/use/discard.
    return REFUSED_RESTORE_CODE;
  }
  if (!datasetOnly) {
    // Do not reset live state unless every declared saved component remains
    // available. A missing file is not an empty inventory or a successful restore.
    const required = [paths.globalsPath, paths.estimatesPath, paths.graphsPath,
      paths.currentGraphPath,
      ...estimateNames.map((name) => path.join(paths.stateDir, `estimate_${name}.ster`)),
      ...graphNames.map((name) => path.join(paths.stateDir, `graph_${name}.gph`))];
    if (required.some((file) => !fs.existsSync(file) || !fs.statSync(file).isFile())) {
      return REFUSED_RESTORE_CODE;
    }
  }
  const lines = [
    ...globalLines.preflight,
    // Reject a changed frame before discard can clear another frame's estimates.
    `mata: assert(st_framecurrent() == base64decode("${active.frame}"))`,
    `mata: st_local("__wb_ds_fn", base64decode("${dataset.filename}"))`,
    `mata: st_local("__wb_ds_fd", base64decode("${dataset.filedate}"))`,
  ];
  lines.push(...activePreflight(active, paths, q, datasetOnly));
  // R16J116: a drained cancellation in native graphics left a broken axis/view
  // class cache (Super invalid member variable identifier). Dropping graph names
  // cannot reset that cache. Stata's supported discard resets it, but also clears
  // estimates/graphs, so run it once BEFORE reconstructing all saved components.
  // Running discard after use deletes the saved _est_* sample columns.
  // Never apply it to dataset-only recovery or an unsaved user .Graph instance.
  if (!datasetOnly && (defaultGraphObjectPreexisting === 0 || graphNames.includes("Graph"))) {
    lines.push("discard");
  }
  lines.push(
    ready.kind === "data"
      ? `use "${q(snapshot.path)}", clear`
      : "clear"
  );
  // No variables but N observations: the saved file only holds a placeholder
  // column, so rebuild the exact N instead of loading it.
  if (ready.kind === "obs") lines.push(`set obs ${ready.obs}`);
  // Immediately detach the temporary checkpoint path from c(filename) and mark
  // c(changed)=1 during restoration so an interrupted restore never leaves a
  // clean c(changed)==0 pointer to a checkpoint file that cleanup() deletes.
  lines.push(
    `mata: st_local("__wb_ds_fn", base64decode("${dataset.filename}"))`,
    `mata: st_local("__wb_ds_fd", base64decode("${dataset.filedate}"))`,
    "global S_FN : copy local __wb_ds_fn",
    "global S_FNDATE : copy local __wb_ds_fd",
    "mata: st_updata(1)"
  );
  lines.push("local __codex_restore_rc = 0");
  // estimates use clears estimates_use_cleanup. Restore globals after the final load.
  // An interrupted unnamed graph can leave a non-graph top-level `.Graph`
  // object behind. Remove it only when the checkpoint proves it did not exist
  // before the payload; a preexisting user object must remain untouched.
  if (defaultGraphObjectPreexisting === 0) {
    lines.push(
      "capture quietly classutil describe Graph",
      "local __codex_graph_object_rc = _rc",
      "if `__codex_graph_object_rc' == 0 capture quietly classutil drop .Graph",
      "if `__codex_graph_object_rc' == 0 local __codex_restore_rc = _rc"
    );
  }
  if (!datasetOnly) {
    for (const name of estimateNames) {
      const file = path.join(paths.stateDir, `estimate_${name}.ster`);
      if (!fs.existsSync(file)) continue;
      lines.push(
        `capture quietly estimates use "${q(file)}"`,
        "local __codex_step_rc = _rc",
        // A .ster retains user provenance, even though it does not store the mask.
        'mata: st_local("__wb_user_mask", strofreal(st_global("e(_estimates_sample)")=="user"))',
        // Recover the saved sample before estimates store replaces the _est_ column.
        `capture confirm byte variable _est_${name}, exact`,
        "local __wb_had_mask = (_rc == 0)",
        `if \`__codex_step_rc' == 0 & \`__wb_had_mask' capture quietly estimates esample: if _est_${name} == 1, replace`,
        "if `__codex_step_rc' == 0 & `__wb_had_mask' local __codex_step_rc = _rc",
        `if \`__codex_step_rc' == 0 & \`__wb_had_mask' & !\`__wb_user_mask' mata: st_global("e(_estimates_sample)", "")`,
        // Keep the original use error, or the store error when use succeeded.
        // Independent lines also survive the visible selection transport's
        // Stata block replay (which lost closing braces in R16J113).
        `if \`__codex_step_rc' == 0 capture estimates store ${name}`,
        "if `__codex_step_rc' == 0 local __codex_step_rc = _rc",
        "if `__codex_restore_rc' == 0 & `__codex_step_rc' != 0 local __codex_restore_rc = `__codex_step_rc'"
      );
    }
    for (const name of graphNames) {
      const file = path.join(paths.stateDir, `graph_${name}.gph`);
      if (!fs.existsSync(file)) continue;
      // A stale class object is only an obstacle if the authoritative graph
      // restore below also fails.  Some valid named graphs make classutil
      // return r(198) even though graph use, replace succeeds.
      lines.push(
        `capture quietly graph drop ${name}`,
        `capture quietly classutil describe ${name}`,
        `if !_rc capture quietly classutil drop .${name}`,
        `capture quietly graph use "${q(file)}", name(${name}, replace)`,
        "local __codex_step_rc = _rc",
        "if `__codex_restore_rc' == 0 & `__codex_step_rc' != 0 local __codex_restore_rc = `__codex_step_rc'"
      );
    }
    if (fs.existsSync(paths.currentGraphPath)) {
      const current = fs.readFileSync(paths.currentGraphPath, "utf8").trim();
      if (STATA_NAME.test(current)) {
        lines.push(
          `capture quietly graph display ${current}`,
          "local __codex_step_rc = _rc",
          "if `__codex_restore_rc' == 0 & `__codex_step_rc' != 0 local __codex_restore_rc = `__codex_step_rc'"
        );
      }
    }
  }
  lines.push(
    "if `__codex_restore_rc' != 0 exit `__codex_restore_rc'",
    ...(datasetOnly ? [] : activeRestore(active, paths, q)),
    ...globalLines.restore,
    `mata: assert(st_framecurrent() == base64decode("${dataset.frame}"))`,
    `mata: st_local("__wb_ds_fn", base64decode("${dataset.filename}"))`,
    `mata: st_local("__wb_ds_fd", base64decode("${dataset.filedate}"))`,
    "global S_FN : copy local __wb_ds_fn",
    "global S_FNDATE : copy local __wb_ds_fd",
    `mata: st_updata(${dataset.changed})`,
    `mata: assert(st_global("c(filename)") == base64decode("${dataset.filename}"))`,
    `mata: assert(st_global("c(filedate)") == base64decode("${dataset.filedate}"))`,
    `if c(changed) != ${dataset.changed} exit 459`,
    'display as text "___CODEX_CHECKPOINT_RESTORED___"',
    ""
  );
  return lines.join("\n");
}

/** L2 降级恢复的工作量证据：跳过了多少条 estimates/graphs 重建。 */
// restoreCode() answers "exit 459\n" (or "") when the checkpoint cannot be
// restored as a whole, e.g. a Stop that broke the checkpoint's graph-save loop
// left graphs.txt cut off mid-name (FULL45 S40, rc.7.44). Sending that
// sentinel to Stata only fails: embedded Stata answers a top-level exit with
// "--Break-- r(1)", and soft Stop recorded continuity-lost.
const REFUSED_RESTORE_CODE = "exit 459\n";

// What soft Stop does with a pre-run checkpoint. `payloadAdmitted` is the
// snapshot's flag at Stop entry: false only when the run registered the
// snapshot and had not passed its last pre-run Stop fence. Soft Stop advances
// the reset generation before its first await, so such a run can no longer
// dispatch its payload, and Stata state is the pre-run state (every pre-run
// command keeps its holds and cleanup under nobreak). Anything else
// (true, missing) means the payload may have run.
function restorePlan(code, payloadAdmitted) {
  const refused = code === REFUSED_RESTORE_CODE || !String(code || "").trim();
  if (!refused) return { dispatch: true };
  if (payloadAdmitted === false) {
    return {
      dispatch: false,
      restore: {
        ok: true,
        skipped: "pre-run checkpoint incomplete; payload not dispatched",
      },
    };
  }
  return {
    dispatch: false,
    restore: {
      ok: false,
      error: "pre-run checkpoint incomplete; restore refused without dispatch",
    },
  };
}

function restoreDowngradeSummary(snapshot) {
  if (!snapshot?.path) return null;
  const paths = checkpointPaths(snapshot);
  const active = activeRecord(snapshot);
  let estimates = 0;
  let graphs = 0;
  try {
    estimates = readNames(paths.estimatesPath).length;
  } catch { /* 清单不可读时按 0 计，不得因此让恢复路径抛错 */ }
  try {
    graphs = readNames(paths.graphsPath).length;
  } catch { /* 同上 */ }
  return {
    mode: "dataset-only",
    activeEstimateSkipped: !!active?.cmd || snapshot.activePresent === true,
    activeRecordMissing: !active,
    skippedEstimates: estimates + (active?.cmd && !active.name ? 1 : 0),
    skippedGraphs: graphs,
    datasetRestored: true,
    globalsRestored: fs.existsSync(paths.globalsPath),
  };
}

function isRestoreCapable(snapshot) {
  if (!snapshot || typeof snapshot.path !== "string" || !snapshot.path) return false;
  try {
    const stat = fs.statSync(snapshot.path);
    return stat.isFile() && stat.size >= 512;
  } catch {
    return false;
  }
}

// Distinguish an absent pre-run snapshot from a registered checkpoint whose
// dataset file disappeared (or became unreadable) before Stop.  The latter is
// a continuity loss: reporting it as "no snapshot" would let the next request
// run on post-run data while claiming the session is ready.
function classifyRestoreSnapshot(snapshot) {
  if (!snapshot || typeof snapshot.path !== "string" || !snapshot.path) {
    return { kind: "none", ok: true, skipped: "no pre-run dataset snapshot" };
  }
  let readyRecord = null;
  try { readyRecord = snapshotReadyRecord(snapshot); } catch { readyRecord = null; }
  try {
    const stat = fs.statSync(snapshot.path);
    if (!stat.isFile() || stat.size < 512) throw new Error("dataset snapshot is not a readable file");
    fs.accessSync(snapshot.path, fs.constants.R_OK);
    return { kind: "present", ok: true, readyRecord };
  } catch (error) {
    if (readyRecord) {
      return {
        kind: "missing",
        ok: false,
        readyRecord,
        error: "pre-run dataset snapshot missing or unreadable",
        detail: error?.message || String(error),
      };
    }
    return { kind: "none", ok: true, skipped: "no ready pre-run dataset snapshot" };
  }
}

function isSnapshotReady(snapshot) {
  if (!isRestoreCapable(snapshot)) return false;
  return snapshotReadyRecord(snapshot) !== null && datasetRecord(snapshot) !== null;
}

function shouldCleanupAfterFailure(snapshot) {
  if (!snapshot) return true;
  try {
    return snapshot.stopOwned !== true;
  } catch {
    return false;
  }
}

function softStopReadiness(restore, hardReset) {
  try {
    if (restore && restore.ok === true) {
      // D0: the checkpoint was skipped for low disk and the run was told so.
      // Stop interrupted it; data in memory stays as the run left it.
      if (restore.checkpoint === disk.SKIPPED_LOW_DISK) {
        return {
          ready: true,
          readinessState: "ready",
          readinessReason: "soft-stop-no-checkpoint",
          lastClientError: null,
          recoveryClass: "INTERRUPTED_NOT_RESTORED",
          continuityLost: null,
        };
      }
      const degraded = restore.degraded;
      const skippedEstimates = Number(degraded && degraded.skippedEstimates);
      const skippedGraphs = Number(degraded && degraded.skippedGraphs);
      const estimatesLost = Number.isFinite(skippedEstimates) && skippedEstimates > 0
        ? skippedEstimates
        : 0;
      const graphsLost = Number.isFinite(skippedGraphs) && skippedGraphs > 0
        ? skippedGraphs
        : 0;
      const activeLost = degraded?.activeEstimateSkipped === true || degraded?.activeRecordMissing === true;
      if (estimatesLost > 0 || graphsLost > 0 || activeLost) {
        const detail = `dataset/globals restored, but ${estimatesLost} estimates and ${graphsLost} graphs were not restored` +
          (activeLost ? ". Active estimate state was not recovered." : "");
        return {
          ready: false,
          readinessState: "stale",
          readinessReason: "soft-stop-degraded-recovery",
          lastClientError: detail,
          recoveryClass: "RECOVERED_DEGRADED",
          continuityLost: {
            reason: "soft-stop-degraded-recovery",
            detail,
            ...(activeLost ? { activeEstimateSkipped: true } : {}),
            skippedEstimates: estimatesLost,
            skippedGraphs: graphsLost,
            datasetRestored: degraded.datasetRestored === true,
            globalsRestored: degraded.globalsRestored === true,
          },
        };
      }
      return {
        ready: true,
        readinessState: "ready",
        readinessReason: "soft-stop-complete",
        lastClientError: null,
        recoveryClass: "RECOVERED_FULL",
        continuityLost: null,
      };
    }

    const restoreError = String(
      (restore && (restore.error || restore.initialError)) || "dataset restore failed"
    );
    let finalReset = hardReset;
    if (hardReset && Object.prototype.hasOwnProperty.call(hardReset, "retry")) {
      finalReset = hardReset.retry;
    }
    if (finalReset && finalReset.ok === true && finalReset.trueReady === true) {
      const detail = `backend recovered, but the pre-run checkpoint was not restored: ${restoreError}`;
      return {
        ready: false,
        readinessState: "stale",
        readinessReason: "soft-stop-checkpoint-not-restored",
        lastClientError: detail,
        recoveryClass: "RECOVERY_FAILED",
        continuityLost: {
          reason: "soft-stop-checkpoint-not-restored",
          detail,
        },
      };
    }
    return {
      ready: false,
      readinessState: "stale",
      readinessReason: "soft-stop dataset restore failed",
      lastClientError: restoreError,
      recoveryClass: "RECOVERY_FAILED",
      continuityLost: {
        reason: "soft-stop-checkpoint-restore-failed",
        detail: restoreError,
      },
    };
  } catch (error) {
    const detail = String((error && error.message) || error || "unknown arbitration error");
    return {
      ready: false,
      readinessState: "stale",
      readinessReason: "soft-stop readiness arbitration failed",
      lastClientError: detail,
      recoveryClass: "RECOVERY_FAILED",
      continuityLost: {
        reason: "soft-stop-readiness-arbitration-failed",
        detail,
      },
    };
  }
}

// Windows：完整 restore 的逐条重建比 macOS 慢得多，图尤其慢。2026-10-31 integ
// smoke（job 405，160 estimates + 80 graphs）L1 在 45 s 天花板被切断
// （exthost「run_selection cancelled after 45018ms」），L2 只恢复数据集 + 全局，
// 丢掉全部 estimates/graphs。job 443 计数（mcp_stata_t8l4b220.log）：45 s 内
// 160/160 个 estimates use + store 与 16 个 graph use 完成，第 17 个（t8_gc_j）
// 被切。于是每个图至多 45/16 ≈ 2.8 s、每个 estimate 至多 0.28 s；完整 restore
// 约 45 + 64×(2.3–2.8) ≈ 190–225 s。
// win32 按类型计：30 s + 400 ms × estimates + 3000 ms × graphs，上限 300 s
// （job 405 → 334 s → 封顶 300 s，为实测估计的 1.3–1.6 倍）。成功的 restore 不会
// 因此变慢；挂住的 restore 照样在期限到时升级。macOS 与其他平台保持原公式
// （rc.7.44 S12 在 45 s 内完整恢复）。L1 的 RECOVERY guard 默认 60 s，win32 上
// 同步放宽到这个上限（execution_guard.js RECOVERY_LIMIT_MS_WIN32）。
const RESTORE_BASE_MS = 30000;
const RESTORE_MS_PER_ARTIFACT = 250;
const RESTORE_CEILING_MS = 45000;
const WIN32_RESTORE_MS_PER_ESTIMATE = 400;
const WIN32_RESTORE_MS_PER_GRAPH = 3000;
const WIN32_RESTORE_CEILING_MS = 300000;

// v0.2.2 D0：数据集字节项 bytes / writeSpeed × 1.5，加在上面的天花板之外。
// 天花板只管 estimates/graphs 的逐条重建；数据集大小不受它截断，否则 10 GB 的
// .dta 也只给 45 s。2026-12-10 macOS StataNow 19.5 MP 实测（lead-20261208/
// v022-d0-restore-throughput-20261210/d0_result.tsv，400,006,955 字节 ×3）：
// save 0.834–1.086 s（368–480 MB/s），use 0.055–0.097 s。写是慢的一侧，所以按
// 写速计。常量取 50 MB/s，约为实测最慢 save 的 1/7，给 Windows 实时扫描与
// 冷缓存留余量；Windows 实测前不放宽。
const CHECKPOINT_WRITE_BYTES_PER_SECOND = 50000000;
const RESTORE_BYTES_SLACK = 1.5;

function artifactRestoreTimeoutMs(snapshot, platform = process.platform) {
  const estimateCount = Number(snapshot && snapshot.estimateCount);
  const graphCount = Number(snapshot && snapshot.graphCount);
  const estimates = (Number.isFinite(estimateCount) && estimateCount > 0 ? estimateCount : 0) +
    (snapshot?.activePresent ? 1 : 0);
  const graphs = Number.isFinite(graphCount) && graphCount > 0 ? graphCount : 0;
  if (platform === "win32") {
    return Math.min(WIN32_RESTORE_CEILING_MS,
      RESTORE_BASE_MS + estimates * WIN32_RESTORE_MS_PER_ESTIMATE + graphs * WIN32_RESTORE_MS_PER_GRAPH);
  }
  return Math.min(RESTORE_CEILING_MS, RESTORE_BASE_MS + (estimates + graphs) * RESTORE_MS_PER_ARTIFACT);
}

function byteRestoreTimeoutMs(snapshot) {
  const bytes = Number(snapshot?.bytes || 0) + Number(snapshot?.activeBytes || 0);
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return Math.ceil(bytes / CHECKPOINT_WRITE_BYTES_PER_SECOND * 1000 * RESTORE_BYTES_SLACK);
}

function restoreTimeoutMs(snapshot, platform = process.platform) {
  return artifactRestoreTimeoutMs(snapshot, platform) + byteRestoreTimeoutMs(snapshot);
}

// ===================================================================
// 缺陷 PF-4：soft-stop 的失败升级阶梯期限**单调递减**
// -------------------------------------------------------------------
// 实测来源：FULL45 正式跑 BROAD-RC734-20260823_055413_530294，S12 step5。
//
//   L1 soft-stop restore      restoreTimeoutMs()，实测取到天花板 45000 ms → 超时
//   L2 hard-fallback restore  硬编码 30000 ms（内嵌 10000 ms reconnect）  → 必然也超时
//   L3 force-reset reconnect  硬编码 10000 ms（实测 durationMs=10002）    → 必然也超时
//
// 升级本应放宽期限。原实现越升越紧，于是「restore 在 L1 内做不完」按构造
// 保证后两级也做不完 —— 可预测的必然失败，不是偶发负载抖动。终态是
// status=recovery-required / trueReady=false，自愈报 transport-failed，不可自愈。
//
// 两条修法同时生效，缺一不可：
//   1. 期限单调不减：后级 restore ≥ 前级 restore（放宽系数 ESCALATION_SLACK），
//      reconnect 与 restore **分别计时**，reconnect 不得侵占 restore 预算。
//   2. 工作量单调递减：L2 只恢复数据集 + 全局（datasetOnly），不重建
//      estimates/graphs。慢的从来不是 160 KB 数据量，而是 artifacts>=60 条
//      estimates/graphs 的逐条重建（见 restoreCode 的 per-name 循环）。
//      「更多时间做更少的事」才是升级；降级恢复也要如实标注 degraded。
const ESCALATION_SLACK = 1.5;
// 重连下限。实测健康态 force-reset 重连耗时 7.49 s（phase1-bridge-recovery-20260823/
// 03_recovery_smoke.json），原 10000 只有 25% 余量，压测下实测 10002 ms 卡死。
const RECONNECT_FLOOR_MS = 15000;
const RECONNECT_DIVISOR = 3;
// force-reset 是通用路径，调用点拿不到 snapshot，只能取静态值；必须同时
// ≥ RECONNECT_FLOOR_MS 与最坏情况下 L2 的 reconnect 预算。
const FORCE_RESET_RECONNECT_MS = 30000;

function hardRestoreTimeoutMs(snapshot, platform = process.platform) {
  return Math.ceil(restoreTimeoutMs(snapshot, platform) * ESCALATION_SLACK);
}

// 重连与数据集大小无关，只跟有天花板的那一部分走；否则大数据集会把 L2
// reconnect 推过 L3 的静态值，破坏下面的单调判据。
function reconnectTimeoutMs(snapshot, platform = process.platform) {
  return Math.max(
    RECONNECT_FLOOR_MS,
    Math.ceil(artifactRestoreTimeoutMs(snapshot, platform) / RECONNECT_DIVISOR)
  );
}

// Windows：force reset 之后的 reconnect 就是一次冷启动（mcp-stata 先等 worker
// 至多 30 s，再握手），实测 connect 34.6–42.5 s（2026-10-30 stage 211343），
// 30 s 必然超时、落到 recovery-required。期限与冷启动 / warm-up 同源：
// 1000 × (max(180, STATA_SETUP_TIMEOUT) + 120)。成功的重连不会因此变慢。
// macOS 与其他平台保持 30 s 不变。
const SETUP_BUDGET_FLOOR_S = 180;
const SETUP_BUDGET_MARGIN_S = 120;

function setupBudgetMs(env = process.env) {
  let setupSeconds = SETUP_BUDGET_FLOOR_S;
  const configured = Number(env && env.STATA_SETUP_TIMEOUT);
  if (Number.isFinite(configured) && configured > setupSeconds) setupSeconds = configured;
  return 1000 * (setupSeconds + SETUP_BUDGET_MARGIN_S);
}

function forceResetReconnectTimeoutMs(platform = process.platform, env = process.env) {
  const base = Math.max(FORCE_RESET_RECONNECT_MS, RECONNECT_FLOOR_MS);
  return platform === "win32" ? Math.max(base, setupBudgetMs(env)) : base;
}

/** 阶梯全貌 + 单调性谓词。dist 与静态判据都从这里取值，避免两处各写一份。 */
function escalationLadder(snapshot, platform = process.platform, env = process.env) {
  const l1RestoreMs = restoreTimeoutMs(snapshot, platform);
  const l2ReconnectMs = reconnectTimeoutMs(snapshot, platform);
  const l2RestoreMs = hardRestoreTimeoutMs(snapshot, platform);
  const l3ReconnectMs = forceResetReconnectTimeoutMs(platform, env);
  return {
    l1RestoreMs,
    l2ReconnectMs,
    l2RestoreMs,
    l3ReconnectMs,
    // PF-4 的三条判据同时为假才算修好：后级 restore 不小于前级、
    // L3 reconnect 不小于 L2 reconnect、且没有任何一级退回硬编码 10 s。
    monotonic: l2RestoreMs >= l1RestoreMs && l3ReconnectMs >= l2ReconnectMs,
  };
}

function cleanup(snapshot) {
  if (!snapshot) return;
  // A still-writing transport releases its reservation when it settles.
  if (!snapshot.transportPromiseAttached || snapshot.transportPromiseSettled) disk.release(snapshot.diskReservation);
  if (snapshot.path && fs.existsSync(snapshot.path)) fs.unlinkSync(snapshot.path);
  const stateDir = snapshot.stateDir || (snapshot.path ? `${snapshot.path}.state` : null);
  if (stateDir && fs.existsSync(stateDir)) fs.rmSync(stateDir, { recursive: true, force: true });
}

function publicSummary(snapshot) {
  if (!snapshot) return null;
  return {
    runId: snapshot.runId == null ? null : String(snapshot.runId),
    sourceMode: snapshot.sourceMode || null,
    path: snapshot.path || null,
    bytes: snapshot.bytes || null,
    at: snapshot.at || null,
    stopOwned: !!snapshot.stopOwned,
    exists: !!(snapshot.path && fs.existsSync(snapshot.path)),
    snapshotReady: isSnapshotReady(snapshot),
    snapshotKind: snapshotReadyRecord(snapshot)?.kind || null,
    stateComplete: snapshot.stateComplete === true,
    stateError: snapshot.stateError || null,
    globalCount: Number(snapshot.globalCount || 0),
    estimateCount: Number(snapshot.estimateCount || 0),
    activePresent: snapshot.activePresent === true,
    activeBytes: Number(snapshot.activeBytes || 0),
    graphCount: Number(snapshot.graphCount || 0),
    defaultGraphObjectPreexisting: snapshot.defaultGraphObjectPreexisting === true
      ? true
      : (snapshot.defaultGraphObjectPreexisting === false ? false : null),
    atomicDispatchCount: Number(snapshot.atomicDispatchCount || 0),
    fallbackDispatchCount: Number(snapshot.fallbackDispatchCount || 0),
    transportRunId: snapshot.transportRunId || null,
    transportSource: snapshot.transportSource || null,
    transportPromiseAttached: snapshot.transportPromiseAttached === true,
    transportPromiseSettled: snapshot.transportPromiseSettled === true,
    transportPromiseOutcome: snapshot.transportPromiseOutcome || null,
    transportSettlementAt: snapshot.transportSettlementAt || null,
    transportPromiseError: snapshot.transportPromiseError || null,
    checkpoint: snapshot.checkpoint || null,
    disk: disk.publicDecision(snapshot),
  };
}

module.exports = {
  STATA_NAME,
  DATASET_RECORD_MAX_BYTES,
  activeRecord,
  datasetRecord,
  atomicCheckpointCode,
  beginAtomic,
  checkpointCode,
  checkpointPaths,
  cleanup,
  completeAtomic,
  enrich,
  escalationLadder,
  finalizeCheckpoint,
  forceResetReconnectTimeoutMs,
  hardRestoreTimeoutMs,
  setupBudgetMs,
  initializeCheckpoint,
  isRestoreCapable,
  classifyRestoreSnapshot,
  isSnapshotReady,
  reconnectTimeoutMs,
  restoreDowngradeSummary,
  softStopReadiness,
  shouldCleanupAfterFailure,
  publicSummary,
  readNames,
  REFUSED_RESTORE_CODE,
  restoreCode,
  restorePlan,
  restoreTimeoutMs,
  artifactRestoreTimeoutMs,
  byteRestoreTimeoutMs,
  peakGateCode,
  peakRecord,
  CHECKPOINT_WRITE_BYTES_PER_SECOND,
  WIN32_RESTORE_CEILING_MS,
  snapshotReadyRecord,
  snapshotCode,
  trackTransport,
  transportSummary,
  waitForSnapshot,
};
