#!/usr/bin/env node
"use strict";
// Workbench 0.2.2 D0. Free disk space is sampled twice before a run: once at
// admission (disk_admission_core.admit) and once right before the pre-run
// checkpoint writes, where a Stata-side peak gate measures the checkpoint's
// upper bound and writes nothing when free space after it would be at or
// below 20 GB (stop_checkpoint_core.peakGateCode). An Agent run is then
// refused before dispatch (HTTP 507, REFUSED_NOT_DISPATCHED,
// low-disk-no-checkpoint) unless the request carries the user's words in
// userAction; a person's Run File and the internal recovery smoke run without
// a checkpoint and the run's card says so. Stop on such a run interrupts it
// and reports INTERRUPTED_NOT_RESTORED without locking the session. The soft
// Stop restore guards also get the byte-aware deadline from escalationLadder
// (execution_guard.extendRecoveryLimit), because the guard's fixed 60 s/300 s
// limit would cut a large-dataset restore before its own deadline.
const fs = require("node:fs");
const path = require("node:path");
const fingerprint = require("./finalize_bundle_identity");
const MARKER = "/* Workbench 0.2.2 D0: two-sample disk admission before the pre-run checkpoint */";
const DISK = 'require("../scripts/disk_admission_core")';
const EXTEND = "globalThis.__codexExecGuardRef&&globalThis.__codexExecGuardRef.extendRecoveryLimit";
const extend = (rid, ms) => `try{__runId&&${EXTEND}&&globalThis.__codexExecGuardRef.extendRecoveryLimit(${rid}+String(__runId),${ms})}catch{}`;

// Visible bridge (Agent requests and the recovery smoke).
const BRIDGE_ADMIT_BEFORE = "let __codexBridgePreRunSnapshot=null;try{";
const BRIDGE_ADMIT_AFTER = BRIDGE_ADMIT_BEFORE + MARKER +
  `let __codexBridgeDiskAdmission=${DISK}.admit({route:(globalThis.__codexLastAcquireDecision&&globalThis.__codexLastAcquireDecision.ok&&(globalThis.__codexLastAcquireDecision.runId===(__runId||null)||globalThis.__codexLastAcquireDecision.runId===(__run||null))&&globalThis.__codexLastAcquireDecision.kind)==="recovery-smoke"?"internal":"agent",` +
  'dir:globalThis.__codexWindowTempDir,userAction:__p.userAction,runId:__run,sourceMode:"visible-bridge"});';
const BRIDGE_BEGIN_BEFORE = 'stataString:__codexStataString,cwd:__cwd,sourceMode:"visible-bridge"});return __codexBridgeAtomic.snapshotReady}';
const BRIDGE_BEGIN_AFTER = 'stataString:__codexStataString,cwd:__cwd,sourceMode:"visible-bridge",disk:__codexBridgeDiskAdmission});return __codexBridgeAtomic.snapshotReady}';
const BRIDGE_STAT_BEFORE = "Object.assign(__codexBridgePreRunSnapshot,{bytes:JA.statSync(__snapshotPath).size,";
const BRIDGE_STAT_AFTER = "Object.assign(__codexBridgePreRunSnapshot,{bytes:JA.existsSync(__snapshotPath)?JA.statSync(__snapshotPath).size:null,";
const BRIDGE_FENCE = 'globalThis.__codexPreRunStopFence&&globalThis.__codexPreRunStopFence("enrich",__codexEnrichStage,__run,"visible-bridge",__codexBridgeResetGeneration);';
const BRIDGE_ENFORCE_AFTER = BRIDGE_FENCE +
  `try{${DISK}.enforce(__codexBridgePreRunSnapshot,{notify:(__t)=>{__run&&Gg.appendStreamingLog(__run,__t)}})}` +
  "catch(__codexDiskRefusal){try{globalThis.__codexStopCheckpointRef.cleanup(__codexBridgePreRunSnapshot)}catch{}throw __codexDiskRefusal}";
const BRIDGE_RESPONSE_BEFORE = "/* codex patch rc.7: lifecycle release proof */lifecycle:__codexExecution.publicLifecycle(globalThis.__codexBridgeState||{}),patch:__patch})}catch(e){";
const BRIDGE_RESPONSE_AFTER = `diskAdmission:${DISK}.publicDecision(__codexBridgePreRunSnapshot),` + BRIDGE_RESPONSE_BEFORE;

// Run File (a person's run: never refused, warned on the card).
const HUMAN_ADMIT_BEFORE = "let __codexHumanFilePreRunSnapshot=null;try{";
const HUMAN_ADMIT_AFTER = HUMAN_ADMIT_BEFORE +
  `let __codexHfDiskAdmission=${DISK}.admit({route:"human",dir:globalThis.__codexWindowTempDir,runId:r,sourceMode:"human-file"});`;
const HUMAN_BEGIN_BEFORE = 'stataString:__codexStataString,cwd:C,sourceMode:"human-file"});return __codexHfAtomic.snapshotReady}';
const HUMAN_BEGIN_AFTER = 'stataString:__codexStataString,cwd:C,sourceMode:"human-file",disk:__codexHfDiskAdmission});return __codexHfAtomic.snapshotReady}';
const HUMAN_STAT_BEFORE = "Object.assign(__codexHumanFilePreRunSnapshot,{bytes:JA.statSync(__snapshotPath).size,";
const HUMAN_STAT_AFTER = "Object.assign(__codexHumanFilePreRunSnapshot,{bytes:JA.existsSync(__snapshotPath)?JA.statSync(__snapshotPath).size:null,";
const HUMAN_FENCE = 'globalThis.__codexPreRunStopFence&&globalThis.__codexPreRunStopFence("enrich",__codexHfEnrichStage,r,"human-file",__codexHumanFileResetGeneration);';
const HUMAN_ENFORCE_AFTER = HUMAN_FENCE +
  `${DISK}.enforce(__codexHumanFilePreRunSnapshot,{notify:(__t)=>{r&&Gg.appendStreamingLog(r,__t)}});`;

// Soft Stop: a skipped checkpoint is not an expected snapshot, the
// snapshotless restore carries the label, and the message says what happened.
const EXPECT_BEFORE = '__expected=!!(__snapshot&&typeof __snapshot.path==="string"&&__snapshot.path);return{runId:__runId==null?null:String(__runId),snapshotExpected:__expected,snapshotPath:(__snapshot&&__snapshot.path)||null,snapshotClass:__expected?"registered":null,';
const EXPECT_AFTER = '__skipped=!!(__snapshot&&__snapshot.checkpoint==="skipped-low-disk"),__expected=!__skipped&&!!(__snapshot&&typeof __snapshot.path==="string"&&__snapshot.path);return{runId:__runId==null?null:String(__runId),snapshotExpected:__expected,snapshotPath:(__snapshot&&__snapshot.path)||null,snapshotClass:__expected?"registered":(__skipped?"skipped-low-disk":null),';
const SNAPSHOTLESS_BEFORE = '__restore={ok:true,skipped:"no pre-run dataset snapshot",quiescenceProbe:{ok:true,';
const SNAPSHOTLESS_AFTER = '__restore={ok:true,skipped:"no pre-run dataset snapshot",checkpoint:(__snapshot&&__snapshot.checkpoint)||null,quiescenceProbe:{ok:true,';
const STOP_MESSAGE_BEFORE = 'g&&g.ok===false?"Stata Workbench Stop required hard recovery; inspect /status before continuing.":';
const STOP_MESSAGE_AFTER = STOP_MESSAGE_BEFORE +
  'g&&g.recoveryClass==="INTERRUPTED_NOT_RESTORED"?"Stata Workbench stopped the run. No pre-run checkpoint was written (low disk), so data in memory was not rolled back.":';

// Byte-aware RECOVERY guard deadlines for L1, L2 and the L2 retry.
const L1_BEFORE = "else if(__snapshot&&__snapshot.path&&JA.existsSync(__snapshot.path)){let __restoreCode=";
const L1_AFTER = "else if(__snapshot&&__snapshot.path&&JA.existsSync(__snapshot.path)){" +
  extend('"soft-stop-restore-"', "globalThis.__codexStopCheckpointRef.restoreTimeoutMs(__snapshot)") + "let __restoreCode=";
const L2_BEFORE = 'throw new Error("hard-fallback reconnect timed out after "+String(__codexL2ReconnectMs)+"ms");if(__reconnectAttempt.error)throw new Error(__reconnectAttempt.error);let __retryAttempt=';
const L2_AFTER = 'throw new Error("hard-fallback reconnect timed out after "+String(__codexL2ReconnectMs)+"ms");if(__reconnectAttempt.error)throw new Error(__reconnectAttempt.error);' +
  extend('"soft-stop-hard-restore-"', "__codexL2RestoreMs") + "let __retryAttempt=";
const RETRY_BEFORE = 'throw new Error("stale-reconnect retry timed out after "+String(__codexL2ReconnectMs)+"ms");if(__reconnectAttempt.error)throw new Error(__reconnectAttempt.error);__retryAttempt=';
const RETRY_AFTER = 'throw new Error("stale-reconnect retry timed out after "+String(__codexL2ReconnectMs)+"ms");if(__reconnectAttempt.error)throw new Error(__reconnectAttempt.error);' +
  extend('"soft-stop-hard-restore-retry-"', "__codexL2RestoreMs") + "__retryAttempt=";

const PAIRS = [
  [BRIDGE_ADMIT_BEFORE, BRIDGE_ADMIT_AFTER],
  [BRIDGE_BEGIN_BEFORE, BRIDGE_BEGIN_AFTER],
  [BRIDGE_STAT_BEFORE, BRIDGE_STAT_AFTER],
  [BRIDGE_FENCE, BRIDGE_ENFORCE_AFTER],
  [BRIDGE_RESPONSE_BEFORE, BRIDGE_RESPONSE_AFTER],
  [HUMAN_ADMIT_BEFORE, HUMAN_ADMIT_AFTER],
  [HUMAN_BEGIN_BEFORE, HUMAN_BEGIN_AFTER],
  [HUMAN_STAT_BEFORE, HUMAN_STAT_AFTER],
  [HUMAN_FENCE, HUMAN_ENFORCE_AFTER],
  [EXPECT_BEFORE, EXPECT_AFTER],
  [SNAPSHOTLESS_BEFORE, SNAPSHOTLESS_AFTER],
  [STOP_MESSAGE_BEFORE, STOP_MESSAGE_AFTER],
  [L1_BEFORE, L1_AFTER],
  [L2_BEFORE, L2_AFTER],
  [RETRY_BEFORE, RETRY_AFTER],
];

function unique(source, text) {
  if (source.split(text).length !== 2) throw new Error("missing or ambiguous disk admission anchor");
}

function patchBundle(source, options = {}) {
  if (source.includes(MARKER)) {
    for (const [, after] of PAIRS) unique(source, after);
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
