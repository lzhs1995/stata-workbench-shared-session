#!/usr/bin/env node
/**
 * A3/rc.5 Darwin PNG compatibility transformer (sidecar).
 *
 * APPROVED EXCEPTION:
 * - macOS only when applied in production path
 * - temporary execution copy only (never write research .do)
 * - raster graph export (png/jpg/jpeg) -> SVG + /usr/bin/sips via sh helper
 * - putdocx/p_tdocx image -> marker text + post-save OOXML injection helper
 * - macros ($ / ${} / `local') kept as opaque path expressions
 * - unparseable -> PNG_COMPAT_UNSUPPORTED (no native PNG hang fallback)
 *
 * DEV-MAC-PNG-RASTERIZER: SVG+sips is not native Stata pixel identity.
 */
"use strict";

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RASTER_EXT_RE = /\.(png|jpg|jpeg)\b/i;
const DOCX_COMPAT_MARKER = "DOCX_IMAGE_COMPAT_DARWIN";

function logicalStatements(source) {
  const lines = source.split(/\r?\n/);
  const out = [];
  let buf = "";
  let startLine = 0;
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const cont = /\/\/\/\s*$/.test(raw.replace(/\s+$/, ""));
    // Join continued commands with a separator so reconstructed Stata commands
    // stay on one line. Whitespace inside each path must survive unchanged.
    const piece = cont ? raw.replace(/\/\/\/\s*$/, " ") : raw;
    if (!buf) startLine = i;
    buf += piece;
    if (!cont) {
      out.push({ text: buf, startLine, endLine: i });
      buf = "";
    }
  }
  if (buf) out.push({ text: buf, startLine, endLine: lines.length - 1 });
  return { lines, statements: out };
}

// The matchers accept arbitrary command separators. Never fold whitespace
// across a whole statement: even one extra space can identify a different file.
/** Remove // line comments and block comments outside quotes. */
function stripComments(code) {
  let out = "";
  let i = 0;
  let q = null; // " | ' | compound
  while (i < code.length) {
    const c = code[i];
    const n = code[i + 1];

    if (q === "compound") {
      out += c;
      if (c === '"' && n === "'") {
        out += n;
        i += 2;
        q = null;
        continue;
      }
      i++;
      continue;
    }

    if (q) {
      out += c;
      if (c === q && code[i - 1] !== "\\") q = null;
      i++;
      continue;
    }

    // compound open `"
    if (c === "`" && n === '"') {
      out += c + n;
      q = "compound";
      i += 2;
      continue;
    }

    if (c === '"' || c === "'") {
      q = c;
      out += c;
      i++;
      continue;
    }

    // block comment
    if (c === "/" && n === "*") {
      i += 2;
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) i++;
      i = Math.min(i + 2, code.length);
      out += " ";
      continue;
    }

    // line comment
    if (c === "/" && n === "/") break;

    out += c;
    i++;
  }
  return out;
}

function hasDelimitSemicolon(source) {
  return /#delimit\s*;/i.test(source);
}

function isStarFullLineComment(stmt) {
  // Stata full-line comments start with *; never rewrite them (even if text mentions graph export).
  return stmt.trimStart().startsWith("*");
}

/**
 * Parse path token after "graph export": "..." | '...' | `"..."'
 * Macros inside quotes are allowed and kept opaque.
 */
function parsePathToken(rest) {
  const s = rest.trimStart();
  if (!s) return null;

  // compound `" ... "'
  if (s.startsWith('`"')) {
    let i = 2;
    while (i < s.length) {
      if (s[i] === '"' && s[i + 1] === "'") {
        const token = s.slice(0, i + 2);
        return { token, pathInner: s.slice(2, i), kind: "compound", rest: s.slice(i + 2) };
      }
      i++;
    }
    return { unsupported: true, reason: "unclosed_compound_path" };
  }

  if (s[0] === '"') {
    let i = 1;
    while (i < s.length) {
      if (s[i] === "\\" && i + 1 < s.length) {
        i += 2;
        continue;
      }
      if (s[i] === '"') {
        const token = s.slice(0, i + 1);
        return { token, pathInner: s.slice(1, i), kind: "double", rest: s.slice(i + 1) };
      }
      i++;
    }
    return { unsupported: true, reason: "unclosed_double_path" };
  }

  if (s[0] === "'") {
    // Single-quoted path may embed Stata locals `name' — do not treat local's
    // closing apostrophe as the path terminator.
    let i = 1;
    while (i < s.length) {
      if (s[i] === "`") {
        i++;
        while (i < s.length && s[i] !== "'") i++;
        if (i < s.length) i++; // consume local-closing '
        continue;
      }
      if (s[i] === "'") {
        const token = s.slice(0, i + 1);
        return { token, pathInner: s.slice(1, i), kind: "single", rest: s.slice(i + 1) };
      }
      i++;
    }
    return { unsupported: true, reason: "unclosed_single_path" };
  }

  // bare token (no spaces) — rare; allow macros; do not swallow comma into path
  const m = s.match(/^([^\s,]+)(.*)$/);
  if (!m) return null;
  return { token: m[1], pathInner: m[1], kind: "bare", rest: m[2] };
}

function rewrapPath(kind, pathInner) {
  if (kind === "compound") return '`"' + pathInner + "\"'";
  // Keep Stata locals `name' intact inside single quotes (do not backslash apostrophes).
  if (kind === "single") return "'" + pathInner + "'";
  if (kind === "bare") return pathInner;
  // double
  return '"' + pathInner.replace(/"/g, '\\"') + '"';
}

function hasUnsafePathForm(pathInner) {
  // refuse nested compound / unmatched weirdness we cannot rewrite safely
  if (pathInner.includes('`"') || pathInner.includes("\"'")) return true;
  return false;
}

/**
 * Match: [capture|quietly|noisily]* graph export <path> [, opts]
 * Macros in path/name allowed (opaque).
 */
function matchGraphExport(stmt) {
  if (isStarFullLineComment(stmt)) return null;

  const cleaned = stripComments(stmt).trim();
  if (!cleaned) return null;
  if (!/\bgraph\s+export\b/i.test(cleaned)) return null;

  const head = cleaned.match(/^((?:(?:capture|quietly|noisily)\s+)*)graph\s+export\s+/i);
  if (!head) {
    if (RASTER_EXT_RE.test(cleaned) || /\bas\s*\(\s*(png|jpg|jpeg)\s*\)/i.test(cleaned)) {
      return { unsupported: true, reason: "unparseable_graph_export", statement: cleaned.slice(0, 200) };
    }
    return null;
  }

  const prefix = head[1] || "";
  const after = cleaned.slice(head[0].length);
  const pathTok = parsePathToken(after);
  if (!pathTok) return null;
  if (pathTok.unsupported) {
    return { unsupported: true, reason: pathTok.reason, statement: cleaned.slice(0, 200) };
  }

  let optStr = (pathTok.rest || "").trim();
  if (optStr.startsWith(",")) optStr = optStr.slice(1).trim();

  const asM = optStr.match(/\bas\s*\(\s*(png|jpg|jpeg|svg|pdf)\s*\)/i);
  const asFmt = asM ? asM[1].toLowerCase() : null;
  // prepareExecutionCode hides dynamic name() behind a local option macro.
  const nameM = optStr.match(/(?:\bname|`[A-Za-z0-9_]*__ws_nopt_[0-9a-f]+')\s*\(\s*([^)]*)\)/i);
  const vector = asFmt ? ["svg", "pdf"].includes(asFmt) : /\.(svg|pdf)$/i.test(pathTok.pathInner);
  if (vector && (!nameM || /\/\/ WB_NAMED_EXPORT\s*$/.test(stmt))) return null;
  if (!vector && !asFmt && !RASTER_EXT_RE.test(pathTok.pathInner)) return null;
  if (nameM && !nameM[1].trim()) return { unsupported: true, reason: "empty_graph_name", statement: cleaned };

  if (hasUnsafePathForm(pathTok.pathInner)) {
    return { unsupported: true, reason: "unsafe_path_form", statement: cleaned.slice(0, 200) };
  }

  const widthM = optStr.match(/\bwidth\s*\(\s*(\d+)\s*\)/i);
  const heightM = optStr.match(/\bheight\s*\(\s*(\d+)\s*\)/i);
  const replace = /(?:^|\s)replace(?:\s|$)/i.test(nameM ? optStr.replace(nameM[0], "") : optStr);

  return {
    unsupported: false,
    prefix,
    quotedPath: pathTok.token,
    pathInner: pathTok.pathInner,
    pathKind: pathTok.kind,
    optStr,
    width: widthM ? parseInt(widthM[1], 10) : 1200,
    height: heightM ? parseInt(heightM[1], 10) : null,
    name: nameM ? nameM[1].trim() : null,
    replace,
    vector,
    nameOption: nameM && nameM[0],
    asFmt: asFmt || extOf(pathTok.pathInner),
    statement: cleaned,
  };
}

function extOf(p) {
  const m = String(p).toLowerCase().match(/\.(png|jpg|jpeg|svg|pdf)$/);
  return m ? m[1] : "png";
}

function defaultHelperScript() {
  return path.join(__dirname, "png_compat_sips.sh");
}

function defaultDocxHelperScript() {
  return path.join(__dirname, "docx_image_inject.py");
}

function matchDocumentImage(stmt) {
  if (isStarFullLineComment(stmt)) return null;
  const cleaned = stripComments(stmt).trim();
  const head = cleaned.match(/^((?:(?:capture|quietly|noisily)\s+)*)(putdocx|p_tdocx)\s+image\s+/i);
  if (!head) return null;
  const pathTok = parsePathToken(cleaned.slice(head[0].length));
  if (!pathTok || pathTok.unsupported) {
    return {
      unsupported: true,
      reason: (pathTok && pathTok.reason) || "missing_document_image_path",
      statement: cleaned.slice(0, 200),
    };
  }
  if (hasUnsafePathForm(pathTok.pathInner) || /["|\r\n]/.test(pathTok.pathInner)) {
    return { unsupported: true, reason: "unsafe_document_image_path", statement: cleaned.slice(0, 200) };
  }
  if (!/\.(png|jpg|jpeg|svg)$/i.test(pathTok.pathInner)) {
    return { unsupported: true, reason: "unsupported_document_image_format", statement: cleaned.slice(0, 200) };
  }
  let options = (pathTok.rest || "").trim();
  if (options.startsWith(",")) options = options.slice(1).trim();
  const widthMatch = options.match(/\bwidth\s*\(\s*([^)]+?)\s*\)/i);
  const heightMatch = options.match(/\bheight\s*\(\s*([^)]+?)\s*\)/i);
  const width = widthMatch ? widthMatch[1].trim() : "";
  const height = heightMatch ? heightMatch[1].trim() : "";
  if (/["|\r\n]/.test(width) || /["|\r\n]/.test(height)) {
    return { unsupported: true, reason: "unsafe_document_image_dimension", statement: cleaned.slice(0, 200) };
  }
  return {
    unsupported: false,
    prefix: head[1] || "",
    command: head[2].toLowerCase(),
    pathInner: pathTok.pathInner,
    pathKind: pathTok.kind,
    width,
    height,
    isSvg: /\.svg$/i.test(pathTok.pathInner),
    statement: cleaned,
  };
}

function matchDocumentSave(stmt) {
  if (isStarFullLineComment(stmt)) return null;
  const cleaned = stripComments(stmt).trim();
  const head = cleaned.match(/^((?:(?:capture|quietly|noisily)\s+)*)(putdocx|p_tdocx)\s+save\s+/i);
  if (!head) return null;
  const pathTok = parsePathToken(cleaned.slice(head[0].length));
  if (!pathTok || pathTok.unsupported) {
    return {
      unsupported: true,
      reason: (pathTok && pathTok.reason) || "missing_document_save_path",
      statement: cleaned.slice(0, 200),
    };
  }
  if (hasUnsafePathForm(pathTok.pathInner) || /["|\r\n]/.test(pathTok.pathInner)) {
    return { unsupported: true, reason: "unsafe_document_save_path", statement: cleaned.slice(0, 200) };
  }
  return {
    unsupported: false,
    capture: /\bcapture\b/i.test(head[1]),
    pathInner: pathTok.pathInner,
    pathKind: pathTok.kind,
    quotedPath: pathTok.token,
    exclusive: !/\b(?:replace|append)\b/i.test(pathTok.rest),
    statement: head[1] + "putdocx" + cleaned.slice(head[1].length + head[2].length),
  };
}

function buildDocumentImageReplacement(info, helperScript, docxHelperScript) {
  const id = require("node:crypto").randomBytes(4).toString("hex");
  const [cwd, receipt, stage, rc] = ["dc", "dr", "ds", "di"].map(key => `__wb_${key}_${id}`);
  const ref = key => "`" + key + "'";
  const qSrc = rewrapPath(info.pathKind, info.pathInner);
  const qReceipt = `"${ref(receipt)}"`;
  const helper = `shell /usr/bin/python3 ${quoteSh(docxHelperScript)}`;
  const sips = info.isSvg ? ` --sips ${quoteSh(helperScript)}` : "";
  const capture = /\bcapture\b/i.test(info.prefix);
  const prefix = /\bnoisily\b/i.test(info.prefix) ? "capture noisily" : "capture";
  const marker = `__CODEX_DOCX_IMAGE_V1__|cwd=${ref(cwd)}|stage=${ref(stage)}` +
    `|path=${info.pathInner}|width=${info.width}|height=${info.height}|__END_CODEX_DOCX_IMAGE_V1__`;
  // Only the local names are static. Each execution takes a fresh snapshot,
  // including repeated iterations and selections separated from the save.
  return [
    `* ${DOCX_COMPAT_MARKER} snapshot at image time`,
    `capture confirm file ${qSrc}`,
    `local ${rc} = _rc`,
    `if ${ref(rc)} == 0 {`,
    `local ${cwd} = c(pwd)`,
    `tempfile ${receipt}`,
    `${helper} --stage --src ${qSrc} --receipt ${qReceipt}${sips}`,
    `local ${rc} 694`,
    `capture confirm file ${qReceipt}`,
    `if _rc == 0 {`,
    `local ${stage} = fileread(${qReceipt})`,
    `capture erase ${qReceipt}`,
    `if strlen("${ref(stage)}") == 24 & regexm("${ref(stage)}", "^[0-9a-f]+$") {`,
    `${prefix} putdocx text ("${marker}")`,
    `local ${rc} = _rc`,
    `if ${ref(rc)} != 0 {`,
    `${helper} --discard ${ref(stage)}`,
    "}", "}", "}", "}",
    ...[cwd, receipt, stage].map(name => `capture macro drop _${name}`),
    `${capture ? "capture " : ""}mata: exit((${ref(rc)}, _stata("macro drop _${rc}"))[1])`,
  ].join("\n");
}

function buildDocumentSaveReplacement(info, helperScript) {
  const markerPath = rewrapPath(info.pathKind, info.pathInner + ".__docxcompat_ok");
  const lines = [`* ${DOCX_COMPAT_MARKER} post-save injection (temp copy only)`];
  const rc = info.capture && "__wb_doc_" + require("node:crypto").randomBytes(4).toString("hex");
  // Stata 19.5 putdocx can report 198 on an existing file. Check first for
  // 602 and leave both the original and the pending document intact for retry.
  if (info.exclusive) {
    lines.push(`${rc ? "capture " : ""}confirm new file ${info.quotedPath}`);
    if (rc) lines.push(`local ${rc} = _rc`, `if \`${rc}' == 0 {`);
  }
  lines.push(info.statement);
  if (rc) lines.push(`local ${rc} = _rc`, `if \`${rc}' == 0 {`);
  lines.push(
    `shell /usr/bin/python3 ${quoteSh(helperScript)} --docx ${info.quotedPath}`,
    `capture confirm file ${markerPath}`,
    `if _rc {`,
    `    display as error "DOCX_IMAGE_COMPAT_FAILED: missing success marker"`,
    rc ? `    local ${rc} 694` : `    exit 694`,
    `}`,
    `capture erase ${markerPath}`,
  );
  if (rc && info.exclusive) lines.push("}");
  if (rc) lines.push("}", `capture mata: exit((\`${rc}', _stata("macro drop _${rc}"))[1])`);
  return lines.join("\n");
}

// Stata 19.5 has no current-graph setting. Fingerprint the displayed SVG
// before switching focus, then redisplay the matching in-memory graph.
function graphFallback(probe, retry, names, ref) {
  const { ck, fl, g, rc, found } = names;
  const sample = `capture quietly graph export ${probe}, as(svg) replace`;
  return [
    `if ${ref(rc)} == 693 {`,
    `    local ${ck} ""`,
    `    local ${fl} ""`,
    `    local ${found} 0`,
    "    capture quietly graph dir, memory",
    `    if _rc == 0 local ${fl} "\`r(list)'"`,
    `    ${sample}`,
    "    if _rc == 0 {",
    `        capture quietly checksum ${probe}`,
    `        if _rc == 0 local ${ck} "\`r(checksum)' \`r(filelen)'"`,
    "    }",
    `    capture erase ${probe}`,
    `    capture quietly graph display ${ref(names.gn)}`,
    "    if _rc == 0 {",
    `        ${retry}`,
    `        local ${rc} = _rc`,
    `        if "${ref(ck)}" != "" {`,
    `            foreach ${g} of local ${fl} {`,
    `                capture quietly graph display ${ref(g)}`,
    "                if _rc != 0 continue",
    `                ${sample}`,
    "                if _rc == 0 {",
    `                    capture quietly checksum ${probe}`,
    `                    if _rc == 0 & "\`r(checksum)' \`r(filelen)'" == "${ref(ck)}" local ${found} 1`,
    "                }",
    `                capture erase ${probe}`,
    `                if ${ref(found)} continue, break`,
    "            }",
    "        }",
    `        if !${ref(found)} noisily display as text "[Stata Workbench] note: prior active graph focus could not be restored after named export fallback"`,
    "    }",
    "}",
  ];
}

function buildReplacement(info, helperScript) {
  const id = require("node:crypto").randomBytes(4).toString("hex");
  const keys = info.name ? ["gn", "ck", "fl", "g", "found", "hold", "rc"] : ["rc"];
  const names = Object.fromEntries(keys.map(k => [k, `__wb_${k}_${id}`]));
  const { gn, rc, hold } = names;
  const ref = key => "`" + key + "'";
  const pathWith = suffix => rewrapPath(info.pathKind, info.pathInner + suffix);
  const out = info.quotedPath, svg = pathWith(`.__wb_${id}.svg`);
  const marker = pathWith(`.__wb_${id}.__pngcompat_ok`);
  const capture = /\bcapture\b/i.test(info.prefix);
  const prefix = /\bnoisily\b/i.test(info.prefix) ? "capture noisily" : "capture quietly";
  const plain = info.vector ? info.optStr.replace(info.nameOption, "").trim() : "as(svg) replace";
  const command = `${prefix} graph export ${info.vector ? out : svg}`;
  const lines = [];
  if (info.name) {
    // Bind the caller's expression exactly once, before any private locals.
    const expr = info.name.replace(/^`"([\s\S]*)"'$|^"([\s\S]*)"$/, (_, c, q) => c ?? q);
    lines.push(`local ${gn} ${expr}`,
      // st_isname checks the whole value, including spaces and embedded quotes.
      `mata: st_local("${rc}", st_isname(st_local("${gn}")) ? "0" : "198")`);
  } else lines.push(`local ${rc} 0`);
  if (!info.vector && !info.replace) {
    lines.push(`if ${ref(rc)} == 0 {`,
      `    ${capture ? "capture " : ""}confirm new file ${out}`,
      `    local ${rc} = _rc`, "}");
  }
  if (info.name) lines.push(`tempname ${hold}`, `_return hold ${ref(hold)}`);
  const optName = info.name && info.nameOption.split("(")[0].trim();
  const opts = [plain, info.name && `${optName}(${ref(gn)})`].filter(Boolean).join(" ");
  lines.push(`if ${ref(rc)} == 0 {`, `    ${command}, ${opts} // WB_NAMED_EXPORT`,
    `    local ${rc} = _rc`, "}");
  if (info.name) {
    const retry = command + (plain ? ", " + plain : "");
    lines.push(...graphFallback(pathWith(`.__wb_cur_${id}.svg`), retry, names, ref),
      `capture _return restore ${ref(hold)}`);
  }
  if (!info.vector) {
    const fmt = /^jpe?g$/.test(info.asFmt) ? "jpeg" : "png";
    lines.push(`if ${ref(rc)} == 0 {`,
      `    capture confirm file ${svg}`,
      `    if _rc != 0 local ${rc} 693`,
      `    if ${ref(rc)} == 0 {`,
      `        capture shell /bin/sh ${quoteSh(helperScript)} --svg ${svg} --out ${out} --marker ${marker} --format ${fmt} --width ${info.width || 1200}${info.replace ? " --replace" : ""}`,
      `        capture confirm file ${marker}`,
      `        if _rc != 0 local ${rc} 693`,
      `        capture confirm file ${out}`,
      `        if _rc != 0 local ${rc} 693`,
      "    }", "}", `capture erase ${svg}`, `capture erase ${marker}`);
  }
  // macro drop uses a leading underscore to address a local, not a global.
  for (const name of Object.values(names)) if (name !== rc) lines.push(`capture macro drop _${name}`);
  // Stata expands the return code first. Delete the final local at the
  // caller's level using _stata and select the saved code, even if cleanup fails.
  lines.push(`${capture ? "capture " : ""}mata: exit((${ref(rc)}, _stata("macro drop _${rc}"))[1])`);
  return lines.join("\n");
}

function quoteSh(p) {
  return `"${String(p).replace(/"/g, '\\"')}"`;
}

/**
 * Statement-level: looks like a raster graph export that must be rewritten or rejected.
 * Ignores full-line *, // and block comments. Does NOT match shell sips text alone.
 */
function looksLikeRasterGraphExport(stmt) {
  if (isStarFullLineComment(stmt)) return false;
  const cleaned = stripComments(stmt).trim();
  if (!cleaned) return false;
  if (!/\bgraph\s+export\b/i.test(cleaned)) return false;
  if (/\bas\s*\(\s*(svg|pdf)\s*\)/i.test(cleaned)) return false;
  // path ends with .svg/.pdf and no raster marker → not residual
  if (/\.(svg|pdf)(["']?\s*)(,|$)/i.test(cleaned) && !RASTER_EXT_RE.test(cleaned) && !/\bas\s*\(\s*(png|jpg|jpeg)\s*\)/i.test(cleaned)) {
    return false;
  }
  if (/\bas\s*\(\s*(png|jpg|jpeg)\s*\)/i.test(cleaned)) return true;
  if (RASTER_EXT_RE.test(cleaned)) return true;
  return false;
}

/**
 * Residual raster exports: statements that still look like raster graph export
 * but were not rewritten (parse miss / skip). Used for fail-closed inject.
 */
function findResidualRasterExports(source) {
  const { statements } = logicalStatements(source);
  const residuals = [];
  for (const st of statements) {
    if (!looksLikeRasterGraphExport(st.text)) continue;
    const info = matchGraphExport(st.text);
    if (info && !info.unsupported) {
      // rewriteable — not residual if caller already transformed; still report as residual of original
      residuals.push({
        startLine: st.startLine,
        reason: "rewriteable_raster_present",
        statement: (info.statement || st.text).slice(0, 180),
        pathInner: info.pathInner,
      });
      continue;
    }
    if (info && info.unsupported) {
      residuals.push({
        startLine: st.startLine,
        reason: info.reason || "unsupported",
        statement: (info.statement || st.text).slice(0, 180),
      });
      continue;
    }
    residuals.push({
      startLine: st.startLine,
      reason: "unparsed_raster_graph_export",
      statement: stripComments(st.text).trim().slice(0, 180),
    });
  }
  return residuals;
}

/**
 * @param {string} source
 * @param {{platform?: string, helperScript?: string, docxHelperScript?: string, convertScript?: string, nodeBin?: string}} options
 */
function transformDoSource(source, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== "darwin") {
    return {
      ok: true,
      transformed: false,
      platform,
      code: source,
      replacements: [],
      residuals: [],
      note: "non-darwin: no rewrite",
    };
  }

  if (hasDelimitSemicolon(source)) {
    if (findResidualRasterExports(source).length || /\b(?:putdocx|p_tdocx)\s+(?:image|save)\b/i.test(source)) {
      return {
        ok: false,
        error: "PNG_COMPAT_UNSUPPORTED",
        reason: "delimit_semicolon_with_darwin_compat_command",
        code: source,
        replacements: [],
        residuals: findResidualRasterExports(source),
      };
    }
  }

  const helperScript = options.helperScript || defaultHelperScript();
  const docxHelperScript = options.docxHelperScript || defaultDocxHelperScript();
  const { lines, statements } = logicalStatements(source);
  const replacements = [];
  const lineMap = new Map();
  const documentAlreadyTransformed = source.includes(DOCX_COMPAT_MARKER);

  for (const st of statements) {
    const info = matchGraphExport(st.text);
    if (!info) {
      // parse miss but looks like raster → fail-closed (do not leave native PNG)
      if (looksLikeRasterGraphExport(st.text)) {
        return {
          ok: false,
          error: "PNG_COMPAT_UNSUPPORTED",
          reason: "unparsed_raster_graph_export",
          statement: stripComments(st.text).trim().slice(0, 200),
          code: source,
          replacements,
          residuals: findResidualRasterExports(source),
        };
      }
      continue;
    }
    if (info.unsupported) {
      return {
        ok: false,
        error: "PNG_COMPAT_UNSUPPORTED",
        reason: info.reason,
        statement: info.statement,
        code: source,
        replacements,
        residuals: findResidualRasterExports(source),
      };
    }
    // Leave vector exports in semicolon-delimited source in native syntax.
    if (info.vector && hasDelimitSemicolon(source)) continue;
    const block = buildReplacement(info, helperScript);
    replacements.push({
      startLine: st.startLine,
      endLine: st.endLine,
      original: info.statement.slice(0, 180),
      pathInner: info.pathInner,
      width: info.width,
      height: info.height,
      format: info.asFmt,
      name: info.name,
    });
    lineMap.set(st.startLine, { endLine: st.endLine, block });
  }

  if (!documentAlreadyTransformed) {
    for (const st of statements) {
      const imageInfo = matchDocumentImage(st.text);
      const saveInfo = matchDocumentSave(st.text);
      const info = imageInfo || saveInfo;
      if (!info) continue;
      if (info.unsupported) {
        return {
          ok: false,
          error: "DOCX_IMAGE_COMPAT_UNSUPPORTED",
          reason: info.reason,
          statement: info.statement,
          code: source,
          replacements,
          residuals: [],
        };
      }
      if (!fs.existsSync(docxHelperScript)) {
        return {
          ok: false,
          error: "DOCX_IMAGE_COMPAT_HELPER_MISSING",
          reason: "docx_image_inject_missing",
          code: source,
          replacements,
          residuals: [],
        };
      }
      const block = imageInfo
        ? buildDocumentImageReplacement(imageInfo, helperScript, docxHelperScript)
        : buildDocumentSaveReplacement(saveInfo, docxHelperScript);
      replacements.push({
        kind: imageInfo ? "document-image" : "document-save",
        startLine: st.startLine,
        endLine: st.endLine,
        original: info.statement.slice(0, 180),
        pathInner: info.pathInner,
        width: imageInfo ? info.width : null,
        height: imageInfo ? info.height : null,
      });
      lineMap.set(st.startLine, { endLine: st.endLine, block });
    }
  }

  if (!replacements.length) {
    const residuals = findResidualRasterExports(source);
    if (residuals.length) {
      return {
        ok: false,
        error: "PNG_COMPAT_UNSUPPORTED",
        reason: residuals[0].reason || "residual_raster_export",
        residuals,
        code: source,
        replacements: [],
      };
    }
    return {
      ok: true,
      transformed: false,
      platform: "darwin",
      code: source,
      replacements: [],
      residuals: [],
      note: "no raster graph export found",
    };
  }

  const outLines = [];
  let i = 0;
  while (i < lines.length) {
    if (lineMap.has(i)) {
      const { endLine, block } = lineMap.get(i);
      outLines.push(...block.split("\n"));
      i = endLine + 1;
      continue;
    }
    outLines.push(lines[i]);
    i++;
  }

  const code = outLines.join("\n");
  // Post-condition: transformed output must not still contain residual raster exports
  const postResiduals = findResidualRasterExports(code).filter((r) => {
    // rewritten blocks include as(svg) only; residual scanner should not flag them
    return true;
  });
  // Only flag if still looks like native raster export (not our SVG+shell block)
  const truePost = [];
  for (const st of logicalStatements(code).statements) {
    if (!looksLikeRasterGraphExport(st.text)) continue;
    // skip lines inside our generated shell helper invocations
    if (/png_compat_sips\.sh/i.test(st.text)) continue;
    if (/PNG_COMPAT_DARWIN/i.test(st.text)) continue;
    if (/\bas\s*\(\s*svg\s*\)/i.test(st.text)) continue;
    const info = matchGraphExport(st.text);
    if (info && !info.unsupported) {
      truePost.push({
        startLine: st.startLine,
        reason: "post_transform_raster_remaining",
        statement: info.statement.slice(0, 180),
      });
    } else if (looksLikeRasterGraphExport(st.text) && !/\bas\s*\(\s*svg\s*\)/i.test(st.text)) {
      // graph export to .png still present
      if (RASTER_EXT_RE.test(st.text) && /\bgraph\s+export\b/i.test(st.text)) {
        truePost.push({
          startLine: st.startLine,
          reason: "post_transform_raster_remaining",
          statement: stripComments(st.text).trim().slice(0, 180),
        });
      }
    }
  }
  if (truePost.length) {
    return {
      ok: false,
      error: "PNG_COMPAT_UNSUPPORTED",
      reason: "post_transform_raster_remaining",
      residuals: truePost,
      code: source,
      replacements,
    };
  }

  return {
    ok: true,
    transformed: true,
    platform: "darwin",
    code,
    replacements,
    residuals: [],
    helperScript,
    docxHelperScript,
  };
}

/** Statement-level residual presence (not crude whole-file .png scan). */
function hasRasterGraphExport(source) {
  return findResidualRasterExports(source).length > 0;
}

function validatePngBuffer(buf, expectWidth) {
  if (!buf || buf.length < 24) {
    return { ok: false, error: "PNG_COMPAT_VALIDATE_FAILED", reason: "too_small", bytes: buf ? buf.length : 0 };
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return { ok: false, error: "PNG_COMPAT_VALIDATE_FAILED", reason: "bad_signature" };
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    return { ok: false, error: "PNG_COMPAT_VALIDATE_FAILED", reason: "bad_dims", width, height };
  }
  if (expectWidth) {
    const tol = Math.max(2, Math.round(expectWidth * 0.05));
    if (Math.abs(width - expectWidth) > tol) {
      return {
        ok: false,
        error: "PNG_COMPAT_VALIDATE_FAILED",
        reason: "width_tolerance",
        width,
        expectWidth,
        tol,
      };
    }
  }
  return { ok: true, width, height, bytes: buf.length };
}

/** Node-side convert (tests / fallback). Prefer sh helper in Stata. */
function convertSvgToRaster(svgPath, outPath, format, width, timeoutMs) {
  const helper = defaultHelperScript();
  if (fs.existsSync(helper)) {
    const r = spawnSync(
      "/bin/sh",
      [
        helper,
        "--svg",
        svgPath,
        "--out",
        outPath,
        "--format",
        format === "jpg" || format === "jpeg" ? "jpeg" : "png",
        "--width",
        String(width || 1200),
        "--timeout",
        String(Math.max(5, Math.floor((timeoutMs || 90000) / 1000))),
      ],
      { encoding: "utf8" }
    );
    if (r.status === 0 && fs.existsSync(outPath)) {
      return { ok: true, outPath, bytes: fs.statSync(outPath).size, via: "sh_helper" };
    }
    return {
      ok: false,
      error: "PNG_COMPAT_CONVERT_FAILED",
      reason: "sh_helper_failed",
      status: r.status,
      stderr: (r.stderr || "").slice(0, 400),
    };
  }
  // legacy direct sips
  const fmt = format === "jpg" || format === "jpeg" ? "jpeg" : "png";
  const dir = path.dirname(outPath);
  const stage = path.join(dir, `.pngcompat_stage_${process.pid}_${Date.now()}.${fmt === "jpeg" ? "jpg" : "png"}`);
  try {
    if (fs.existsSync(stage)) fs.unlinkSync(stage);
  } catch {}
  const r = spawnSync(
    "/usr/bin/sips",
    ["-s", "format", fmt, "--resampleWidth", String(width || 1200), svgPath, "--out", stage],
    { encoding: "utf8", timeout: timeoutMs || 90000 }
  );
  if (r.status !== 0) {
    try {
      if (fs.existsSync(stage)) fs.unlinkSync(stage);
    } catch {}
    return {
      ok: false,
      error: "PNG_COMPAT_CONVERT_FAILED",
      reason: "sips_failed",
      stderr: (r.stderr || "").slice(0, 400),
      status: r.status,
    };
  }
  if (!fs.existsSync(stage)) {
    return { ok: false, error: "PNG_COMPAT_CONVERT_FAILED", reason: "stage_missing" };
  }
  const buf = fs.readFileSync(stage);
  if (fmt === "png") {
    const v = validatePngBuffer(buf, width || 1200);
    if (!v.ok) {
      try {
        fs.unlinkSync(stage);
      } catch {}
      return v;
    }
  } else if (buf.length < 32) {
    try {
      fs.unlinkSync(stage);
    } catch {}
    return { ok: false, error: "PNG_COMPAT_VALIDATE_FAILED", reason: "jpeg_too_small" };
  }
  fs.renameSync(stage, outPath);
  return { ok: true, outPath, bytes: buf.length, via: "direct_sips" };
}

module.exports = {
  transformDoSource,
  validatePngBuffer,
  convertSvgToRaster,
  matchGraphExport,
  hasRasterGraphExport,
  findResidualRasterExports,
  looksLikeRasterGraphExport,
  stripComments,
  PNG_SIGNATURE,
  defaultHelperScript,
  defaultDocxHelperScript,
  matchDocumentImage,
  matchDocumentSave,
  buildDocumentImageReplacement,
  buildDocumentSaveReplacement,
};

function main(argv) {
  if (argv.includes("--svg") && argv.includes("--out")) {
    const get = (flag) => {
      const i = argv.indexOf(flag);
      return i >= 0 ? argv[i + 1] : null;
    };
    const svg = get("--svg");
    const out = get("--out");
    const format = get("--format") || "png";
    const width = parseInt(get("--width") || "1200", 10);
    const r = convertSvgToRaster(svg, out, format, width);
    process.stdout.write(JSON.stringify(r) + "\n");
    process.exit(r.ok ? 0 : 1);
  }

  const file = argv[2];
  if (!file || file.startsWith("-")) {
    process.stderr.write(
      "Usage:\n  node png_compat_transform.js <file.do>\n  node png_compat_transform.js --svg in.svg --out out.png --format png --width 1200\n"
    );
    process.exit(2);
  }
  const src = fs.readFileSync(file, "utf8");
  const r = transformDoSource(src, { platform: process.platform });
  process.stdout.write(JSON.stringify(r, null, 2) + "\n");
  process.exit(r.ok ? 0 : 1);
}

if (require.main === module) {
  main(process.argv);
}
