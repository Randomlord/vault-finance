/** Pure state → words and colours for the voice UI. */
import type { VoicePhase, VoiceView } from "./contract.js";

/** Which colour set the orb, glow and waveform wear: who is talking. */
export type Tone = "user" | "pewter";
export type GlowKind = "soft" | "crisp" | null;

/** Life Hub's name for the voice on the home AI server. */
export const NAME = "Pewter";
export const CHIP = "Pewter · home server";

/** Idle is silver; your words are blue until Pewter takes over. */
export function toneFor(phase: VoicePhase): Tone {
  return phase === "listening" || phase === "transcribing" ? "user" : "pewter";
}

const STATE: Record<VoicePhase, string> = {
  idle: "Tap the mic to talk",
  listening: "Listening",
  transcribing: "Transcribing",
  thinking: "Thinking",
  speaking: "Speaking",
};

export function stateLabel(phase: VoicePhase): string {
  return STATE[phase];
}

/** Longer form for the transcript view and screen readers. */
export function statusLine(view: Pick<VoiceView, "phase" | "problem">): string {
  if (view.problem) return view.problem.title;
  if (view.phase === "speaking") return `${NAME} is speaking`;
  if (view.phase === "thinking") return `${NAME} is thinking`;
  return stateLabel(view.phase);
}

export function micLabel(phase: VoicePhase): string {
  if (phase === "listening") return "Send now";
  if (phase === "speaking") return "Interrupt and talk";
  return "Start listening";
}

/** Edge glow in the phone transcript view: soft for you, a crisp line for the answer. */
export function glowFor(phase: VoicePhase): GlowKind {
  if (phase === "listening") return "soft";
  if (phase === "speaking") return "crisp";
  return null;
}

/** Answers arrive as markdown; the voice screen shows the words, keeping line breaks. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function formatElapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}
