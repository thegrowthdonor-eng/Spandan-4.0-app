import { NextResponse } from "next/server";
import { hasPublicSupabaseConfiguration } from "@/server/env";
import { getPublicLiveGround } from "@/server/live-ground";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const cacheHeaders = { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=60" };

export async function GET(request: Request) {
  if (!hasPublicSupabaseConfiguration()) return NextResponse.json({ ok: false, error: "Live Ground unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  try {
    const { payload, etag } = await getPublicLiveGround();
    const headers = { ...cacheHeaders, ETag: etag };
    if (request.headers.get("if-none-match") === etag) return new NextResponse(null, { status: 304, headers });
    return NextResponse.json(payload, { headers });
  } catch {
    return NextResponse.json({ ok: false, error: "Live Ground temporarily unavailable." }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
