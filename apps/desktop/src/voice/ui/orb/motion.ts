/** What the orb does over time, shared by the WebGL and 2D renderers. */
/* eslint-disable @typescript-eslint/no-non-null-assertion -- indexes into typed arrays of fixed length */
import type { VoiceLevels, VoicePhase } from "../contract.js";
import type { Tone } from "../labels.js";
import { BINS } from "./geometry.js";

export interface OrbInput {
  phase: VoicePhase;
  tone: Tone;
  levels: VoiceLevels;
  reduced: boolean;
}

export interface OrbFrame {
  angle: number;
  drift: number;
  time: number;
  scale: number;
  morph: number;
  mic: number;
  motion: number;
  shimmer: number;
  alpha: number;
  color: [number, number, number];
  bins: Float32Array;
}

/** Point colours from the spec (0–1 RGB). The glows live in the CSS. */
export const POINT_COLORS: Record<Tone, [number, number, number]> = {
  user: [0x8f / 255, 0xc0 / 255, 0xff / 255],
  pewter: [0xe6 / 255, 0xec / 255, 0xf3 / 255],
};

const BREATH_SECONDS = 6;
const BREATH_DEPTH = 0.045;

/** Frame-rate independent approach towards a target. */
const approach = (from: number, to: number, rate: number, dt: number) =>
  from + (to - from) * (1 - Math.exp(-rate * dt));

export function createMotion(initial: OrbInput) {
  const raw = new Float32Array(BINS);
  const frame: OrbFrame = {
    angle: 0.6,
    drift: 1.3,
    time: 0,
    scale: 1,
    morph: initial.phase === "speaking" && !initial.reduced ? 1 : 0,
    mic: 0,
    motion: 1,
    shimmer: 0,
    alpha: 1,
    color: [...POINT_COLORS[initial.tone]],
    bins: new Float32Array(BINS),
  };
  let spin = 0.11;
  return function step(input: OrbInput, dt: number): OrbFrame {
    const { phase, reduced, levels } = input;
    const target = POINT_COLORS[input.tone];
    for (let i = 0; i < 3; i++) frame.color[i] = approach(frame.color[i]!, target[i]!, 5, dt);
    const mic = phase === "listening" ? levels.mic() : 0;
    const busy = phase === "thinking" || phase === "transcribing";
    const out = phase === "speaking" ? levels.output() : 0;
    frame.time += dt;
    const wave = Math.sin((frame.time * Math.PI * 2) / BREATH_SECONDS);

    if (reduced) {
      // No rotation, scatter, scaling or morph: brightness only.
      frame.motion = 0;
      frame.scale = 1;
      frame.morph = 0;
      frame.mic = 0;
      frame.shimmer = 0;
      frame.alpha = approach(frame.alpha, 0.9 + 0.06 * wave + 0.25 * Math.max(mic, out), 4, dt);
      return frame;
    }

    frame.motion = 1;
    // Thinking spins faster.
    spin = approach(spin, busy ? 0.34 : 0.11, 2.5, dt);
    frame.angle += spin * dt;
    frame.drift += (0.35 + spin + 1.2 * frame.mic) * dt;
    frame.mic = approach(frame.mic, mic, mic > frame.mic ? 22 : 8, dt);
    const breathing = phase === "idle" || busy;
    const scale = breathing ? 1 + (BREATH_DEPTH / 2) * wave : 1 + 0.12 * frame.mic;
    frame.scale = approach(frame.scale, scale, 10, dt);
    frame.shimmer = approach(frame.shimmer, busy ? 0.6 : 0.08, 3, dt);
    frame.morph = approach(frame.morph, phase === "speaking" ? 1 : 0, 5, dt);

    if (phase === "speaking") levels.bins(raw);
    else raw.fill(0);
    for (let i = 0; i < BINS; i++) {
      const v = raw[i]!;
      frame.bins[i] = approach(frame.bins[i]!, v, v > frame.bins[i]! ? 28 : 10, dt);
    }
    return frame;
  };
}
