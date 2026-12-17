import { FeatureRequestDraft, FeatureRequestPriority, type FeatureRequestMessage } from "@vault/shared";
import { z } from "zod";
import type { ChatMessage } from "../ai/providers/index.js";

/** Follow-up questions the AI may ask before it must write the draft. */
export const MAX_FOLLOW_UPS = 3;

const SYSTEM_PROMPT = `You help someone using Vault Finance, a household budgeting app, ask for a new feature or a change.
Interview them briefly so the request is clear: what they want, where in the app it belongs, and why it matters to them.
Ask ONE short, friendly question at a time, in plain language, and only ask what is still unclear. Ask at most ${MAX_FOLLOW_UPS} questions in total.
When you know enough, reply with ONLY a JSON object and no other text:
{"title": "...", "problem": "...", "behavior": "...", "where": "...", "priority": "low" | "medium" | "high"}
title: under 10 words. problem: what is hard or missing today. behavior: what the app should do. where: the screen or part of the app.
priority: how much it matters to them (medium if they didn't say). Write it from their point of view, using their words where you can.`;

const FINISH_NOW =
  "That's all the questions. Write the request now, as the JSON object only.";

const userTurns = (messages: FeatureRequestMessage[]) => messages.filter((m) => m.role === "user").length;

/**
 * The conversation sent to the model. Once the person has answered the
 * allowed follow-ups, the instructions tell the model to write the draft
 * instead of asking again. It goes in the one leading system message because
 * some local models' chat templates reject a system message anywhere else.
 */
export function interviewMessages(messages: FeatureRequestMessage[]): ChatMessage[] {
  const system = mustFinish(messages) ? `${SYSTEM_PROMPT}\n\n${FINISH_NOW}` : SYSTEM_PROMPT;
  return [{ role: "system", content: system }, ...messages];
}

/** The first message plus MAX_FOLLOW_UPS answers: time for the draft. */
export const mustFinish = (messages: FeatureRequestMessage[]) => userTurns(messages) > MAX_FOLLOW_UPS;

const ModelDraft = z.object({
  title: z.string().trim().min(1),
  problem: z.string().default(""),
  behavior: z.string().default(""),
  where: z.string().default(""),
  priority: z.string().default("medium"),
});

/** The draft in a model reply, if it wrote one. Tolerates code fences and stray prose around the JSON. */
export function parseDraft(reply: string, requester: string): FeatureRequestDraft | null {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return null;
  }
  const parsed = ModelDraft.safeParse(raw);
  if (!parsed.success) return null;
  const d = parsed.data;
  const priority = FeatureRequestPriority.safeParse(d.priority.toLowerCase());
  return FeatureRequestDraft.parse({
    title: d.title.slice(0, 120),
    problem: d.problem.slice(0, 4000),
    behavior: d.behavior.slice(0, 4000),
    where: d.where.slice(0, 500),
    priority: priority.success ? priority.data : "medium",
    requester,
  });
}

/**
 * A draft built from the person's own words, for when the model never
 * produced usable JSON: they can still edit and send it.
 */
export function fallbackDraft(messages: FeatureRequestMessage[], requester: string): FeatureRequestDraft {
  const said = messages.filter((m) => m.role === "user").map((m) => m.content.trim());
  const first = said[0] ?? "Feature request";
  const title = first.split(/[.!?\n]/)[0]!.trim().slice(0, 80) || "Feature request";
  return {
    title,
    problem: said.join("\n\n").slice(0, 4000),
    behavior: "",
    where: "",
    priority: "medium",
    requester,
  };
}
