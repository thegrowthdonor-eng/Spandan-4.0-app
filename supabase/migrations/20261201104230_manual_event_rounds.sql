create table public.manual_event_rounds (
  id uuid primary key,
  event_id uuid not null references public.events(id) on delete cascade,
  kind text not null check(kind in ('chess','goals','match','lobby','track','field','marks','programme')),
  title text not null check(char_length(btrim(title)) between 1 and 100),
  venue text check(char_length(venue)<=160),
  starts_at timestamptz not null,
  state text not null check(state in ('scheduled','live','final')),
  entries jsonb not null check(jsonb_typeof(entries)='array'),
  outcome text check(outcome in ('a','b','draw')),
  version integer not null default 0,
  created_by uuid references public.profiles(id) on delete set null
);
create index manual_event_rounds_event_start on public.manual_event_rounds(event_id,starts_at);
alter table public.manual_event_rounds enable row level security;
revoke all on public.manual_event_rounds from public,anon,authenticated;
grant all on public.manual_event_rounds to service_role;

create function private.manual_round_kind(e public.events)
returns text language sql immutable set search_path='' as $$
  select case
    when e.operating_method='live_matches' then null
    when e.eligibility->>'sub_category'='athletics' then
      case when e.slug ~ 'sprint|relay|race' then 'track' else 'field' end
    when e.slug ~ 'free-fire|bgmi-classic' then 'lobby'
    when e.slug ~ 'bgmi.*tdm|tdm.*bgmi' then 'match'
    when e.operating_method='fixtures_only' and e.slug like '%chess%' then 'chess'
    when e.operating_method='fixtures_only' and e.slug like '%dream-league-soccer%' then 'goals'
    when e.operating_method='fixtures_only' then 'match'
    when not e.registration_enabled then 'programme'
    else 'marks' end;
$$;
revoke all on function private.manual_round_kind(public.events) from public,anon,authenticated;

create function public.get_manual_round_workspace(p_event_id uuid)
returns jsonb language sql stable security definer set search_path='' as $$
  select jsonb_build_object(
    'kind',private.manual_round_kind(e),
    'rounds',coalesce((select jsonb_agg(to_jsonb(r)-'created_by' order by r.starts_at,r.id)
      from public.manual_event_rounds r where r.event_id=e.id),'[]'::jsonb))
  from public.events e where e.id=p_event_id and auth.uid() is not null and public.can_manage_event(e.id);
$$;
revoke all on function public.get_manual_round_workspace(uuid) from public,anon;
grant execute on function public.get_manual_round_workspace(uuid) to authenticated;

create function public.get_public_manual_rounds(p_event_id uuid)
returns table(id uuid,kind text,title text,venue text,starts_at timestamptz,state text,entries jsonb,outcome text)
language sql stable security definer set search_path='' as $$
  select r.id,r.kind,r.title,r.venue,r.starts_at,r.state,r.entries,r.outcome
  from public.manual_event_rounds r join public.events e on e.id=r.event_id
  where r.event_id=p_event_id and e.state in ('published','open','closed','ongoing','completed')
    and (r.kind in ('chess','goals','match') or r.state='final')
  order by r.starts_at,r.id;
$$;
revoke all on function public.get_public_manual_rounds(uuid) from public;
grant execute on function public.get_public_manual_rounds(uuid) to anon,authenticated;

create function public.save_manual_round(
  p_event_id uuid,p_id uuid,p_version integer,p_action text,p_title text,p_venue text,
  p_starts_at timestamptz,p_entries jsonb,p_outcome text
) returns jsonb language plpgsql security definer set search_path='' as $$
declare e public.events; current_round public.manual_event_rounds; entry jsonb; attempt jsonb;
  kind text; next_state text; clean_entries jsonb:='[]'; seen text[]:='{}'; places integer[]:='{}';
  entry_name text; entry_status text; place integer; entry_count integer; match_kind boolean;
begin
  if auth.uid() is null or not public.can_manage_event(p_event_id) then raise exception 'Not authorised for this event.' using errcode='42501'; end if;
  select * into e from public.events where id=p_event_id for share;
  kind:=private.manual_round_kind(e);
  if kind is null or e.state in ('draft','cancelled') then raise exception 'Manual rounds are unavailable for this event.' using errcode='22023'; end if;
  if p_id is null or coalesce(p_action,'') not in ('schedule','start','save','publish')
    or coalesce(char_length(btrim(p_title)),0) not between 1 and 100 or char_length(p_venue)>160
    or jsonb_typeof(p_entries) is distinct from 'array' or octet_length(p_entries::text)>100000 then
    raise exception 'Check the round name, venue and entries.' using errcode='22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_id::text,1));
  select * into current_round from public.manual_event_rounds where id=p_id for update;
  if found and current_round.event_id<>p_event_id then raise exception 'Round not found for this event.' using errcode='42501'; end if;
  if found and p_version is null then
    if current_round.created_by=auth.uid() then return to_jsonb(current_round)-'created_by'; end if;
    raise exception 'Round already exists.' using errcode='PT409';
  end if;
  if p_version is distinct from current_round.version then raise exception 'Round changed. Reload before saving.' using errcode='PT409'; end if;
  if e.state='completed' and p_action<>'publish' then raise exception 'This event is completed.' using errcode='22023'; end if;
  if current_round.state='final' and p_action<>'publish' then raise exception 'Use Publish corrections for this finished round.' using errcode='22023'; end if;
  if (p_action='schedule' and (p_starts_at is null or coalesce(current_round.state,'scheduled')<>'scheduled'))
    or (p_action='save' and current_round.state is distinct from 'live')
    or (p_action='publish' and coalesce(current_round.state,'') not in ('live','final')) then
    raise exception 'Choose a start time or start the round before entering final results.' using errcode='22023';
  end if;
  if p_action='start' and current_round.state='scheduled' and
    (current_round.starts_at at time zone 'Asia/Kolkata')::date > (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'This round is scheduled for a later IST date.' using errcode='22023';
  end if;
  if p_action='start' and current_round.state='live' then return to_jsonb(current_round)-'created_by'; end if;
  next_state:=case p_action when 'schedule' then 'scheduled' when 'publish' then 'final' else 'live' end;
  match_kind:=kind in ('chess','goals','match');
  entry_count:=jsonb_array_length(p_entries);
  if entry_count>100 or (match_kind and entry_count<>2) or (kind='programme' and entry_count<>0)
    or (next_state='final' and kind<>'programme' and entry_count < (case when kind='lobby' then 2 else 1 end)) then
    raise exception 'Check the number of entrants for this round.' using errcode='22023';
  end if;
  if next_state='final' and match_kind and coalesce(p_outcome,'') not in ('a','b','draw') then
    raise exception 'Select the match outcome.' using errcode='22023';
  end if;
  for entry in select value from jsonb_array_elements(p_entries) loop
    entry_name:=btrim(entry->>'name');
    entry_status:=coalesce(entry->>'status','ok');
    if jsonb_typeof(entry->'name') is distinct from 'string' or coalesce(char_length(entry_name),0) not between 1 and 120
      or lower(regexp_replace(entry_name,'[[:space:]]+',' ','g'))=any(seen) then
      raise exception 'Enter distinct names for all entrants.' using errcode='22023';
    end if;
    seen:=array_append(seen,lower(regexp_replace(entry_name,'[[:space:]]+',' ','g')));
    if kind in ('track','field') and entry_status not in ('ok','dns','dnf','foul') then
      raise exception 'Invalid result status.' using errcode='22023';
    end if;
    if kind in ('goals','match','track','marks') and (kind not in ('track') or entry_status='ok') then
      if entry->>'value' is not null and (jsonb_typeof(entry->'value')<>'number' or entry->>'value' !~ '^[0-9]{1,6}(\.[0-9]{1,3})?$'
        or (kind in ('goals','match') and entry->>'value' !~ '^[0-9]+$')) then
        raise exception 'Enter a valid non-negative score or time.' using errcode='22023';
      end if;
      if next_state='final' and entry->>'value' is null then raise exception 'Enter all scores or times before publishing.' using errcode='22023'; end if;
    end if;
    if kind='field' and entry_status='ok' then
      if jsonb_typeof(entry->'attempts') is distinct from 'array' then raise exception 'Enter valid field attempts.' using errcode='22023'; end if;
      if jsonb_array_length(entry->'attempts')>12 then raise exception 'Enter up to 12 attempts.' using errcode='22023'; end if;
      for attempt in select value from jsonb_array_elements(entry->'attempts') loop
        if attempt<>'null'::jsonb and (jsonb_typeof(attempt)<>'number' or attempt::text !~ '^[0-9]{1,3}(\.[0-9]{1,3})?$') then
          raise exception 'Use metres or F for a foul attempt.' using errcode='22023';
        end if;
      end loop;
      if next_state='final' and not exists (select 1 from jsonb_array_elements(entry->'attempts') as a(value) where jsonb_typeof(a.value)='number') then
        raise exception 'Enter a valid field mark or select the appropriate result status.' using errcode='22023';
      end if;
    end if;
    if kind='lobby' then
      if (entry->>'placement' is not null and (jsonb_typeof(entry->'placement')<>'number' or entry->>'placement' !~ '^[1-9][0-9]{0,2}$'))
        or (entry->>'eliminations' is not null and (jsonb_typeof(entry->'eliminations')<>'number' or entry->>'eliminations' !~ '^[0-9]{1,4}$')) then
        raise exception 'Enter whole-number placements and eliminations.' using errcode='22023';
      end if;
      if next_state='final' and (entry->>'placement' is null or entry->>'eliminations' is null) then
        raise exception 'Enter placement and eliminations for each squad.' using errcode='22023';
      end if;
      place:=(entry->>'placement')::integer;
      if place is not null and (place>entry_count or place=any(places)) then raise exception 'Use each placement once within the squad count.' using errcode='22023'; end if;
      places:=array_append(places,place);
    end if;
    clean_entries:=clean_entries||jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('name',entry_name,
        'status',case when kind in ('track','field') then entry_status end,
        'value',case when kind in ('goals','match','marks') or (kind='track' and entry_status='ok') then nullif(entry->'value','null'::jsonb) end,
        'attempts',case when kind='field' and entry_status='ok' then entry->'attempts' end,
        'placement',case when kind='lobby' then nullif(entry->'placement','null'::jsonb) end,
        'eliminations',case when kind='lobby' then nullif(entry->'eliminations','null'::jsonb) end)));
  end loop;
  if p_version is null then
    if p_action not in ('schedule','start') then raise exception 'Create this round first.' using errcode='22023'; end if;
    insert into public.manual_event_rounds(id,event_id,kind,title,venue,starts_at,state,entries,created_by)
    values(p_id,p_event_id,kind,btrim(p_title),coalesce(nullif(btrim(p_venue),''),e.venue),
      case when p_action='schedule' then p_starts_at else now() end,next_state,clean_entries,auth.uid()) returning * into current_round;
  else
    update public.manual_event_rounds set title=btrim(p_title),venue=coalesce(nullif(btrim(p_venue),''),e.venue),
      starts_at=case when p_action='schedule' then p_starts_at else starts_at end,
      state=next_state,entries=clean_entries,outcome=case when next_state='final' and match_kind then p_outcome end,
      version=version+1 where id=p_id returning * into current_round;
  end if;
  if p_action='publish' then
    insert into public.audit_log(actor_id,action,object_type,object_id,change_summary)
    values(auth.uid(),'manual_round.published','manual_event_round',p_id,jsonb_build_object('event_id',p_event_id,'version',current_round.version));
  end if;
  return to_jsonb(current_round)-'created_by';
end $$;
revoke all on function public.save_manual_round(uuid,uuid,integer,text,text,text,timestamptz,jsonb,text) from public,anon;
grant execute on function public.save_manual_round(uuid,uuid,integer,text,text,text,timestamptz,jsonb,text) to authenticated;
