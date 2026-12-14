#!/usr/bin/env node
"use strict";

// Workbench 0.2.2 A1+A2. Runs the real graph preparation and post-run export
// functions of the packaged bundle at its default graph setting. The negative
// control uses the bytes that preceded native graph delta in the replay chain.
// Graph instrumentation, temp-copy writers,
// the guard and the engine are fixture boundaries; no Stata or UI starts.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const acorn = require("acorn");
const walk = require("acorn-walk");
const patch = require("./apply_native_graph_delta_patch");
const later = require("./later_bundle_patches");
const shell = require("./stata_probe_shell_core");
const delta = require("./graph_delta_core");
const fingerprint = require("./finalize_bundle_identity");

const bundle = fs.readFileSync(path.join(__dirname, "..", "dist", "extension.js"), "utf8");
const sealed = later.revertAfter(bundle, "./apply_native_graph_delta_patch");
const reverted = patch.revertBundle(sealed);
const digest = text => crypto.createHash("sha256").update(text).digest("hex");
const NAMES = ["__codexPrepareGraphRunCode", "__codexPrepareHumanFileGraphRun", "__codexGraphScanTextForCode",
  "__codexResolveSingleDoFilePath", "__codexShouldIncludeGraphs", "__codexIsComplexManualSelection",
  "__codexTrimTrailingRunFileNonExecutable", "__codexActivateNamedGraphExports", "__codexSplitPaginationPrefix",
  "__codexStataString", "__codexBuildCompletionMarker", "__codexAppendCompletionMarker",
  "__codexBuildRunFileGraphExportCode", "__codexExportCurrentGraphsForPanel", "__codexBuildGraphSignatureMap",
  "__codexGraphNaturalCompare", "__codexGraphSafeFileName"];

function declarations(source) {
  const found = new Map();
  walk.simple(acorn.parse(source, { ecmaVersion: "latest", allowReturnOutsideFunction: true }), {
    FunctionDeclaration(node) {
      if (!NAMES.includes(node.id?.name)) return;
      assert.ok(!found.has(node.id.name), node.id.name + " declared once");
      found.set(node.id.name, source.slice(node.start, node.end));
    },
  });
  return found;
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), "native-graph-delta-"));
const doFile = path.join(root, "two graphs.do");
const SAME_SECOND = "10 Dec 2026 14:02:06";
const doText = 'sysuse auto, clear\nscatter price mpg\nhistogram price\nregress price mpg\n';
fs.writeFileSync(doFile, doText);

function sandbox(source) {
  const functions = declarations(source);
  const calls = { instrument: [], writes: [], runSelection: [], artifacts: [], marks: [], errors: [] };
  const tmp = fs.mkdtempSync(path.join(root, "tmp-"));
  const context = {
    JA: fs, rg: path, process: { cwd: () => root, env: {} }, Date, Math, JSON, String, Number, RegExp,
    require: name => name === "os" ? { tmpdir: () => tmp } : require(name),
    iA: { workspace: { getConfiguration: () => ({ get: (_key, defaultValue) => defaultValue }) } },
    __codexPreparedGraphRuns: new Map(), __codexGraphRunBaselines: new Map([["run-x", []]]),
    __codexGraphState: { version: 0 },
    __codexGraphMark: mark => calls.marks.push(mark), __codexGraphLog: line => calls.errors.push(line),
    // Instrumentation would succeed, so any remaining inline path is taken.
    __codexInstrumentStataGraphCode: (code, runId) => {
      calls.instrument.push(code);
      return { code: "INSTRUMENTED " + code, graphCommandCount: 2, snapshotRoot: tmp,
        manifestPath: path.join(tmp, "manifest.tsv") };
    },
    __codexVerifyPreparedRunFileCopy: () => ({ ok: true }),
    __codexWriteVerifiedInlineSnapshot: (...args) => { calls.writes.push(args[4]); return { ok: false }; },
    __codexWriteVisibleBridgeGuardedDoFile: () => { calls.writes.push("guarded"); return null; },
    __codexWriteActivatedGraphExportDoFile: () => { calls.writes.push("activated"); return null; },
    __codexCaptureGraphInventory: async () => [{ graphName: "Graph", signature: context.__postSignature || "after" }],
    __codexGuardWrap: async (policy, runId, work) => work(),
    __codexExecGuardRef: { POLICY: { SHORT_INTERNAL: "SHORT_INTERNAL" } },
    __codexRouteArtifactsSafe: (runId, artifacts) => calls.artifacts.push(...artifacts),
    zg: { runSelection: async code => {
      calls.runSelection.push(code);
      for (const match of code.matchAll(/graph export "([^"]+)"/g)) fs.writeFileSync(match[1], "<svg/>");
      return { success: true, rc: 0 };
    } },
  };
  context.globalThis = context;
  vm.createContext(context);
  vm.runInContext([...functions.values()].join("\n"), context);
  return { context, calls, functions };
}
async function exercise(source) {
  const s = sandbox(source);
  const run = expr => vm.runInContext(expr, s.context);
  const selection = run(`__codexPrepareGraphRunCode(${JSON.stringify(doText)}, "run-s", "manual-selection", ${JSON.stringify(root)})`);
  const humanFile = run(`__codexPrepareHumanFileGraphRun(${JSON.stringify(doFile)}, "run-f", ${JSON.stringify(root)})`);
  await run(`__codexExportCurrentGraphsForPanel("run-x", ${JSON.stringify(root)})`);
  const errors = [...s.calls.errors];
  // A graph redrawn within the baseline's second keeps its signature.
  s.context.__postSignature = SAME_SECOND + " ";
  s.context.__codexGraphRunBaselines.set("run-y", delta.parseInventory(`1\tGraph\t${SAME_SECOND} \n#clock\t${SAME_SECOND}\n`));
  await run(`__codexExportCurrentGraphsForPanel("run-y", ${JSON.stringify(root)})`);
  return { ...s, errors, selection, humanFile, exportCode: s.calls.runSelection[0], collision: s.calls.artifacts.slice(1) };
}

(async () => {
  try {
    // Native graph delta is replayed between cold cancel and disk admission.
    const layer = later.LATER.indexOf("./apply_native_graph_delta_patch");
    assert.ok(layer > 0);
    assert.equal(later.LATER[layer - 1], "./apply_cold_cancel_noop_patch");
    assert.equal(later.LATER[layer + 1], "./apply_disk_admission_patch");
    assert.equal(fingerprint.verify(bundle).ok, true);
    assert.equal(patch.patchBundle(reverted), sealed, "revert/patch round trip is byte-exact");
    assert.equal(patch.patchBundle(sealed), sealed, "byte idempotence");
    assert.ok(bundle.includes(patch.MARKER) && !reverted.includes(patch.MARKER));
    // Only the manifest sort comparison still names the old scope; nothing produces it.
    assert.ok(!bundle.includes("__codexBuildRunFileGraphExportCode") && !bundle.includes('Scope: "human-file-post-do-export"'));
    assert.ok(reverted.includes("function __codexBuildRunFileGraphExportCode("));
    assert.throws(() => patch.patchBundle(reverted + "\n" + patch.PAIRS[0][0]), /ambiguous/);
    assert.throws(() => patch.patchBundle(sealed + "\n__codexBuildRunFileGraphExportCode"), /tail still present/);
    assert.throws(() => patch.revertBundle(reverted), /missing/);

    const now = await exercise(bundle);
    const before = await exercise(reverted);
    assert.deepEqual([now.errors, before.errors], [[], []], "no preparation fell into its catch");

    // Run Selection: user code is not instrumented; one baseline and a delta export follow.
    assert.equal(now.selection.mode, "native-delta-export");
    assert.equal(now.selection.captureBaseline, true);
    assert.ok(now.selection.code.startsWith(doText), "selection runs as written");
    assert.equal(before.selection.mode, "inline-snapshot", "negative control: previous bundle instrumented it");

    // Run File: the file itself runs; no export tail, no instrumented or activated copy.
    assert.equal(now.humanFile.mode, "native-delta-export");
    assert.equal(now.humanFile.captureBaseline, true);
    assert.equal(now.humanFile.code, `do "${doFile.replace(/\\/g, "/")}"`);
    assert.equal(now.humanFile.sourceRewriteScope, "human-file-native-delta");
    assert.deepEqual([now.calls.instrument, now.calls.writes], [[], []]);
    assert.equal(before.humanFile.sourceRewriteScope, "human-file-post-do-export");
    assert.match(before.humanFile.code, /^do "[^"]+"\n\ncapture noisily \{[\s\S]*graph dir, memory/);
    assert.ok(before.calls.instrument.length > 0, "negative control: previous bundle instrumented the file");

    // Post-run export runs in the rc-transparent probe shell, puts the current
    // graph back, and still delivers the graph.
    assert.ok(shell.isTransparent(now.exportCode), "export restores the entry rc");
    const exportRoot = code => code.replace(/[^"]*codex-manual-graphs-[^"/]+/g, "<export-root>");
    const expected = shell.probeShell([...delta.exportLines([{ graphName: "Graph", file: "<export-root>/graph_001_Graph.svg" }],
      "<export-root>", ["Graph"]), "}"].join("\n"));
    assert.equal(exportRoot(now.exportCode), expected, "graph_delta_core export body in the probe shell");
    assert.ok(!before.exportCode.includes("checksum"), "negative control: previous export left the last exported graph current");
    assert.ok(now.exportCode.indexOf("_return hold") < now.exportCode.indexOf("graph display Graph"));
    assert.ok(now.exportCode.indexOf("graph export") < now.exportCode.indexOf("_return restore"));
    assert.ok(!shell.isTransparent(before.exportCode), "negative control: previous export reset _rc/r()");
    assert.deepEqual([now.calls.artifacts.length, before.calls.artifacts.length], [2, 1]);
    assert.equal(now.calls.artifacts[0].label, "1. Graph");
    // Same-second redraw: exported and labelled, where the previous bundle dropped it as old.
    assert.deepEqual(now.collision.map(a => [a.label, a.unconfirmed]), [["1. Graph (unconfirmed: redrawn within the same second)", true]]);
    assert.equal(now.calls.marks.at(-1).unconfirmedGraphCount, 1);
    assert.deepEqual(before.collision, [], "negative control: previous bundle exported nothing");

    // B2 + B3: Stata prefixes (quietly/noisily/capture/frame/version) and nested do-files.
    const s2 = sandbox(bundle);
    const run2 = expr => vm.runInContext(expr, s2.context);
    assert.equal(run2('__codexShouldIncludeGraphs("quietly scatter price mpg")'), true);
    const quietCode = "quietly scatter price mpg\nnoi line weight length\n";
    const quietSel = run2(`__codexPrepareGraphRunCode(${JSON.stringify(quietCode)}, "run-q", "manual-selection", ${JSON.stringify(root)})`);
    assert.equal(quietSel.captureBaseline, true);
    assert.equal(quietSel.graphCommandCount, 2);
    const nestedChild = path.join(root, "draw.do");
    const nestedWrapper = path.join(root, "wrapper.do");
    fs.writeFileSync(nestedChild, "scatter price mpg\n");
    fs.writeFileSync(nestedWrapper, 'do "draw.do"\n');
    const nestedSel = run2('__codexPrepareGraphRunCode(\'do "draw.do"\', "run-nd-sel", "manual-selection", ' + JSON.stringify(root) + ')');
    const nestedFile = run2('__codexPrepareHumanFileGraphRun(' + JSON.stringify(nestedWrapper) + ', "run-nd-file", ' + JSON.stringify(root) + ')');
    assert.equal(nestedSel.captureBaseline, true);
    assert.equal(nestedSel.graphCommandCount, undefined);
    assert.equal(nestedFile.captureBaseline, true);
    assert.equal(nestedFile.graphCommandCount, undefined);
    const baseInv = delta.parseInventory(`1\tGraph\t${SAME_SECOND} \n#clock\t${SAME_SECOND}\n`);
    const postInv = delta.parseInventory(`1\tGraph\t${SAME_SECOND} \n#clock\t${SAME_SECOND}\n`);
    assert.equal(delta.changedGraphs(baseInv, postInv, nestedSel).length, 1);
    assert.equal(delta.changedGraphs(baseInv, postInv, nestedFile).length, 1);

    // Run the same source through both packaged preparation paths. No Stata executes.
    const delimiterCases = [
      ["two commands", "#delimit ;\nlocal a 2; quietly scatter y x;\n#delimit cr\n", 1],
      ["CRLF and prefixes", "#delimit ; // note\r\nlocal a 2; qui\r\nscatter y x; capture noisily line y x;\r\n#delimit cr\r\n", 2],
      ["reset to CR", "#delimit ;\nlocal n 4;\n#delimit cr\nlocal x 5\nquietly /// comment\nscatter y x\n", 1],
      ["quoted separators", '#delimit ;\ndisplay "text; scatter y x; //"; local label "/* ; line y x; */";\n#delimit cr\n', 0],
      ["compound quotes", "#delimit ;\ndisplay \x60\"text \"q\"; scatter y x; \x60\"//\"'\"';\n#delimit cr\n", 0],
      ["comment syntax in a string", '#delimit ;\nlocal a "x // y; /* text"; quietly scatter y x;\n#delimit cr\n', 1],
      ["comments", "#delimit ;\n* scatter y x;\nlocal a 2; /* ; line y x;\n scatter q w; */ // ; histogram z;\n#delimit cr\n", 0],
      ["comment then graph", "#delimit ;\nlocal a 2; /* ; line y x; */ quietly scatter y x; // ; line q w;\n#delimit cr\n", 1],
      ["CR mode", 'display "#delimit ;"\nlocal a 2; scatter y x;\n', 0],
      ["abbreviated delimiter", "#d ;\nlocal a 1; qui scatter y x;\n#d cr\n", 1],
      ["star before graph", "#delimit ;\n* note; quietly scatter y x;\n#delimit cr\n", 1],
      ["nested block", "#delimit ;\nlocal a 2; /* /* note */; scatter z y; */ display 1;\n#delimit cr\n", 0],
      ["commented directive", "/* #delimit ; */\nquietly scatter y x\nline q w\n", 2],
      ["unfinished selection", '#delimit ;\nlocal a 2; display "continued', undefined],
      ["graph after quote", '#delimit ;\ndisplay "a; scatter y x; b"; line y x;\n#delimit cr\n', 1],
      ["nested file", '#delimit ;\nlocal a 2; do "child;plot.do";\n#delimit cr\n', undefined],
      ["macro-dispatched command", "local cmd scatter\n`cmd' y x\n", undefined],
    ];
    for (const [i, [label, text, count]] of delimiterCases.entries()) {
      const id = "delim-" + i;
      const file = path.join(root, id + ".do");
      fs.writeFileSync(file, text);
      const sel = s2.context.__codexPrepareGraphRunCode(text, id + "-sel", "manual-selection", root);
      const runFile = s2.context.__codexPrepareHumanFileGraphRun(file, id + "-file", root);
      for (const [source, result] of [["selection", sel], ["file", runFile]]) {
        const expected = count !== 0;
        const message = label + " / " + source;
        assert.equal(result.captureBaseline, expected, message);
        assert.equal(result.mode, expected ? "native-delta-export" : "no-graph", message);
        assert.equal(result.graphCommandCount, count, message);
        assert.equal(delta.changedGraphs(baseInv, postInv, result).length, Number(expected), message);
      }
      assert.equal(fs.readFileSync(file, "utf8"), text, label);
    }
    // B3: nested do/run calling a child do-file whose plot command uses a local macro.
    const macroChild = path.join(root, "draw_macro.do");
    fs.writeFileSync(macroChild, "local cmd scatter\n`cmd' y x\n");
    for (const verb of ["do", "run"]) {
      const call = `${verb} "draw_macro.do"\n`;
      const callFile = path.join(root, `call_${verb}_macro.do`);
      fs.writeFileSync(callFile, call);
      const sel = s2.context.__codexPrepareGraphRunCode(call, `b3-${verb}-sel`, "manual-selection", root);
      const runFile = s2.context.__codexPrepareHumanFileGraphRun(callFile, `b3-${verb}-file`, root);
      for (const [source, result] of [["selection", sel], ["file", runFile]]) {
        assert.equal(result.captureBaseline, true, `B3 ${verb} ${source} captureBaseline`);
        assert.equal(result.mode, "native-delta-export", `B3 ${verb} ${source} mode`);
        assert.equal(result.graphCommandCount, undefined, `B3 ${verb} ${source} graphCommandCount`);
        const ch = delta.changedGraphs(baseInv, postInv, result);
        assert.equal(ch.length, 1, `B3 ${verb} ${source} changedGraphs`);
        assert.equal(ch[0].unconfirmed, true, `B3 ${verb} ${source} unconfirmed`);
      }
    }
    assert.deepEqual([s2.calls.errors, s2.calls.instrument, s2.calls.writes], [[], [], []]);

    console.log(JSON.stringify({ verdict: "PASS", bundleSha256: digest(bundle), revertedSha256: digest(reverted),
      realBundleFunctions: NAMES.filter(name => name !== "__codexBuildRunFileGraphExportCode"),
      runFileCode: "do <file>", delimiterCases: delimiterCases.length, liveStata: false }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
