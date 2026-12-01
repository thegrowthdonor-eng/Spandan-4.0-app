import Link from "next/link";
import { redirect } from "next/navigation";
import { hasPublicSupabaseConfiguration } from "@/server/env";
import { createRequestClient } from "@/server/supabase/server";
import { getManagementSummary } from "@/server/management";
import { competitionEventsFromSummary } from "@/lib/management";
import { loadEventFixtures } from "@/server/competition/fixtures";
import { FixturesClient, type FixtureEntrant } from "./fixtures-client";
import { AdminEventPicker } from "@/components/admin/event-picker";
import { CompetitionWorkspacePanel } from "@/components/admin/competition-workspace";
import type { CompetitionWorkspace } from "@/lib/competition";
import type { TeamWorkspaceData } from "@/lib/team-contracts";
import type { ManualRosterData } from "./manual-roster";
import type { ManualSession } from "@/lib/manual-event-sessions";
import type { RoundWorkspace } from "@/lib/manual-rounds";
import { QuickRounds } from "./quick-rounds";
import "./fixtures.css";

export const dynamic = "force-dynamic";

type ManagedEvent = {
  id: string;
  title: string;
  category: string;
  format: string;
  state: string;
  score_template?: string;
};

export default async function FixturesPage({
  searchParams,
}: {
  searchParams: Promise<{ event?: string }>;
}) {
  if (!hasPublicSupabaseConfiguration()) {
    return (
      <main className="fixtures-page">
        <section className="fixture-empty">Fixture setup is not connected.</section>
      </main>
    );
  }

  const summary = await getManagementSummary();
  if (!summary) {
    const client = await createRequestClient();
    if (!(await client.auth.getUser()).data.user) redirect("/account");
    return (
      <main className="fixtures-page">
        <section className="fixture-empty">Competition workspace is temporarily unavailable.</section>
      </main>
    );
  }

  const events = competitionEventsFromSummary(summary) as ManagedEvent[];

  if (!events.length) {
    return (
      <main className="fixtures-page">
        <header className="fixtures-header">
          <Link className="wordmark" href="/">
            Spandan <span>4.0</span>
          </Link>
          <div className="header-nav-links">
            <Link href="/admin">Organiser Hub</Link>
          </div>
        </header>
        <section className="fixture-empty-state">
          <p className="eyebrow">Fixtures & Live Scores</p>
          <h2>No Assigned Events</h2>
          <p>You do not currently have any events assigned to your organiser profile. As an organiser or event head, your assigned events will show up here once configured.</p>
          <div className="empty-actions">
            <Link href="/admin" className="empty-action-primary">← Return to Organiser Hub</Link>
            <Link href="/admin/events" className="empty-action-secondary">Event Catalogue & Rules →</Link>
          </div>
        </section>
      </main>
    );
  }

  const wanted = (await searchParams).event;
  if (wanted && !events.some(event => event.id === wanted)) return <main className="portal-unavailable"><h1>Event unavailable</h1><p>This event is outside your responsibility or has been removed.</p><Link href="/admin">Back to my workspace</Link></main>;
  const selected = events.find((event) => event.id === wanted) ?? events[0];

  const client = await createRequestClient();
  const [
    { fixtures, error: fixturesError },
    { data: participantData, error: participantError },
    { data: teamData, error: teamError },
    { data: eventDetails, error: detailsError },
    { data: workspace, error: workspaceError },
  ] = await Promise.all([
    loadEventFixtures(client, selected.id),
    client.rpc("list_result_participants", { p_event_id: selected.id }),
    selected.format !== "solo" ? client.rpc("get_team_workspace", { p_event_id: selected.id }) : Promise.resolve({ data: null, error: null }),
    client.from("events").select("venue, starts_at, ends_at, score_template,operating_method,registration_source,result_unit").eq("id", selected.id).single(),
    client.rpc("competition_workspace", { p_event_id: selected.id }),
  ]);
  const supportsSessions = eventDetails?.operating_method === "results_only" || eventDetails?.operating_method === "programme";
  const [manual, sessions, manualTeams, quickRounds] = await Promise.all([
    eventDetails?.registration_source === "whatsapp"
      ? client.rpc("manual_event_roster", { p_event_id: selected.id }) : Promise.resolve({ data: null, error: null }),
    supportsSessions
      ? client.rpc("manual_event_sessions", { p_event_id: selected.id }) : Promise.resolve({ data: null, error: null }),
    client.from("manual_fixture_teams").select("name,batch_label").eq("event_id", selected.id).order("batch_label"),
    eventDetails?.operating_method === "live_matches"
      ? Promise.resolve({ data: null, error: null })
      : client.rpc("get_manual_round_workspace", { p_event_id: selected.id }),
  ]);
  const quick = quickRounds.data as RoundWorkspace | null;
  const teams = teamData as TeamWorkspaceData | null;
  const participants = ((participantData ?? []) as FixtureEntrant[]).map(participant => {
    const group = teams?.groups.find(group => group.id === participant.target_id);
    return { ...participant, leader: group?.members.find(member => member.studentId === group.captainId)?.fullName, members: group?.members.map(member => `${member.fullName}${member.batchLabel ? ` · Batch ${member.batchLabel}` : ""}${member.roll ? ` · Roll ${member.roll}` : ""}`) };
  });
  const defaultVenue = eventDetails?.venue ?? "";

  return (
    <main className="fixtures-page">
      <header className="fixtures-header">
        <Link className="wordmark" href="/">
          Spandan <span>4.0</span>
        </Link>
        <div className="header-nav-links">
          <Link href="/admin">Organiser Hub</Link>
          <Link href={`/admin/review?event=${selected.id}`}>Review Queue</Link>
          <Link href="/my-fest">My Fest</Link>
        </div>
      </header>

      <section className="fixtures-intro">
        <p className="eyebrow">Competition operations</p>
        <h1>Competition &amp; Schedule</h1>
        <p>Fixtures, final results or public voting — the controls your event needs.</p>
      </section>

      <AdminEventPicker events={events} selectedId={selected.id} basePath="/admin/fixtures" />
      {quick?.kind && <div className="fx-workspace"><QuickRounds key={selected.id} kind={quick.kind} initial={quick.rounds}
        event={{ ...selected, venue: defaultVenue, starts_at: eventDetails?.starts_at }} /></div>}

      {workspaceError && <p role="alert">Competition settings unavailable. Existing match operations remain accessible.</p>}
      {
        <CompetitionWorkspacePanel key={selected.id} initial={(workspace ?? { event: { ...selected,operating_method:eventDetails?.operating_method, registration_enabled:true },staff:true,settings:null,candidates:[],sessions:[],entries:[],rounds:[],placements:[] }) as CompetitionWorkspace}>
        {fixturesError && !supportsSessions && eventDetails?.operating_method !== "voting" ? <p role="alert">Match operations unavailable. Refresh to retry.</p> :
        <FixturesClient
          key={selected.id}
          event={{
            ...selected,
            registrationSource: eventDetails?.registration_source,
            resultUnit: eventDetails?.result_unit,
            operating_method:eventDetails?.operating_method,
            score_template: eventDetails?.score_template ?? selected.score_template,
            venue: defaultVenue,
            starts_at: eventDetails?.starts_at ?? null,
            ends_at: eventDetails?.ends_at ?? null,
          }}
          fixtures={fixtures}
          participants={participants}
          manualRoster={manual.data as ManualRosterData | null}
          manualTeams={manualTeams.data ?? []}
          manualSessions={sessions.data as ManualSession[] | null}
          sessionError={Boolean(sessions.error)}
          rosterError={!!(participantError || detailsError || manual.error || !eventDetails || (eventDetails.registration_source !== "whatsapp" && (teamError || (selected.format !== "solo" && !teams))))}
          isMainAdmin={summary.isAdmin}
        />}
        </CompetitionWorkspacePanel>
      }
    </main>
  );
}
