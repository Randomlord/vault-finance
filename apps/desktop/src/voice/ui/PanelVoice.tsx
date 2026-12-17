import type { VoiceStageProps } from "./contract.js";
import { NAME, stateLabel, toneFor } from "./labels.js";
import { Orb } from "./Orb.js";
import { EndButton, MicButton, Problem, Recording, Transcript } from "./parts.js";
import { useReducedMotion } from "./useMedia.js";
import styles from "./voice.module.css";

/** Desktop and tablet: a glass panel bottom right, orb in its corner. */
export function PanelVoice({ view, actions, children }: VoiceStageProps) {
  const reduced = useReducedMotion();
  const tone = toneFor(view.phase);
  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <Orb className={styles.smallOrb} phase={view.phase} tone={tone} levels={view.levels} reduced={reduced} />
        <div className={styles.who}>
          <h2>{NAME}</h2>
          <p className={styles.panelState} data-tone={tone}>
            {stateLabel(view.phase)}
          </p>
        </div>
        <MicButton phase={view.phase} actions={actions} />
        <EndButton actions={actions} />
      </div>
      {view.recordingSince !== null && <Recording since={view.recordingSince} stt={view.sttLabel} />}
      {view.problem && <Problem problem={view.problem} />}
      <Transcript view={view} />
      {children}
    </div>
  );
}
