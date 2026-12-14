#!/usr/bin/env node
"use strict";
// Workbench 0.2.2 A1+A2. Every run source (Run Selection, Run File, visible
// bridge, terminal input) takes the same silent graph baseline before the run
// and one delta export after it. Nothing is inserted into user code, so an
// unnamed graph replaces the previous one exactly like the native Graph
// window, and Run File no longer appends a post-do export tail that reset
// _rc/r() and re-exported graphs from earlier runs. The inventory and export
// probes run inside the shared probe shell (stata_probe_shell_core.js) and
// leave the user's _rc and r() as the user run left them.
const fs = require("node:fs");
const path = require("node:path");
const fingerprint = require("./finalize_bundle_identity");
const MARKER = "/* Workbench 0.2.2 A1: one silent graph baseline and post-run delta export for every source */";
const SHELL = 'require("../scripts/stata_probe_shell_core")';
const DELTA = 'require("../scripts/graph_delta_core")';
const lines = (...items) => items.join("\n");

// Run Selection, the visible bridge and the Run File fallback no longer
// instrument code per graph statement.
const INLINE_GATE_BEFORE = "    if (trimmed && includeGraphs && isGraphSnapshotSource && !suppressInlineSnapshot) {";
const INLINE_GATE_AFTER = "    if (false && trimmed && includeGraphs && isGraphSnapshotSource && !suppressInlineSnapshot) {" + MARKER;
// Run File: the retained inline snapshot branch is off, and the inline
// fallback is not prepared at all (no instrumented temp copy is written).
const RUNFILE_INLINE_A_BEFORE = String.raw`    if (!/^\s*#delimit\s+;/im.test(sourceText) && !__codexIsComplexManualSelection(sourceText)) {/* codex patch v7.93`;
const RUNFILE_INLINE_A_AFTER = String.raw`    if (false && !/^\s*#delimit\s+;/im.test(sourceText) && !__codexIsComplexManualSelection(sourceText)) {/* codex patch v7.93`;
const RUNFILE_INLINE_B_BEFORE = '    const graphPrepared = __codexPrepareGraphRunCode(__codexHumanFileFallbackSourceText, runId, "human-file", cwd);';
const RUNFILE_INLINE_B_AFTER = "    const graphPrepared = null;";

const GRAPH_COMMAND_COUNT = String.raw`    const graphCommandCount = (__codexRunFileSourceText.match(/^\s*(twoway|scatter|line|connected|area|histogram|kdensity|coefplot|graph\s+(twoway|combine|bar|box|dot|matrix|pie|hbar|heatmap))\b/img) || []).length;`;
const HAS_DOCUMENT_OUTPUT = String.raw`      hasDocumentOutput: /\bputdocx\b|\bputpdf\b|\bputexcel\b|\bp_tdocx\b/i.test(sourceText),`;
// Run File runs the (possibly named-graph-activated) do-file unmodified.
const RUNFILE_EXPORT_BEFORE = lines(
  "    const runFileExport = __codexBuildRunFileGraphExportCode(__codexHumanFileRunPath, runId);",
  GRAPH_COMMAND_COUNT,
  "    const prepared = {",
  "      runId,",
  '      source: "human-file",',
  "      cwd: cwd || null,",
  '      mode: "inline-snapshot",',
  "      captureBaseline: false,",
  "      graphCommandCount,",
  "      snapshotRoot: runFileExport.snapshotRoot,",
  "      manifestPath: runFileExport.manifestPath,",
  "      completionMarker: null,",
  "      sourceRewriteDisabled: true,",
  '      sourceRewriteScope: "human-file-post-do-export",',
  "      startedAt,",
  "      prepareMs: Date.now() - startedAt,",
  HAS_DOCUMENT_OUTPUT,
  "      code: runFileExport.code",
  "    };",
  "    if (runId) __codexPreparedGraphRuns.set(runId, prepared);",
  "    __codexGraphMark({",
  '      lastGraphExportMode: "human-file-post-do-export",',
  "      lastGraphPrepareMs: prepared.prepareMs,",
  "      lastSnapshotManifestPath: prepared.manifestPath,",
  '      lastBatchSource: "human-file-post-do-export-prepared",',
  "      sourceRewriteDisabled: true,",
  '      sourceRewriteScope: "human-file-post-do-export",',
  '      lastGraphCaptureOwner: "workbench-helper-runfile-post-do-export",',
);
const RUNFILE_EXPORT_AFTER = lines(
  "    const runFileCode = 'do \"' + __codexStataString(__codexHumanFileRunPath) + '\"';",
  `    const graphCommandCount = ${DELTA}.analyzeGraphCode(__codexRunFileSourceText).graphCommandCount;`,
  "    const prepared = {",
  "      runId,",
  '      source: "human-file",',
  "      cwd: cwd || null,",
  '      mode: "native-delta-export",',
  "      captureBaseline: true,",
  "      graphCommandCount,",
  "      snapshotRoot: null,",
  "      manifestPath: null,",
  "      completionMarker: null,",
  "      sourceRewriteDisabled: true,",
  '      sourceRewriteScope: "human-file-native-delta",',
  "      startedAt,",
  "      prepareMs: Date.now() - startedAt,",
  HAS_DOCUMENT_OUTPUT,
  "      code: runFileCode",
  "    };",
  "    if (runId) __codexPreparedGraphRuns.set(runId, prepared);",
  "    __codexGraphMark({",
  '      lastGraphExportMode: "human-file-native-delta",',
  "      lastGraphPrepareMs: prepared.prepareMs,",
  "      lastSnapshotManifestPath: null,",
  '      lastBatchSource: "human-file-native-delta-prepared",',
  "      sourceRewriteDisabled: true,",
  '      sourceRewriteScope: "human-file-native-delta",',
  '      lastGraphCaptureOwner: "workbench-helper-delta",',
);
// The post-do export tail builder has no caller left.
const TRIM_HEADER = "function __codexTrimTrailingRunFileNonExecutable(text) {";
const RUNFILE_EXPORT_FUNCTION_BEFORE = lines(
  "function __codexBuildRunFileGraphExportCode(filePath, runId) {",
  '  const snapshotRoot = rg.join(require("os").tmpdir(), "codex-runfile-graphs-" + String(runId || Date.now()).replace(/[^A-Za-z0-9_.-]+/g, "_"));',
  "  try { JA.mkdirSync(snapshotRoot, { recursive: true }); } catch {}",
  "  const stataDir = __codexStataString(snapshotRoot);",
  '  const manifestPath = rg.join(snapshotRoot, "manifest.tsv");',
  "  const stataFile = __codexStataString(filePath);",
  "  const code = [",
  "    'do \"' + stataFile + '\"',",
  '    "",',
  '    "capture noisily {",',
  '    "  local __codex_graph_dir \\"" + stataDir + "\\"",',
  '    "  capture mkdir \\"`__codex_graph_dir\'\\"",',
  '    "  capture file close __codex_graph_manifest",',
  '    "  capture file open __codex_graph_manifest using \\"`__codex_graph_dir\'/manifest.tsv\\", write replace",',
  '    "  capture quietly graph dir, memory",',
  '    "  local __codex_graph_list \\"`r(list)\'\\"",',
  '    "  local __codex_graph_seq = 0",',
  '    "  foreach __codex_graph_name of local __codex_graph_list {",',
  '    "    local __codex_graph_seq = `__codex_graph_seq\' + 1",',
  '    "    local __codex_graph_index : display %03.0f `__codex_graph_seq\'",',
  '    "    local __codex_graph_export \\"`__codex_graph_dir\'/graph_`__codex_graph_index\'_`__codex_graph_name\'.svg\\"",',
  '    "    capture quietly graph display `__codex_graph_name\'",',
  '    "    capture quietly graph export \\"`__codex_graph_export\'\\", as(svg) replace",',
  '    "    if (_rc == 0) {",',
  '    "      capture file write __codex_graph_manifest \\"`__codex_graph_seq\'\\" _tab \\"`__codex_graph_name\'\\" _tab \\"`__codex_graph_export\'\\" _n",',
  '    "    }",',
  '    "  }",',
  '    "  capture file close __codex_graph_manifest",',
  '    "}",',
  '    ""',
  '  ].join("\\n");',
  "  return { code, snapshotRoot, manifestPath };",
  "}",
  "",
  "",
) + TRIM_HEADER;
// The graph inventory probe already holds r(); the wrapper keeps the entry rc.
const INVENTORY_START_BEFORE = lines("  const probeCode = [", '    "nobreak {",', '    "tempname __codex_gi_r __codex_gi_fh",');
const INVENTORY_START_AFTER = lines("  const probeCode = " + SHELL + ".rcTransparent([", '    "nobreak {",', '    "tempname __codex_gi_r __codex_gi_fh",');
const INVENTORY_END_BEFORE = lines('    "if `__codex_gi_close_rc\' != 0 exit `__codex_gi_close_rc\'",', '    "",', '  ].join("\\n");');
const INVENTORY_END_AFTER = lines('    "if `__codex_gi_close_rc\' != 0 exit `__codex_gi_close_rc\'",', '    "",', '  ].join("\\n"));');
// The post-run export (graph display/export clear r()) runs in the full shell.
// The guard wiring pins the exportCode line byte for byte, so the shell wraps the call argument.
const EXPORT_BEFORE = "()=>zg.runSelection(exportCode, {";
const EXPORT_AFTER = "()=>zg.runSelection(" + SHELL + ".probeShell(exportCode), {";

// Same-second redraws and the current graph (graph_delta_core.js).
const SHOULD_INCLUDE_BEFORE = lines(
  "function __codexShouldIncludeGraphs(code) {",
  "  try {",
  '    const text = String(code || "");',
  "    if (!text.trim()) return false;",
  "    const stripped = text",
  '      .replace(/\\/\\*[\\s\\S]*?\\*\\//g, "")',
  "      .split(/\\r?\\n/)",
  '      .map((line) => line.replace(/\\/\\/.*$/, "").trim())',
  '      .filter((line) => line && !line.startsWith("*"))',
  '      .join("\\n");',
  "    if (!stripped.trim()) return false;",
  "    if (/^\\s*(do|run)\\s+[\"`']?[^\"\\r\\n]+/im.test(stripped)) return true;",
  "    if (/^\\s*(twoway|scatter|line|connected|area|histogram|kdensity|coefplot)\\b/im.test(stripped)) return true;",
  "    if (/^\\s*graph\\s+(twoway|combine|bar|box|dot|matrix|pie|hbar|heatmap)\\b/im.test(stripped)) return true;",
  "    return false;",
  "  } catch {",
  "    return true;",
  "  }",
  "}",
);
const SHOULD_INCLUDE_AFTER = lines(
  "function __codexShouldIncludeGraphs(code) {",
  `  return ${DELTA}.analyzeGraphCode(code).includeGraphs;`,
  "}",
);
const GI_WRITE = String.raw`    "        file write ` + "`__codex_gi_fh'" + String.raw` \"` + "`__codex_gi_i'" + String.raw`\" _tab \"` + "`__codex_gi_name'" + String.raw`\" _tab \"` + "`__codex_gi_sig'" + String.raw`\" _n",`;
const CLOCK_BEFORE = lines(GI_WRITE, '    "    }",', '    "}",', '    "local __codex_gi_rc = _rc",');
const CLOCK_AFTER = lines(GI_WRITE, '    "    }",', "    " + DELTA + '.clockLine("__codex_gi_fh"),', '    "}",', '    "local __codex_gi_rc = _rc",');
const PARSE_BEFORE = lines(
  "    const seen = new Set();",
  '    return (text ? text.replace(/\\r?\\n$/, "").split(/\\r?\\n/) : []).map((line, index) => {',
  '      const parts = line.split("\\t");',
  "      const sequence = Number(parts[0]);",
  "      const graphName = parts[1];",
  "      if (parts.length < 3 || sequence !== index + 1 || !graphName || seen.has(graphName)) {",
  '        throw new Error("invalid graph inventory manifest");',
  "      }",
  "      seen.add(graphName);",
  '      return { sequence, graphName, signature: parts.slice(2).join("\\t") };',
  "    });",
);
const PARSE_AFTER = "    return " + DELTA + ".parseInventory(text);";
const CHANGED_BEFORE = lines("    const changed = postInventory",
  '      .filter((entry) => baselineMap.get(entry.graphName) !== (entry.signature || ""))');
const CHANGED_AFTER = "    const changed = " + DELTA + ".changedGraphs(baseline, postInventory, __codexPreparedGraphRuns.get(runId))";
const EXPORT_LINES_BEFORE = lines(
  "    const exportLines = [",
  "      'capture noisily {',",
  "      '  local __codex_graph_dir \"' + stataDir.replace(/\"/g, '\"\"') + '\"',",
  "    ];",
  "    for (const entry of changed) {",
  '      const sequence = String(entry.sequence).padStart(3, "0");',
  "      const safeName = __codexGraphSafeFileName(entry.graphName);",
  "      const exportPath = `${stataDir}/graph_${sequence}_${safeName}.svg`;",
  "      exportLines.push(`  capture quietly graph display ${entry.graphName}`);",
  '      exportLines.push(`  capture quietly graph export "${exportPath}", as(svg) replace`);',
  "    }",
  '    exportLines.push("}");',
);
const EXPORT_LINES_AFTER = lines(
  "    const exportLines = " + DELTA + ".exportLines(changed.map((entry) => ({ graphName: entry.graphName,",
  '      file: `${stataDir}/graph_${String(entry.sequence).padStart(3, "0")}_${__codexGraphSafeFileName(entry.graphName)}.svg` })),',
  "      stataDir, postInventory.map((entry) => entry.graphName));",
  '    exportLines.push("}");',
);
const ARTIFACT_BEFORE = lines(
  "        label: `${entry.sequence}. ${entry.graphName}`,",
  "        name: entry.graphName,",
  "        sequence: entry.sequence,",
  '        type: "graph",',
  '        source: "manual-post-export"',
);
const ARTIFACT_AFTER = lines(
  '        label: `${entry.sequence}. ${entry.graphName}` + (entry.unconfirmed ? " (unconfirmed: redrawn within the same second)" : ""),',
  "        name: entry.graphName,",
  "        sequence: entry.sequence,",
  '        type: "graph",',
  '        source: "manual-post-export",',
  "        unconfirmed: !!entry.unconfirmed",
);
const MARK_BEFORE = '        lastGraphExportMode: "delta-export",';
const MARK_AFTER = '        lastGraphExportMode: "delta-export",\n        unconfirmedGraphCount: artifacts.filter((artifact) => artifact.unconfirmed).length,';

const PAIRS = [
  [INLINE_GATE_BEFORE, INLINE_GATE_AFTER],
  [RUNFILE_INLINE_A_BEFORE, RUNFILE_INLINE_A_AFTER],
  [RUNFILE_INLINE_B_BEFORE, RUNFILE_INLINE_B_AFTER],
  [RUNFILE_EXPORT_BEFORE, RUNFILE_EXPORT_AFTER],
  [RUNFILE_EXPORT_FUNCTION_BEFORE, TRIM_HEADER],
  [INVENTORY_START_BEFORE, INVENTORY_START_AFTER],
  [INVENTORY_END_BEFORE, INVENTORY_END_AFTER],
  [EXPORT_BEFORE, EXPORT_AFTER],
  [CLOCK_BEFORE, CLOCK_AFTER],
  [PARSE_BEFORE, PARSE_AFTER],
  [CHANGED_BEFORE, CHANGED_AFTER],
  [EXPORT_LINES_BEFORE, EXPORT_LINES_AFTER],
  [ARTIFACT_BEFORE, ARTIFACT_AFTER],
  [MARK_BEFORE, MARK_AFTER],
  [SHOULD_INCLUDE_BEFORE, SHOULD_INCLUDE_AFTER],
];

function unique(source, text) {
  if (source.split(text).length !== 2) throw new Error("missing or ambiguous native graph delta anchor");
}

function patchBundle(source, options = {}) {
  if (source.includes(MARKER)) {
    for (const [, after] of PAIRS) unique(source, after);
    if (source.includes("__codexBuildRunFileGraphExportCode")) throw new Error("post-do graph export tail still present");
  } else {
    for (const [before] of PAIRS) unique(source, before);
    for (const [before, after] of PAIRS) source = source.replace(before, () => after);
  }
  return options.finalize === false ? source : fingerprint.finalize(source).text;
}

function revertBundle(source, options = {}) {
  for (const [, after] of PAIRS) unique(source, after);
  for (const [before, after] of [...PAIRS].reverse()) source = source.replace(after, () => before);
  return options.finalize === false ? source : fingerprint.finalize(source).text;
}

if (require.main === module) {
  const file = path.join(__dirname, "..", "dist", "extension.js");
  const before = fs.readFileSync(file, "utf8"), after = patchBundle(before);
  if (before !== after) fs.writeFileSync(file, after);
  console.log(JSON.stringify({ changed: before !== after, installed: false }));
}

module.exports = { MARKER, PAIRS, patchBundle, revertBundle };
