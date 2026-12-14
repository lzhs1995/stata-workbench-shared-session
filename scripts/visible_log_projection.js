"use strict";

// A fresh extension-host secret binds generated source to this process. A short
// standalone Stata comment delimits the generated command without relying on
// a marker-looking user command or result for provenance. No per-run registry.
const crypto = require("node:crypto");
const secret = crypto.randomBytes(32);
const sources = ["manual-selection", "human-file", "terminal-input", "visible-bridge"];
const states = new Map();
const issuedRuns = new Set();

function rememberIssued(runId) {
  if (!issuedRuns.has(runId) && issuedRuns.size >= 4096) {
    issuedRuns.delete(issuedRuns.values().next().value);
  }
  issuedRuns.add(runId);
}

function hasBoundCompletion(runId) {
  return issuedRuns.has(String(runId || ""));
}

function boundary(runId, source) {
  if (!sources.includes(source) || !/^[A-Za-z0-9_.-]+$/.test(runId || "")) throw new Error("invalid control source or run ID");
  const tag = crypto.createHmac("sha256", secret).update(source + "\n" + runId).digest("hex").slice(0, 20);
  return "/*wb:" + tag + "*/";
}

function completionCommand(runId, source) {
  const tag = boundary(runId, source);
  rememberIssued(runId);
  return "* " + tag + '\ndisplay as text "___CODEX_RUN_DONE_' + runId + '___"';
}

function graphCommand(runId, source) {
  const tag = boundary(runId, source);
  rememberIssued(runId);
  return "__wb_gsnap " + runId + " " + tag;
}

function newState(runId, source) {
  const tags = (source ? [source] : sources).map(s => boundary(runId, s));
  const marker = "___CODEX_RUN_DONE_" + runId + "___";
  return { openings: new Set(tags.map(t => ". * " + t)), graphs: new Set(tags.map(t => ". __wb_gsnap " + runId + " " + t)),
    echo: '. display as text "' + marker + '"', marker, phase: 0, evidence: 0 };
}

function consume(line, state) {
  const value = line.trim().replace(/^(?:\{(?:com|inp|res|txt)\}\s*)+/i, "").trim();
  if (state.phase === 1 && value === state.echo) { state.phase = 2; return true; }
  if (state.phase === 2 && value === state.marker) { state.phase = 0; state.evidence++; return true; }
  // Stata can log an empty prompt or a formatting-only line between commands.
  if (value === "" || value === ".") return false;
  state.phase = state.openings.has(value) ? 1 : 0;
  return state.phase === 1 || state.graphs.has(value);
}

function project(text, state) {
  if (typeof text !== "string" || !text) return text;
  return text.replace(/[^\n]*(?:\n|$)/g, line => consume(line, state) ? "" : line);
}

function projectEntry(entry) {
  const rid = entry?.runId || entry?.__wbCardRun?.runId;
  if (!entry || typeof entry !== "object" || !/^[A-Za-z0-9_.-]+$/.test(rid || "")) return entry;
  const result = { ...entry };
  for (const field of ["stdout", "fullStdout"]) {
    if (entry[field]) result[field] = project(entry[field], newState(rid));
  }
  return result;
}

// The MCP client hands onLog complete physical lines (and one final unterminated
// line). Keep only its control phase between calls. Other terminal messages
// carry snapshots, so each gets an independent parser for its own run ID.
function displayMessage(msg) {
  if (!msg || typeof msg !== "object") return msg;
  if (msg.type === "append" && msg.entry) return { ...msg, entry: projectEntry(msg.entry) };
  if (msg.type === "init" && Array.isArray(msg.history)) return { ...msg, history: msg.history.map(projectEntry) };
  if (!/^[A-Za-z0-9_.-]+$/.test(msg.runId || "")) return msg;
  if (msg.type === "runLogAppend") {
    const state = states.get(msg.runId) || newState(msg.runId);
    const text = project(msg.text, state);
    if (state.phase) states.set(msg.runId, state); else states.delete(msg.runId);
    return { ...msg, text };
  }
  if (msg.type === "runFinished" || msg.type === "taskDone" || msg.type === "task_done") {
    if (msg.type === "runFinished") states.delete(msg.runId);
    const result = { ...msg };
    for (const field of ["stdout", "fullStdout"]) if (msg[field]) result[field] = project(msg[field], newState(msg.runId));
    return result;
  }
  if (msg.type === "runFailed" || msg.type === "runCancelled") states.delete(msg.runId);
  return msg;
}

// Read a short overlap on either side of a paged UI read so a marker split
// at the byte boundary of the requested window is projected consistently.
// Byte offsets still name the unmodified disk log, including for UTF-8 data.
async function displayPage(read, runId, path, offset, limit) {
  if (!/^[A-Za-z0-9_.-]+$/.test(runId || "") || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit <= 0) return read(path, offset, limit);
  const margin = 4096;
  const start = Math.max(0, offset - margin);
  const page = await read(path, offset, limit);
  if (!page?.data) return page;
  if (!Number.isSafeInteger(page.next_offset) || page.next_offset <= offset) return page;
  const [before, after] = await Promise.all([
    start < offset ? read(path, start, offset - start) : null,
    read(path, page.next_offset, margin),
  ]);
  const prefix = before?.data || "", combined = prefix + page.data + (after?.data || "");
  const state = newState(runId), kept = [];
  let pos = 0;
  for (const match of combined.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0], end = pos + line.length;
    const lo = Math.max(pos, prefix.length), hi = Math.min(end, prefix.length + page.data.length);
    if (!consume(line, state) && lo < hi) kept.push(combined.slice(lo, hi));
    pos = end;
  }
  return { ...page, data: kept.join("") };
}

module.exports = { completionCommand, graphCommand, hasBoundCompletion, newState, consume, projectEntry, displayMessage, displayPage };
