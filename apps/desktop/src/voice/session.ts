import { ApiRequestError } from "@vault/shared";
import { createStore } from "zustand/vanilla";
import { cleanSpeech } from "./clean.js";
import { MIC_TEXT, MicError, type MicFailure } from "./mic.js";
import { say, stopSpeaking, getVoice } from "./speech.js";
import { startTake, type Take } from "./take.js";
import type { VoicePhase, VoiceProblem } from "./ui/contract.js";

/**
 * The voice conversation as a state machine, outside React (Life Hub's, without
 * its wake word and streaming engine): mic → Whisper → assistant → spoken
 * answer → mic again. Every step carries a generation number; ending or
 * interrupting bumps it, so late results are ignored.
 */

/** Saying one of these ends a conversation. */
const END_PHRASES =
  /^(?:ok(?:ay)?[,.]?\s*)?(?:stop|that'?s all|that is all|goodbye|bye|end (?:the )?conversation|i'?m done|thanks,? that'?s it|never ?mind)[.!]?$/i;

export function isEndPhrase(text: string): boolean {
  return END_PHRASES.test(text.trim().replace(/’/g, "'"));
}

export const STT_WHISPER = "Whisper";
const FINAL_TIMEOUT_MS = 30_000;

export interface VoiceState {
  phase: VoicePhase;
  /** In a back-and-forth conversation (vs. a single held question). */
  talking: boolean;
  heard: string;
  recordingSince: number | null;
  sttLabel: string;
  problem: VoiceProblem | null;
  /** This voice session has asked something, so the next question continues its chat. */
  started: boolean;
}

export interface VoiceDeps {
  /** Asks the assistant; `fresh` starts a new chat. Resolves with the answer's text. */
  ask: (text: string, fresh: boolean) => Promise<string>;
  /** Stops an answer still being written. */
  cancelAsk: () => void;
  errorText: (e: unknown) => string;
  notify: (title: string) => void;
  /** A conversation started or ended. */
  onActive?: (active: boolean) => void;
  /** Read the voice settings at the moment of speaking. */
  speech: () => { on: boolean; voice: string };
}

export type VoiceController = ReturnType<typeof createVoiceController>;

export function createVoiceController(deps: VoiceDeps) {
  const store = createStore<VoiceState>(() => ({
    phase: "idle",
    talking: false,
    heard: "",
    recordingSince: null,
    sttLabel: STT_WHISPER,
    problem: null,
    started: false,
  }));
  const set = (p: Partial<VoiceState>) => store.setState(p);
  const get = store.getState;

  let gen = 0;
  let opening = false;
  let take: Take | null = null;
  let speaking: AbortController | null = null;

  const shush = () => {
    speaking?.abort();
    speaking = null;
    stopSpeaking();
  };

  /** Drops whatever is going on; results still in flight are ignored. */
  const abandon = () => {
    gen++;
    opening = false;
    shush();
    take?.cancel();
    take = null;
  };

  const setTalking = (talking: boolean) => {
    set({ talking });
    deps.onActive?.(talking);
  };

  const idle = (problem: VoiceProblem | null = null) => set({ phase: "idle", recordingSince: null, problem });

  function end(why?: string) {
    if (get().phase === "thinking") deps.cancelAsk();
    abandon();
    setTalking(false);
    idle();
    set({ heard: "", started: false });
    if (why) deps.notify(why);
  }

  const micProblem = (kind: MicFailure) =>
    idle({
      ...MIC_TEXT[kind],
      ...(kind === "unsupported" ? {} : { retry: () => void listen() }),
    });

  /** Says why speech-to-text failed: an old server and AI settings aren't the AI server being down. */
  const noWhisper = (e: unknown, retry: () => void) =>
    idle(
      e instanceof ApiRequestError && e.status === 404
        ? { title: "Your Vault server needs an update", detail: "Voice needs server version 0.2.4 or newer" }
        : e instanceof ApiRequestError && e.code !== "AI_UNAVAILABLE"
          ? { title: "Voice isn’t available", detail: e.message, retry }
          : {
              title: "Can’t reach Whisper",
              detail: e instanceof ApiRequestError ? e.message : "Check that the AI server is on, then retry",
              retry,
            },
    );

  /** Nothing usable was said. */
  const nothing = () => {
    if (get().talking) void listen();
    else idle({ title: "Didn’t catch that", detail: "Hold the mic and try again", retry: listenAgain });
  };
  const listenAgain = () => void listen();

  async function listen(): Promise<void> {
    if (opening) return;
    abandon();
    const mine = gen;
    set({ problem: null, heard: "", recordingSince: null, sttLabel: STT_WHISPER });
    // Checked before any await, so a press released at once still finds `opening` set.
    opening = true;
    try {
      const t = await startTake({
        transcribe: (wav, signal) => getVoice().transcribe(wav, signal),
        onHeard: (heard) => {
          if (mine === gen) set({ heard });
        },
        onSpeech: (e) => {
          if (mine !== gen || !get().talking) return;
          if (e === "end-of-turn") void finish();
          else if (e === "no-speech") end("Conversation ended");
        },
        onLost: (why) => {
          if (mine !== gen) return;
          take = null;
          micProblem(why);
        },
      });
      if (mine !== gen) {
        t.cancel();
        return;
      }
      opening = false;
      take = t;
      set({ phase: "listening", recordingSince: Date.now() });
    } catch (e) {
      if (mine !== gen) return;
      opening = false;
      micProblem(e instanceof MicError ? e.kind : "failed");
    }
  }

  async function finish(): Promise<void> {
    // Released before the mic opened: nothing was recorded.
    if (opening) {
      abandon();
      idle();
      return;
    }
    if (!take) return;
    const wav = take.stop();
    take = null;
    set({ recordingSince: null });
    if (!wav) return nothing();
    await transcribe(wav, gen);
  }

  async function transcribe(wav: Blob, mine: number): Promise<void> {
    set({ phase: "transcribing", problem: null });
    let text: string;
    try {
      const c = new AbortController();
      const timer = setTimeout(() => c.abort(), FINAL_TIMEOUT_MS);
      try {
        text = await getVoice().transcribe(wav, c.signal);
      } finally {
        clearTimeout(timer);
      }
    } catch (e) {
      if (mine !== gen) return;
      // Retry sends the same recording again.
      noWhisper(e, () => void transcribe(wav, gen));
      return;
    }
    if (mine !== gen) return;
    const clean = cleanSpeech(text);
    if (!clean) return nothing();
    if (get().talking && isEndPhrase(clean)) return end("Conversation ended");
    await ask(clean, mine);
  }

  async function ask(text: string, mine = gen): Promise<void> {
    set({ phase: "thinking", heard: text, problem: null, recordingSince: null });
    let answer: string;
    try {
      answer = await deps.ask(text, !get().started);
    } catch (e) {
      if (mine !== gen) return;
      idle({ title: "No answer", detail: deps.errorText(e), retry: () => void ask(text) });
      return;
    }
    if (mine !== gen) return;
    set({ started: true });
    reply(answer, mine);
  }

  /** Reads the answer out, then listens again (or stops, for a held question). */
  function reply(answer: string, mine: number): void {
    const after = () => {
      if (get().talking) void listen();
      else idle();
    };
    const speech = deps.speech();
    if (!speech.on || !answer.trim()) return after();
    const ctl = new AbortController();
    speaking = ctl;
    set({ phase: "speaking" });
    void say(answer, speech.voice, ctl.signal)
      .catch(() => {
        if (mine === gen) deps.notify("Couldn’t read the answer out loud");
      })
      .finally(() => {
        // Interrupted or ended: whoever did that decides what's next.
        if (mine === gen && !ctl.signal.aborted) after();
      });
  }

  function converse(): void {
    abandon();
    setTalking(true);
    void listen();
  }

  return {
    store,
    listen,
    finish,
    end,
    /** Start a back-and-forth conversation. */
    converse,
    /** Idle: start listening. Listening: send now. Speaking: interrupt and listen. */
    mic(): void {
      const { phase, talking } = get();
      if (phase === "listening") void finish();
      else if (phase === "speaking") void listen();
      else if (phase === "idle") {
        if (talking) void listen();
        else converse();
      }
    },
    /** The component is going away. */
    dispose: abandon,
  };
}
