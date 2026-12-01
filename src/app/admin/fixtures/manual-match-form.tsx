"use client";

import { type FormEvent, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { fromISTInput, toISTInput } from "@/lib/match-clock";
import { savePreparedFixture, scorerDeviceId, type PreparedFixture } from "@/lib/offline-score-store";

export function ManualMatchForm({ event, participantType, suggestions }: {
  event: { id: string; venue?: string | null; starts_at?: string | null };
  participantType: string;
  suggestions: string[];
}) {
  const router = useRouter();
  const request = useRef<string>(null);
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [scheduled, setScheduled] = useState(false);
  const [fixtureId, setFixtureId] = useState<string>();

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current || fixtureId) return;
    const form = e.currentTarget;
    const data = new FormData(form);
    busy.current = true;
    setPending(true);
    setMessage("");
    try {
      const response = await fetch("/api/admin/fixtures", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "manual_create", eventId: event.id, requestId: request.current ??= crypto.randomUUID(),
          stage: data.get("stage"), participantALabel: data.get("sideA"), participantBLabel: data.get("sideB"), venue: data.get("venue"),
          deviceId: scheduled ? null : scorerDeviceId(),
          startsAt: scheduled ? fromISTInput(String(data.get("starts"))) : null,
          reportingAt: scheduled ? fromISTInput(String(data.get("reporting"))) : null,
        }),
      });
      const result = await response.json() as { id?: string; fixture?: PreparedFixture; error?: string };
      if (!response.ok || !result.id) {
        if (response.status === 400) request.current = null;
        throw new Error(result.error ?? "Unable to save this match. Retry from this form.");
      }
      if (result.fixture) {
        setFixtureId(result.id);
        await savePreparedFixture(result.fixture);
        router.push(`/scorer?fixture=${result.id}`);
      } else {
        request.current = null;
        form.reset();
        setMessage("Match scheduled.");
        router.refresh();
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Unable to save this match. Retry from this form.");
    } finally {
      busy.current = false;
      setPending(false);
    }
  }

  const name = participantType.charAt(0).toUpperCase() + participantType.slice(1);
  return <section className="fx-creator">
    <h3>Quick fixture</h3>
    <form onSubmit={submit}>
      <div className="fx-two">
        <label>{name} 1<input name="sideA" list="quick-fixture-names" maxLength={160} required disabled={pending || !!fixtureId} /></label>
        <label>{name} 2<input name="sideB" list="quick-fixture-names" maxLength={160} required disabled={pending || !!fixtureId} /></label>
      </div>
      <datalist id="quick-fixture-names">{Array.from(new Set(suggestions)).map(value => <option key={value} value={value} />)}</datalist>
      <details open={scheduled || undefined}><summary>Round and venue</summary>
        <div className="fx-two"><label>Round<input name="stage" defaultValue="Round 1" maxLength={100} required /></label>
          <label>Venue<input name="venue" defaultValue={event.venue ?? ""} maxLength={160} /></label></div>
      </details>
      <label className="fx-check"><input type="checkbox" checked={scheduled} disabled={pending || !!fixtureId} onChange={e => setScheduled(e.target.checked)} /> Schedule for later</label>
      {scheduled && <div className="fx-two"><label>Start time (IST)<input name="starts" type="datetime-local" defaultValue={toISTInput(event.starts_at ?? null)} required /></label>
        <label>Reporting time (IST)<input name="reporting" type="datetime-local" /></label></div>}
      {fixtureId ? <a className="fx-primary" href={`/scorer?fixture=${fixtureId}`}>Continue scoring</a> : <button className="fx-primary" disabled={pending}>{pending ? "Saving…" : scheduled ? "Schedule match" : "Create & Start Score"}</button>}
      {message && <p role="status">{message}</p>}
    </form>
  </section>;
}
