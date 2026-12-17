import type { FeatureRequestDraft, FeatureRequestMessage } from "@vault/shared";

/** A draft started from the person's own words, for when the AI can't help. */
export function draftFromChat(messages: FeatureRequestMessage[], requester: string): FeatureRequestDraft {
  const said = messages.filter((m) => m.role === "user").map((m) => m.content.trim());
  return {
    title: (said[0] ?? "").split(/[.!?\n]/)[0]!.trim().slice(0, 80),
    problem: said.join("\n\n"),
    behavior: "",
    where: "",
    priority: "medium",
    requester,
  };
}

/** The request as plain text, for copying when it can't be emailed. */
export function draftText(draft: FeatureRequestDraft): string {
  return [
    `Vault feature request: ${draft.title}`,
    `Problem:\n${draft.problem || "—"}`,
    `What it should do:\n${draft.behavior || "—"}`,
    `Where in the app:\n${draft.where || "—"}`,
    `Priority: ${draft.priority}`,
    `Who asked: ${draft.requester || "—"}`,
  ].join("\n\n");
}
