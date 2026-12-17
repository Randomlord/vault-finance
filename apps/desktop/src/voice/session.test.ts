import { ApiRequestError } from "@vault/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installFakeMic } from "./fake-mic.js";
import { micFailure } from "./mic.js";
import { createVoiceController, isEndPhrase, STT_WHISPER } from "./session.js";
import { setVoiceClient } from "./speech.js";

let mic: ReturnType<typeof installFakeMic> | null = null;

function setup(said: (string | Error)[], answer: string | Error = "You spent $42 on groceries.", speakOn = true) {
  const spoken: string[] = [];
  setVoiceClient({
    transcribe: async () => {
      const next = said.length > 1 ? said.shift() : said[0];
      if (next instanceof Error) throw next;
      return next ?? "";
    },
    speak: async (t) => {
      spoken.push(t);
      return new Blob();
    },
  });
  const ask = vi.fn(async (_text: string, _fresh: boolean) => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
  const cancelAsk = vi.fn();
  const notify = vi.fn();
  const voice = createVoiceController({
    ask,
    cancelAsk,
    errorText: (e) => (e instanceof Error ? e.message : String(e)),
    notify,
    speech: () => ({ on: speakOn, voice: "af_heart" }),
  });
  return { voice, ask, cancelAsk, notify, spoken, state: () => voice.store.getState() };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

afterEach(() => {
  setVoiceClient(null);
  if (mic && !mic.allClosed()) throw new Error("the microphone was left open");
  mic = null;
  vi.unstubAllGlobals();
});

describe("voice session", () => {
  it("listens with a live cleaned transcript, asks, speaks, listens again, ends", async () => {
    mic = installFakeMic();
    const s = setup(["um how much did we, uh, spend"]);
    s.voice.converse();
    await vi.waitFor(() => expect(s.state().phase).toBe("listening"));
    expect(s.state().sttLabel).toBe(STT_WHISPER);
    await vi.waitFor(() => expect(s.state().heard).toBe("How much did we spend"), { timeout: 3000 });
    s.voice.mic();
    await vi.waitFor(() => expect(s.ask).toHaveBeenCalledWith("How much did we spend", true));
    // Spoken, then listening again for the next turn.
    await vi.waitFor(() => expect(s.state().phase).toBe("listening"));
    expect(s.spoken).toEqual(["You spent $42 on groceries."]);
    expect(s.state().started).toBe(true);
    s.voice.end();
    expect(s.state()).toMatchObject({ phase: "idle", talking: false, problem: null, started: false });
  });

  it("continues the same chat after the first question", async () => {
    mic = installFakeMic();
    const s = setup(["first", "second"]);
    s.voice.converse();
    await vi.waitFor(() => expect(s.state().phase).toBe("listening"));
    await wait(600);
    s.voice.mic();
    await vi.waitFor(() => expect(s.state().phase).toBe("listening"));
    await wait(600);
    s.voice.mic();
    await vi.waitFor(() => expect(s.ask).toHaveBeenCalledTimes(2));
    expect(s.ask.mock.calls.map((c) => c[1])).toEqual([true, false]);
    s.voice.end();
  });

  it("a held question gets one answer, then stops listening", async () => {
    mic = installFakeMic();
    const s = setup(["what is left in dining out"]);
    await s.voice.listen();
    await wait(600);
    await s.voice.finish();
    await vi.waitFor(() => expect(s.spoken).toHaveLength(1));
    await vi.waitFor(() => expect(s.state().phase).toBe("idle"));
    expect(s.state().talking).toBe(false);
  });

  it("does not speak when spoken replies are off", async () => {
    mic = installFakeMic();
    const s = setup(["hello"], "Hi.", false);
    await s.voice.listen();
    await wait(600);
    await s.voice.finish();
    await vi.waitFor(() => expect(s.ask).toHaveBeenCalled());
    await vi.waitFor(() => expect(s.state().phase).toBe("idle"));
    expect(s.spoken).toEqual([]);
  });

  it("ends on an end phrase without asking", async () => {
    mic = installFakeMic();
    const s = setup(["um, that’s all"]);
    s.voice.converse();
    await vi.waitFor(() => expect(s.state().phase).toBe("listening"));
    await wait(600);
    await s.voice.finish();
    expect(s.ask).not.toHaveBeenCalled();
    expect(s.state().talking).toBe(false);
    expect(s.notify).toHaveBeenCalledWith("Conversation ended");
  });

  it("sends by itself after a pause", async () => {
    mic = installFakeMic();
    const s = setup(["move it to groceries"]);
    s.voice.converse();
    await wait(900);
    mic.setLoudness(0.001);
    await vi.waitFor(() => expect(s.ask).toHaveBeenCalled(), { timeout: 3000 });
    s.voice.end();
  });

  it("shows a problem and resends the same recording when Whisper is back", async () => {
    mic = installFakeMic();
    const s = setup([new Error("502"), "try again"]);
    await s.voice.listen();
    await wait(600);
    await s.voice.finish();
    expect(s.state().problem?.title).toBe("Can’t reach Whisper");
    s.state().problem?.retry?.();
    await vi.waitFor(() => expect(s.ask).toHaveBeenCalledWith("Try again", true));
  });

  it("says when the server is too old for voice", async () => {
    mic = installFakeMic();
    const s = setup([new ApiRequestError("NOT_FOUND", 404, "Route not found")]);
    await s.voice.listen();
    await wait(600);
    await s.voice.finish();
    expect(s.state().problem?.title).toBe("Your Vault server needs an update");
    expect(s.state().problem?.retry).toBeUndefined();
  });

  it("says when the assistant fails and offers to ask again", async () => {
    mic = installFakeMic();
    const s = setup(["hello"], new Error("The AI server is offline."));
    await s.voice.listen();
    await wait(600);
    await s.voice.finish();
    await vi.waitFor(() => expect(s.state().problem?.title).toBe("No answer"));
    expect(s.state().problem?.detail).toBe("The AI server is offline.");
    expect(s.state().problem?.retry).toBeTypeOf("function");
  });

  it("stops the answer being written when ended while thinking", async () => {
    mic = installFakeMic();
    const s = setup(["hello"]);
    s.ask.mockImplementation(() => new Promise(() => undefined));
    s.voice.converse();
    await vi.waitFor(() => expect(s.state().phase).toBe("listening"));
    await wait(600);
    s.voice.mic();
    await vi.waitFor(() => expect(s.state().phase).toBe("thinking"));
    s.voice.end();
    expect(s.cancelAsk).toHaveBeenCalled();
    expect(s.state().phase).toBe("idle");
  });

  it("a press released before the mic opens records nothing and leaves it closed", async () => {
    mic = installFakeMic();
    const s = setup(["x"]);
    const opening = s.voice.listen();
    await s.voice.finish();
    await opening;
    expect(s.state().phase).toBe("idle");
    expect(mic.allClosed()).toBe(true);
  });

  it.each([
    ["NotAllowedError", "No microphone access"],
    ["NotReadableError", "Another app is using the microphone"],
    ["NotFoundError", "No microphone found"],
  ])("%s: says what is wrong and offers retry", async (fail, title) => {
    mic = installFakeMic({ fail });
    const s = setup(["x"]);
    await s.voice.listen();
    expect(s.state().problem?.title).toBe(title);
    expect(s.state().problem?.retry).toBeTypeOf("function");
  });

  it("reports a mic that ends mid-recording", async () => {
    mic = installFakeMic();
    const s = setup(["x"]);
    await s.voice.listen();
    mic.emit("ended");
    expect(s.state()).toMatchObject({ phase: "idle", recordingSince: null });
    expect(s.state().problem?.title).toBe("The microphone stopped");
  });

  it("maps unknown errors", () => {
    expect(micFailure(new Error("x"))).toBe("failed");
    expect(micFailure({ name: "AbortError" })).toBe("busy");
  });

  it("knows the end phrases", () => {
    expect(isEndPhrase("Okay, that's all.")).toBe(true);
    expect(isEndPhrase("Thanks, that’s it")).toBe(true);
    expect(isEndPhrase("Stop the Netflix subscription")).toBe(false);
  });
});
