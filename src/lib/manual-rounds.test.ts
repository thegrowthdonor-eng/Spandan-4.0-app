import assert from "node:assert/strict";
import test from "node:test";
import { roundResults, type Round } from "./manual-rounds";

const base = { id: "r", title: "Final", venue: null, starts_at: "2026-12-01T10:00:00Z", version: 1, state: "final", outcome: null } as const;
test("track uses the fastest mark and shares tied ranks, excluding DNF", () => {
  const round: Round = { ...base, kind: "track", entries: [
    { name: "A", value: 12 }, { name: "B", status: "dnf" }, { name: "C", value: 11 }, { name: "D", value: 11 },
  ] };
  assert.deepEqual(roundResults(round).map(({ name, rank }) => [name, rank]), [["C",1],["D",1],["A",3],["B",null]]);
});

test("field uses the best valid attempt and lobby uses entered placement", () => {
  const field: Round = { ...base, kind: "field", entries: [{ name: "A", attempts: [3, null, 5] }, { name: "B", attempts: [4, 4.5] }] };
  assert.deepEqual(roundResults(field).map(row => row.mark), [5, 4.5]);
  const lobby: Round = { ...base, kind: "lobby", entries: [{ name: "A", placement: 2, eliminations: 20 }, { name: "B", placement: 1, eliminations: 3 }] };
  assert.deepEqual(roundResults(lobby).map(row => row.name), ["B", "A"]);
});
