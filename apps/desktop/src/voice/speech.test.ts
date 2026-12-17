import { describe, expect, it } from "vitest";
import { speakable, speechChunks } from "./speech.js";
import { encodeWav } from "./wav.js";

describe("speech", () => {
  it("reads markdown as plain sentences", () => {
    expect(speakable("**Groceries**: $42\n- [Costco](https://x.y) `big`")).toBe("Groceries: $42 Costco big");
  });

  it("sends the first sentence alone so it plays sooner, then ~200 characters at a time", () => {
    const long = "A".repeat(150);
    expect(speechChunks(`Hi. ${long}. ${long}.`)).toEqual(["Hi.", `${long}.`, `${long}.`]);
    expect(speechChunks("One. Two. Three.")).toEqual(["One.", "Two. Three."]);
  });

  it("encodes 16 kHz mono WAV for Whisper", async () => {
    const wav = encodeWav(new Float32Array(48_000).fill(0.5), 48_000);
    const v = new DataView(await wav.arrayBuffer());
    expect(wav.type).toBe("audio/wav");
    expect(v.getUint32(24, true)).toBe(16_000);
    expect(v.getUint32(40, true)).toBe(16_000 * 2);
    expect(v.getInt16(44, true)).toBe(Math.floor(0.5 * 0x7fff));
  });
});
