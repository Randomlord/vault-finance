import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildTestApp as buildApp } from "./helpers/test-app.js";
import { loadConfig } from "../src/config.js";
import { mergeMechanically, normalizeOwner, parseNotes, splitTranscript } from "../src/modules/meetings/notes.js";
import { transcriptTail } from "../src/modules/meetings/routes.js";

/**
 * Finance meetings: clips are transcribed as they arrive (with the tail of
 * the transcript as the speech-to-text prompt), then the AI writes notes as
 * JSON that is validated, retried once, and saved with tickable action items.
 */

const PG_PORT = 55640;
const AI_PORT = 55641;

let pg: EmbeddedPostgres;
let app: FastifyInstance;
let server: Server;
let dataDir: string;
let pgDir: string;
let owner: { authorization: string };
let member: { authorization: string };

/** Scripted AI replies: speech-to-text texts and chat replies, in order. */
let heard: string[] = [];
let replies: string[] = [];
const sttPrompts: string[] = [];
const chats: Array<Array<{ role: string; content: string }>> = [];
let sttFails = 0;

function mockAiServer() {
  return createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (req.url === "/v1/audio/transcriptions") {
        if (sttFails > 0) {
          sttFails--;
          return res.writeHead(500).end("busy");
        }
        sttPrompts.push(/name="prompt"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? "");
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(JSON.stringify({ text: heard.shift() ?? "" }));
      }
      if (req.url === "/v1/chat/completions") {
        chats.push((JSON.parse(body) as { messages: Array<{ role: string; content: string }> }).messages);
        const content = replies.shift() ?? "{}";
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", created: 0, model: "m", choices: [{ index: 0, delta: { content }, finish_reason: null }] })}\n\n`);
        return res.end("data: [DONE]\n\n");
      }
      res.writeHead(404).end();
    });
  });
}

const call = async (as: { authorization: string }, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1${url}`, headers: as, ...(payload ? { payload: payload as object } : {}) });

const api = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: unknown, as = owner) => {
  const res = await call(as, method, url, payload);
  expect(res.statusCode, res.payload).toBeLessThan(300);
  return res.statusCode === 204 ? undefined : res.json();
};

/** Wait for the background note-writing to finish. */
async function settled(id: string) {
  for (let i = 0; i < 100; i++) {
    const m = await api("GET", `/meetings/${id}`);
    if (m.status !== "summarizing") return m;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("notes never finished");
}

const clip = (seq: number) => ({ seq, mimeType: "audio/webm", audioBase64: Buffer.from(`clip-${seq}`).toString("base64") });

const notes = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    title: "December budget check-in",
    summary: "Went over groceries and the trip fund.",
    decisions: ["Cut dining out to $300"],
    actionItems: [
      { text: "Move $200 to the trip fund", owner: "alex", due: "2026-12-20" },
      { text: "Cancel the gym", owner: "both of us", due: null },
      { text: "Call the bank", owner: "Someone", due: "next week" },
    ],
    notes: "## Groceries\nOver by $40.",
    followUps: ["Check the trip fund"],
    ...over,
  });

beforeAll(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), "vault-meet-data-"));
  pgDir = mkdtempSync(path.join(tmpdir(), "vault-meet-pg-"));
  server = mockAiServer();
  await new Promise<void>((r) => server.listen(AI_PORT, "127.0.0.1", () => r()));
  pg = new EmbeddedPostgres({ databaseDir: pgDir, user: "vault", password: "vault", port: PG_PORT, persistent: false });
  await pg.initialise();
  await pg.start();
  await pg.createDatabase("vault");
  app = await buildApp({
    config: loadConfig({
      DATABASE_URL: `postgres://vault:vault@localhost:${PG_PORT}/vault`,
      VAULT_TLS: "off",
      VAULT_DATA_DIR: dataDir,
      LOG_LEVEL: "error",
    } as NodeJS.ProcessEnv),
  });
  await app.inject({
    method: "POST",
    url: "/api/v1/setup/complete",
    payload: { ownerEmail: "alex@lakeside.home", ownerPassword: "correct-horse-battery", ownerDisplayName: "Alex Lake" },
  });
  const login = async (email: string, password: string) =>
    (
      await app.inject({
        method: "POST",
        url: "/api/v1/auth/login",
        payload: { email, password, deviceName: "Test", platform: "linux" },
      })
    ).json().accessToken as string;
  owner = { authorization: `Bearer ${await login("alex@lakeside.home", "correct-horse-battery")}` };

  const invite = await api("POST", "/members/invite", { displayName: "Robin Lake", email: "robin@lakeside.home" });
  const token = new URL(invite.inviteUrl as string, "http://vault.local").searchParams.get("token")!;
  await app.inject({ method: "POST", url: `/api/v1/members/invite/${encodeURIComponent(token)}/accept`, payload: { password: "robin-strong-password" } });
  member = { authorization: `Bearer ${await login("robin@lakeside.home", "robin-strong-password")}` };

  await api("POST", "/ai/settings", { enabled: true, provider: "local_openai", model: "m", baseUrl: `http://127.0.0.1:${AI_PORT}/v1` });
  await api("POST", "/goals", { name: "Trip fund", targetCents: 300_000, color: "#336699" });
});

afterAll(async () => {
  await app?.close();
  await pg?.stop();
  await new Promise((r) => server.close(r));
  rmSync(dataDir, { recursive: true, force: true });
  rmSync(pgDir, { recursive: true, force: true });
});

describe("meetings", () => {
  it("labels who was talking when it was marked, and keeps labels out of speech-to-text", async () => {
    const m = await api("POST", "/meetings", {});
    expect(m.people).toEqual(["Alex", "Robin"]);
    heard = ["Groceries were high.", "Let's cut takeout.", "Agreed."];
    sttPrompts.length = 0;
    await api("POST", `/meetings/${m.id}/chunks`, { ...clip(0), speaker: "Alex" });
    await api("POST", `/meetings/${m.id}/chunks`, { ...clip(1), speaker: "Robin" });
    const last = await api("POST", `/meetings/${m.id}/chunks`, { ...clip(2), speaker: "Robin" });
    expect(last.transcript).toBe("[Alex] Groceries were high.\n\n[Robin] Let's cut takeout. Agreed.");
    expect(sttPrompts[2]).toBe("Alex, Robin. Groceries were high. Let's cut takeout.");
    await api("POST", `/meetings/${m.id}/finish`, { durationSeconds: 30 });
    sttPrompts.length = 0;
  });

  it("transcribes clips as they come, writes notes, and lets the household tick items off", async () => {
    const started = await api("POST", "/meetings", {}, member);
    expect(started).toMatchObject({ status: "recording", transcript: "", createdByName: "Robin Lake" });

    heard = ["We spent too much on groceries.", "Alex will move two hundred to the trip fund."];
    expect((await api("POST", `/meetings/${started.id}/chunks`, clip(0))).transcript).toBe("We spent too much on groceries.");
    // A retried clip whose reply was lost isn't transcribed or added again.
    expect((await api("POST", `/meetings/${started.id}/chunks`, clip(0))).transcript).toBe("We spent too much on groceries.");
    const second = await api("POST", `/meetings/${started.id}/chunks`, clip(1));
    expect(second.transcript).toBe("We spent too much on groceries. Alex will move two hundred to the trip fund.");
    // Names and the words just heard carry over into the next clip's recognition.
    expect(sttPrompts).toEqual(["Alex, Robin", "Alex, Robin. We spent too much on groceries."]);

    // The first reply isn't JSON: the server asks once more, with the problem.
    replies = ["Sure! Here are your notes.", notes()];
    chats.length = 0;
    const finishing = await api("POST", `/meetings/${started.id}/finish`, { durationSeconds: 754 });
    expect(finishing.status).toBe("summarizing");
    const done = await settled(started.id);
    expect(done).toMatchObject({
      status: "ready",
      title: "December budget check-in",
      durationSeconds: 754,
      summary: "Went over groceries and the trip fund.",
      decisions: ["Cut dining out to $300"],
      followUps: ["Check the trip fund"],
      notes: "## Groceries\nOver by $40.",
    });
    // Owners land on household members or "Both"; a bad date is dropped.
    expect(done.actionItems.map((a: { owner: string | null; due: string | null }) => [a.owner, a.due])).toEqual([
      ["Alex", "2026-12-20"],
      ["Both", null],
      [null, null],
    ]);
    expect(chats).toHaveLength(2);
    expect(chats[1]!.at(-1)!.content).toMatch(/wasn't valid/);
    // The AI knows the household's real plans.
    expect(chats[0]![0]!.content).toContain("Trip fund");
    expect(chats[0]![0]!.content).toContain('"Alex", "Robin", "Both", null');

    // Clips after the meeting ended are refused.
    expect((await call(owner, "POST", `/meetings/${started.id}/chunks`, clip(2))).statusCode).toBe(409);

    // Either member ticks items off; the next meeting starts with what's still open.
    const [first] = done.actionItems;
    expect((await api("PATCH", `/meetings/${started.id}/action-items/${first.id}`, { done: true })).done).toBe(true);
    const open = await api("GET", "/meetings/open-items", undefined, member);
    expect(open.meeting.id).toBe(started.id);
    expect(open.items.map((i: { text: string }) => i.text)).toEqual(["Cancel the gym", "Call the bank"]);

    const list = await api("GET", "/meetings", undefined, member);
    expect(list.meetings[0]).toMatchObject({ id: started.id, actionCount: 3, openActionCount: 2, createdByName: "Robin Lake" });
  });

  it("regenerates notes, keeping a typed title and ticked items, and records failures", async () => {
    const m = await api("POST", "/meetings", {});
    heard = ["Cancel the gym."];
    await api("POST", `/meetings/${m.id}/chunks`, clip(0));
    replies = [notes()];
    await api("POST", `/meetings/${m.id}/finish`, { durationSeconds: 30 });
    const first = await settled(m.id);
    await api("PATCH", `/meetings/${m.id}`, { title: "Our gym talk" });
    const gym = first.actionItems.find((a: { text: string }) => a.text === "Cancel the gym");
    await api("PATCH", `/meetings/${m.id}/action-items/${gym.id}`, { done: true });

    replies = [notes({ title: "Something else" })];
    await api("POST", `/meetings/${m.id}/summarize`, {});
    const again = await settled(m.id);
    expect(again.title).toBe("Our gym talk");
    expect(again.actionItems.find((a: { text: string }) => a.text === "Cancel the gym").done).toBe(true);

    // Two bad replies in a row: the meeting says so and can be regenerated.
    replies = ["nope", "still nope"];
    await api("POST", `/meetings/${m.id}/summarize`, {});
    const failed = await settled(m.id);
    expect(failed.status).toBe("failed");
    expect(failed.summaryError).toMatch(/regenerat/i);

    await api("DELETE", `/meetings/${m.id}`);
    expect((await call(owner, "GET", `/meetings/${m.id}`)).statusCode).toBe(404);
  });

  it("passes a speech-to-text failure back so the app can retry the clip", async () => {
    const m = await api("POST", "/meetings", {});
    sttFails = 1;
    expect((await call(owner, "POST", `/meetings/${m.id}/chunks`, clip(0))).statusCode).toBe(503);
    heard = ["Second try worked."];
    expect((await api("POST", `/meetings/${m.id}/chunks`, clip(0))).transcript).toBe("Second try worked.");
  });

  it("notes a long meeting part by part, then merges", async () => {
    const m = await api("POST", "/meetings", {});
    heard = ["Groceries were high. ".repeat(700)];
    await api("POST", `/meetings/${m.id}/chunks`, clip(0));
    chats.length = 0;
    replies = [notes({ title: "Part one" }), notes({ title: "Part two" }), notes({ title: "Merged" })];
    await api("POST", `/meetings/${m.id}/finish`, { durationSeconds: 3600 });
    expect((await settled(m.id)).title).toBe("Merged");
    expect(chats).toHaveLength(3);
    expect(chats[0]!.at(-1)!.content).toMatch(/^TRANSCRIPT \(part 1 of 2\)/);
    expect(chats[2]!.at(-1)!.content).toContain("Part two");
  });
});

describe("meeting notes helpers", () => {
  it("splits at sentence ends and keeps every word", () => {
    const text = "One two three. Four five six. Seven eight nine.";
    const parts = splitTranscript(text, 20);
    expect(parts.every((p) => p.length <= 20)).toBe(true);
    expect(parts.join(" ")).toBe(text);
    expect(parts[0]).toBe("One two three.");
  });

  it("finds the JSON in a chatty, fenced reply", () => {
    expect(parseNotes("Here you go:\n```json\n" + notes() + "\n```").title).toBe("December budget check-in");
    expect(() => parseNotes('{"summary": "no title"}')).toThrow();
  });

  it("maps owners onto household members", () => {
    expect(normalizeOwner("ROBIN", ["Alex", "Robin"])).toBe("Robin");
    expect(normalizeOwner("Robin Lake", ["Alex", "Robin"])).toBe("Robin");
    expect(normalizeOwner("we", ["Alex"])).toBe("Both");
    expect(normalizeOwner("the bank", ["Alex"])).toBeNull();
  });

  it("joins part notes when merging fails", () => {
    const a = parseNotes(notes({ title: "A", decisions: ["x"] }));
    const b = parseNotes(notes({ title: "B", decisions: ["y"] }));
    expect(mergeMechanically([a, b])).toMatchObject({ title: "A", decisions: ["x", "y"] });
  });

  it("prompts speech-to-text with names and the last words heard", () => {
    expect(transcriptTail("", ["Alex"])).toBe("Alex");
    const tail = transcriptTail("word ".repeat(300).trim(), []);
    expect(tail.length).toBeLessThanOrEqual(600);
    expect(tail.startsWith("word")).toBe(true);
  });
});
