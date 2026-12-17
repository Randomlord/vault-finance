import { MeetingNotesDraft } from "@vault/shared";
import { isNull } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config.js";
import { bills, savingsGoals } from "../../db/schema.js";
import { AppError } from "../../errors.js";
import { buildFinancialContext } from "../ai/context.js";
import { configForFeature } from "../ai/model-manager.js";
import { getProvider, isConfigured, type AiConfig, type ChatMessage } from "../ai/providers/index.js";
import { resolveSettings } from "../ai/settings.js";

/** Transcript characters per AI call; small local models lose the thread past this. */
export const PART_CHARS = 12_000;

/** Split a long transcript into parts at sentence (or word) boundaries. */
export function splitTranscript(text: string, max = PART_CHARS): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max);
    let cut = Math.max(window.lastIndexOf(". "), window.lastIndexOf("? "), window.lastIndexOf("! "));
    if (cut < max / 2) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = max - 1;
    parts.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** Pull the JSON object out of a model reply (code fences and chatter around it are common). */
export function parseNotes(reply: string): MeetingNotesDraft {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("no JSON object in the reply");
  return MeetingNotesDraft.parse(JSON.parse(reply.slice(start, end + 1)));
}

/**
 * Map whatever owner the model wrote onto a household member's first name or
 * "Both"; anything else (a guess, "us", a stranger) becomes nobody.
 */
export function normalizeOwner(owner: string | null, names: string[]): string | null {
  if (!owner) return null;
  const o = owner.trim().toLowerCase();
  if (["both", "both of us", "everyone", "we", "us", "together"].includes(o)) return "Both";
  return names.find((n) => n.toLowerCase() === o || o.startsWith(`${n.toLowerCase()} `)) ?? null;
}

/** When the merge call fails, stitch the part notes together so nothing is lost. */
export function mergeMechanically(parts: MeetingNotesDraft[]): MeetingNotesDraft {
  return {
    title: parts[0]!.title,
    summary: parts.map((p) => p.summary).join("\n\n"),
    decisions: parts.flatMap((p) => p.decisions),
    actionItems: parts.flatMap((p) => p.actionItems),
    notes: parts.map((p) => p.notes).filter(Boolean).join("\n\n"),
    followUps: parts.flatMap((p) => p.followUps),
  };
}

const SHAPE = `{
  "title": "short title naming what the meeting was about",
  "summary": "3-6 plain sentences: what was discussed and where things landed",
  "decisions": ["each thing they agreed on"],
  "actionItems": [{ "text": "what to do", "owner": "<owner>", "due": "YYYY-MM-DD or null" }],
  "notes": "markdown notes: the important details, numbers and reasons, grouped under short headings",
  "followUps": ["things to check or revisit at the next meeting"]
}`;

function instructions(names: string[], today: string): string {
  const owners = [...names.map((n) => `"${n}"`), '"Both"', "null"].join(", ");
  return [
    "You are writing the notes for a household finance meeting from its transcript.",
    `The people in the household: ${names.join(", ") || "unknown"}. Today is ${today}.`,
    "The transcript is speech-to-text, so it has mistakes. A paragraph that starts with",
    "[Name] is what that person said (someone marked who was talking); elsewhere there are",
    "no speaker labels, so infer who said what only when it's clear. Use the household snapshot to get names of budgets,",
    "goals, bills and accounts right, and real numbers when the transcript refers to them.",
    "Only include decisions and action items that were actually said; never invent any.",
    `Each action item's owner is one of: ${owners} (null when nobody was named).`,
    "Reply with ONLY one JSON object, no prose and no code fences, shaped exactly like this:",
    SHAPE.replace("<owner>", names[0] ?? "Both"),
  ].join("\n");
}

/** Goals and bills, which the chat snapshot leaves out but meetings talk about. */
async function plansContext(app: FastifyInstance): Promise<string> {
  const dollars = (c: number) => `$${(c / 100).toFixed(2)}`;
  const goals = await app.db.query.savingsGoals.findMany({ where: isNull(savingsGoals.archivedAt) });
  const billRows = await app.db.query.bills.findMany({ where: isNull(bills.archivedAt) });
  const lines = ["SAVINGS GOALS (name | saved | target | monthly | target date):"];
  for (const g of goals) {
    lines.push(`  ${g.name} | ${dollars(g.savedCents)} | ${dollars(g.targetCents)} | ${dollars(g.monthlyCents)} | ${g.targetDate ?? "-"}`);
  }
  if (goals.length === 0) lines.push("  (none)");
  lines.push("BILLS (name | amount | cadence | due day | autopay):");
  for (const b of billRows) {
    lines.push(`  ${b.name} | ${dollars(b.amountCents)} | ${b.cadence} | ${b.dueDay} | ${b.autopay ? "yes" : "no"}`);
  }
  if (billRows.length === 0) lines.push("  (none)");
  return lines.join("\n");
}

/** One chat completion, collected into a string (works for every provider). */
async function complete(config: AiConfig, messages: ChatMessage[]): Promise<string> {
  let out = "";
  await getProvider(config.provider).streamChat(config, messages, (t) => {
    out += t;
  });
  return out;
}

/** Ask, validate, and ask once more with the error if the reply wasn't valid notes. */
async function askForNotes(config: AiConfig, messages: ChatMessage[]): Promise<MeetingNotesDraft> {
  const first = await complete(config, messages);
  try {
    return parseNotes(first);
  } catch (err) {
    const problem = err instanceof Error ? err.message.slice(0, 300) : "invalid";
    const second = await complete(config, [
      ...messages,
      { role: "assistant", content: first },
      { role: "user", content: `That wasn't valid (${problem}). Reply with only the JSON object in the shape asked for.` },
    ]);
    return parseNotes(second);
  }
}

/**
 * Write a meeting's notes with the household's AI. Long transcripts are noted
 * part by part, then the parts are merged into one set of notes.
 */
export async function writeMeetingNotes(
  app: FastifyInstance,
  config: AppConfig,
  transcript: string,
  names: string[],
): Promise<MeetingNotesDraft> {
  const settings = await resolveSettings(app, config);
  if (!settings.enabled) throw new AppError("AI_DISABLED", 503, "The AI assistant is turned off in Settings.");
  if (!isConfigured(settings.aiConfig)) throw new AppError("AI_UNAVAILABLE", 503, "The AI assistant isn't set up yet.");
  const aiConfig = configForFeature(settings, "meetings");

  const today = new Date().toISOString().slice(0, 10);
  const system: ChatMessage = {
    role: "system",
    content: `${await buildFinancialContext(app.db)}\n\n${await plansContext(app)}\n\n${instructions(names, today)}`,
  };

  const parts = splitTranscript(transcript);
  const drafts: MeetingNotesDraft[] = [];
  for (const [i, part] of parts.entries()) {
    const label = parts.length > 1 ? `TRANSCRIPT (part ${i + 1} of ${parts.length}):` : "TRANSCRIPT:";
    drafts.push(await askForNotes(aiConfig, [system, { role: "user", content: `${label}\n${part}` }]));
  }

  let notes = drafts[0]!;
  if (drafts.length > 1) {
    try {
      notes = await askForNotes(aiConfig, [
        system,
        {
          role: "user",
          content:
            "These are notes on consecutive parts of one meeting. Merge them into one set of notes " +
            "for the whole meeting: one title and summary, no repeated decisions or action items.\n" +
            JSON.stringify(drafts),
        },
      ]);
    } catch (err) {
      app.log.warn({ err }, "merging meeting notes failed; joining the parts");
      notes = mergeMechanically(drafts);
    }
  }
  return {
    ...notes,
    actionItems: notes.actionItems.map((a) => ({ ...a, owner: normalizeOwner(a.owner, names) })),
  };
}
