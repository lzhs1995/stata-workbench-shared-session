#!/usr/bin/env node
"use strict";
// v0.2.2 D0：RECOVERY guard 的一次性期限放宽（execution_guard.extendRecoveryLimit）。
// dist 在 soft Stop 的 L1/L2/retry restore 前按 escalationLadder 登记同一 runId 的
// 期限；guard 只在 RECOVERY、未传 timeoutMs、runId 相同时取用，用后即删。
// 计时器换成 5 ms 的替身，期限从超时日志里读。
const assert = require("assert");
const G = require("./execution_guard");

const realSetTimeout = global.setTimeout;
const never = () => new Promise(() => {});

async function timedOutLimit(policy, runId, extra) {
  const lines = [];
  global.setTimeout = (fn, ms, ...args) => realSetTimeout(fn, Math.min(Number(ms) || 0, 5), ...args);
  try {
    const state = G.createState(policy, { runId, sourceMode: "recovery" });
    const r = await G.guardFixed(policy, never, Object.assign({ state, log: (m) => lines.push(m) }, extra || {}));
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.cause, G.CAUSE.TIMED_OUT);
  } finally {
    global.setTimeout = realSetTimeout;
  }
  const hit = lines.map((l) => /timed out ([0-9]+)ms/.exec(l)).find(Boolean);
  assert.ok(hit, "timeout log line: " + JSON.stringify(lines));
  return Number(hit[1]);
}

(async () => {
  const base = G.defaultFixedLimitMs(G.POLICY.RECOVERY);
  const R = G.POLICY.RECOVERY;

  // 1) 登记值大于默认：本次用登记值，下一次回到默认（已消费）
  assert.strictEqual(G.extendRecoveryLimit("soft-stop-restore-r1", base + 75000), true);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-restore-r1"), base + 75000);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-restore-r1"), base);

  // 2) 登记值小于默认：取默认，并且也被消费
  G.extendRecoveryLimit("soft-stop-restore-r2", 1000);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-restore-r2"), base);

  // 3) runId 不同：不取用，登记保留给正主
  G.extendRecoveryLimit("soft-stop-hard-restore-r3", base * 3);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-hard-restore-r3-other"), base);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-hard-restore-r3"), base * 3);

  // 4) 显式 timeoutMs 优先，且不消费登记
  G.extendRecoveryLimit("soft-stop-restore-r4", base * 2);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-restore-r4", { timeoutMs: 7 }), 7);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-restore-r4"), base * 2);

  // 5) 非 RECOVERY 策略不取用同名登记
  G.extendRecoveryLimit("same-id-r5", base * 2);
  assert.strictEqual(await timedOutLimit(G.POLICY.ABSOLUTE, "same-id-r5"), G.defaultFixedLimitMs(G.POLICY.ABSOLUTE));
  assert.strictEqual(await timedOutLimit(G.POLICY.SHORT_INTERNAL, "same-id-r5"), 30000);
  assert.strictEqual(await timedOutLimit(R, "same-id-r5"), base * 2);

  // 6) boundary_case：无效输入不登记
  for (const [id, ms] of [[null, 1e6], [undefined, 1e6], ["x", 0], ["x", -5], ["x", NaN], ["x", Infinity], ["x", "abc"]]) {
    assert.strictEqual(G.extendRecoveryLimit(id, ms), false, JSON.stringify([id, String(ms)]));
  }
  assert.strictEqual(await timedOutLimit(R, "x"), base);

  // 7) 超过 setTimeout 上限的值截到 2^31-1，不会溢出成 1 ms
  G.extendRecoveryLimit("soft-stop-restore-r7", 1e13);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-restore-r7"), 2147483647);

  // 8) 登记表有上限：最早的登记被挤掉
  for (let i = 0; i <= G.RECOVERY_EXTENSION_MAX_ENTRIES; i++) G.extendRecoveryLimit("cap-" + i, base + 1000 + i);
  assert.strictEqual(await timedOutLimit(R, "cap-0"), base);
  assert.strictEqual(await timedOutLimit(R, "cap-1"), base + 1001);
  const last = G.RECOVERY_EXTENSION_MAX_ENTRIES;
  assert.strictEqual(await timedOutLimit(R, "cap-" + last), base + 1000 + last);

  // 9) 完成的 work 照常返回，并消费登记
  G.extendRecoveryLimit("soft-stop-restore-r9", base * 2);
  const done = await G.guardFixed(R, async () => 42, { state: G.createState(R, { runId: "soft-stop-restore-r9" }) });
  assert.strictEqual(done.ok, true);
  assert.strictEqual(done.value, 42);
  assert.strictEqual(await timedOutLimit(R, "soft-stop-restore-r9"), base);

  console.log("RECOVERY_LIMIT_EXTENSION_PASS");
})().catch((e) => { console.error(e); process.exit(1); });
