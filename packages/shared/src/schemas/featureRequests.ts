import { z } from "zod";
import { Platform } from "./common.js";

/**
 * "Request a feature": a short AI interview turns an idea into a draft the
 * person can edit, then the server emails it to the household owner.
 */

export const FeatureRequestMessage = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string().min(1).max(4000),
});
export type FeatureRequestMessage = z.infer<typeof FeatureRequestMessage>;

export const FeatureRequestPriority = z.enum(["low", "medium", "high"]);
export type FeatureRequestPriority = z.infer<typeof FeatureRequestPriority>;

export const FeatureRequestDraft = z.object({
  title: z.string().trim().min(1).max(120),
  problem: z.string().trim().max(4000),
  behavior: z.string().trim().max(4000),
  where: z.string().trim().max(500),
  priority: FeatureRequestPriority,
  requester: z.string().trim().max(120),
});
export type FeatureRequestDraft = z.infer<typeof FeatureRequestDraft>;

export const FeatureRequestChatRequest = z.object({
  messages: z.array(FeatureRequestMessage).min(1).max(20),
});
export type FeatureRequestChatRequest = z.infer<typeof FeatureRequestChatRequest>;

/** Either a follow-up question (`draft` null) or the finished draft. */
export const FeatureRequestChatResponse = z.object({
  reply: z.string(),
  draft: FeatureRequestDraft.nullable(),
});
export type FeatureRequestChatResponse = z.infer<typeof FeatureRequestChatResponse>;

export const SendFeatureRequest = z.object({
  draft: FeatureRequestDraft,
  transcript: z.array(FeatureRequestMessage).max(20),
  appVersion: z.string().max(40),
  platform: Platform,
});
export type SendFeatureRequest = z.infer<typeof SendFeatureRequest>;

export const SendFeatureRequestResponse = z.object({ sentTo: z.string() });
export type SendFeatureRequestResponse = z.infer<typeof SendFeatureRequestResponse>;
