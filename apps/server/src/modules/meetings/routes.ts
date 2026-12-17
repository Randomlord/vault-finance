import {
  FinishMeetingRequest,
  MeetingChunkRequest,
  UpdateMeetingActionItemRequest,
  UpdateMeetingRequest,
  VOICE_MAX_AUDIO_BYTES,
  appendClip,
  transcriptWords,
  type Meeting as ApiMeeting,
  type MeetingActionItem as ApiActionItem,
  type MeetingChunkResponse,
  type MeetingListResponse,
  type OpenMeetingItemsResponse,
} from "@vault/shared";
import { and, asc, desc, eq, inArray, lt, sql } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import type { AppConfig } from "../../config.js";
import { meetingActionItems, meetings, users } from "../../db/schema.js";
import { AppError, notFound } from "../../errors.js";
import { transcribe } from "../voice/routes.js";
import { writeMeetingNotes } from "./notes.js";

type MeetingRow = typeof meetings.$inferSelect;
type ItemRow = typeof meetingActionItems.$inferSelect;

/** Characters of transcript so far passed to speech-to-text, so names and words carry over. */
const PROMPT_TAIL = 600;
/** A "summarizing" meeting untouched this long was cut off (server restart); allow a regenerate. */
const STALE_SUMMARY_MS = 15 * 60_000;

const itemToApi = (r: ItemRow): ApiActionItem => ({
  id: r.id,
  text: r.text,
  owner: r.owner,
  due: r.due,
  done: r.done,
});

/** The text heard just before the next clip, cut at a word boundary. */
export function transcriptTail(transcript: string, names: string[]): string {
  const words = transcriptWords(transcript);
  let tail = words.slice(-PROMPT_TAIL);
  if (tail.length < words.length) tail = tail.slice(tail.indexOf(" ") + 1);
  return [names.join(", "), tail].filter(Boolean).join(". ");
}

export default async function meetingRoutes(app: FastifyInstance, opts: { config: AppConfig }) {
  app.addHook("preHandler", app.requireAuth);

  /** Household members' first names: who an action item can belong to. */
  async function memberNames(): Promise<string[]> {
    const rows = await app.db.select({ name: users.displayName }).from(users).orderBy(asc(users.createdAt));
    return [...new Set(rows.map((r) => r.name.trim().split(/\s+/)[0]!).filter(Boolean))];
  }

  async function load(id: string): Promise<MeetingRow> {
    const row = await app.db.query.meetings.findFirst({ where: eq(meetings.id, id) });
    if (!row) throw notFound("Meeting");
    return row;
  }

  async function toApi(row: MeetingRow): Promise<ApiMeeting> {
    const items = await app.db.query.meetingActionItems.findMany({
      where: eq(meetingActionItems.meetingId, row.id),
      orderBy: (t, { asc }) => [asc(t.position)],
    });
    const creator = row.createdBy
      ? await app.db.query.users.findFirst({ where: eq(users.id, row.createdBy) })
      : undefined;
    return {
      id: row.id,
      title: row.title,
      status: row.status,
      startedAt: row.startedAt.toISOString(),
      endedAt: row.endedAt?.toISOString() ?? null,
      durationSeconds: row.durationSeconds,
      transcript: row.transcript,
      summary: row.summary?.summary ?? null,
      decisions: row.summary?.decisions ?? [],
      notes: row.summary?.notes ?? "",
      followUps: row.summary?.followUps ?? [],
      actionItems: items.map(itemToApi),
      summaryError: row.summaryError,
      createdByName: creator?.displayName ?? null,
      people: await memberNames(),
    };
  }

  /**
   * Write the notes in the background (a local model can take minutes); the
   * app polls the meeting until its status leaves "summarizing".
   */
  async function startNotes(row: MeetingRow): Promise<MeetingRow> {
    if (row.status === "recording") throw new AppError("VALIDATION_ERROR", 409, "The meeting is still recording.");
    if (row.status === "summarizing" && Date.now() - row.updatedAt.getTime() < STALE_SUMMARY_MS) {
      throw new AppError("VALIDATION_ERROR", 409, "The notes are already being written.");
    }
    const [updated] = await app.db
      .update(meetings)
      .set({ status: "summarizing", summaryError: null, updatedAt: new Date() })
      .where(eq(meetings.id, row.id))
      .returning();
    void writeNotes(updated!);
    return updated!;
  }

  async function writeNotes(row: MeetingRow): Promise<void> {
    try {
      if (!row.transcript.trim()) throw new AppError("VALIDATION_ERROR", 400, "Nothing was heard in this meeting.");
      const draft = await writeMeetingNotes(app, opts.config, row.transcript, await memberNames());
      await app.db.transaction(async (tx) => {
        // Keep ticks on items the new notes repeat word for word.
        const old = await tx.query.meetingActionItems.findMany({ where: eq(meetingActionItems.meetingId, row.id) });
        const done = new Map(old.filter((o) => o.done).map((o) => [o.text, o.doneAt]));
        await tx.delete(meetingActionItems).where(eq(meetingActionItems.meetingId, row.id));
        if (draft.actionItems.length > 0) {
          await tx.insert(meetingActionItems).values(
            draft.actionItems.map((a, position) => ({
              meetingId: row.id,
              position,
              text: a.text,
              owner: a.owner,
              due: a.due,
              done: done.has(a.text),
              doneAt: done.get(a.text) ?? null,
            })),
          );
        }
        // A title the household typed themselves wins over the AI's.
        const keepTitle = row.title !== defaultTitle(row.startedAt);
        await tx
          .update(meetings)
          .set({
            status: "ready",
            title: keepTitle ? row.title : draft.title,
            summary: { summary: draft.summary, decisions: draft.decisions, notes: draft.notes, followUps: draft.followUps },
            summaryError: null,
            updatedAt: new Date(),
          })
          .where(eq(meetings.id, row.id));
      });
    } catch (err) {
      app.log.warn({ err, meetingId: row.id }, "writing meeting notes failed");
      const message =
        err instanceof AppError ? err.message : "The AI couldn't write notes for this meeting. Try regenerating.";
      await app.db
        .update(meetings)
        .set({ status: "failed", summaryError: message, updatedAt: new Date() })
        .where(eq(meetings.id, row.id))
        .catch((e: unknown) => app.log.error({ err: e }, "couldn't record the notes failure"));
    }
  }

  app.get("/meetings", async (): Promise<MeetingListResponse> => {
    const rows = await app.db
      .select({
        id: meetings.id,
        title: meetings.title,
        status: meetings.status,
        startedAt: meetings.startedAt,
        durationSeconds: meetings.durationSeconds,
        createdByName: users.displayName,
        actionCount: sql<number>`(select count(*)::int from ${meetingActionItems} where ${meetingActionItems.meetingId} = ${meetings.id})`,
        openActionCount: sql<number>`(select count(*)::int from ${meetingActionItems} where ${meetingActionItems.meetingId} = ${meetings.id} and not ${meetingActionItems.done})`,
      })
      .from(meetings)
      .leftJoin(users, eq(users.id, meetings.createdBy))
      .orderBy(desc(meetings.startedAt));
    return { meetings: rows.map((r) => ({ ...r, startedAt: r.startedAt.toISOString() })) };
  });

  // Registered before /meetings/:id so "open-items" isn't read as an id.
  app.get("/meetings/open-items", async (): Promise<OpenMeetingItemsResponse> => {
    const [latest] = await app.db
      .select({ id: meetings.id, title: meetings.title, startedAt: meetings.startedAt })
      .from(meetings)
      .where(inArray(meetings.id, app.db.select({ id: meetingActionItems.meetingId }).from(meetingActionItems)))
      .orderBy(desc(meetings.startedAt))
      .limit(1);
    if (!latest) return { meeting: null, items: [] };
    const items = await app.db.query.meetingActionItems.findMany({
      where: and(eq(meetingActionItems.meetingId, latest.id), eq(meetingActionItems.done, false)),
      orderBy: (t, { asc }) => [asc(t.position)],
    });
    return {
      meeting: items.length ? { ...latest, startedAt: latest.startedAt.toISOString() } : null,
      items: items.map(itemToApi),
    };
  });

  app.get<{ Params: { id: string } }>("/meetings/:id", async (request) => toApi(await load(request.params.id)));

  app.post("/meetings", async (request, reply) => {
    const startedAt = new Date();
    const [row] = await app.db
      .insert(meetings)
      .values({ title: defaultTitle(startedAt), startedAt, createdBy: request.auth!.userId })
      .returning();
    return reply.status(201).send(await toApi(row!));
  });

  const bodyLimit = Math.ceil(VOICE_MAX_AUDIO_BYTES * 1.4);
  app.post<{ Params: { id: string } }>(
    "/meetings/:id/chunks",
    { bodyLimit },
    async (request): Promise<MeetingChunkResponse> => {
      const body = MeetingChunkRequest.parse(request.body);
      const row = await load(request.params.id);
      if (row.status !== "recording") throw new AppError("VALIDATION_ERROR", 409, "This meeting has already ended.");
      // A retry of a clip already heard (its reply got lost): nothing to add.
      if (body.seq <= row.lastChunkSeq) return { transcript: row.transcript };

      const text = await transcribe(
        app,
        opts.config,
        Buffer.from(body.audioBase64, "base64"),
        body.mimeType,
        transcriptTail(row.transcript, await memberNames()),
      );
      // The audio goes no further than this request: only its text is kept.
      // Guarded on the clip number and on the transcript it was built from: a racing
      // retry can't add it twice, and a clip that lands in between isn't overwritten.
      let current = row;
      for (let attempt = 0; attempt < 3; attempt++) {
        const [updated] = await app.db
          .update(meetings)
          .set({ transcript: appendClip(current.transcript, text, body.speaker), lastChunkSeq: body.seq, updatedAt: new Date() })
          .where(
            and(
              eq(meetings.id, row.id),
              lt(meetings.lastChunkSeq, body.seq),
              eq(meetings.status, "recording"),
              eq(meetings.transcript, current.transcript),
            ),
          )
          .returning({ transcript: meetings.transcript });
        if (updated) return updated;
        current = await load(row.id);
        if (current.lastChunkSeq >= body.seq || current.status !== "recording") break;
      }
      return { transcript: current.transcript };
    },
  );

  app.post<{ Params: { id: string } }>("/meetings/:id/finish", async (request) => {
    const body = FinishMeetingRequest.parse(request.body);
    const row = await load(request.params.id);
    if (row.status !== "recording") return toApi(row);
    const [ended] = await app.db
      .update(meetings)
      .set({ status: "summarizing", endedAt: new Date(), durationSeconds: body.durationSeconds, updatedAt: new Date() })
      .where(eq(meetings.id, row.id))
      .returning();
    void writeNotes(ended!);
    return toApi(ended!);
  });

  app.post<{ Params: { id: string } }>("/meetings/:id/summarize", async (request) =>
    toApi(await startNotes(await load(request.params.id))),
  );

  app.patch<{ Params: { id: string } }>("/meetings/:id", async (request) => {
    const body = UpdateMeetingRequest.parse(request.body);
    const row = await load(request.params.id);
    const [updated] = await app.db
      .update(meetings)
      .set({ title: body.title, updatedAt: new Date() })
      .where(eq(meetings.id, row.id))
      .returning();
    return toApi(updated!);
  });

  app.patch<{ Params: { id: string; itemId: string } }>(
    "/meetings/:id/action-items/:itemId",
    async (request): Promise<ApiActionItem> => {
      const body = UpdateMeetingActionItemRequest.parse(request.body);
      const [updated] = await app.db
        .update(meetingActionItems)
        .set({ done: body.done, doneAt: body.done ? new Date() : null })
        .where(and(eq(meetingActionItems.id, request.params.itemId), eq(meetingActionItems.meetingId, request.params.id)))
        .returning();
      if (!updated) throw notFound("Action item");
      return itemToApi(updated);
    },
  );

  app.delete<{ Params: { id: string } }>("/meetings/:id", async (request, reply) => {
    const deleted = await app.db.delete(meetings).where(eq(meetings.id, request.params.id)).returning({ id: meetings.id });
    if (deleted.length === 0) throw notFound("Meeting");
    return reply.status(204).send();
  });
}

/** "Meeting · Dec 16" until the AI (or someone) names it. */
export function defaultTitle(startedAt: Date): string {
  return `Meeting · ${startedAt.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}`;
}
