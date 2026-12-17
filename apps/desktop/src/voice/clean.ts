/**
 * Fast, deterministic cleanup of a speech transcript: hesitations, filler
 * "like" / "you know", cut-off false starts and stutters. No model, so it works
 * while the AI server's model is asleep and with the Claude engine. When unsure
 * it keeps the words: changing the meaning is worse than leaving an "uh".
 */

/** Words that are only ever a stutter when said twice. "that that", "had had", "very very" stay. */
const STUTTER = new Set(
  "i i'm a an the to and but or of in on at is it my me we you he she they for with can what when if this do be".split(
    " ",
  ),
);

const HESITATION = /(^|[\s,])(?:u+m+|u+h+m*|e+rm+|hmm+|mm+)(?![\w'-])[,.…]*/gi;

const bare = (w: string) => w.toLowerCase().replace(/’/g, "'");

/** Drops an immediately repeated run of 1–4 words ("I want I want to" → "I want to"). */
function unstutter(words: string[]): string[] {
  const out = [...words];
  for (let n = 4; n >= 1; n--) {
    for (let i = 0; i + 2 * n <= out.length;) {
      const first = out.slice(i, i + n);
      const second = out.slice(i + n, i + 2 * n);
      // A comma between the two is still a stutter; the end of a sentence is not.
      const same = first.every((w, k) => {
        const a = bare(w).replace(/,$/, "");
        return !/[.!?;:]$/.test(a) && a === bare(second[k] as string).replace(/[,.!?;:]+$/, "");
      });
      // Three or more words said twice is a restart whatever they are; shorter runs only for small words.
      if (same && (n >= 3 || STUTTER.has(bare(first[0] as string).replace(/,$/, "")))) out.splice(i, n);
      else i++;
    }
  }
  return out;
}

export function cleanSpeech(raw: string): string {
  // ", uh," is one interruption: both commas go with it.
  let t = raw.replace(/,\s*(?:u+m+|u+h+m*|e+rm+),/gi, "").replace(HESITATION, "$1");
  // Filler only when set off by commas: "it was, like, huge". "I like pizza" is untouched.
  t = t.replace(/,\s*(?:like|you know)\s*,/gi, ",");
  t = t.replace(/(^|[.!?]\s+)(?:like|you know),\s*/gi, "$1");
  // Cut-off false starts: "we sh- we should".
  t = t.replace(/(^|\s)[A-Za-z']+[-—](?=[\s,]|$)[,]?/g, "$1");
  t = unstutter(t.split(/\s+/).filter(Boolean)).join(" ");
  t = t
    .replace(/\s+([,.!?;:])/g, "$1")
    .replace(/,(?:\s*,)+/g, ",")
    .replace(/,\s*([.!?])/g, "$1")
    .replace(/^[\s,.!?;:…-]+/, "")
    .replace(/,$/, "")
    .trim();
  // Trailing off: "call mom and", "it's late but…". Only at the very end of the turn.
  t = t.replace(/(?:[\s,]+(?:and|but|so|or|and then|and uh))+[\s,.…]*$/i, "").trim();
  return t.replace(/(^|[.!?]\s+)([a-z])/g, (_, p: string, c: string) => p + c.toUpperCase());
}
