"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const path = require("node:path");
const patch = require("./apply_exact_marker_fast_release_patch");
const daily = fs.readFileSync(path.join(__dirname, "../dist/extension.js"), "utf8");
const before = patch.revertBundle(daily);
assert.equal(patch.patchBundle(before), daily);
assert.equal(patch.patchBundle(daily), daily);
assert.throws(() => patch.patchBundle(before.replace("idleMs >= completionIdleMs", "false")), /anchor/);
const code = daily.slice(daily.indexOf("function __codexCreateManualSelectionWatchdog("), daily.indexOf("globalThis.__codexCreateManualSelectionWatchdog ="));
const core = require("./execution_lifecycle_core");
function fixture(runId, transport = new Promise(() => {})) {
  const timers = new Map();
  const bridge = { lifecycle: { runId, perRunEvidenceRequired: true } };
  const scope = { __codexExecutionAdapter: core, __codexBridgeState: bridge, __codexSetPostRunBusy() {},
    JA: fs, Buffer, setInterval: () => 1, clearInterval() {},
    setTimeout(fn, ms) { timers.set(fn,ms); return fn; }, clearTimeout(fn) { timers.delete(fn); } };
  const create = vm.runInNewContext(code + "\n__codexCreateManualSelectionWatchdog", scope);
  const watch = create(runId, { pollMs: 2000 });
  const guard = watch.guard(transport);
  return { watch, timers, bridge, guard };
}
const marker = "___CODEX_RUN_DONE_alpha___";
for (const file of ["/private/tmp/test folder/mcp_stata_alpha.log", "C:\\Temp\\mcp_stata_win.log", "/Users/test/mcp_stata_x.log"]) {
  const {watch} = fixture("alpha");
  watch.recordLog({logPath: file});
  assert.equal(watch.state.logPath, file);
}
for (const line of ["end of do-file", ". display " + marker, marker + "x", "___CODEX_RUN_DONE_other___",
  "___CODEX_CHECKPOINT_DONE___", marker + "\n" + marker, "r(111);\n" + marker]) {
  const {watch,timers} = fixture("alpha");
  watch.recordLog(line);
  assert.equal(timers.size, 0, line);
}
for (const [id, line] of [["alpha",marker],["pre-run-full-state-a","___CODEX_CHECKPOINT_DONE___"],
  ["soft-stop-restore-a","___CODEX_CHECKPOINT_RESTORED___"]]) {
  const {watch,timers,bridge} = fixture(id);
  watch.recordLog('{com}. display "' + line + '"');
  assert.equal(timers.size,0);
  watch.recordLog("{res}{txt}" + line + "\n");
  assert.equal(watch.state.sawExactCompletionMarker,true);
  assert.deepEqual([...timers.values()], [50]);
  assert.notEqual(bridge.lifecycle.perRunCompletionMarkerVerified,true);
}
assert.ok(code.includes("state.sawExactCompletionMarker ? Math.min(completionIdleMs, 50) : completionIdleMs"));
async function checkWakeup() {
  const dir = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "wb-fast-release-"));
  const logPath = path.join(dir, "mcp_stata_alpha.log");
  try {
    for (const disk of ["end of do-file", marker + "\n" + marker, marker]) {
      fs.writeFileSync(logPath, disk + "\n");
      const {watch, timers, guard, bridge} = fixture("alpha", Promise.resolve({ success: true, logPath }));
      let result;
      guard.then(value => { result = value; });
      await new Promise(resolve => setImmediate(resolve));
      watch.recordLog(marker);
      watch.recordLog("{res}" + marker);
      if (disk === marker) {
        assert.equal(timers.size, 0, "already verified on transport completion");
      } else {
        for (let i = 0; i < 10; i++) {
          assert.deepEqual([...timers.values()], [50]);
          const [wake] = timers.keys();
          timers.delete(wake);
          wake();
        }
        assert.equal(timers.size, 0, "bounded flush checks");
      }
      await new Promise(resolve => setImmediate(resolve));
      if (disk === marker) {
        assert.equal(bridge.lifecycle.perRunCompletionMarkerVerified, true);
        assert.equal(result?.completionMarkerVerified, true);
        assert.equal(result.logPath, logPath);
      } else {
        assert.equal(result, undefined);
        assert.notEqual(bridge.lifecycle.perRunCompletionMarkerVerified, true);
      }
    }
    fs.writeFileSync(logPath, "end of do-file\n");
    const late = fixture("alpha", Promise.resolve({success:true,logPath}));
    await new Promise(resolve => setImmediate(resolve));
    assert.notEqual(late.bridge.lifecycle.perRunCompletionMarkerVerified,true);
    fs.appendFileSync(logPath, marker + "\n");
    const [flush] = late.timers.keys();
    late.timers.delete(flush);
    flush();
    assert.equal(late.bridge.lifecycle.perRunCompletionMarkerVerified,true);
    assert.equal((await late.guard).completionMarkerVerified,true);
    assert.equal(late.timers.size,0);
    for (const rc of [459, 9]) {
      const logText = `{res}___CODEX_RUN_RC_alpha___=${rc}\n{res}${marker}\n`;
      fs.writeFileSync(logPath, logText);
      const f = fixture("alpha", Promise.resolve({ success:true, rc:0, raw:{rc:0}, logPath }));
      const out = await f.guard;
      assert.equal(out.rc,rc);
      assert.equal(out.success,false);
      assert.equal(out.hasError,true);
      assert.equal(out.error.rc,rc);
      assert.equal(out.raw.rc,0);
      assert.equal(f.timers.size,0);
      const classify = require("./stata_error_outcome_core").classify;
      const input = {runId:"alpha", result:out, lifecycle:f.bridge.lifecycle, logPath, logText,
        completionMarker:marker, error:out.error};
      assert.equal(classify(input).stataRc,rc);
      for (const delta of [{cancelled:true}, {runId:"beta"}, {logText:logText + marker},
        {logText:marker}, {logText:logText.replace("=" + rc, "=111")}, {logPath:logPath+".other"}]) {
        assert.equal(classify({...input,...delta}).confirmed,false);
      }
    }
    const failed = fixture("alpha", Promise.resolve({ success: false, rc: 111 }));
    failed.watch.recordLog(marker);
    assert.equal((await failed.guard).rc, 111);
    assert.equal(failed.timers.size, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
checkWakeup().then(() => {
  console.log("EXACT_MARKER_FAST_RELEASE_PASS reversible, scoped, 50ms, disk ownership, no callback-only success");
}).catch(error => { console.error(error); process.exitCode = 1; });
