import { z } from "zod";

export type RoundKind = "chess" | "goals" | "match" | "lobby" | "track" | "field" | "marks" | "programme";
export const headToHead = (kind: RoundKind) => kind === "chess" || kind === "goals" || kind === "match";
export const roundLabels: Record<RoundKind, string> = {
  chess: "Chess pairing", goals: "Football game", match: "Match", lobby: "Lobby round",
  track: "Heat", field: "Field round", marks: "Judged round", programme: "Programme item",
};
const entry = z.object({
  name: z.string().trim().min(1).max(120),
  value: z.number().min(0).max(999999).optional(),
  status: z.enum(["ok","dns","dnf","foul"]).optional(),
  attempts: z.array(z.number().min(0).max(999.999).nullable()).max(12).optional(),
  placement: z.number().int().min(1).max(100).optional(),
  eliminations: z.number().int().min(0).max(9999).optional(),
}).strict();
const outcome = z.enum(["a", "b", "draw"]);
export const manualRoundCommand = z.object({
  eventId: z.string().uuid(), id: z.string().uuid(), version: z.number().int().min(0).nullable(),
  action: z.enum(["schedule","start","save","publish"]),
  title: z.string().trim().min(1).max(100), venue: z.string().trim().max(160),
  startsAt: z.iso.datetime().nullable(), entries: z.array(entry).max(100), outcome: outcome.nullable(),
}).strict();
export type RoundEntry = z.infer<typeof entry>;
export type Round = {
  id: string; kind: RoundKind; title: string; venue: string | null; starts_at: string;
  version: number; state: "scheduled" | "live" | "final"; entries: RoundEntry[]; outcome: z.infer<typeof outcome> | null;
};
export type RoundWorkspace = { kind: RoundKind | null; rounds: Round[] };

export function roundResults(round: Round) {
  const rows = round.entries.map(item => {
    const validAttempts = (item.attempts ?? []).filter((value): value is number => value !== null);
    const mark = round.kind === "field" ? validAttempts.length ? Math.max(...validAttempts) : undefined : item.value;
    const metric = round.kind === "lobby" ? item.placement : item.status && item.status !== "ok" ? undefined : mark;
    return { ...item, mark, metric };
  });
  if (headToHead(round.kind)) return rows.map(row => ({ ...row, rank: null }));
  const ascending = round.kind === "track" || round.kind === "lobby";
  rows.sort((a, b) => a.metric == null ? b.metric == null ? 0 : 1 : b.metric == null ? -1 : ascending ? a.metric - b.metric : b.metric - a.metric);
  let rank = 0;
  return rows.map((row, index) => {
    if (row.metric !== rows[index - 1]?.metric) rank = index + 1;
    return { ...row, rank: row.metric == null ? null : rank };
  });
}
