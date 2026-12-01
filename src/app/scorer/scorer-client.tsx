"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  getOfflineFixture, listOfflineFixtures, putOfflineFixture, removeOfflineFixture, updateOfflineFixture,
  savePreparedFixture, scorerDeviceId as deviceId, type OfflineFixtureRecord, type PreparedFixture, type ScoreStatus,
} from "@/lib/offline-score-store";
import styles from "./scorer.module.css";
import { formatMatchClock, matchClockSeconds } from "@/lib/match-clock";
import { MatchScoreAction } from "@/components/admin/match-score-action";
import type { ScoringMatch } from "@/lib/match-scoring";
import { eventMethod } from "@/lib/event-operations";

function number(payload: Record<string, unknown>, key: string) {
  const value = Number(payload[key] ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function ScoreControl({ label, value, onChange, steps = [1] }: { label: string; value: number; onChange: (value: number) => void; steps?: number[] }) {
  return <section className={styles.teamControl}><h3>{label}</h3><strong className={styles.bigScore}>{value}</strong><div className={styles.scoreButtons}>
    <button type="button" onClick={() => onChange(Math.max(0, value - 1))} aria-label={`Subtract one from ${label}`}>−1</button>
    {steps.map(step => <button type="button" key={step} onClick={() => onChange(value + step)}>+{step}</button>)}
  </div></section>;
}

export function OfflineScorer() {
  const search = useSearchParams();
  const requestedFixture = search.get("fixture");
  const [record, setRecord] = useState<OfflineFixtureRecord | null>(null);
  const [prestart, setPrestart] = useState<ScoringMatch | null>(null);
  const [now,setNow]=useState(0);
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),15_000);return ()=>clearInterval(timer);},[]);
  const [prepared, setPrepared] = useState<OfflineFixtureRecord[]>([]);
  const [message, setMessage] = useState("Opening offline scorer…");
  const [online, setOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [persistent, setPersistent] = useState<boolean | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [ending, setEnding] = useState(false);
  const [correctionFixture, setCorrectionFixture] = useState<string | null>(null);
  const [reconciliation, setReconciliation] = useState("");
  const [cricHeroesUrl, setCricHeroesUrl] = useState("");
  const [, setClockTick] = useState(0);
  const syncTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const syncingRef = useRef(false);
  const fixtureId = record?.id;

  const refreshPrepared = useCallback(async () => {
    const items = await listOfflineFixtures();
    if (!navigator.onLine) { setPrepared(items); return items; }
    try {
      const response = await fetch("/api/admin/fixtures/prepare-offline", { cache: "no-store" });
      const body = await response.json() as { userId?: string };
      const visible = response.ok && body.userId ? items.filter(item => item.fixture.userId === body.userId) : [];
      setPrepared(visible); return visible;
    } catch { setPrepared([]); return []; }
  }, []);

  const prepare = useCallback(async (fixtureId: string) => {
    setRecord(null);setPrestart(null);
    try {
    const local = await getOfflineFixture(fixtureId);
    if (!navigator.onLine) {
      if (local) { setRecord(local); setMessage(local.pending ? "Unsynced score restored from this device." : "Offline scorer ready."); }
      if (!local) setMessage("This fixture was not prepared on this device. Connect once and open it from Fixtures.");
      return;
    }
    const preview = await fetch(`/api/admin/fixtures/prepare-offline?fixture=${encodeURIComponent(fixtureId)}`, { cache: "no-store" });
    const previewBody = await preview.json() as { match?: ScoringMatch; error?: string };
    if (!preview.ok || !previewBody.match) { setMessage(previewBody.error ?? "Fixture unavailable."); return; }
    if (!previewBody.match.actual_started_at) { setNow(Date.now());setPrestart(previewBody.match); setRecord(null); return; }
    setPrestart(null);
    const response = await fetch("/api/admin/fixtures/prepare-offline", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fixtureId, deviceId: deviceId() }), cache: "no-store" });
    const body = await response.json() as { fixture?: PreparedFixture; error?: string };
    if (!response.ok || !body.fixture) { setMessage(body.error ?? "Unable to prepare this fixture."); return; }
    const next = await savePreparedFixture(body.fixture);
    setRecord(next);
    await refreshPrepared();
    setMessage("Prepared and saved on this device. Airplane-mode scoring is ready.");
    if (navigator.storage?.persist) setPersistent(await navigator.storage.persist());
    } catch { setRecord(null);setMessage("Device preparation could not finish. Check your connection and browser storage, then reload to retry. Existing local checkpoints are retained."); }
  }, [refreshPrepared]);

  useEffect(() => {
    const initial = setTimeout(() => {
      if (requestedFixture) void prepare(requestedFixture);
      else void refreshPrepared().then(items => { if (items.length === 1) setRecord(items[0]); setMessage(items.length ? "Choose a prepared fixture." : "Open a fixture from the organiser workspace to prepare this device."); });
    }, 0);
    return () => clearTimeout(initial);
  }, [prepare, refreshPrepared, requestedFixture]);

  const sync = useCallback(async () => {
    if (!fixtureId || !navigator.onLine || syncingRef.current) return;
    syncingRef.current = true;
    setSyncing(true);
    try {
      let current = await getOfflineFixture(fixtureId);
      while (current?.pending && navigator.onLine) {
        const pending = current.pending;
        const response = await fetch("/api/admin/fixtures/sync", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
          fixtureId, deviceId: current.fixture.deviceId, baseVersion: current.fixture.serverVersion, checkpoints: [pending],
        }), cache: "no-store" });
        const body = await response.json() as { version?: number; error?: string; conflict?: boolean; leaseRevoked?: boolean };
        if (!response.ok || typeof body.version !== "number") {
          const failure = body.error ?? "Sync failed; the local score is safe.";
          if (body.leaseRevoked || body.conflict) setReconciliation(failure);
          const latest = await updateOfflineFixture(fixtureId, saved => ({ ...saved, syncError: failure }));
          if (latest) setRecord(previous => previous?.id === fixtureId && previous.localRevision <= latest.localRevision ? latest : previous);
          setMessage(failure);
          return;
        }
        const version = body.version;
        const latest = await updateOfflineFixture(fixtureId, saved => ({
          ...saved, fixture: { ...saved.fixture, serverVersion: version },
          pending: saved.pending?.clientMutationId === pending.clientMutationId ? null : saved.pending,
          lastSyncedAt: new Date().toISOString(), syncError: null,
        }));
        if (!latest) return;
        setRecord(previous => previous?.id === fixtureId && previous.localRevision <= latest.localRevision ? latest : previous);
        if (!latest.pending) {
          setMessage(latest.fixture.scoreTemplate === "cricket" && !latest.fixture.internalCricket
            ? "Synced privately. Reconcile with CricHeroes before publishing."
            : latest.status === "final" ? "Match finished. Final score synced to Live Ground." : "Synced to Live Ground.");
        }
        current = latest;
      }
    } catch {
      setMessage("Network unavailable. Score remains saved on this device.");
    } finally { syncingRef.current = false; setSyncing(false); }
  }, [fixtureId]);

  useEffect(() => {
    const initialSync = setTimeout(() => void sync(), 0);
    const connectivity = () => { setOnline(navigator.onLine); if (navigator.onLine) void sync(); };
    const visible = () => { if (document.visibilityState === "visible" && navigator.onLine) void sync(); };
    const workerMessage = (event: MessageEvent) => { if (event.data?.type === "SPANDAN_SYNC_SCORES") void sync(); };
    window.addEventListener("online", connectivity); window.addEventListener("offline", connectivity); document.addEventListener("visibilitychange", visible); navigator.serviceWorker?.addEventListener("message", workerMessage);
    return () => { clearTimeout(initialSync); window.removeEventListener("online", connectivity); window.removeEventListener("offline", connectivity); document.removeEventListener("visibilitychange", visible); navigator.serviceWorker?.removeEventListener("message", workerMessage); };
  }, [sync]);

  useEffect(() => {
    if (!record?.payload.clock_running || record.status !== "live") return;
    const timer = setInterval(() => setClockTick(value => value + 1), 1000);
    return () => clearInterval(timer);
  }, [record?.payload.clock_running, record?.status]);

  const commit = useCallback(async (payload: Record<string, unknown>, status = record?.status ?? "live", immediate = false) => {
    if (!record) return;
    if (!record.fixture.actualStartedAt) { setMessage("Start this match from Fixtures before scoring."); return; }
    const next = await updateOfflineFixture(record.id, latest => {
      if (latest.status === "cancelled" || (latest.status === "final" && status !== "final")) return latest;
      const score = status === "final" && latest.status !== "final" ? latest.payload : payload;
      const checkpoint = score.clock_running === true && status !== "live"
        ? { ...score, clock_seconds: matchClockSeconds(score, latest.fixture.scoreTemplate === "basketball"), clock_running: false, clock_started_at: null }
        : score;
      const nextRevision = latest.localRevision + 1;
      return {
        ...latest, payload: checkpoint, status, localRevision: nextRevision,
        history: [{ payload: latest.payload, status: latest.status }, ...latest.history].slice(0, 30),
        pending: { clientMutationId: crypto.randomUUID(), localRevision: nextRevision, scorePayload: checkpoint, status,
          provisional: latest.fixture.scoreTemplate === "cricket" && !latest.fixture.internalCricket, recordedAt: new Date().toISOString() },
        syncError: null,
      };
    });
    if (!next) { setMessage("This local match is unavailable. Reopen it from Fixtures and retry."); return; }
    setRecord(next);
    setMessage(next.status === "final" ? "Match finished on this device. Final score will sync when connected." : navigator.onLine ? "Saved on this device; sync queued." : "Saved on this device. Waiting for internet.");
    if ("serviceWorker" in navigator) {
      void navigator.serviceWorker.ready.then(registration => {
        const withSync = registration as ServiceWorkerRegistration & { sync?: { register(tag: string): Promise<void> } };
        return withSync.sync?.register("spandan-score-sync");
      }).catch(() => undefined);
    }
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => void sync(), immediate ? 0 : 10_000);
  }, [record, sync]);

  async function undo() {
    if (!record) return;
    const next = await updateOfflineFixture(record.id, latest => {
      if (!latest.history.length || latest.status === "final" || latest.status === "cancelled") return latest;
      const [previous, ...rest] = latest.history;
      const nextRevision = latest.localRevision + 1;
      return { ...latest, payload: previous.payload, status: previous.status, history: rest, localRevision: nextRevision,
        pending: { clientMutationId: crypto.randomUUID(), localRevision: nextRevision, scorePayload: previous.payload, status: previous.status,
          provisional: latest.fixture.scoreTemplate === "cricket" && !latest.fixture.internalCricket, recordedAt: new Date().toISOString() }, syncError: null };
    });
    if (!next || next.status === "final" || next.status === "cancelled") return;
    setRecord(next); setMessage("Previous local score restored; sync queued.");
    if (syncTimer.current) clearTimeout(syncTimer.current);
    syncTimer.current = setTimeout(() => void sync(), 0);
  }

  async function endMatch() {
    if (!record || ending || !window.confirm("End this match and save the final score?")) return;
    setEnding(true);
    try { await commit(record.payload, "final", true); }
    catch { setMessage("The final score could not be saved on this device. Try End Match again."); }
    finally { setEnding(false); }
  }

  function exportRecovery() {
    if (!record) return;
    const blob = new Blob([JSON.stringify({ format: "spandan-offline-score-v1", exportedAt: new Date().toISOString(), record }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob); const link = document.createElement("a"); link.href = url; link.download = `spandan-score-${record.id}.json`; link.click(); URL.revokeObjectURL(url);
  }

  async function importRecovery(file: File) {
    if (!navigator.onLine) { setMessage("Connect and sign in before importing a recovery file."); return; }
    if (file.size > 1_000_000) { setMessage("Recovery file is too large."); return; }
    try {
      const saved = JSON.parse(await file.text()) as { format?: string; record?: OfflineFixtureRecord };
      if (saved.format !== "spandan-offline-score-v1" || !saved.record?.id || !saved.record.payload || typeof saved.record.localRevision !== "number") throw new Error();
      const response = await fetch("/api/admin/fixtures/prepare-offline", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fixtureId: saved.record.id, deviceId: deviceId() }), cache: "no-store" });
      const body = await response.json() as { fixture?: PreparedFixture; error?: string };
      if (!response.ok || !body.fixture) { setMessage(body.error ?? "This signed-in account cannot restore that fixture."); return; }
      const restored: OfflineFixtureRecord = { ...saved.record, id: body.fixture.fixtureId, fixture: body.fixture, syncError: null };
      await putOfflineFixture(restored); setRecord(restored); await refreshPrepared();
      setMessage("Recovery restored after authorisation. Review the score, then sync.");
    } catch { setMessage("That is not a valid Spandan score recovery file."); }
  }

  async function release() {
    if (!record || record.pending || !navigator.onLine) { setMessage("Sync or export pending scores before releasing this device."); return; }
    const response = await fetch("/api/admin/fixtures/release-device", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fixtureId: record.id, deviceId: record.fixture.deviceId, force: false }) });
    if (!response.ok) { setMessage("Unable to release this scorer."); return; }
    await removeOfflineFixture(record.id); setRecord(null); await refreshPrepared(); setMessage("Device released. Another authorised scorer can now prepare this fixture.");
  }

  async function reconcileCricket() {
    if (!record || record.fixture.scoreTemplate !== "cricket" || record.fixture.internalCricket || record.pending) { setMessage("Sync the device score before reconciliation."); return; }
    try {
      const response = await fetch("/api/admin/fixtures/reconcile-cricket", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ fixtureId: record.id, url: cricHeroesUrl }) });
      const body = await response.json() as { error?: string };
      if (!response.ok) { setMessage(body.error ?? "Unable to reconcile cricket score."); return; }
      const next = { ...record, fixture: { ...record.fixture, scoreProvider: "cricheroes" as const, externalScoreUrl: cricHeroesUrl } };
      await putOfflineFixture(next); setRecord(next); setMessage("Reconciled. The score and official CricHeroes link are now public.");
    } catch { setMessage("Network unavailable. Reconciliation was not published."); }
  }

  if (prestart) return <section className={styles.empty}><h1>{prestart.participant_a_label} vs {prestart.participant_b_label}</h1><p>This match has not started. Start requires connectivity and is available only on its scheduled IST day.</p><MatchScoreAction match={prestart} now={now} onStarted={() => prepare(prestart.id)} /></section>;
  if (!record) return <section className={styles.empty}><h1>Offline scorer</h1><p>{message}</p>{prepared.map(item => <button key={item.id} onClick={() => setRecord(item)}>{item.fixture.participantALabel} vs {item.fixture.participantBLabel}</button>)}<label className={styles.importButton}>Import authorised recovery<input type="file" accept="application/json,.json" onChange={event => { const file = event.target.files?.[0]; if (file) void importRecovery(file); }} /></label></section>;
  if (reconciliation) return <section className={styles.empty}><h1>Scorer transfer detected</h1><p>{reconciliation}</p><p>This device will not overwrite the replacement scorer. Download its recovery copy for an administrator to reconcile.</p><button type="button" onClick={exportRecovery}>Download recovery copy</button></section>;

  const f = record.fixture; const p = record.payload;
  const finished = record.status === "final";
  const cancelled = record.status === "cancelled";
  const correcting = correctionFixture === record.id;
  const locked = ending || cancelled || (finished && !correcting);
  if(eventMethod({title:f.eventTitle,operating_method:f.operatingMethod})!=="live_matches")return <section className={styles.empty}><h1>Live scoring unavailable</h1><p>This event uses its fixtures or official results workspace. Older local checkpoints are retained for recovery.</p><a href={`/admin/fixtures?event=${f.eventId}`}>Open event workspace</a><button type="button" onClick={exportRecovery}>Download retained recovery copy</button></section>;
  const lawnTennis=/tennis/i.test(f.eventTitle)&&!/table/i.test(f.eventTitle);
  if (!f.actualStartedAt) return <section className={styles.empty}><h1>Match has not started</h1><p>Start this match from Fixtures on its scheduled day before scoring.</p><a href={`/admin/fixtures?event=${f.eventId}`}>Open fixtures</a><button type="button" onClick={exportRecovery}>Download recovery copy</button></section>;
  const change = (key: string, value: unknown) => void commit({ ...p, [key]: value });
  return <div className={styles.console}>
    <section className={`${styles.connection} ${online ? styles.online : styles.offline}`} role="status">
      <strong>{online ? "Online" : "Offline — scoring continues"}</strong><span>{record.pending ? "1 local checkpoint waiting" : "All changes synced"}</span>
    </section>
    {persistent === false && <p className={styles.warning}>Persistent storage was not granted. Keep this installed app on the device and download a recovery copy.</p>}
    <header className={styles.matchHeader}><div><p>{f.eventTitle} · {f.stage}</p><h1>{f.participantALabel} <span>vs</span> {f.participantBLabel}</h1><small>{f.venue ?? "Venue to be confirmed"}</small></div><details className={styles.syncState}><summary>Sync details</summary><b>Local r{record.localRevision}</b><span>Server v{f.serverVersion}</span></details></header>

    <div className={styles.statusRow}>
      <label>Status <select aria-label="Match status" value={record.status} disabled={finished || cancelled || ending} onChange={event => void commit(p, event.target.value as ScoreStatus, true)}><option value="live">Live</option><option value="paused">Paused</option><option value="final" disabled>Finished</option><option value="cancelled">Cancelled</option></select></label>
      {!finished && !cancelled && <button className={styles.endMatch} type="button" disabled={ending} onClick={() => void endMatch()}>{ending ? "Ending…" : "End Match"}</button>}
      {finished && <button type="button" onClick={() => setCorrectionFixture(correcting ? null : record.id)}>{correcting ? "Lock final score" : "Correct final score"}</button>}
      <button type="button" onClick={() => void undo()} disabled={!record.history.length || finished || cancelled || ending}>Undo</button>
      <button type="button" onClick={() => void sync()} disabled={!record.pending || !online || syncing}>{syncing ? "Syncing…" : "Sync now"}</button>
    </div>

    <fieldset className={styles.scoreFields} disabled={locked}>
    {f.scoreTemplate === "cricket" && <><label className={styles.innings}>Innings<select value={String(p.innings ?? "First innings")} onChange={event => change("innings", event.target.value)}><option>First innings</option><option>Second innings</option></select></label><div className={styles.cricketGrid}>{["A","B"].map(side => <section key={side} className={styles.teamControl}><h3>{side === "A" ? f.participantALabel : f.participantBLabel}</h3><div className={styles.fieldRow}><label>Runs<input inputMode="numeric" value={String(p[`team${side}_runs`] ?? 0)} onChange={e => change(`team${side}_runs`, e.target.value)} /></label><label>Wickets<input inputMode="numeric" value={String(p[`team${side}_wickets`] ?? 0)} onChange={e => change(`team${side}_wickets`, e.target.value)} /></label><label>Overs<input inputMode="decimal" value={String(p[`team${side}_overs`] ?? "0.0")} onChange={e => change(`team${side}_overs`, e.target.value)} /></label></div></section>)}</div></>}
    {f.scoreTemplate === "football" && <div className={styles.scoreGrid}><ScoreControl label={f.participantALabel} value={number(p,"teamA_goals")} onChange={v => change("teamA_goals",String(v))}/><ScoreControl label={f.participantBLabel} value={number(p,"teamB_goals")} onChange={v => change("teamB_goals",String(v))}/></div>}
    {f.scoreTemplate === "basketball" && <div className={styles.scoreGrid}><ScoreControl label={f.participantALabel} value={number(p,"teamA_score")} steps={[1,2,3]} onChange={v => change("teamA_score",String(v))}/><ScoreControl label={f.participantBLabel} value={number(p,"teamB_score")} steps={[1,2,3]} onChange={v => change("teamB_score",String(v))}/></div>}
    {f.scoreTemplate === "football" && <><label className={styles.innings}>Match phase<select value={String(p.period ?? "First half")} onChange={e => change("period", e.target.value)}>{["First half", "Half-time", "Second half", "Extra time", "Penalties"].map(value => <option key={value}>{value}</option>)}</select></label><label className={styles.summary}>Penalty shootout (if needed)<input maxLength={160} value={String(p.penalties ?? "")} onChange={e => change("penalties", e.target.value)} placeholder="e.g. 4–3" /></label></>}
    {f.scoreTemplate === "basketball" && <label className={styles.innings}>Quarter<select value={String(p.quarter ?? "Q1")} onChange={e => change("quarter", e.target.value)}>{["Q1", "Q2", "Q3", "Q4", "Overtime"].map(value => <option key={value}>{value}</option>)}</select></label>}
    {(f.scoreTemplate === "football" || f.scoreTemplate === "basketball") && <ClockControl payload={p} countdown={f.scoreTemplate === "basketball"} live={record.status === "live"} commit={payload => void commit(payload, record.status, true)} />}
    {(f.scoreTemplate === "badminton" || f.scoreTemplate === "set_based") && <><p>{lawnTennis ? "Current set · games" : "Current set · points"}</p><div className={styles.scoreGrid}><ScoreControl label={f.participantALabel} value={number(p,"teamA_points")} onChange={v => change("teamA_points",String(v))}/><ScoreControl label={f.participantBLabel} value={number(p,"teamB_points")} onChange={v => change("teamB_points",String(v))}/></div><button className={styles.finishSet} type="button" disabled={number(p,"teamA_points")===number(p,"teamB_points") || (Array.isArray(p.sets) ? p.sets.length : 0)>=Number(p.best_of ?? 3)} onClick={() => void commit({ ...p, sets: [...(Array.isArray(p.sets) ? p.sets : []), { teamA:number(p,"teamA_points"),teamB:number(p,"teamB_points") }], teamA_points:"0",teamB_points:"0" }, record.status, true)}>Finish current set</button></>}
    {(f.scoreTemplate === "badminton" || f.scoreTemplate === "set_based") && <><label className={styles.innings}>Best of<select value={String(p.best_of ?? 3)} onChange={e => change("best_of", Number(e.target.value))}>{[1,3,5,7,9].map(value => <option key={value} value={value}>{value} sets</option>)}</select></label>{Array.isArray(p.sets) && p.sets.length > 0 && <p className={styles.sets}>Completed sets: {p.sets.map((set, index) => { const s = set as { teamA: number; teamB: number }; return <span key={index}>{s.teamA}–{s.teamB}</span>; })}</p>}</>}
    {f.scoreTemplate === "generic" && !/chess/i.test(f.eventTitle) && <div className={styles.scoreGrid}><ScoreControl label={f.participantALabel} value={number(p,"teamA_score")} onChange={v => change("teamA_score",String(v))}/><ScoreControl label={f.participantBLabel} value={number(p,"teamB_score")} onChange={v => change("teamB_score",String(v))}/></div>}
    {["generic", "badminton", "set_based"].includes(f.scoreTemplate) && <label className={styles.summary}>Outcome<select aria-label="Match outcome" value={String(p.winner ?? "")} onChange={e => change("winner", e.target.value)}><option value="">Select outcome</option><option>{f.participantALabel}</option><option>{f.participantBLabel}</option>{f.scoreTemplate === "generic" && <option value="Draw">Draw</option>}</select></label>}

    <label className={styles.summary}>Ground update / outcome<textarea maxLength={500} value={String(p.summary ?? "")} onChange={e => change("summary",e.target.value)} placeholder="Short public match update" /></label>
    </fieldset>
    {f.scoreTemplate === "cricket" && !f.internalCricket && <div className={styles.providerNote}><p>CricHeroes is the official cricket source. Offline scores stay private until this device score is checked against the official scorecard.</p><div className={styles.providerForm}><input type="url" value={cricHeroesUrl} onChange={event => setCricHeroesUrl(event.target.value)} placeholder="https://cricheroes.com/…"/><button type="button" disabled={Boolean(record.pending) || !online || !cricHeroesUrl} onClick={() => void reconcileCricket()}>Reconciled &amp; publish</button></div></div>}
    <footer className={styles.actions}><button type="button" onClick={exportRecovery}>Download recovery copy</button><label className={styles.importButton}>Import recovery<input type="file" accept="application/json,.json" onChange={event => { const file = event.target.files?.[0]; if (file) void importRecovery(file); }} /></label><button type="button" onClick={() => void release()}>Release this device</button></footer>
    <p className={styles.message} aria-live="polite">{message}</p>
  </div>;
}

function ClockControl({ payload, countdown, live, commit }: { payload: Record<string, unknown>; countdown: boolean; live: boolean; commit: (payload: Record<string, unknown>) => void }) {
  const seconds = matchClockSeconds(live ? payload : { ...payload, clock_running: false }, countdown);
  const running = live && payload.clock_running === true;
  const update = (nextSeconds: number, nextRunning = running) => commit({ ...payload, clock_seconds: Math.max(0, nextSeconds), clock_running: nextRunning, clock_started_at: nextRunning ? new Date().toISOString() : null });
  return <section className={styles.clock}><p>{countdown ? "Game clock" : "Match clock"}</p><strong>{formatMatchClock(seconds)}</strong>{live && <div><button type="button" onClick={() => update(seconds, !running)}>{running ? "Pause clock" : "Start clock"}</button><button type="button" onClick={() => update(seconds - 60)}>−1 min</button><button type="button" onClick={() => update(seconds + 60)}>+1 min</button></div>}</section>;
}
