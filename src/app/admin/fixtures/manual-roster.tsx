"use client";

import { useState, type FormEvent } from "react";
import type { FixtureEntrant } from "./fixtures-client";

export type ManualRosterData = {
  entrants: FixtureEntrant[];
  batches: Array<{ id: string; label: string; course: string | null }>;
};

type Entry = { id?: string; name: string; batchId: string | null; captain: string | null; members: string[] };

export function ManualRoster({ eventId, participantType, roster, onSaved }: {
  eventId: string;
  participantType: string;
  roster: ManualRosterData;
  onSaved: (roster: ManualRosterData) => void;
}) {
  const [editing, setEditing] = useState<FixtureEntrant | null>(null);
  const [bulk, setBulk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const grouped = participantType !== "player";

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    const names = String(data.get("names") ?? "").split("\n").map(name => name.trim()).filter(Boolean);
    const entries: Entry[] = bulk
      ? [...new Set(names)].map(name => ({ name, batchId: null, captain: null, members: [] }))
      : [{
        id: editing?.target_id,
        name: String(data.get("name")).trim(),
        batchId: String(data.get("batch") ?? "") || null,
        captain: String(data.get("captain") ?? "").trim() || null,
        members: String(data.get("members") ?? "").split("\n").map(name => name.trim()).filter(Boolean),
      }];
    if (!entries.length) {
      setNotice({ text: "Enter at least one name.", error: true });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/fixtures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_roster", eventId, entrants: entries }),
      });
      const result = await response.json() as { roster?: ManualRosterData; error?: string };
      if (!response.ok || !result.roster) throw new Error(result.error ?? "Unable to save roster.");
      onSaved(result.roster);
      form.reset();
      setEditing(null);
      setNotice({ text: "Roster saved." });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Unable to save roster.", error: true });
    } finally {
      setBusy(false);
    }
  }

  return <section className="fx-creator" aria-label="Manual event roster">
    <div className="fx-section-heading">
      <h3>{participantType.charAt(0).toUpperCase() + participantType.slice(1)} roster</h3>
      <span>{roster.entrants.length} added from WhatsApp</span>
    </div>
    <div className="fx-actions">
      <button className="fx-secondary" type="button" disabled={busy} onClick={() => { setEditing(null); setBulk(false); }}>Add one</button>
      <button className="fx-secondary" type="button" disabled={busy} onClick={() => { setEditing(null); setBulk(true); }}>Paste names</button>
    </div>
    <form key={editing?.target_id ?? (bulk ? "bulk" : "single")} onSubmit={save}>
      <fieldset disabled={busy}>
        {bulk ? <label>One name per line<textarea name="names" rows={5} required /></label> : <>
          <div className="fx-two">
            <label>{grouped ? "Display name" : "Player name"}<input name="name" maxLength={100} defaultValue={editing?.label} required /></label>
            <label>Batch<select name="batch" defaultValue={editing?.batch_id ?? ""}>
              <option value="">No batch points</option>
              {roster.batches.map(batch => <option key={batch.id} value={batch.id}>{batch.label}{batch.course ? ` · ${batch.course}` : ""}</option>)}
            </select></label>
          </div>
          {grouped && <details open={Boolean(editing?.leader || editing?.members?.length)}>
            <summary>Captain and members (optional)</summary>
            <label>Captain / lead<input name="captain" maxLength={100} defaultValue={editing?.leader ?? ""} /></label>
            <label>Members, one per line<textarea name="members" rows={4} defaultValue={editing?.members?.join("\n") ?? ""} /></label>
          </details>}
        </>}
        <button className="fx-primary" type="submit">{busy ? "Saving…" : editing ? "Save changes" : bulk ? "Add names" : `Add ${participantType}`}</button>
      </fieldset>
    </form>
    {notice && <p className={`fx-notice ${notice.error ? "fx-error" : ""}`} role={notice.error ? "alert" : "status"}>{notice.text}</p>}
    {roster.entrants.length > 0 && <details>
      <summary>View and edit roster</summary>
      <ul>{roster.entrants.map(entrant => <li key={entrant.target_id}>
        <button className="fx-secondary" type="button" disabled={busy} onClick={() => { setEditing(entrant); setBulk(false); setNotice(null); }}>
          Edit {entrant.label}{entrant.batch_label ? ` · Batch ${entrant.batch_label}` : ""}
        </button>
      </li>)}</ul>
    </details>}
  </section>;
}
