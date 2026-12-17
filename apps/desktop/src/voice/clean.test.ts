import { describe, expect, it } from "vitest";
import { cleanSpeech } from "./clean.js";

describe("cleanSpeech", () => {
  it.each([
    ["um, remind me to, uh, call the dentist", "Remind me to call the dentist"],
    ["Umm what is on my calendar?", "What is on my calendar?"],
    ["it was, like, really long", "It was, really long"],
    ["Like, can you check the budget", "Can you check the budget"],
    ["we sh- we should leave at five", "We should leave at five"],
    ["I I want to to go", "I want to go"],
    ["can you can you add milk", "Can you add milk"],
    ["the, the dentist", "The dentist"],
    ["uh", ""],
    ["remind me to call mom and", "Remind me to call mom"],
    ["turn off the lights, but", "Turn off the lights"],
    ["what time is it so…", "What time is it"],
    ["set a timer for set a timer for ten minutes", "Set a timer for ten minutes"],
    ["um so uh what is what is the weather and uh", "So what is the weather"],
  ])("%s", (raw, out) => expect(cleanSpeech(raw)).toBe(out));

  it.each([
    "I like pizza",
    "What does it look like",
    "I think that that is wrong",
    "She had had enough",
    "It is very very cold",
    "Call five five five, one two one two",
    "Add an umbrella and a drum",
    "Do you know the way",
    "Do it. It is fine",
    "Check the self-driving car",
    "Buy salt and pepper",
    "Is it this or that",
    "Transfer 250 dollars to savings on March 3rd",
  ])("keeps the meaning: %s", (s) => expect(cleanSpeech(s)).toBe(s));

  it("takes well under 5 ms for a long turn", () => {
    const long = "um so I I was thinking, like, we should uh check the the budget and ".repeat(20);
    cleanSpeech(long);
    // Best of 20: a busy machine (parallel test runs) only ever makes runs slower.
    let best = Infinity;
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now();
      cleanSpeech(long);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(5);
  });
});
