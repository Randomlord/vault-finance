import type { Meeting, MeetingActionItem, MeetingListItem } from "@vault/shared";
import { Banner, Button, Dialog, EmptyState, Field, ListRow, Panel, Spinner, Tag } from "@vault/ui";
import { useEffect, useRef, useState } from "react";
import { MiniMarkdown } from "../../lib/miniMarkdown.js";
import { useData } from "../../lib/useData.js";
import { formatDuration, useMeetingRecorder } from "../../state/meetingRecorder.js";
import { useApp } from "../../state/store.js";
import { ActionItemList, LastMeetingItems, RecordingStatus } from "./MeetingRecordControl.js";

function when(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

/**
 * Finance meetings: record one (the server transcribes as it goes), then read
 * the AI's summary, decisions and action items, and tick the items off.
 */
export function MeetingsPage() {
  const client = useApp((s) => s.client);
  const recorder = useMeetingRecorder();
  const [openId, setOpenId] = useState<string | null>(null);
  const { data, loading, error, reload } = useData(() => client.meetings(), [client]);
  const active = recorder.phase !== "idle";

  // Refresh the list when a recording ends, and open the meeting it made.
  const lastMeetingId = useRef<string | null>(null);
  useEffect(() => {
    if (recorder.meetingId) lastMeetingId.current = recorder.meetingId;
    else if (lastMeetingId.current && !active) {
      setOpenId(lastMeetingId.current);
      lastMeetingId.current = null;
      void reload();
    }
  }, [recorder.meetingId, active, reload]);

  if (openId && openId !== recorder.meetingId) {
    return (
      <div className="page">
        {active && <RecordingStatus size="md" />}
        <MeetingDetail
          id={openId}
          onBack={() => {
            setOpenId(null);
            void reload();
          }}
        />
      </div>
    );
  }

  const meetings = data?.meetings ?? [];
  return (
    <div className="page" style={{ display: "flex", flexDirection: "column", gap: "var(--space-6)" }}>
      {active ? (
        <LiveMeeting />
      ) : (
        <div className="page-head">
          <div className="page-sub">
            Record a finance meeting and the AI writes the summary, decisions and to-dos. Audio isn’t kept.
          </div>
          <Button
            variant="primary"
            icon="mic"
            disabled={recorder.phase !== "idle"}
            onClick={() => void recorder.start(client)}
          >
            Start meeting
          </Button>
        </div>
      )}
      {recorder.error && <Banner tone="danger">{recorder.error}</Banner>}
      {error && !data && <Banner tone="danger">Couldn’t load meetings. {error.message}</Banner>}
      {loading && !data ? (
        <Spinner label="Loading meetings" />
      ) : meetings.length === 0 ? (
        !active && (
          <EmptyState
            icon="mic"
            title="No meetings yet"
            body="Start one when you sit down to talk money. Open to-dos carry over to the next meeting."
          />
        )
      ) : (
        <Panel title="Past meetings" flush>
          {meetings.map((m) => (
            <ListRow
              key={m.id}
              title={m.title}
              subtitle={[when(m.startedAt), m.durationSeconds ? formatDuration(m.durationSeconds) : null, m.createdByName]
                .filter(Boolean)
                .join(" · ")}
              trailing={<MeetingTag meeting={m} />}
              chevron
              onClick={() => setOpenId(m.id)}
            />
          ))}
        </Panel>
      )}
    </div>
  );
}

function MeetingTag({ meeting }: { meeting: MeetingListItem }) {
  if (meeting.status === "recording") return <Tag variant="negative">Recording</Tag>;
  if (meeting.status === "summarizing") return <Tag variant="accent">Writing notes…</Tag>;
  if (meeting.status === "failed") return <Tag variant="warning">No notes</Tag>;
  if (meeting.openActionCount > 0) return <Tag variant="outline">{meeting.openActionCount} to do</Tag>;
  if (meeting.actionCount > 0) return <Tag variant="positive">All done</Tag>;
  return null;
}

/** The meeting being recorded: controls, last time's open items, and the transcript so far. */
function LiveMeeting() {
  const { phase, transcript, pendingClips, skippedClips } = useMeetingRecorder();
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [transcript]);

  return (
    <Panel title="Meeting in progress" actions={<RecordingStatus size="md" />}>
      <div className="meeting-live">
        <LastMeetingItems />
        <div className="meeting-transcript live" aria-live="polite">
          {transcript || (
            <span className="meeting-muted">
              {phase === "finishing" ? "Saving…" : "Listening… the transcript appears here every 30 seconds or so."}
            </span>
          )}
          <div ref={end} />
        </div>
        {(pendingClips > 1 || skippedClips > 0) && (
          <div className="meeting-muted">
            {pendingClips > 1 && `${pendingClips} clips waiting for the AI server. `}
            {skippedClips > 0 &&
              `${skippedClips} clip${skippedClips === 1 ? "" : "s"} couldn’t be transcribed and ${skippedClips === 1 ? "was" : "were"} skipped.`}
          </div>
        )}
      </div>
    </Panel>
  );
}

function MeetingDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const client = useApp((s) => s.client);
  const { data: loaded, error, reload } = useData(() => client.meeting(id), [client, id]);
  const [meeting, setMeeting] = useState<Meeting | null>(null);
  const [editingTitle, setEditingTitle] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setMeeting(loaded);
  }, [loaded]);

  // The notes are written in the background; check back until they're done.
  const writing = meeting?.status === "summarizing";
  useEffect(() => {
    if (!writing) return;
    const t = window.setInterval(() => void reload(), 3000);
    return () => window.clearInterval(t);
  }, [writing, reload]);

  if (error && !meeting) return <Banner tone="danger">Couldn’t load this meeting. {error.message}</Banner>;
  if (!meeting) return <Spinner label="Loading meeting" />;

  const run = async (fn: () => Promise<Meeting | void>) => {
    setBusy(true);
    setActionError(null);
    try {
      const next = await fn();
      if (next) setMeeting(next);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (item: MeetingActionItem) => {
    const updated = await client.setMeetingActionDone(meeting.id, item.id, !item.done).catch(() => null);
    if (updated) setMeeting((m) => m && { ...m, actionItems: m.actionItems.map((i) => (i.id === item.id ? updated : i)) });
  };

  const saveTitle = () =>
    run(async () => {
      const title = editingTitle?.trim();
      setEditingTitle(null);
      return title && title !== meeting.title ? client.renameMeeting(meeting.id, title) : undefined;
    });

  const hasNotes = meeting.summary !== null;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-5)" }}>
      <div>
        <Button variant="ghost" size="sm" icon="chevronLeft" onClick={onBack}>
          All meetings
        </Button>
      </div>
      <div className="meeting-title-row">
        {editingTitle !== null ? (
          <form
            style={{ display: "flex", gap: 8, flex: 1, alignItems: "flex-end" }}
            onSubmit={(e) => {
              e.preventDefault();
              void saveTitle();
            }}
          >
            <Field
              label="Title"
              value={editingTitle}
              maxLength={120}
              autoFocus
              onChange={(e) => setEditingTitle(e.target.value)}
              style={{ flex: 1 }}
            />
            <Button type="submit" variant="primary" size="sm">
              Save
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setEditingTitle(null)}>
              Cancel
            </Button>
          </form>
        ) : (
          <>
            <h2 className="meeting-title">{meeting.title}</h2>
            <Button variant="ghost" size="sm" icon="edit" aria-label="Rename meeting" onClick={() => setEditingTitle(meeting.title)} />
          </>
        )}
      </div>
      <div className="page-sub">
        {[when(meeting.startedAt), meeting.durationSeconds ? formatDuration(meeting.durationSeconds) : null, meeting.createdByName && `recorded by ${meeting.createdByName}`]
          .filter(Boolean)
          .join(" · ")}
      </div>

      {actionError && <Banner tone="danger">{actionError}</Banner>}
      {meeting.status === "recording" && (
        <Banner
          tone="warning"
          action={
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() =>
                void run(() =>
                  client.finishMeeting(meeting.id, {
                    durationSeconds: Math.min(86_400, Math.round((Date.now() - Date.parse(meeting.startedAt)) / 1000)),
                  }),
                )
              }
            >
              Finish and write notes
            </Button>
          }
        >
          This meeting was never stopped (the app closed while it recorded).
        </Banner>
      )}
      {writing && (
        <Banner tone="info">
          The AI is writing the notes. This can take a minute or two on your AI server.
        </Banner>
      )}
      {meeting.status === "failed" && <Banner tone="danger">{meeting.summaryError ?? "The AI couldn’t write notes."}</Banner>}

      {hasNotes && (
        <>
          <Panel title="Summary">
            <p style={{ margin: 0 }}>{meeting.summary}</p>
            {meeting.decisions.length > 0 && (
              <>
                <h4 className="meeting-subhead">Decisions</h4>
                <ul className="meeting-bullets">
                  {meeting.decisions.map((d, i) => (
                    <li key={i}>{d}</li>
                  ))}
                </ul>
              </>
            )}
          </Panel>
          <Panel
            title="Action items"
            subtitle={
              meeting.actionItems.length > 0
                ? `${meeting.actionItems.filter((a) => !a.done).length} of ${meeting.actionItems.length} still to do`
                : undefined
            }
          >
            {meeting.actionItems.length > 0 ? (
              <ActionItemList items={meeting.actionItems} onToggle={(i) => void toggle(i)} />
            ) : (
              <span className="meeting-muted">No action items came out of this meeting.</span>
            )}
          </Panel>
          {meeting.notes.trim() && (
            <Panel title="Notes">
              <MiniMarkdown text={meeting.notes} />
            </Panel>
          )}
          {meeting.followUps.length > 0 && (
            <Panel title="For next time">
              <ul className="meeting-bullets">
                {meeting.followUps.map((f, i) => (
                  <li key={i}>{f}</li>
                ))}
              </ul>
            </Panel>
          )}
        </>
      )}

      <details className="meeting-transcript-box">
        <summary>Full transcript</summary>
        <div className="meeting-transcript">{meeting.transcript || <span className="meeting-muted">Nothing was heard.</span>}</div>
      </details>

      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {meeting.status !== "recording" && (
          <Button
            variant="secondary"
            icon="refresh"
            disabled={busy || writing || !meeting.transcript}
            onClick={() => void run(() => client.regenerateMeetingNotes(meeting.id))}
          >
            {hasNotes ? "Regenerate notes" : "Write notes"}
          </Button>
        )}
        <Button variant="danger" icon="trash" disabled={busy} onClick={() => setConfirmDelete(true)}>
          Delete
        </Button>
      </div>

      <Dialog
        open={confirmDelete}
        title="Delete this meeting?"
        onClose={() => setConfirmDelete(false)}
        actions={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() =>
                void run(async () => {
                  await client.deleteMeeting(meeting.id);
                  setConfirmDelete(false);
                  onBack();
                })
              }
            >
              Delete
            </Button>
          </>
        }
      >
        The transcript, notes and action items go for good.
      </Dialog>
    </div>
  );
}
