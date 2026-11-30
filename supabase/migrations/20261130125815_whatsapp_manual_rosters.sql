set lock_timeout = '5s';

alter table public.events
  add column registration_source text not null default 'app' check (registration_source in ('app', 'whatsapp')),
  add column whatsapp_group_url text check (
    whatsapp_group_url is null or (
      whatsapp_group_url ~ '^https://chat[.]whatsapp[.]com/[A-Za-z0-9_-]{5,100}$'
    )
  );

create table public.manual_event_entrants (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 100),
  batch_id uuid references public.batches(id),
  captain text check (length(captain) <= 100),
  members text[] not null default '{}' check (cardinality(members) <= 200),
  created_by uuid references public.profiles(id) on delete set null,
  unique (event_id, id)
);
create unique index manual_event_entrants_name_idx
  on public.manual_event_entrants (event_id, lower(name), batch_id) nulls not distinct;
alter table public.manual_event_entrants enable row level security;
revoke all on public.manual_event_entrants from public, anon, authenticated;

alter table public.competition_session_entrants
  add column manual_entrant_id uuid references public.manual_event_entrants(id);
alter table public.competition_session_entrants drop constraint competition_session_entrants_check,
  add constraint competition_session_one_entrant check (num_nonnulls(application_id, group_id, manual_entrant_id) = 1);
create unique index competition_session_manual_entrant on public.competition_session_entrants(session_id, manual_entrant_id)
  where manual_entrant_id is not null;
create index competition_manual_entrant_fk on public.competition_session_entrants(manual_entrant_id)
  where manual_entrant_id is not null;

create function public.manual_event_roster(p_event_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare edition uuid;
begin
  if auth.uid() is null or not public.can_manage_event(p_event_id) then
    raise exception 'Not authorised for this event.' using errcode = '42501';
  end if;
  select edition_id into edition from public.events where id = p_event_id;
  return jsonb_build_object(
    'entrants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'target_id', m.id, 'target_kind', 'manual', 'label', m.name,
        'batch_id', m.batch_id, 'batch_label', b.label, 'roll_canonical', null,
        'leader', m.captain, 'members', m.members
      ) order by m.name, b.label, m.id)
      from public.manual_event_entrants m left join public.batches b on b.id = m.batch_id
      where m.event_id = p_event_id
    ), '[]'),
    'batches', coalesce((
      select jsonb_agg(jsonb_build_object('id', id, 'label', label, 'course', course_label) order by label, course_label, id)
      from public.batches where edition_id = edition and eligible
    ), '[]')
  );
end $$;

create function public.save_manual_event_entrants(p_event_id uuid, p_entrants jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare event public.events; item jsonb; existing public.manual_event_entrants; entrant_id uuid;
  entrant_name text; batch uuid; leader text; roster text[];
begin
  if auth.uid() is null or not public.can_manage_event(p_event_id) then
    raise exception 'Not authorised for this event.' using errcode = '42501';
  end if;
  select * into event from public.events where id = p_event_id for update;
  if not found or not event.registration_enabled or event.registration_source <> 'whatsapp'
    or event.state in ('cancelled', 'completed') then
    raise exception 'Select WhatsApp registration on an active competition before adding entrants.' using errcode = '22023';
  end if;
  if jsonb_typeof(p_entrants) is distinct from 'array' or jsonb_array_length(p_entrants) not between 1 and 100 then
    raise exception 'Enter between 1 and 100 names.' using errcode = '22023';
  end if;
  for item in select value from jsonb_array_elements(p_entrants) loop
    entrant_id := nullif(item->>'id', '')::uuid;
    entrant_name := btrim(item->>'name');
    batch := nullif(item->>'batchId', '')::uuid;
    leader := nullif(btrim(item->>'captain'), '');
    if jsonb_typeof(item->'name') is distinct from 'string' or length(entrant_name) not between 1 and 100
      or length(leader) > 100 or jsonb_typeof(item->'members') is distinct from 'array'
      or jsonb_array_length(item->'members') > 200
      or exists (select 1 from jsonb_array_elements(item->'members') v where jsonb_typeof(v) <> 'string' or length(btrim(v #>> '{}')) not between 1 and 100) then
      raise exception 'Use names between 1 and 100 characters and up to 200 squad members.' using errcode = '22023';
    end if;
    if batch is not null and not exists(select 1 from public.batches b where b.id = batch and b.edition_id = event.edition_id and b.eligible) then
      raise exception 'Choose an eligible batch from this festival edition.' using errcode = '22023';
    end if;
    select coalesce(array_agg(btrim(v)), '{}') into roster from jsonb_array_elements_text(item->'members') v;
    if entrant_id is null then
      insert into public.manual_event_entrants(event_id, name, batch_id, captain, members, created_by)
      values (event.id, entrant_name, batch, leader, roster, auth.uid())
      on conflict (event_id, lower(name), batch_id) do nothing returning id into entrant_id;
      if entrant_id is null then continue; end if;
    else
      select * into existing from public.manual_event_entrants where id = entrant_id and event_id = event.id;
      if not found then raise exception 'Roster entry is unavailable.' using errcode = '22023'; end if;
      if (entrant_name, batch) is distinct from (existing.name, existing.batch_id)
        and (exists (select 1 from public.fixtures f where f.event_id = event.id and entrant_id in (f.participant_a_manual_id, f.participant_b_manual_id))
          or exists (select 1 from public.result_positions r where r.manual_entrant_id = entrant_id)
          or exists (select 1 from public.competition_session_entrants n where n.manual_entrant_id = entrant_id)) then
        raise exception 'This name and batch are locked because a fixture, session or result already uses them.' using errcode = '55000';
      end if;
      update public.manual_event_entrants set name = entrant_name, batch_id = batch, captain = leader, members = roster where id = entrant_id;
    end if;
    insert into public.audit_log(actor_id, action, object_type, object_id, change_summary)
      values (auth.uid(), 'manual_roster.saved', 'manual_event_entrant', entrant_id, jsonb_build_object('event_id', event.id));
  end loop;
  return public.manual_event_roster(p_event_id);
end $$;

alter table public.result_positions
  add column manual_entrant_id uuid references public.manual_event_entrants(id),
  add constraint result_position_one_entrant check (num_nonnulls(application_id, group_id, manual_entrant_id) <= 1);
create index result_positions_manual_idx on public.result_positions(manual_entrant_id) where manual_entrant_id is not null;

alter table public.fixtures
  add column participant_a_manual_id uuid,
  add column participant_b_manual_id uuid,
  add foreign key (event_id, participant_a_manual_id) references public.manual_event_entrants(event_id, id),
  add foreign key (event_id, participant_b_manual_id) references public.manual_event_entrants(event_id, id);
alter table public.fixtures drop constraint fixture_referenced_sides,
  add constraint fixture_referenced_sides check (
    num_nonnulls(participant_a_application_id, participant_a_group_id, participant_a_manual_id) = 1
    and num_nonnulls(participant_b_application_id, participant_b_group_id, participant_b_manual_id) = 1
    and (participant_a_application_id is null) = (participant_b_application_id is null)
    and (participant_a_group_id is null) = (participant_b_group_id is null)
    and coalesce(participant_a_application_id, participant_a_group_id, participant_a_manual_id)
      <> coalesce(participant_b_application_id, participant_b_group_id, participant_b_manual_id)
  );
create index fixtures_manual_a_idx on public.fixtures(event_id, participant_a_manual_id) where participant_a_manual_id is not null;
create index fixtures_manual_b_idx on public.fixtures(event_id, participant_b_manual_id) where participant_b_manual_id is not null;

revoke all on function public.manual_event_roster(uuid), public.save_manual_event_entrants(uuid,jsonb) from public, anon;
grant execute on function public.manual_event_roster(uuid), public.save_manual_event_entrants(uuid,jsonb) to authenticated;

-- Block new in-app entries across the regular and senior signup paths.
create function private.guard_whatsapp_application()
returns trigger language plpgsql security definer set search_path = '' as $$
declare source text;
begin
  select registration_source into source from public.events where id = new.event_id for share;
  if source = 'whatsapp' then
    raise exception 'This event takes registrations through WhatsApp.' using errcode = '22023', detail = 'whatsapp';
  end if;
  return new;
end $$;
revoke all on function private.guard_whatsapp_application() from public, anon, authenticated;
create trigger whatsapp_ug_registration before insert or update of event_id on public.applications
  for each row execute function private.guard_whatsapp_application();
create trigger whatsapp_senior_registration before insert or update of event_id on public.senior_event_registrations
  for each row execute function private.guard_whatsapp_application();

-- A match with no kickoff is a private draft. Staff load drafts through the existing management RPC.
drop policy fixtures_public_read on public.fixtures;
create policy fixtures_public_read on public.fixtures for select using (
  state <> 'draft' and exists (
    select 1 from public.events e where e.id = fixtures.event_id
      and e.state in ('published','open','closed','ongoing','completed','cancelled')
  )
);
create policy fixture_drafts_staff_read on public.fixtures for select to authenticated
  using (state = 'draft' and public.can_manage_event(event_id));

create or replace function public.save_management_event(p_event_id uuid,p_edition_id uuid,p_details jsonb)
returns public.events language plpgsql security definer set search_path=public as $$
declare ev public.events; method text; entry_kind text; unit text; begin
  if auth.uid() is null then raise exception 'Sign in required' using errcode='42501'; end if;
  if p_event_id is not null then select * into ev from public.events where id=p_event_id for update; end if;
  method:=coalesce(p_details->>'operatingMethod',ev.operating_method,case when coalesce((p_details->>'registrationEnabled')::boolean,true) then 'results_only' else 'programme' end);
  entry_kind:=coalesce(p_details->>'entryFormat',ev.entry_format,'image'); unit:=case when p_details ? 'resultUnit' then p_details->>'resultUnit' else ev.result_unit end;
  if method not in ('live_matches','fixtures_only','results_only','voting','programme') or entry_kind not in ('image','text') or (unit is not null and unit not in ('seconds','minutes','metres','count','marks')) then raise exception 'Choose valid event operations' using errcode='22023'; end if;
  select * into ev from private.save_management_event(p_event_id,p_edition_id,p_details);
  update public.events set operating_method=method,entry_format=entry_kind,result_unit=unit,
    registration_source=case when not ev.registration_enabled then 'app' else coalesce(p_details->>'registrationSource',ev.registration_source) end,
    whatsapp_group_url=case
      when not ev.registration_enabled or coalesce(p_details->>'registrationSource',ev.registration_source)<>'whatsapp' then null
      when p_details ? 'whatsappGroupUrl' then nullif(btrim(p_details->>'whatsappGroupUrl'),'')
      else ev.whatsapp_group_url end where id=ev.id returning * into ev;
  return ev;
end $$;

create or replace function public.list_admin_event_editor_data()
returns setof jsonb language sql stable security definer set search_path=public as $$
  select to_jsonb(d)||jsonb_build_object('operating_method',e.operating_method,'entry_format',e.entry_format,'result_unit',e.result_unit,'registration_source',e.registration_source,'whatsapp_group_url',e.whatsapp_group_url,
    'operations_locked',exists(select 1 from public.fixtures where event_id=e.id) or exists(select 1 from public.competition_sessions where event_id=e.id) or exists(select 1 from public.competition_entries where event_id=e.id) or exists(select 1 from public.result_publications where event_id=e.id))
  from private.list_admin_event_editor_data() d join public.events e on e.id=d.event_id;
$$;

create or replace function public.list_result_participants(p_event_id uuid)
returns table(target_id uuid,target_kind text,label text,category text,batch_id uuid,roll_canonical text,batch_label text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not public.can_manage_event(p_event_id) then return; end if;
  if exists(select 1 from public.events where id = p_event_id and operating_method in ('live_matches','fixtures_only','results_only')) then
    return query select m.id, 'manual'::text, m.name, case when m.batch_id is null then 'manual' else 'ug' end,
      m.batch_id, null::text, b.label
    from public.manual_event_entrants m left join public.batches b on b.id = m.batch_id
    where m.event_id = p_event_id order by m.name, m.id;
  end if;
  if exists(select 1 from public.events where id=p_event_id and operating_method in ('live_matches','fixtures_only')) then
    return query select * from private.match_entrants(p_event_id) order by label;
  else
    return query select * from private.list_result_participants_before_fixture_ids(p_event_id);
  end if;
end $$;

create or replace function public.guard_fixture_roster() returns trigger
language plpgsql security definer set search_path='' as $$
declare e public.events; candidates jsonb; side text; entrant record; reference_id uuid; reference_kind text; label text; matches integer;
begin
  if num_nonnulls(new.participant_a_manual_id, new.participant_b_manual_id) > 0 then
    if new.participant_a_manual_id is null or new.participant_b_manual_id is null
      or new.participant_a_manual_id = new.participant_b_manual_id then
      raise exception 'Choose two different manual entrants from this event.' using errcode = '22023';
    end if;
    if new.reporting_at is not null and (new.starts_at is null or new.reporting_at > new.starts_at) then
      raise exception 'Reporting time must be before or equal to match start.' using errcode = '22023';
    end if;
    if new.state in ('scheduled','ongoing') and new.starts_at is null then
      raise exception 'Set a kickoff before publishing this fixture.' using errcode = '22023';
    end if;
    if tg_op = 'UPDATE' then
      if (new.event_id, new.participant_a_manual_id, new.participant_b_manual_id, new.participant_a_label, new.participant_b_label)
        is distinct from (old.event_id, old.participant_a_manual_id, old.participant_b_manual_id, old.participant_a_label, old.participant_b_label) then
        raise exception 'Manual fixture opponents are fixed once saved.' using errcode = '22023';
      end if;
      if new.starts_at is not distinct from old.starts_at then return new; end if;
    end if;
    select * into e from public.events where id = new.event_id for update;
    if not found or not e.registration_enabled or e.operating_method not in ('live_matches', 'fixtures_only')
      or e.state in ('draft','cancelled','completed') then
      raise exception 'This event is not accepting new match operations.' using errcode = '22023';
    end if;
    select left(m.name || coalesce(' · Batch ' || b.label, ''), 160) into new.participant_a_label
      from public.manual_event_entrants m left join public.batches b on b.id = m.batch_id
      where m.id = new.participant_a_manual_id and m.event_id = new.event_id;
    select left(m.name || coalesce(' · Batch ' || b.label, ''), 160) into new.participant_b_label
      from public.manual_event_entrants m left join public.batches b on b.id = m.batch_id
      where m.id = new.participant_b_manual_id and m.event_id = new.event_id;
    if new.participant_a_label is null or new.participant_b_label is null then
      raise exception 'Both opponents must belong to this event.' using errcode = '22023';
    end if;
    if exists (
      select 1 from public.fixtures f where f.event_id = new.event_id and f.id <> new.id and f.state <> 'cancelled'
        and f.starts_at is not distinct from new.starts_at and (
          (new.starts_at is not null and (f.participant_a_manual_id in (new.participant_a_manual_id, new.participant_b_manual_id)
            or f.participant_b_manual_id in (new.participant_a_manual_id, new.participant_b_manual_id)))
          or (new.starts_at is null and lower(f.stage) = lower(new.stage)
            and f.participant_a_manual_id in (new.participant_a_manual_id, new.participant_b_manual_id)
            and f.participant_b_manual_id in (new.participant_a_manual_id, new.participant_b_manual_id))
        )
    ) then raise exception 'A duplicate fixture or an opponent already booked at this kickoff exists.' using errcode = '22023'; end if;
    return new;
  end if;
  if tg_op = 'UPDATE' and old.participant_a_manual_id is not null then
    raise exception 'Manual fixture opponents are fixed once saved.' using errcode = '22023';
  end if;
  if num_nonnulls(new.participant_a_application_id,new.participant_a_group_id)>1 or num_nonnulls(new.participant_b_application_id,new.participant_b_group_id)>1 then raise exception 'Choose one roster identity per side.' using errcode='22023'; end if;
  if new.reporting_at is not null and (new.starts_at is null or new.reporting_at>new.starts_at) then raise exception 'Reporting time must be before match start.' using errcode='22023'; end if;
  if tg_op='UPDATE' then
    if row(new.event_id,new.participant_a_application_id,new.participant_b_application_id,new.participant_a_group_id,new.participant_b_group_id,new.participant_a_label,new.participant_b_label)
      is not distinct from row(old.event_id,old.participant_a_application_id,old.participant_b_application_id,old.participant_a_group_id,old.participant_b_group_id,old.participant_a_label,old.participant_b_label)
      and not(old.actual_started_at is null and new.actual_started_at is not null) then return new; end if;
    if old.actual_started_at is not null then raise exception 'Started match participants cannot be replaced.' using errcode='22023'; end if;
  end if;
  select * into e from public.events where id=new.event_id for update;
  if not found or not e.registration_enabled or e.operating_method not in ('live_matches','fixtures_only') or e.state in ('draft','cancelled','completed') then raise exception 'This event is not accepting new match operations.' using errcode='22023'; end if;
  select coalesce(jsonb_agg(to_jsonb(c)),'[]') into candidates from private.match_entrants(e.id) c;
  foreach side in array array['a','b'] loop
    reference_id:=case side when 'a' then coalesce(new.participant_a_application_id,new.participant_a_group_id) else coalesce(new.participant_b_application_id,new.participant_b_group_id) end;
    reference_kind:=case when (case side when 'a' then new.participant_a_application_id else new.participant_b_application_id end) is not null then 'application' else 'group' end;
    label:=case side when 'a' then new.participant_a_label else new.participant_b_label end;
    -- Legacy label edits resolve again; typed requests have blank labels until this trigger derives them.
    if tg_op='UPDATE' and label is distinct from (case side when 'a' then old.participant_a_label else old.participant_b_label end)
      and reference_id is not distinct from (case side when 'a' then coalesce(old.participant_a_application_id,old.participant_a_group_id) else coalesce(old.participant_b_application_id,old.participant_b_group_id) end) then reference_id:=null; end if;
    if reference_id is null then
      select count(*),min(c.value->>'target_id')::uuid into matches,reference_id from jsonb_array_elements(candidates) c where c.value->>'label'=label
        or (c.value->>'target_kind'='application' and (c.value->>'label')||' ('||(c.value->>'batch_label')||case when c.value->>'roll_canonical' is null then '' else ', #'||(c.value->>'roll_canonical') end||')'=label);
      if matches<>1 then raise exception 'Choose a unique, approved final-roster participant, team or pair from this event.' using errcode='22023'; end if;
      reference_kind:=case when e.format='solo' then 'application' else 'group' end;
    end if;
    select c.value->>'label' as name,c.value->>'batch_label' as batch,c.value->>'roll_canonical' as roll into entrant from jsonb_array_elements(candidates) c where c.value->>'target_id'=reference_id::text and c.value->>'target_kind'=reference_kind;
    if not found then raise exception 'This participant or roster is no longer eligible. Refresh the event roster.' using errcode='22023'; end if;
    -- Keep the snapshot within the existing 160-character label limit; full names remain on the roster.
    label:=left(case when entrant.batch is null then entrant.name else left(entrant.name,100)||' · Batch '||left(entrant.batch,25)||case when entrant.roll is null then '' else ' · Roll '||left(entrant.roll,20) end end,160);
    if side='a' then
      new.participant_a_application_id:=case when reference_kind='application' then reference_id end; new.participant_a_group_id:=case when reference_kind='group' then reference_id end; new.participant_a_label:=label;
    else
      new.participant_b_application_id:=case when reference_kind='application' then reference_id end; new.participant_b_group_id:=case when reference_kind='group' then reference_id end; new.participant_b_label:=label;
    end if;
  end loop;
  if coalesce(new.participant_a_application_id,new.participant_a_group_id)=coalesce(new.participant_b_application_id,new.participant_b_group_id) then raise exception 'Choose two different opponents.' using errcode='22023'; end if;
  return new;
end $$;

create or replace function public.create_roster_fixture(p_event_id uuid,p_stage text,p_participant_a jsonb,p_participant_b jsonb,p_venue text default null,p_reporting_at timestamptz default null,p_starts_at timestamptz default null)
returns public.fixtures language plpgsql security definer set search_path='' as $$
declare f public.fixtures;
begin
  if auth.uid() is null or not public.can_manage_event(p_event_id) then raise exception 'Not authorised for this event.' using errcode='42501'; end if;
  if length(btrim(p_stage)) not between 1 and 100 or p_stage is null or length(p_venue)>160 or coalesce(p_participant_a->>'kind','') not in ('application','group','manual') or coalesce(p_participant_b->>'kind','') not in ('application','group','manual')
    or p_participant_a->>'id' is null or p_participant_b->>'id' is null then raise exception 'Choose two event-roster opponents and a round.' using errcode='22023'; end if;
  insert into public.fixtures(event_id,stage,participant_a_label,participant_b_label,participant_a_application_id,participant_b_application_id,participant_a_group_id,participant_b_group_id,participant_a_manual_id,participant_b_manual_id,venue,reporting_at,starts_at,state,created_by)
  values(p_event_id,btrim(p_stage),'','',case when p_participant_a->>'kind'='application' then (p_participant_a->>'id')::uuid end,case when p_participant_b->>'kind'='application' then (p_participant_b->>'id')::uuid end,
    case when p_participant_a->>'kind'='group' then (p_participant_a->>'id')::uuid end,case when p_participant_b->>'kind'='group' then (p_participant_b->>'id')::uuid end,
    case when p_participant_a->>'kind'='manual' then (p_participant_a->>'id')::uuid end,
    case when p_participant_b->>'kind'='manual' then (p_participant_b->>'id')::uuid end,
    nullif(btrim(p_venue),''),p_reporting_at,p_starts_at,case when p_starts_at is null then 'draft'::public.fixture_state else 'scheduled'::public.fixture_state end,auth.uid()) returning * into f;
  insert into public.audit_log(actor_id,action,object_type,object_id,change_summary) values(auth.uid(),'fixture.created','fixture',f.id,jsonb_build_object('event_id',p_event_id,'participant_a',p_participant_a,'participant_b',p_participant_b));
  return f;
end $$;

do $migration$
declare original text; updated text;
begin
  original := pg_get_functiondef('private.publish_unified_results(uuid,jsonb,text,text,text)'::regprocedure);
  updated := replace(original, 'bid uuid; aid uuid; gid uuid;', 'bid uuid; aid uuid; gid uuid; mid uuid;');
  updated := replace(updated, 'place:=(pos->>''placing'')::integer;',
    'mid:=nullif(pos->>''manualEntrantId'','''')::uuid;
    place:=(pos->>''placing'')::integer;');
  updated := replace(updated, '(aid is not null and gid is not null)', 'num_nonnulls(aid,gid,mid)>1');
  updated := replace(updated, '    if aid is not null then',
    '    if mid is not null then
      select m.name,m.batch_id,case when m.batch_id is null then ''manual'' else ''ug'' end into winner,bid,cat
      from public.manual_event_entrants m where m.id=mid and m.event_id=p_event_id;
    elsif aid is not null then');
  updated := replace(updated, 'application_id is null and group_id is null', 'application_id is null and group_id is null and manual_entrant_id is null');
  updated := replace(updated, 'application_id,group_id,awarded_points', 'application_id,group_id,manual_entrant_id,awarded_points');
  updated := replace(updated, 'cat,aid,gid,pts', 'cat,aid,gid,mid,pts');
  if updated = original or strpos(updated, 'cat,aid,gid,mid,pts') = 0
    or strpos(updated, 'num_nonnulls(aid,gid,mid)>1') = 0 or strpos(updated, 'select m.name,m.batch_id') = 0 then
    raise exception 'Award writer changed; review manual entrants migration.';
  end if;
  execute updated;

  original := pg_get_functiondef('public.publish_unified_results(uuid,jsonb,text,text,text,integer)'::regprocedure);
  updated := replace(original, 'and not exists(select 1 from private.match_entrants',
    'and not exists(select 1 from public.manual_event_entrants m where m.event_id=e.id and m.id=nullif(item->>''manualEntrantId'','''')::uuid)
      and not exists(select 1 from private.match_entrants');
  if updated = original then raise exception 'Award validation changed; review manual entrants migration.'; end if;
  execute updated;

  original := pg_get_functiondef('public.list_event_results(uuid)'::regprocedure);
  updated := replace(original, '''group_id'',pos.group_id', '''group_id'',pos.group_id,''manual_entrant_id'',pos.manual_entrant_id');
  if updated = original then raise exception 'Award reader changed; review manual entrants migration.'; end if;
  execute updated;
end $migration$;

-- WhatsApp fixtures use app-managed Cricket scoring. Existing fixtures keep their provider workflow.
do $migration$
declare original text; updated text;
begin
  original := pg_get_functiondef('public.start_fixture(uuid)'::regprocedure);
  updated := replace(original, 'if event.score_template=''cricket'' then update public.score_snapshots',
    'if event.score_template=''cricket'' and fixture.participant_a_manual_id is null then update public.score_snapshots');
  if updated = original then raise exception 'Cricket kickoff workflow changed; review migration.'; end if;
  execute updated;

  original := pg_get_functiondef('public.prepare_fixture_offline(uuid,uuid)'::regprocedure);
  updated := replace(original, '''scoreProvider'', fixture.score_provider,',
    '''internalCricket'', event.score_template=''cricket'' and fixture.participant_a_manual_id is not null, ''scoreProvider'', fixture.score_provider,');
  if updated = original then raise exception 'Offline scorer projection changed; review migration.'; end if;
  execute updated;

  original := pg_get_functiondef('public.sync_score_checkpoints(uuid,uuid,integer,jsonb)'::regprocedure);
  updated := replace(original, 'provisional=coalesce((checkpoint->>''provisional'')::boolean,false)',
    'provisional=case when exists(select 1 from public.fixtures f where f.id=p_fixture_id and f.participant_a_manual_id is not null)
      then false else coalesce((checkpoint->>''provisional'')::boolean,false) end');
  if updated = original then raise exception 'Offline score publication changed; review migration.'; end if;
  execute updated;
end $migration$;

-- The editor inserts a draft before its full roster settings are applied.
create function private.initialize_sports_batch_rule()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.format = 'sport' then new.batch_restricted := true; end if;
  return new;
end $$;
revoke all on function private.initialize_sports_batch_rule() from public, anon, authenticated;
create trigger initialize_sports_batch_rule before insert or update of format on public.events
  for each row execute function private.initialize_sports_batch_rule();

notify pgrst, 'reload schema';
reset lock_timeout;
