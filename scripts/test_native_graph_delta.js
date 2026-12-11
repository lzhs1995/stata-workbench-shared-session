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

    console.log(JSON.stringify({ verdict: "PASS", bundleSha256: digest(bundle), revertedSha256: digest(reverted),
      realBundleFunctions: NAMES.filter(name => name !== "__codexBuildRunFileGraphExportCode"),
      runFileCode: "do <file>", liveStata: false }));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
