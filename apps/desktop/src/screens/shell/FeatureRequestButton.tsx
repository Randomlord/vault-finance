import {
  ApiRequestError,
  FeatureRequestPriority,
  type FeatureRequestDraft,
  type FeatureRequestMessage,
} from "@vault/shared";
import { Button, Dialog, Field, Segmented, Spinner, Tag } from "@vault/ui";
import { useEffect, useRef, useState } from "react";
import { draftFromChat, draftText } from "../../lib/featureRequest.js";
import { APP_VERSION, useApp } from "../../state/store.js";

const GREETING = "What would you like Vault to do? A sentence or two is plenty.";
const PRIORITY_LABELS: Record<FeatureRequestPriority, string> = { low: "Nice to have", medium: "Would help", high: "Really need it" };

const errorText = (err: unknown) =>
  err instanceof ApiRequestError ? err.message : "Couldn't reach the server. Check your connection and try again.";

/**
 * Header button: a short AI interview turns an idea into a request, which the
 * person can edit and email to the household owner. State lives here, not in
 * the dialog, so closing it (or a failed send) never loses the draft.
 */
export function FeatureRequestButton() {
  const client = useApp((s) => s.client);
  const user = useApp((s) => s.user);
  const platform = useApp((s) => s.platform);
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<FeatureRequestMessage[]>([]);
  const [input, setInput] = useState("");
  const [draft, setDraft] = useState<FeatureRequestDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const requester = user?.displayName ?? "";

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight });
  }, [messages, busy]);

  const reset = () => {
    setMessages([]);
    setDraft(null);
    setProblem(null);
    setSentTo(null);
    setCopied(false);
  };

  const close = () => {
    setOpen(false);
    // A sent request is done; anything unsent stays for next time.
    if (sentTo) reset();
  };

  const say = async (text: string) => {
    const next = [...messages, { role: "user" as const, content: text }];
    setMessages(next);
    setBusy(true);
    setProblem(null);
    try {
      const res = await client.featureRequestChat({ messages: next });
      setMessages([...next, { role: "assistant", content: res.reply }]);
      if (res.draft) setDraft(res.draft);
    } catch (err) {
      // No AI: carry on by hand rather than lose what they wrote.
      setProblem(errorText(err));
      setDraft(draftFromChat(next, requester));
    } finally {
      setBusy(false);
    }
  };

  const send = async () => {
    if (!draft) return;
    setBusy(true);
    setProblem(null);
    try {
      const res = await client.sendFeatureRequest({
        draft,
        transcript: messages,
        appVersion: APP_VERSION,
        platform: platform.platformName,
      });
      setSentTo(res.sentTo);
    } catch (err) {
      setProblem(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const copy = () => {
    if (!draft) return;
    void navigator.clipboard
      .writeText(draftText(draft))
      .then(() => setCopied(true))
      .catch(() => setProblem("Couldn't copy. Select the text in the form and copy it yourself."));
  };

  const edit = <K extends keyof FeatureRequestDraft>(key: K, value: FeatureRequestDraft[K]) => {
    setDraft((d) => (d ? { ...d, [key]: value } : d));
    setCopied(false);
  };

  const actions = sentTo ? (
    <Button variant="primary" onClick={close}>
      Done
    </Button>
  ) : draft ? (
    <>
      <Button variant="ghost" onClick={copy}>
        {copied ? "Copied" : "Copy"}
      </Button>
      <Button variant="primary" onClick={() => void send()} disabled={busy || !draft.title.trim()}>
        {busy ? <Spinner label="Sending" /> : "Send"}
      </Button>
    </>
  ) : (
    <Button variant="ghost" onClick={() => setDraft(draftFromChat(messages, requester))} disabled={busy}>
      Skip to the form
    </Button>
  );

  return (
    <>
      <Button
        variant="ghost"
        icon="bulb"
        onClick={() => setOpen(true)}
        aria-label="Request a feature"
        title="Request a feature"
      />
      <Dialog open={open} title="Request a feature" onClose={close} actions={actions}>
        {sentTo ? (
          <p style={{ margin: 0 }}>Sent to {sentTo}. Thanks for the idea!</p>
        ) : draft ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
            <p style={{ margin: 0 }}>Check it over and change anything you like.</p>
            <Field label="Title" value={draft.title} maxLength={120} onChange={(e) => edit("title", e.target.value)} />
            <TextArea label="The problem" value={draft.problem} onChange={(v) => edit("problem", v)} />
            <TextArea label="What it should do" value={draft.behavior} onChange={(v) => edit("behavior", v)} />
            <Field label="Where in the app" value={draft.where} maxLength={500} onChange={(e) => edit("where", e.target.value)} />
            <div className="field">
              <span className="field-label">How much it matters</span>
              <Segmented
                aria-label="How much it matters"
                options={FeatureRequestPriority.options.map((p) => ({ value: p, label: PRIORITY_LABELS[p] }))}
                value={draft.priority}
                onChange={(v) => edit("priority", v)}
              />
            </div>
            <Field label="Who asked" value={draft.requester} maxLength={120} onChange={(e) => edit("requester", e.target.value)} />
            {problem && <Problem text={problem} />}
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-3)" }}>
            <div
              ref={scrollRef}
              style={{ maxHeight: "min(46vh, 360px)", overflow: "auto", display: "flex", flexDirection: "column", gap: 10 }}
            >
              <AiSays text={GREETING} />
              {messages.map((m, i) =>
                m.role === "user" ? (
                  <div
                    key={i}
                    style={{
                      alignSelf: "flex-end",
                      maxWidth: "85%",
                      background: "var(--color-accent-800)",
                      color: "var(--color-accent-100)",
                      padding: "8px 12px",
                      borderRadius: "16px 16px 4px 16px",
                      whiteSpace: "pre-line",
                    }}
                  >
                    {m.content}
                  </div>
                ) : (
                  <AiSays key={i} text={m.content} />
                ),
              )}
              {busy && <Spinner label="Thinking" />}
            </div>
            {problem && <Problem text={problem} />}
            <form
              style={{ display: "flex", gap: 8 }}
              onSubmit={(e) => {
                e.preventDefault();
                const text = input.trim();
                if (!text || busy) return;
                setInput("");
                void say(text);
              }}
            >
              <input
                className="input"
                style={{ flex: 1, minWidth: 0 }}
                placeholder="Your idea…"
                aria-label="Your idea"
                maxLength={4000}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                enterKeyHint="send"
              />
              <Button variant="primary" type="submit" disabled={busy || !input.trim()}>
                Send
              </Button>
            </form>
          </div>
        )}
      </Dialog>
    </>
  );
}

function AiSays({ text }: { text: string }) {
  return (
    <div style={{ alignSelf: "flex-start", maxWidth: "92%", display: "flex", flexDirection: "column", gap: 5 }}>
      <Tag variant="accent" style={{ alignSelf: "flex-start", fontSize: "var(--text-3xs)" }}>
        ✦ AI
      </Tag>
      <div style={{ whiteSpace: "pre-line", color: "var(--content-primary)" }}>{text}</div>
    </div>
  );
}

function Problem({ text }: { text: string }) {
  return (
    <div role="alert" className="field-error" style={{ fontSize: "var(--text-sm)" }}>
      {text}
    </div>
  );
}

function TextArea({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const id = `fr-${label.replace(/\W+/g, "-").toLowerCase()}`;
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <textarea id={id} className="input" rows={3} maxLength={4000} value={value} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}
