#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const fingerprint = require("./finalize_bundle_identity");
const MARKER = "/* Workbench 0.2.2 A1: session-private optional unnamed graph capture */";
const core = 'require("../scripts/optional_graph_capture")';
const config = '() => iA.workspace.getConfiguration("stataMcp")';
const plan = (text, native, source, file) => core + ".planFor(" + config + ", " + text + ", " + native + ", runId, " + source + ", globalThis.__codexNextSessionRef, " + file + ")";
const render = (rid, code) => core + ".materialize(__codexPreparedGraphRuns.get(" + rid + ")?.optionalGraph, " + code + ")";
const pairs = [];
const before = (anchor, addition) => pairs.push([anchor, addition + anchor]);
const after = (anchor, addition) => pairs.push([anchor, anchor + addition]);

// Reuse each dispatcher's prepared-run record. Availability is decided only
// after the guarded pre-run baseline has executed inside the selected engine.
const selection = '    if (completionMarker) {';
before(selection, '    const optionalGraph = !graphScan.doFilePath && preparedCode.replace(/\\r\\n/g, "\\n") === text.replace(/\\r\\n/g, "\\n") ? '
  + plan("text", "preparedCode", "sourceName", "false") + ' : null; ' + MARKER + '\n');
after('      source: sourceName,\n      cwd: cwd || null,\n      mode,', '\n      optionalGraph,');
// A known zero draw count makes the delta detector skip a same-second redraw.
pairs.push(['    let graphCommandCount = 0;\n    let snapshotRoot = null;',
  '    let graphCommandCount = includeGraphs ? (graphScan.doFilePath ? undefined : require("../scripts/graph_delta_core").analyzeGraphCode(text).graphCommandCount) : 0;\n    let snapshotRoot = null;']);
pairs.push(['function __codexPrepareHumanFileGraphRun(filePath, runId, cwd) {',
  'function __codexPrepareHumanFileGraphRun(filePath, runId, cwd, graphSource = "human-file") {']);
pairs.push(['__codexPrepareHumanFileGraphRun(__codexBridgeDoFile,__run,__cwd)',
  '__codexPrepareHumanFileGraphRun(__codexBridgeDoFile,__run,__cwd,"visible-bridge")']);
before('      code: runFileCode', '      optionalGraph: __codexHumanFileRunPath === filePath ? '
  + plan('sourceText', 'runFileCode', 'graphSource', 'true') + ' : null,\n');

// Install inside the existing guarded inventory request. Optional setup
// errors are captured inside the rc/r()-transparent probe, never swallowed
// from the guard/transport. No extra dispatch or competition with Stop.
after('async function __codexCaptureGraphInventory(cwd) {', '\n  const optionalGraph = arguments[1];');
before('    "    quietly graph dir, memory",\n    "    local __codex_gi_list',
  '    ...(optionalGraph ? ["    capture quietly {", ' + core + '.setup(optionalGraph), "    }"] : []),\n');
pairs.push(['      baseline = await __codexCaptureGraphInventory(cwd);',
  '      const optional = __codexPreparedGraphRuns.get(runId)?.optionalGraph;\n'
  + '      baseline = await __codexCaptureGraphInventory(cwd, optional);\n'
  + '      if (optional) ' + core + '.confirm(optional);']);

// Keep input and user files byte-for-byte native until the private helper is
// confirmed. The selection already has a transport copy and can reuse it.
before('try{let __codexManualSelectionPromise=', 'if(__codexPreparedGraphRuns.get(e)?.optionalGraph?.ready){'
  + 'const selected=' + render('e', '__codexSelectionBody') + ';'
  + 'try{require("fs").writeFileSync(__selPath,selected,"utf8");__execCode=\'do "\'+__selPath.split("\\\\").join("/")+\'"\';}catch{__execCode=selected}}');
before('try{let __codexBridgePromise=', '__code=' + render('__run', '__code') + ';');
before('let __codexHumanFilePromise=', '__codexHumanFileRunner=' + render('r', '__codexHumanFileRunner') + ';');
before('let __codexTerminalResult;', '__codexTerminalCode=' + render('A?.runId','__codexTerminalCode') + ';');

// On both paths emit earlier captured graphs in order before the final delta.
before('    if (!changed.length) {\n      __codexGraphMark(', '    const retained = ' + core + '.artifacts(__codexPreparedGraphRuns.get(runId)?.optionalGraph);\n');
after('      __codexGraphLog("manual post-run graph export found no current-run graph changes");',
  '\n      if (retained.length) __codexRouteArtifactsSafe(runId, retained, "unnamed-snapshot", 0);');
before('    if (artifacts.length) {\n      __codexGraphState = {', '    artifacts.unshift(...retained);\n');

function transform(source, reverse, options) {
  const applied = source.includes(MARKER);
  if (reverse && !applied) throw new Error("missing optional graph capture patch");
  for (const [original, changed] of pairs) {
    const anchor = applied ? changed : original;
    if (source.split(anchor).length !== 2) throw new Error("missing or ambiguous optional graph anchor: " + anchor.slice(0, 100));
  }
  if (applied === reverse) {
    for (const [original, changed] of reverse ? [...pairs].reverse() : pairs) {
      source = source.replace(reverse ? changed : original, () => reverse ? original : changed);
    }
  }
  return options.finalize === false ? source : fingerprint.finalize(source).text;
}
const patchBundle = (source, options = {}) => transform(source, false, options);
const revertBundle = (source, options = {}) => transform(source, true, options);
if (require.main === module) {
  const file = path.join(__dirname, "..", "dist", "extension.js");
  const old = fs.readFileSync(file, "utf8"), result = patchBundle(old);
  if (old !== result) fs.writeFileSync(file, result);
  console.log(JSON.stringify({ changed: old !== result, installed: false }));
}
module.exports = { MARKER, patchBundle, revertBundle };
