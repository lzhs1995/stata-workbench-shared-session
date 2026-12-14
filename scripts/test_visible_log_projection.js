"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const vm = require("node:vm");
const path = require("node:path");
const test = require("node:test");
const core = require("./visible_log_projection");
const lifecycle = require("./execution_lifecycle_core");
const patch = require("./apply_visible_log_projection_patch");
const paths = path.join(__dirname, "..", "dist", "extension.js");
const current = fs.readFileSync(paths, "utf8");
const source = patch.patchBundle(current, { finalize: false });
const rid = "run_20", marker = "___CODEX_RUN_DONE_" + rid + "___";
function transcript(route) {
  return core.completionCommand(rid, route).split("\n").map(s => "{com}. " + s + "\r\n").join("") + "{res}{txt}" + marker + "\r\n";
}
const example = '{com}. display "___CODEX_RUN_DONE_example___"\r\n{res}___CODEX_RUN_DONE_example___\r\n';
const same = '{com}. display as text "' + marker + '"\r\n{res}{txt}' + marker + '\r\n';
const gsnap = core.graphCommand(rid, "manual-selection");

function between(start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return source.slice(a, b);
}

test("product dispatch appends its own bound completion despite active-ID user text on every route", () => {
  for (const [start, end, id, field] of [
    ["let __codexManualSelectionExactMarker=", "/* codex patch rc.7.10.9:", { e: rid }, "__codexSelectionBody"],
    ["let __codexBridgeExactMarker=", "/* codex patch rc.7.7:", { __run: rid }, "__code"],
    ["let __codexTerminalCompletionMarker=", "/* codex patch rc.7: Terminal input exact completion marker", { A: { runId: rid } }, "__codexTerminalCode"],
  ]) {
    const context = { require, ...id, [field]: 'display as text "' + marker + '"' };
    const func = new vm.Script("(function(){" + between(start, end) + "})()");
    func.runInNewContext(context);
    const first = context[field];
    func.runInNewContext(context);
    assert.equal(context[field], first);
    assert.match(first, /\n\* \/\*wb:[a-f0-9]{20}\*\/\ndisplay as text/);
    assert.equal((first.match(/display as text/g) || []).length, 2);
  }
  assert.equal(source.split('.completionCommand(r,"human-file")').length - 1, 2);
});

test("actual terminal message boundary: raw callback and final/backfilled screen retain separate bytes", () => {
  const posted = [];
  const context = { require, posted };
  const panel = vm.runInNewContext('(class g{static currentPanel={webview:{postMessage(m){posted.push(m)}}};static _webviewReady=true;' + between("static _postMessage(A)", "static _flushPendingMessages()") + '})', context);
  const other = '{com}. __wb_gsnap ' + rid + '\r\n';
  for (const route of ["manual-selection", "human-file", "visible-bridge", "terminal-input"]) {
    const control = transcript(route), graph = '{com}. ' + gsnap + '\r\n';
    const raw = example + same + other + control + graph + '{err}r(111);\r\n';
    const expected = example + same + other + '{err}r(111);\r\n';
    posted.length = 0;
    const rows = raw.match(/[^\n]+\n/g);
    for (const text of rows) panel._postMessage({type:"runLogAppend",runId:rid,text});
    assert.equal(posted.map(m => m.text).join(""), expected);
    for (const type of ["taskDone", "runFinished"]) {
      const payload = { type, runId:rid, stdout:raw, fullStdout:raw, stderr:"r(111);" };
      panel._postMessage(payload);
      assert.equal(posted.at(-1).stdout, expected);
      assert.equal(posted.at(-1).fullStdout, expected);
      assert.equal(payload.stdout, raw);
      assert.equal(posted.at(-1).stderr, "r(111);");
    }
    const foreign = core.displayMessage({type:"taskDone",runId:"other",stdout:raw});
    assert.equal(foreign.stdout, raw);
    const interruption = '{com}. '+ core.completionCommand(rid,route).split('\n')[0]+'\n{err}r(123);\n'+same;
    assert.equal(core.displayMessage({type:"taskDone",runId:rid,stdout:interruption}).stdout, '{err}r(123);\n'+same);
  }
  assert.equal(patch.patchBundle(source,{finalize:false}), source);
  assert.equal(patch.patchBundle(patch.revertBundle(source, {finalize:false}),{finalize:false}), source);
});

test("byte-paged terminal log hides only the bound control lines, including split records",async () => {
  const header = example + "世界\r\n", tail = "{err}r(111);\r\n", control = transcript("human-file");
  const log = Buffer.from(header + control + tail);
  const read = async (p,o,l) => ({data:log.subarray(o,o+l).toString(),next_offset:Math.min(log.length,o+l)});
  const start = Buffer.byteLength(header), stop = start + Buffer.byteLength(control);
  for (let offset=start-1;offset<stop+1;offset+=3) {
    const n=8, result=await core.displayPage(read,rid,"fixture",offset,n);
    const visible=Buffer.from([...log.subarray(offset,offset+n)].filter((_,i)=>offset+i<start||offset+i>=stop));
    assert.equal(result.data,visible.toString());
    assert.equal(result.next_offset,Math.min(log.length,offset+n));
  }
});

test("missing/duplicate marker or command echo alone cannot verify a completed per-run log", () => {
  const done = transcript("visible-bridge");
  for (const [text, valid] of [[done,true], [example,false], [done+done,false], [done.slice(0,done.indexOf('{res}')),false]]) {
    assert.equal(lifecycle.inspectLogText(text,rid).completionMarkerVerified, valid);
  }
});

test("B1 + A2: byte-0 streaming log verification (>64 KB duplicate, active-ID user text) and append/init history projection", () => {
  const done = transcript("visible-bridge");
  const pad = "{txt}" + "x".repeat(70000) + "\r\n";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "wb-proj-b1-"));
  try {
    const cases = [
      ["missing", "", false],
      ["normal", done, true],
      ["adjacentDuplicate", done + done, false],
      ["longLogDuplicate", done + pad + done, false],
      ["userExampleThenCompletion", example + done, true],
      ["activeIdTextOnly", same, false],
      ["activeIdTextAndCompletion", same + done, true],
    ];
    for (const [name, content, expected] of cases) {
      const logFile = path.join(tmpDir, name + ".log");
      fs.writeFileSync(logFile, content, "utf8");
      assert.equal(lifecycle.inspectLogText(content, rid).completionMarkerVerified, expected, name + " text");
      assert.equal(lifecycle.inspectLogFile(logFile, rid).completionMarkerVerified, expected, name + " file");
    }
    const raw = example + same + done + "{com}. " + gsnap + "\r\n{txt}ok\r\n";
    const clean = example + same + "{txt}ok\r\n";
    const appended = core.displayMessage({ type: "append", entry: { runId: rid, stdout: raw, fullStdout: raw } });
    assert.equal(appended.entry.stdout, clean);
    assert.equal(appended.entry.fullStdout, clean);
    const inited = core.displayMessage({ type: "init", history: [{ runId: rid, stdout: raw, fullStdout: raw }] });
    assert.equal(inited.history[0].stdout, clean);
    assert.equal(inited.history[0].fullStdout, clean);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
