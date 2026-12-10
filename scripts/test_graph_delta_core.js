#!/usr/bin/env node
"use strict";

// v0.2.2 A1: graph delta rules and the export body. The same strings, emitted
// from the patched bundle, ran on StataNow 19.5 MP in lead-20261208/
// v022-a1-graph-calibration-20261210/t6_result.json (clock line, current graph
// restored inside and outside the exported set, _rc and r(mean) unchanged).
const assert = require("node:assert/strict");
const core = require("./graph_delta_core");

const CLOCK = "10 Dec 2026 14:02:06";
const inventory = (rows, clock) => rows.map((row, i) => `${i + 1}\t${row[0]}\t${row[1]}`).concat(clock ? [`#clock\t${clock}`] : []).join("\n") + "\n";

// Inventory: the clock is the optional last row and stays out of the entries.
const parsed = core.parseInventory(inventory([["Graph", CLOCK + " "], ["gx", "10 Dec 2026 14:01:59 "]], CLOCK));
assert.equal(parsed.stataClock, CLOCK);
assert.deepEqual(JSON.parse(JSON.stringify(parsed)), [
  { sequence: 1, graphName: "Graph", signature: CLOCK + " " },
  { sequence: 2, graphName: "gx", signature: "10 Dec 2026 14:01:59 " },
]);
assert.equal(Object.keys(parsed).length, 2, "clock is not an enumerable entry");
assert.equal(core.parseInventory(inventory([["Graph", "s"]])).stataClock, null, "a manifest without clock still parses");
assert.deepEqual([...core.parseInventory("")], []);
assert.equal(core.parseInventory(`#clock\t${CLOCK}\n`).stataClock, CLOCK, "no graphs, clock only");
for (const bad of ["1\tGraph\n", "2\tGraph\ts\n", "1\tGraph\ts\n2\tGraph\ts\n", "1\t\ts\n", `#clock\t${CLOCK}\n1\tGraph\ts\n`]) {
  assert.throws(() => core.parseInventory(bad), /invalid graph inventory manifest/, JSON.stringify(bad));
}
assert.equal(core.clockLine("__codex_gi_fh"), "    file write `__codex_gi_fh' \"#clock\" _tab \"`c(current_date)' `c(current_time)'\" _n");

// Delta: a changed or new graph is exported; an unchanged one is dropped unless
// it carries the baseline clock's second and the run may have redrawn it.
const base = core.parseInventory(inventory([["Graph", CLOCK + " "], ["old", "10 Dec 2026 13:00:00 "], ["moved", "a"]], CLOCK));
const post = [
  { graphName: "Graph", signature: CLOCK + " " },
  { graphName: "old", signature: "10 Dec 2026 13:00:00 " },
  { graphName: "moved", signature: "b" },
  { graphName: "fresh", signature: "c" },
];
const pick = (list) => list.map((e) => e.graphName + (e.unconfirmed ? "?" : ""));
assert.deepEqual(pick(core.changedGraphs(base, post, undefined)), ["Graph?", "moved", "fresh"]);
assert.deepEqual(pick(core.changedGraphs(base, post, { graphCommandCount: 2 })), ["Graph?", "moved", "fresh"]);
assert.deepEqual(pick(core.changedGraphs(base, post, { graphCommandCount: 0 })), ["moved", "fresh"], "no graph command, no same-second suspicion");
assert.deepEqual(pick(core.changedGraphs([...base], post, undefined)), ["moved", "fresh"], "a baseline without clock flags nothing");
assert.deepEqual(pick(core.changedGraphs([], post.slice(0, 1), undefined)), ["Graph"], "no baseline: every graph is new");
assert.ok(!("unconfirmed" in core.changedGraphs(base, post)[1]), "confirmed entries are not marked");

// Export body: the current graph is recorded first, matched by checksum while
// exporting, searched among the other graphs only when not found, and shown last.
const root = "/tmp/codex-manual-graphs-x";
const entries = [{ graphName: "ga", file: root + "/graph_001_ga.svg" }, { graphName: "gb", file: root + "/graph_002_gb.svg" }];
const body = core.exportLines(entries, root, ["ga", "gb", "old1"]);
assert.equal(body[0], "capture noisily {");
assert.equal(body.at(-1), "  if \"`__codex_graph_cur'\" != \"\" capture quietly graph display `__codex_graph_cur'");
const at = (text) => body.findIndex((line) => line.includes(text));
assert.ok(at(`graph export "${root}/current.svg"`) < at("graph display ga"), "current graph recorded before any display");
assert.ok(at("graph display ga") < at(`graph export "${root}/graph_001_ga.svg"`));
assert.ok(at(`graph export "${root}/graph_001_ga.svg"`) < at("graph display gb"));
assert.ok(body.includes(`    capture quietly checksum "${root}/graph_002_gb.svg"`));
assert.ok(body.includes("    foreach __codex_graph_name in old1 {"), "only graphs outside the export set are searched");
assert.equal(body.filter((line) => /\{$/.test(line)).length, body.filter((line) => /^\s*\}$/.test(line)).length + 1,
  "balanced except the block the caller closes");
assert.ok(!core.exportLines(entries, root, ["ga", "gb"]).some((line) => line.includes("foreach")), "no search when every graph is exported");
for (const unsafe of ['/tmp/a"b', "/tmp/a`b", "/tmp/a$b", "/tmp/a\nb", ""]) {
  assert.throws(() => core.exportLines(entries, unsafe, []), /unsafe graph export path/);
}
assert.throws(() => core.exportLines([{ graphName: "g", file: '/tmp/x"y.svg' }], root, []), /unsafe graph export path/);
assert.equal(core.exportLines(entries, "C:\\Users\\a\\Temp\\g", [])[1], '  local __codex_graph_dir "C:/Users/a/Temp/g"');

console.log(JSON.stringify({ verdict: "PASS", liveStata: "t6_result.json (StataNow 19.5 MP, macOS)" }));
