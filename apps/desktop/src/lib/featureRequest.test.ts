import { describe, expect, it } from "vitest";
import { draftFromChat, draftText } from "./featureRequest.js";

describe("feature request drafts", () => {
  it("starts a draft from the person's own words when the AI can't help", () => {
    const d = draftFromChat(
      [
        { role: "user", content: "Split bills by percent. We pay rent 60/40" },
        { role: "assistant", content: "Where?" },
        { role: "user", content: "Bills page" },
      ],
      "Avery",
    );
    expect(d).toEqual({
      title: "Split bills by percent",
      problem: "Split bills by percent. We pay rent 60/40\n\nBills page",
      behavior: "",
      where: "",
      priority: "medium",
      requester: "Avery",
    });
  });

  it("copies as readable text with blanks marked", () => {
    const text = draftText({ title: "T", problem: "P", behavior: "", where: "Bills", priority: "high", requester: "Mason" });
    expect(text).toBe(
      "Vault feature request: T\n\nProblem:\nP\n\nWhat it should do:\n—\n\nWhere in the app:\nBills\n\nPriority: high\n\nWho asked: Mason",
    );
  });
});
