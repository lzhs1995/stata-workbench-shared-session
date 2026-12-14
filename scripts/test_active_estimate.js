#!/usr/bin/env node
'use strict';
// Synthetic files only. Check generated Stata source and fail-closed admission.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const test = require('node:test');
const core = require('./stop_checkpoint_core');
const b64 = s => Buffer.from(s).toString('base64');
const nonce = 'c'.repeat(32);

function fixture(t, who = 'cmd', named = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-active-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const snap = { path: path.join(root, 'before.dta'), runId: 'fixture', bytes: 1024 };
  core.initializeCheckpoint(snap, { checkpointNonce: nonce });
  const p = core.checkpointPaths(snap);
  for (const [key, name] of Object.entries({ activePath: 'active.tsv', activeModel: 'active.ster', activeMask: 'active-sample.dta' })) {
    assert.equal(p[key], path.join(p.stateDir, name));
  }
  fs.writeFileSync(snap.path, Buffer.alloc(1024, 1));
  fs.writeFileSync(p.snapshotReadyPath, 'ready\t' + nonce + '\tdata\n');
  for (const key of ['globalsPath', 'currentGraphPath', 'graphsPath']) fs.writeFileSync(p[key], '');
  fs.writeFileSync(p.defaultGraphObjectPath, '0\n');
  fs.writeFileSync(p.estimatesPath, named ? 'saved_a\nsaved_b\n' : '');
  if (named) for (const name of ['saved_a','saved_b']) {
    fs.writeFileSync(path.join(p.stateDir, 'estimate_' + name + '.ster'), Buffer.alloc(1024, 7));
  }
  const row = ['active-v1', nonce, who, b64('panelA'), '74', who === 'none' ? '' : b64('regress'), named ? b64('saved_a') : ''];
  fs.writeFileSync(p.activePath, row.join('\t') + '\n');
  if (who !== 'none') fs.writeFileSync(p.activeModel, Buffer.alloc(1024, 2));
  if (['cmd', 'user'].includes(who)) fs.writeFileSync(p.activeMask, Buffer.alloc(1024, 3));
  function finish() {
    core.finalizeCheckpoint(snap, { success: true, rc: 0 });
    assert.equal(snap.stateComplete, true, snap.stateError || 'complete fixture');
  }
  return { snap, p, row, finish };
}

function rejected(snap) {
  const plan = core.restorePlan(core.restoreCode(snap), true);
  assert.equal(plan.dispatch, false);
  assert.equal(plan.restore.ok, false);
}

test('checkpoint saves current result before switching to registered models', t => {
  const { snap } = fixture(t);
  const source = core.checkpointCode(snap);
  for (const s of ['active-v1', nonce, 'active.tsv', 'active.ster', 'active-sample.dta', 'e(sample)']) assert.ok(source.includes(s), s);
  assert.ok(source.indexOf('active.ster') < source.indexOf('estimates restore'));
});

for (const who of ['none', 'cmd', 'user', 'unset']) {
  test('full restore and frame check for ' + who, t => {
    const { snap, finish } = fixture(t, who);
    finish();
    const code = core.restoreCode(snap);
    assert.equal(core.restorePlan(code, true).dispatch, true);
    const load = code.indexOf('use "'+snap.path+'", clear');
    const frame = code.search(/c\(frame\)|st_framecurrent\s*\(/i);
    assert.ok(frame >= 0 && load > frame, 'frame identity must precede dataset replacement');
    assert.ok(code.slice(0, load).includes('panelA') || code.slice(0, load).includes(b64('panelA')));
    assert.match(code, /___CODEX_CHECKPOINT_RESTORED___/);
    assert.equal(code.includes('active.ster'), who !== 'none');
    const sampled = who === 'cmd' || who === 'user';
    assert.equal(code.includes('active-sample.dta'), sampled);
    if (sampled) {
      assert.match(code, /_frval\s*\(/i);
      assert.match(code, /estimates\s+esample\b/i);
      assert.ok(code.lastIndexOf('estimates esample') > code.indexOf('active.ster'));
    }
  });
}

test('named active estimate restored after all other registered models', t => {
  const { snap, finish } = fixture(t, 'cmd', true);
  finish();
  const code = core.restoreCode(snap);
  const active = code.search(/estimates\s+use[^\n]*active\.ster/);
  for (const name of ['saved_a', 'saved_b']) {
    const index = code.indexOf('estimate_' + name + '.ster');
    assert.ok(index >= 0 && index < active, name);
  }
});

for (const who of ['cmd', 'user', 'unset']) {
  test('L2 must report lost unnamed estimate even with empty registry for ' + who, t => {
    const { snap, finish } = fixture(t, who);
    finish();
    const lite = core.restoreCode(snap, undefined, { datasetOnly: true });
    assert.match(lite, /before\.dta/);
    assert.doesNotMatch(lite, /estimates\s+use|active\.ster|active-sample\.dta/);
    const state = core.softStopReadiness({ ok: true, degraded: core.restoreDowngradeSummary(snap) }, null);
    assert.equal(state.recoveryClass, 'RECOVERED_DEGRADED');
    assert.equal(state.ready, false);
  });
}

for (const key of ['activePath', 'activeModel', 'activeMask']) {
  test('missing ' + key + ' blocks dispatch', t => {
    const { snap, p, finish } = fixture(t);
    finish();
    fs.unlinkSync(p[key]);
    rejected(snap);
  });
  test('equal-size replacement of ' + key + ' after finalization blocks dispatch', t => {
    const { snap, p, row, finish } = fixture(t);
    finish();
    const original = fs.readFileSync(p[key]);
    row[4] = '75';
    const changed = key === 'activePath' ? Buffer.from(row.join('\t') + '\n') : Buffer.alloc(original.length, 5);
    assert.equal(changed.length, original.length);
    fs.writeFileSync(p[key], changed);
    rejected(snap);
  });
}

for (const [label, change] of [
  ['nonce', row => { row[1] = 'a'.repeat(32); }],
  ['version', row => { row[0] = 'active-v2'; }],
  ['who', row => { row[2] = 'other'; }],
  ['base64', row => { row[3] = '%'; }],
  ['noninteger N', row => { row[4] = '7.4'; }],
  ['extra field', row => { row.push('other'); }],
  ['extra row', row => { row.push('\n' + row.join('\t')); }],
]) {
  test('invalid ' + label + ' before finalization blocks restoration', t => {
    const { snap, p, row } = fixture(t);
    change(row);
    fs.writeFileSync(p.activePath, row.join('\t') + '\n');
    core.finalizeCheckpoint(snap, { success: true, rc: 0 });
    assert.equal(snap.stateComplete, false);
    rejected(snap);
  });
}

for (const [named, total] of [[true, 2], [false, 1]]) {
  test('L2 counts active state once, named=' + named, t => {
    const {snap, finish} = fixture(t, 'cmd', named);
    finish();
    const summary = core.restoreDowngradeSummary(snap);
    assert.equal(summary.skippedEstimates, total);
    assert.equal(summary.activeEstimateSkipped, true);
    assert.equal(core.softStopReadiness({ok:true, degraded:summary}, null).ready, false);
  });
}

test('active model, marker and sample contribute to restore budget', t => {
  const {snap,p,finish}=fixture(t);
  finish();
  assert.equal(snap.activeBytes, 2048 + fs.statSync(p.activePath).size);
  assert.equal(core.artifactRestoreTimeoutMs(snap,'win32'),30400);
  assert.equal(core.artifactRestoreTimeoutMs(snap,'darwin'),30250);
  assert.equal(core.byteRestoreTimeoutMs(snap), core.byteRestoreTimeoutMs({bytes:1024+snap.activeBytes}));
});

test('empty active state keeps a known zero-loss L2 result', t => {
  const {snap,finish}=fixture(t,'none');
  finish();
  const degraded=core.restoreDowngradeSummary(snap);
  assert.equal(degraded.activeEstimateSkipped,false);
  assert.equal(core.softStopReadiness({ok:true,degraded}, null).recoveryClass,'RECOVERED_FULL');
});

test('missing active state cannot report continuity', t => {
  const {snap,p,finish}=fixture(t);
  finish();
  fs.unlinkSync(p.activePath);
  assert.equal(core.restoreCode(snap,null,{datasetOnly:true}),core.REFUSED_RESTORE_CODE);
  assert.equal(core.softStopReadiness({ok:true,degraded:core.restoreDowngradeSummary(snap)},null).ready,false);
});

test('the captured dataset and mask remain paired', t => {
  const {snap,finish}=fixture(t);
  finish();
  fs.writeFileSync(snap.path, Buffer.alloc(1024,9));
  rejected(snap);
});

test('a new generation discards the previous binding and budget', t => {
  const {snap,finish}=fixture(t);
  finish();
  core.initializeCheckpoint(snap,{cleanStart:true});
  assert.equal(snap.activeBinding,null);
  assert.equal(snap.activePresent,false);
  assert.equal(snap.activeBytes,0);
  rejected(snap);
});

test('reject an active name absent from the original registry before dispatch', t => {
  const {snap,p,row}=fixture(t,'cmd',true);
  row[6]=b64('absent');
  fs.writeFileSync(p.activePath, row.join('\t')+'\n');
  core.finalizeCheckpoint(snap,{success:true,rc:0});
  assert.equal(snap.stateComplete,false);
  rejected(snap);
});

test('a removed active registration cannot be reported as a complete L2 restore', t => {
  const {snap,p,finish}=fixture(t,'cmd',true);
  finish();
  fs.writeFileSync(p.estimatesPath,'saved_b\n');
  rejected(snap);
  assert.equal(core.restoreCode(snap,null,{datasetOnly:true}), core.REFUSED_RESTORE_CODE);
});

test('bare e() is rejected before the hold step, even if the registry is empty', t => {
  const {snap}=fixture(t,'none');
  const code=core.checkpointCode(snap);
  const hold=code.indexOf('_estimates hold');
  for (const kind of ['matrix','numscalar','macro']) {
    const index=code.indexOf('st_dir("e()","'+kind+'","*")');
    assert.ok(index>=0 && index<hold);
  }
  assert.match(code.slice(0,hold),/__wb_no_model' == 1 error 459/);
});

test('validate the single byte mask and row count before loading the dataset', t => {
  const {snap,finish}=fixture(t);
  finish();
  const code=core.restoreCode(snap);
  const load=code.indexOf('use "'+snap.path+'", clear');
  assert.ok(load>0);
  const pre=code.slice(0,load);
  for (const s of ['confirm byte variable wb_sample, exact','c(k) != 1 | c(N) != 74 error 459','assert inlist(wb_sample,0,1)']) assert.ok(pre.includes(s));
});

test('preserve user mask source when restoring and switching named estimates', t => {
  const {snap,finish}=fixture(t,'user',true);
  finish();
  const code=core.restoreCode(snap);
  for (const name of ['saved_a','saved_b']) {
    const before=code.slice(code.indexOf('estimate_'+name+'.ster'),code.indexOf('estimates store '+name));
    assert.match(before,/st_global\("e\(_estimates_sample\)"\)=="user"/);
    assert.ok(before.includes('estimates esample: if _est_'+name+' == 1, replace'));
    assert.match(before,/& !.(__wb_user_mask)' mata: st_global/);
  }
  const active=code.slice(code.indexOf('active.ster'));
  assert.ok(active.includes('st_global("e(_estimates_name)", base64decode("'+b64('saved_a')+'"), "hidden")'));
  assert.ok(!active.includes('st_global("e(_estimates_sample)", "")'));
});

test('restore the cleanup macro after all estimates use calls', t => {
  const {snap,p,finish}=fixture(t,'cmd',true);
  fs.writeFileSync(p.globalsPath,'estimates_use_cleanup\t'+b64('preserved')+'\n');
  finish();
  const code=core.restoreCode(snap);
  const recovered=code.lastIndexOf(b64('preserved'));
  assert.ok(recovered>code.lastIndexOf('estimates use') && recovered<code.indexOf('___CODEX_CHECKPOINT_RESTORED___'));
});

test('snapshot.ready kind/obs mutation after finalization blocks L1 and L2 dispatch across all who modes', t => {
  for (const who of ['none', 'cmd', 'user', 'unset']) {
    const {snap,p,finish}=fixture(t, who);
    finish();
    assert.ok(core.restoreCode(snap).includes('use "' + snap.path + '", clear'), who + ' pre-tamper L1');
    fs.writeFileSync(p.snapshotReadyPath, `ready\t${snap.checkpointNonce}\tobs\t74\n`);
    assert.equal(core.restoreCode(snap), core.REFUSED_RESTORE_CODE, who + ' tampered obs L1');
    assert.equal(core.restoreCode(snap, null, { datasetOnly: true }), core.REFUSED_RESTORE_CODE, who + ' tampered obs L2');
    assert.equal(core.restorePlan(core.restoreCode(snap), true).dispatch, false, who + ' plan L1');
    assert.equal(core.restorePlan(core.restoreCode(snap, null, { datasetOnly: true }), true).dispatch, false, who + ' plan L2');
    fs.writeFileSync(p.snapshotReadyPath, `ready\t${snap.checkpointNonce}\tempty\n`);
    assert.equal(core.restoreCode(snap), core.REFUSED_RESTORE_CODE, who + ' tampered empty L1');
    assert.equal(core.restoreCode(snap, null, { datasetOnly: true }), core.REFUSED_RESTORE_CODE, who + ' tampered empty L2');
  }
  // Legitimate obs and empty snapshots finalized directly still pass L1 and L2.
  for (const [kind, line, expectCmd] of [['obs', 'obs\t74', 'set obs 74'], ['empty', 'empty', 'clear']]) {
    const {snap,p,finish}=fixture(t, 'none');
    fs.writeFileSync(p.snapshotReadyPath, `ready\t${snap.checkpointNonce}\t${line}\n`);
    finish();
    const l1 = core.restoreCode(snap);
    const l2 = core.restoreCode(snap, null, { datasetOnly: true });
    assert.ok(l1.includes(expectCmd) && l1 !== core.REFUSED_RESTORE_CODE, kind + ' valid L1');
    assert.ok(l2.includes(expectCmd) && l2 !== core.REFUSED_RESTORE_CODE, kind + ' valid L2');
  }
});
