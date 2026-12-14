'use strict';

// Maintained terminal-panel module in dist/extension.js. The upstream directory
// is a hash-pinned, unmodified comparison build, not the packaged extension.
const fs = require('node:fs');
const path = require('node:path');
const fingerprint = require('./finalize_bundle_identity');
const MARKER = '/* Workbench 0.2.2 A5: terminal run cards */';
const ORIGIN = 'require("../scripts/next_session_core")';
const clipboardHandler = [
  'if(I.type==="copyAISetupPrompt"){',
  'try{await oB.env.clipboard.writeText(require("../scripts/terminal_setup_prompt").setupPrompt(I.rc));',
  'oB.window.showInformationMessage("Copied AI setup prompt.")}',
  'catch{oB.window.showErrorMessage("Could not copy the AI setup prompt.")}return}',
].join('');
const beforeHistory = '        div.innerHTML = userHtml + systemHtml;\n        chatStream.appendChild(div);';
const start = '        ensureRunGroup(runId, code, msg.origin);';
const setupButton = '        <button id="copy-ai-setup" type="button" class="btn btn-ghost btn-sm">Copy AI Setup Prompt</button>\n';
const openBrowser = '        <button class="btn btn-ghost btn-icon" id="btn-open-browser"';
const browserBinding = "    const btnOpenBrowser = document.getElementById('btn-open-browser');";
const clickHandler = [
  "    document.getElementById('copy-ai-setup').addEventListener('click', () => vscode.postMessage({ type: 'copyAISetupPrompt' }));",
  "    chatStream.addEventListener('click', event => {",
  "        const button = event.target.closest('.run-fold, .run-copy-setup');",
  '        if (!button) return;',
  "        const group = button.closest('.entry');",
  '        if (!group) return;',
  "        if (button.classList.contains('run-copy-setup')) {",
  "            vscode.postMessage({ type: 'copyAISetupPrompt', rc: Number(group.dataset.errorRc) || null });",
  "        } else if (!button.hidden && group.dataset.runProblem !== 'true') {",
  "            window.stataUI.setRunFold(group, !group.classList.contains('run-folded'));",
  '            saveState();',
  '        }',
  '    });',
].join('\n');
const taskDone = "        // Clear local progress bars\n";
const applyFinished = '        const hasError = msg.hasError === true;';
const problem = 'msg.success !== true || hasError || (msg.rc != null && msg.rc !== 0) || !!msg.stderr';
const sessionState = '(globalThis.__codexBridgeState?.busy?globalThis.__codexBridgeState:null)';
const confirmedBridgeKind = '(globalThis.__codexLastAcquireDecision?.ok&&(globalThis.__codexLastAcquireDecision.runId===(__runId||null)||globalThis.__codexLastAcquireDecision.runId===(__run||null))?globalThis.__codexLastAcquireDecision.kind:null)||"normal"';
const finishStatus = [
  '        // Update header status indicator',
  '        updateStatusIndicator(success, msg.rc);',
  '        setBusy(false);',
].join('\n');
const finishStatusAfter = [
  '        // Update header status indicator',
  "        if (run.group?.dataset.runProblem === 'true') {",
  '            const problemRc = Number(run.group.dataset.errorRc) || (msg.rc != null && msg.rc !== 0 ? msg.rc : null);',
  "            if (run.statusDot) run.statusDot.style.color = 'var(--accent-error)';",
  "            if (run.statusTitle) run.statusTitle.textContent = 'Stata Output ' + '(failed)';",
  "            if (run.rcEl && problemRc != null) run.rcEl.textContent = 'RC ' + String(problemRc);",
  "            if (run.tabsContainer) run.tabsContainer.style.display = 'flex';",
  '            if (run.stderrEl && !stderr && success) {',
  "                run.stderrEl.style.display = 'block';",
  "                run.stderrEl.innerHTML = problemRc != null ? ('Run failed (RC ' + problemRc + ')') : 'Run failed';",
  '            }',
  '            updateStatusIndicator(false, problemRc);',
  '        } else {',
  '            updateStatusIndicator(success, msg.rc);',
  '        }',
  '        setBusy(false);',
].join('\n');
const PAIRS = [
  // Capture the original identity when the non-streaming producers still own
  // their run. Never use the currently active window run to identify history.
  ['sanitizeAgentName(o.agentName):null,kind:o.kind||"normal"});', 'sanitizeAgentName(o.agentName):null,kind:__codexDecision.kind||"normal"});'],
  ['source:o.source,kind:o.kind,agentName:o.agentName', 'source:o.source,kind:__codexDecision.kind||"normal",agentName:o.agentName'],
  ['await $RA(__code,__r,__label)', 'await $RA(__code,__r,__label,{source:__source,kind:' + confirmedBridgeKind + ',runId:__runId,agentName:' + ORIGIN + '.sanitizeAgentName(__p.agentName||__p.agentId||__req.headers["x-agent-name"])})'],
  ['await $RA(I,t,Q)', 'await $RA(I,t,Q,{source:"human-selection",runId:__codexHumanRunId})'],
  ['await $RA(s,a,A)', 'await $RA(s,a,A,{source:"human-file",runId:__codexHumanFileRunId})'],
  ['async function $RA(g,A,I){let Q=AyA(A);bF(A,g),Gg.addEntry(g,A,I,kM,lM)}',
    'async function $RA(g,A,I,run){let Q=AyA(A);bF(A,g),Gg.addEntry(g,{...A,__wbCardRun:run},I,kM,lM)}'],
  ['return{code:g,success:E,hasError:C.hasError,rc:I', MARKER + 'let run=A?.__wbCardRun;return{runId:run?.runId||A?.runId||null,origin:run?' + ORIGIN + '.originLabel(run):null,originKind:run?' + ORIGIN + '.originOf(run.source,run.kind):null,code:g,success:E,hasError:C.hasError,rc:I'],
  ['__codexNextOriginLabel(B,true):null}', '__codexNextOriginLabel(B,true):null,originKind:"human"}'],
  ['__codexNextOriginLabel(o,false):null}', '__codexNextOriginLabel(o,false):null,originKind:' + ORIGIN + '.originOf(' + sessionState + '?.source,' + sessionState + '?.kind)}'],
  ['if(I.type==="openDataBrowser"){oB.commands', clipboardHandler + 'if(I.type==="openDataBrowser"){oB.commands'],
  [openBrowser, setupButton + openBrowser],
  [browserBinding, browserBinding + '\n' + clickHandler],
  ['e=E&&(A?.stdout||A?.contentText)||"",t=E?"":Q;', 'e=E&&(A?.stdout||A?.contentText)||"",t=Q;'],
  ['stderr:r?"":o,artifacts:__codexTerminalArtifacts', 'stderr:o,artifacts:__codexTerminalArtifacts'],
  ['stderr:e?"":B,logPath:I?.logPath', 'stderr:B,logPath:I?.logPath'],
  ['type:"runFinished",runId:A,rc:Q,success:e,durationMs:', 'type:"runFinished",runId:A,rc:Q,success:e,hasError:E.hasError||!!I?.stderr||!!I?.error,durationMs:'],
  [start, '        const run = ensureRunGroup(runId, code, msg.origin);\n        window.stataUI.initRunCard?.(run.group, msg.origin, msg.originKind);'],
  [beforeHistory, '        div.innerHTML = userHtml + systemHtml;\n        window.stataUI.initRunCard?.(div, entry.origin, entry.originKind);\n        window.stataUI.recordCardOutcome?.(div, entry, hasProblem || !!entry.stderr);\n        chatStream.appendChild(div);'],
  ["            entryDivs.forEach(group => {", "            entryDivs.forEach(group => {\n                window.stataUI.restoreRunCard?.(group);"],
  [taskDone, "        if (msg.rc != null && msg.rc !== 0) window.stataUI.recordCardOutcome?.(run.group, msg, true);\n" + taskDone],
  [applyFinished, applyFinished + '\n        window.stataUI.recordCardOutcome?.(run.group, msg, ' + problem + ');'],
  ["        if (run.statusDot) run.statusDot.style.color = 'var(--accent-warning)';", "        window.stataUI.recordCardOutcome?.(run.group, msg, true);\n        if (run.statusDot) run.statusDot.style.color = 'var(--accent-warning)';"],
  ["        if (run.statusDot) run.statusDot.style.color = 'var(--accent-error)';", "        window.stataUI.recordCardOutcome?.(run.group, msg, true);\n        if (run.statusDot) run.statusDot.style.color = 'var(--accent-error)';"],
  [finishStatus, finishStatusAfter],
];

function unique(source, anchor) {
  if (source.split(anchor).length !== 2) throw Error('Missing or ambiguous terminal run card anchor: ' + anchor.slice(0, 72));
}
function patchText(source) {
  if (source.includes(MARKER)) {
    for (const [, after] of PAIRS) unique(source, after);
    return source;
  }
  for (const [before, after] of PAIRS) {
    unique(source, before);
    source = source.replace(before, () => after);
  }
  return source;
}
function revertText(source) {
  for (const [before, after] of [...PAIRS].reverse()) {
    unique(source, after);
    source = source.replace(after, () => before);
  }
  return source;
}
function patchBundle(source, options = {}) {
  const text = patchText(source);
  return options.finalize === false ? text : fingerprint.finalize(text).text;
}
function revertBundle(source, options = {}) {
  const text = revertText(source);
  return options.finalize === false ? text : fingerprint.finalize(text).text;
}
if (require.main === module) {
  const target = path.join(__dirname, '../dist/extension.js');
  const before = fs.readFileSync(target, 'utf8');
  const after = patchBundle(before);
  if (before !== after) fs.writeFileSync(target, after);
}
module.exports = { MARKER, patchText, revertText, patchBundle, revertBundle };
