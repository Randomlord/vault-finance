import { describe, expect, it } from "vitest";
import { appendClip, transcriptParagraphs, transcriptWords } from "./schemas/meetings.js";

describe("meeting transcript speakers", () => {
  it("starts a labelled paragraph when the speaker changes and joins the same speaker's clips", () => {
    let t = appendClip("", "Hi.", "Alex");
    t = appendClip(t, "Hello.", "Robin");
    t = appendClip(t, "Budget time.", "Robin");
    expect(t).toBe("[Alex] Hi.\n\n[Robin] Hello. Budget time.");
    expect(transcriptParagraphs(t)).toEqual([
      { speaker: "Alex", text: "Hi." },
      { speaker: "Robin", text: "Hello. Budget time." },
    ]);
  });

  it("keeps unmarked speech as plain text, in its own paragraph after a marked one", () => {
    expect(appendClip(appendClip("", "One."), "Two.")).toBe("One. Two.");
    expect(appendClip("[Alex] Hi.", "Who knows.", null)).toBe("[Alex] Hi.\n\nWho knows.");
    expect(appendClip("Same.", "", "Alex")).toBe("Same.");
  });

  it("gives speech-to-text the words without labels", () => {
    expect(transcriptWords("[Alex] Hi.\n\n[Robin] Hello.")).toBe("Hi. Hello.");
  });
});
