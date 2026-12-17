/**
 * End-of-speech detection for conversation mode, from microphone loudness.
 * Pure state machine (`vadStep`), so it's testable; take.ts feeds it the
 * mic's loudness.
 */

export interface VadOptions {
  /** Quiet this long after speech = the turn is over. */
  silenceMs: number;
  /** No speech at all for this long = the person is done talking. */
  noSpeechMs: number;
  /** Loud this long = speech started (ignores clicks and bumps). */
  speechMs: number;
}

export const VAD_DEFAULTS: VadOptions = { silenceMs: 1100, noSpeechMs: 8000, speechMs: 150 };

export interface VadState {
  startedAt: number;
  /** Background level measured during the first moments. */
  floor: number;
  samples: number;
  loudSince: number | null;
  quietSince: number | null;
  speaking: boolean;
  heardSpeech: boolean;
  /** A turn ended (or never started): nothing more is reported. */
  ended: boolean;
}

export type VadEvent = "speech-start" | "end-of-turn" | "no-speech" | null;

export function vadInit(now: number): VadState {
  return {
    startedAt: now,
    floor: 0.01,
    samples: 0,
    loudSince: null,
    quietSince: null,
    speaking: false,
    heardSpeech: false,
    ended: false,
  };
}

/** One loudness sample (RMS 0..1). Returns the new state and what happened, if anything. */
export function vadStep(s: VadState, rms: number, now: number, o: VadOptions = VAD_DEFAULTS): [VadState, VadEvent] {
  if (s.ended) return [s, null];
  const next = { ...s, samples: s.samples + 1 };
  // Learn the room's background level for the first ~300 ms.
  if (now - s.startedAt < 300) {
    next.floor = Math.max(0.004, (s.floor * s.samples + rms) / (s.samples + 1));
    return [next, null];
  }
  const loud = rms > Math.max(0.02, next.floor * 3);
  if (loud) {
    next.quietSince = null;
    next.loudSince = s.loudSince ?? now;
    if (!s.speaking && now - next.loudSince >= o.speechMs) {
      next.speaking = true;
      next.heardSpeech = true;
      return [next, "speech-start"];
    }
    return [next, null];
  }
  next.loudSince = null;
  next.quietSince = s.quietSince ?? now;
  if (s.heardSpeech && now - next.quietSince >= o.silenceMs) {
    next.speaking = false;
    next.ended = true;
    return [next, "end-of-turn"];
  }
  if (!s.heardSpeech && now - s.startedAt >= o.noSpeechMs) {
    next.ended = true;
    return [next, "no-speech"];
  }
  return [next, null];
}
