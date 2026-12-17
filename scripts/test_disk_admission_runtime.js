#!/usr/bin/env node
"use strict";

// v0.2.2 D0 runtime pieces without Stata: same-volume reservations, the
// admission and its refusal envelope, the card text, the peak gate text and
// record, and beginAtomic/completeAtomic with a scripted runSelection standing
// in for Stata. What Stata itself writes for the gate is calibrated in
// lead-20261208/v022-d0-restore-throughput-20261210 (t_d0_gate.py).
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const D = require("./disk_admission_core");
const C = require("./stop_checkpoint_core");

const GB = 1000000000;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "wb-d0-runtime-"));
const statfsBytes = (...values) => {
  let call = 0;
  return () => {
    const bytes = values[Math.min(call++, values.length - 1)];
    if (bytes instanceof Error) throw bytes;
    return { bavail: bytes / 4096, bsize: 4096 };
  };
};
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let passed = 0;
async function t(name, fn) { await fn(); passed += 1; console.log("  ok  " + name); }
let dirCount = 0;
const freshDir = (name) => fs.mkdtempSync(path.join(tmp, `${name}-${dirCount++}-`));

async function reservations() {
  console.log("[R] same-volume reservations");
  await t("R.1 live same-volume records add up; dead, old and other-volume ones do not", () => {
    const dir = path.join(freshDir("res"), "reservations");
    assert.equal(D.reservedBytes("7", { reservationDir: dir }), 0, "no directory yet");
    const mine = D.reserve("7", 5 * GB, { reservationDir: dir, pid: process.pid });
    const dead = D.reserve("7", 2 * GB, { reservationDir: dir, pid: 999999 });
    const other = D.reserve("8", 1 * GB, { reservationDir: dir, pid: process.pid });
    if (process.platform !== "win32") {
      assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
      assert.equal(fs.statSync(mine).mode & 0o777, 0o600);
    }
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith(".tmp")), [], "no half-written records");
    const alive = (pid) => pid === process.pid;
    assert.equal(D.reservedBytes("7", { reservationDir: dir, processAlive: alive }), 5 * GB);
    assert.ok(!fs.existsSync(dead), "a dead process's record is removed");
    assert.equal(D.reservedBytes("7", { reservationDir: dir, processAlive: alive, now: Date.now() + 86400000 }), 5 * GB,
      "a long-running live checkpoint retains its reservation");
    assert.ok(fs.existsSync(other), "another volume's record is left alone");
    assert.equal(D.reservedBytes("8", { reservationDir: dir, processAlive: alive }), 1 * GB);
    D.release(other);
    D.release(other);
    D.release(null);
    assert.equal(D.reservedBytes("8", { reservationDir: dir, processAlive: alive }), 0);
  });
  await t("R.2 corrupted_record and boundary_case inputs", () => {
    const dir = freshDir("res-bad");
    fs.writeFileSync(path.join(dir, `7-${process.pid}-0123456789abcdef.json`), "{");
    fs.writeFileSync(path.join(dir, `7-${process.pid}-fedcba9876543210.json`),
      JSON.stringify({ volume: "7", bytes: GB, pid: process.pid + 1, createdAt: Date.now() }));
    fs.writeFileSync(path.join(dir, "7-1-notarecord.json"), JSON.stringify({ volume: "7", bytes: GB, pid: 1, createdAt: Date.now() }));
    assert.equal(D.reservedBytes("7", { reservationDir: dir, processAlive: () => true }), null);
    assert.equal(D.reserve("not-a-volume", GB, { reservationDir: dir }), null);
    assert.equal(D.reserve("7", -1, { reservationDir: dir }), null);
    assert.equal(D.reservedBytes(null, { reservationDir: dir }), null);
    const file = path.join(dir, "plain-file");
    fs.writeFileSync(file, "");
    assert.equal(D.reservedBytes("7", { reservationDir: file }), null, "unreadable reservations are unknown");
    const decision = D.decide({ samples: [100 * GB], reservedBytes: null, peak: 0, route: "agent" });
    assert.equal(decision.dispatch, false);
    assert.deepEqual(decision.unknown, ["reserved-bytes"]);
  });
}

async function admission() {
  console.log("[A] admission and refusal");
  const empty = freshDir("adm");
  const admit = (bytes, extra = {}) => D.admit({ route: "agent", dir: tmp, statfs: statfsBytes(bytes),
    reservationDir: path.join(empty, "none"), runId: "run-a", sourceMode: "visible-bridge", ...extra });
  await t("A.1 an Agent run above 20 GB is admitted with one sample", () => {
    const a = admit(25 * GB);
    assert.equal(a.route, "agent");
    assert.equal(a.decision.checkpoint, "write");
    assert.equal(a.samples.length, 1);
    assert.equal(a.volume, String(fs.statSync(tmp).dev));
    assert.equal(a.reservedBytes, 0);
  });
  await t("A.2 at 20 GB an Agent run is refused before dispatch with the 507 envelope", () => {
    let error = null;
    try { admit(20 * GB); } catch (e) { error = e; }
    assert.ok(error);
    assert.equal(error.code, "REFUSED_NOT_DISPATCHED");
    const env = error.__codexPreRunTimeout;
    assert.deepEqual([env.ok, env.status, env.error, env.reasonCode, env.reason, env.preRunStage],
      [false, 507, "REFUSED_NOT_DISPATCHED", "low-disk-no-checkpoint", "low-disk-no-checkpoint", "disk-admission"]);
    assert.deepEqual([env.runId, env.sourceMode, env.payloadDispatched, env.recoveryRequired, env.retryable],
      ["run-a", "visible-bridge", false, false, false]);
    assert.deepEqual([env.availableBytes, env.reservedBytes, env.peakBytes, env.projectedBytes, env.floorBytes],
      [20 * GB, 0, 0, 20 * GB, 20 * GB]);
    assert.match(env.message, /would be 20000000000 bytes/);
    assert.match(env.message, /--user-action/);
  });
  await t("A.3 the user's words admit one run without a checkpoint; blank words do not", () => {
    assert.throws(() => admit(20 * GB, { userAction: "   " }), (e) => e.code === "REFUSED_NOT_DISPATCHED");
    assert.throws(() => admit(20 * GB, { userAction: 42 }), (e) => e.code === "REFUSED_NOT_DISPATCHED");
    const a = admit(20 * GB, { userAction: "磁盘我知道，先跑这一次" });
    assert.equal(a.decision.checkpoint, "skipped-low-disk");
    assert.equal(a.decision.userAction, "磁盘我知道，先跑这一次");
    assert.equal(a.userAction, "磁盘我知道，先跑这一次");
  });
  await t("A.4 a person's run and the recovery smoke are never refused; unknown routes are Agent", () => {
    for (const route of ["human", "internal"]) {
      const a = admit(20 * GB, { route, userAction: "ignored" });
      assert.equal(a.decision.checkpoint, "skipped-low-disk");
      assert.equal(a.userAction, null);
    }
    assert.throws(() => admit(20 * GB, { route: "weird" }), (e) => e.code === "REFUSED_NOT_DISPATCHED");
  });
  await t("A.5 an unreadable sample is unknown: Agent refused, person warned", () => {
    let error = null;
    try { admit(new Error("EIO")); } catch (e) { error = e; }
    assert.equal(error.__codexPreRunTimeout.projectedBytes, null);
    assert.deepEqual(error.__codexPreRunTimeout.unknown, ["free-space-sample"]);
    assert.match(error.__codexPreRunTimeout.message, /could not be bounded/);
    assert.equal(admit(new Error("EIO"), { route: "human" }).decision.checkpoint, "skipped-low-disk");
    const original = fs.statfsSync;
    try {
      fs.statfsSync = undefined;
      assert.deepEqual(D.sampleAvailableBytes(tmp), { ok: false, bytes: null, error: "fs.statfsSync is not available" });
    } finally {
      fs.statfsSync = original;
    }
    assert.equal(D.sampleAvailableBytes(tmp).ok, true, "the real statfs works here");
  });
}

async function enforcement() {
  console.log("[E] enforce, card, public decision");
  const refused = D.decide({ samples: [20 * GB], peak: 0, route: "agent" });
  const human = D.decide({ samples: [20 * GB], peak: 0, route: "human" });
  const said = D.decide({ samples: [20 * GB], peak: 0, route: "agent", userAction: "就这一次" });
  const write = D.decide({ samples: [50 * GB], peak: GB, route: "agent" });
  await t("E.1 enforce refuses a refused decision with the run's identity", () => {
    assert.throws(() => D.enforce({ disk: refused, runId: "run-e", sourceMode: "visible-bridge" }),
      (e) => e.__codexPreRunTimeout.runId === "run-e" && e.__codexPreRunTimeout.status === 507);
    assert.equal(D.enforce(null), null);
    assert.equal(D.enforce({}), null);
  });
  await t("E.2 a skipped checkpoint puts the warning on the card; a written one does not", () => {
    const cards = [];
    assert.equal(D.enforce({ disk: human }, { notify: (text) => cards.push(text) }), human);
    assert.equal(cards.length, 1);
    assert.ok(cards[0].startsWith("[Stata Workbench] checkpoint: skipped-low-disk (本次 Stop 仅中断运行，不回滚内存数据)."));
    D.enforce({ disk: said }, { notify: (text) => cards.push(text) });
    assert.ok(cards[1].includes('at the user\'s request: "就这一次"'));
    D.enforce({ disk: write }, { notify: (text) => cards.push(text) });
    assert.equal(cards.length, 2);
    assert.doesNotThrow(() => D.enforce({ disk: human }, { notify: () => { throw new Error("panel closed"); } }));
  });
  await t("E.3 the public decision carries the numbers, not the internals", () => {
    const pub = D.publicDecision({ disk: { ...said, peakMeasured: false } });
    assert.deepEqual(Object.keys(pub).sort(), ["availableBytes", "checkpoint", "lowDiskWarning", "peakBytes", "projectedBytes",
      "reservedBytes", "sampleCount", "unknown", "userAction", "warning"]);
    assert.deepEqual([pub.checkpoint, pub.warning, pub.userAction], ["skipped-low-disk", "本次 Stop 仅中断运行，不回滚内存数据", "就这一次"]);
    assert.equal(D.publicDecision({ disk: write }).warning, null);
    assert.equal(D.publicDecision({}), null);
  });
}

async function gateText() {
  console.log("[G] peak gate code and record");
  const snapshot = { path: path.join(freshDir("gate"), "codex_prerun_agent_state_g.dta"), runId: "g" };
  C.initializeCheckpoint(snapshot, { cleanStart: true });
  const q = (s) => s.replace(/"/g, '""');
  await t("G.1 the gate needs the nonce and a positive safe-integer budget", () => {
    assert.throws(() => C.peakGateCode({ path: snapshot.path }, q, 1000), /nonce/);
    for (const budget of [0, -1, 1.5, NaN, 2 ** 60, "1000"]) {
      assert.throws(() => C.peakGateCode(snapshot, q, budget), /positive byte budget/, String(budget));
    }
  });
  await t("G.2 the gate keeps r(), writes one record and decides against the budget", () => {
    const code = C.peakGateCode(snapshot, q, 123456789);
    for (const piece of ["nobreak {", "_return hold `__wb_dk_r'", "capture _return restore `__wb_dk_r'",
      "if `__wb_dk_known' & scalar(`__wb_dk_peak') < 123456789 local __wb_disk_go = 1",
      `using "${snapshot.peakPath}", write text replace`, `"${snapshot.checkpointNonce}"`, "capture frame drop `__wb_dk_frame'"]) {
      assert.ok(code.includes(piece), piece);
    }
    const gated = C.atomicCheckpointCode(snapshot, q, { budgetBytes: 123456789 });
    assert.ok(gated.startsWith(code));
    assert.ok(gated.includes("if `__wb_disk_go' == 1 {\n"));
    assert.equal(C.atomicCheckpointCode(snapshot, q), C.atomicCheckpointCode(snapshot, q, {}), "no budget: unchanged");
    assert.ok(!C.atomicCheckpointCode(snapshot, q).includes("__wb_disk_go"));
  });
  await t("G.2b a missing relative file in the next cwd keeps the calibrated peak", () => {
    const dir = freshDir("changed-cwd");
    assert.equal(fs.existsSync(path.join(dir, "s3_base.dta")), false);
    const code = C.peakGateCode(snapshot, q, 13 * GB);
    const at = code.indexOf("capture file open `__wb_dk_fh'");
    assert.ok(at > 0 && code.slice(0, at).includes("if `__wb_dk_isurl' error 601"));
    const branch = code.slice(at, code.indexOf("\n                    }", at));
    assert.match(branch, /read binary\n +local __wb_dk_open_rc = _rc\n +if `__wb_dk_open_rc' == 0 \{\n +capture noisily \{\n +file seek/);
    assert.match(branch, /r\(loc\) \+ 1048576\)[\s\S]+local __wb_dk_seek_rc = _rc\s+capture file close[\s\S]+error `__wb_dk_seek_rc'/);
    assert.ok(code.includes("else if `__wb_dk_open_rc' != 601 | `__wb_dk_isabs' error `__wb_dk_open_rc'"));
    assert.ok(code.includes('char(92),"/"), "^(/|[A-Za-z]:/)"'));
    assert.match(code.slice(at + branch.length), /scalar\(`__wb_dk_peak'\) \+ scalar\(`__wb_dk_orig'\)/);
    assert.ok(code.includes("< 13000000000 local __wb_disk_go = 1"));
    const decision = D.decide({ samples: [33 * GB, 33 * GB], peak: 5 * GB, route: "agent" });
    assert.equal(decision.dispatch, true);
    assert.equal(decision.checkpoint, "write");
  });
  await t("G.3 the record parser accepts only this checkpoint's well-formed record", () => {
    const write = (text) => fs.writeFileSync(snapshot.peakPath, text);
    const nonce = snapshot.checkpointNonce;
    write(`peak\t${nonce}\t            138531196\t1\n`);
    assert.deepEqual(C.peakRecord(snapshot), { peakBytes: 138531196, go: true });
    write(`peak\t${nonce}\tunknown\t0\r\n`);
    assert.deepEqual(C.peakRecord(snapshot), { peakBytes: null, go: false });
    write(`peak\t${nonce}\t999999999999999999999\t1\n`);
    assert.deepEqual(C.peakRecord(snapshot), { peakBytes: null, go: false }, "21 digits is not a safe integer");
    for (const bad of [`peak\t${"0".repeat(32)}\t5\t1\n`, `peak\t${nonce}\t5\t2\n`, `peak\t${nonce}\t-5\t1\n`,
      `peak\t${nonce}\t5\t1\nextra`, `ready\t${nonce}\tdata\n`, `peak\t${nonce}\t${"1".repeat(22)}\t1\n`, ""]) {
      write(bad);
      assert.equal(C.peakRecord(snapshot), null, JSON.stringify(bad));
    }
    write(`peak\t${nonce}\t5\t1\n` + " ".repeat(200));
    assert.equal(C.peakRecord(snapshot), null, "oversized record");
    fs.rmSync(snapshot.peakPath);
    assert.equal(C.peakRecord(snapshot), null);
  });
}

// Stand-in for Stata running the gated atomic checkpoint.
function scriptedStata(snapshot, { go, peak = 1000, holdMs = 0, record = true, calls }) {
  return async (code, options) => {
    calls.push({ code, options });
    if (record) fs.writeFileSync(snapshot.peakPath, `peak\t${snapshot.checkpointNonce}\t${peak === null ? "unknown" : String(peak).padStart(21)}\t${go ? 1 : 0}\n`);
    if (!go) return { success: true, rc: 0 };
    fs.writeFileSync(snapshot.path, Buffer.alloc(4096));
    fs.writeFileSync(snapshot.datasetPath, `dataset-v1\t${snapshot.checkpointNonce}\tZGVmYXVsdA==\t\t\t0\n`);
    fs.writeFileSync(snapshot.snapshotReadyPath, `ready\t${snapshot.checkpointNonce}\tdata\n`);
    await delay(holdMs);
    fs.writeFileSync(snapshot.globalsPath, "");
    fs.writeFileSync(snapshot.estimatesPath, "");
    fs.writeFileSync(snapshot.graphsPath, "");
    fs.writeFileSync(snapshot.defaultGraphObjectPath, "0\n");
    fs.writeFileSync(snapshot.activePath, `active-v1\t${snapshot.checkpointNonce}\tnone\tZGVmYXVsdA==\t0\t\t\n`);
    return { success: true, rc: 0 };
  };
}

async function atomicPaths() {
  console.log("[P] checkpoint paths with the gate");
  const setup = (name, admitOptions, stata) => {
    const dir = freshDir(name);
    const reservationDir = path.join(dir, "reservations");
    const snapshot = { path: path.join(dir, `codex_prerun_agent_state_${name}.dta`), runId: name, sourceMode: "visible-bridge" };
    const disk = D.admit({ route: "agent", dir, reservationDir, ...admitOptions });
    const calls = [];
    // beginAtomic assigns the checkpoint paths before it dispatches.
    const runSelection = (code, options) => scriptedStata(snapshot, { ...stata, calls })(code, options);
    return { snapshot, disk, calls, reservationDir, runSelection, dir };
  };
  const q = (s) => s.replace(/"/g, '""');

  await t("P.1 second sample low: nothing is sent to Stata; Agent refused, the user's words run without a checkpoint", async () => {
    const s = setup("p1", { statfs: statfsBytes(30 * GB, 19 * GB) }, { go: true });
    const atomic = C.beginAtomic({ snapshot: s.snapshot, runSelection: s.runSelection, stataString: q, disk: s.disk });
    assert.equal(await atomic.snapshotReady, s.snapshot);
    const done = await C.completeAtomic(atomic, { allowFallback: true });
    assert.equal(done.checkpoint, "skipped-low-disk");
    assert.deepEqual([s.calls.length, s.snapshot.atomicDispatchCount || 0, s.snapshot.fallbackDispatchCount], [0, 0, 0]);
    assert.equal(s.snapshot.disk.peakMeasured, false);
    assert.deepEqual(s.snapshot.disk.unknown, []);
    assert.equal(s.snapshot.disk.availableBytes, 19 * GB, "the smaller sample counts");
    assert.throws(() => D.enforce(s.snapshot), (e) => e.code === "REFUSED_NOT_DISPATCHED" && e.__codexPreRunTimeout.runId === "p1");
    assert.equal(C.publicSummary(s.snapshot).checkpoint, "skipped-low-disk");
    assert.equal(C.publicSummary(s.snapshot).disk.sampleCount, 2);
    const u = setup("p1u", { statfs: statfsBytes(30 * GB, 19 * GB), userAction: "我同意不留检查点" }, { go: true });
    const ua = C.beginAtomic({ snapshot: u.snapshot, runSelection: u.runSelection, stataString: q, disk: u.disk });
    await C.completeAtomic(ua);
    const cards = [];
    assert.equal(D.enforce(u.snapshot, { notify: (text) => cards.push(text) }).dispatch, true);
    assert.equal(cards.length, 1);
    assert.equal(u.calls.length, 0);
  });

  await t("P.2 gate go=1: one dispatch with the budget, the peak is reserved while it writes, released after", async () => {
    const s = setup("p2", { statfs: statfsBytes(30 * GB, 25 * GB) }, { go: true, peak: 777777, holdMs: 150 });
    const atomic = C.beginAtomic({ snapshot: s.snapshot, runSelection: s.runSelection, stataString: q, disk: s.disk });
    await atomic.snapshotReady;
    assert.equal(s.calls.length, 1);
    assert.ok(s.calls[0].code.includes(`< ${5 * GB} local __wb_disk_go = 1`), "budget = min sample - 20 GB");
    assert.equal(s.calls[0].options.runId, "pre-run-full-state-p2");
    const volume = String(fs.statSync(s.dir).dev);
    assert.equal(D.reservedBytes(volume, { reservationDir: s.reservationDir }), 777777, "reserved while the state is written");
    const done = await C.completeAtomic(atomic, { allowFallback: false });
    assert.equal(done.stateComplete, true);
    assert.deepEqual([done.checkpoint, done.disk.dispatch, done.disk.peakBytes, done.disk.sampleCount], ["write", true, 777777, 2]);
    assert.equal(done.disk.status, undefined);
    assert.equal(D.reservedBytes(volume, { reservationDir: s.reservationDir }), 0, "released when the checkpoint settles");
    assert.equal(D.enforce(done).checkpoint, "write");
  });

  await t("Two windows admitted together cannot both start writes against the same headroom", async () => {
    const a = setup("pair", { statfs: statfsBytes(25 * GB) }, { go: true, peak: 4 * GB, holdMs: 40 });
    const second = D.admit({ route: "agent", dir: a.dir, statfs: statfsBytes(25 * GB), reservationDir: a.reservationDir });
    const first = C.beginAtomic({ snapshot: a.snapshot, runSelection: a.runSelection, stataString: q, disk: a.disk });
    const b = { path: path.join(a.dir, "second.dta"), runId: "other" };
    const refused = C.beginAtomic({ snapshot: b, runSelection: () => assert.fail("overlapping write"), stataString: q, disk: second });
    await C.completeAtomic(refused);
    assert.equal(b.disk.dispatch, false);
    await C.completeAtomic(first);
    assert.equal(D.reservedBytes(second.volume, second), 0);
  });

  await t("P.3 gate go=0: the measured peak decides; nothing written and no fallback checkpoint", async () => {
    const s = setup("p3", { statfs: statfsBytes(30 * GB, 25 * GB) }, { go: false, peak: 9 * GB });
    const legacy = [];
    const atomic = C.beginAtomic({ snapshot: s.snapshot, runSelection: s.runSelection, stataString: q, disk: s.disk });
    await atomic.snapshotReady;
    const done = await C.completeAtomic(atomic, { legacyRunSelection: (...args) => legacy.push(args) });
    assert.deepEqual([s.calls.length, legacy.length, done.fallbackDispatchCount], [1, 0, 0]);
    assert.ok(!fs.existsSync(s.snapshot.path));
    assert.equal(done.checkpoint, "skipped-low-disk");
    assert.equal(done.disk.peakBytes, 9 * GB);
    assert.equal(done.disk.projectedBytes, 25 * GB - 9 * GB);
    assert.throws(() => D.enforce(done), (e) => e.__codexPreRunTimeout.peakBytes === 9 * GB);
    const h = setup("p3h", { statfs: statfsBytes(30 * GB, 25 * GB) }, { go: false, peak: null });
    h.disk.route = "human";
    const ha = C.beginAtomic({ snapshot: h.snapshot, runSelection: h.runSelection, stataString: q, disk: h.disk });
    const hd = await C.completeAtomic(ha);
    assert.deepEqual([hd.checkpoint, hd.disk.dispatch, hd.disk.peakBytes], ["skipped-low-disk", true, null]);
    assert.ok(hd.disk.unknown.includes("peak:peak"));
  });

  await t("P.4 a lost gate record fails closed: no snapshot, no READY", async () => {
    const s = setup("p4", { statfs: statfsBytes(30 * GB) }, { go: false, record: false });
    const atomic = C.beginAtomic({ snapshot: s.snapshot, runSelection: s.runSelection, stataString: q, disk: s.disk });
    await assert.rejects(atomic.snapshotReady, /without a restore-capable snapshot/);
    assert.equal(s.snapshot.checkpoint, undefined);
  });

  await t("P.5 without a disk admission beginAtomic is unchanged", async () => {
    const s = setup("p5", { statfs: statfsBytes(30 * GB) }, { go: true });
    const atomic = C.beginAtomic({ snapshot: s.snapshot, runSelection: s.runSelection, stataString: q });
    await atomic.snapshotReady;
    await C.completeAtomic(atomic, { allowFallback: false });
    assert.ok(!s.calls[0].code.includes("__wb_disk_go"));
    assert.equal(s.snapshot.disk, undefined);
    assert.equal(C.publicSummary(s.snapshot).disk, null);
  });

  await t("Fallback reserves headroom again until its own transport settles", async () => {
    const s = setup("retry", { statfs: statfsBytes(25 * GB) }, { go: true, peak: 1000 });
    const atomic = C.beginAtomic({ snapshot: s.snapshot, disk: s.disk, stataString: q,
      runSelection: async (...args) => { await s.runSelection(...args); return { rc: 1 }; } });
    await atomic.snapshotReady;
    await C.completeAtomic(atomic, { legacyRunSelection: async () => {
      assert.ok(D.reservedBytes(s.disk.volume, s.disk) >= 1000);
      return { rc: 0 };
    } });
    assert.equal(D.reservedBytes(s.disk.volume, s.disk), 0);
  });

  await t("Fallback re-admission low disk: human skips cleanly, Agent refuses 507 without writing fallback", async () => {
    const makePartial = (name, route, statfs) => {
      const dir = freshDir(name);
      const reservationDir = path.join(dir, "reservations");
      const snapshot = { path: path.join(dir, `codex_prerun_agent_state_${name}.dta`), runId: name, sourceMode: route === "human" ? "human-file" : "visible-bridge" };
      const disk = D.admit({ route, dir, reservationDir, statfs });
      const runSelection = async () => {
        fs.writeFileSync(snapshot.peakPath, `peak\t${snapshot.checkpointNonce}\t${String(2 * GB).padStart(21)}\t1\n`);
        fs.writeFileSync(snapshot.path, Buffer.alloc(4096));
        fs.writeFileSync(snapshot.datasetPath, `dataset-v1\t${snapshot.checkpointNonce}\tZGVmYXVsdA==\t\t\t0\n`);
        fs.writeFileSync(snapshot.snapshotReadyPath, `ready\t${snapshot.checkpointNonce}\tdata\n`);
        return { success: false, rc: 1 };
      };
      return { snapshot, disk, dir, reservationDir, runSelection };
    };
    const h = makePartial("fb-human", "human", statfsBytes(25 * GB, 25 * GB, 19 * GB, 19 * GB));
    const ha = C.beginAtomic({ snapshot: h.snapshot, runSelection: h.runSelection, stataString: q, disk: h.disk });
    await ha.snapshotReady;
    h.snapshot.bytes = fs.statSync(h.snapshot.path).size;
    let hFallback = 0;
    const hDone = await C.completeAtomic(ha, { legacyRunSelection: async () => { hFallback += 1; return { rc: 0 }; } });
    assert.deepEqual([hFallback, hDone.checkpoint, hDone.disk.dispatch, hDone.bytes, fs.existsSync(h.snapshot.path)],
      [0, "skipped-low-disk", true, null, false]);
    assert.equal(D.reservedBytes(h.disk.volume, h.disk), 0);

    const a = makePartial("fb-agent", "agent", statfsBytes(25 * GB, 25 * GB, 21 * GB, 21 * GB));
    const aa = C.beginAtomic({ snapshot: a.snapshot, runSelection: a.runSelection, stataString: q, disk: a.disk });
    await aa.snapshotReady;
    a.snapshot.bytes = fs.statSync(a.snapshot.path).size;
    let aFallback = 0;
    await assert.rejects(
      C.completeAtomic(aa, { legacyRunSelection: async () => { aFallback += 1; return { rc: 0 }; } }),
      (e) => e.code === "REFUSED_NOT_DISPATCHED" && e.__codexPreRunTimeout.status === 507
    );
    assert.deepEqual([aFallback, a.snapshot.checkpoint, a.snapshot.bytes, fs.existsSync(a.snapshot.path)],
      [0, "skipped-low-disk", null, false]);
    assert.equal(D.reservedBytes(a.disk.volume, a.disk), 0);
  });

  // The first two samples admit the original checkpoint. The next two are
  // taken for its fallback. A later recovery in free space cannot undo them.
  for (const row of [
    { name: "first sample low", first: 19, available: 19 },
    { name: "second sample low", second: 19, available: 19 },
    { name: "peak reaches floor", second: 22, available: 22 },
    { name: "human warning", route: "human", second: 19, available: 19, allow: true },
    { name: "one-run exception", action: "run once", second: 21, available: 21, allow: true },
    { name: "blank exception", action: "  ", second: 21, available: 21 },
    { name: "unknown sample", unknown: "free-space-sample", available: null },
    { name: "human unknown", route: "human", unknown: "free-space-sample", available: null, allow: true },
    { name: "peer takes part of budget", peer: 3 },
    { name: "peer consumes budget", peer: 5 },
    { name: "peer exits between samples", priorPeer: 3 },
    { name: "human peer reservation", route: "human", peer: 3, allow: true },
    { name: "cannot reserve", unknown: "reserved-bytes" },
  ]) {
    await t("Fallback retains " + row.name, async () => {
      let samples = 0;
      let peer;
      const statfs = () => {
        samples++;
        if (samples === 3) {
          if (row.priorPeer) peer = D.reserve(s.disk.volume, row.priorPeer * GB, s.disk);
          if (row.first) return { bavail: row.first * GB, bsize: 1 };
        }
        if (samples === 4) {
          if (row.priorPeer) D.release(peer);
          if (row.unknown === "free-space-sample") throw new Error("sample unavailable");
          if (row.peer) peer = D.reserve(s.disk.volume, row.peer * GB, s.disk);
          if (row.unknown === "reserved-bytes") {
            fs.rmdirSync(s.reservationDir);
            fs.writeFileSync(s.reservationDir, "unavailable");
          }
          return { bavail: (row.second ?? 25) * GB, bsize: 1 };
        }
        return { bavail: 25 * GB, bsize: 1 };
      };
      const s = setup("retry-samples", { statfs, route: row.route || "agent", userAction: row.action },
        { go: true, peak: 2 * GB });
      const snap = s.snapshot;
      if (row.route === "human") snap.sourceMode = "human-file";
      const atomic = C.beginAtomic({ snapshot: snap, disk: s.disk, stataString: q,
        runSelection: async (...args) => { await s.runSelection(...args); return { rc: 1 }; } });
      await atomic.snapshotReady;
      let calls = 0;
      const result = C.completeAtomic(atomic, { legacyRunSelection: async () => { calls++; return { rc: 0 }; } });
      if (row.allow) {
        assert.equal(await result, snap);
        const cards = [];
        D.enforce(snap, { notify: text => cards.push(text) });
        assert.equal(cards.length, 1);
        if (row.action) assert.equal(snap.disk.userAction, row.action);
      } else {
        await assert.rejects(result, e => e.code === D.REFUSED_NOT_DISPATCHED &&
          e.__codexPreRunTimeout.status === 507 && !e.__codexPreRunTimeout.payloadDispatched);
      }
      assert.deepEqual([samples, calls, snap.fallbackDispatchCount, snap.disk.dispatch], [row.first ? 3 : 4, 0, 0, !!row.allow]);
      assert.deepEqual([snap.checkpoint, snap.disk.checkpoint], [D.SKIPPED_LOW_DISK, D.SKIPPED_LOW_DISK]);
      assert.deepEqual([snap.disk.sampleCount, snap.disk.peakBytes], [row.first ? 1 : 2, 2 * GB]);
      assert.equal(snap.disk.availableBytes, row.available === null ? null : (row.available ?? 25) * GB);
      assert.equal(snap.disk.reservedBytes, row.unknown === "reserved-bytes" ? null : (row.peer || row.priorPeer || 0) * GB);
      assert.deepEqual(snap.disk.unknown, row.unknown ? [row.unknown] : []);
      assert.deepEqual([snap.diskPending, snap.diskReservation, snap.bytes], [null, null, null]);
      assert.ok(!fs.existsSync(snap.path) && !fs.existsSync(snap.stateDir));
      if (row.unknown !== "reserved-bytes") {
        assert.equal(D.reservedBytes(s.disk.volume, s.disk), (row.peer || 0) * GB);
        if (row.peer) assert.ok(fs.existsSync(peer));
        D.release(peer);
        assert.equal(D.reservedBytes(s.disk.volume, s.disk), 0);
      }
    });
  }

  await t("P.6 Stop readiness and cleanup for a skipped checkpoint", () => {
    const ready = C.softStopReadiness({ ok: true, checkpoint: "skipped-low-disk" }, null);
    assert.deepEqual([ready.ready, ready.readinessReason, ready.recoveryClass, ready.continuityLost],
      [true, "soft-stop-no-checkpoint", "INTERRUPTED_NOT_RESTORED", null]);
    assert.equal(C.softStopReadiness({ ok: true }, null).recoveryClass, "RECOVERED_FULL");
    assert.equal(C.softStopReadiness({ ok: false, checkpoint: "skipped-low-disk", error: "x" }, null).recoveryClass, "RECOVERY_FAILED");
    const dir = freshDir("p6");
    const snapshot = { path: path.join(dir, "s.dta"), diskReservation: D.reserve("7", GB, { reservationDir: dir }) };
    assert.ok(fs.existsSync(snapshot.diskReservation));
    C.cleanup(snapshot);
    assert.ok(!fs.existsSync(snapshot.diskReservation));
  });

  await t("P.7 B4: allowFallback=false Agent bridge re-admits low disk to 507 + cleanup, and normal rc=459 stays 500 with refused restorePlan", async () => {
    const G = require("./prerun_stage_guard");
    const dirA = freshDir("p7-low");
    const samples = [60 * GB, 60 * GB, 20 * GB];
    let si = 0;
    const statfs = () => ({ bavail: samples[Math.min(si++, samples.length - 1)], bsize: 1 });
    const snapA = { path: path.join(dirA, "a.dta"), runId: "p7a", sourceMode: "visible-bridge" };
    const da = D.admit({ route: "agent", dir: dirA, reservationDir: path.join(dirA, "res"), statfs, runId: "p7a", sourceMode: "visible-bridge" });
    const atomicA = C.beginAtomic({
      snapshot: snapA, cwd: dirA, sourceMode: "visible-bridge", disk: da,
      runSelection: async () => {
        const st = C.checkpointPaths(snapA);
        fs.writeFileSync(snapA.path, Buffer.alloc(4096, 1));
        fs.writeFileSync(st.datasetPath, `dataset-v1\t${snapA.checkpointNonce}\tZGVmYXVsdA==\t\t\t0\n`);
        fs.writeFileSync(st.snapshotReadyPath, `ready\t${snapA.checkpointNonce}\tdata\n`);
        fs.writeFileSync(st.peakPath, `peak\t${snapA.checkpointNonce}\t1000\t1\n`);
        return { success: false, rc: 1, error: "incomplete" };
      },
    });
    const stgA = G.createStageState("enrich", { runId: "p7a", sourceMode: "visible-bridge", snapshotPath: snapA.path });
    const gA = await G.guardStage("enrich", () => C.completeAtomic(atomicA, { allowFallback: false }), { state: stgA });
    const respA = G.timeoutResponse("enrich", stgA);
    assert.equal(gA.ok, false);
    assert.equal(gA.status, 507);
    assert.equal(respA.status, 507);
    assert.equal(respA.reasonCode, "low-disk-no-checkpoint");
    assert.equal(fs.existsSync(snapA.path), false);
    assert.equal(fs.existsSync(C.checkpointPaths(snapA).stateDir), false);
    assert.equal(snapA.checkpoint, D.SKIPPED_LOW_DISK);

    const dirB = freshDir("p7-err");
    const snapB = { path: path.join(dirB, "b.dta"), runId: "p7b", sourceMode: "visible-bridge" };
    const db = D.admit({ route: "agent", dir: dirB, reservationDir: path.join(dirB, "res"), statfs: () => ({ bavail: 60 * GB, bsize: 1 }), runId: "p7b", sourceMode: "visible-bridge" });
    const atomicB = C.beginAtomic({
      snapshot: snapB, cwd: dirB, sourceMode: "visible-bridge", disk: db,
      runSelection: async () => {
        const st = C.checkpointPaths(snapB);
        fs.writeFileSync(snapB.path, Buffer.alloc(4096, 1));
        fs.writeFileSync(st.datasetPath, `dataset-v1\t${snapB.checkpointNonce}\tZGVmYXVsdA==\t\t\t0\n`);
        fs.writeFileSync(st.snapshotReadyPath, `ready\t${snapB.checkpointNonce}\tdata\n`);
        fs.writeFileSync(st.peakPath, `peak\t${snapB.checkpointNonce}\t1000\t1\n`);
        fs.writeFileSync(st.globalsPath, "");
        fs.writeFileSync(st.estimatesPath, "");
        fs.writeFileSync(st.graphsPath, "");
        fs.writeFileSync(st.currentGraphPath, "\n");
        fs.writeFileSync(st.defaultGraphObjectPath, "1\n");
        fs.writeFileSync(st.activePath, `active-v1\t${snapB.checkpointNonce}\tnone\tZGVmYXVsdA==\t0\t\t\n`);
        return { success: false, rc: 459, error: "rc 459" };
      },
    });
    const stgB = G.createStageState("enrich", { runId: "p7b", sourceMode: "visible-bridge", snapshotPath: snapB.path });
    const gB = await G.guardStage("enrich", () => C.completeAtomic(atomicB, { allowFallback: false }), { state: stgB });
    const respB = G.timeoutResponse("enrich", stgB);
    assert.equal(gB.ok, false);
    assert.equal(gB.status, 500);
    assert.equal(respB.status, 500);
    assert.equal(snapB.stateComplete, false);
    assert.equal(C.restorePlan(C.restoreCode(snapB), false).dispatch, false);
    assert.equal(C.restorePlan(C.restoreCode(snapB, null, { datasetOnly: true }), false).dispatch, false);
  });
}

(async () => {
  try {
    await reservations();
    await admission();
    await enforcement();
    await gateText();
    await atomicPaths();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(`DISK_ADMISSION_RUNTIME_PASS ${passed}`);
})().catch((error) => { console.error(error); process.exit(1); });
