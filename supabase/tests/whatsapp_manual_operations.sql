-- Added to the isolated participation transaction by the existing verification runner.
insert into participation_test_ids(name) values ('wa-football'), ('wa-cricket'), ('wa-heat'), ('wa-lobby'), ('wa-stage'), ('wa-pair');

do $$
declare
  e public.events; a uuid; b uuid; c uuid; external_entrant uuid;
  draft public.fixtures; cricket public.fixtures; pub public.result_publications;
  prepared jsonb; saved jsonb; session jsonb; scored jsonb; scores jsonb;
  football_event uuid := pg_temp.pid('wa-football');
  cricket_event uuid := pg_temp.pid('wa-cricket');
  heat_event uuid := pg_temp.pid('wa-heat');
  lobby_event uuid := pg_temp.pid('wa-lobby');
  stage_event uuid := pg_temp.pid('wa-stage');
  pair_event uuid := pg_temp.pid('wa-pair');
  id_device uuid := gen_random_uuid();
  entrants jsonb := '[{"name":"Staph United","captain":"Private Captain","members":["Private Player"]},{"name":"Vanguard FC","members":[]}]';
  timing jsonb := jsonb_build_object('venue','Ground','startsAt',now(),'reportingAt',now()-interval '15 minutes');
begin
  perform pg_temp.pclaim('admin');
  e := public.save_management_event(null, pg_temp.pid('edition'), jsonb_build_object(
    'title','Manual WhatsApp Football','summary','Football summary','rules','Football rules',
    'venue','Ground','startsAt',now(),'endsAt',now()+interval '1 hour','category','sport','format','sport',
    'scoreTemplate','football','operatingMethod','live_matches','registrationEnabled',true,
    'registrationSource','whatsapp','whatsappGroupUrl','https://chat.whatsapp.com/TestGroupLink',
    'applicationQuestions','[]'::jsonb,'eligibility','{"division":"open"}'::jsonb,
    'groupMinSize',7,'groupMaxSize',20,'batchRestricted',true,'waitlistEnabled',false
  ));
  perform pg_temp.check_true(e.registration_source='whatsapp' and e.operating_method='live_matches'
    and e.whatsapp_group_url='https://chat.whatsapp.com/TestGroupLink','Event editor did not preserve external registration and scoring');

  insert into public.events(id,edition_id,title,slug,category,format,state,registration_enabled,registration_source,
    application_opens_at,application_closes_at,batch_restricted,group_min_size,group_max_size,operating_method,score_template,result_unit)
  select id,pg_temp.pid('edition'),name,name,'sport',
    (case when name in ('wa-football','wa-cricket','wa-lobby') then 'sport' when name='wa-pair' then 'pair' else 'solo' end)::public.event_format,
    'open',true,'whatsapp',now()-interval '1 day',now()+interval '1 day',name in ('wa-football','wa-cricket','wa-lobby'),
    case when name in ('wa-football','wa-cricket','wa-lobby','wa-pair') then 2 end,
    case when name in ('wa-football','wa-cricket','wa-lobby','wa-pair') then 2 end,
    case when name in ('wa-football','wa-cricket','wa-pair') then 'live_matches' when name='wa-stage' then 'programme' else 'results_only' end,
    case when name='wa-football' then 'football' when name='wa-cricket' then 'cricket' when name='wa-pair' then 'badminton' else 'generic' end,
    case when name='wa-heat' then 'seconds' end
  from participation_test_ids where name like 'wa-%';

  perform pg_temp.pclaim('captain');
  perform pg_temp.denied(format('select public.apply_to_event(%L,gen_random_uuid(),%L::jsonb)',football_event,'{}'),'22023','whatsapp');
  perform pg_temp.denied(format('select public.manual_event_roster(%L)',football_event),'42501');
  perform pg_temp.denied(format('select public.save_manual_event_entrants(%L,%L::jsonb)',football_event,entrants),'42501');
  perform pg_temp.pclaim('admin');

  entrants := jsonb_set(entrants,'{0,batchId}',to_jsonb(pg_temp.pid('batch')));
  saved := public.save_manual_event_entrants(football_event, entrants);
  perform pg_temp.check_true(jsonb_array_length(saved->'entrants')=2,'Roster save did not return both external entrants');
  saved := public.save_manual_event_entrants(football_event, entrants);
  perform pg_temp.check_true(jsonb_array_length(saved->'entrants')=2,'Roster retry duplicated entrants');
  a := (saved->'entrants'->0->>'target_id')::uuid;
  b := (saved->'entrants'->1->>'target_id')::uuid;
  perform pg_temp.check_true((select count(*)=2 from public.list_result_participants(football_event) where target_kind='manual'),'Manual results picker is missing entrants');

  draft := public.create_roster_fixture(football_event,'Friendly',jsonb_build_object('kind','manual','id',a),
    jsonb_build_object('kind','manual','id',b),'Ground',null,null);
  perform pg_temp.check_true(draft.state='draft' and draft.participant_a_label='Staph United · Batch 2023','Draft failed to snapshot the correct team label');
  perform pg_temp.denied(format('select public.start_fixture_for_scoring(%L,%L)',draft.id,id_device),'22023');
  insert into participation_test_ids(name,id) values ('wa-public-test-draft',draft.id);
  perform pg_temp.denied(format('select public.create_roster_fixture(%L,%L,%L::jsonb,%L::jsonb)',football_event,'Friendly',
    jsonb_build_object('kind','manual','id',b),jsonb_build_object('kind','manual','id',a)),'22023');
  draft := public.reschedule_fixture(draft.id,now()-interval '15 minutes',now(),'Ground','Publish kickoff');
  perform pg_temp.check_true(draft.state='scheduled','Draft did not publish as a scheduled match');
  prepared := public.start_fixture_for_scoring(draft.id,id_device);
  perform pg_temp.check_true(prepared->>'scoreTemplate'='football' and prepared->>'participantBLabel'='Vanguard FC','Existing scorer did not load manual football teams');
  perform public.write_score_snapshot(draft.id,(prepared->>'serverVersion')::integer,
    jsonb_set(prepared->'scorePayload','{teamA_goals}','2'),'final');
  perform pg_temp.check_true((select state='completed' from public.fixtures where id=draft.id),'Manual football final score did not finish the fixture');
  insert into public.point_rules(event_id,"placing",points,configured_by) values(football_event,1,10,pg_temp.pid('admin'));
  pub := public.publish_unified_results(football_event,jsonb_build_array(jsonb_build_object('placing',1,'manualEntrantId',a)));
  perform pg_temp.check_true(exists(select 1 from public.result_positions where publication_id=pub.id and manual_entrant_id=a and winner_name='Staph United')
    and exists(select 1 from public.points_ledger where publication_id=pub.id and batch_id=pg_temp.pid('batch') and points=10),'Manual winner did not update batch standings');
  perform pg_temp.check_true(public.list_event_results(football_event)::text like '%manual_entrant_id%', 'Manual result history is missing the correction target');
  pub := public.publish_unified_results(football_event,jsonb_build_array(jsonb_build_object('placing',1,'manualEntrantId',a)),'Verify correction',null,null,1);
  perform pg_temp.check_true(pub.version=2,'Manual results correction lost version history');
  draft := public.create_roster_fixture(football_event,'Final',jsonb_build_object('kind','manual','id',a),
    jsonb_build_object('kind','manual','id',b),'Ground',null,null);
  insert into participation_test_ids(name,id) values ('wa-hidden-draft',draft.id);

  saved := public.save_manual_event_entrants(cricket_event, entrants);
  c := (saved->'entrants'->0->>'target_id')::uuid;
  external_entrant := (saved->'entrants'->1->>'target_id')::uuid;
  perform pg_temp.denied(format('select public.create_roster_fixture(%L,%L,%L::jsonb,%L::jsonb)',football_event,'Cross-event',
    jsonb_build_object('kind','manual','id',a),jsonb_build_object('kind','manual','id',c)),'22023');
  cricket := public.create_roster_fixture(cricket_event,'Final',jsonb_build_object('kind','manual','id',c),
    jsonb_build_object('kind','manual','id',external_entrant),'Ground',null,now());
  prepared := public.start_fixture_for_scoring(cricket.id,id_device);
  perform pg_temp.check_true((prepared->>'internalCricket')::boolean and not exists(
    select 1 from public.score_snapshots where fixture_id=cricket.id and provisional),'App-only cricket forced reconciliation');
  perform public.sync_score_checkpoints(cricket.id,id_device,(prepared->>'serverVersion')::integer,
    jsonb_build_array(jsonb_build_object('clientMutationId',gen_random_uuid(),'localRevision',1,'scorePayload',prepared->'scorePayload','status','live','provisional',true)));
  perform pg_temp.check_true(not exists(select 1 from public.score_snapshots where fixture_id=cricket.id and provisional),'Cricket checkpoint became private');

  saved := public.save_manual_event_entrants(pair_event,'[{"name":"Pair A","members":["A1","A2"]},{"name":"Pair B","members":["B1","B2"]}]');
  draft := public.create_roster_fixture(pair_event,'Doubles',jsonb_build_object('kind','manual','id',saved->'entrants'->0->>'target_id'),
    jsonb_build_object('kind','manual','id',saved->'entrants'->1->>'target_id'),'Court',null,now());
  perform pg_temp.check_true(public.start_fixture_for_scoring(draft.id,id_device)->>'scoreTemplate'='badminton','Manual doubles did not reach set scoring');

  saved := public.save_manual_event_entrants(heat_event,'[{"name":"Runner A","members":[]},{"name":"Runner B","members":[]}]');
  a := (saved->'entrants'->0->>'target_id')::uuid;
  b := (saved->'entrants'->1->>'target_id')::uuid;
  session := public.save_manual_event_session(heat_event,'create',timing||jsonb_build_object('title','Heat 1','kind','heat','entrants',jsonb_build_array(b,a)))->0;
  perform pg_temp.check_true(session->'entrants'->0->>'label'='Runner B','Manual lane order did not persist');
  scores := jsonb_build_array(jsonb_build_object('id',session->'entrants'->0->>'id','status','dns'),
    jsonb_build_object('id',session->'entrants'->1->>'id','status','valid','placing',1,'value','12.445'));
  scored := public.save_manual_event_session(heat_event,'score',jsonb_build_object('sessionId',session->>'id','version',1,'results',scores))->0;
  perform pg_temp.check_true(scored->>'state'='completed' and scored->'entrants'->1->>'value'='12.445','Heat result did not persist');
  perform pg_temp.denied(format('select public.save_manual_event_session(%L,%L,%L::jsonb)',heat_event,'score',
    jsonb_build_object('sessionId',session->>'id','version',1,'results',scores)),'PT409');

  saved := public.save_manual_event_entrants(lobby_event,entrants);
  session := public.save_manual_event_session(lobby_event,'create',timing||jsonb_build_object('title','Lobby 1','kind','lobby',
    'entrants',jsonb_build_array(saved->'entrants'->0->>'target_id',saved->'entrants'->1->>'target_id')))->0;
  scores := jsonb_build_array(jsonb_build_object('id',session->'entrants'->0->>'id','status','valid','placing',1,'kills',12),
    jsonb_build_object('id',session->'entrants'->1->>'id','status','valid','placing',2,'kills',0));
  scored := public.save_manual_event_session(lobby_event,'score',jsonb_build_object('sessionId',session->>'id','version',1,'results',scores))->0;
  perform pg_temp.check_true(scored->'entrants'->0->>'kills'='12' and scored->'entrants'->1->>'kills'='0','Lobby kills or zero scores were lost');

  session := public.save_manual_event_session(stage_event,'create',timing||jsonb_build_object('title','Stage order','kind','running_order','entrants','[]'::jsonb))->0;
  perform pg_temp.check_true(exists(select 1 from public.public_competition_schedule() where event_id=stage_event and title='Stage order'),'Stage session did not appear on the public schedule');
  perform set_config('request.jwt.claims','{"role":"anon"}',true);
end $$;

set local role anon;
do $$
begin
  perform pg_temp.check_true(not exists(select 1 from public.fixtures where id=pg_temp.pid('wa-hidden-draft')),'Anonymous viewers can see a draft');
  perform pg_temp.check_true(exists(select 1 from public.fixtures where id=pg_temp.pid('wa-public-test-draft')),'Published football was missing publicly');
  perform pg_temp.check_true(public.manual_event_sessions(pg_temp.pid('wa-lobby'))::text not like '%Private Captain%'
    and public.manual_event_sessions(pg_temp.pid('wa-lobby'))::text like '%"kills": 12%','Lobby publication exposed roster details or lost scores');
end $$;
reset role;
