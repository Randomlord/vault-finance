import { useEffect, useRef } from "react";
import type { Tone } from "./labels.js";
import type { OrbInput } from "./orb/motion.js";
import { createOrb, type Orb as OrbHandle } from "./orb/renderer.js";
import styles from "./voice.module.css";

/** The particle sphere and its glow. Fills its (square) container. */
export function Orb({
  active = true,
  className = "",
  ...input
}: OrbInput & { active?: boolean; className?: string | undefined }) {
  const host = useRef<HTMLDivElement>(null);
  const orb = useRef<OrbHandle | null>(null);
  const latest = useRef<OrbInput>(input);
  useEffect(() => {
    latest.current = input;
  });
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const handle = createOrb(element, () => latest.current);
    orb.current = handle;
    return () => handle.dispose();
  }, []);
  useEffect(() => orb.current?.setActive(active), [active]);

  return (
    <div className={`${styles.orb} ${className}`} data-testid="voice-orb">
      <Glows tone={input.tone} dim={input.phase === "speaking"} />
      <div ref={host} className={styles.orbHost} />
    </div>
  );
}

/** One layer per tone, so a colour change is a cross-fade on the compositor. */
function Glows({ tone, dim }: { tone: Tone; dim: boolean }) {
  return (
    <div className={styles.glows} data-dim={dim || undefined} aria-hidden="true">
      {(["user", "pewter"] as const satisfies Tone[]).map((t) => (
        <span key={t} data-tone={t} data-on={t === tone || undefined} />
      ))}
    </div>
  );
}
