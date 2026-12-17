import { cleanSpeech } from "./clean.js";
import { joinFrames, openMic, type MicFailure } from "./mic.js";
import { vadInit, vadStep, type VadEvent } from "./vad.js";
import { encodeWav } from "./wav.js";

/**
 * One spoken turn: records the mic, notices when the person stops, and while
 * they talk sends the recording to Whisper about once a second for a live
 * transcript (one request in flight; late answers are dropped).
 */

export const PARTIAL_MS = 1200;
/** Past this, the next pause closes a segment so requests don't keep growing. */
const SEGMENT_MS = 12_000;
/** Longest single take. */
const MAX_MS = 3 * 60_000;

export interface TakeOptions {
  transcribe: (wav: Blob, signal: AbortSignal) => Promise<string>;
  /** The cleaned transcript so far. */
  onHeard: (text: string) => void;
  onSpeech: (e: Exclude<VadEvent, null>) => void;
  onLost: (why: MicFailure) => void;
}

export interface Take {
  /** Closes the mic and returns the whole recording, or null if too short to be speech. */
  stop(): Blob | null;
  cancel(): void;
}

export async function startTake(opts: TakeOptions): Promise<Take> {
  const frames: Float32Array[] = [];
  let ms = 0;
  let vad = vadInit(0);
  /** First frame not yet in a committed segment, and where the next one should be cut. */
  let from = 0;
  let fromMs = 0;
  let cut: { at: number; ms: number } | null = null;
  let committed = "";
  let sent = 0;
  let busy = false;
  let over = false;
  const abort = new AbortController();

  const mic = await openMic({
    onFrame: (frame, rms, now) => {
      if (over) return;
      frames.push(frame);
      ms = now;
      const [next, e] = vadStep(vad, rms, now);
      vad = next;
      if (!cut && !next.speaking && next.quietSince !== null && now - next.quietSince > 250) {
        if (now - fromMs > SEGMENT_MS) cut = { at: frames.length, ms: now };
      }
      if (e) opts.onSpeech(e);
      else if (now >= MAX_MS) opts.onSpeech("end-of-turn");
    },
    onLost: (why) => {
      end();
      opts.onLost(why);
    },
  });

  const timer = setInterval(() => {
    if (busy || over || !vad.heardSpeech || frames.length === sent) return;
    const segment = cut;
    const to = segment?.at ?? frames.length;
    sent = frames.length;
    busy = true;
    const wav = encodeWav(joinFrames(frames.slice(from, to)), mic.rate);
    void opts
      .transcribe(wav, abort.signal)
      .then((text) => {
        if (over) return;
        const all = `${committed} ${text}`.trim();
        if (segment) {
          committed = all;
          from = segment.at;
          fromMs = segment.ms;
          cut = null;
          sent = 0;
        }
        opts.onHeard(cleanSpeech(all));
      })
      // A live transcript that fails is only a preview: the final one reports it.
      .catch(() => undefined)
      .finally(() => {
        busy = false;
      });
  }, PARTIAL_MS);

  function end() {
    over = true;
    clearInterval(timer);
    abort.abort();
    mic.close();
  }

  return {
    stop() {
      if (over) return null;
      end();
      return ms < 400 ? null : encodeWav(joinFrames(frames), mic.rate);
    },
    cancel: end,
  };
}
