do $$
declare sample record; eid uuid; rid uuid; data jsonb;
begin
  perform pg_temp.pclaim('admin');
  for sample in select * from (values
    ('chess','quick-chess','fixtures_only',null,'[{"name":"A"},{"name":"B"}]','draw'),
    ('goals','quick-dream-league-soccer','fixtures_only',null,'[{"name":"A","value":2},{"name":"B","value":1}]','a'),
    ('match','quick-bgmi-tdm','results_only',null,'[{"name":"A","value":21},{"name":"B","value":25}]','b'),
    ('lobby','quick-free-fire','results_only',null,'[{"name":"A","placement":2,"eliminations":4},{"name":"B","placement":1,"eliminations":3}]',null),
    ('track','quick-100m-sprint','programme','athletics','[{"name":"Runner A","value":12.345},{"name":"Runner B","status":"dnf"}]',null),
    ('field','quick-long-jump','programme','athletics','[{"name":"Jumper","attempts":[5.2,null,5.4]}]',null),
    ('marks','quick-debate','voting',null,'[{"name":"Speaker","value":88}]',null)
  ) as cases(kind,slug,method,discipline,entries,outcome) loop
    eid:=gen_random_uuid(); rid:=gen_random_uuid();
    insert into public.events(id,edition_id,title,slug,category,format,state,operating_method,eligibility)
    values(eid,pg_temp.pid('edition'),sample.slug,sample.slug,'other','solo','open',sample.method,jsonb_build_object('sub_category',sample.discipline));
    data:=public.save_manual_round(eid,rid,null,'start','Round 1','Ground',null,sample.entries::jsonb,null);
    perform pg_temp.check_true(data->>'kind'=sample.kind and data->>'state'='live','Incorrect quick-round template or start');
    perform pg_temp.check_true((select count(*) from public.get_public_manual_rounds(eid))=
      (case when sample.kind in ('chess','goals','match') then 1 else 0 end),'Incorrect live-round public visibility');
    data:=public.save_manual_round(eid,rid,0,'publish','Round 1','Ground',null,sample.entries::jsonb,sample.outcome);
    perform pg_temp.check_true(data->>'state'='final' and (select count(*) from public.get_public_manual_rounds(eid))=1,'Published round missing');
    perform pg_temp.denied(format('select public.save_manual_round(%L,%L,0,%L,%L,null,null,%L::jsonb,%L)',eid,rid,'publish','Stale',sample.entries,sample.outcome),'PT409');
    perform pg_temp.check_true(not exists(select 1 from public.list_result_participants(eid)),'Quick round appeared in official awards');
  end loop;
  perform pg_temp.pclaim('outsider');
  perform pg_temp.denied(format('select public.save_manual_round(%L,%L,1,%L,%L,null,null,%L::jsonb,null)',eid,rid,'publish','Forbidden','[]'),'42501');
end $$;
