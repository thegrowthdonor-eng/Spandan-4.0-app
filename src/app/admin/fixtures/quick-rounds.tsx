"use client";

import { type FormEvent, useRef, useState } from "react";
import { fromISTInput, toISTInput } from "@/lib/match-clock";
import { headToHead, roundLabels, type Round, type RoundEntry, type RoundKind } from "@/lib/manual-rounds";

type Event = { id: string; venue?: string | null; starts_at?: string | null; format: string };
type DraftEntry = { name: string; value: string; status: NonNullable<RoundEntry["status"]>; attempts: string; placement: string; eliminations: string };
const blank: DraftEntry = { name: "", value: "", status: "ok", attempts: "", placement: "", eliminations: "" };

export function QuickRounds({ event, kind, initial }: { event: Event; kind: RoundKind; initial: Round[] }) {
  const [rounds, setRounds] = useState(initial);
  const [selected, setSelected] = useState<string | "new" | null>(null);
  const round = rounds.find(item => item.id === selected);
  return <section className="fx-creator">
    <div className="fx-section-heading"><h3>Quick {roundLabels[kind].toLowerCase()} setup</h3>
      <button className="fx-primary" type="button" onClick={() => setSelected("new")}>+ Quick setup</button></div>
    {rounds.length > 0 && <ul>{rounds.map(item => <li key={item.id}>
      <button type="button" className="fx-secondary" onClick={() => setSelected(item.id)}>{item.title} · {item.state === "final" ? "Published" : item.state}</button>
    </li>)}</ul>}
    {selected && <RoundEditor key={round ? `${round.id}:${round.version}` : "new"} event={event} kind={kind} round={round}
      close={() => setSelected(null)} saved={updated => {
        setRounds(items => items.some(item => item.id === updated.id) ? items.map(item => item.id === updated.id ? updated : item) : [...items, updated]);
        setSelected(updated.id);
      }} />}
  </section>;
}

function RoundEditor({ event, kind, round, saved, close }: { event: Event; kind: RoundKind; round?: Round; saved: (round: Round) => void; close: () => void }) {
  const match = headToHead(kind);
  const valueLabel = { goals: "Goals", match: "Score", track: "Time (seconds)", marks: "Marks" }[kind as "goals" | "match" | "track" | "marks"];
  const nameLabel = kind === "lobby" ? "Squad" : kind === "track" || kind === "field" ? "Athlete or relay team" : event.format === "pair" ? "Pair" : event.format === "group" || event.format === "sport" ? "Team or group" : "Player or entrant";
  const [entries, setEntries] = useState<DraftEntry[]>(round ? round.entries.map(row => ({
    name: row.name, value: row.value?.toString() ?? "", status: row.status ?? "ok",
    attempts: (row.attempts ?? []).map(value => value === null ? "F" : value).join(", "),
    placement: row.placement?.toString() ?? "", eliminations: row.eliminations?.toString() ?? "",
  })) : kind === "programme" ? [] : match ? [blank, blank] : [blank]);
  const [scheduled, setScheduled] = useState(round?.state === "scheduled");
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const request = useRef<string | null>(null);
  const busy = useRef(false);
  const collecting = round?.state === "live" || round?.state === "final";
  const update = (index: number, value: Partial<DraftEntry>) => setEntries(items => items.map((item, i) => index === i ? { ...item, ...value } : item));
  const toNumber = (value: string) => value.trim() ? Number(value) : undefined;

  async function submit(eventForm: FormEvent<HTMLFormElement>) {
    eventForm.preventDefault();
    if (busy.current) return;
    const action = ((eventForm.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value;
    const values = new FormData(eventForm.currentTarget);
    const typed = entries.map(row => ({
      name: row.name, value: toNumber(row.value), status: row.status,
      attempts: row.attempts.trim() ? row.attempts.split(",").map(part => part.trim().toUpperCase() === "F" ? null : toNumber(part) ?? NaN) : [],
      placement: toNumber(row.placement), eliminations: toNumber(row.eliminations),
    }));
    if (typed.some(row => row.attempts.some(Number.isNaN))) { setMessage("Use comma-separated metres or F for a foul."); return; }
    busy.current = true; setPending(true); setMessage("");
    try {
      const response = await fetch("/api/admin/manual-rounds", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: event.id, id: round?.id ?? (request.current ??= crypto.randomUUID()), version: round?.version ?? null, action,
          title: values.get("title"), venue: values.get("venue"), startsAt: fromISTInput(String(values.get("starts") ?? "")),
          entries: typed, outcome: values.get("outcome") || null,
        }),
      });
      const result = await response.json() as { round?: Round; error?: string };
      if (!response.ok || !result.round) throw new Error(result.error ?? "Round could not be saved.");
      saved(result.round);
    } catch (error) { setMessage(error instanceof Error ? error.message : "Round could not be saved."); }
    finally { busy.current = false; setPending(false); }
  }

  return <form onSubmit={submit}>
    <fieldset className="fx-quick-fields" disabled={pending}>
      <div className="fx-two"><label>Round name<input name="title" maxLength={100} defaultValue={round?.title ?? `${roundLabels[kind]} 1`} required /></label>
        <label>Venue<input name="venue" maxLength={160} defaultValue={round?.venue ?? event.venue ?? ""} /></label></div>
      {!round && <label className="fx-check"><input type="checkbox" checked={scheduled} onChange={e => setScheduled(e.target.checked)} /> Schedule for later</label>}
      {scheduled && <label>Start time (IST)<input name="starts" type="datetime-local" defaultValue={toISTInput(round?.starts_at ?? event.starts_at ?? null)} required /></label>}
      {entries.map((row,index) => <div className="fx-quick-fields fx-participant" key={index}>
        <label>{nameLabel} {index + 1}<input value={row.name} maxLength={120} required onChange={e => update(index,{ name:e.target.value })} /></label>
        {collecting && <>
          {(kind === "track" || kind === "field") && <label>Status<select value={row.status} onChange={e => update(index,{ status:e.target.value as DraftEntry["status"] })}>
            <option value="ok">Valid</option><option value="dns">DNS</option><option value="dnf">DNF</option><option value="foul">Foul / no mark</option>
          </select></label>}
          {valueLabel && row.status === "ok" && <label>{valueLabel}<input type="number" min="0" step={match ? "1" : "0.001"} value={row.value} onChange={e => update(index,{ value:e.target.value })} /></label>}
          {kind === "field" && row.status === "ok" && <label>Attempts (metres, or F for foul)<input value={row.attempts} maxLength={100} placeholder="5.12, F, 5.36" onChange={e => update(index,{ attempts:e.target.value })} /></label>}
          {kind === "lobby" && <div className="fx-two"><label>Placement<input type="number" min="1" max="100" value={row.placement} onChange={e => update(index,{ placement:e.target.value })} /></label>
            <label>Eliminations<input type="number" min="0" max="9999" value={row.eliminations} onChange={e => update(index,{ eliminations:e.target.value })} /></label></div>}
        </>}
        {!match && <button type="button" onClick={() => setEntries(items => items.filter((_,i) => i !== index))}>Remove entry</button>}
      </div>)}
      {!match && kind !== "programme" && <button type="button" className="fx-secondary" disabled={entries.length >= 100} onClick={() => setEntries(items => [...items,blank])}>+ Add {nameLabel.toLowerCase()}</button>}
      {collecting && match && <label>Match outcome<select name="outcome" defaultValue={round?.outcome ?? ""}>
        <option value="">Choose before finishing</option><option value="a">{entries[0]?.name || "Side 1"} wins</option>
        <option value="b">{entries[1]?.name || "Side 2"} wins</option><option value="draw">Draw</option>
      </select></label>}
      <div className="fx-actions">
        {!round && <button className="fx-primary" value={scheduled ? "schedule" : "start"}>{scheduled ? "Schedule for later" : kind === "programme" ? "Start programme item" : "Create & Start Score"}</button>}
        {round?.state === "scheduled" && <><button className="fx-secondary" value="schedule">Save schedule</button><button className="fx-primary" value="start">Start {kind === "programme" ? "programme item" : "scoring"}</button></>}
        {round?.state === "live" && kind !== "programme" && <button className="fx-secondary" value="save">Save scores</button>}
        {collecting && <button className="fx-primary" value="publish">{round?.state === "final" ? "Publish corrections" : "Finish & Publish"}</button>}
        <button type="button" className="fx-secondary" onClick={close}>Close</button>
      </div>
    </fieldset>
    {(message || pending) && <p role="status">{pending ? "Saving…" : message}</p>}
  </form>;
}
