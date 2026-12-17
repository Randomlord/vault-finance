import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { VoiceStageProps } from "./contract.js";
import { statusLine } from "./labels.js";
import { PanelVoice } from "./PanelVoice.js";
import { PhoneVoice } from "./PhoneVoice.js";
import { useMediaQuery } from "./useMedia.js";
import styles from "./voice.module.css";

/** Phones, either way up, get the full screen. */
const FULL_SCREEN_QUERY = "(max-width: 639px), (max-height: 500px)";

/** The voice screen. Draws the engine's view; see contract.ts. */
export function VoiceStage(props: VoiceStageProps) {
  return props.view.open ? createPortal(<OpenStage {...props} />, document.body) : null;
}

function OpenStage({ view, actions, children }: VoiceStageProps) {
  const full = useMediaQuery(FULL_SCREEN_QUERY);
  const dialog = useRef<HTMLDivElement>(null);
  const latest = useRef(actions);
  useEffect(() => {
    latest.current = actions;
  });

  // Focus moves in on open and goes back where it was on close.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => {
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    // Full screen is modal: the app behind can't be tabbed to or read. Toasts
    // stay usable, so they can be opened or dismissed.
    const app = full ? Array.from(document.getElementById("root")?.children ?? []) : [];
    const hidden = app.filter((el) => !el.hasAttribute("inert") && el.getAttribute("aria-label") !== "Notifications");
    hidden.forEach((el) => el.setAttribute("inert", ""));
    // The dialog itself, so no button wears a focus ring until you tab to one.
    dialog.current?.focus({ preventScroll: true });
    return () => {
      hidden.forEach((el) => el.removeAttribute("inert"));
    };
  }, [full]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      latest.current.end();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const Layout = full ? PhoneVoice : PanelVoice;
  return (
    <div
      ref={dialog}
      className={`${styles.voice} ${full ? styles.fullScreen : styles.corner}`}
      role="dialog"
      tabIndex={-1}
      aria-label="Voice"
      aria-modal={full || undefined}
      data-phase={view.phase}
      data-theme="dark"
    >
      <p className={styles.srOnly} aria-live="polite" data-testid="voice-status">
        {statusLine(view)}
      </p>
      <Layout view={view} actions={actions}>
        {children}
      </Layout>
    </div>
  );
}
