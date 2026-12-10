#!/usr/bin/env node
"use strict";

// v0.2.2 A2: the shared probe shell leaves c(rc) and r() as the user run
// left them. A small interpreter follows the Stata rules measured on
// StataNow 19.5 (lead-20261208/v022-a2-rc-calibration-20261210/SUMMARY.md):
// a failing statement ends the nearest capture block with its rc, a completed
// capture block sets _rc 0, other statements leave c(rc) alone. The real
// Stata check of the same strings is t3_result.json in that directory.
const assert = require("node:assert/strict");
const shell = require("./stata_probe_shell_core");

function run(code, state) {
  const s = { rc: state.rc, r: state.r, locals: {}, holds: {} };
  const stack = [];
  const active = () => stack.every((b) => !b.failed && b.active);
  const expand = (text) => text.replace(/`([A-Za-z_][A-Za-z0-9_]*)'/g, (_, n) => s.locals[n] ?? "");
  const fail = (rc) => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i].capture) { stack[i].failed = rc; return null; }
    return rc;
  };
  for (const raw of code.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    if (line === "}") {
      const top = stack.pop();
      assert.ok(top, "unbalanced block");
      if (top.capture && top.active) s.rc = top.failed || 0;
      continue;
    }
    if (line === "nobreak {") { stack.push({ active: active() }); continue; }
    if (/^capture noisily(?: break)? \{$/.test(line)) { stack.push({ capture: true, active: active(), failed: 0 }); continue; }
    if (!active()) continue;
    let m;
    if ((m = /^local (\S+) = _rc$/.exec(line))) { s.locals[m[1]] = String(s.rc); continue; }
    if ((m = /^local (\S+)$/.exec(line))) { delete s.locals[m[1]]; continue; }
    if ((m = /^tempname (\S+)$/.exec(line))) { s.locals[m[1]] = "__000001"; continue; }
    if ((m = /^_return hold (\S+)$/.exec(line))) { s.holds[expand(m[1])] = s.r; s.r = null; continue; }
    if ((m = /^capture _return restore (\S+)$/.exec(line))) {
      const name = expand(m[1]);
      if (name in s.holds) { s.r = s.holds[name]; delete s.holds[name]; s.rc = 0; } else s.rc = 111;
      continue;
    }
    if ((m = /^if (\S+) exit (\S+)$/.exec(line))) {
      if (Number(expand(m[1]))) return { ...s, exit: Number(expand(m[2])) };
      continue;
    }
    if ((m = /^capture error (\S+)$/.exec(line))) { s.rc = Number(expand(m[1])); continue; }
    if ((m = /^error (\d+)$/.exec(line))) {
      const uncaught = fail(Number(m[1]));
      if (uncaught) return { ...s, exit: uncaught };
      continue;
    }
    if (line === "quietly graph dir, memory") { s.r = { list: "g1" }; continue; }
    if (line === "capture quietly graph export g1") { s.r = null; s.rc = 0; continue; }
    throw new Error("unmodelled statement: " + line);
  }
  assert.deepEqual(stack, [], "unclosed block");
  return { ...s, exit: 0 };
}

const user = { rc: 111, r: { mean: 6165.256756756757 } };

// Full shell: body success keeps the user's rc and r(); locals are cleared.
for (const body of ["quietly graph dir, memory", "capture quietly graph export g1"]) {
  const out = run(shell.probeShell(body), user);
  assert.deepEqual([out.exit, out.rc, out.r], [0, 111, user.r], body);
  assert.deepEqual(out.locals[shell.RC0], undefined);
  assert.ok(shell.isTransparent(shell.probeShell(body)));
}
// Body failure is reported with its own rc, after r() is back.
const failed = run(shell.probeShell("error 603"), user);
assert.deepEqual([failed.exit, failed.r], [603, user.r]);

// rcTransparent wraps a probe that guards r() itself.
const guarded = [
  "nobreak {",
  "tempname __g",
  "_return hold `__g'",
  "capture noisily break {",
  "quietly graph dir, memory",
  "}",
  "local __g_rc = _rc",
  "capture _return restore `__g'",
  "}",
  "if `__g_rc' exit `__g_rc'",
].join("\n");
assert.equal(run(guarded, user).rc, 0, "negative control: the unwrapped probe leaves 0");
const wrapped = shell.rcTransparent(guarded);
assert.deepEqual([run(wrapped, user).exit, run(wrapped, user).rc, run(wrapped, user).r], [0, 111, user.r]);
assert.ok(wrapped.startsWith(`local ${shell.RC0} = _rc\n`) && shell.isTransparent(wrapped));
assert.ok(!shell.isTransparent(guarded));
// Concatenated transparent probes stay transparent (pre-run snapshot + checkpoint).
assert.equal(run(wrapped + wrapped, { rc: 459, r: user.r }).rc, 459);
// Entry rc 0 stays 0.
assert.equal(run(shell.probeShell("quietly graph dir, memory"), { rc: 0, r: user.r }).rc, 0);

for (const bad of ["", "   ", null, 42]) assert.throws(() => shell.probeShell(bad));
assert.equal(shell.rcTransparent("x\r\ny\n\n").split("\n").slice(1, 3).join("|"), "x|y");
console.log("stata probe shell core: PASS");
