"use strict";

const fs = require("node:fs");
const path = require("node:path");
const disk = require("../../scripts/disk_admission_core");

// Exercise the real admission code with isolated samples and reservation files.
function ampleDisk(dir) {
  return {
    ...disk,
    admit: options => disk.admit({
      ...options,
      statfs: () => ({ bavail: 67108864, bsize: 4096 }),
      reservationDir: path.join(dir, "reservations"),
    }),
  };
}

// The simulated Stata gate publishes the checkpoint's measured peak before READY.
function writePeak(snapshot) {
  const peak = String(1048576).padStart(21); // Stata writes %21.0f.
  fs.writeFileSync(snapshot.peakPath, `peak\t${snapshot.checkpointNonce}\t${peak}\t1\n`);
}

module.exports = { ampleDisk, writePeak };
