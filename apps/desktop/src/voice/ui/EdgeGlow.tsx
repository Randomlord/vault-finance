import type { GlowKind, Tone } from "./labels.js";
import styles from "./voice.module.css";

const LAYERS: [kind: "soft" | "crisp", tone: Tone][] = [
  ["soft", "user"],
  ["crisp", "pewter"],
];

/**
 * The U along the bottom of the phone. Static shadows, one layer per look; only
 * opacity ever changes, so nothing repaints while it breathes.
 */
export function EdgeGlow({ kind }: { kind: GlowKind }) {
  const tone: Tone = kind === "soft" ? "user" : "pewter";
  return (
    <div className={styles.edge} data-kind={kind ?? "off"} data-tone={tone} aria-hidden="true">
      {LAYERS.map(([k, t]) => (
        <div
          key={t}
          className={styles.edgeLayer}
          data-glow={k}
          data-tone={t}
          data-on={(kind === k && tone === t) || undefined}
        >
          <span />
        </div>
      ))}
    </div>
  );
}
