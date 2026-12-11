#!/usr/bin/env node
"use strict";

// v0.2.2 D0: disk admission boundaries and the byte-aware restore deadline.
const assert = require("node:assert/strict");
const os = require("node:os");
const D = require("./disk_admission_core");
const C = require("./stop_checkpoint_core");

const GB = 1000000000;
const NEAR_EMPTY = { data: 2000, globals: 100, estimates: 0.6 * GB, graphs: 0.4 * GB, replacementOverlap: 0 };
const peak = (bytes) => ({ data: bytes, globals: 0, estimates: 0, graphs: 0, replacementOverlap: 0 });
const statfsOf = (bavail, bsize = 4096) => () => ({ bavail, bsize, blocks: bavail * 2, bfree: bavail, type: 0 });

// Required synthetic case: 20.5 GB free, a near-empty frame, 1 GB of stored
// .ster and in-memory .gph. The write would leave just under 19.5 GB.
{
  const sample = D.sampleAvailableBytes("/x", { statfs: statfsOf(20.5 * GB / 4096) });
  assert.deepEqual(sample, { ok: true, bytes: 20.5 * GB, error: null });
  const agent = D.decide({ samples: [sample], peak: NEAR_EMPTY, route: "agent" });
  assert.equal(agent.dispatch, false);
  assert.equal(agent.status, "REFUSED_NOT_DISPATCHED");
  assert.equal(agent.reason, "low-disk-no-checkpoint");
  assert.equal(agent.projectedBytes, 20.5 * GB - (GB + 2100));
  const human = D.decide({ samples: [sample], peak: NEAR_EMPTY, route: "human" });
  assert.equal(human.dispatch, true);
  assert.equal(human.checkpoint, "skipped-low-disk");
  assert.equal(human.warning, "本次 Stop 仅中断运行，不回滚内存数据");
  assert.equal(human.status, undefined);
}

// Inclusive decimal boundaries on the projected free bytes.
{
  const at = (projected, route = "agent") => D.decide({ samples: [projected + 5 * GB], reservedBytes: 3 * GB, peak: peak(2 * GB), route });
  assert.equal(at(20000000000).dispatch, false);
  assert.equal(at(20000000000, "human").checkpoint, "skipped-low-disk");
  assert.deepEqual([at(20000000001).dispatch, at(20000000001).checkpoint, at(20000000001).lowDiskWarning], [true, "write", true]);
  assert.equal(at(40000000000).lowDiskWarning, true);
  assert.deepEqual([at(40000000001).checkpoint, at(40000000001).lowDiskWarning], ["write", false]);
  assert.equal(at(40000000001).warning, undefined);
  assert.equal(D.LOW_DISK_BYTES, 20000000000);
  assert.equal(D.WARN_DISK_BYTES, 40000000000);
}

// Two samples: the smaller one decides, including a drop below the line
// between dispatch and the checkpoint save.
{
  const first = 45 * GB;
  assert.equal(D.decide({ samples: [first], peak: peak(GB), route: "agent" }).lowDiskWarning, false);
  const second = D.decide({ samples: [first, 30 * GB], peak: peak(GB), route: "agent" });
  assert.deepEqual([second.availableBytes, second.checkpoint, second.lowDiskWarning], [30 * GB, "write", true]);
  const dropped = D.decide({ samples: [first, 20.9 * GB], peak: peak(GB), route: "agent" });
  assert.deepEqual([dropped.dispatch, dropped.reason, dropped.sampleCount], [false, "low-disk-no-checkpoint", 2]);
  const reversed = D.decide({ samples: [20.9 * GB, first], peak: peak(GB), route: "human" });
  assert.equal(reversed.checkpoint, "skipped-low-disk");
}

// Unknown peak, a failing statfs, and negative or non-numeric inputs refuse.
{
  const free = 500 * GB;
  const refused = (options) => {
    const result = D.decide({ route: "agent", ...options });
    assert.equal(result.dispatch, false, JSON.stringify(result));
    assert.equal(result.reason, "low-disk-no-checkpoint");
    assert.equal(result.projectedBytes, null);
    return result;
  };
  for (const name of D.PEAK_COMPONENTS) {
    const components = peak(GB);
    delete components[name];
    assert.deepEqual(refused({ samples: [free], peak: components }).unknown, [`peak:${name}`]);
  }
  refused({ samples: [free], peak: undefined });
  refused({ samples: [free], peak: { ...peak(GB), graphs: NaN } });
  refused({ samples: [free], peak: { ...peak(GB), estimates: -1 } });
  refused({ samples: [free], peak: -5 });
  refused({ samples: [free], peak: peak(GB), reservedBytes: -1 });
  refused({ samples: [free], peak: peak(GB), reservedBytes: "1" });
  refused({ samples: [], peak: peak(GB) });
  refused({ samples: [free, NaN], peak: peak(GB) });
  refused({ samples: [free, -1], peak: peak(GB) });
  const thrown = D.sampleAvailableBytes("/x", { statfs: () => { throw new Error("EACCES"); } });
  assert.deepEqual(thrown, { ok: false, bytes: null, error: "EACCES" });
  refused({ samples: [free, thrown], peak: peak(GB) });
  for (const stat of [null, {}, { bavail: -1, bsize: 4096 }, { bavail: NaN, bsize: 4096 }, { bavail: 10, bsize: "4096" }]) {
    const sample = D.sampleAvailableBytes("/x", { statfs: () => stat });
    assert.equal(sample.ok, false, JSON.stringify(stat));
    refused({ samples: [sample], peak: peak(GB) });
  }
  const human = D.decide({ samples: [thrown], peak: peak(GB), route: "human" });
  assert.deepEqual([human.dispatch, human.checkpoint], [true, "skipped-low-disk"]);
  // BigInt statfs results are accepted.
  assert.equal(D.sampleAvailableBytes("/x", { statfs: () => ({ bavail: 10n, bsize: 4096n }) }).bytes, 40960);
}

// --user-action authorizes one Agent run without a checkpoint and is echoed
// verbatim; empty or whitespace-only text is not an authorization.
{
  const low = { samples: [10 * GB], peak: peak(GB), route: "agent" };
  const said = "  磁盘我知道不够，这次不要快照直接跑  ";
  const allowed = D.decide({ ...low, userAction: said });
  assert.deepEqual([allowed.dispatch, allowed.checkpoint, allowed.userAction, allowed.status], [true, "skipped-low-disk", said, undefined]);
  for (const userAction of ["", "   ", "\n\t", null, undefined, 42]) {
    assert.equal(D.decide({ ...low, userAction }).status, "REFUSED_NOT_DISPATCHED", JSON.stringify(userAction));
  }
  assert.equal(D.decide({ ...low, samples: [80 * GB], userAction: said }).userAction, undefined);
}

// The real statfs on this machine returns a usable sample.
{
  const sample = D.sampleAvailableBytes(os.tmpdir());
  assert.equal(sample.ok, true, sample.error);
  assert.ok(sample.bytes > 0);
}

// Restore deadline: bytes / 50 MB/s × 1.5 on top of the capped artifact term,
// and the ladder stays monotonic for any size.
{
  const plain = { estimateCount: 4, graphCount: 8 };
  assert.equal(C.restoreTimeoutMs(plain, "darwin"), 33000);
  assert.equal(C.restoreTimeoutMs({ ...plain, bytes: 400006955 }, "darwin"), 33000 + Math.ceil(400006955 / 50000000 * 1000 * 1.5));
  assert.equal(C.restoreTimeoutMs({ estimateCount: 160, graphCount: 80, bytes: 10 * GB }, "darwin"), 45000 + 300000);
  assert.equal(C.restoreTimeoutMs({ estimateCount: 160, graphCount: 80, bytes: 10 * GB }, "win32"), 300000 + 300000);
  for (const bytes of [0, -1, NaN, "x", null, undefined]) {
    assert.equal(C.restoreTimeoutMs({ ...plain, bytes }, "darwin"), 33000, String(bytes));
  }
  for (const platform of ["darwin", "linux", "win32"]) {
    for (const bytes of [0, 1, 160000, 400006955, 5 * GB, 50 * GB, 2000 * GB]) {
      for (const [estimateCount, graphCount] of [[0, 0], [4, 8], [160, 80], [1e6, 1e6]]) {
        const snap = { estimateCount, graphCount, bytes };
        const l = C.escalationLadder(snap, platform, {});
        assert.equal(l.l1RestoreMs, C.restoreTimeoutMs(snap, platform));
        assert.equal(l.l1RestoreMs, C.artifactRestoreTimeoutMs(snap, platform) + C.byteRestoreTimeoutMs(snap));
        assert.ok(l.monotonic && l.l2RestoreMs > l.l1RestoreMs, JSON.stringify({ platform, snap, l }));
        assert.ok(l.l3ReconnectMs >= l.l2ReconnectMs, JSON.stringify({ platform, snap, l }));
        assert.equal(l.l2ReconnectMs, C.escalationLadder({ estimateCount, graphCount }, platform, {}).l2ReconnectMs);
      }
    }
  }
}

console.log("DISK_ADMISSION_CORE_PASS");
