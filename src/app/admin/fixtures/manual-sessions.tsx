"use client";

import { useState, type FormEvent } from "react";
import { fromISTInput, toISTInput } from "@/lib/match-clock";
import { manualSessionLabels, type ManualSession, type ManualSessionKind } from "@/lib/manual-event-sessions";
import type { ValueUnit } from "@/lib/event-operations";
import type { FixtureEntrant } from "./fixtures-client";

type SessionEvent = { id: string; venue?: string | null; resultUnit?: ValueUnit | null; results: boolean };
const statusLabels = { valid: "Valid", dns: "DNS", dnf: "DNF", dq: "DSQ" };

export function ManualSessions({ event, initial, entrants }: {
  event: SessionEvent;
  initial: ManualSession[];
  entrants: FixtureEntrant[];
}) {
  const [sessions, setSessions] = useState(initial);
  const kinds: ManualSessionKind[] = ["running_order"];
  if (event.results) {
    if (event.resultUnit === "seconds") kinds.push("heat");
    if (event.resultUnit === "metres") kinds.push("flight");
    kinds.push("lobby");
  }
  const defaultKind = kinds.find(kind => kind === "heat" || kind === "flight") ?? "running_order";
  const [ordered, setOrdered] = useState<string[]>([]);
  const [chooser, setChooser] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ text: string; failed?: boolean } | null>(null);
  const [mode, setMode] = useState<{ id: string; action: "reschedule" | "score" | "cancel" } | null>(null);

  async function send(payload: Record<string, unknown>) {
    if (busy) return false;
    setBusy(true);
    setNotice(null);
    try {
      const response = await fetch("/api/admin/fixtures", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "manual_session", eventId: event.id, session: payload }),
      });
      const data = await response.json() as { sessions?: ManualSession[]; error?: string };
      if (!response.ok || !data.sessions) throw new Error(data.error ?? "Unable to save session.");
      setSessions(data.sessions);
      setMode(null);
      setNotice({ text: "Session updated on the public event page." });
      return true;
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : "Unable to save session.", failed: true });
      return false;
    } finally {
      setBusy(false);
    }
  }

  function timing(data: FormData) {
    return {
      title: String(data.get("title")),
      venue: String(data.get("venue")),
      startsAt: fromISTInput(String(data.get("starts") ?? "")),
      reportingAt: fromISTInput(String(data.get("reporting") ?? "")),
      endsAt: fromISTInput(String(data.get("ends") ?? "")),
    };
  }

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (await send({ action: "create", ...timing(data), kind: String(data.get("kind")), entrants: ordered })) {
      form.reset();
      setOrdered([]);
      setChooser("");
    }
  }

  function shift(index: number, offset: number) {
    setOrdered(previous => {
      const next = [...previous];
      const adjacent = index + offset;
      [next[index], next[adjacent]] = [next[adjacent], next[index]];
      return next;
    });
  }

  async function change(e: FormEvent<HTMLFormElement>, session: ManualSession, action: "reschedule" | "score" | "cancel") {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const reason = String(data.get("reason") ?? "").trim() || undefined;
    const base = { action, sessionId: session.id, version: session.version, reason };
    if (action === "reschedule") return void await send({ ...base, ...timing(data) });
    if (action === "cancel") return void await send(base);
    const results = session.entrants.map(entrant => {
      const status = String(data.get(`status-${entrant.id}`));
      const placing = data.get(`placing-${entrant.id}`);
      const value = data.get(`value-${entrant.id}`);
      const kills = data.get(`kills-${entrant.id}`);
      return {
        id: entrant.id,
        status,
        placing: status === "valid" && placing ? Number(placing) : null,
        value: status === "valid" && value ? String(value) : null,
        kills: status === "valid" && kills ? Number(kills) : null,
      };
    });
    await send({ ...base, results });
  }

  const entryNames = new Map(entrants.map(entrant => [entrant.target_id, entrant.batch_label
    ? `${entrant.label} · Batch ${entrant.batch_label}` : entrant.label]));

  return <section className="fx-creator" aria-label="Event sessions">
    <div className="fx-section-heading"><h3>Event sessions</h3></div>
    {notice && <p className={`fx-notice ${notice.failed ? "fx-error" : ""}`} role={notice.failed ? "alert" : "status"}>{notice.text}</p>}
    <details>
      <summary>Add session</summary>
      <form onSubmit={create}>
        <fieldset disabled={busy}>
          <label>Session type<select name="kind" defaultValue={defaultKind}>{kinds.map(kind => <option value={kind} key={kind}>{manualSessionLabels[kind]}</option>)}</select></label>
          <SessionTiming venue={event.venue} />
          <div className="fx-two">
            <label>Add to running order<select value={chooser} onChange={e => setChooser(e.target.value)}>
              <option value="">Choose from manual roster</option>
              {entrants.filter(entrant => !ordered.includes(entrant.target_id)).map(entrant => <option value={entrant.target_id} key={entrant.target_id}>{entryNames.get(entrant.target_id)}</option>)}
            </select></label>
            <button className="fx-secondary" type="button" disabled={!chooser || ordered.length >= 100} onClick={() => { setOrdered(previous => [...previous, chooser]); setChooser(""); }}>Add entrant</button>
          </div>
          {ordered.length > 0 && <ol>{ordered.map((id, index) => <li key={id}>
            {entryNames.get(id)}
            <div className="fx-actions">
              <button type="button" aria-label={`Move ${entryNames.get(id)} earlier`} disabled={index === 0} onClick={() => shift(index, -1)}>↑</button>
              <button type="button" aria-label={`Move ${entryNames.get(id)} later`} disabled={index + 1 === ordered.length} onClick={() => shift(index, 1)}>↓</button>
              <button type="button" onClick={() => setOrdered(previous => previous.filter(item => item !== id))}>Remove</button>
            </div>
          </li>)}</ol>}
          <button className="fx-primary" type="submit">Publish session</button>
        </fieldset>
      </form>
    </details>
    {sessions.map(session => <article key={session.id} className="fx-guidance">
      <h4>{session.title}</h4>
      <p>{manualSessionLabels[session.kind]} · {session.venue} · {toISTInput(session.starts_at).replace("T", " ")} IST · {session.state}</p>
      <div className="fx-actions">
        {session.state === "scheduled" && <><button type="button" onClick={() => setMode({ id: session.id, action: "reschedule" })}>Reschedule</button><button type="button" onClick={() => setMode({ id: session.id, action: "cancel" })}>Cancel session</button></>}
        {event.results && session.state !== "cancelled" && session.entrants.length > 0 && <button type="button" onClick={() => setMode({ id: session.id, action: "score" })}>{session.state === "completed" ? "Correct results" : "Enter results"}</button>}
      </div>
      {mode?.id === session.id && <form key={`${session.id}:${mode.action}`} onSubmit={e => void change(e, session, mode.action)}>
        <fieldset disabled={busy}>
          {mode.action === "reschedule" && <SessionTiming session={session} />}
          {mode.action === "score" && session.entrants.map(entrant => <SessionScore key={entrant.id} session={session} entrant={entrant} />)}
          {(mode.action !== "score" || session.state === "completed") && <label>Reason<textarea name="reason" required maxLength={500} /></label>}
          <div className="fx-actions"><button type="submit" className="fx-primary">{mode.action === "cancel" ? "Confirm cancellation" : mode.action === "score" ? "Publish session results" : "Save schedule"}</button><button type="button" className="fx-secondary" onClick={() => setMode(null)}>Back</button></div>
        </fieldset>
      </form>}
    </article>)}
  </section>;
}

function SessionTiming({ session, venue }: { session?: ManualSession; venue?: string | null }) {
  return <>
    <div className="fx-two"><label>Session name<input name="title" maxLength={100} required defaultValue={session?.title} /></label>
      <label>Venue<input name="venue" maxLength={160} required defaultValue={session?.venue ?? venue ?? ""} /></label></div>
    <div className="fx-two">
      <label>Starts · IST<input name="starts" type="datetime-local" required defaultValue={toISTInput(session?.starts_at ?? null)} /></label>
      <label>Reporting · IST<input name="reporting" type="datetime-local" defaultValue={toISTInput(session?.reporting_at ?? null)} /></label>
      <label>Ends · IST<input name="ends" type="datetime-local" defaultValue={toISTInput(session?.ends_at ?? null)} /></label>
    </div>
  </>;
}

function SessionScore({ session, entrant }: { session: ManualSession; entrant: ManualSession["entrants"][number] }) {
  const [status, setStatus] = useState(entrant.status);
  const valid = status === "valid";
  const isMeasured = session.kind === "heat" || session.kind === "flight";
  const valueLabel = session.kind === "heat" ? "Time (seconds)" : session.kind === "flight" ? "Distance (metres)" : "Judge marks";
  return <fieldset className="fx-guidance"><legend>{entrant.label}</legend>
    <div className="fx-two">
      <label>Status<select name={`status-${entrant.id}`} value={status} onChange={e => setStatus(e.target.value as typeof status)}>{Object.entries(statusLabels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}</select></label>
      <label>Place<input type="number" min="1" max={session.entrants.length} name={`placing-${entrant.id}`} defaultValue={entrant.placing ?? ""} required={valid} disabled={!valid} /></label>
      {session.kind === "lobby" && <label>Kills<input type="number" min="0" max="999" name={`kills-${entrant.id}`} defaultValue={entrant.kills ?? ""} required={valid} disabled={!valid} /></label>}
      {(isMeasured || (session.kind === "running_order" && session.unit === "marks")) && <label>{valueLabel}<input type="number" min="0" max="999999999999.999" step="0.001" name={`value-${entrant.id}`} defaultValue={entrant.value ?? ""} required={valid && isMeasured} disabled={!valid} /></label>}
    </div>
  </fieldset>;
}
