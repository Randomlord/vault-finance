import { Icon } from "@vault/ui";
import { useLayoutEffect, useRef, useState, type PointerEvent } from "react";
import type { VoiceStageProps } from "./contract.js";
import { EdgeGlow } from "./EdgeGlow.js";
import { glowFor, plainText, stateLabel, statusLine, toneFor } from "./labels.js";
import { Orb } from "./Orb.js";
import { Chip, EndButton, MicButton, MiniWave, Problem, Recording, Transcript } from "./parts.js";
import { useReducedMotion } from "./useMedia.js";
import styles from "./voice.module.css";

/** Movement before a press counts as a swipe, so taps on the buttons still work. */
const SLOP_PX = 6;
/** Settling after a swipe, close to Life Hub's spring. */
const SETTLE = "transform 0.45s cubic-bezier(0.22, 1, 0.36, 1)";

interface Drag {
  id: number;
  y: number;
  from: number;
  moving: boolean;
  lastY: number;
  lastT: number;
  velocity: number;
}

/** Full screen: the orb, and the transcript a swipe above it. */
export function PhoneVoice({ view, actions, children }: VoiceStageProps) {
  const reduced = useReducedMotion();
  const [reading, setReading] = useState(false);
  const stage = useRef<HTMLDivElement>(null);
  const orbPane = useRef<HTMLElement>(null);
  const textPane = useRef<HTMLElement>(null);
  const toRead = useRef<HTMLButtonElement>(null);
  const toOrb = useRef<HTMLButtonElement>(null);
  /** 0 shows the orb, 1 the transcript; follows the finger in between. */
  const position = useRef(0);
  const drag = useRef<Drag | null>(null);

  // Written to the panes directly: nothing re-renders while a finger moves.
  const paint = (p: number, settle: boolean) => {
    position.current = p;
    const panes: [HTMLElement | null, number, number][] = [
      [orbPane.current, -p * 100, 1 - p],
      [textPane.current, (1 - p) * 100, p],
    ];
    for (const [el, y, opacity] of panes) {
      if (!el) continue;
      el.style.transition = settle ? (reduced ? "opacity 0.2s ease" : SETTLE) : "none";
      el.style.transform = reduced ? "" : `translateY(${y}%)`;
      el.style.opacity = reduced ? String(opacity) : "";
    }
  };
  useLayoutEffect(() => paint(position.current, false));

  const go = (next: boolean, focus = false) => {
    setReading(next);
    paint(next ? 1 : 0, true);
    // The button that was pressed is about to go inert; move to its opposite.
    if (focus) setTimeout(() => (next ? toOrb : toRead).current?.focus({ preventScroll: true }));
  };

  const onPointerDown = (e: PointerEvent) => {
    const blocked = (e.target as HTMLElement).closest('[data-scrolls="true"]');
    drag.current = blocked
      ? null
      : {
          id: e.pointerId,
          y: e.clientY,
          from: position.current,
          moving: false,
          lastY: e.clientY,
          lastT: e.timeStamp,
          velocity: 0,
        };
  };
  const onPointerMove = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (!d.moving) {
      if (Math.abs(e.clientY - d.y) < SLOP_PX) return;
      d.moving = true;
      e.currentTarget.setPointerCapture(e.pointerId);
    }
    const dt = Math.max(1, e.timeStamp - d.lastT);
    d.velocity = ((e.clientY - d.lastY) / dt) * 1000;
    d.lastY = e.clientY;
    d.lastT = e.timeStamp;
    const height = stage.current?.clientHeight || window.innerHeight;
    const raw = d.from - (e.clientY - d.y) / height;
    // Rubber band past either end.
    paint(raw < 0 ? raw * 0.2 : raw > 1 ? 1 + (raw - 1) * 0.2 : raw, false);
  };
  const onPointerEnd = (e: PointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d?.moving || d.id !== e.pointerId) return;
    const up = d.y - e.clientY;
    const flick = -d.velocity;
    if (up > 70 || flick > 450) go(true);
    else if (up < -70 || flick < -450) go(false);
    else go(reading);
  };

  const tone = toneFor(view.phase);
  const lastAnswer = plainText(view.turns.findLast((t) => t.role === "assistant")?.text ?? "");
  const caption =
    view.phase === "speaking"
      ? lastAnswer
      : view.phase === "listening" || view.phase === "transcribing"
        ? view.heard
        : "";

  return (
    <div
      ref={stage}
      className={styles.phone}
      data-view={reading ? "transcript" : "orb"}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
    >
      {/* Under the panes, so it lights the screen's edge without washing over the buttons. */}
      {reading && <EdgeGlow kind={glowFor(view.phase)} />}

      <section ref={orbPane} className={styles.pane} data-pane="orb" inert={reading}>
        <div className={styles.top}>
          <Chip />
        </div>
        <div className={styles.middle}>
          <Orb
            className={styles.bigOrb}
            phase={view.phase}
            tone={tone}
            levels={view.levels}
            reduced={reduced}
            active={!reading}
          />
        </div>
        <p className={styles.srOnly} aria-live="polite">
          {lastAnswer}
        </p>
        <div className={styles.words}>
          {view.recordingSince !== null && <Recording since={view.recordingSince} stt={view.sttLabel} />}
          {view.problem ? (
            <Problem problem={view.problem} />
          ) : (
            <>
              <h2 className={styles.state} data-tone={tone}>
                {stateLabel(view.phase)}
              </h2>
              {caption && (
                <div className={styles.caption}>
                  <p>{caption}</p>
                </div>
              )}
            </>
          )}
        </div>
        {children}
        <div className={styles.controls}>
          <MicButton phase={view.phase} actions={actions} />
          <EndButton actions={actions} />
        </div>
        <button ref={toRead} type="button" className={styles.swipe} onClick={() => go(true, true)}>
          <Icon name="chevronUp" size={20} />
          Swipe up for transcript
        </button>
      </section>

      <section ref={textPane} className={styles.pane} data-pane="transcript" inert={!reading}>
        <button ref={toOrb} type="button" className={styles.grab} onClick={() => go(false, true)}>
          <span aria-hidden="true" />
          Swipe down for the orb
        </button>
        <div className={styles.top}>
          <Chip />
        </div>
        <Transcript view={view} />
        {view.problem && <Problem problem={view.problem} />}
        <div className={styles.foot}>
          <MiniWave phase={view.phase} tone={tone} levels={view.levels} active={reading} />
          {view.recordingSince !== null ? (
            <Recording since={view.recordingSince} stt={view.sttLabel} />
          ) : (
            <p className={styles.status}>{view.problem ? "" : statusLine(view)}</p>
          )}
          <div className={styles.controls}>
            <MicButton phase={view.phase} actions={actions} />
            <EndButton actions={actions} />
          </div>
        </div>
      </section>
    </div>
  );
}
