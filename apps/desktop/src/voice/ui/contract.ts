import type { ReactNode } from "react";

/**
 * The line between the voice engine (mic, Whisper, backend, playback) and the
 * voice UI (orb, transcript, edge glow, desktop panel). The engine fills a
 * VoiceView; the UI only draws it and calls the actions.
 */
export type VoicePhase = "idle" | "listening" | "transcribing" | "thinking" | "speaking";

export interface VoiceTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
}

/** A problem to show in the voice UI, in plain words. */
export interface VoiceProblem {
  title: string;
  detail?: string;
  /** Present when trying again can help. */
  retry?: () => void;
}

/**
 * Live audio, read once per animation frame. Not React state: nothing re-renders
 * for a level change.
 */
export interface VoiceLevels {
  /** Mic loudness, 0–1, smoothed. */
  mic(): number;
  /** Loudness of the spoken answer, 0–1, smoothed. */
  output(): number;
  /** Fills `out` with the answer's spectrum, 0–1, low to high. All zeros when silent. */
  bins(out: Float32Array): void;
}

export interface VoiceView {
  open: boolean;
  phase: VoicePhase;
  /** What you are saying right now, already cleaned up. */
  heard: string;
  /** `Date.now()` when recording started; null when not recording. */
  recordingSince: number | null;
  /** Speech-to-text in use, e.g. "Whisper" or "This device". */
  sttLabel: string;
  turns: VoiceTurn[];
  problem: VoiceProblem | null;
  levels: VoiceLevels;
}

export interface VoiceActions {
  /** Idle: start listening. Listening: send now. Speaking: interrupt and listen. */
  mic(): void;
  /** End the conversation and close the UI. */
  end(): void;
}

export interface VoiceStageProps {
  view: VoiceView;
  actions: VoiceActions;
  /** Changes the assistant proposed, waiting for approval. */
  children?: ReactNode;
}
