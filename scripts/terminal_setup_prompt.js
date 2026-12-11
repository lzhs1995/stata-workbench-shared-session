'use strict';

// Clipboard content is assembled in the extension host. Only a Stata return
// code can cross from the webview into the fixed instructions.
function setupPrompt(rc) {
  const lines = [
    'Use the Stata Workbench Shared Session already started in my ordinary VS Code project window.',
    'Locate the installed extension with: code --locate-extension lzhs1995.stata-workbench-shared-session',
    'Replace EXTENSION_PATH with that directory and SESSION_ID with the ID for my project window.',
    'python "EXTENSION_PATH/tools/workbench_agent.py" sessions',
    'python "EXTENSION_PATH/tools/workbench_agent.py" status --session SESSION_ID',
    'For an existing workflow, replace WORKFLOW_DIR with its original receipt directory:',
    'python "EXTENSION_PATH/tools/workbench_agent.py" reconcile --workflow "WORKFLOW_DIR"',
    'Report the selected window and its status. Wait for my instructions before running Stata.',
  ];
  if (Number.isInteger(rc) && rc > 0 && rc <= 65535) lines.push('Stata error: r(' + rc + ');');
  return lines.join('\n');
}

module.exports = { setupPrompt };
