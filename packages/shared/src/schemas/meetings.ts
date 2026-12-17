import { z } from "zod";
import { VOICE_AUDIO_TYPES } from "./voice.js";

/**
 * Finance meetings: the app records the household talking about money, sends
 * ~10 s clips to the server as they finish (transcribed, then thrown away),
 * and afterwards the AI writes the notes. Audio is never stored.
 *
 * Speech-to-text can't tell voices apart, so whoever is talking can be marked
 * in the app: a clip sent with a speaker starts a "[Name] " paragraph in the
 * transcript when the speaker changes.
 */

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** What the AI must hand back for one meeting (validated before it's saved). */
export const MeetingNotesDraft = z.object({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().min(1),
  decisions: z.array(z.string().trim().min(1)).default([]),
  actionItems: z
    .array(
      z.object({
        text: z.string().trim().min(1).max(500),
        /** A household member's first name, "Both", or nobody in particular. */
        owner: z.string().trim().max(60).nullish().transform((v) => v || null),
        due: isoDate.nullish().catch(null).transform((v) => v ?? null),
      }),
    )
    .default([]),
  notes: z.string().default(""),
  followUps: z.array(z.string().trim().min(1)).default([]),
});
export type MeetingNotesDraft = z.infer<typeof MeetingNotesDraft>;

export const MeetingActionItem = z.object({
  id: z.string().uuid(),
  text: z.string(),
  owner: z.string().nullable(),
  due: isoDate.nullable(),
  done: z.boolean(),
});
export type MeetingActionItem = z.infer<typeof MeetingActionItem>;

/**
 * recording: clips still coming in. summarizing: the AI is writing the notes.
 * ready: notes written. failed: the AI couldn't (see summaryError; regenerate).
 */
export const MeetingStatus = z.enum(["recording", "summarizing", "ready", "failed"]);
export type MeetingStatus = z.infer<typeof MeetingStatus>;

export const Meeting = z.object({
  id: z.string().uuid(),
  title: z.string(),
  status: MeetingStatus,
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  durationSeconds: z.number().int().nullable(),
  transcript: z.string(),
  summary: z.string().nullable(),
  decisions: z.array(z.string()),
  notes: z.string(),
  followUps: z.array(z.string()),
  actionItems: z.array(MeetingActionItem),
  summaryError: z.string().nullable(),
  createdByName: z.string().nullable(),
  /** Household members' first names, for marking who is talking. */
  people: z.array(z.string()),
});
export type Meeting = z.infer<typeof Meeting>;

export const MeetingListItem = Meeting.pick({
  id: true,
  title: true,
  status: true,
  startedAt: true,
  durationSeconds: true,
  createdByName: true,
}).extend({ openActionCount: z.number().int(), actionCount: z.number().int() });
export type MeetingListItem = z.infer<typeof MeetingListItem>;

export const MeetingListResponse = z.object({ meetings: z.array(MeetingListItem) });
export type MeetingListResponse = z.infer<typeof MeetingListResponse>;

/** Still-open action items from the most recent meeting that had any. */
export const OpenMeetingItemsResponse = z.object({
  meeting: z.object({ id: z.string().uuid(), title: z.string(), startedAt: z.string() }).nullable(),
  items: z.array(MeetingActionItem),
});
export type OpenMeetingItemsResponse = z.infer<typeof OpenMeetingItemsResponse>;

export const UpdateMeetingRequest = z.object({ title: z.string().trim().min(1).max(120) });
export type UpdateMeetingRequest = z.infer<typeof UpdateMeetingRequest>;

export const UpdateMeetingActionItemRequest = z.object({ done: z.boolean() });
export type UpdateMeetingActionItemRequest = z.infer<typeof UpdateMeetingActionItemRequest>;

export const MeetingChunkRequest = z.object({
  /** 0, 1, 2… in recording order; a repeat of one already heard is ignored (safe retries). */
  seq: z.number().int().nonnegative(),
  audioBase64: z.string().min(1),
  mimeType: z.enum(VOICE_AUDIO_TYPES),
  /** First name of who was talking, when someone marked it. */
  speaker: z.string().trim().min(1).max(60).optional(),
});
export type MeetingChunkRequest = z.infer<typeof MeetingChunkRequest>;

export const MeetingChunkResponse = z.object({ transcript: z.string() });
export type MeetingChunkResponse = z.infer<typeof MeetingChunkResponse>;

export const FinishMeetingRequest = z.object({
  durationSeconds: z.number().int().nonnegative().max(24 * 3600),
});
export type FinishMeetingRequest = z.infer<typeof FinishMeetingRequest>;

const LABEL = /^\[([^\]\n]{1,60})\] /;

export interface TranscriptParagraph {
  speaker: string | null;
  text: string;
}

/** The transcript as paragraphs, each with who was talking when it was marked. */
export function transcriptParagraphs(transcript: string): TranscriptParagraph[] {
  return transcript
    .split(/\n{2,}/)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = LABEL.exec(p);
      return m ? { speaker: m[1]!, text: p.slice(m[0].length) } : { speaker: null, text: p };
    });
}

/** Adds one clip's text: a new labelled paragraph when the speaker changes, else onto the last one. */
export function appendClip(transcript: string, text: string, speaker?: string | null): string {
  const t = text.trim();
  if (!t) return transcript;
  const last = transcriptParagraphs(transcript).at(-1);
  const who = speaker ?? null;
  if (!transcript) return who ? `[${who}] ${t}` : t;
  if (who && last?.speaker !== who) return `${transcript}\n\n[${who}] ${t}`;
  if (!who && last?.speaker) return `${transcript}\n\n${t}`;
  return `${transcript} ${t}`;
}

/** The words only, without speaker labels (what speech-to-text gets as context). */
export function transcriptWords(transcript: string): string {
  return transcriptParagraphs(transcript)
    .map((p) => p.text)
    .join(" ");
}
