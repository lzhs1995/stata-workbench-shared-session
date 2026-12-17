"use strict";
const fingerprint = require("./finalize_bundle_identity");
const MARKER = "/* Workbench 0.2.2 exact marker fast release */";
const ingest = "if(__inspection.completionMarkerVerified&&perRunDiskEvidence){";
const interval = "    timer = setInterval(() => {\n      if (settled) return;";
const finish = "    }, pollMs);\n  });\n\n  return { state, recordLog, recordProgress, guard };";
const pairs = [
  ["            logPath: state.logPath || __life.logPath || null,\n            logSize: state.logSize >= 0 ? state.logSize : null",
    "            logPath: state.logPath || __life.logPath || null,\n            finalizerRc: state.finalizerRc,\n            logSize: state.logSize >= 0 ? state.logSize : null"],
  [String.raw`const match = value.match(/([A-Za-z]:(?:\\\\|\/)[^"'<>|]*?mcp_stata_[^"'<>|]*?\.log)/i);`,
    String.raw`const match = value.match(/(?:^|[\s"'=:])((?:[A-Za-z]:[\\/]|\/)[^"'<>|\r\n\t]*?[\\/]?mcp_stata_[^"'<>|\\/\r\n\t ]+\.log)(?=$|[\s"',;)])/i);`],
  ["      __codexResolveBaseResultIfReady();\n    }, (error) => {", `      const decision = globalThis.__codexExecutionAdapter.transportSettlementDecision(
        __codexBaseResult, globalThis.__codexExecutionAdapter.ensureLifecycle(globalThis.__codexBridgeState || {}));
      if (decision.release) { __codexResolveBaseResultIfReady(); return; }
      // Transport finished. Verify this run's on-disk finalizer immediately.
      // A late flush gets a bounded observation window, never a new dispatch.
      poll();
      if (!settled && !state.sawError) {
        let remaining = 10;
        const retry = () => {
          flushTimer = null;
          if (settled || state.sawError) return;
          poll();
          if (--remaining && !settled && !state.sawError) flushTimer = setTimeout(retry, 50);
        };
        flushTimer = setTimeout(retry, 50);
      }
    }, (error) => {`],
  ["  const ingestLogText = (text, updateActivity, perRunDiskEvidence = false) => {",
    `  ${MARKER}
  let requestExactCheck = () => {};
  const ingestLogText = (text, updateActivity, perRunDiskEvidence = false) => {`],
  [ingest, String.raw`
    // Callback text may wake the owner, but only its per-run log can prove success.
    const checkpoint = /^(?:pre-run-full-state-|soft-stop-(?:hard-)?restore-)/.test(runId) &&
      /^(?:\{(?:res|txt)\})*___CODEX_CHECKPOINT_(?:DONE|RESTORED)___\r?$/m.test(text);
    if (__inspection.finalizerEvidenceInvalid) state.sawExactCompletionMarker = false;
    else if ((__inspection.completionMarkerVerified || checkpoint) && !__inspection.rc) {
      state.sawExactCompletionMarker = true;
      if (!perRunDiskEvidence) requestExactCheck();
    }
    ${ingest}`],
  ["    const clear = () => {\n      if (timer) {", `    let exactTimer = null, flushTimer = null;
    const clear = () => {
      if (exactTimer !== null) clearTimeout(exactTimer);
      if (flushTimer !== null) clearTimeout(flushTimer);
      if (timer) {`],
  [interval, `    const poll = () => {
      if (settled) return;`],
  ["idleMs >= completionIdleMs)", "idleMs >= (state.sawExactCompletionMarker ? Math.min(completionIdleMs, 50) : completionIdleMs))"],
  [finish, `    };
    // The normal interval is 2–5 s. Wake it once on an exact record without
    // relaxing the transport, run ownership, error or disk evidence checks.
    requestExactCheck = () => {
      if (settled || state.sawError || exactTimer !== null || flushTimer !== null) return;
      exactTimer = setTimeout(() => {
        exactTimer = null;
        if (state.sawExactCompletionMarker && !state.sawError) poll();
      }, Math.min(completionIdleMs, 50));
    };
    timer = setInterval(poll, pollMs);
    if (state.sawExactCompletionMarker) requestExactCheck();
  });

  return { state, recordLog, recordProgress, guard };`],
];

function transform(source, reverse, options) {
  const applied = source.includes(MARKER);
  if (reverse && !applied) throw new Error("missing exact marker patch");
  for (const [before, after] of pairs) {
    const anchor = applied ? after : before;
    if (source.split(anchor).length !== 2) throw new Error("missing or ambiguous exact marker anchor: " + anchor.slice(0, 80));
  }
  if (reverse === applied) {
    for (const [before, after] of reverse ? [...pairs].reverse() : pairs)
      source = source.replace(reverse ? after : before, () => reverse ? before : after);
  }
  return options.finalize === false ? source : fingerprint.finalize(source).text;
}
const patchBundle = (source, options = {}) => transform(source, false, options);
const revertBundle = (source, options = {}) => transform(source, true, options);
module.exports = { MARKER, patchBundle, revertBundle };
