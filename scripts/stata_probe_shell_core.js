"use strict";

// v0.2.2 A2: an internal probe that runs between two user runs (graph
// inventory, post-run graph export, pre-run checkpoint) must leave the
// user's c(rc) and r() as the previous user run left them.
//
// The patched mcp-stata worker (stata_stream_state_patch.js) carries the
// native c(rc) a completed block ended with into the next run. A probe is
// therefore invisible when its last statement is `capture error <entry rc>`.
// Without it, the probe's own trailing capture (file close, r() restore)
// leaves 0, and the next `display _rc` shows 0 instead of the user's 111.
// Checked on StataNow 19.5 MP, lead-20261208/v022-a2-rc-calibration-20261210.

const RC0 = "__wb_probe_rc0";
const HOLD = "__wb_probe_r";
const BODY_RC = "__wb_probe_body_rc";
const RESTORE_RC = "__wb_probe_restore_rc";

function lines(code) {
  if (typeof code !== "string" || !code.trim()) throw new Error("probe code must be non-empty Stata code");
  return code.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
}

// For probes that already hold and restore r() themselves: record the entry
// rc before anything runs and re-raise it as the last statement. A probe
// failure still exits nonzero before the last line, so callers see it.
function rcTransparent(code) {
  return [`local ${RC0} = _rc`, ...lines(code), `capture error \`${RC0}'`, `local ${RC0}`, ""].join("\n");
}

// Full shell for probes without their own guard: r() is held around the
// body, Break is honored only inside the body, and a body or restore failure
// exits with its own rc after r() is back.
function probeShell(body) {
  return [
    "nobreak {",
    `local ${RC0} = _rc`,
    `tempname ${HOLD}`,
    `_return hold \`${HOLD}'`,
    "capture noisily break {",
    ...lines(body).map((line) => "    " + line),
    "}",
    `local ${BODY_RC} = _rc`,
    `capture _return restore \`${HOLD}'`,
    `local ${RESTORE_RC} = _rc`,
    "}",
    `if \`${BODY_RC}' exit \`${BODY_RC}'`,
    `if \`${RESTORE_RC}' exit \`${RESTORE_RC}'`,
    `capture error \`${RC0}'`,
    `local ${RC0}`,
    "",
  ].join("\n");
}

function isTransparent(code) {
  const tail = String(code || "").replace(/\n+$/, "").split("\n").slice(-2);
  return tail[0] === `capture error \`${RC0}'` && tail[1] === `local ${RC0}`;
}

module.exports = { RC0, rcTransparent, probeShell, isTransparent };
