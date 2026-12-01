import { headToHead, roundResults, type Round } from "@/lib/manual-rounds";
import { registrationTime } from "@/lib/registration-status";
import { coalesceCached, PUBLIC_CACHE_TAGS } from "@/server/public-cache";
import { createPublicClient } from "@/server/supabase/public";

export async function QuickRoundResults({ eventId }: { eventId: string }) {
  const rounds = await coalesceCached(`public-quick-rounds:${eventId}`, [PUBLIC_CACHE_TAGS.eventDetail], 30, async () => {
    const { data, error } = await createPublicClient().rpc("get_public_manual_rounds", { p_event_id: eventId });
    return error ? [] : data as Round[];
  });
  if (!rounds.length) return null;

  return <section className="event-rules" aria-labelledby="quick-round-title">
    <h2 id="quick-round-title">Matches &amp; round results</h2>
    {rounds.map(round => <article key={round.id}>
      <h3>{round.title}</h3>
      <p>{registrationTime(round.starts_at)}{round.venue ? ` · ${round.venue}` : ""} · {round.state === "final" ? "Finished" : round.state === "live" ? "Live" : "Scheduled"}</p>
      {round.entries.length > 0 && <ul>{roundResults(round).map(entry => <li key={entry.name}>
        {entry.rank ? `#${entry.rank} · ` : ""}{entry.name}
        {round.kind === "lobby" && entry.eliminations != null ? ` · ${entry.eliminations} eliminations` : ""}
        {entry.mark != null && ` · ${entry.mark}${round.kind === "track" ? " s" : round.kind === "field" ? " m" : round.kind === "marks" ? " marks" : ""}`}
        {entry.status && entry.status !== "ok" && ` · ${entry.status === "foul" ? "Foul / no mark" : entry.status.toUpperCase()}`}
      </li>)}</ul>}
      {headToHead(round.kind) && round.outcome && <p><strong>{round.outcome === "draw" ? "Draw" : `Winner: ${round.entries[round.outcome === "a" ? 0 : 1]?.name}`}</strong></p>}
    </article>)}
  </section>;
}
