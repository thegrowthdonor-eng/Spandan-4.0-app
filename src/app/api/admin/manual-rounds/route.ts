import { NextResponse } from "next/server";
import { manualRoundCommand } from "@/lib/manual-rounds";
import { hasPublicSupabaseConfiguration } from "@/server/env";
import { invalidatePublicTags, PUBLIC_CACHE_TAGS } from "@/server/public-cache";
import { createRequestClient } from "@/server/supabase/server";

const headers = { "Cache-Control": "no-store" };
const fail = (error: string, status: number) => NextResponse.json({ error }, { status, headers });

export async function POST(request: Request) {
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) return fail("Invalid request origin.", 403);
  if (!hasPublicSupabaseConfiguration()) return fail("Manual rounds are unavailable.", 503);
  let input: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 120000) return fail("Round payload is too large.", 413);
    input = JSON.parse(raw);
  } catch { return fail("Check the round details.", 400); }
  const parsed = manualRoundCommand.safeParse(input);
  if (!parsed.success) return fail("Check the round name, entrant names and scores.", 400);
  const client = await createRequestClient();
  if (!(await client.auth.getUser()).data.user) return fail("Sign in to manage rounds.", 401);
  const value = parsed.data;
  const { data, error } = await client.rpc("save_manual_round", {
    p_event_id: value.eventId, p_id: value.id, p_version: value.version, p_action: value.action,
    p_title: value.title, p_venue: value.venue, p_starts_at: value.startsAt, p_entries: value.entries, p_outcome: value.outcome,
  });
  if (error) {
    if (error.code === "42501") return fail("You are not assigned to this event.", 403);
    if (error.code === "PT409") return fail(error.message, 409);
    if (error.code === "22023") return fail(error.message, 400);
    return fail("Unable to save the round. Retry from this form.", 503);
  }
  invalidatePublicTags(PUBLIC_CACHE_TAGS.eventDetail);
  return NextResponse.json({ round: data }, { headers });
}
