"use strict";

// v0.2.2 A1: which graphs a run changed, and the post-run export body.
//
// graph describe stamps a graph with the second it was drawn. A graph redrawn
// under the same name within the second of the pre-run inventory keeps its
// signature, although its content differs (StataNow 19.5 MP, lead-20261208/
// v022-a1-graph-calibration-20261210 t4). The inventory therefore records the
// Stata clock; an unchanged graph stamped with that clock is exported and
// labelled unconfirmed instead of being dropped as an old graph.
//
// graph display makes a graph current, and a later `graph export` without
// name() exports the current graph. The export body finds the graph that was
// current before the export by checksum of its SVG (SVG export is byte
// deterministic, t4) and displays it again last.

const CLOCK = "#clock";
const GRAPH_COMMAND_RE = /^(?:twoway|scatter|line|connected|area|histogram|kdensity|coefplot|graph\s+(?:twoway|combine|bar|box|dot|matrix|pie|hbar|heatmap))\b/i;
const NESTED_EXEC_RE = /^(?:do|run|include)\s+["`']?[^"\r\n;]+/i;
const DYNAMIC_FLOW_RE = /^(?:foreach\b|forv(?:alues)?\b|while\b|program\b|if\b|else\b)/i;
const MACRO_COMMAND_RE = /^(?:\S*[`$]|graph\s+\S*[`$])/i;

function stripStataPrefixes(statement) {
  let cur = String(statement || "").trim();
  while (cur) {
    const next = cur
      .replace(/^\{\s*/, "")
      .replace(/^(?:qui(?:etly)?|noi(?:sily)?|cap(?:ture)?)\s*(?::\s*|\s+)/i, "")
      .replace(/^version\s+[^:\r\n]+:\s*/i, "")
      .replace(/^by(?:sort)?\s+[^:\r\n]+:\s*/i, "")
      .replace(/^frame\s+[A-Za-z_]\w*\s*:\s*/i, "")
      .trim();
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

// Keep only the command text needed for graph detection. Delimiters and comment
// markers inside simple or nested compound quotes are data. A placeholder keeps
// quoted arguments (e.g. do "child.do") visible to the nested-command check.
function graphStatements(text) {
  const statements = [];
  let semicolon = false, pending = "", line = "";
  let block = 0, compound = 0, quoted = false;
  for (const raw of text.split(/\r\n?|\n/)) {
    let continued = false;
    for (let i = 0; i < raw.length; i++) {
      const c = raw[i], next = raw[i + 1];
      if (block) {
        if (c === "/" && next === "*") { block++; i++; }
        else if (c === "*" && next === "/") { block--; i++; }
      } else if (compound) {
        if (c === "`" && next === '"') { compound++; i++; }
        else if (c === '"' && next === "'") { compound--; i++; }
      } else if (quoted) {
        if (c === '"') quoted = false;
      } else if (c === "`" && next === '"') {
        line += "_"; compound++; i++;
      } else if (c === '"') {
        line += "_"; quoted = true;
      } else if (c === "/" && next === "*") {
        block++; i++;
      } else if (c === "/" && next === "/" && (!i || /\s/.test(raw[i - 1]))) {
        continued = raw[i + 2] === "/";
        break;
      } else if (c === "*" && !line.trim() && !pending) {
        if (!semicolon) break;
        const end = raw.indexOf(";", i);
        if (end < 0) break;
        i = end;
      } else {
        line += c;
      }
    }
    if (continued || block || compound || quoted) { line += " "; continue; }
    const clean = line.trim();
    line = "";
    if (!clean) continue;
    const directive = clean.match(/^#(d\w*)\s+(;|cr)$/i);
    if (directive && "delimit".startsWith(directive[1].toLowerCase())) {
      if (pending) return null;
      semicolon = directive[2] === ";";
    } else if (semicolon) {
      const parts = clean.split(";");
      const tail = parts.pop();
      for (const part of parts) {
        const statement = (pending + part).trim();
        if (statement) statements.push(statement);
        pending = "";
      }
      if (tail.trim()) pending += tail + " ";
    } else {
      statements.push(clean);
    }
  }
  // Avoid declaring zero graphs when a selection cuts through a literal or a command.
  return block || compound || quoted || line.trim() || pending ? null : statements;
}

function analyzeGraphCode(code) {
  try {
    const statements = graphStatements(String(code || ""));
    if (!statements) return { includeGraphs: true, graphCommandCount: undefined };

    let count = 0;
    let unknown = false;
    for (const stmt of statements) {
      const core = stripStataPrefixes(stmt).replace(/\}+\s*$/, "").trim();
      if (!core || core.startsWith("*")) continue;
      if (NESTED_EXEC_RE.test(core) || DYNAMIC_FLOW_RE.test(core) || MACRO_COMMAND_RE.test(core)) {
        unknown = true;
      } else if (GRAPH_COMMAND_RE.test(core)) {
        count += 1;
      }
    }
    if (unknown) return { includeGraphs: true, graphCommandCount: undefined };
    return { includeGraphs: count > 0, graphCommandCount: count };
  } catch {
    return { includeGraphs: true, graphCommandCount: undefined };
  }
}

function stataPath(dir) {
  const text = String(dir || "").replace(/\\/g, "/");
  if (!text || /["\r\n`$]/.test(text)) throw new Error("unsafe graph export path");
  return text;
}

// One Stata line for the inventory probe, after its graph loop.
function clockLine(handle) {
  return `    file write \`${handle}' "${CLOCK}" _tab "\`c(current_date)' \`c(current_time)'" _n`;
}

function parseInventory(text) {
  const rows = text ? String(text).replace(/\r?\n$/, "").split(/\r?\n/) : [];
  let stataClock = null;
  if (rows.length && rows[rows.length - 1].startsWith(CLOCK + "\t")) stataClock = rows.pop().slice(CLOCK.length + 1);
  const seen = new Set();
  const entries = rows.map((line, index) => {
    const parts = line.split("\t");
    const sequence = Number(parts[0]);
    const graphName = parts[1];
    if (parts.length < 3 || sequence !== index + 1 || !graphName || seen.has(graphName)) {
      throw new Error("invalid graph inventory manifest");
    }
    seen.add(graphName);
    return { sequence, graphName, signature: parts.slice(2).join("\t") };
  });
  Object.defineProperty(entries, "stataClock", { value: stataClock, enumerable: false });
  return entries;
}

// A run whose own text has no graph command (graphCommandCount 0) is not
// taken to have redrawn a same-second graph; an unknown count is.
function changedGraphs(baseline, post, prepared) {
  const before = new Map((baseline || []).map((entry) => [entry.graphName, entry.signature || ""]));
  const clock = baseline && baseline.stataClock;
  const mayDraw = !(prepared && prepared.graphCommandCount === 0);
  const changed = [];
  for (const entry of post || []) {
    const signature = entry.signature || "";
    if (!before.has(entry.graphName) || before.get(entry.graphName) !== signature) changed.push(entry);
    else if (mayDraw && clock && signature.startsWith(clock + " ")) changed.push({ ...entry, unconfirmed: true });
  }
  return changed;
}

function checksumMatch(file, name) {
  return [
    `    capture quietly checksum "${file}"`,
    `    if _rc == 0 & "\`r(checksum)' \`r(filelen)'" == "\`__codex_graph_ck'" local __codex_graph_cur "${name}"`,
  ];
}

// Lines of the export block without its closing brace. `entries` carry the
// graph name and the target file; `others` are the remaining graph names,
// tried only when the current graph is not among the exported ones.
function exportLines(entries, dir, others) {
  const root = stataPath(dir);
  const lines = [
    "capture noisily {",
    `  local __codex_graph_dir "${root}"`,
    '  local __codex_graph_ck ""',
    '  local __codex_graph_cur ""',
    `  capture quietly graph export "${root}/current.svg", as(svg) replace`,
    "  if _rc == 0 {",
    `    capture quietly checksum "${root}/current.svg"`,
    "    if _rc == 0 local __codex_graph_ck \"`r(checksum)' `r(filelen)'\"",
    "  }",
  ];
  for (const entry of entries) {
    const file = stataPath(entry.file);
    lines.push(`  capture quietly graph display ${entry.graphName}`);
    lines.push(`  capture quietly graph export "${file}", as(svg) replace`);
    lines.push("  if _rc == 0 & \"`__codex_graph_ck'\" != \"\" & \"`__codex_graph_cur'\" == \"\" {");
    lines.push(...checksumMatch(file, entry.graphName));
    lines.push("  }");
  }
  const rest = (others || []).filter((name) => !entries.some((entry) => entry.graphName === name));
  if (rest.length) {
    lines.push(
      "  if \"`__codex_graph_ck'\" != \"\" & \"`__codex_graph_cur'\" == \"\" {",
      `    foreach __codex_graph_name in ${rest.join(" ")} {`,
      "      if \"`__codex_graph_cur'\" == \"\" {",
      "        capture quietly graph display `__codex_graph_name'",
      `        capture quietly graph export "${root}/current-probe.svg", as(svg) replace`,
      "        if _rc == 0 {",
      ...checksumMatch(`${root}/current-probe.svg`, "`__codex_graph_name'").map((line) => "    " + line),
      "        }",
      "      }",
      "    }",
      "  }",
    );
  }
  lines.push("  if \"`__codex_graph_cur'\" != \"\" capture quietly graph display `__codex_graph_cur'");
  return lines;
}

module.exports = { CLOCK, analyzeGraphCode, clockLine, parseInventory, changedGraphs, exportLines };
