import type { MeetingActionItem } from "@vault/shared";
import { Button } from "@vault/ui";
import { useEffect, useState } from "react";
import { formatDuration, useMeetingRecorder } from "../../state/meetingRecorder.js";
import { useApp } from "../../state/store.js";

/** The red dot, time and pause/stop buttons of a meeting that's recording. */
export function RecordingStatus({ size = "sm" }: { size?: "sm" | "md" }) {
  const { phase, elapsed, pause, resume, stop } = useMeetingRecorder();
  if (phase === "idle" || phase === "starting") return null;
  return (
    <div className="meeting-rec" role="status" aria-label="Meeting recording">
      <span className={`meeting-rec-dot${phase === "recording" ? " live" : ""}`} aria-hidden />
      <span className="meeting-rec-time">
        {phase === "finishing" ? "Saving…" : phase === "paused" ? `Paused · ${formatDuration(elapsed)}` : formatDuration(elapsed)}
      </span>
      {phase !== "finishing" && (
        <>
          <Button
            variant="ghost"
            size={size}
            icon={phase === "paused" ? "play" : "pause"}
            onClick={phase === "paused" ? resume : pause}
          >
            {phase === "paused" ? "Resume" : "Pause"}
          </Button>
          <Button variant="secondary" size={size} icon="stop" onClick={() => void stop()}>
            Stop
          </Button>
        </>
      )}
    </div>
  );
}

/**
 * Still-open action items from the last meeting, to start the next one with.
 * Ticking one off here saves it straight away.
 */
export function LastMeetingItems({ compact = false }: { compact?: boolean }) {
  const client = useApp((s) => s.client);
  const [data, setData] = useState<{ title: string; items: MeetingActionItem[]; meetingId: string } | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let live = true;
    client
      .openMeetingItems()
      .then((r) => live && r.meeting && setData({ title: r.meeting.title, items: r.items, meetingId: r.meeting.id }))
      .catch(() => {})
      .finally(() => live && setLoaded(true));
    return () => {
      live = false;
    };
  }, [client]);
  if (!data || data.items.length === 0) {
    // In the presenter's popover say so; on the page, just show nothing.
    return compact && loaded ? <div className="meeting-last compact">Nothing left open from last time.</div> : null;
  }

  const toggle = async (item: MeetingActionItem) => {
    const updated = await client.setMeetingActionDone(data.meetingId, item.id, !item.done).catch(() => null);
    if (updated) setData({ ...data, items: data.items.map((i) => (i.id === item.id ? updated : i)) });
  };

  return (
    <div className={`meeting-last${compact ? " compact" : ""}`}>
      <div className="meeting-last-head">Still open from “{data.title}”</div>
      <ActionItemList items={data.items} onToggle={(i) => void toggle(i)} />
    </div>
  );
}

export function ActionItemList({
  items,
  onToggle,
}: {
  items: MeetingActionItem[];
  onToggle: (item: MeetingActionItem) => void;
}) {
  return (
    <ul className="meeting-actions">
      {items.map((item) => (
        <li key={item.id} className={item.done ? "done" : undefined}>
          <label>
            <input type="checkbox" checked={item.done} onChange={() => onToggle(item)} />
            <span className="meeting-action-text">{item.text}</span>
          </label>
          {(item.owner || item.due) && (
            <span className="meeting-action-meta">
              {[item.owner, item.due && `by ${formatDue(item.due)}`].filter(Boolean).join(" · ")}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function formatDue(due: string): string {
  return new Date(`${due}T00:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
}

/**
 * The review presenter's "Record meeting" button. While a meeting records it
 * becomes the recording controls, with last meeting's open items a click away.
 */
export function MeetingRecordControl() {
  const client = useApp((s) => s.client);
  const { phase, start, error } = useMeetingRecorder();
  const [showItems, setShowItems] = useState(false);

  if (phase === "idle" || phase === "starting") {
    return (
      <Button
        variant="ghost"
        size="sm"
        icon="mic"
        disabled={phase === "starting"}
        title={error ?? "Record this meeting; the AI writes the notes afterwards"}
        onClick={() => void start(client).then((id) => id && setShowItems(true))}
      >
        Record meeting
      </Button>
    );
  }
  return (
    <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 4 }}>
      <RecordingStatus />
      <Button variant="ghost" size="sm" icon="check" aria-expanded={showItems} onClick={() => setShowItems((s) => !s)}>
        Last time
      </Button>
      {showItems && (
        <div className="meeting-popover">
          <LastMeetingItems compact />
        </div>
      )}
    </div>
  );
}

/** Keeps a recording meeting in sight on every other page, so nobody forgets the mic is on. */
export function RecordingPill({ onOpen }: { onOpen: () => void }) {
  const phase = useMeetingRecorder((s) => s.phase);
  if (phase === "idle" || phase === "starting") return null;
  return (
    <div className="meeting-pill">
      <RecordingStatus />
      <Button variant="ghost" size="sm" onClick={onOpen}>
        Open
      </Button>
    </div>
  );
}
