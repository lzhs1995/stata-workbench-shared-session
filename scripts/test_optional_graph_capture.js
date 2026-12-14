"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path"), vm = require("node:vm");
const test = require("node:test");
const opt = require("./optional_graph_capture"), patch = require("./apply_optional_graph_capture_patch");
const projection = require("./visible_log_projection"), shell = require("./stata_probe_shell_core");
const raw = fs.readFileSync(path.join(__dirname, "..", "dist", "extension.js"), "utf8");
const base = raw.includes(patch.MARKER) ? patch.revertBundle(raw, {finalize:false}) : raw;
const bundle = patch.patchBundle(base, {finalize:false});
const config = value => () => ({get:(key, fallback) => {assert.equal(key,"graphs.keepReplacedUnnamed"); assert.equal(fallback,false); return value;}});
const sample = 'sysuse auto, clear\nscatter price mpg\nline weight length\nhistogram price\n';

function fixture(t) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "optional-graph-"));
  t.after(() => fs.rmSync(dataDir, {recursive:true, force:true}));
  return {dataDir, sessionId:path.basename(dataDir)};
}
test('strict configuration and conservatively accepted commands', t => {
  const s = fixture(t);
  for (const value of [false, undefined, 'true', 1]) assert.equal(opt.planFor(config(value), sample, sample, 'r0', 'manual-selection', s, false), null);
  assert.deepEqual(fs.readdirSync(s.dataDir), []);
  assert.equal(opt.enabled(() => {throw new Error();}), false);
  assert.equal(require('../package.json').contributes.configuration.properties['stataMcp.graphs.keepReplacedUnnamed'].default,false);
  for (const unsafe of ['capture scatter nosuchvar','scatter a b, name(g, replace)','scatter a b, n(g)','scatter a b, nodraw',
    'scatter a b ///','do x.do','program define mine','clear all','adopath reset','python: run()', '#delimit ;', 'foreach i in 1 2 {', '/* multi','input x','display "multi', 'capture program drop __wb_gsnap']) assert.deepEqual(opt.slots(sample+unsafe),[],unsafe);
  assert.deepEqual(opt.slots('scatter x y'), []);
  assert.deepEqual(opt.slots(sample), [1,2]);
  assert.deepEqual(opt.slots('sysuse auto, clear\nquietly scatter price mpg\nnoi line weight length\nquietly regress price mpg\ncapture summarize price\nhistogram price\n'), [1,2]);
});

test('one source-bound line per captured graph, private files, native fallback and complete artifacts only', t => {
  const s = fixture(t), file = path.join(s.dataDir, 'user.do');
  fs.writeFileSync(file, sample);
  for (const source of ['manual-selection','terminal-input','human-file','visible-bridge']) {
    const id = 'run-'+source, useFile = /file|bridge/.test(source), native = useFile ? 'do "'+file+'"' : sample;
    const plan = opt.planFor(config(true),sample,native,id,source,s,useFile);
    const marked = native + '\n* done';
    assert.equal(opt.materialize(plan, marked), marked);
    const body = useFile ? fs.readFileSync(path.join(plan.dir,'source.do'),'utf8') : plan.runner;
    const added = body.split('\n').filter(s => /^__wb_gsnap/.test(s));
    assert.deepEqual(added, Array(2).fill(projection.graphCommand(id,source)));
    for (const line of added) assert.equal(projection.displayMessage({type:'taskDone',runId:id,stdout:'. '+line+'\n'}).stdout,'');
    assert.equal(body.split('\n').filter(line => !added.includes(line)).join('\n'), sample);
    assert.equal(fs.readFileSync(file,'utf8'), sample);
    const ado = fs.readFileSync(plan.ado,'utf8'), setup = opt.setup(plan);
    assert.ok(ado.indexOf('local __wb_rc0 = _rc') > 0 && ado.indexOf('local __wb_rc0 = _rc') < ado.indexOf('c(trace)') && ado.indexOf('local __wb_rc0 = _rc') < ado.indexOf('version 17'));
    assert.match(ado,/capture error `__wb_rc0'\n    if .* set trace on/);
    assert.ok(ado.indexOf('_return hold') < ado.indexOf('graph export') && ado.indexOf('_return restore') > ado.indexOf('graph export'));
    assert.ok(setup.includes(': properties __wb_gsnap') && setup.includes(plan.owner) && setup.includes(plan.ado.replace(/\\/g,'/')));
    opt.confirm(plan); assert.equal(plan.ready,false);
    fs.writeFileSync(path.join(plan.dir,'ready'),plan.owner+'\n'); opt.confirm(plan);
    assert.equal(opt.materialize(plan,marked), plan.runner + marked.slice(plan.native.length));
    for (const n of [1,2]) fs.writeFileSync(path.join(plan.dir,n+'.svg'),'<svg/>');
    fs.writeFileSync(path.join(plan.dir,'1.ok'),'1\n');
    assert.deepEqual(opt.artifacts(plan).map(f=>path.basename(f.path)), ['1.svg']);
    assert.equal(opt.planFor(config(true),sample,native,id,source,s,useFile),null,'run id cannot reuse previous files');
  }
});
test('real guarded inventory, per-route dispatch and patch inversion', async t => {
  new vm.Script(bundle);
  assert.equal(patch.revertBundle(bundle, {finalize:false}),base);
  assert.equal(patch.patchBundle(bundle,{finalize:false}),bundle);
  assert.throws(()=>patch.patchBundle(base+'\n    if (completionMarker) {',{finalize:false}),/ambiguous/);
  for (const anchor of ['.materialize(__codexPreparedGraphRuns.get(e)', '.materialize(__codexPreparedGraphRuns.get(A?.runId)',
    '.materialize(__codexPreparedGraphRuns.get(__run)', '.materialize(__codexPreparedGraphRuns.get(r)', 'artifacts.unshift(...retained)']) assert.ok(bundle.includes(anchor));
  const s=fixture(t), id='run-12', plan=opt.planFor(config(true),sample,sample,id,'manual-selection',s,false);
  const start=bundle.indexOf('async function __codexCaptureGraphInventory(cwd) {');
  const end=bundle.indexOf('async function __codexBeginGraphRun(', start);
  const sent=[];
  const context={require: key=>key==='os'?{tmpdir:()=>s.dataDir}:require(key),rg:path,JA:fs,
    __codexExecGuardRef:{POLICY:{SHORT_INTERNAL:'short'}},__codexGuardWrap:(_,rid,cb)=>cb(),zg:{runSelection:async code=>{
      const m=code.match(/file open [^\n]+ using "([^"]+inventory\.tsv)"/);
      assert.ok(m); fs.writeFileSync(m[1],''); sent.push(code); return {success:true,rc:0};}}};
  const inventory=vm.runInNewContext(bundle.slice(start,end)+'\n__codexCaptureGraphInventory',context);
  await inventory(null); await inventory(null,plan);
  assert.ok(!sent[0].includes('__wb_gsnap') && sent[1].includes(opt.setup(plan)));
  assert.ok(sent.every(shell.isTransparent));
  assert.ok(sent[1].indexOf('_return hold')<sent[1].indexOf(opt.setup(plan)) && sent[1].indexOf('_return restore')>sent[1].indexOf(opt.setup(plan)));
});

test('B2: CRLF selection preserves optional graph capture when keepReplacedUnnamed is enabled', t => {
  const s = fixture(t);
  const crlf = 'quietly scatter y x\r\nquietly line y x\r\n';
  const lf = 'quietly scatter y x\nquietly line y x\n';
  assert.deepEqual(opt.slots(crlf), [0]);
  const plan = opt.planFor(config(true), crlf, lf, 'run-crlf', 'manual-selection', s, false);
  assert.ok(plan && plan.count === 1);
  assert.ok(!plan.runner.includes('\r'), 'generated runner normalizes CRLF cleanly');
  fs.writeFileSync(path.join(plan.dir, 'ready'), plan.owner + '\n');
  opt.confirm(plan);
  assert.equal(plan.ready, true);
  const materialized = opt.materialize(plan, lf + '#delimit cr\n* done\n');
  assert.ok(materialized.includes('__wb_gsnap'));
  assert.ok(bundle.includes('preparedCode.replace(/\\r\\n/g, "\\n") === text.replace(/\\r\\n/g, "\\n")'));
});
