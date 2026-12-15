#!/usr/bin/env node
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const fingerprint = require("./finalize_bundle_identity");

const MARKER = "/* Workbench 0.2.2 L2: re-validate datasetOnly restore after reconnect */";

const HELPER_ANCHOR = '__codexL2RestoreCode=(__codexCkpt&&__codexCkpt.restoreCode)?__codexCkpt.restoreCode(__snapshot,__codexStataString,{datasetOnly:true}):__restoreCode;/* codex patch rc.7.35: monotonic escalation ladder */';
const HELPER_ADDITION =
  'let __codexL2FreshRestore=()=>{let __c=(__codexCkpt&&__codexCkpt.restoreCode)?__codexCkpt.restoreCode(__snapshot,__codexStataString,{datasetOnly:true}):"";'
  + 'let __p=(__codexCkpt&&__codexCkpt.restorePlan)?__codexCkpt.restorePlan(__c,true):{dispatch:Boolean(__c&&__c!=="exit 459\\n")};'
  + 'if(!__p.dispatch)throw new Error((__p.restore&&__p.restore.error)||"hard-fallback pre-run checkpoint failed re-validation after reconnect");'
  + '__codexL2Downgrade=(__codexCkpt&&__codexCkpt.restoreDowngradeSummary)?__codexCkpt.restoreDowngradeSummary(__snapshot):null;'
  + 'return __c};'
  + MARKER;

const FIRST_L2_BEFORE = 'Promise.resolve(__codexGuardWrap(globalThis.__codexExecGuardRef.POLICY.RECOVERY,"soft-stop-hard-restore-"+String(__runId||Date.now()),()=>zg.runSelection(__codexL2RestoreCode,{normalizeResult:!0,includeGraphs:!1,runId:"soft-stop-hard-restore-"+String(__runId||Date.now())}),{sourceMode:"recovery"}))';
const FIRST_L2_AFTER = 'Promise.resolve((__codexL2RestoreCode=__codexL2FreshRestore(),__codexGuardWrap(globalThis.__codexExecGuardRef.POLICY.RECOVERY,"soft-stop-hard-restore-"+String(__runId||Date.now()),()=>zg.runSelection(__codexL2RestoreCode,{normalizeResult:!0,includeGraphs:!1,runId:"soft-stop-hard-restore-"+String(__runId||Date.now())}),{sourceMode:"recovery"})))';

const RETRY_L2_BEFORE = 'Promise.resolve(__codexGuardWrap(globalThis.__codexExecGuardRef.POLICY.RECOVERY,"soft-stop-hard-restore-retry-"+String(__runId||Date.now()),()=>zg.runSelection(__codexL2RestoreCode,{normalizeResult:!0,includeGraphs:!1,runId:"soft-stop-hard-restore-retry-"+String(__runId||Date.now())}),{sourceMode:"recovery"}))';
const RETRY_L2_AFTER = 'Promise.resolve((__codexL2RestoreCode=__codexL2FreshRestore(),__codexGuardWrap(globalThis.__codexExecGuardRef.POLICY.RECOVERY,"soft-stop-hard-restore-retry-"+String(__runId||Date.now()),()=>zg.runSelection(__codexL2RestoreCode,{normalizeResult:!0,includeGraphs:!1,runId:"soft-stop-hard-restore-retry-"+String(__runId||Date.now())}),{sourceMode:"recovery"})))';

const pairs = [
  [HELPER_ANCHOR, HELPER_ANCHOR + HELPER_ADDITION],
  [FIRST_L2_BEFORE, FIRST_L2_AFTER],
  [RETRY_L2_BEFORE, RETRY_L2_AFTER],
];

function transform(source, reverse, options) {
  const applied = source.includes(MARKER);
  if (reverse && !applied) throw new Error("missing L2 fresh restore patch");
  for (const [original, changed] of pairs) {
    const anchor = applied ? changed : original;
    if (source.split(anchor).length !== 2) {
      throw new Error("missing or ambiguous L2 fresh restore anchor: " + anchor.slice(0, 100));
    }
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
  const old = fs.readFileSync(file, "utf8");
  const result = patchBundle(old);
  if (old !== result) fs.writeFileSync(file, result, "utf8");
  console.log(JSON.stringify({ changed: old !== result, installed: false }));
}

module.exports = { MARKER, patchBundle, revertBundle };
