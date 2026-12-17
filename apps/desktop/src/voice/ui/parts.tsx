/** The pieces both layouts share. */
import { Icon } from "@vault/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { VoiceActions, VoiceLevels, VoicePhase, VoiceProblem, VoiceView } from "./contract.js";
import { CHIP, formatElapsed, micLabel, plainText, type Tone } from "./labels.js";
import { BINS } from "./orb/geometry.js";
import styles from "./voice.module.css";

export function Chip() {
  return (
    <p className={styles.chip}>
      <span className={styles.chipDot} data-tone="pewter" aria-hidden="true" />
      {CHIP}
    </p>
  );
}

export function Recording({ since, stt }: { since: number; stt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [since]);
  return (
    <p className={styles.recording}>
      <span className={styles.recDot} aria-hidden="true" />
      Recording · {formatElapsed(now - since)} · {stt}
    </p>
  );
}

export function Problem({ problem }: { problem: VoiceProblem }) {
  return (
    <div className={styles.problem} role="alert">
      <p className={styles.problemTitle}>{problem.title}</p>
      {problem.detail && <p className={styles.problemDetail}>{problem.detail}</p>}
      {problem.retry && (
        <button type="button" className={styles.retry} onClick={problem.retry}>
          <Icon name="refresh" size={16} />
          Retry
        </button>
      )}
    </div>
  );
}

export function MicButton({ phase, actions }: { phase: VoicePhase; actions: VoiceActions }) {
  const icon = phase === "listening" ? "arrowUp" : phase === "speaking" ? "stop" : "mic";
  return (
    <button
      type="button"
      className={styles.round}
      onClick={() => actions.mic()}
      aria-label={micLabel(phase)}
      title={micLabel(phase)}
    >
      <Icon name={icon} size={24} />
    </button>
  );
}

export function EndButton({ actions }: { actions: VoiceActions }) {
  return (
    <button
      type="button"
      className={`${styles.round} ${styles.end}`}
      onClick={() => actions.end()}
      aria-label="End voice"
      title="End voice (Esc)"
    >
      <Icon name="close" size={24} />
    </button>
  );
}

/** The conversation, newest at the bottom, with what you're saying right now. */
export function Transcript({ view }: { view: VoiceView }) {
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const saying = view.phase === "listening" || view.phase === "transcribing" ? view.heard : "";
  useLayoutEffect(() => {
    const el = log.current;
    if (!el) return;
    // Lets the phone view tell a scroll from a swipe.
    el.dataset.scrolls = String(el.scrollHeight > el.clientHeight + 1);
    if (pinned.current) el.scrollTop = el.scrollHeight;
  });
  return (
    <div
      ref={log}
      className={styles.log}
      role="log"
      aria-label="Conversation"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      <div className={styles.turns}>
        {view.turns.length === 0 && !saying && <p className={styles.empty}>Nothing said yet</p>}
        {view.turns.map((turn) => (
          <p key={turn.id} className={styles.turn} data-role={turn.role}>
            <span className={styles.srOnly}>{turn.role === "user" ? "You: " : "Answer: "}</span>
            {plainText(turn.text)}
          </p>
        ))}
        {saying && (
          // Hidden from the live region: it changes on every word.
          <p className={styles.turn} data-role="user" data-pending="" aria-hidden="true">
            {saying}
          </p>
        )}
      </div>
    </div>
  );
}

const BARS = 24;

/** A small live waveform. Bars are scaled directly, never through React. */
export function MiniWave({
  phase,
  tone,
  levels,
  active,
}: {
  phase: VoicePhase;
  tone: Tone;
  levels: VoiceLevels;
  active: boolean;
}) {
  const root = useRef<HTMLDivElement>(null);
  const live = active && (phase === "listening" || phase === "speaking");
  useEffect(() => {
    const bars = Array.from(root.current?.children ?? []) as HTMLElement[];
    const rest = () => bars.forEach((bar) => (bar.style.transform = "scaleY(0.1)"));
    rest();
    if (!live) return;
    const bins = new Float32Array(BINS);
    let raf = 0;
    const tick = (now: number) => {
      raf = requestAnimationFrame(tick);
      if (document.hidden) return;
      if (phase === "speaking") levels.bins(bins);
      const mic = phase === "listening" ? levels.mic() : 0;
      bars.forEach((bar, i) => {
        const envelope = Math.sin((Math.PI * (i + 0.5)) / BARS);
        const value =
          phase === "speaking"
            ? (bins[Math.floor((Math.abs(i - (BARS - 1) / 2) / (BARS / 2)) * BINS)] ?? 0)
            : mic * (0.65 + 0.35 * Math.sin(now / 90 + i * 1.7));
        bar.style.transform = `scaleY(${Math.min(1, 0.1 + value * envelope)})`;
      });
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [live, phase, levels]);
  return (
    <div ref={root} className={styles.wave} data-tone={tone} aria-hidden="true">
      {Array.from({ length: BARS }, (_, i) => (
        <span key={i} />
      ))}
    </div>
  );
}
