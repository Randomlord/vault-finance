import { VOICE_AUDIO_TYPES, type ApiClient } from "@vault/shared";
import { create } from "zustand";
import { keepUnlocked } from "../lib/autoLock.js";
import { ClipQueue } from "../lib/clipQueue.js";

/**
 * Length of each clip sent for transcription while a meeting records: short
 * enough that the transcript follows the conversation, long enough for
 * Whisper to have whole sentences (the server passes it the words before).
 */
export const CLIP_MS = 10_000;

export type RecorderPhase = "idle" | "starting" | "recording" | "paused" | "finishing";

interface RecorderState {
  phase: RecorderPhase;
  meetingId: string | null;
  transcript: string;
  /** Household first names, for marking who is talking. */
  people: string[];
  /** Who is talking now, as marked in the app; null when nobody is marked. */
  speaker: string | null;
  /** Seconds actually recorded (pauses don't count). */
  elapsed: number;
  pendingClips: number;
  skippedClips: number;
  error: string | null;
  /** Ask for the microphone and start a new meeting. Resolves to its id, or null if it couldn't start. */
  start(client: ApiClient): Promise<string | null>;
  pause(): void;
  resume(): void;
  /** Mark who is talking from now on (null: nobody in particular). */
  setSpeaker(speaker: string | null): void;
  /** Stop listening, send what's left, and have the server write the notes. Resolves to the meeting id. */
  stop(): Promise<string | null>;
}

/**
 * One meeting recorder for the whole app, so a meeting started in the review
 * presenter keeps recording after the presenter closes.
 *
 * MediaRecorder is stopped and restarted every CLIP_MS: each clip is then a
 * complete audio file the server can transcribe on its own (timeslice
 * fragments of one recording aren't). Clips live in memory only until sent.
 */
let stream: MediaStream | null = null;
let recorder: MediaRecorder | null = null;
let clipTimer: number | undefined;
let tickTimer: number | undefined;
let recordedMs = 0;
let runningSince = 0;
let queue: ClipQueue<Clip> | null = null;

interface Clip {
  blob: Blob;
  speaker: string | null;
}
let releaseLock: (() => void) | null = null;
let api: ApiClient | null = null;

/** The first container this webview can record that the server accepts. */
function pickMimeType(): string | undefined {
  // Safari/WKWebView (iPhone, Mac) records MP4; Chromium and WebKitGTK WebM/Opus.
  return ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"].find((t) =>
    MediaRecorder.isTypeSupported(t),
  );
}

function baseType(mime: string): (typeof VOICE_AUDIO_TYPES)[number] {
  const t = mime.split(";")[0]!.trim();
  return (VOICE_AUDIO_TYPES as readonly string[]).includes(t) ? (t as (typeof VOICE_AUDIO_TYPES)[number]) : "audio/webm";
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(reader.error ?? new Error("couldn't read the recording"));
    reader.readAsDataURL(blob);
  });
}

function elapsedSeconds() {
  return Math.round((recordedMs + (runningSince ? Date.now() - runningSince : 0)) / 1000);
}

/** Record one clip; when it ends it goes to the queue and, if still recording, the next begins. */
function startClip() {
  if (!stream) return;
  const mimeType = pickMimeType();
  const rec = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);
  const parts: Blob[] = [];
  // Who was marked when this clip began; changing the mark ends the clip (setSpeaker).
  const speaker = useMeetingRecorder.getState().speaker;
  rec.ondataavailable = (e) => {
    if (e.data.size > 0) parts.push(e.data);
  };
  rec.onstop = () => {
    const blob = new Blob(parts, { type: rec.mimeType || mimeType || "audio/webm" });
    if (blob.size > 0) queue?.push({ blob, speaker });
  };
  rec.start();
  recorder = rec;
  clipTimer = window.setTimeout(() => {
    void endClip().then(() => {
      if (useMeetingRecorder.getState().phase === "recording") startClip();
    });
  }, CLIP_MS);
}

/** Stop the current clip; resolves once its audio has been queued. */
function endClip(): Promise<void> {
  window.clearTimeout(clipTimer);
  const rec = recorder;
  recorder = null;
  if (!rec || rec.state === "inactive") return Promise.resolve();
  return new Promise((resolve) => {
    rec.addEventListener("stop", () => resolve(), { once: true });
    rec.stop();
  });
}

function releaseMic() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}

/**
 * iPhone: locking the screen suspends the app and ends the microphone track.
 * When the app comes back mid-meeting, pick the microphone up again and
 * carry on (what was said while locked is lost).
 */
async function resumeAfterSuspend() {
  const { phase } = useMeetingRecorder.getState();
  if (document.visibilityState !== "visible" || phase !== "recording") return;
  if (stream && stream.getAudioTracks().some((t) => t.readyState === "live")) return;
  await endClip();
  releaseMic();
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    startClip();
  } catch {
    useMeetingRecorder.setState({ error: "The microphone stopped. Stop the meeting to save what was heard." });
  }
}

export const useMeetingRecorder = create<RecorderState>((set, get) => ({
  phase: "idle",
  meetingId: null,
  transcript: "",
  people: [],
  speaker: null,
  elapsed: 0,
  pendingClips: 0,
  skippedClips: 0,
  error: null,

  async start(client) {
    if (get().phase !== "idle") return get().meetingId;
    set({ phase: "starting", error: null, transcript: "", speaker: null, elapsed: 0, pendingClips: 0, skippedClips: 0 });
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      set({ phase: "idle", error: "This device can't record audio in the app." });
      return null;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      set({ phase: "idle", error: "Vault Finance needs microphone access to record a meeting." });
      return null;
    }
    let meetingId: string;
    try {
      const meeting = await client.startMeeting();
      meetingId = meeting.id;
      set({ people: meeting.people });
    } catch (err) {
      releaseMic();
      set({ phase: "idle", error: err instanceof Error ? err.message : "Couldn't start the meeting." });
      return null;
    }
    api = client;
    queue = new ClipQueue<Clip>(
      async (seq, { blob, speaker }) => {
        const res = await client.sendMeetingChunk(meetingId, {
          seq,
          mimeType: baseType(blob.type),
          audioBase64: await toBase64(blob),
          ...(speaker ? { speaker } : {}),
        });
        set({ transcript: res.transcript });
      },
      (s) => set({ pendingClips: s.pending, skippedClips: s.skipped }),
    );
    recordedMs = 0;
    runningSince = Date.now();
    // A meeting is activity: don't auto-lock the app under it.
    releaseLock = keepUnlocked();
    tickTimer = window.setInterval(() => set({ elapsed: elapsedSeconds() }), 1000);
    document.addEventListener("visibilitychange", resumeAfterSuspend);
    set({ phase: "recording", meetingId });
    startClip();
    return meetingId;
  },

  pause() {
    if (get().phase !== "recording") return;
    recordedMs += Date.now() - runningSince;
    runningSince = 0;
    set({ phase: "paused", elapsed: elapsedSeconds() });
    void endClip();
  },

  resume() {
    if (get().phase !== "paused") return;
    runningSince = Date.now();
    set({ phase: "recording" });
    startClip();
  },

  setSpeaker(speaker) {
    if (speaker === get().speaker) return;
    set({ speaker });
    // Start a new clip so what was said so far keeps the old label.
    if (get().phase === "recording" && recorder) {
      void endClip().then(() => {
        if (get().phase === "recording" && !recorder) startClip();
      });
    }
  },

  async stop() {
    const { phase, meetingId } = get();
    if ((phase !== "recording" && phase !== "paused") || !meetingId || !api) return null;
    if (runningSince) recordedMs += Date.now() - runningSince;
    runningSince = 0;
    set({ phase: "finishing", elapsed: elapsedSeconds() });
    document.removeEventListener("visibilitychange", resumeAfterSuspend);
    window.clearInterval(tickTimer);
    await endClip();
    releaseMic();
    await queue?.drain();
    try {
      await api.finishMeeting(meetingId, { durationSeconds: elapsedSeconds() });
    } catch (err) {
      // The meeting stays "recording" on the server; its page offers to finish it.
      set({ error: err instanceof Error ? err.message : "Couldn't finish the meeting." });
    }
    releaseLock?.();
    releaseLock = null;
    queue = null;
    api = null;
    set({ phase: "idle", meetingId: null });
    return meetingId;
  },
}));

/** "4:05" / "1:02:09" for a meeting's length. */
export function formatDuration(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
