import { stripAssistantBlocks } from "@vault/shared";
import { Icon } from "@vault/ui";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { ActionCard } from "../screens/shell/ChatView.js";
import { useChat } from "../state/chat.js";
import { resumeAudio, voiceLevels } from "./audio.js";
import { createVoiceController } from "./session.js";
import { useVoicePrefs } from "./speech.js";
import type { VoiceView } from "./ui/contract.js";
import { NAME } from "./ui/labels.js";
import { VoiceStage } from "./ui/VoiceStage.js";
import styles from "./ui/voice.module.css";

/** A press shorter than this is a tap: it starts a conversation instead of a one-off question. */
const HOLD_MS = 350;
const NOTE_MS = 3500;

/** The voice orb, small: a dotted rim around a fainter dotted inside (Life Hub's button icon). */
function OrbIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width={22}
      height={22}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10" strokeWidth="2.4" strokeDasharray="0.1 3.04" />
      <circle cx="12" cy="12" r="6.6" strokeWidth="1.7" strokeDasharray="0.1 3.35" opacity="0.7" />
      <circle cx="12" cy="12" r="3.1" strokeWidth="1.4" strokeDasharray="0.1 3.15" opacity="0.5" />
    </svg>
  );
}

/** The assistant's chat, as the voice conversation's brain. */
async function askAssistant(text: string, fresh: boolean): Promise<string> {
  const chat = useChat.getState();
  if (chat.busy) throw new Error("The assistant is still answering in the chat. Try again when it's done.");
  // Each voice conversation is its own chat, kept in the chat list like Life Hub's.
  if (fresh) chat.newChat();
  await chat.send(text);
  const { error, messages } = useChat.getState();
  const last = messages.at(-1);
  if (error || last?.role !== "assistant") throw new Error(error ?? "No answer came back.");
  return stripAssistantBlocks(last.text);
}

/**
 * Pewter, Life Hub's voice assistant, talking to Vault's assistant. Voice, two ways:
 * - hold the button (or ⌘⇧Space / Ctrl+Shift+Space): one question, one spoken answer
 * - tap it: a conversation. It listens, notices when you stop, answers out loud
 *   and listens again, until you say "stop" / "that's all", tap End, or go quiet.
 *   Tapping the mic while it talks interrupts it.
 * Changes it proposes wait for approval, as in the chat.
 * The engine is session.ts, the screen is ui/VoiceStage.
 */
export function VoiceFab() {
  const [note, setNote] = useState("");
  const [voice] = useState(() =>
    createVoiceController({
      ask: askAssistant,
      cancelAsk: () => useChat.getState().stop(),
      errorText: (e) => (e instanceof Error ? e.message : "Something went wrong."),
      notify: setNote,
      speech: () => {
        const p = useVoicePrefs.getState();
        return { on: p.speakReplies, voice: p.voice };
      },
    }),
  );
  const v = useStore(voice.store);
  const { phase, talking } = v;
  const messages = useChat((s) => s.messages);
  const decide = useChat((s) => s.decide);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tapPending = useRef(false);
  /** The click came from a press, not from Enter or Space on the focused button. */
  const pointer = useRef(false);
  const holding = useRef(false);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(""), NOTE_MS);
    return () => clearTimeout(t);
  }, [note]);

  // Button: hold = one question; tap = start a conversation.
  const pressStart = () => {
    pointer.current = true;
    void resumeAudio();
    if (phase !== "idle" || talking) return;
    // The mic opens only once the press counts as a hold, so a tap never touches it.
    tapPending.current = true;
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      tapPending.current = false;
      holding.current = true;
      void voice.listen();
    }, HOLD_MS);
  };
  const pressEnd = () => {
    if (holdTimer.current) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
    if (holding.current) {
      holding.current = false;
      void voice.finish();
      return;
    }
    // A tap on an idle button: `click` opens the voice screen. Opening it here would put
    // its End button under the finger, and the click that follows would close it.
    if (tapPending.current) return;
    if (phase === "speaking" || phase === "listening") voice.mic();
  };

  const click = () => {
    const tapped = pointer.current ? tapPending.current : phase === "idle" && !talking;
    pointer.current = false;
    tapPending.current = false;
    if (!tapped) return;
    setNote("");
    voice.converse();
  };

  // Keyboard: hold ⌘⇧Space / Ctrl+Shift+Space for one question.
  useEffect(() => {
    const typing = (t: EventTarget | null) =>
      t instanceof HTMLElement && (t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName));
    const down = (e: KeyboardEvent) => {
      if (e.repeat || typing(e.target) || voice.store.getState().talking) return;
      if (e.code === "Space" && e.shiftKey && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        void resumeAudio();
        holding.current = true;
        void voice.listen();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === "Space" && holding.current && !voice.store.getState().talking) {
        holding.current = false;
        void voice.finish();
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, [voice]);

  // Stop everything if the component goes away mid-conversation.
  useEffect(
    () => () => {
      if (holdTimer.current) clearTimeout(holdTimer.current);
      voice.dispose();
    },
    [voice],
  );

  const label =
    phase === "listening"
      ? "Listening"
      : phase === "transcribing"
        ? "Writing it down"
        : phase === "thinking"
          ? "Thinking"
          : phase === "speaking"
            ? "Speaking"
            : NAME;

  // This voice conversation's chat: shown once it has asked something.
  const mine = v.started || phase === "thinking" ? messages : [];
  const turns = mine
    .map((m, i) => ({
      id: String(i),
      role: m.role,
      text: m.role === "assistant" ? stripAssistantBlocks(m.text) : m.text,
    }))
    .filter((t) => t.text)
    .slice(-6);
  const pending = mine.flatMap((m) => m.actions ?? []).filter((a) => a.status === "pending");

  const view: VoiceView = {
    // Any voice activity shows the screen, a held question included; the answer stays up until closed.
    open: talking || v.problem !== null || phase !== "idle" || v.started,
    phase,
    heard: v.heard,
    recordingSince: v.recordingSince,
    sttLabel: v.sttLabel,
    turns,
    problem: v.problem,
    levels: voiceLevels,
  };
  const busy = phase !== "idle" || talking;

  return (
    <>
      <button
        type="button"
        className={`${styles.fab} glass`}
        data-active={busy || undefined}
        aria-label={label}
        aria-description="Tap to talk, hold to ask one question"
        title={`${label} · tap to talk, hold to ask (Ctrl+Shift+Space)`}
        onClick={click}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          pressStart();
        }}
        onPointerUp={pressEnd}
        onPointerCancel={pressEnd}
        onContextMenu={(e) => e.preventDefault()}
      >
        {phase === "speaking" ? (
          <Icon name="stop" size={22} />
        ) : phase === "idle" ? (
          <OrbIcon />
        ) : (
          <Icon name="mic" size={22} />
        )}
      </button>
      <span className={styles.srOnly} role="status" aria-live="polite">
        {phase === "idle" ? note : label}
      </span>
      {note && phase === "idle" && (
        <p className={styles.fabNote} aria-hidden="true">
          {note}
        </p>
      )}
      <VoiceStage view={view} actions={{ mic: voice.mic, end: () => voice.end() }}>
        {pending.length > 0 && (
          <div className={styles.approvals} data-scrolls="true">
            {pending.map((a) => (
              <ActionCard key={a.id} action={a} onDecide={(approve) => void decide(a, approve)} />
            ))}
          </div>
        )}
      </VoiceStage>
    </>
  );
}
