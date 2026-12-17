import type { VoiceLevels } from "./ui/contract.js";

/**
 * One AudioContext for the mic and for playback, plus the live loudness the
 * voice UI draws. Browsers (iOS above all) start a context suspended until a
 * tap or key press, and audio that starts after a network wait is refused
 * unless the context was already unlocked, so we resume it on every gesture.
 */

let ctx: AudioContext | null = null;
let made: typeof AudioContext | null = null;

export function audioContext(): AudioContext | null {
  if (typeof window === "undefined" || typeof window.AudioContext === "undefined") return null;
  if (!ctx || made !== window.AudioContext || ctx.state === "closed") {
    made = window.AudioContext;
    ctx = new window.AudioContext();
  }
  return ctx;
}

/** True when audio is running. Gives up after `ms`: without a gesture `resume()` never settles. */
export async function resumeAudio(ms = 800): Promise<boolean> {
  const c = audioContext();
  if (!c) return false;
  if (c.state === "running") return true;
  await Promise.race([c.resume().catch(() => undefined), new Promise((r) => setTimeout(r, ms))]);
  return (c.state as string) === "running";
}

if (typeof window !== "undefined") {
  const unlock = () => {
    // Only wake an existing context or make the first one inside the gesture.
    const c = audioContext();
    if (c && c.state !== "running") void c.resume?.()?.catch(() => undefined);
  };
  for (const e of ["pointerdown", "touchend", "keydown"])
    window.addEventListener(e, unlock, { capture: true, passive: true });
}

let micLevel = 0;
let micAt = 0;
let output: AnalyserNode | null = null;
/** RMS (0–1) of the latest mic frame. */
export function setMicRms(rms: number): void {
  // Speech RMS sits around 0.02–0.2; scale it, rise fast and fall slowly.
  const x = Math.min(1, rms * 6);
  micLevel = x > micLevel ? x : micLevel * 0.8 + x * 0.2;
  micAt = Date.now();
}

export function setOutputAnalyser(a: AnalyserNode | null): void {
  output = a;
}

let bytes = new Uint8Array(0);

export const voiceLevels: VoiceLevels = {
  mic: () => (Date.now() - micAt > 400 ? 0 : micLevel),
  output: () => {
    if (!output) return 0;
    if (bytes.length !== output.fftSize) bytes = new Uint8Array(output.fftSize);
    output.getByteTimeDomainData(bytes);
    let sum = 0;
    for (const b of bytes) sum += ((b - 128) / 128) ** 2;
    return Math.min(1, Math.sqrt(sum / bytes.length) * 4);
  },
  bins: (out) => {
    if (!output) {
      out.fill(0);
      return;
    }
    const f = new Uint8Array(output.frequencyBinCount);
    output.getByteFrequencyData(f);
    // Voice lives in the lower half of the spectrum.
    const span = f.length / 2 / Math.max(1, out.length);
    for (let i = 0; i < out.length; i++) out[i] = (f[Math.floor(i * span)] ?? 0) / 255;
  },
};
