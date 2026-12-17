import { vi } from "vitest";

/**
 * Tests (node, no DOM): a microphone and an AudioContext that delivers its
 * samples, put on `window` / `navigator` for as long as the test needs them.
 */
export function installFakeMic(opts: { fail?: string } = {}) {
  /** Loudness once the first few frames of room noise have passed. */
  let loudness = 0.2;
  const tracks: FakeTrack[] = [];
  class FakeTrack {
    stopped = false;
    readyState = "live";
    listeners = new Map<string, () => void>();
    stop() {
      this.stopped = true;
    }
    addEventListener(type: string, fn: () => void) {
      this.listeners.set(type, fn);
    }
  }
  class FakeContext {
    state = "running";
    sampleRate = 16_000;
    destination = {};
    resume = async () => undefined;
    createMediaStreamSource = () => ({ connect: () => undefined, disconnect: () => undefined });
    createScriptProcessor() {
      let timer: ReturnType<typeof setInterval> | undefined;
      const node = {
        onaudioprocess: null as ((e: unknown) => void) | null,
        connect: () => {
          let n = 0;
          timer = setInterval(() => {
            const level = n++ < 3 ? 0.001 : loudness;
            const data = new Float32Array(2048).fill(level);
            node.onaudioprocess?.({ inputBuffer: { getChannelData: () => data } });
          }, 128);
        },
        disconnect: () => clearInterval(timer),
      };
      return node;
    }
  }
  vi.stubGlobal("window", { AudioContext: FakeContext });
  vi.stubGlobal("navigator", {
    mediaDevices: {
      getUserMedia: async () => {
        if (opts.fail) throw Object.assign(new Error(opts.fail), { name: opts.fail });
        const t = new FakeTrack();
        tracks.push(t);
        return { getTracks: () => [t] };
      },
    },
  });
  return {
    setLoudness: (x: number) => (loudness = x),
    /** Fires `ended` / `mute` on the open mic. */
    emit: (type: string) => tracks.at(-1)?.listeners.get(type)?.(),
    allClosed: () => tracks.every((t) => t.stopped),
  };
}
