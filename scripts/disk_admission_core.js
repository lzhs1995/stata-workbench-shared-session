"use strict";

// v0.2.2 D0: disk admission for the pre-run checkpoint. Pure decision logic;
// the caller samples free space at dispatch and again right before the
// checkpoint `save`, and passes every sample it has so far.
//
// Free bytes are statfs `bavail * bsize` (blocks available to an unprivileged
// user). Boundaries are decimal bytes and inclusive: at or below 20 GB after the
// projected write is low disk, at or below 40 GB is a warning.
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const LOW_DISK_BYTES = 20000000000;
const WARN_DISK_BYTES = 40000000000;
const REFUSED_NOT_DISPATCHED = "REFUSED_NOT_DISPATCHED";
const LOW_DISK_REASON = "low-disk-no-checkpoint";
const SKIPPED_LOW_DISK = "skipped-low-disk";
const HUMAN_LOW_DISK_WARNING = "本次 Stop 仅中断运行，不回滚内存数据";
// Every component of the checkpoint peak. A missing one makes the peak unknown.
const PEAK_COMPONENTS = Object.freeze([
  "data",               // all frames, strL included; at least the source file size
  "globals",
  "estimates",          // every stored .ster
  "graphs",             // every in-memory .gph
  "replacementOverlap", // old and new staging copies alive at the same time
]);

function byteCount(value) {
  const number = typeof value === "bigint" ? Number(value) : value;
  return typeof number === "number" && Number.isFinite(number) && number >= 0 ? number : null;
}

function sampleAvailableBytes(dir, options = {}) {
  const statfs = options.statfs || fs.statfsSync;
  // fs.statfsSync is Node >= 18.15 (VS Code >= 1.82); without it free space is unknown.
  if (typeof statfs !== "function") return { ok: false, bytes: null, error: "fs.statfsSync is not available" };
  try {
    const stat = statfs(dir);
    const bavail = byteCount(stat && stat.bavail);
    const bsize = byteCount(stat && stat.bsize);
    if (bavail === null || bsize === null) return { ok: false, bytes: null, error: "statfs returned invalid block counts" };
    const bytes = bavail * bsize;
    if (!Number.isFinite(bytes)) return { ok: false, bytes: null, error: "statfs returned invalid block counts" };
    return { ok: true, bytes, error: null };
  } catch (error) {
    return { ok: false, bytes: null, error: String((error && error.message) || error) };
  }
}

function peakBytes(components) {
  const unknown = [];
  let total = 0;
  for (const name of PEAK_COMPONENTS) {
    const bytes = byteCount(components && components[name]);
    if (bytes === null) unknown.push(name);
    else total += bytes;
  }
  return unknown.length ? { bytes: null, unknown } : { bytes: total, unknown };
}

function authorizedUserAction(value) {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

// options: { samples, reservedBytes, peak, route: "agent" | "human", userAction }
// samples are sampleAvailableBytes() results or plain byte counts; peak is a
// component object or a byte count. Anything unknown counts as low disk.
function decide(options = {}) {
  const unknown = [];
  const samples = Array.isArray(options.samples) ? options.samples : [];
  const available = [];
  for (const sample of samples) {
    const bytes = byteCount(sample && typeof sample === "object" ? (sample.ok === false ? null : sample.bytes) : sample);
    if (bytes === null) unknown.push("free-space-sample");
    else available.push(bytes);
  }
  if (!samples.length) unknown.push("free-space-sample");
  // Omitted means none; null is reservedBytes() saying they could not be read.
  const reserved = options.reservedBytes === undefined ? 0 : byteCount(options.reservedBytes);
  if (reserved === null) unknown.push("reserved-bytes");
  const peak = options.peak && typeof options.peak === "object"
    ? peakBytes(options.peak)
    : { bytes: byteCount(options.peak), unknown: byteCount(options.peak) === null ? ["peak"] : [] };
  if (peak.bytes === null) unknown.push(...peak.unknown.map((name) => `peak:${name}`));
  const availableBytes = available.length === samples.length && available.length ? Math.min(...available) : null;
  const projectedBytes = unknown.length ? null : availableBytes - reserved - peak.bytes;
  const diagnostics = {
    availableBytes,
    reservedBytes: reserved,
    peakBytes: peak.bytes,
    projectedBytes,
    sampleCount: samples.length,
    unknown,
  };
  if (projectedBytes !== null && projectedBytes > LOW_DISK_BYTES) {
    return { dispatch: true, checkpoint: "write", lowDiskWarning: projectedBytes <= WARN_DISK_BYTES, ...diagnostics };
  }
  // A person's run and the internal recovery smoke are never refused.
  if (options.route === "human" || options.route === "internal") {
    return { dispatch: true, checkpoint: SKIPPED_LOW_DISK, lowDiskWarning: true, warning: HUMAN_LOW_DISK_WARNING, ...diagnostics };
  }
  const userAction = authorizedUserAction(options.userAction);
  if (userAction !== null) {
    return { dispatch: true, checkpoint: SKIPPED_LOW_DISK, lowDiskWarning: true, userAction, ...diagnostics };
  }
  return { dispatch: false, status: REFUSED_NOT_DISPATCHED, reason: LOW_DISK_REASON, checkpoint: SKIPPED_LOW_DISK, lowDiskWarning: true, ...diagnostics };
}

// Largest peak a checkpoint may still write: projected > 20 GB exactly when
// peak < min(samples) - reserved - 20 GB. null when any input is unknown.
function writeBudgetBytes(samples, reservedBytes) {
  const { projectedBytes } = decide({ samples, reservedBytes, peak: 0 });
  return projectedBytes === null ? null : projectedBytes - LOW_DISK_BYTES;
}

// Same-volume reservations: every checkpoint that passed its peak gate keeps
// one record (its peak) until it settles, so another window writing to the
// same volume subtracts it. Records of ended processes
// are ignored and removed. The directory is per user (os.tmpdir()).
const RESERVATION_FILE = /^([0-9]+)-([0-9]+)-([0-9a-f]{16})\.json$/;

function reservationDir() {
  return path.join(os.tmpdir(), "stata-workbench-disk-reservations");
}

function volumeOf(dir) {
  try {
    return String(fs.statSync(dir).dev);
  } catch {
    return null;
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return Boolean(error && error.code === "EPERM");
  }
}

function reserve(volume, bytes, options = {}) {
  if (!/^[0-9]+$/.test(String(volume)) || byteCount(bytes) === null) return null;
  const dir = options.reservationDir || reservationDir();
  const pid = options.pid || process.pid;
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, `${volume}-${pid}-${crypto.randomBytes(8).toString("hex")}.json`);
  updateReservation(file, bytes);
  return file;
}

function updateReservation(file, bytes) {
  if (!Number.isSafeInteger(bytes) || bytes < 0) throw new Error("invalid reservation bytes");
  const [, volume, pid] = RESERVATION_FILE.exec(path.basename(file));
  const tmp = file + ".tmp";
  try {
    fs.writeFileSync(tmp, JSON.stringify({ volume, bytes, pid: Number(pid), createdAt: Date.now() }), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } finally { release(tmp); }
}

function release(file) {
  if (!file) return;
  try { fs.unlinkSync(file); } catch { /* already gone */ }
}

// null means the reservations could not be read: treated as unknown.
function reservedBytes(volume, options = {}) {
  if (volume === null || volume === undefined) return null;
  const dir = options.reservationDir || reservationDir();
  const alive = options.processAlive || processAlive;
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch (error) {
    return error && error.code === "ENOENT" ? 0 : null;
  }
  let total = 0;
  for (const name of names) {
    const match = RESERVATION_FILE.exec(name);
    if (!match || match[1] !== String(volume)) continue;
    const file = path.join(dir, name);
    if (file === options.excludeReservation) continue;
    let record = null;
    try { record = JSON.parse(fs.readFileSync(file, "utf8")); } catch (error) { if (error.code === "ENOENT") continue; }
    const bytes = byteCount(record && record.bytes);
    const pid = Number(match[2]);
    if (!alive(pid)) {
      release(file);
      continue;
    }
    if (!record || bytes === null || record.pid !== pid || record.volume !== String(volume)) return null;
    total += bytes;
  }
  return total;
}

// The envelope a low-disk Agent refusal returns over HTTP. `status` here is
// the HTTP status, so the decision's REFUSED_NOT_DISPATCHED goes in `error`.
const REFUSAL_HTTP_STATUS = 507;

function refusalEnvelope(decision, meta = {}) {
  const projected = decision && decision.projectedBytes;
  return {
    ok: false,
    status: REFUSAL_HTTP_STATUS,
    error: REFUSED_NOT_DISPATCHED,
    reasonCode: LOW_DISK_REASON,
    reason: LOW_DISK_REASON,
    preRunStage: "disk-admission",
    runId: meta.runId == null ? null : meta.runId,
    sourceMode: meta.sourceMode || null,
    payloadDispatched: false,
    recoveryRequired: false,
    retryable: false,
    checkpoint: SKIPPED_LOW_DISK,
    lowDiskWarning: true,
    floorBytes: LOW_DISK_BYTES,
    availableBytes: decision ? decision.availableBytes : null,
    reservedBytes: decision ? decision.reservedBytes : null,
    peakBytes: decision ? decision.peakBytes : null,
    projectedBytes: projected === undefined ? null : projected,
    unknown: decision && Array.isArray(decision.unknown) ? decision.unknown : [],
    message: (projected === null || projected === undefined
      ? "Free disk space after the pre-run checkpoint could not be bounded"
      : `Free disk space after the pre-run checkpoint would be ${projected} bytes, at or below 20,000,000,000`) +
      "; the run was not sent to Stata. Free disk space, or pass --user-action with the user's words to run once " +
      "without a checkpoint (Stop then interrupts the run and does not roll back data in memory).",
  };
}

function refusalError(decision, meta) {
  const envelope = refusalEnvelope(decision, meta);
  return Object.assign(new Error(`${REFUSED_NOT_DISPATCHED}: ${LOW_DISK_REASON}`), {
    code: REFUSED_NOT_DISPATCHED,
    __codexPreRunTimeout: envelope,
  });
}

// First sample, when a run is admitted. The peak is not known yet and 0 is
// its lower bound, so a low result here is final: an Agent run without
// --user-action is refused before any Stata command, including the graph
// baseline. Otherwise the caller passes the returned admission to
// stop_checkpoint_core.beginAtomic, which takes the second sample.
function admit(options = {}) {
  const route = options.route === "human" || options.route === "internal" ? options.route : "agent";
  const userAction = route === "agent" ? authorizedUserAction(options.userAction) : null;
  const volume = volumeOf(options.dir);
  const sample = sampleAvailableBytes(options.dir, options);
  const reserved = reservedBytes(volume, options);
  const decision = decide({ samples: [sample], reservedBytes: reserved, peak: 0, route, userAction });
  if (!decision.dispatch) throw refusalError(decision, options);
  return {
    route,
    userAction,
    dir: options.dir,
    volume,
    samples: [sample],
    reservedBytes: reserved,
    decision,
    statfs: options.statfs,
    reservationDir: options.reservationDir,
    processAlive: options.processAlive,
  };
}

function cardText(decision) {
  const said = decision.userAction ? ` Run once without a checkpoint at the user's request: ${JSON.stringify(decision.userAction)}.` : "";
  return `[Stata Workbench] checkpoint: ${SKIPPED_LOW_DISK} (${HUMAN_LOW_DISK_WARNING}). ` +
    `Free disk space after a checkpoint would be at or below 20 GB.${said}\n`;
}

// After the pre-run checkpoint stages and before the payload: refuse an Agent
// run whose checkpoint was skipped without --user-action, and put the warning
// on the run's card when it was skipped.
function enforce(snapshot, options = {}) {
  const decision = snapshot && snapshot.disk;
  if (!decision) return null;
  if (decision.dispatch === false) {
    throw refusalError(decision, { runId: snapshot.runId, sourceMode: snapshot.sourceMode });
  }
  if (decision.checkpoint === SKIPPED_LOW_DISK && typeof options.notify === "function") {
    try { options.notify(cardText(decision)); } catch { /* the card is display only */ }
  }
  return decision;
}

function publicDecision(snapshot) {
  const decision = snapshot && snapshot.disk;
  if (!decision) return null;
  return {
    checkpoint: decision.checkpoint,
    lowDiskWarning: decision.lowDiskWarning === true,
    warning: decision.checkpoint === SKIPPED_LOW_DISK ? HUMAN_LOW_DISK_WARNING : null,
    userAction: decision.userAction || null,
    availableBytes: decision.availableBytes,
    reservedBytes: decision.reservedBytes,
    peakBytes: decision.peakBytes,
    projectedBytes: decision.projectedBytes,
    sampleCount: decision.sampleCount,
    unknown: decision.unknown || [],
  };
}

module.exports = {
  HUMAN_LOW_DISK_WARNING,
  LOW_DISK_BYTES,
  LOW_DISK_REASON,
  PEAK_COMPONENTS,
  REFUSAL_HTTP_STATUS,
  REFUSED_NOT_DISPATCHED,
  updateReservation,
  SKIPPED_LOW_DISK,
  WARN_DISK_BYTES,
  admit,
  authorizedUserAction,
  cardText,
  decide,
  enforce,
  peakBytes,
  publicDecision,
  refusalEnvelope,
  refusalError,
  release,
  reservationDir,
  reserve,
  reservedBytes,
  sampleAvailableBytes,
  volumeOf,
  writeBudgetBytes,
};
