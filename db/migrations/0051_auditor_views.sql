-- Release 1.28.42 (auditor views round 2): TrueBatch Injectables' new published views and steriliser_cycle_v1's new
-- columns, requests 3, 12, 18, 20 and 21. Nothing stored: all read the step, master and batch events and signatures
-- when read (step_round_now, 0050). Columns only ever added at the end. Packing migrates its own (packing/migrations/0119).
--
-- step_signature_v1 (request 21): one row per e-signature on a batch step, with the signer (core employee id, login,
-- printed name), the time and the training the signature recorded (Recruitment, or ticked by hand).
-- master_version_v1 (request 20): one row per master version with who prepared, checked and approved it, the change
-- control, effective from / to, the previous version and the batches issued; master_version_id is batch_fact_v1's
-- mbr_version_id.

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create view step_signature_v1 with (security_barrier) as
select g.id as signature_id, b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code,
  v.doc->'stages'->e.stage->>'name' as stage, (v.doc->'stages'->e.stage->>'key') || '/' || (st.step->>'key') as step,
  coalesce(nullif(st.step->>'name', ''), pl.place, (v.doc->'stages'->e.stage->>'name') || ' › ' || (st.step->>'key')) as step_name,
  st.step->'block'->>'id' as block, e.sub as sub_batch, e.round, e.kind as action, g.meaning,
  u.employee_id as signed_by_employee_id, u.username as signed_by_login, g.printed_name as signed_by, g.signed_at,
  e.payload->'training'->>'code' as training_code, e.payload->'training'->>'title' as training_title,
  e.payload->'training'->>'from' as training_source,
  case when e.payload->'training'->>'trainedOn' ~ '^\d{4}-\d{2}-\d{2}' then left(e.payload->'training'->>'trainedOn', 10)::date end as trained_on,
  case when e.payload->'training'->>'validUntil' ~ '^\d{4}-\d{2}-\d{2}' then left(e.payload->'training'->>'validUntil', 10)::date end as training_valid_until,
  e.payload->>'reason' as reason, now() as read_at, g.signed_at as data_as_of
from signatures g
join step_events e on g.object_type = 'step_event' and e.id = g.object_id
join batches b on b.id = e.batch_id
join master_versions v on v.id = b.master_version_id
join users u on u.id = g.user_id
cross join lateral (select v.doc->'stages'->e.stage->'steps'->e.step as step) st
left join lateral (
  select x.payload->>'where' as place from step_events x
  where x.batch_id = e.batch_id and x.stage = e.stage and x.sub = e.sub and x.step = e.step and x.round = e.round and x.kind = 'started'
  order by x.id limit 1
) pl on true;

revoke all on step_signature_v1 from public;
comment on view step_signature_v1 is 'One row per e-signature on a batch step: the step, the action (done, checked, not_applicable, undone, qa_released_hold), the signer (core employee id, login, printed name), when, and the training the signature recorded (training_source recruitment: read from Recruitment at signing; hand: ticked while Recruitment was not reachable; null: the master step names no training).';

create view master_version_v1 with (security_barrier) as
select md5('truebatch_injectables:master_version:' || v.id)::uuid as master_version_id, v.master_id, v.doc->'header'->>'productCode' as product_code,
  v.doc->'header'->>'productName' as product_name,
  case when jsonb_typeof(v.doc->'pack') = 'object' then 'PACKAGING' else 'MANUFACTURING' end as record_type,
  v.version_no as master_version, v.state as master_state, cu.full_name as created_by, v.created_at,
  ev.prepared_by, ev.prepared_at, ev.checked_by, ev.checked_at, ev.approved_by, ev.approved_at, ev.change_control,
  ev.effective_from, ev.effective_to, coalesce(ev.returned, 0) as times_returned,
  (select max(p.version_no) from master_versions p where p.master_id = v.master_id and p.version_no < v.version_no) as previous_version,
  coalesce(bi.n, 0) as batches_issued, now() as read_at, greatest(v.created_at, ev.last, bi.last) as data_as_of
from master_versions v
join users cu on cu.id = v.created_by
left join lateral (
  select (array_agg(g.printed_name order by x.id desc) filter (where x.kind = 'submitted'))[1] as prepared_by,
    max(x.at) filter (where x.kind = 'submitted') as prepared_at,
    (array_agg(g.printed_name order by x.id desc) filter (where x.kind = 'passed'))[1] as checked_by,
    max(x.at) filter (where x.kind = 'passed') as checked_at,
    (array_agg(g.printed_name order by x.id desc) filter (where x.kind = 'approved'))[1] as approved_by,
    max(x.at) filter (where x.kind = 'approved') as approved_at,
    (array_agg(x.payload->>'changeControl' order by x.id desc) filter (where x.kind = 'approved'))[1] as change_control,
    max(x.at) filter (where x.kind = 'effective') as effective_from, max(x.at) filter (where x.kind = 'retired') as effective_to,
    (count(*) filter (where x.kind = 'returned'))::int as returned, max(x.at) as last
  from master_events x left join signatures g on g.object_type = 'master_event' and g.object_id = x.id
  where x.version_id = v.id
) ev on true
left join lateral (select count(*)::int as n, max(b.issued_at) as last from batches b where b.master_version_id = v.id) bi on true;

revoke all on master_version_v1 from public;
comment on view master_version_v1 is 'One row per master record version: product, record type, version, state, who prepared, checked and approved it and when (signed master events; the last of each when it went round more than once), the change control of the approval, effective from (made effective) and to (retired), the previous version of the same master and the batches issued from it.';

-- steriliser_cycle_v1 (request 18): same name and columns as 0026, replaced in place, with columns added at the end:
-- lethality_f0 (worked out from the probe temperatures in version 2 of the terminal step, typed in version 1),
-- validated_limits (the master step's limits), the validated cycle recipe and the phases as recorded against it
-- (sterilise version 2: cycle_recipe, cycle_parameter, phase_minutes, phase_lowest, phase_highest, within_recipe), and
-- lethality_within_limit.
create or replace view steriliser_cycle_v1 with (security_barrier) as
select b.batch_no || '/' || k.step_key as cycle_id, b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code,
  k.step_key, s.payload->>'where' as step_name, m.value->>'code' as equipment_code, m.value->>'name' as equipment_name,
  m.value->>'type' as equipment_type, m.value->>'room' as room_code,
  case when k.block = 'isolator-decon' then 'vhp'
       when lower(coalesce(m.value->>'type', '')) like '%sip%' then 'sip'
       when lower(coalesce(k.settings->>'medium', '')) like 'dry heat%' or lower(coalesce(m.value->>'type', '')) ~ '(oven|dry heat|hot air)' then 'dry_heat'
       else 'steam' end as cycle_type,
  coalesce(k.settings->>'what', k.settings->>'medium') as programme,
  coalesce(c.v->>'loadId', c.v->>'loadNo') as load, c.v->>'printout' as controller_record_ref,
  s.at as started_at, d.at as ended_at,
  case when exists (select 1 from jsonb_each(c.results) r where r.value->'check'->>'pass' = 'false') then 'fail' else 'pass' end as result,
  (c.v->'exposure'->>'value')::numeric as exposure_min, (c.v->'lowest'->>'value')::numeric as lowest_temp_c,
  (c.v->'lowestF'->>'value')::numeric as lowest_f0, (c.v->'maxProduct'->>'value')::numeric as max_product_temp_c,
  (c.v->'h2o2'->>'value')::numeric as h2o2_ppm, (c.v->'leakRate'->>'value')::numeric as leak_rate,
  (c.v->'units'->>'value')::numeric as units, c.v->>'bi' as bi_id, nullif(c.v->>'useBy', '')::date as use_by,
  case when ck.at is not null then array['performed', 'checked'] else array['performed'] end as signed,
  now() as read_at, greatest(s.at, d.at, ck.at, c.last) as data_as_of,
  -- 1.28.42: the lethality as typed from the printout (terminal sterilisation, version 1) or worked out from the probes (version 2).
  coalesce(case when c.v->'lowestF'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (c.v->'lowestF'->>'value')::numeric end, case when c.results->'lethality'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (c.results->'lethality'->>'value')::numeric end) as lethality_f0,
  -- the master step's validated limits (each {low, high, unit}) and the cycle against its validated recipe (I21)
  (select jsonb_object_agg(x.key, x.value) from jsonb_each(k.settings) x where x.key ~ 'Limit$' and jsonb_typeof(x.value) = 'object') as validated_limits,
  k.settings->>'phaseRecipe' as cycle_recipe, k.settings->>'paramName' as cycle_parameter, k.settings->>'paramUnit' as cycle_parameter_unit,
  c.v->'phaseMinutes' as phase_minutes, c.v->'phaseMin' as phase_lowest, c.v->'phaseMax' as phase_highest,
  (c.results->'cycle'->>'ok')::boolean as within_recipe, (c.results->'lethality'->>'ok')::boolean as lethality_within_limit
from step_events s
join batches b on b.id = s.batch_id
join master_versions v on v.id = b.master_version_id
cross join lateral (
  select concat_ws('.', s.stage, s.sub, s.step, s.round) as step_key, v.doc->'stages'->s.stage->'steps'->s.step->'block'->>'id' as block,
    coalesce(v.doc->'stages'->s.stage->'steps'->s.step->'settings', '{}') as settings
) k
-- the step's values now (each field as last recorded or corrected) and the results of its checks as last worked out
cross join lateral (
  select coalesce(jsonb_object_agg(f.key, f.value), '{}') as v, max(f.at) as last,
    coalesce((select x.payload->'results' from step_events x where x.batch_id = s.batch_id and x.stage = s.stage and x.sub = s.sub and x.step = s.step
      and x.round = s.round and x.kind in ('value', 'corrected') order by x.id desc limit 1), '{}') as results
  from (
    select distinct on (f.key) f.key, f.value, e.at from step_events e cross join lateral jsonb_each(e.payload->'values') f
    where e.batch_id = s.batch_id and e.stage = s.stage and e.sub = s.sub and e.step = s.step and e.round = s.round and e.kind in ('value', 'corrected')
    order by f.key, e.id desc
  ) f
) c
cross join lateral (select coalesce(c.v->'steriliser', c.v->'isolator') as value) m
join lateral (
  select max(x.at) as at from step_events x where x.batch_id = s.batch_id and x.stage = s.stage and x.sub = s.sub and x.step = s.step
    and x.round = s.round and x.kind = 'done'
) d on d.at is not null
left join lateral (
  select max(x.at) as at from step_events x where x.batch_id = s.batch_id and x.stage = s.stage and x.sub = s.sub and x.step = s.step
    and x.round = s.round and x.kind = 'checked'
) ck on true
where s.kind = 'started' and k.block in ('sterilise', 'terminal-sterilise', 'isolator-decon') and m.value is not null;


-- filter_integrity_v1 (request 3): one row per signed round of a filter integrity test: the filter (ID, lot, type and pore
-- size as the master: yes or no), pre-use after sterilisation or post-use, the test (method, wetting fluid, product factor,
-- maker's limit), the tester and its printout, the result with its unit and whether it passed, who tested and checked.
create view filter_integrity_v1 with (security_barrier) as
select b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code,
  (v.doc->'stages'->n.stage->>'key') || '/' || (st.step->>'key') as step,
  coalesce(nullif(st.step->>'name', ''), n.place, (v.doc->'stages'->n.stage->>'name') || ' › ' || (st.step->>'key')) as step_name, n.round,
  n.vals->>'filterId' as filter_id, n.vals->>'lot' as filter_lot, n.vals->>'when' as test_point, n.vals->>'asMaster' as filter_as_master,
  st.step->'settings'->>'test' as test_method, st.step->'settings'->>'wettedWith' as wetted_with, case when st.step->'settings'->>'productFactor' ~ '^-?[0-9]+(\.[0-9]+)?$' then (st.step->'settings'->>'productFactor')::numeric end as product_factor,
  case when jsonb_typeof(st.step->'settings'->'makerLimit') = 'object' then concat_ws(' ', st.step->'settings'->'makerLimit'->>'value', st.step->'settings'->'makerLimit'->>'unit')
    else st.step->'settings'->>'makerLimit' end as maker_limit,
  case when n.vals->'result'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'result'->>'value')::numeric end as result_value, n.vals->'result'->>'unit' as result_unit, case when n.vals->'temperature'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'temperature'->>'value')::numeric end as test_temperature_c,
  n.vals->'tester'->>'code' as tester_code, n.vals->>'printout' as printout_ref,
  (n.results->'integrity'->>'ok')::boolean as integrity_passed, n.results->'integrity'->'check'->>'shown' as integrity_result,
  case when n.results is null then null else not exists (select 1 from jsonb_each(n.results) r where jsonb_typeof(r.value) = 'object' and r.value->>'ok' = 'false') end as within_limits,
  n.done_at as tested_at, n.done_by as tested_by, n.done_by_employee_id as tested_by_employee_id, n.checked_by, n.checked_at,
  now() as read_at, n.last_at as data_as_of
from step_round_now n
join batches b on b.id = n.batch_id
join master_versions v on v.id = b.master_version_id
cross join lateral (select v.doc->'stages'->n.stage->'steps'->n.step as step) st
where n.signed_done and st.step->'block'->>'id' = 'filter-test';

revoke all on filter_integrity_v1 from public;
comment on view filter_integrity_v1 is 'One row per signed round of a filter integrity test (pre-use after sterilisation or post-use): filter ID and lot, type and pore size as the master (yes/no), test method, wetting fluid, maker''s limit, product factor, result, temperature, tester and printout, passed, by (core employee id) and checked by.';

-- filtration_v1 (request 3, filter use): one row per signed round of a sterile filtration (once before filling, or in
-- rounds at the filler) or a clarifying filtration: the filter train IDs, the bioburden sample before the filter, the
-- receiving vessel's sterilisation load, times, highest pressure difference, flow, quantity filtered, within limits.
create view filtration_v1 with (security_barrier) as
select b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code,
  (v.doc->'stages'->n.stage->>'key') || '/' || (st.step->>'key') as step,
  coalesce(nullif(st.step->>'name', ''), n.place, (v.doc->'stages'->n.stage->>'name') || ' › ' || (st.step->>'key')) as step_name, n.round,
  case st.step->'block'->>'id' when 'filtration-clarifying' then 'clarifying' when 'filtration-inline' then 'sterile at the filler' else 'sterile' end as filtration_kind,
  n.vals->>'filters' as filter_ids, n.vals->>'bioburdenId' as bioburden_sample_id, n.vals->>'vesselLoad' as receiving_vessel_load,
  n.vals->>'start' as started, n.vals->>'end' as ended, case when n.vals->'pressure'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'pressure'->>'value')::numeric end as pressure_difference_bar, case when n.vals->'flow'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'flow'->>'value')::numeric end as flow_ml_min,
  case when n.vals->'filtered'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'filtered'->>'value')::numeric end as filtered_quantity, n.vals->'filtered'->>'unit' as filtered_unit,
  case when n.results is null then null else not exists (select 1 from jsonb_each(n.results) r where jsonb_typeof(r.value) = 'object' and r.value->>'ok' = 'false') end as within_limits,
  n.done_at as recorded_at, n.done_by as recorded_by, n.done_by_employee_id as recorded_by_employee_id, n.checked_by,
  now() as read_at, n.last_at as data_as_of
from step_round_now n
join batches b on b.id = n.batch_id
join master_versions v on v.id = b.master_version_id
cross join lateral (select v.doc->'stages'->n.stage->'steps'->n.step as step) st
where n.signed_done and st.step->'block'->>'id' in ('filtration', 'filtration-inline', 'filtration-clarifying');

revoke all on filtration_v1 from public;
comment on view filtration_v1 is 'One row per signed round of a filtration (sterile, sterile at the filler, clarifying): filter train IDs, bioburden sample, receiving vessel load, start and end as typed, highest pressure difference, flow, quantity filtered, within limits, by and checked by.';

-- inspection_v1 (request 12): one row per signed 100 % inspection step: visual inspection (units in, rejects per defect
-- class, samples, good out, inspector qualified), container-closure integrity and headspace gas (machine, standards,
-- tested, rejected, passed), and the AQL inspection after it (lot size, defects per class, decision); with the values as
-- recorded, within limits, who inspected (core employee id) and who checked.
create view inspection_v1 with (security_barrier) as
select b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code, st.step->'block'->>'id' as inspection_type,
  (v.doc->'stages'->n.stage->>'key') || '/' || (st.step->>'key') as step,
  coalesce(nullif(st.step->>'name', ''), n.place, (v.doc->'stages'->n.stage->>'name') || ' › ' || (st.step->>'key')) as step_name, n.round,
  n.vals->'machine'->>'code' as machine_code, coalesce(case when n.vals->'unitsIn'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'unitsIn'->>'value')::numeric end, case when n.vals->'tested'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'tested'->>'value')::numeric end, case when n.vals->'lotSize'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'lotSize'->>'value')::numeric end) as units_inspected,
  coalesce(case when n.vals->'unitsOut'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'unitsOut'->>'value')::numeric end, case when n.vals->'passed'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'passed'->>'value')::numeric end) as units_passed,
  case when st.step->'block'->>'id' = 'visual-inspect' then coalesce(case when n.vals->'particles'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'particles'->>'value')::numeric end, 0) + coalesce(case when n.vals->'glass'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'glass'->>'value')::numeric end, 0) + coalesce(case when n.vals->'fillLevel'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'fillLevel'->>'value')::numeric end, 0)
    + coalesce(case when n.vals->'closure'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'closure'->>'value')::numeric end, 0) + coalesce(case when n.vals->'other'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'other'->>'value')::numeric end, 0) else case when n.vals->'rejected'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'rejected'->>'value')::numeric end end as units_rejected,
  case when st.step->'block'->>'id' = 'visual-inspect' then jsonb_build_object('particles', case when n.vals->'particles'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'particles'->>'value')::numeric end, 'glass', case when n.vals->'glass'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'glass'->>'value')::numeric end, 'fill level', case when n.vals->'fillLevel'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'fillLevel'->>'value')::numeric end, 'closure', case when n.vals->'closure'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'closure'->>'value')::numeric end, 'other', case when n.vals->'other'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'other'->>'value')::numeric end)
    when st.step->'block'->>'id' = 'aql-sample' then jsonb_build_object('critical', case when n.vals->'critical'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'critical'->>'value')::numeric end, 'major', case when n.vals->'major'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'major'->>'value')::numeric end, 'minor', case when n.vals->'minor'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'minor'->>'value')::numeric end) end as defects_by_class,
  case when n.vals->'samples'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (n.vals->'samples'->>'value')::numeric end as samples, n.vals->>'qualified' as inspector_qualified,
  coalesce(n.vals->>'standardsBefore', n.vals->>'standards') as standards_before, coalesce(n.vals->>'standardsAfter', n.vals->>'standards') as standards_after,
  st.step->'settings'->>'gas' as headspace_gas, n.results->'aql'->'check'->>'rounded' as aql_decision, n.results->'aql'->'check'->>'shown' as aql_plan,
  case when n.results is null then null else not exists (select 1 from jsonb_each(n.results) r where jsonb_typeof(r.value) = 'object' and r.value->>'ok' = 'false') end as within_limits,
  n.vals as recorded_values, n.done_at as inspected_at, n.done_by as inspected_by, n.done_by_employee_id as inspected_by_employee_id, n.checked_by, n.checked_at,
  now() as read_at, n.last_at as data_as_of
from step_round_now n
join batches b on b.id = n.batch_id
join master_versions v on v.id = b.master_version_id
cross join lateral (select v.doc->'stages'->n.stage->'steps'->n.step as step) st
where n.signed_done and st.step->'block'->>'id' in ('visual-inspect', 'leak-test-100', 'headspace-gas', 'aql-sample');

revoke all on inspection_v1 from public;
comment on view inspection_v1 is 'One row per signed 100 % inspection step: visual-inspect (rejects per defect class), leak-test-100 (container-closure integrity: machine, standards before and after, tested, rejected, passed), headspace-gas, aql-sample (defects per class and the AQL decision); within limits, by (core employee id), checked by.';

reset search_path;
