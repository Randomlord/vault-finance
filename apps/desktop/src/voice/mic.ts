import { audioContext, resumeAudio, setMicRms } from "./audio.js";

/**
 * The microphone as raw samples (Web Audio), for conversations and the wake
 * word. PCM → WAV works in every webview we ship, unlike MediaRecorder (often
 * missing in WebKitGTK), and a growing recording can be sent at any moment.
 */

export type MicFailure = "denied" | "busy" | "missing" | "unsupported" | "suspended" | "ended" | "failed";

export const MIC_TEXT: Record<MicFailure, { title: string; detail: string }> = {
  denied: {
    title: "No microphone access",
    detail: "Allow the microphone for Vault Finance in this device’s settings, then retry",
  },
  busy: {
    title: "Another app is using the microphone",
    detail: "Close the call or recording that has it, then retry",
  },
  missing: { title: "No microphone found", detail: "Connect or enable one, then retry" },
  unsupported: { title: "This app can’t record audio here", detail: "Type your question instead" },
  suspended: { title: "Audio is paused", detail: "Tap retry to turn it on" },
  ended: {
    title: "The microphone stopped",
    detail: "It was disconnected or taken by another app",
  },
  failed: { title: "The microphone didn’t start", detail: "Retry in a moment" },
};

export class MicError extends Error {
  constructor(readonly kind: MicFailure) {
    super(MIC_TEXT[kind].title);
    this.name = "MicError";
  }
}

/** What a getUserMedia rejection means. */
export function micFailure(e: unknown): MicFailure {
  const name = (e as { name?: string } | null)?.name ?? "";
  if (name === "NotAllowedError" || name === "SecurityError") return "denied";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
  return "failed";
}

export function micSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.AudioContext !== "undefined" &&
    Boolean(navigator.mediaDevices?.getUserMedia)
  );
}

export interface Mic {
  rate: number;
  close(): void;
}

export interface MicOptions {
  /** Each block of samples, its loudness, and the time since opening (ms, from the sample count). */
  onFrame: (frame: Float32Array, rms: number, ms: number) => void;
  /** The mic went away while open. It is already closed. */
  onLost: (why: MicFailure) => void;
}

/** Muted this long = another app has the mic (iOS mutes the track instead of ending it). */
const MUTED_MS = 2000;
/** No samples at all this long after opening = the audio engine never started. */
const SILENT_MS = 3000;

/** Opens run one at a time: on iOS a second getUserMedia mutes the first one's track. */
let queue: Promise<unknown> = Promise.resolve();

export function openMic(opts: MicOptions): Promise<Mic> {
  const next = queue.then(() => open(opts));
  queue = next.catch(() => undefined);
  return next;
}

async function open({ onFrame, onLost }: MicOptions): Promise<Mic> {
  if (!micSupported()) throw new MicError("unsupported");
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 },
    });
  } catch (e) {
    throw new MicError(micFailure(e));
  }
  const stopTracks = () => stream.getTracks().forEach((t) => t.stop());
  const running = await resumeAudio();
  const ctx = audioContext();
  if (!ctx || !running) {
    stopTracks();
    throw new MicError("suspended");
  }
  const source = ctx.createMediaStreamSource(stream);
  // ScriptProcessor is old but works in every webview we ship (WebKitGTK, WKWebView, WebView2).
  const node = ctx.createScriptProcessor(2048, 1, 1);
  const rate = ctx.sampleRate;
  let samples = 0;
  let closed = false;
  let muted: ReturnType<typeof setTimeout> | null = null;

  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(silent);
    if (muted) clearTimeout(muted);
    node.onaudioprocess = null;
    source.disconnect();
    node.disconnect();
    stopTracks();
  };
  const lost = (why: MicFailure) => {
    if (closed) return;
    close();
    onLost(why);
  };
  const silent = setTimeout(() => lost("failed"), SILENT_MS);

  for (const track of stream.getTracks()) {
    track.addEventListener?.("ended", () => lost("ended"));
    track.addEventListener?.("mute", () => {
      muted ??= setTimeout(() => lost("busy"), MUTED_MS);
    });
    track.addEventListener?.("unmute", () => {
      if (muted) clearTimeout(muted);
      muted = null;
    });
    if (track.readyState === "ended") setTimeout(() => lost("ended"));
  }

  node.onaudioprocess = (ev) => {
    if (closed) return;
    clearTimeout(silent);
    const frame = new Float32Array(ev.inputBuffer.getChannelData(0));
    let sum = 0;
    for (const x of frame) sum += x * x;
    const rms = Math.sqrt(sum / frame.length);
    samples += frame.length;
    setMicRms(rms);
    onFrame(frame, rms, (samples / rate) * 1000);
  };
  source.connect(node);
  // Some engines only run the processor when it's connected to an output; it writes silence.
  node.connect(ctx.destination);

  return { rate, close };
}

export function joinFrames(parts: Float32Array[]): Float32Array {
  const all = new Float32Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  return all;
}
