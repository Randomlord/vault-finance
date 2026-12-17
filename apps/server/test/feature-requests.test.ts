import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { featureRequest } from "../src/lib/email-templates.js";
import {
  MAX_FOLLOW_UPS,
  fallbackDraft,
  interviewMessages,
  mustFinish,
  parseDraft,
} from "../src/modules/featureRequests/service.js";

const say = (content: string) => ({ role: "user" as const, content });
const ask = (content: string) => ({ role: "assistant" as const, content });

describe("feature request interview", () => {
  it("lets the AI ask follow-ups, then tells it to write the draft", () => {
    const convo = [say("I want split bills")];
    for (let i = 0; i < MAX_FOLLOW_UPS; i++) {
      expect(mustFinish(convo)).toBe(false);
      convo.push(ask("Where?"), say("Bills page"));
    }
    expect(mustFinish(convo)).toBe(true);
    const sent = interviewMessages(convo);
    // One leading system message only: some local chat templates reject others.
    expect(sent.filter((m) => m.role === "system")).toHaveLength(1);
    expect(sent[0]!.content).toContain("Write the request now");
    expect(interviewMessages([say("hi")])[0]!.content).not.toContain("Write the request now");
  });

  it("reads a draft wrapped in a code fence and fills in who asked", () => {
    const reply =
      'Sure!\n```json\n{"title":"Split bills","problem":"We pay rent 60/40","behavior":"Split a bill by %","where":"Bills","priority":"High"}\n```';
    expect(parseDraft(reply, "Avery")).toEqual({
      title: "Split bills",
      problem: "We pay rent 60/40",
      behavior: "Split a bill by %",
      where: "Bills",
      priority: "high",
      requester: "Avery",
    });
  });

  it("treats a question or broken JSON as no draft, and defaults an odd priority", () => {
    expect(parseDraft("Which screen would this be on?", "A")).toBeNull();
    expect(parseDraft('{"title": "x", ', "A")).toBeNull();
    expect(parseDraft('{"problem": "no title"}', "A")).toBeNull();
    expect(parseDraft('{"title":"T","priority":"urgent!!"}', "A")?.priority).toBe("medium");
  });

  it("falls back to the person's own words", () => {
    const d = fallbackDraft([say("Dark mode for reports. Please"), ask("Why?"), say("Eyes hurt")], "Mason");
    expect(d.title).toBe("Dark mode for reports");
    expect(d.problem).toBe("Dark mode for reports. Please\n\nEyes hurt");
    expect(d.requester).toBe("Mason");
  });
});

describe("feature request email", () => {
  const mail = featureRequest({
    draft: {
      title: "Split <bills>",
      problem: "Line one\nline two",
      behavior: "",
      where: "Bills",
      priority: "high",
      requester: "Avery",
    },
    accountName: "Avery",
    accountEmail: "avery@home.test",
    appVersion: "0.2.3",
    platform: "ios",
    transcript: [say("split bills"), ask("Where?")],
  });

  it("has the subject, details and transcript in both parts, escaped in HTML", () => {
    expect(mail.subject).toBe("Vault feature request: Split <bills>");
    expect(mail.text).toContain("Who asked:\nAvery");
    expect(mail.text).toContain("Vault Finance 0.2.3 on ios");
    expect(mail.text.indexOf("── Chat ──")).toBeGreaterThan(mail.text.indexOf("Priority"));
    expect(mail.text).toContain("Them: split bills\n\nAI: Where?");
    expect(mail.html).toContain("Split &lt;bills&gt;");
    expect(mail.html).not.toContain("<bills>");
    expect(mail.html).toContain("Line one<br>line two");
  });
});

describe("FEATURE_REQUEST_EMAIL", () => {
  const base = { DATABASE_URL: "postgres://x/y", VAULT_TLS: "off" };
  it("is optional and overrides the recipient when set", () => {
    expect(loadConfig(base as NodeJS.ProcessEnv).mail.featureRequestEmail).toBeUndefined();
    expect(loadConfig({ ...base, FEATURE_REQUEST_EMAIL: "" } as NodeJS.ProcessEnv).mail.featureRequestEmail).toBeUndefined();
    expect(
      loadConfig({ ...base, FEATURE_REQUEST_EMAIL: "dev@home.test" } as NodeJS.ProcessEnv).mail.featureRequestEmail,
    ).toBe("dev@home.test");
  });
});
