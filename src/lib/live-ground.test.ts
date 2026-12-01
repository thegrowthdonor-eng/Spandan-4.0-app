import assert from "node:assert/strict";
import test from "node:test";
import { formatLiveScore, recentLiveGroundItems, type LiveGroundItem } from "./live-ground";

const final: LiveGroundItem = {
  id: "football", kind: "fixture", title: "Team A vs Team B", subtitle: null, category: "sport",
  venue: null, startsAt: null, endsAt: null, status: "final", updatedAt: "2026-12-01T12:00:00Z",
  participantA: "Team A", participantB: "Team B", scoreTemplate: "football", scorePayload: { teamA_goals: 1, teamB_goals: 1 },
};

test("finished scores stand apart from fixtures that have yet to start", () => {
  assert.equal(formatLiveScore(final), "1 – 1 · Draw");
  assert.equal(formatLiveScore({ ...final, status: "scheduled", scorePayload: null }), "Match scheduled");
  assert.equal(formatLiveScore({ ...final, scorePayload: null }), "Final score awaiting publication");
});

test("finished matches with saved scores survive a full Recently finished list", () => {
  const programmes: LiveGroundItem[] = Array.from({ length: 6 }, (_, i) => ({
    ...final, id: `programme-${i}`, kind: "programme", status: "completed",
    scorePayload: null, updatedAt: "2026-12-01T13:00:00Z",
  }));
  assert.equal(recentLiveGroundItems([...programmes, final])[0]?.id, final.id);
});
