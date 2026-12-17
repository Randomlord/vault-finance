import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import EmbeddedPostgres from "embedded-postgres";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildTestApp as buildApp } from "./helpers/test-app.js";
import { loadConfig } from "../src/config.js";
import { aiSettings } from "../src/db/schema.js";

// The AI provider answers from a script, so the interview is deterministic.
const ai = vi.hoisted(() => ({ replies: [] as string[], fail: false, seen: [] as unknown[] }));
vi.mock("../src/modules/ai/providers/index.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/modules/ai/providers/index.js")>();
  return {
    ...real,
    getProvider: () => ({
      listModels: async () => [],
      generateText: async () => "",
      streamChat: async (_c: unknown, messages: unknown, onToken: (t: string) => void) => {
        ai.seen.push(messages);
        if (ai.fail) throw new Error("connect ECONNREFUSED");
        onToken(ai.replies.shift() ?? "");
      },
    }),
  };
});

// Stand in for the mail provider; everything up to the network call is real.
const smtp = vi.hoisted(() => ({
  options: [] as Array<Record<string, unknown>>,
  mails: [] as Array<Record<string, unknown>>,
  verifyError: null as Error | null,
  sendError: null as Error | null,
}));
vi.mock("nodemailer", () => ({
  default: {
    createTransport: (options: Record<string, unknown>) => {
      smtp.options.push(options);
      return {
        verify: async () => {
          if (smtp.verifyError) throw smtp.verifyError;
          return true;
        },
        sendMail: async (mail: Record<string, unknown>) => {
          if (smtp.sendError) throw smtp.sendError;
          smtp.mails.push(mail);
        },
      };
    },
  },
}));

/** "Request a feature": AI interview, then an email to the owner. */
describe("feature requests", () => {
  const PG_PORT = 55640;
  let pg: EmbeddedPostgres;
  let app: FastifyInstance;
  let dataDir: string;
  let pgDir: string;
  let ownerAuth: { authorization: string };

  const asOwner = (method: string, url: string, payload?: unknown) =>
    app.inject({ method: method as "GET", url, headers: ownerAuth, payload });
  const draft = {
    title: "Split bills",
    problem: "We pay rent 60/40",
    behavior: "Split a bill by percent",
    where: "Bills",
    priority: "high",
    requester: "Pat Owner",
  };
  const send = () =>
    asOwner("POST", "/api/v1/feature-requests", {
      draft,
      transcript: [{ role: "user", content: "split bills please" }],
      appVersion: "0.2.3",
      platform: "ios",
    });

  beforeAll(async () => {
    dataDir = mkdtempSync(path.join(tmpdir(), "vault-fr-data-"));
    pgDir = mkdtempSync(path.join(tmpdir(), "vault-fr-pg-"));
    pg = new EmbeddedPostgres({
      databaseDir: pgDir,
      user: "vault",
      password: "vault",
      port: PG_PORT,
      persistent: false,
    });
    await pg.initialise();
    await pg.start();
    await pg.createDatabase("vault");

    app = await buildApp({
      config: loadConfig({
        DATABASE_URL: `postgres://vault:vault@localhost:${PG_PORT}/vault`,
        VAULT_TLS: "off",
        VAULT_DATA_DIR: dataDir,
        LOG_LEVEL: "fatal",
        UPDATE_CHECK_ENABLED: "false",
      } as NodeJS.ProcessEnv),
    });

    await app.inject({
      method: "POST",
      url: "/api/v1/setup/complete",
      payload: {
        ownerEmail: "owner@vault.test",
        ownerPassword: "correct-horse-battery",
        ownerDisplayName: "Pat Owner",
      },
    });
    const login = await app.inject({
      method: "POST",
      url: "/api/v1/auth/login",
      payload: {
        email: "owner@vault.test",
        password: "correct-horse-battery",
        deviceName: "test",
        platform: "linux",
      },
    });
    ownerAuth = { authorization: `Bearer ${login.json().accessToken}` };
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await pg?.stop();
    rmSync(dataDir, { recursive: true, force: true });
    rmSync(pgDir, { recursive: true, force: true });
  });

  beforeEach(() => {
    smtp.mails.length = 0;
    smtp.sendError = null;
    ai.replies = [];
    ai.fail = false;
    ai.seen = [];
  });

  it("needs a signed-in person", async () => {
    const res = await app.inject({ method: "POST", url: "/api/v1/feature-requests", payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it("says the AI is off rather than failing silently", async () => {
    const res = await asOwner("POST", "/api/v1/feature-requests/chat", {
      messages: [{ role: "user", content: "split bills" }],
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("AI_DISABLED");
  });

  it("asks a follow-up, then returns an editable draft", async () => {
    await app.db.update(aiSettings).set({ enabled: true });

    ai.replies = ["Which screen would this go on?"];
    const q = await asOwner("POST", "/api/v1/feature-requests/chat", {
      messages: [{ role: "user", content: "split bills" }],
    });
    expect(q.json()).toEqual({ reply: "Which screen would this go on?", draft: null });

    ai.replies = ['{"title":"Split bills","problem":"Rent is 60/40","behavior":"Split by %","where":"Bills","priority":"low"}'];
    const d = await asOwner("POST", "/api/v1/feature-requests/chat", {
      messages: [
        { role: "user", content: "split bills" },
        { role: "assistant", content: "Which screen would this go on?" },
        { role: "user", content: "Bills" },
      ],
    });
    expect(d.json().draft).toMatchObject({ title: "Split bills", priority: "low", requester: "Pat Owner" });
  });

  it("an unreachable AI is a clean 503", async () => {
    ai.fail = true;
    const res = await asOwner("POST", "/api/v1/feature-requests/chat", {
      messages: [{ role: "user", content: "split bills" }],
    });
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("AI_UNAVAILABLE");
  });

  it("with no email set up, says so and sends nothing", async () => {
    const res = await send();
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe("EMAIL_UNAVAILABLE");
    expect(res.json().error.message).toContain("Copy it");
    expect(smtp.mails).toHaveLength(0);
  });

  it("emails the owner's account address through the connected mailbox", async () => {
    const connect = await asOwner("POST", "/api/v1/members/email", {
      email: "pat@gmail.com",
      password: "abcd efgh ijkl mnop",
    });
    expect(connect.statusCode).toBe(200);

    const res = await send();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ sentTo: "owner@vault.test" });
    expect(smtp.mails).toHaveLength(1);
    const mail = smtp.mails[0]!;
    expect(mail.to).toBe("owner@vault.test");
    expect(mail.subject).toBe("Vault feature request: Split bills");
    expect(mail.text).toContain("Pat Owner (owner@vault.test) from Vault Finance 0.2.3 on ios");
    expect(mail.text).toContain("Them: split bills please");
  });

  it("a refused send is reported, not claimed as sent", async () => {
    smtp.sendError = Object.assign(new Error("x"), { code: "EENVELOPE" });
    const res = await send();
    expect(res.statusCode).toBe(502);
    expect(res.json().error.message).toContain("wasn't sent");
  });

  it("is rate limited per person", async () => {
    // Earlier tests used 3 of the 5 sends allowed per hour.
    await send();
    await send();
    const res = await send();
    expect(res.statusCode).toBe(429);
  });
});
