"use strict";
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { graphCommand } = require("./visible_log_projection");

// Unambiguous straight-line commands only. Do not interpret general Stata.
const plainGraph = /^(?:(?:qui(?:etly)?|noi(?:sily)?)\s+)*(?:twoway\s+)?(?:scatter|line|connected|area|histogram|kdensity)\s+[A-Za-z_]\w*(?:\s+[A-Za-z_]\w*)*(?:\s*,\s*[A-Za-z_0-9 ().-]+)?$/i;
const plainData = /^(?:(?:qui(?:etly)?|noi(?:sily)?|cap(?:ture)?)\s+)*(?:clear|sysuse\s+[\w, ]+|set\s+(?:obs\s+\d+|more\s+(?:on|off)|trace\s+(?:on|off))|(?:generate|gen|replace|summarize|regress|ereturn\s+list|display)\b[\w %+*().,=\/-]*)$/i;
const safeOptions = /^(?:(?:msymbol|mcolor|lcolor|lpattern|bins|bin|width)\([\w. -]+\)\s*)+$/i;
function slots(text) {
  if (typeof text !== "string" || text.length > 300000 || /[\0\u001a]|\/\*|\*\/|\/\//.test(text)) return [];
  const draws = [];
  for (const [i, raw] of text.split("\n").entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("*")) continue;
    const options = line.split(",")[1];
    if (plainGraph.test(line) && (!options || safeOptions.test(options.trim()))) draws.push(i);
    else if (!plainData.test(line)) return [];
  }
  // The last graph remains available through the native delta exporter.
  return draws.length >= 2 && draws.length <= 100 ? draws.slice(0, -1) : [];
}
function enabled(config) {
  try { return config().get("graphs.keepReplacedUnnamed", false) === true; } catch { return false; }
}
function safePath(value) {
  if (!path.isAbsolute(value) || /["\r\n`$]/.test(value)) throw new Error("unsupported Stata path");
  return value.replace(/\\/g, "/");
}
function prepare(text, runId, source, session, file) {
  const indices = slots(text);
  if (!indices.length || !session?.dataDir || !/^[A-Za-z0-9_-]{1,80}$/.test(session.sessionId || "") ||
      path.basename(session.dataDir) !== session.sessionId || !/^[A-Za-z0-9_-]{1,95}$/.test(runId || "")) return null;
  const dataDir = safePath(session.dataDir), command = graphCommand(runId, source);
  const adoDir = path.join(dataDir, "ado"), parent = path.join(dataDir, "unnamed-graphs");
  const dir = path.join(parent, runId);
  const owner = "wb" + crypto.createHash("sha256").update(dataDir).digest("hex").slice(0, 20);
  fs.mkdirSync(adoDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const ado = path.join(adoDir, "__wb_gsnap.ado");
  const body = fs.readFileSync(path.join(__dirname, "__wb_gsnap.ado.in"), "utf8")
    .replaceAll("@ROOT@", safePath(parent)).replace("@OWNER@", owner);
  try { fs.writeFileSync(ado, body, { flag: "wx", mode: 0o600 }); }
  catch (err) { if (err.code !== "EEXIST" || fs.readFileSync(ado, "utf8") !== body) return null; }
  fs.mkdirSync(dir, { mode: 0o700 }); // Duplicate run IDs cannot reuse old SVGs.
  const lines = text.replace(/\r\n/g, "\n").split("\n"), selected = new Set(indices);
  const code = lines.map((line, i) => selected.has(i) ? line + "\n" + command : line).join("\n");
  let runner = code;
  if (file) {
    const copy = path.join(dir, "source.do");
    fs.writeFileSync(copy, code, { flag: "wx", mode: 0o600 });
    runner = 'do "' + safePath(copy) + '"';
  }
  return { runId, dir, count: indices.length, ado, owner, runner, ready: false };
}
// Load by exact path, without modifying the user's adopath. An existing user
// program or ado wins. After clear all, the next eligible run reloads ours.
function setup(plan) {
  const file = safePath(plan.ado), ready = safePath(path.join(plan.dir, "ready"));
  // The enclosing inventory already holds the caller's r() and entry rc.
  return [
    "tempname fh", "capture quietly program list __wb_gsnap", "if _rc {",
    "    capture quietly findfile __wb_gsnap.ado", '    if _rc quietly run "' + file + '"', "}",
    "capture local owner : properties __wb_gsnap",
    'if "`owner\'" == "' + plan.owner + '" {',
    '    file open `fh\' using "' + ready + '", write text',
    '    file write `fh\' "' + plan.owner + '" _n', "    file close `fh'", "}",
  ].join("\n");
}
function planFor(config, text, native, runId, source, session, file) {
  if (!enabled(config)) return null;
  try {
    const plan = prepare(text, runId, source, session, file);
    if (plan) plan.native = native.trimEnd();
    return plan;
  } catch { return null; }
}
function confirm(plan) {
  try { plan.ready = fs.readFileSync(path.join(plan.dir, "ready"), "utf8").trim() === plan.owner; } catch { plan.ready = false; }
}
function materialize(plan, nativeCode) {
  if (!plan?.ready || !nativeCode.includes(plan.native)) return nativeCode;
  const i = nativeCode.indexOf(plan.native);
  if (i !== nativeCode.lastIndexOf(plan.native)) return nativeCode;
  return nativeCode.slice(0, i) + plan.runner + nativeCode.slice(i + plan.native.length);
}
function artifacts(plan) {
  if (!plan?.ready) return [];
  const files = [];
  for (let i = 1; i <= plan.count; i++) {
    const base = path.join(plan.dir, String(i)), file = base + ".svg";
    try {
      if (!fs.statSync(file).size || fs.readFileSync(base + ".ok", "utf8").trim() !== String(i)) break;
      files.push({ path: file, label: "Graph (before replacement " + i + ")", name: "Graph", type: "graph", source: "unnamed-snapshot" });
    } catch { break; }
  }
  return files;
}
module.exports = { enabled, slots, prepare, setup, planFor, confirm, materialize, artifacts };
