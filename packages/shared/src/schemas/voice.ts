import { z } from "zod";

/**
 * Voice goes through the AI server's gateway (`/v1/audio/*`: faster-whisper
 * for speech-to-text, Kokoro for text-to-speech), the same engine Life Hub
 * uses. Audio travels base64 in JSON so it rides the app's normal pinned
 * HTTPS client.
 */
export const VOICE_AUDIO_TYPES = [
  "audio/webm",
  "audio/ogg",
  "audio/mp4",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/aac",
] as const;

/** Largest clip one transcribe call takes, before base64 (~10 min of Opus). */
export const VOICE_MAX_AUDIO_BYTES = 8 * 1024 * 1024;

export const TranscribeRequest = z.object({
  audioBase64: z.string().min(1),
  mimeType: z.enum(VOICE_AUDIO_TYPES),
  /** Words to bias recognition toward (names, merchants), or the text heard just before this clip. */
  prompt: z.string().max(1000).optional(),
});
export type TranscribeRequest = z.infer<typeof TranscribeRequest>;

export const TranscribeResponse = z.object({ text: z.string() });
export type TranscribeResponse = z.infer<typeof TranscribeResponse>;

export const SpeakRequest = z.object({
  text: z.string().trim().min(1).max(4000),
  /** Kokoro voice id; the server default (af_heart, Life Hub's) if omitted. */
  voice: z.string().max(40).optional(),
});
export type SpeakRequest = z.infer<typeof SpeakRequest>;

export const SpeakResponse = z.object({
  audioBase64: z.string(),
  mimeType: z.literal("audio/mpeg"),
});
export type SpeakResponse = z.infer<typeof SpeakResponse>;
