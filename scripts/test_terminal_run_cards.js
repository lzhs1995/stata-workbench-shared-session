'use strict';
// Exercise the maintained terminal-panel serializer, webview and host clipboard
// receiver without a Stata engine. --browser adds layout and click checks in
// local Chromium (set CHROME_BIN outside macOS). No npm browser dependency.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const { spawnSync } = require('node:child_process');
const { createRequire } = require('node:module');
const patch = require('./apply_terminal_run_cards_patch');
const { setupPrompt } = require('./terminal_setup_prompt');
const root = path.join(__dirname, '..');
const filename = path.join(root, 'dist/extension.js');
const real = fs.readFileSync(filename, 'utf8');
const source = process.argv.includes('--candidate') ? patch.patchText(real) : real;
assert.ok(source.includes(patch.MARKER), 'Packaged entry must carry A5');
assert.equal(patch.patchText(patch.revertText(source)), source);
assert.equal(patch.patchText(source), source);
assert.throws(() => patch.patchText(source.replace('Copied AI setup prompt.', 'partial')), /anchor/);
const pkg = require('../package.json');
assert.equal(pkg.contributes.languages?.length || 0, 0);

function segment(start, end) {
  const at = source.indexOf(start);
  const finish = source.indexOf(end, at + start.length);
  assert.ok(at >= 0 && finish > at, start);
  return source.slice(at, finish);
}
const writes = [], notices = [], errors = [], outgoing = [];
let receive;
const webview = {
  cspSource: 'file:', asWebviewUri: file => pathToFileURL(file).href,
  onDidReceiveMessage(fn) { receive = fn; }, postMessage(msg) { outgoing.push(msg); },
};
const host = {
  require: createRequire(filename), Vk: path,
  oB: { Uri: { joinPath: path.join }, env: { clipboard: { async writeText(s) { writes.push(s); } } },
    window: { showInformationMessage(s) { notices.push(s); }, showErrorMessage(s) { errors.push(s); } } },
  bE: { startSpan: (info, fn) => fn() },
};
const terminalClass = segment('var Pk=class g{static currentPanel', ';LDA.exports=');
const contract = vm.runInNewContext(segment('function _k(', 'var Pk=class g{') + terminalClass + ';' +
  segment('function FDA(', 'function pDA(') + ';({Pk,JO,FDA})', host);
contract.Pk.currentPanel = { webview };
contract.Pk._setupWebviewHandlers();
contract.Pk._webviewReady = true;
contract.Pk.finishStreamingEntry('mixed', { rc: 0, stdout: '{err}early Stata error\n{txt}later success' });
assert.equal(outgoing.find(m => m.type === 'runFinished').hasError, true, 'earlier error survives successful final rc');
const run = { source: 'agent', agentName: 'You', runId: 'h1' };
const origin = contract.JO('display 3', { rc: 0, stdout: '3', __wbCardRun: run });
assert.equal(origin.runId, 'h1');
assert.equal(origin.origin, 'You · h1');
assert.equal(origin.originKind, 'agent', 'an agent display name cannot determine the role');
const warning = contract.JO('display 4', { rc: 0, stderr: 'previous diagnostic' });
assert.equal(warning.stderr, 'previous diagnostic', 'entry must retain stderr with final rc zero');
assert.equal(contract.JO('display 4', { rc: 0 }).origin, null, 'legacy entry without known owner');
const human = contract.JO('display 1', { rc: 0, stdout: '1', __wbCardRun: { source: 'human-file', runId: 'h2' } });
const internal = contract.JO('display 2', { rc: 0, stdout: '2', __wbCardRun: { source: 'internal-recovery', runId: 'h3' } });
assert.deepEqual([human.runId, internal.runId], ['h2', 'h3']);

function browserChecks() {
  function check(ok, label) { if (!ok) throw new Error(label); }
  function send(data) { window.dispatchEvent(new MessageEvent('message', { data })); }
  function shown(el) { return el.getClientRects().length > 0; }
  const cards = document.querySelectorAll('.entry');
  check(cards.length === 3 && !window.testMessages.some(m => m.terminalWebview?.initializationError), 'initial render');
  check(cards[0].dataset.originKind === 'agent' && cards[0].textContent.includes('You · h1'), 'historical agent owner');
  check(cards[1].dataset.originKind === 'human', 'historical human owner');
  const internal = cards[2];
  check(internal.dataset.originKind === 'internal' && !shown(internal.querySelector('.output-pane.active')), 'successful internal check folded');
  cards[0].querySelector('.run-fold').click();
  check(!shown(cards[0].querySelector('.user-bubble')), 'fold hides code');
  check(shown(cards[0].querySelector('.output-header')), 'fold keeps run status');
  cards[0].querySelector('.run-fold').click();
  check(shown(cards[0].querySelector('.user-bubble')), 'unfold restores code');
  document.getElementById('copy-ai-setup').click();
  check(window.testMessages.at(-1).type === 'copyAISetupPrompt' && !('rc' in window.testMessages.at(-1)), 'global setup button');
  send({ type: 'runStarted', code: 'synthetic example', runId: 'live', origin: 'Codex · live', originKind: 'agent' });
  send({ type: 'busy', value: true });
  const live = document.querySelector('[data-run-id="live"].entry');
  check(live.dataset.originKind === 'agent' && !shown(live.querySelector('.run-fold')), 'active run always expanded');
  const stop = document.getElementById('stop-btn');
  check(shown(stop) && !stop.disabled, 'Stop available while other cards folded');
  stop.click();
  check(window.testMessages.at(-1).type === 'cancelRun', 'original Stop action');
  send({ type: 'runFinished', runId: 'live', rc: 0, success: true, stdout: 'hello' });
  live.querySelector('.run-fold').click();
  check(!shown(live.querySelector('.output-pane.active')), 'completed streaming run folds');
  send({ type: 'runFailed', runId: 'live', message: 'synthetic private message\nr(111);' });
  check(shown(live.querySelector('.output-pane.active .error')) && !shown(live.querySelector('.run-fold')), 'late failure expands and fixes error in view');
  live.querySelector('.run-copy-setup').click();
  check(JSON.stringify(window.testMessages.at(-1)) === JSON.stringify({ type: 'copyAISetupPrompt', rc: 111 }), 'only numeric error leaves the view');
  send({ type: 'runStarted', runId: 'cancel', code: 'synthetic', origin: 'You · cancel', originKind: 'human' });
  send({ type: 'runCancelled', runId: 'cancel', message: 'Stopped by user.' });
  const cancelled = document.querySelector('.entry[data-run-id="cancel"]');
  check(shown(cancelled.querySelector('.output-pane.active .error')) && !shown(cancelled.querySelector('.run-fold')), 'cancel remains visible');
  send({ type: 'runStarted', runId: 'early', code: 'synthetic', origin: 'You · early', originKind: 'human' });
  send({ type: 'taskDone', runId: 'early', rc: 9 });
  send({ type: 'runFinished', runId: 'early', rc: 0, success: true });
  const early = document.querySelector('.entry[data-run-id="early"]');
  check(!shown(early.querySelector('.run-fold')), 'early nonzero result cannot be folded after a later summary');
  check(early.querySelector('.run-error-code').textContent.includes('r(9)'), 'early error remains visible after a later rc 0');
  check(document.getElementById('run-status-title-early').textContent.includes('Stata Output (failed)'), 'early nonzero taskDone keeps failed card title');
  check(document.getElementById('run-rc-early').textContent.includes('RC 9'), 'early nonzero taskDone keeps nonzero RC badge');
  check(shown(document.getElementById('run-tabs-early')), 'early nonzero taskDone keeps output/errors tabs visible');
  check(shown(stop), 'toolbar Stop outside every card');
}

function checkBrowser() {
  const chrome = process.env.CHROME_BIN || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : 'chromium');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-terminal-card-'));
  try {
    const nonce = 'a5OfflineWebview';
    const html = contract.FDA(webview, root, nonce, null, [origin, human, internal]);
    const fakeVsCode = '<script nonce="' + nonce + '">window.testMessages=[];var state;window.acquireVsCodeApi=()=>({getState:()=>state,setState:s=>{state=s},postMessage:m=>window.testMessages.push(m)});</script>';
    const verify = '<script nonce="' + nonce + '">try{(' + browserChecks + ')();document.body.dataset.test="PASS";}catch(e){document.body.dataset.test="FAIL";document.body.dataset.failure=e.message;}</script>';
    // The icon font CDN is irrelevant to local layout and cannot be contacted offline.
    const offlineHtml = html.replace(/<link[^>]+href="https:\/\/unpkg.com[^>]+>/g, '')
      .replace('<title>Stata Terminal</title>', '<title>Stata Terminal</title>' + fakeVsCode)
      .replace('</body>', verify + '</body>');
    const htmlPath = path.join(temp, 'terminal.html');
    fs.writeFileSync(htmlPath, offlineHtml);
    const cli = spawnSync(chrome, ['--headless', '--disable-gpu', '--no-first-run', '--disable-background-networking',
      '--disable-component-update', '--host-resolver-rules=MAP * ~NOTFOUND', '--allow-file-access-from-files',
      '--user-data-dir=' + path.join(temp, 'profile'), '--virtual-time-budget=2000', '--dump-dom', pathToFileURL(htmlPath).href],
      { encoding: 'utf8', timeout: 45000, maxBuffer: 4 * 1024 * 1024 });
    if (cli.error) throw cli.error;
    assert.equal(cli.status, 0, 'Chromium exit');
    assert.match(cli.stdout.match(/<body[^>]*>/)?.[0] || '', /data-test="PASS"/);
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}
(async () => {
  await receive({ type: 'copyAISetupPrompt', rc: 111, text: 'synthetic-private-value', stderr: 'extra data' });
  assert.deepEqual(writes, [setupPrompt(111)]);
  assert.ok(notices.length === 1 && !writes[0].includes('synthetic-private-value'));
  await receive({ type: 'copyAISetupPrompt', rc: '111\nprivate' });
  assert.equal(writes[1], setupPrompt());
  host.oB.env.clipboard.writeText = async () => { throw new Error('clipboard unavailable'); };
  await receive({ type: 'copyAISetupPrompt' });
  assert.equal(errors.length, 1);
  if (process.argv.includes('--browser')) checkBrowser();
  console.log('TERMINAL_RUN_CARDS_PASS' + (process.argv.includes('--browser') ? ' HEADLESS_CHROMIUM_REAL_DOM' : ''));
})().catch(error => { console.error(error); process.exitCode = 1; });
