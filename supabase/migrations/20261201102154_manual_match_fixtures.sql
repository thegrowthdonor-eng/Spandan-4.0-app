alter table public.fixtures add column manual_request_id uuid unique;
alter table public.fixtures drop constraint fixture_referenced_sides;
alter table public.fixtures add constraint fixture_referenced_sides check (
  (manual_request_id is not null and num_nonnulls(participant_a_application_id,participant_b_application_id,participant_a_group_id,participant_b_group_id)=0)
  or (manual_request_id is null and num_nonnulls(participant_a_application_id,participant_a_group_id)=1
    and num_nonnulls(participant_b_application_id,participant_b_group_id)=1
    and (participant_a_application_id is null)=(participant_b_application_id is null)
    and coalesce(participant_a_application_id,participant_a_group_id)<>coalesce(participant_b_application_id,participant_b_group_id)));

create table public.manual_fixture_teams (
  event_id uuid not null references public.events(id) on delete cascade,
  name text not null check(char_length(btrim(name)) between 1 and 120),
  batch_label text not null check(char_length(btrim(batch_label)) between 1 and 25),
  primary key(event_id,name)
);
alter table public.manual_fixture_teams enable row level security;
revoke all on public.manual_fixture_teams from public,anon,authenticated;
grant select on public.manual_fixture_teams to authenticated;
grant all on public.manual_fixture_teams to service_role;
create policy manual_fixture_team_staff_read on public.manual_fixture_teams for select to authenticated using (public.can_manage_event(event_id));

do $$
declare original text; patched text;
begin
  original := pg_get_functiondef('public.guard_fixture_roster()'::regprocedure);
  patched := replace(original, '  if tg_op=''UPDATE'' then', $patch$
  if tg_op='UPDATE' and new.manual_request_id is distinct from old.manual_request_id then
    raise exception 'Fixture entry source cannot change.' using errcode='22023';
  end if;
  if new.manual_request_id is not null then
    if tg_op='UPDATE' then
      if row(new.event_id,new.participant_a_label,new.participant_b_label)
        is distinct from row(old.event_id,old.participant_a_label,old.participant_b_label) then
        raise exception 'Manual fixture opponents cannot be changed.' using errcode='22023';
      end if;
      if not (old.actual_started_at is null and new.actual_started_at is not null) then return new; end if;
    end if;
    select * into e from public.events where id=new.event_id for update;
    if not found or e.operating_method <> 'live_matches' or e.state in ('draft','cancelled','completed') then
      raise exception 'This event is not available for manual matches.' using errcode='22023';
    end if;
    new.participant_a_label := btrim(new.participant_a_label);
    new.participant_b_label := btrim(new.participant_b_label);
    if char_length(new.participant_a_label) not between 1 and 160 or char_length(new.participant_b_label) not between 1 and 160
      or lower(regexp_replace(new.participant_a_label,'[[:space:]]+',' ','g'))=lower(regexp_replace(new.participant_b_label,'[[:space:]]+',' ','g')) then
      raise exception 'Enter two different names.' using errcode='22023';
    end if;
    return new;
  end if;
  if tg_op='UPDATE' then$patch$);
  if original=patched then raise exception 'Fixture guard changed'; end if;
  execute patched;
end $$;

create function public.create_manual_match(
  p_event_id uuid,p_request_id uuid,p_stage text,p_a text,p_b text,p_venue text,
  p_reporting_at timestamptz,p_starts_at timestamptz,p_device_id uuid
) returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.events; f public.fixtures; prepared jsonb;
begin
  if auth.uid() is null or not public.can_manage_event(p_event_id) then raise exception 'Not authorised for this event.' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_request_id::text, 0));
  select * into e from public.events where id=p_event_id;
  if not found or e.operating_method<>'live_matches' or e.state in ('draft','cancelled','completed') then
    raise exception 'This event is not available for live matches.' using errcode='22023';
  end if;
  if p_request_id is null or coalesce(char_length(btrim(p_stage)),0) not between 1 and 100
    or coalesce(char_length(btrim(p_a)),0) not between 1 and 160 or coalesce(char_length(btrim(p_b)),0) not between 1 and 160
    or char_length(p_venue)>160 or (p_device_id is null and p_starts_at is null) then
    raise exception 'Enter two opponents, a round and a match time.' using errcode='22023';
  end if;
  select * into f from public.fixtures where manual_request_id=p_request_id;
  if found then
    if f.event_id<>p_event_id or f.created_by is distinct from auth.uid()
      or f.participant_a_label<>btrim(p_a) or f.participant_b_label<>btrim(p_b) then
      raise exception 'This request was already used. Open a new fixture form.' using errcode='PT409';
    end if;
  else
    insert into public.fixtures(event_id,manual_request_id,stage,participant_a_label,participant_b_label,venue,reporting_at,starts_at,state,created_by)
    values(p_event_id,p_request_id,btrim(p_stage),p_a,p_b,coalesce(nullif(btrim(p_venue),''),e.venue),
      case when p_device_id is null then p_reporting_at end,
      case when p_device_id is null then p_starts_at else now() end,'scheduled',auth.uid())
    returning * into f;
    insert into public.audit_log(actor_id,action,object_type,object_id,change_summary)
    values(auth.uid(),'fixture.manual_created','fixture',f.id,jsonb_build_object('event_id',p_event_id));
  end if;
  if p_device_id is not null then
    prepared := public.start_fixture_for_scoring(f.id,p_device_id);
  end if;
  return jsonb_build_object('id',f.id,'fixture',prepared);
end $$;
revoke all on function public.create_manual_match(uuid,uuid,text,text,text,text,timestamptz,timestamptz,uuid) from public,anon;
grant execute on function public.create_manual_match(uuid,uuid,text,text,text,text,timestamptz,timestamptz,uuid) to authenticated;

with football as (
  select e.id from public.events e join public.editions ed on ed.id=e.edition_id
  where ed.name='SPANDAN 4.0' and ed.starts_on=date '2026-12-03'
    and e.slug='inter-batch-7v7-football-tournament' and e.operating_method='live_matches'
)
insert into public.manual_fixture_teams(event_id,name,batch_label)
select football.id,t.name,t.batch from football cross join (values
  ('Zerodol FC','2021'),('The Chokers','2022'),('The Organizers FC','2023'),
  ('Detention Squad','2024'),('Staph United','2025'),('Vanguard FC','2026')
) t(name,batch) on conflict do nothing;

with football as (
  select e.id from public.events e join public.editions ed on ed.id=e.edition_id
  where ed.name='SPANDAN 4.0' and ed.starts_on=date '2026-12-03'
    and e.slug='inter-batch-7v7-football-tournament' and e.operating_method='live_matches'
), matches(stage,starts_at,name_a,name_b) as (values
  ('Group A','2026-12-01 15:30+05:30'::timestamptz,'Zerodol FC','The Organizers FC'),
  ('Group B','2026-12-01 17:30+05:30'::timestamptz,'The Chokers','Detention Squad'),
  ('Group A','2026-12-02 15:30+05:30'::timestamptz,'The Organizers FC','Staph United'),
  ('Group B','2026-12-02 17:30+05:30'::timestamptz,'Detention Squad','Vanguard FC'),
  ('Group A','2026-12-03 15:30+05:30'::timestamptz,'Zerodol FC','Staph United'),
  ('Group B','2026-12-03 17:30+05:30'::timestamptz,'The Chokers','Vanguard FC')
)
insert into public.fixtures(event_id,manual_request_id,stage,participant_a_label,participant_b_label,venue,starts_at,state)
select f.id,md5(f.id::text||m.stage||extract(epoch from m.starts_at)::text)::uuid,m.stage,
  a.name||' · Batch '||a.batch_label,b.name||' · Batch '||b.batch_label,'ASMC FZD Football Ground',m.starts_at,'scheduled'
from football f cross join matches m
join public.manual_fixture_teams a on a.event_id=f.id and a.name=m.name_a
join public.manual_fixture_teams b on b.event_id=f.id and b.name=m.name_b
on conflict (manual_request_id) do nothing;

notify pgrst,'reload schema';
