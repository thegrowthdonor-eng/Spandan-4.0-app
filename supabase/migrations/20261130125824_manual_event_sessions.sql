set lock_timeout = '5s';

alter table public.competition_sessions
  add column manual_kind text check (manual_kind in ('heat', 'flight', 'running_order', 'lobby'));
alter table public.competition_session_entrants
  add column manual_value numeric(15,3) check (manual_value >= 0),
  add column lobby_kills integer check (lobby_kills between 0 and 999);

-- Only display fields are returned here. Captain, members, and batch IDs remain staff-only.
create function public.manual_event_sessions(p_event_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', s.id, 'kind', s.manual_kind, 'title', s.title, 'venue', s.venue, 'starts_at', s.starts_at,
    'reporting_at', s.reporting_at, 'ends_at', s.ends_at, 'state', s.state, 'version', s.version,
    'unit', e.result_unit,
    'entrants', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', n.id, 'label', n.label, 'position', n.position, 'status', n.status,
        'placing', n."placing", 'value', n.manual_value, 'kills', n.lobby_kills
      ) order by n.position)
      from public.competition_session_entrants n where n.session_id = s.id
    ), '[]')
  ) order by s.starts_at, s.id), '[]')
  from public.competition_sessions s join public.events e on e.id = s.event_id
  where s.event_id = p_event_id and s.manual_kind is not null
    and (public.can_manage_event(e.id) or (e.operating_method = 'programme' and public.can_edit_event_definition(e.id)) or (s.state <> 'draft'
      and e.state in ('published', 'open', 'closed', 'ongoing', 'completed', 'cancelled')));
$$;
revoke all on function public.manual_event_sessions(uuid) from public;
grant execute on function public.manual_event_sessions(uuid) to anon, authenticated;

create function public.save_manual_event_session(p_event_id uuid, p_action text, p_data jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare e public.events; s public.competition_sessions; entrant record; item jsonb;
  session_title text; session_venue text; kind text; starts timestamptz; reporting timestamptz; ends timestamptz;
  entered_status text; place integer; mark numeric; kills integer;
  ids uuid[]; saved_session_id uuid; expected integer; reason text; before_change jsonb;
begin
  if auth.uid() is null or not (
    public.can_manage_event(p_event_id) or (
      public.can_edit_event_definition(p_event_id)
      and exists(select 1 from public.events where id = p_event_id and operating_method = 'programme')
    )
  ) then
    raise exception 'Not authorised for this event.' using errcode = '42501';
  end if;
  select * into e from public.events where id = p_event_id for update;
  if not found or e.operating_method not in ('programme', 'results_only') or e.state in ('draft', 'cancelled') then
    raise exception 'Manual sessions are available on published programme or results events.' using errcode = '22023';
  end if;
  if p_action in ('reschedule', 'score', 'cancel') then
    select * into s from public.competition_sessions
      where id = (p_data->>'sessionId')::uuid and event_id = e.id and manual_kind is not null for update;
    if not found then raise exception 'Session unavailable.' using errcode = '22023'; end if;
    expected := (p_data->>'version')::integer;
    if s.version is distinct from expected then raise exception 'Session changed. Refresh before saving.' using errcode = 'PT409'; end if;
    if s.state = 'cancelled' then raise exception 'This session was cancelled.' using errcode = '22023'; end if;
    before_change := jsonb_build_object('session', to_jsonb(s), 'entrants', (
      select jsonb_agg(to_jsonb(n) order by n.position) from public.competition_session_entrants n where n.session_id = s.id
    ));
    reason := nullif(btrim(p_data->>'reason'), '');
    if length(reason) > 500 or ((p_action <> 'score' or s.state = 'completed') and reason is null) then
      raise exception 'Enter a reason for the change.' using errcode = '22023';
    end if;
  end if;

  if p_action in ('create', 'reschedule') then
    session_title := btrim(p_data->>'title');
    session_venue := btrim(p_data->>'venue');
    starts := (p_data->>'startsAt')::timestamptz;
    reporting := (p_data->>'reportingAt')::timestamptz;
    ends := (p_data->>'endsAt')::timestamptz;
    if session_title is null or length(session_title) not between 1 and 100 or session_venue is null or length(session_venue) not between 1 and 160
      or starts is null or reporting > starts or ends <= starts then
      raise exception 'Check the session name, venue and times.' using errcode = '22023';
    end if;
  end if;

  if p_action = 'create' then
    kind := p_data->>'kind';
    if e.state = 'completed' or kind is null or kind not in ('heat', 'flight', 'running_order', 'lobby')
      or (kind <> 'running_order' and e.operating_method <> 'results_only')
      or (kind = 'heat' and e.result_unit is distinct from 'seconds')
      or (kind = 'flight' and e.result_unit is distinct from 'metres') then
      raise exception 'Configure the event method and result unit for this session type.' using errcode = '22023';
    end if;
    if jsonb_typeof(p_data->'entrants') is distinct from 'array' or jsonb_array_length(p_data->'entrants') > 100 then
      raise exception 'Choose up to 100 session entrants.' using errcode = '22023';
    end if;
    select coalesce(array_agg(value::uuid order by ordinality), '{}') into ids
      from jsonb_array_elements_text(p_data->'entrants') with ordinality;
    if (kind <> 'running_order' and cardinality(ids) < 1) or (kind = 'lobby' and cardinality(ids) < 2)
      or (select count(*) from public.manual_event_entrants m where m.event_id = e.id and m.id = any(ids)) <> cardinality(ids) then
      raise exception 'Choose distinct entrants from this event roster.' using errcode = '22023';
    end if;
    if exists(select 1 from public.competition_sessions existing where existing.event_id = e.id and existing.manual_kind is not null
      and existing.state <> 'cancelled' and existing.starts_at = starts and lower(existing.title) = lower(session_title)) then
      raise exception 'A session with this name and start time already exists.' using errcode = '22023';
    end if;
    insert into public.competition_sessions(event_id, title, venue, starts_at, reporting_at, ends_at, manual_kind, state)
      values (e.id, session_title, session_venue, starts, reporting, ends, kind, 'scheduled') returning id into saved_session_id;
    for entrant in select m.id, m.name, b.label as batch, chosen.ordinality
      from unnest(ids) with ordinality chosen(id, ordinality)
      join public.manual_event_entrants m on m.id = chosen.id left join public.batches b on b.id = m.batch_id loop
      insert into public.competition_session_entrants(session_id, manual_entrant_id, label, position)
        values (saved_session_id, entrant.id, entrant.name || coalesce(' · Batch ' || entrant.batch, ''), entrant.ordinality);
    end loop;
  elsif p_action = 'reschedule' then
    if s.state = 'completed' then raise exception 'Completed sessions cannot be rescheduled.' using errcode = '22023'; end if;
    if exists(select 1 from public.competition_sessions existing where existing.event_id = e.id and existing.manual_kind is not null
      and existing.id <> s.id and existing.state <> 'cancelled' and existing.starts_at = starts
      and lower(existing.title) = lower(session_title)) then
      raise exception 'A session with this name and start time already exists.' using errcode = '22023';
    end if;
    update public.competition_sessions set title = btrim(p_data->>'title'), venue = btrim(p_data->>'venue'),
      starts_at = starts, reporting_at = reporting, ends_at = ends, version = version + 1 where id = s.id;
    saved_session_id := s.id;
  elsif p_action = 'cancel' then
    if s.state = 'completed' then raise exception 'Completed sessions cannot be cancelled.' using errcode = '22023'; end if;
    update public.competition_sessions set state = 'cancelled', version = version + 1 where id = s.id;
    saved_session_id := s.id;
  elsif p_action = 'score' then
    if e.operating_method <> 'results_only' or now() < s.starts_at or jsonb_typeof(p_data->'results') is distinct from 'array'
      or not exists(select 1 from public.competition_session_entrants where competition_session_entrants.session_id = s.id)
      or jsonb_array_length(p_data->'results') <> (select count(*) from public.competition_session_entrants where competition_session_entrants.session_id = s.id)
      or jsonb_array_length(p_data->'results') <> (select count(distinct r->>'id') from jsonb_array_elements(p_data->'results') r)
      or (select count(r->>'placing') <> count(distinct r->>'placing') from jsonb_array_elements(p_data->'results') r) then
      raise exception 'Score every entrant after the scheduled start, with distinct placings.' using errcode = '22023';
    end if;
    update public.competition_session_entrants set "placing" = null where competition_session_entrants.session_id = s.id;
    for item in select value from jsonb_array_elements(p_data->'results') loop
      entered_status := item->>'status';
      place := nullif(item->>'placing', '')::integer;
      mark := nullif(item->>'value', '')::numeric;
      kills := nullif(item->>'kills', '')::integer;
      if entered_status is null or entered_status not in ('valid', 'dns', 'dnf', 'dq')
        or (entered_status <> 'valid' and num_nonnulls(place, mark, kills) > 0)
        or (entered_status = 'valid' and (place is null or place not between 1 and jsonb_array_length(p_data->'results')))
        or (mark is not null and (mark::text in ('NaN', 'Infinity', '-Infinity') or mark < 0 or scale(mark) > 3 or mark >= 1000000000000))
        or (entered_status = 'valid' and s.manual_kind in ('heat', 'flight') and mark is null)
        or (s.manual_kind = 'lobby' and (mark is not null or (entered_status = 'valid' and (kills is null or kills not between 0 and 999))))
        or (s.manual_kind <> 'lobby' and kills is not null)
        or (s.manual_kind = 'running_order' and mark is not null and e.result_unit is distinct from 'marks') then
        raise exception 'Check placings, marks and DNS/DNF/DSQ statuses.' using errcode = '22023';
      end if;
      update public.competition_session_entrants n set status = entered_status, "placing" = place, manual_value = mark, lobby_kills = kills
        where n.id = (item->>'id')::uuid and n.session_id = s.id;
      if not found then raise exception 'A result belongs to another session.' using errcode = '22023'; end if;
    end loop;
    update public.competition_sessions set state = 'completed', version = version + 1 where id = s.id;
    saved_session_id := s.id;
  else
    raise exception 'Unknown session action.' using errcode = '22023';
  end if;
  insert into public.audit_log(actor_id, action, object_type, object_id, reason, change_summary)
    values (auth.uid(), 'manual_session.' || p_action, 'competition_session', saved_session_id, reason, coalesce(before_change, jsonb_build_object('event_id', e.id, 'kind', kind)));
  return public.manual_event_sessions(e.id);
end $$;
revoke all on function public.save_manual_event_session(uuid,text,jsonb) from public, anon;
grant execute on function public.save_manual_event_session(uuid,text,jsonb) to authenticated;

create or replace function public.public_competition_schedule()
returns table(id uuid,event_id uuid,event_title text,edition_id uuid,title text,venue text,starts_at timestamptz,reporting_at timestamptz,ends_at timestamptz,state text,schedule_entry_id uuid)
language sql stable security definer set search_path = '' as $$
  select s.id,s.event_id,e.title,e.edition_id,s.title,s.venue,s.starts_at,s.reporting_at,s.ends_at,s.state,s.schedule_entry_id
  from public.competition_sessions s join public.events e on e.id = s.event_id
  where s.manual_kind is not null and s.state <> 'draft' and e.state in ('published','open','closed','ongoing','completed','cancelled');
$$;

notify pgrst, 'reload schema';
reset lock_timeout;
