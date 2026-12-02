import { FestTopNav } from "@/components/spandan-branding";
import { hasPublicSupabaseConfiguration } from "@/server/env";
import { getPublicLiveGround } from "@/server/live-ground";
import { LiveGroundClient } from "./live-ground-client";
import "../public-info.css";

export const metadata = { title: "Live Ground | SPANDAN 4.0", description: "Live scores, current programmes and upcoming calls from the SPANDAN 4.0 ground desk." };
export const revalidate = 60;

export default async function LivePage() {
  const initialData = hasPublicSupabaseConfiguration()
    ? await getPublicLiveGround().then(result => result.payload).catch(() => null)
    : null;
  return <main className="public-page">
    <FestTopNav activePage="live" />
    <section className="public-hero"><p className="eyebrow">Live Ground</p><h1>Live scores and results</h1><p>Follow matches and final scores. Open to everyone.</p></section>
    <section className="public-content"><LiveGroundClient initialData={initialData} /></section>
  </main>;
}
