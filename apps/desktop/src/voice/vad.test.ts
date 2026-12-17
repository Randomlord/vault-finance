import { describe, expect, it } from "vitest";
import { speechChunks } from "./speech.js";
import { vadInit, vadStep, type VadEvent } from "./vad.js";

/** Feeds `levels` (one per 50 ms) and returns the events with their times. */
function run(levels: number[]): [number, VadEvent][] {
  let s = vadInit(0);
  const out: [number, VadEvent][] = [];
  levels.forEach((rms, i) => {
    const [next, ev] = vadStep(s, rms, i * 50);
    s = next;
    if (ev) out.push([i * 50, ev]);
  });
  return out;
}

const quiet = (ms: number) => Array<number>(ms / 50).fill(0.005);
const loud = (ms: number) => Array<number>(ms / 50).fill(0.2);

describe("end-of-speech detection", () => {
  it("starts on speech and ends the turn after a pause", () => {
    const ev = run([...quiet(400), ...loud(1000), ...quiet(1300)]);
    expect(ev.map((e) => e[1])).toEqual(["speech-start", "end-of-turn"]);
    expect(ev[1]?.[0]).toBeGreaterThanOrEqual(1400 + 1100 - 50);
  });

  it("a short breath between words does not end the turn", () => {
    const ev = run([...quiet(400), ...loud(600), ...quiet(600), ...loud(600), ...quiet(1200)]);
    expect(ev.map((e) => e[1])).toEqual(["speech-start", "end-of-turn"]);
  });

  it("a click is not speech, and silence ends with no-speech", () => {
    const ev = run([...quiet(400), 0.3, ...quiet(8000)]);
    expect(ev.map((e) => e[1])).toEqual(["no-speech"]);
  });

  it("adapts to a noisy room", () => {
    // Background at 0.03 would count as speech with a fixed threshold.
    const ev = run([...Array<number>(8).fill(0.03), ...Array<number>(60).fill(0.035)]);
    expect(ev).toEqual([]);
  });
});

describe("speechChunks", () => {
  it("speaks the first sentence alone, then groups the rest", () => {
    const text = "You have two meetings. The first is at nine with Priya. The second is at two. Nothing else.";
    const chunks = speechChunks(text, 60);
    expect(chunks[0]).toBe("You have two meetings.");
    expect(chunks.join(" ")).toBe(text);
    expect(chunks.length).toBeGreaterThan(1);
  });
});
