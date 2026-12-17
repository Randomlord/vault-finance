import { transcriptParagraphs } from "@vault/shared";
import { Button, Icon } from "@vault/ui";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useMeetingRecorder } from "../../state/meetingRecorder.js";
import { RecordingStatus } from "./MeetingRecordControl.js";

const COLLAPSED_KEY = "vault:meeting-panel-collapsed";

/** One colour per person, in household order, so each voice is easy to follow. */
function speakerTone(people: string[], name: string): number {
  const i = people.indexOf(name);
  return (i < 0 ? people.length : i) % 4;
}

/** Who is talking: tap a name before you speak; the transcript labels it from then on. */
export function SpeakerPicker() {
  const { people, speaker, setSpeaker, phase } = useMeetingRecorder();
  if (people.length < 2) return null;
  const off = phase !== "recording";
  return (
    <div className="meeting-speakers" role="radiogroup" aria-label="Who is talking">
      <span className="meeting-speakers-label">Talking:</span>
      {people.map((name) => (
        <button
          key={name}
          type="button"
          role="radio"
          aria-checked={speaker === name}
          disabled={off}
          className="meeting-speaker-chip"
          data-tone={speakerTone(people, name)}
          onClick={() => setSpeaker(speaker === name ? null : name)}
        >
          {name}
        </button>
      ))}
      <button
        type="button"
        role="radio"
        aria-checked={speaker === null}
        disabled={off}
        className="meeting-speaker-chip"
        onClick={() => setSpeaker(null)}
      >
        Anyone
      </button>
    </div>
  );
}

/** The live transcript, a paragraph per speaker turn, kept scrolled to the newest words. */
export function LiveTranscript() {
  const { transcript, people, pendingClips, skippedClips, phase } = useMeetingRecorder();
  const log = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const paragraphs = transcriptParagraphs(transcript);

  useLayoutEffect(() => {
    const el = log.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [transcript, pendingClips]);

  return (
    <div
      ref={log}
      className="meeting-live-log"
      role="log"
      aria-label="Live transcript"
      aria-live="polite"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {paragraphs.length === 0 && (
        <p className="meeting-muted">
          {phase === "finishing" ? "Saving…" : "Listening… words appear here a few seconds after they're said."}
        </p>
      )}
      {paragraphs.map((p, i) => (
        <p key={i} className="meeting-turn" data-tone={p.speaker ? speakerTone(people, p.speaker) : undefined}>
          {p.speaker && <span className="meeting-turn-who">{p.speaker}</span>}
          {p.text}
        </p>
      ))}
      {pendingClips > 0 && phase !== "paused" && (
        <p className="meeting-muted meeting-writing" aria-hidden="true">
          Writing down the last few seconds…
        </p>
      )}
      {skippedClips > 0 && (
        <p className="meeting-muted">
          {skippedClips} clip{skippedClips === 1 ? "" : "s"} couldn't be transcribed and {skippedClips === 1 ? "was" : "were"}{" "}
          skipped.
        </p>
      )}
    </div>
  );
}

/**
 * While a meeting records, its transcript follows you around the app (over the
 * review presenter too) in a side panel; collapse it to a slim tab when it's
 * in the way. On a phone it's a sheet above the tab bar.
 */
export function MeetingTranscriptPanel({ onOpen }: { onOpen: () => void }) {
  const phase = useMeetingRecorder((s) => s.phase);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSED_KEY) === "1");
  useEffect(() => localStorage.setItem(COLLAPSED_KEY, collapsed ? "1" : "0"), [collapsed]);

  if (phase === "idle" || phase === "starting") return null;

  if (collapsed) {
    return (
      <div className="meeting-panel-tab">
        <RecordingStatus />
        <button
          type="button"
          className="meeting-panel-collapse"
          onClick={() => setCollapsed(false)}
          aria-label="Show the live transcript"
          aria-expanded={false}
          title="Show transcript"
        >
          <Icon name="chevronLeft" size={18} />
        </button>
      </div>
    );
  }

  return (
    <aside className="meeting-panel" aria-label="Meeting transcript">
      <div className="meeting-panel-head">
        <RecordingStatus />
        <div style={{ flex: 1 }} />
        <Button variant="ghost" size="sm" onClick={onOpen}>
          Open
        </Button>
        <button
          type="button"
          className="meeting-panel-collapse"
          onClick={() => setCollapsed(true)}
          aria-label="Hide the live transcript"
          aria-expanded={true}
          title="Hide"
        >
          <Icon name="chevronRight" size={18} />
        </button>
      </div>
      <SpeakerPicker />
      <LiveTranscript />
    </aside>
  );
}
