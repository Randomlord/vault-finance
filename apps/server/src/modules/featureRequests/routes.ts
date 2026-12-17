import {
  FeatureRequestChatRequest,
  SendFeatureRequest,
  type FeatureRequestChatResponse,
  type SendFeatureRequestResponse,
} from "@vault/shared";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config.js";
import { users } from "../../db/schema.js";
import { AppError, rateLimited } from "../../errors.js";
import { featureRequest } from "../../lib/email-templates.js";
import { loadOwnerMailbox, mailProblem, sendAsOwner } from "../../lib/owner-email.js";
import { makeWindow } from "../../plugins/rate-limit.js";
import { configForFeature } from "../ai/model-manager.js";
import { getProvider, isConfigured } from "../ai/providers/index.js";
import { resolveSettings } from "../ai/settings.js";
import { fallbackDraft, interviewMessages, mustFinish, parseDraft } from "./service.js";

const DRAFT_READY = "Here's your request. Check it over, change anything you like, then press Send.";

/** "Request a feature": a short AI interview, then an email to the household owner. */
export default async function featureRequestRoutes(app: FastifyInstance, opts: { config: AppConfig }) {
  app.addHook("preHandler", app.requireAuth);

  // Per person, not per IP: everyone in a house shares one address.
  const allowChat = makeWindow(60, 60 * 60_000);
  const allowSend = makeWindow(5, 60 * 60_000);

  const currentUser = async (userId: string) => {
    const user = await app.db.query.users.findFirst({ where: eq(users.id, userId) });
    if (!user) throw new AppError("SESSION_NOT_FOUND", 401, "Sign in again.");
    return user;
  };

  app.post("/feature-requests/chat", async (request): Promise<FeatureRequestChatResponse> => {
    const body = FeatureRequestChatRequest.parse(request.body);
    if (!allowChat(request.auth!.userId)) throw rateLimited();
    const user = await currentUser(request.auth!.userId);

    const settings = await resolveSettings(app, opts.config);
    if (!settings.enabled) {
      throw new AppError("AI_DISABLED", 503, "The AI assistant is turned off. Write your request in the form instead.");
    }
    if (!isConfigured(settings.aiConfig)) {
      throw new AppError("AI_UNAVAILABLE", 503, "The AI assistant isn't set up yet. Write your request in the form instead.");
    }
    // A quick interview doesn't need a big model.
    const aiConfig = configForFeature(settings, "chat", "low");

    let reply = "";
    try {
      await getProvider(aiConfig.provider).streamChat(aiConfig, interviewMessages(body.messages), (t) => {
        reply += t;
      });
    } catch (err) {
      request.log.warn({ err }, "feature request interview failed");
      throw new AppError("AI_UNAVAILABLE", 503, "Couldn't reach the AI right now. Write your request in the form instead.");
    }

    const draft = parseDraft(reply, user.displayName);
    if (draft) return { reply: DRAFT_READY, draft };
    // Out of questions but no usable draft: start one from their own words.
    if (mustFinish(body.messages) || !reply.trim()) {
      return { reply: DRAFT_READY, draft: fallbackDraft(body.messages, user.displayName) };
    }
    return { reply: reply.trim(), draft: null };
  });

  app.post("/feature-requests", async (request): Promise<SendFeatureRequestResponse> => {
    const body = SendFeatureRequest.parse(request.body);
    if (!allowSend(request.auth!.userId)) throw rateLimited();
    const user = await currentUser(request.auth!.userId);

    const owner = await app.db.query.users.findFirst({ where: eq(users.role, "owner") });
    const to = opts.config.mail.featureRequestEmail ?? owner?.email;
    if (!to) throw new AppError("EMAIL_UNAVAILABLE", 503, "There's no one to send this to yet.");

    const msg = {
      to,
      ...featureRequest({
        draft: body.draft,
        accountName: user.displayName,
        accountEmail: user.email,
        appVersion: body.appVersion,
        platform: body.platform,
        transcript: body.transcript,
      }),
    };

    // Same route as invitations: the owner's connected mailbox, else the server's relay.
    const box = await loadOwnerMailbox(app.db);
    if (!box && !app.mailer.enabled) {
      throw new AppError(
        "EMAIL_UNAVAILABLE",
        503,
        "Email isn't set up on this server, so the request wasn't sent. Copy it and send it another way.",
      );
    }
    try {
      if (box) await sendAsOwner(box, "Vault Finance", msg);
      else await app.mailer.sendOrThrow(msg);
    } catch (err) {
      request.log.error({ err }, "feature request email failed");
      // The provider's reply can name the mailbox, so only the owner sees it.
      const why =
        request.auth!.role === "owner" ? mailProblem(err) : "Ask the household owner to check the server's email settings.";
      throw new AppError("EMAIL_UNAVAILABLE", 502, `The request wasn't sent. ${why}`);
    }
    return { sentTo: to };
  });
}
