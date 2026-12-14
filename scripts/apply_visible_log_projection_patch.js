#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const fingerprint = require("./finalize_bundle_identity");
const MARKER = "/* Workbench 0.2.2 A3: run-bound terminal log projection */";
const core = 'require("../scripts/visible_log_projection")';
const pairs = [];

// Only the dispatcher that generates a record can tag it. Preserve the
// payload verbatim, even when the author prints the active run's exact text.
const graphAppend = "preparedCode = __codexAppendCompletionMarker(preparedCode, completionMarker);";
pairs.push([graphAppend, 'preparedCode = preparedCode.replace(/\\s*$/, "") + "\\n#delimit cr\\n" + '
  + core + '.completionCommand(runId, sourceName) + "\\n";']);

for (const [id, code, marker, source, delimiter] of [
  ["e", "__codexSelectionBody", "__codexManualSelectionExactMarker", "manual-selection", true],
  ["__run", "__code", "__codexBridgeExactMarker", "visible-bridge", false],
  ["A.runId", "__codexTerminalCode", "__codexTerminalCompletionMarker", "terminal-input", false],
]) {
  const prefix = delimiter ? "\\n#delimit cr\\n" : "\\n";
  const old = 'if(' + marker + '&&!String(' + code + '||"").includes(' + marker + '))' + code + '=String(' + code
    + '||"").replace(/\\s*$/,"")+"' + prefix + 'display as text \\""+' + marker + '+"\\"\\n";';
  const cmd = core + '.completionCommand(' + id + ',"' + source + '")';
  const replace = 'if(' + marker + '){const __control=' + cmd + ';if(!String(' + code + '||"").trimEnd().endsWith(__control))'
    + code + '=String(' + code + '||"").trimEnd()+"' + prefix + '"+__control+"\\n";}';
  pairs.push([old, replace]);
}

for (const tail of ["JA.appendFileSync(__codexPreparedHumanFileRun.tempDoFile", "if(__codexHumanFileTempDoFile&&!__codexHumanFileUseSourceSelection)"]) {
  pairs.push(['let __markerLine="\\ndisplay as text \\""+__codexStataString(__codexHumanFileExactCompletionMarker)+"\\"\\n";' + tail,
    'let __markerLine="\\n"+' + core + '.completionCommand(r,"human-file")+"\\n";' + tail]);
}
// _postMessage is the common *display* boundary for onLog, the backed-up
// small-log render and final-result render. Preserve callback/receipt payloads.
pairs.push(['I.postMessage(A)}}static _flushPendingMessages()', 'I.postMessage(' + core + '.displayMessage(A))' + MARKER + '}}static _flushPendingMessages()']);
pairs.push(['let C=await g._logProvider(I,Q,B),E=C?.data||"";', 'let C=await ' + core + '.displayPage(g._logProvider.bind(g),A,I,Q,B),E=C?.data||"";']);
pairs.push(['r=Hag(n),a=JSON.stringify(B).replace(/</g,"\\\\u003c")', 'r=Hag(n),a=JSON.stringify(B.map(__e=>' + core + '.projectEntry(__e))).replace(/</g,"\\\\u003c")']);

// Stream full per-run logs from byte 0 so bound control sequences and duplicate
// markers beyond 64 KB are verified consistently across polling and release.
pairs.push(
  ['try{if(__logPath&&JA.existsSync(__logPath)){let __stat=JA.statSync(__logPath),__length=Math.min(__stat.size,65536),__start=Math.max(0,__stat.size-__length),__buffer=Buffer.alloc(__length),__fd=JA.openSync(__logPath,"r");try{if(__length)JA.readSync(__fd,__buffer,0,__length,__start)}finally{JA.closeSync(__fd)}__inspection=__codexExecution.inspectLogText(__buffer.toString("utf8"),__life.runId)}}catch{}',
   'try{if(__logPath&&JA.existsSync(__logPath))__inspection=__codexExecution.inspectLogFile(__logPath,__life.runId)}catch{}']
);
pairs.push(
  ['const __inspection=globalThis.__codexExecutionAdapter.inspectLogText(text,runId);',
   'const __inspection=perRunDiskEvidence&&state.logPath?globalThis.__codexExecutionAdapter.inspectLogFile(state.logPath,runId):globalThis.__codexExecutionAdapter.inspectLogText(text,runId);if(perRunDiskEvidence&&__inspection.finalizerEvidenceInvalid){const __l=globalThis.__codexExecutionAdapter.ensureLifecycle(globalThis.__codexBridgeState||{});if(globalThis.__codexExecutionAdapter.ownsLifecycle(__l,runId)&&!__l.releasedAt){__l.perRunCompletionMarkerVerified=false;__l.completionMarkerVerified=false;}}']
);

// Check the final log again at release: an early watchdog sample can precede
// a second marker, a truncated file, or the final log-path binding.
pairs.push(['if(__inspection&&__inspection.completionMarkerVerified)try{__codexExecution.recordPerRunCompletionMarker(s,Date.now(),__life.runId)}catch{}let __completion=',
  'if(__life.perRunEvidenceRequired&&(!__inspection||!__inspection.completionMarkerVerified)){__life.perRunCompletionMarkerVerified=false;__life.completionMarkerVerified=false;__life.perRunEvidenceFailure="PER_RUN_LOG_INCOMPLETE";}if(__inspection&&__inspection.completionMarkerVerified)try{__codexExecution.recordPerRunCompletionMarker(s,Date.now(),__life.runId)}catch{}let __completion=']);

function transform(source, reverse, options) {
  const applied = source.includes(MARKER);
  if (reverse && !applied) throw new Error("missing visible log projection patch");
  for (const [before, after] of pairs) {
    const anchor = applied ? after : before;
    if (source.split(anchor).length !== 2) throw new Error("missing or ambiguous projection anchor: " + anchor.slice(0, 90));
  }
  if (applied === reverse) {
    for (const [before, after] of (reverse ? [...pairs].reverse() : pairs)) source = source.replace(reverse ? after : before, () => reverse ? before : after);
  }
  return options.finalize === false ? source : fingerprint.finalize(source).text;
}
const patchBundle = (source, options = {}) => transform(source, false, options);
const revertBundle = (source, options = {}) => transform(source, true, options);
if (require.main === module) {
  const file = path.join(__dirname, "..", "dist", "extension.js");
  const before = fs.readFileSync(file, "utf8"), after = patchBundle(before);
  if (before !== after) fs.writeFileSync(file, after);
  console.log(JSON.stringify({ changed: before !== after, installed: false }));
}
module.exports = { MARKER, patchBundle, revertBundle };
