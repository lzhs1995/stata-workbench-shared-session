#!/usr/bin/env node
"use strict";

// Workbench 0.2.2 D0 bundle layer. Checks the packaged bundle and the same
// bundle with only this layer reverted (negative control):
//   A. layer replay order, exact inverse, idempotent, fail-closed
//   B. every name the inserted code reads resolves in the enclosing scopes
//   C. the soft Stop expectation, restore fence and Stop message run from the
//      bundle text: a skipped checkpoint is INTERRUPTED_NOT_RESTORED, unlocked
//   D. the RECOVERY deadline registrations use the guard's own run ids
// No Stata, VS Code or network is started.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const acorn = require("acorn");
const walk = require("acorn-walk");
const patch = require("./apply_disk_admission_patch");
const later = require("./later_bundle_patches");
const fingerprint = require("./finalize_bundle_identity");
const guardCancel = require("./guard_cancel_restore_core");
const G = require("./execution_guard");

const ROOT = path.join(__dirname, "..");
const bundle = fs.readFileSync(path.join(ROOT, "dist", "extension.js"), "utf8");
const reverted = patch.revertBundle(bundle);
let passed = 0;
function t(name, fn) { fn(); passed += 1; console.log("  ok  " + name); }

const BUILTINS = new Set(["require", "globalThis", "String", "Number", "Object", "Promise", "Date", "Math",
  "JSON", "Error", "Array", "Boolean", "undefined", "process", "Buffer", "console", "setTimeout"]);
const FUNCTION_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function patternNames(node, out) {
  if (!node) return out;
  if (node.type === "Identifier") out.push(node);
  else if (node.type === "ObjectPattern") for (const p of node.properties) patternNames(p.type === "RestElement" ? p.argument : p.value, out);
  else if (node.type === "ArrayPattern") for (const e of node.elements) patternNames(e, out);
  else if (node.type === "AssignmentPattern") patternNames(node.left, out);
  else if (node.type === "RestElement") patternNames(node.argument, out);
  return out;
}

function hoistedVars(body, out) {
  const visit = (node) => {
    if (!node || typeof node.type !== "string") return;
    if (FUNCTION_TYPES.has(node.type)) return;
    if (node.type === "VariableDeclaration" && node.kind === "var") {
      for (const d of node.declarations) patternNames(d.id, out);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value.type === "string") visit(value);
    }
  };
  visit(body);
  return out;
}

// Declarations owned by one scope node: [{ name, start, lexical }].
function declared(node) {
  const out = [];
  const lexical = (ids, isLexical) => ids.forEach((id) => out.push({ name: id.name, start: id.start, lexical: isLexical }));
  const statements = (list) => {
    for (const s of list || []) {
      if (s.type === "VariableDeclaration" && s.kind !== "var") lexical(s.declarations.flatMap((d) => patternNames(d.id, [])), true);
      if ((s.type === "FunctionDeclaration" || s.type === "ClassDeclaration") && s.id) lexical([s.id], false);
    }
  };
  if (node.type === "Program") { statements(node.body); lexical(hoistedVars(node, []), false); }
  if (node.type === "BlockStatement" || node.type === "StaticBlock") statements(node.body);
  if (node.type === "SwitchStatement") node.cases.forEach((c) => statements(c.consequent));
  if (FUNCTION_TYPES.has(node.type)) {
    lexical(node.params.flatMap((p) => patternNames(p, [])), false);
    if (node.type === "FunctionExpression" && node.id) lexical([node.id], false);
    lexical(hoistedVars(node.body, []), false);
  }
  if (node.type === "CatchClause" && node.param) lexical(patternNames(node.param, []), false);
  if ((node.type === "ForStatement" && node.init && node.init.type === "VariableDeclaration") ||
      ((node.type === "ForInStatement" || node.type === "ForOfStatement") && node.left.type === "VariableDeclaration")) {
    const decl = node.type === "ForStatement" ? node.init : node.left;
    lexical(decl.declarations.flatMap((d) => patternNames(d.id, [])), decl.kind !== "var");
  }
  return out;
}

function isReference(node, parent) {
  if (!parent) return true;
  if (parent.type === "MemberExpression" && parent.property === node && !parent.computed) return false;
  if ((parent.type === "Property" || parent.type === "MethodDefinition" || parent.type === "PropertyDefinition") &&
      parent.key === node && !parent.computed && !(parent.shorthand && parent.value === node)) return false;
  return true;
}

// Unresolved reads inside the [from, to) ranges: names that no enclosing
// scope declares (lexical declarations must precede the read).
function unresolved(source, ranges) {
  const ast = acorn.parse(source, { ecmaVersion: "latest", allowReturnOutsideFunction: true });
  const misses = [];
  const inside = (node) => ranges.some(([from, to]) => node.start >= from && node.end <= to);
  walk.fullAncestor(ast, (node, _state, ancestors) => {
    if (node.type !== "Identifier" || !inside(node)) return;
    const parent = ancestors[ancestors.length - 2];
    if (!isReference(node, parent) || BUILTINS.has(node.name)) return;
    const ok = ancestors.slice(0, -1).some((scope) => declared(scope).some((d) =>
      d.name === node.name && (!d.lexical || d.start <= node.start)));
    if (!ok) misses.push(node.name + "@" + node.start);
  });
  return misses;
}

function span(source, text) {
  const at = source.indexOf(text);
  assert.ok(at >= 0 && source.indexOf(text, at + 1) < 0, "anchor once: " + text.slice(0, 60));
  return [at, at + text.length];
}

function extract(source, start, end) {
  const a = source.indexOf(start);
  assert.ok(a >= 0, "extract start: " + start.slice(0, 60));
  const b = source.indexOf(end, a);
  assert.ok(b > a, "extract end: " + end.slice(0, 60));
  return source.slice(a, b);
}

console.log("[A] layer identity");
t("A.1 the rc.7 chain replays disk admission between native graph delta and the display and optional graph layers", () => {
  const sequence = ["./apply_native_graph_delta_patch", "./apply_disk_admission_patch",
    "./apply_visible_log_projection_patch", "./apply_terminal_run_cards_patch", "./apply_optional_graph_capture_patch"];
  const first = later.LATER.indexOf(sequence[0]);
  assert.ok(first >= 0);
  assert.deepEqual(later.LATER.slice(first, first + sequence.length), sequence);
  const chain = fs.readFileSync(path.join(__dirname, "apply_rc7_shared_execution_patch.js"), "utf8");
  const peel = chain.match(/for \(const name of (\[[^\]]+\])\)/);
  assert.ok(peel, "maintenance replay declares its peel order");
  const peeled = JSON.parse(peel[1]);
  const start = peeled.indexOf(sequence.at(-1));
  assert.ok(start >= 0);
  assert.deepEqual(peeled.slice(start, start + sequence.length), [...sequence].reverse(), "peeled in reverse replay order");
  let applied = -1;
  for (const name of sequence) {
    const at = chain.indexOf('require(' + JSON.stringify(name) + ').patchBundle(text');
    assert.ok(at > applied, name + " replay order");
    applied = at;
  }
  assert.ok(chain.indexOf('require("./finalize_bundle_identity").finalize(text)', applied) > applied);
});
t("A.2 sealed, exact inverse, idempotent", () => {
  assert.equal(fingerprint.verify(bundle).ok, true);
  assert.ok(bundle.includes(patch.MARKER) && !reverted.includes(patch.MARKER));
  assert.equal(patch.patchBundle(reverted), bundle, "revert/patch round trip is byte-exact");
  assert.equal(patch.patchBundle(bundle), bundle, "byte idempotence");
  assert.ok(!reverted.includes("disk_admission_core"), "negative control has no D0 code");
});
t("A.3 fail-closed on a missing or doubled anchor (corrupted_record)", () => {
  for (const [before] of patch.PAIRS) {
    assert.throws(() => patch.patchBundle(reverted.replace(before, ""), { finalize: false }), /disk admission anchor/);
    assert.throws(() => patch.patchBundle(reverted + before, { finalize: false }), /disk admission anchor/);
  }
  for (const [, after] of patch.PAIRS) {
    assert.throws(() => patch.revertBundle(bundle.replace(after, ""), { finalize: false }), /disk admission anchor/);
  }
});
t("A.4 the bundle's relative require reaches the packaged module", () => {
  assert.ok(fs.existsSync(path.join(ROOT, "scripts", "disk_admission_core.js")));
  assert.equal((bundle.match(/require\("\.\.\/scripts\/disk_admission_core"\)/g) || []).length, 5);
});

console.log("[B] scope");
const ranges = patch.PAIRS.map(([, after]) => span(bundle, after));
t("B.1 every name read by the inserted code resolves in the packaged bundle", () => {
  assert.deepEqual(unresolved(bundle, ranges), []);
});
t("B.2 schema_validation of the scope check: an undeclared name is reported", () => {
  const broken = bundle.replace("userAction:__p.userAction", "userAction:__pq.userAction");
  const misses = unresolved(broken, patch.PAIRS.map(([, after]) => span(broken, after.replace("__p.userAction", "__pq.userAction"))));
  assert.ok(misses.some((m) => m.startsWith("__pq@")), JSON.stringify(misses));
});
t("B.3 bridge disk admission route trusts only guard-confirmed recovery-smoke decisions", () => {
  const snippet = patch.PAIRS[0][1].slice(patch.PAIRS[0][0].length);
  const runRoute = (decision, pKind = "recovery-smoke") => {
    let captured = null;
    const ctx = {
      require: (id) => {
        assert.equal(id, "../scripts/disk_admission_core");
        return { admit: (opts) => { captured = opts; return opts; } };
      },
      __p: { kind: pKind, userAction: null },
      __runId: "codex_1",
      __run: "run_1",
      __codexWindowTempDir: "/tmp",
      __codexLastAcquireDecision: decision,
    };
    ctx.globalThis = ctx;
    vm.runInNewContext(snippet, ctx);
    return captured.route;
  };
  assert.equal(runRoute({ ok: true, runId: "codex_1", kind: "normal" }, "recovery-smoke"), "agent");
  assert.equal(runRoute({ ok: false, runId: "codex_1", kind: "recovery-smoke" }, "recovery-smoke"), "agent");
  assert.equal(runRoute({ ok: true, runId: "other_run", kind: "recovery-smoke" }, "recovery-smoke"), "agent");
  assert.equal(runRoute({ ok: true, runId: "codex_1", kind: "recovery-smoke" }, "normal"), "internal");
  assert.equal(runRoute({ ok: true, runId: "run_1", kind: "recovery-smoke" }, "normal"), "internal");
});

console.log("[C] Stop on a skipped checkpoint");
const checkpointCore = require("./stop_checkpoint_core");
function expectationFrom(source, snapshot) {
  const code = extract(source, "globalThis.__codexSoftStopExpectation=()=>{", "};globalThis.__codexSoftStopRestoreFence=") + "}";
  const ctx = { __codexExecution: { ensureLifecycle: () => ({ runId: "run-1" }) } };
  ctx.globalThis = ctx;
  ctx.__codexBridgeState = { runId: "run-1" };
  ctx.__codexPreRunSnapshots = new Map([["run-1", snapshot]]);
  vm.runInNewContext(code, ctx);
  return ctx.__codexSoftStopExpectation();
}
function snapshotlessRestore(source, snapshot) {
  // The quiescence-probe branch, not the earlier "Stata was still starting" one.
  const start = source.includes(patch.PAIRS[10][1]) ? patch.PAIRS[10][1] : patch.PAIRS[10][0];
  const code = extract(source, start, "}catch(__quiescenceError)");
  const ctx = { __snapshot: snapshot, __quiescenceResult: { rc: 0, logPath: null }, __quiescenceRan: true, __restore: null };
  vm.runInNewContext(code, ctx);
  return ctx.__restore;
}
function stopMessage(source, g) {
  const expr = extract(source, "g&&g.noop===true?", ')}catch(g){console.error("[Extension] Soft Stop failed:"');
  return vm.runInNewContext("(g)=>(" + expr + ")", { __codexContinuityLost: null })(g);
}
const skipped = { path: "/tmp/codex_prerun_agent_state_run-1.dta", runId: "run-1", checkpoint: "skipped-low-disk", payloadAdmitted: true };
const written = { path: "/tmp/codex_prerun_agent_state_run-1.dta", runId: "run-1", checkpoint: "write", payloadAdmitted: true };
t("C.1 expectation: a skipped checkpoint is not an expected snapshot; a written one still is", () => {
  const e = expectationFrom(bundle, skipped);
  assert.equal(e.snapshotExpected, false);
  assert.equal(e.snapshotClass, "skipped-low-disk");
  assert.equal(e.payloadDispatched, true);
  assert.equal(expectationFrom(bundle, written).snapshotExpected, true);
  assert.equal(expectationFrom(bundle, { ...written, checkpoint: undefined }).snapshotExpected, true);
  assert.equal(expectationFrom(reverted, skipped).snapshotExpected, true, "negative control expects the snapshot");
});
t("C.2 snapshotless restore carries the label; readiness is INTERRUPTED_NOT_RESTORED and ready", () => {
  const restore = snapshotlessRestore(bundle, skipped);
  assert.equal(restore.ok, true);
  assert.equal(restore.checkpoint, "skipped-low-disk");
  const ready = checkpointCore.softStopReadiness(restore, null);
  assert.deepEqual([ready.ready, ready.recoveryClass, ready.continuityLost], [true, "INTERRUPTED_NOT_RESTORED", null]);
  assert.equal(snapshotlessRestore(bundle, null).checkpoint, null);
  const control = snapshotlessRestore(reverted, skipped);
  assert.equal(control.checkpoint, undefined);
  assert.equal(checkpointCore.softStopReadiness(control, null).recoveryClass, "RECOVERED_FULL", "negative control reports a full restore");
});
t("C.3 the restore fence does not lock the session; the negative control does", () => {
  const record = (source) => ({ runId: "run-1", reason: "user", recoveryClass: "INTERRUPTED_NOT_RESTORED", hardEscalated: false,
    restore: snapshotlessRestore(source, skipped) });
  const verdict = guardCancel.classifySoftStopRestore(record(bundle), null, expectationFrom(bundle, skipped));
  assert.equal(verdict.fenced, false);
  assert.equal(verdict.fenceReason, "snapshotless-quiescence-proved");
  assert.equal(verdict.recoveryClass, "INTERRUPTED_NOT_RESTORED");
  const control = guardCancel.classifySoftStopRestore(record(reverted), null, expectationFrom(reverted, skipped));
  assert.equal(control.fenced, true);
  assert.equal(control.fenceReason, "snapshot-expected-not-restored");
  // A hard reset after dispatch still fences: the backend was replaced.
  const escalated = guardCancel.classifySoftStopRestore({ ...record(bundle), hardEscalated: true }, null, expectationFrom(bundle, skipped));
  assert.equal(escalated.fenced, true);
  assert.equal(escalated.fenceReason, "escalated-after-dispatch");
});
t("C.4 the Stop message says the run was interrupted and not rolled back", () => {
  const g = { ok: true, fenced: false, recoveryClass: "INTERRUPTED_NOT_RESTORED" };
  assert.match(stopMessage(bundle, g), /No pre-run checkpoint was written \(low disk\), so data in memory was not rolled back\./);
  assert.match(stopMessage(reverted, g), /restored the complete pre-run checkpoint/, "negative control claims a restore");
  assert.match(stopMessage(bundle, { ...g, fenced: true }), /session is locked/);
  assert.match(stopMessage(bundle, { ...g, ok: false }), /required hard recovery/);
  assert.match(stopMessage(bundle, { ok: true, recoveryClass: "RECOVERED_FULL" }), /restored the complete pre-run checkpoint/);
});

console.log("[D] RECOVERY guard deadlines");
const LEVELS = [
  ["L1", '"soft-stop-restore-"', "__restoreTimeoutMs"],
  ["L2", '"soft-stop-hard-restore-"', "__codexL2RestoreMs"],
  ["retry", '"soft-stop-hard-restore-retry-"', "__codexL2RestoreMs"],
];
t("D.1 each registration precedes the guard with the same run id, and the race uses the same deadline", () => {
  for (const [name, prefix, raceMs] of LEVELS) {
    const at = bundle.indexOf(`extendRecoveryLimit(${prefix}+String(__runId),`);
    assert.ok(at > 0 && bundle.indexOf(`extendRecoveryLimit(${prefix}+String(__runId),`, at + 1) < 0, name);
    const wrap = bundle.indexOf(`POLICY.RECOVERY,${prefix}+String(__runId||Date.now()),()=>`, at);
    assert.ok(wrap > at && wrap - at < 600, name + " guard follows the registration");
    const race = bundle.indexOf(`setTimeout(()=>__resolve({settled:false,timeout:true}),${raceMs})`, wrap);
    assert.ok(race > wrap && race - wrap < 800, name + " outer race deadline");
  }
  assert.ok(bundle.indexOf("let __restoreTimeoutMs=globalThis.__codexStopCheckpointRef.restoreTimeoutMs(__snapshot)") >
    bundle.indexOf('extendRecoveryLimit("soft-stop-restore-"+String(__runId),globalThis.__codexStopCheckpointRef.restoreTimeoutMs(__snapshot))'));
});
t("D.2 the inserted registrations run: right id and deadline, none without a run id", () => {
  for (const [name, prefix] of LEVELS) {
    const at = bundle.indexOf(`try{__runId&&globalThis.__codexExecGuardRef&&globalThis.__codexExecGuardRef.extendRecoveryLimit&&globalThis.__codexExecGuardRef.extendRecoveryLimit(${prefix}`);
    const code = bundle.slice(at, bundle.indexOf("catch{}", at) + "catch{}".length);
    for (const runId of ["run-7", null]) {
      const calls = [];
      const ctx = { __runId: runId, __snapshot: { bytes: 3e9, estimateCount: 2, graphCount: 1 }, __codexL2RestoreMs: 123456,
        __codexExecGuardRef: { extendRecoveryLimit: (...args) => calls.push(args) },
        __codexStopCheckpointRef: checkpointCore };
      ctx.globalThis = ctx;
      vm.runInNewContext(code, ctx);
      if (runId === null) { assert.deepEqual(calls, [], name); continue; }
      const ms = name === "L1" ? checkpointCore.restoreTimeoutMs(ctx.__snapshot) : 123456;
      assert.deepEqual(calls, [[JSON.parse(prefix) + "run-7", ms]], name);
    }
  }
  assert.ok(checkpointCore.restoreTimeoutMs({ bytes: 3e9 }, "darwin") > G.defaultFixedLimitMs(G.POLICY.RECOVERY, "darwin"),
    "a 3 GB checkpoint needs more than the fixed RECOVERY limit");
});

console.log(`DISK_ADMISSION_PATCH_PASS ${passed}`);
