import { Button, Card, Segmented, Select } from "@vault/ui";
import { useState } from "react";
import { useApp } from "../state/store.js";
import { resumeAudio } from "./audio.js";
import { say, useVoicePrefs, VOICES } from "./speech.js";

/** Voice on this device: whether answers are read out, and in which voice. */
export function VoiceSettings() {
  const aiVisible = useApp((s) => s.aiVisible);
  const prefs = useVoicePrefs();
  const [testing, setTesting] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!aiVisible) return null;

  const test = async () => {
    setTesting(true);
    setFailed(false);
    try {
      await resumeAudio();
      await say("Hi. This is how Pewter sounds in Vault.", prefs.voice);
    } catch {
      setFailed(true);
    } finally {
      setTesting(false);
    }
  };

  return (
    <Card kicker="AI assistant" title="Voice">
      <p className="card-body">
        Tap the orb button to talk to Pewter, or hold it to ask one question. Speech is turned into text and spoken by
        your own AI server; nothing is recorded or kept. These settings only affect this device.
      </p>
      <div className="field">
        <label>Read answers out loud</label>
        <Segmented
          aria-label="Read answers out loud"
          options={[
            { value: "on", label: "On" },
            { value: "off", label: "Off" },
          ]}
          value={prefs.speakReplies ? "on" : "off"}
          onChange={(v) => prefs.set({ speakReplies: v === "on" })}
        />
      </div>
      <Select label="Voice" value={prefs.voice} onChange={(e) => prefs.set({ voice: e.target.value })}>
        {VOICES.map((v) => (
          <option key={v.id} value={v.id}>
            {v.label}
          </option>
        ))}
      </Select>
      <div>
        <Button variant="secondary" disabled={testing} onClick={() => void test()}>
          {testing ? "Playing…" : "Play a sample"}
        </Button>
      </div>
      {failed && (
        <p className="card-meta" role="alert">
          Couldn't play the voice. Is the AI server on?
        </p>
      )}
    </Card>
  );
}
