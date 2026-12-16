import {
  SpeakRequest,
  TranscribeRequest,
  VOICE_MAX_AUDIO_BYTES,
  type SpeakResponse,
  type TranscribeResponse,
} from "@vault/shared";
import type { FastifyInstance } from "fastify";
import OpenAI, { toFile } from "openai";
import type { AppConfig } from "../../config.js";
import { AppError } from "../../errors.js";
import { resolveSettings } from "../ai/settings.js";

/** Same models and voice as Life Hub, so both apps sound alike. */
export const STT_MODEL = "Systran/faster-whisper-small";
export const TTS_MODEL = "speaches-ai/Kokoro-82M-v1.0-ONNX";
export const TTS_VOICE = "af_heart";

const EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/aac": "aac",
};

/**
 * The AI server's gateway, as an OpenAI client. Voice needs the self-hosted
 * AI server (local_openai): audio never goes to a cloud provider.
 */
export async function voiceClient(app: FastifyInstance, config: AppConfig): Promise<OpenAI> {
  const { enabled, aiConfig } = await resolveSettings(app, config);
  if (!enabled) throw new AppError("AI_DISABLED", 503, "The AI assistant is turned off in Settings.");
  const base = aiConfig.baseUrl.trim();
  if (aiConfig.provider !== "local_openai" || !/^https?:\/\//.test(base)) {
    throw new AppError("AI_UNAVAILABLE", 503, "Voice needs your own AI server (Settings → AI → self-hosted).");
  }
  return new OpenAI({ apiKey: aiConfig.apiKey?.trim() || "not-needed", baseURL: base, maxRetries: 0 });
}

/** Speech to text for one clip. Shared by the voice assistant and meeting notes. */
export async function transcribe(
  app: FastifyInstance,
  config: AppConfig,
  audio: Buffer,
  mimeType: string,
  prompt?: string,
): Promise<string> {
  if (audio.length === 0) return "";
  if (audio.length > VOICE_MAX_AUDIO_BYTES) {
    throw new AppError("VALIDATION_ERROR", 413, "That recording is too long to transcribe in one go.");
  }
  const client = await voiceClient(app, config);
  try {
    const res = await client.audio.transcriptions.create(
      {
        file: await toFile(audio, `clip.${EXT[mimeType] ?? "webm"}`, { type: mimeType }),
        model: STT_MODEL,
        language: "en",
        ...(prompt ? { prompt } : {}),
      },
      { timeout: 120_000 },
    );
    return res.text.trim();
  } catch (err) {
    app.log.warn({ err }, "speech-to-text failed");
    throw new AppError("AI_UNAVAILABLE", 503, "Couldn't reach the AI server's speech-to-text.");
  }
}

export default async function voiceRoutes(app: FastifyInstance, opts: { config: AppConfig }) {
  app.addHook("preHandler", app.requireAuth);

  // base64 grows audio by a third; leave room for the JSON around it.
  const bodyLimit = Math.ceil(VOICE_MAX_AUDIO_BYTES * 1.4);

  app.post("/voice/transcribe", { bodyLimit }, async (request): Promise<TranscribeResponse> => {
    const body = TranscribeRequest.parse(request.body);
    const audio = Buffer.from(body.audioBase64, "base64");
    return { text: await transcribe(app, opts.config, audio, body.mimeType, body.prompt) };
  });

  app.post("/voice/speak", async (request): Promise<SpeakResponse> => {
    const body = SpeakRequest.parse(request.body);
    const client = await voiceClient(app, opts.config);
    try {
      const res = await client.audio.speech.create(
        { model: TTS_MODEL, voice: body.voice ?? TTS_VOICE, input: body.text, response_format: "mp3" },
        { timeout: 60_000 },
      );
      return { audioBase64: Buffer.from(await res.arrayBuffer()).toString("base64"), mimeType: "audio/mpeg" };
    } catch (err) {
      request.log.warn({ err }, "text-to-speech failed");
      throw new AppError("AI_UNAVAILABLE", 503, "Couldn't reach the AI server's text-to-speech.");
    }
  });
}
