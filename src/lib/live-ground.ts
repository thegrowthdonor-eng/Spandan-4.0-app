export type LiveGroundStatus = "scheduled" | "live" | "paused" | "final" | "completed" | "cancelled";

export type LiveGroundItem = {
  id: string;
  kind: "fixture" | "programme" | "competition";
  eventId?:string;
  title: string;
  subtitle: string | null;
  category: string;
  venue: string | null;
  startsAt: string | null;
  endsAt: string | null;
  status: LiveGroundStatus;
  updatedAt: string | null;
  participantA?: string;
  participantB?: string;
  scoreTemplate?: string;
  scorePayload?: Record<string, unknown> | null;
  scoreProvider?: "internal" | "cricheroes";
  externalScoreUrl?: string | null;
  eventSlug?: string | null;
  updateNote?: string | null;
};

export type LiveGroundPayload = { ok: true; serverTime: string; live: LiveGroundItem[]; upcoming: LiveGroundItem[]; recent: LiveGroundItem[] };

function scoreLine(item: LiveGroundItem) {
  const score = item.scorePayload;
  if (!score) {
    if (item.updateNote) return item.updateNote;
    if (item.status === "scheduled") return "Match scheduled";
    if (item.status === "final" || item.status === "completed") return "Final score awaiting publication";
    return "Score pending";
  }
  if (item.scoreTemplate === "cricket") return `${score.teamA_runs ?? 0}/${score.teamA_wickets ?? 0} (${score.teamA_overs ?? "0.0"}) · ${score.teamB_runs ?? 0}/${score.teamB_wickets ?? 0} (${score.teamB_overs ?? "0.0"})`;
  if (item.scoreTemplate === "football") return `${score.teamA_goals ?? 0} – ${score.teamB_goals ?? 0}`;
  if (item.scoreTemplate === "generic" && typeof score.winner === "string" && score.winner) return score.winner === "Draw" ? "Draw" : `Winner: ${score.winner}`;
  if (item.scoreTemplate === "basketball" || item.scoreTemplate === "generic") return `${score.teamA_score ?? 0} – ${score.teamB_score ?? 0}`;
  if (item.scoreTemplate === "set_based" || item.scoreTemplate === "badminton") {
    if (Array.isArray(score.sets)) return score.sets.map(set => { const value = set as { teamA?: number; teamB?: number }; return `${value.teamA ?? 0}–${value.teamB ?? 0}`; }).join(" · ") || `${score.teamA_points ?? 0} – ${score.teamB_points ?? 0}`;
    return [score.set1, score.set2, score.set3].filter(Boolean).join(" · ");
  }
  return typeof score.summary === "string" && score.summary ? score.summary : item.updateNote ?? "Update pending";
}

export function recentLiveGroundItems(items: LiveGroundItem[], limit = 6) {
  const hasScore = (item: LiveGroundItem) => item.kind === "fixture" && Boolean(item.scorePayload);
  return [...items].sort((a, b) => Number(hasScore(b)) - Number(hasScore(a))
    || new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime()).slice(0, limit);
}

export function formatLiveScore(item: LiveGroundItem) {
  const line = scoreLine(item);
  const s = item.scorePayload;
  if (item.status !== "final" || !s || !item.participantA || !item.participantB || line.startsWith("Winner:") || line === "Draw") return line;
  let outcome = s.winner;
  if (!outcome) {
    let margin: number | undefined;
    if (item.scoreTemplate === "football") {
      margin = Number(s.teamA_goals) - Number(s.teamB_goals);
      const penalties = typeof s.penalties === "string" ? /^\s*(\d+)\s*[-–:]\s*(\d+)\s*$/.exec(s.penalties) : null;
      if (margin === 0 && penalties) margin = Number(penalties[1]) - Number(penalties[2]);
    } else if (item.scoreTemplate === "cricket") margin = Number(s.teamA_runs) - Number(s.teamB_runs);
    else if (item.scoreTemplate === "basketball" || item.scoreTemplate === "generic") margin = Number(s.teamA_score) - Number(s.teamB_score);
    else if (Array.isArray(s.sets) && s.sets.length) margin = s.sets.reduce((difference, set) => difference + Math.sign(Number(set.teamA) - Number(set.teamB)), 0);
    if (margin !== undefined && Number.isFinite(margin)) outcome = margin > 0 ? item.participantA : margin < 0 ? item.participantB : "Draw";
  }
  return outcome === "Draw" ? `${line} · Draw` : outcome === item.participantA || outcome === item.participantB ? `${line} · Winner: ${outcome}` : line;
}
