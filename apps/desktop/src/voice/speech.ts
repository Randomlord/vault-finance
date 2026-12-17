import { create } from "zustand";
import { persist } from "zustand/middleware";
import { useApp } from "../state/store.js";
import { audioContext, setOutputAnalyser } from "./audio.js";

/**
 * Speech through the household server, which hands it to the self-hosted AI
 * server (faster-whisper + Kokoro, the same engine and voice as Life Hub).
 * Audio rides base64 in JSON so it goes through the app's pinned client.
 */

/** Kokoro voices offered in Settings (the server has more); Life Hub's list. */
export const VOICES = [
  { id: "af_heart", label: "Heart" },
  { id: "af_bella", label: "Bella" },
  { id: "af_nova", label: "Nova" },
  { id: "am_michael", label: "Michael" },
  { id: "am_adam", label: "Adam" },
  { id: "bf_emma", label: "Emma (British)" },
  { id: "bm_george", label: "George (British)" },
] as const;

export interface VoicePrefs {
  /** Kokoro voice for spoken replies. */
  voice: string;
  /** Say the assistant's answer out loud after a voice question. */
  speakReplies: boolean;
  set: (p: Partial<Omit<VoicePrefs, "set">>) => void;
}

/** Per device, like the theme: how this device talks, not household data. */
export const useVoicePrefs = create<VoicePrefs>()(
  persist(
    (set) => ({
      voice: "af_heart",
      speakReplies: true,
      set: (p) => set(p),
    }),
    {
      name: "vault:voice",
      version: 1,
      partialize: ({ set: _set, ...prefs }) => prefs,
    },
  ),
);

/** The API has no abort: a stopped call is simply ignored. */
function abortable<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", stop, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function fromBase64(b64: string, type: string): Blob {
  const s = atob(b64);
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
  return new Blob([bytes], { type });
}

export interface VoiceClient {
  transcribe(wav: Blob, signal?: AbortSignal): Promise<string>;
  speak(text: string, voice: string, signal?: AbortSignal): Promise<Blob>;
}

let override: VoiceClient | null = null;

export function getVoice(): VoiceClient {
  if (override) return override;
  const client = useApp.getState().client;
  return {
    transcribe: async (wav, signal) =>
      (await abortable(client.transcribe({ audioBase64: await toBase64(wav), mimeType: "audio/wav" }), signal)).text,
    speak: async (text, voice, signal) => {
      const res = await abortable(client.speak({ text, voice }), signal);
      return fromBase64(res.audioBase64, res.mimeType);
    },
  };
}

/** Tests: a fake voice client. */
export function setVoiceClient(c: VoiceClient | null): void {
  override = c;
}

/** Markdown and links read badly out loud: plain sentences only. */
export function speakable(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "a link")
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2500);
}

/**
 * Splits an answer into speakable pieces: whole sentences, joined until a
 * piece is ~200 characters, so the first one comes back from Kokoro quickly.
 */
export function speechChunks(text: string, target = 200): string[] {
  const sentences =
    text
      .match(/[^.!?\n]+(?:[.!?]+|\n|$)/g)
      ?.map((s) => s.trim())
      .filter(Boolean) ?? [];
  const out: string[] = [];
  let cur = "";
  for (const s of sentences) {
    if (cur && (cur.length + s.length > target || out.length === 0)) {
      out.push(cur);
      cur = s;
    } else cur = cur ? `${cur} ${s}` : s;
  }
  if (cur) out.push(cur);
  return out;
}

/** Stops whatever is playing now. */
let halt: (() => void) | null = null;
/** Kokoro answers a sentence or two in a few seconds; past this, give up. */
const SPEAK_TIMEOUT_MS = 20_000;

/**
 * Through Web Audio when it is running: it was unlocked by a tap, so an answer
 * arriving seconds later may still play (iOS refuses a new <audio> then), and
 * the analyser gives the voice screen its levels. False = not possible here.
 */
async function playBuffer(blob: Blob, signal?: AbortSignal): Promise<boolean> {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running" || typeof ctx.decodeAudioData !== "function") return false;
  let buffer: AudioBuffer;
  try {
    buffer = await ctx.decodeAudioData(await blob.arrayBuffer());
  } catch {
    return false;
  }
  if (signal?.aborted) return true;
  const source = ctx.createBufferSource();
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 512;
  source.buffer = buffer;
  source.connect(analyser);
  analyser.connect(ctx.destination);
  await new Promise<void>((resolve) => {
    const done = () => {
      source.onended = null;
      signal?.removeEventListener("abort", done);
      try {
        source.stop();
      } catch {
        // Already stopped.
      }
      source.disconnect();
      analyser.disconnect();
      setOutputAnalyser(null);
      halt = null;
      resolve();
    };
    source.onended = done;
    signal?.addEventListener("abort", done);
    halt = done;
    setOutputAnalyser(analyser);
    source.start();
  });
  return true;
}

async function play(blob: Blob, signal?: AbortSignal): Promise<void> {
  if (await playBuffer(blob, signal)) return;
  if (typeof URL.createObjectURL !== "function" || typeof Audio === "undefined") return;
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  return new Promise<void>((resolve, reject) => {
    const done = () => {
      URL.revokeObjectURL(url);
      halt = null;
      resolve();
    };
    audio.onended = done;
    audio.onerror = done;
    const stop = () => {
      audio.pause();
      done();
    };
    halt = stop;
    signal?.addEventListener("abort", stop);
    audio.play().catch((e: unknown) => {
      URL.revokeObjectURL(url);
      reject(e as Error);
    });
  });
}

/**
 * Plays `text` in the chosen Kokoro voice, a sentence or two at a time (the
 * next piece is fetched while this one plays). Throws when Kokoro can't be
 * reached or played. Resolves when done or stopped.
 */
export async function say(text: string, voice?: string, signal?: AbortSignal): Promise<void> {
  const chunks = speechChunks(speakable(text));
  if (!chunks.length) return;
  const v = voice ?? useVoicePrefs.getState().voice;
  stopSpeaking();
  const fetchChunk = (t: string) => {
    const timeout = AbortSignal.timeout(SPEAK_TIMEOUT_MS);
    const p = getVoice().speak(t, v, signal ? anySignal(signal, timeout) : timeout);
    // A later chunk's failure is handled when we get to it, or not at all if we stop early.
    p.catch(() => undefined);
    return p;
  };
  let next: Promise<Blob> | null = fetchChunk(chunks[0]!);
  for (let i = 0; i < chunks.length; i++) {
    if (signal?.aborted) return;
    const blob = await next!;
    if (signal?.aborted) return;
    next = i + 1 < chunks.length ? fetchChunk(chunks[i + 1]!) : null;
    await play(blob, signal);
  }
}

/** `AbortSignal.any`, which older webviews lack. */
function anySignal(...signals: AbortSignal[]): AbortSignal {
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) c.abort();
    else s.addEventListener("abort", () => c.abort(), { once: true });
  }
  return c.signal;
}

export function stopSpeaking(): void {
  halt?.();
}
