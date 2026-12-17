import { describe, expect, it } from "vitest";
import { ClipQueue, RETRY_DELAYS_MS, type ClipQueueStatus } from "./clipQueue.js";

const noWait = () => Promise.resolve();

describe("ClipQueue", () => {
  it("sends clips in order, numbered from 0", async () => {
    const sent: Array<[number, string]> = [];
    const q = new ClipQueue<string>(async (seq, c) => void sent.push([seq, c]), () => {}, noWait);
    q.push("a");
    q.push("b");
    q.push("c");
    await q.drain();
    expect(sent).toEqual([[0, "a"], [1, "b"], [2, "c"]]);
  });

  it("retries a failing clip with the same number, then carries on", async () => {
    const tries: number[] = [];
    let failures = 2;
    const q = new ClipQueue<string>(
      async (seq) => {
        tries.push(seq);
        if (seq === 0 && failures-- > 0) throw new Error("busy");
      },
      () => {},
      noWait,
    );
    q.push("a");
    q.push("b");
    await q.drain();
    expect(tries).toEqual([0, 0, 0, 1]);
  });

  it("skips a clip that never goes through and keeps going", async () => {
    const statuses: ClipQueueStatus[] = [];
    const waits: number[] = [];
    const sent: number[] = [];
    const q = new ClipQueue<string>(
      async (seq) => {
        if (seq === 0) throw new Error("down");
        sent.push(seq);
      },
      (s) => statuses.push(s),
      async (ms) => void waits.push(ms),
    );
    q.push("a");
    q.push("b");
    await q.drain();
    expect(waits).toEqual(RETRY_DELAYS_MS);
    expect(sent).toEqual([1]);
    expect(statuses.at(-1)).toEqual({ pending: 0, skipped: 1 });
  });

  it("drain waits for clips pushed while it runs", async () => {
    const sent: number[] = [];
    let q!: ClipQueue<string>;
    q = new ClipQueue<string>(
      async (seq) => {
        sent.push(seq);
        if (seq === 0) q.push("late");
      },
      () => {},
      noWait,
    );
    q.push("a");
    await q.drain();
    expect(sent).toEqual([0, 1]);
  });
});
