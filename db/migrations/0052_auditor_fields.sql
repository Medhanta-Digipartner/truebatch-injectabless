-- Release 1.28.44 (auditor, 8 Dec 2026): small optional fields in the existing steps (no new block version), added at
-- the END of their views; nothing stored here, all read from the step events when read. Packing does not migrate it (no
-- cycles or filter tests there).
-- steriliser_cycle_v1 (0051, replaced in place): chamber_pressure_bar and independent_recorder_temp_c (the sterilise and
-- terminal-sterilise steps' optional chamber pressure and independent recorder readings); lowest_f0 of a version 2
-- terminal load (lethality worked out from the probes, no typed lowestF) is now its lethality, as lethality_f0 (H4).
-- filter_integrity_v1 (0051, replaced in place): filter_role and filter_use_count (the filter test's optional fields).
-- reading_parameters (0039, replaced in place): the new number fields, so reading_v1 publishes them as readings.

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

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
  -- 1.28.44 (H4): a version 2 terminal load (no typed lowestF) gives its worked-out lethality, as lethality_f0.
  coalesce(case when c.v->'lowestF'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (c.v->'lowestF'->>'value')::numeric end, case when c.results->'lethality'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (c.results->'lethality'->>'value')::numeric end) as lowest_f0, (c.v->'maxProduct'->>'value')::numeric as max_product_temp_c,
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
  (c.results->'cycle'->>'ok')::boolean as within_recipe, (c.results->'lethality'->>'ok')::boolean as lethality_within_limit,
  -- 1.28.44: the optional chamber pressure and independent recorder readings in exposure
  case when c.v->'chamberPressure'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (c.v->'chamberPressure'->>'value')::numeric end as chamber_pressure_bar,
  case when c.v->'recorderTemp'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (c.v->'recorderTemp'->>'value')::numeric end as independent_recorder_temp_c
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

create or replace view filter_integrity_v1 with (security_barrier) as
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
  now() as read_at, n.last_at as data_as_of,
  -- 1.28.44: the filter's role (sterilising, vent, clarifying) and use count, optional in the step
  n.vals->>'role' as filter_role, case when n.vals->'useCount'->>'value' ~ '^[0-9]+(\.[0-9]+)?$' then (n.vals->'useCount'->>'value')::numeric end as filter_use_count
from step_round_now n
join batches b on b.id = n.batch_id
join master_versions v on v.id = b.master_version_id
cross join lateral (select v.doc->'stages'->n.stage->'steps'->n.step as step) st
where n.signed_done and st.step->'block'->>'id' = 'filter-test';

comment on view filter_integrity_v1 is 'One row per signed round of a filter integrity test (pre-use after sterilisation or post-use): filter ID and lot, type and pore size as the master (yes/no), test method, wetting fluid, maker''s limit, product factor, result, temperature, tester and printout, passed, by (core employee id) and checked by; the filter''s role (sterilising, vent, clarifying) and use count when recorded (1.28.44).';

-- reading_parameters (not published; reading_v1 reads it): the new number fields, as shared/engine/readings.ts lists them
-- (test/readings.test.ts compares the two). Replaces the list of 0039 in place.
reset search_path;

create or replace view reading_parameters (block, field, label, limit_setting, fixed_limit, limit_of) as values
  ('weigh', 'assay', 'Assay (certificate)', null, null::jsonb, null),
  ('weigh', 'water', 'Water content (certificate)', null, null::jsonb, null),
  ('weigh', 'lod', 'Loss on drying (certificate)', null, null::jsonb, null),
  ('weigh', 'content', 'Content (certificate)', null, null::jsonb, null),
  ('weigh', 'gross', 'Gross weight', null, null::jsonb, null),
  ('weigh', 'tare', 'Tare weight', null, null::jsonb, null),
  ('mix', 'speed', 'Speed', 'speedLimit', null::jsonb, 'each'),
  ('check', 'reading', 'Reading', 'limit', null::jsonb, 'each'),
  ('sub-batch-combine', 'sub1', 'Sub-batch 1', null, null::jsonb, null),
  ('sub-batch-combine', 'sub2', 'Sub-batch 2', null, null::jsonb, null),
  ('sub-batch-combine', 'sub3', 'Sub-batch 3', null, null::jsonb, null),
  ('sub-batch-combine', 'sub4', 'Sub-batch 4', null, null::jsonb, null),
  ('sub-batch-combine', 'sub5', 'Sub-batch 5', null, null::jsonb, null),
  ('sub-batch-combine', 'sub6', 'Sub-batch 6', null, null::jsonb, null),
  ('sub-batch-combine', 'sub7', 'Sub-batch 7', null, null::jsonb, null),
  ('sub-batch-combine', 'sub8', 'Sub-batch 8', null, null::jsonb, null),
  ('sub-batch-combine', 'sub9', 'Sub-batch 9', null, null::jsonb, null),
  ('sub-batch-combine', 'sub10', 'Sub-batch 10', null, null::jsonb, null),
  ('sub-batch-combine', 'output', 'Combined weight', null, null::jsonb, null),
  ('qa-sample', 'taken', 'Units taken', 'sampleLimit', null::jsonb, 'each'),
  ('stage-yield', 'output', 'Output', null, null::jsonb, null),
  ('stage-yield', 'samples', 'Samples', null, null::jsonb, null),
  ('stage-yield', 'rejects', 'Rejects', null, null::jsonb, null),
  ('blend-uniformity', 'results', 'Content at 10 locations (% of label claim)', 'meanLimit', null::jsonb, 'mean'),
  ('dry-constant', 'weight', 'Sample weight', null, null::jsonb, null),
  ('lab-tests', 'test1', 'Lab test 1', 'limit1', null::jsonb, 'each'),
  ('lab-tests', 'test2', 'Lab test 2', 'limit2', null::jsonb, 'each'),
  ('lab-tests', 'test3', 'Lab test 3', 'limit3', null::jsonb, 'each'),
  ('aql-sample', 'lotSize', 'Lot size (good units)', null, null::jsonb, null),
  ('aql-sample', 'critical', 'Critical defects found', null, null::jsonb, null),
  ('aql-sample', 'major', 'Major defects found', null, null::jsonb, null),
  ('aql-sample', 'minor', 'Minor defects found', null, null::jsonb, null),
  ('bulk-adjust', 'measured', 'Measured concentration', null, null::jsonb, null),
  ('bulk-adjust', 'bulk', 'Bulk quantity in the vessel', null, null::jsonb, null),
  ('bulk-adjust', 'added', 'Quantity added', null, null::jsonb, null),
  ('bulk-test', 'ph', 'pH', 'phLimit', null::jsonb, 'each'),
  ('bulk-test', 'density', 'Density', 'densityLimit', null::jsonb, 'each'),
  ('bulk-test', 'assay', 'Assay (% of target)', 'assayLimit', null::jsonb, 'each'),
  ('bulk-test', 'osmolality', 'Osmolality', 'osmolalityLimit', null::jsonb, 'each'),
  ('bulk-test', 'oxygen', 'Dissolved oxygen', 'oxygenLimit', null::jsonb, 'each'),
  ('bulk-test', 'solvent', 'Residual solvent', 'solventLimit', null::jsonb, 'each'),
  ('component-wash', 'count', 'Components or parts washed', null, null::jsonb, null),
  ('component-wash', 'conductivity', 'Final rinse conductivity', 'conductivityLimit', null::jsonb, 'each'),
  ('depyrogenate', 'hotZone', 'Hot-zone temperature', 'hotZoneLimit', null::jsonb, 'each'),
  ('depyrogenate', 'beltSpeed', 'Belt speed', 'beltSpeedLimit', null::jsonb, 'each'),
  ('depyrogenate', 'particles', 'Particles ≥ 0.5 µm at the exit', 'particleLimit', null::jsonb, 'each'),
  ('depyrogenate', 'count', 'Containers through', null, null::jsonb, null),
  ('dissolve', 'speed', 'Speed', 'speedLimit', null::jsonb, 'each'),
  ('dissolve', 'temperature', 'Temperature', 'temperatureLimit', null::jsonb, 'each'),
  ('dry-probe', 'reading', 'Probe reading', 'endPointLimit', null::jsonb, 'each'),
  ('dry-probe', 'temperature', 'Product temperature', null, null::jsonb, null),
  ('ds-thaw-pool', 'containers', 'Containers pooled', null, null::jsonb, null),
  ('ds-thaw-pool', 'net', 'Net weight of each container', null, null::jsonb, null),
  ('ds-thaw-pool', 'thawTemp', 'Thaw temperature', 'thawTempLimit', null::jsonb, 'each'),
  ('ds-thaw-pool', 'concentration', 'Concentration (certificate)', 'concentrationLimit', null::jsonb, 'each'),
  ('ds-thaw-pool', 'density', 'Density (certificate or measured)', null, null::jsonb, null),
  ('fill', 'weights', 'Net fill weight per needle', 'meanLimit', null::jsonb, 'mean'),
  ('fill', 'headspace', 'Headspace oxygen', 'headspaceLimit', null::jsonb, 'each'),
  ('fill', 'counter', 'Counter', null, null::jsonb, null),
  ('fill-suspension', 'weights', 'Net fill weight per needle', 'meanLimit', null::jsonb, 'mean'),
  ('fill-suspension', 'headspace', 'Headspace oxygen', 'headspaceLimit', null::jsonb, 'each'),
  ('fill-suspension', 'counter', 'Counter', null, null::jsonb, null),
  ('filter-test', 'temperature', 'Test temperature', null, null::jsonb, null),
  ('filter-test', 'result', 'Result', null, null::jsonb, null),
  ('filter-test', 'useCount', 'Times this filter has been used (this use included)', null, null::jsonb, null),
  ('filtration', 'pressure', 'Highest pressure difference', 'pressureLimit', null::jsonb, 'each'),
  ('filtration', 'filtered', 'Filtered quantity', 'filteredLimit', null::jsonb, 'each'),
  ('filtration-clarifying', 'pressure', 'Highest pressure difference', 'pressureLimit', null::jsonb, 'each'),
  ('filtration-inline', 'pressure', 'Pressure difference across the filter', 'pressureLimit', null::jsonb, 'each'),
  ('filtration-inline', 'flow', 'Flow', 'flowLimit', null::jsonb, 'each'),
  ('headspace-gas', 'tested', 'Units tested', null, null::jsonb, null),
  ('headspace-gas', 'rejected', 'Units rejected', null, null::jsonb, null),
  ('headspace-gas', 'passed', 'Units passed', null, null::jsonb, null),
  ('headspace-gas', 'lowest', 'Lowest gas reading of the units tested', 'gasLimit', null::jsonb, 'each'),
  ('heat-treatment', 'units', 'Units', null, null::jsonb, null),
  ('heat-treatment', 'temperature', 'Lowest product temperature', 'temperatureLimit', null::jsonb, 'each'),
  ('heat-treatment', 'time', 'Time at temperature', 'timeLimit', null::jsonb, 'each'),
  ('irradiation', 'boxes', 'Boxes sent', null, null::jsonb, null),
  ('irradiation', 'unitsSent', 'Units sent', null, null::jsonb, null),
  ('irradiation', 'minDose', 'Minimum dose per box', null, null::jsonb, null),
  ('irradiation', 'maxDose', 'Maximum dose per box', null, null::jsonb, null),
  ('irradiation', 'unitsBack', 'Units back', null, null::jsonb, null),
  ('leak-test-100', 'tested', 'Units tested', null, null::jsonb, null),
  ('leak-test-100', 'rejected', 'Units rejected', null, null::jsonb, null),
  ('leak-test-100', 'passed', 'Units passed', null, null::jsonb, null),
  ('make-up', 'gross', 'Vessel gross weight', null, null::jsonb, null),
  ('make-up', 'tare', 'Vessel tare weight', null, null::jsonb, null),
  ('make-up', 'temperature', 'Temperature', 'temperatureLimit', null::jsonb, 'each'),
  ('nitrogen', 'flow', 'Gas flow', null, null::jsonb, null),
  ('nitrogen', 'oxygen', 'Oxygen (dissolved mg/L, or headspace % v/v)', 'oxygenLimit', null::jsonb, 'each'),
  ('ph-adjust', 'ph', 'pH', 'phLimit', null::jsonb, 'each'),
  ('ph-adjust', 'temperature', 'Temperature', null, null::jsonb, null),
  ('ph-adjust', 'added', 'Volume added this round', null, null::jsonb, null),
  ('powder-fill', 'weights', 'Net fill weight per unit', null, null::jsonb, null),
  ('powder-fill', 'humidity', 'Room relative humidity', 'humidityLimit', null::jsonb, 'each'),
  ('powder-fill', 'counter', 'Counter', null, null::jsonb, null),
  ('powder-fill', 'assay', 'Assay or content (certificate)', null, null::jsonb, null),
  ('powder-fill', 'water', 'Water content (certificate)', null, null::jsonb, null),
  ('powder-fill', 'lod', 'Loss on drying (certificate)', null, null::jsonb, null),
  ('powder-fill', 'otherPerUnit', 'Other active per unit (from the blend assay)', 'otherLimit', null::jsonb, 'each'),
  ('room-status', 'pressure', 'Differential pressure', 'pressureLimit', null::jsonb, 'each'),
  ('room-status', 'temperature', 'Temperature', 'temperatureLimit', null::jsonb, 'each'),
  ('room-status', 'humidity', 'Relative humidity', 'humidityLimit', null::jsonb, 'each'),
  ('seal-check', 'checked', 'Units checked', null, null::jsonb, null),
  ('seal-check', 'defects', 'Defective units', 'defectLimit', null::jsonb, 'each'),
  ('seal-check', 'force', 'Seal force or removal torque', 'forceLimit', null::jsonb, 'each'),
  ('siliconise', 'concentration', 'Emulsion concentration', 'concentrationLimit', null::jsonb, 'each'),
  ('siliconise', 'count', 'Components siliconised', null, null::jsonb, null),
  ('siliconise', 'phaseMinutes', 'Time of each phase (printout, in the recipe''s order)', null, null::jsonb, null),
  ('siliconise', 'phaseMin', 'Lowest value in each phase (printout)', null, null::jsonb, null),
  ('siliconise', 'phaseMax', 'Highest value in each phase (printout)', null, null::jsonb, null),
  ('solvent-strip', 'flow', 'Gas flow this stage', 'flowLimit', null::jsonb, 'each'),
  ('solvent-strip', 'solvent', 'Residual solvent', 'solventLimit', null::jsonb, 'each'),
  ('sterilise', 'exposure', 'Time at sterilising temperature', 'exposureLimit', null::jsonb, 'each'),
  ('sterilise', 'lowest', 'Lowest probe temperature in exposure', 'lowestLimit', null::jsonb, 'each'),
  ('sterilise', 'chamberPressure', 'Chamber pressure in exposure (printout)', null, null::jsonb, null),
  ('sterilise', 'recorderTemp', 'Independent recorder: temperature in exposure', null, null::jsonb, null),
  ('sterilise', 'phaseMinutes', 'Time of each phase (printout, in the recipe''s order)', null, null::jsonb, null),
  ('sterilise', 'phaseMin', 'Lowest value in each phase (printout)', null, null::jsonb, null),
  ('sterilise', 'phaseMax', 'Highest value in each phase (printout)', null, null::jsonb, null),
  ('terminal-sterilise', 'units', 'Units in the load', null, null::jsonb, null),
  ('terminal-sterilise', 'lowestF', 'Lowest probe lethality (printout)', 'lethalityLimit', null::jsonb, 'each'),
  ('terminal-sterilise', 'exposure', 'Exposure time', 'exposureLimit', null::jsonb, 'each'),
  ('terminal-sterilise', 'maxProduct', 'Highest product temperature', 'maxProductLimit', null::jsonb, 'each'),
  ('terminal-sterilise', 'chamberPressure', 'Chamber pressure in exposure (printout)', null, null::jsonb, null),
  ('terminal-sterilise', 'recorderTemp', 'Independent recorder: temperature in exposure', null, null::jsonb, null),
  ('terminal-sterilise', 'probe1', 'Probe 1: temperatures from the printout', null, null::jsonb, null),
  ('terminal-sterilise', 'probe2', 'Probe 2: temperatures from the printout', null, null::jsonb, null),
  ('terminal-sterilise', 'probe3', 'Probe 3: temperatures from the printout', null, null::jsonb, null),
  ('treat-until-clear', 'added', 'Added this round', null, null::jsonb, null),
  ('unit-reconcile', 'good', 'Good units', null, null::jsonb, null),
  ('unit-reconcile', 'fillRejects', 'Filling rejects', null, null::jsonb, null),
  ('unit-reconcile', 'inspectionRejects', 'Inspection and leak-test rejects', null, null::jsonb, null),
  ('unit-reconcile', 'samples', 'Samples', null, null::jsonb, null),
  ('unit-reconcile', 'removed', 'Units removed at interventions', null, null::jsonb, null),
  ('unit-reconcile', 'other', 'Other losses', null, null::jsonb, null),
  ('vehicle', 'temperature', 'Temperature', 'temperatureLimit', null::jsonb, 'each'),
  ('vehicle', 'quantity', 'Quantity collected', 'quantityLimit', null::jsonb, 'each'),
  ('visual-inspect', 'unitsIn', 'Units in', null, null::jsonb, null),
  ('visual-inspect', 'particles', 'Rejects: particles', null, null::jsonb, null),
  ('visual-inspect', 'glass', 'Rejects: glass or container defects', null, null::jsonb, null),
  ('visual-inspect', 'fillLevel', 'Rejects: fill level', null, null::jsonb, null),
  ('visual-inspect', 'closure', 'Rejects: closure', null, null::jsonb, null),
  ('visual-inspect', 'other', 'Rejects: other', null, null::jsonb, null),
  ('visual-inspect', 'samples', 'Samples', null, null::jsonb, null),
  ('visual-inspect', 'unitsOut', 'Good units out', null, null::jsonb, null),
  ('chamber-seal', 'readings', 'Position or peel strength per unit', null, null::jsonb, null),
  ('column', 'volume', 'Fraction volume', null, null::jsonb, null),
  ('column', 'conductivity', 'Conductivity', 'conductivityLimit', null::jsonb, 'each'),
  ('em-filling', 'particles05', 'Particles ≥ 0.5 µm', null, null::jsonb, null),
  ('em-filling', 'particles5', 'Particles ≥ 5 µm', null, null::jsonb, null),
  ('evaporate', 'pressure', 'Absolute pressure', 'pressureLimit', null::jsonb, 'each'),
  ('evaporate', 'bath', 'Bath temperature', 'bathLimit', null::jsonb, 'each'),
  ('ffs-run', 'weights', 'Net fill weight per unit', 'meanLimit', null::jsonb, 'mean'),
  ('ffs-run', 'counter', 'Counter', null, null::jsonb, null),
  ('ffs-run', 'parison', 'Parison (extrusion) temperature (BFS)', 'parisonLimit', null::jsonb, 'each'),
  ('harden', 'temperature', 'Temperature', 'temperatureLimit', null::jsonb, 'each'),
  ('harden', 'speed', 'Stirring speed', null, null::jsonb, null),
  ('harden', 'washes', 'Wash rounds', null, null::jsonb, null),
  ('homogenise', 'pressure', 'Pressure', 'pressureLimit', null::jsonb, 'each'),
  ('homogenise', 'speed', 'Speed', 'speedLimit', null::jsonb, 'each'),
  ('homogenise', 'outlet', 'Outlet temperature', 'outletLimit', null::jsonb, 'each'),
  ('incubate', 'temperature', 'Temperature (product, for a freeze)', 'temperatureLimit', null::jsonb, 'each'),
  ('incubate', 'ph', 'pH', null, null::jsonb, null),
  ('incubate', 'extent', 'Extent (encapsulated or adsorbed)', 'extentLimit', null::jsonb, 'each'),
  ('incubated-bioburden', 'volume', 'Product filtered', null, null::jsonb, null),
  ('incubated-bioburden', 'count', 'Count', null, null::jsonb, null),
  ('incubated-em', 'count', 'Count', null, null::jsonb, null),
  ('incubated-em', 'sampled', 'Air sampled (an air sample)', null, null::jsonb, null),
  ('incubated-em', 'exposure', 'Plate exposure (a settle plate)', null, null::jsonb, null),
  ('incubated-lab', 'count', 'Count (CFU; a BI: 0 = no growth)', 'countLimit', null::jsonb, 'each'),
  ('incubated-results', 'count', 'Count (CFU; a BI: 0 = no growth)', 'countLimit', null::jsonb, 'each'),
  ('interventions', 'removed', 'Units removed', null, null::jsonb, null),
  ('isolator-decon', 'leakRate', 'Leak test', 'leakLimit', null::jsonb, 'each'),
  ('isolator-decon', 'h2o2', 'H2O2 at the end of aeration', 'h2o2Limit', null::jsonb, 'each'),
  ('lyo-cycle', 'freezeShelfMin', 'Freezing: lowest shelf temperature', 'freezeLimit', null::jsonb, 'each'),
  ('lyo-cycle', 'primaryPressureMax', 'Primary drying: highest chamber pressure', 'primaryPressureLimit', null::jsonb, 'each'),
  ('lyo-cycle', 'primaryShelfMax', 'Primary drying: highest shelf temperature', 'primaryShelfLimit', null::jsonb, 'each'),
  ('lyo-cycle', 'secondaryShelfMax', 'Secondary drying: highest shelf temperature', 'secondaryShelfLimit', null::jsonb, 'each'),
  ('lyo-cycle', 'productMax', 'Highest product probe temperature', 'productLimit', null::jsonb, 'each'),
  ('lyo-cycle', 'pressureRise', 'End of primary: pressure rise (or Pirani − capacitance)', 'riseLimit', null::jsonb, 'each'),
  ('lyo-cycle', 'annealingShelf', 'Annealing: shelf temperature (when the recipe has an annealing phase)', 'annealingLimit', null::jsonb, 'each'),
  ('lyo-cycle', 'phaseMinutes', 'Time of each phase (printout, in the recipe''s order)', null, null::jsonb, null),
  ('lyo-cycle', 'phaseMin', 'Lowest value in each phase (printout)', null, null::jsonb, null),
  ('lyo-cycle', 'phaseMax', 'Highest value in each phase (printout)', null, null::jsonb, null),
  ('lyo-load', 'leakRate', 'Chamber leak rate', 'leakLimit', null::jsonb, 'each'),
  ('lyo-load', 'shelfTemp', 'Shelf temperature', 'shelfLimit', null::jsonb, 'each'),
  ('lyo-load', 'loaded', 'Vials or trays loaded', null, null::jsonb, null),
  ('lyo-load', 'probes', 'Product probes placed', null, null::jsonb, null),
  ('lyo-load', 'shelves', 'Shelves loaded', null, null::jsonb, null),
  ('lyo-load', 'traysPerShelf', 'Trays per shelf (a tray load)', null, null::jsonb, null),
  ('lyo-load', 'fillPerTray', 'Fill per tray (a bulk tray load)', null, null::jsonb, null),
  ('lyo-unload', 'stopperPressure', 'Stoppering pressure (absolute)', 'stopperLimit', null::jsonb, 'each'),
  ('lyo-unload', 'unloaded', 'Units or trays unloaded', null, null::jsonb, null),
  ('lyo-unload', 'damaged', 'Not stoppered or damaged', null, null::jsonb, null),
  ('phase-prep', 'temperature', 'Temperature', 'temperatureLimit', null::jsonb, 'each'),
  ('plunger-check', 'position', 'Plunger position per unit', null, null::jsonb, null),
  ('plunger-check', 'bubble', 'Largest bubble', 'bubbleLimit', null::jsonb, 'each'),
  ('rtu-bags', 'carriers', 'Carriers', null, null::jsonb, null),
  ('rtu-bags', 'decay', 'Pressure decay per carrier', null, null::jsonb, null),
  ('rtu-tubs', 'received', 'Tubs received', null, null::jsonb, null),
  ('rtu-tubs', 'used', 'Tubs used', null, null::jsonb, null),
  ('size-check', 'size', 'd50 or Z-average', 'sizeLimit', null::jsonb, 'each'),
  ('size-check', 'd90', 'd90', 'd90Limit', null::jsonb, 'each'),
  ('size-check', 'pdi', 'PDI', 'pdiLimit', null::jsonb, 'each'),
  ('size-check', 'pfat5', 'PFAT5 (% fat > 5 µm)', 'pfat5Limit', null::jsonb, 'each'),
  ('spray-dry', 'inlet', 'Inlet temperature', 'inletLimit', null::jsonb, 'each'),
  ('spray-dry', 'outlet', 'Outlet temperature', 'outletLimit', null::jsonb, 'each'),
  ('spray-dry', 'feed', 'Feed rate', null, null::jsonb, null),
  ('spray-dry', 'gas', 'Atomising gas', null, null::jsonb, null),
  ('spray-dry', 'solvent', 'Residual solvent', 'solventLimit', null::jsonb, 'each'),
  ('spray-dry', 'lod', 'Loss on drying', 'lodLimit', null::jsonb, 'each'),
  ('spray-dry', 'powder', 'Powder collected', null, null::jsonb, null),
  ('tff', 'retentate', 'Retentate volume', null, null::jsonb, null),
  ('tff', 'permeate', 'Permeate collected so far', null, null::jsonb, null),
  ('tff', 'tmp', 'Transmembrane pressure', 'tmpLimit', null::jsonb, 'each'),
  ('tff', 'temperature', 'Temperature', null, null::jsonb, null),
  ('tff', 'endValue', 'Ethanol or conductivity at the end', 'endLimit', null::jsonb, 'each'),
  ('container-issue', 'issued', 'Quantity issued', null, null::jsonb, null),
  ('container-issue', 'returned', 'Count returned to stores at the end', null, null::jsonb, null),
  ('container-return', 'returned', 'Quantity returned to stores', null, null::jsonb, null),
  ('device-assembly', 'issued', 'Components issued', null, null::jsonb, null),
  ('device-assembly', 'unitsIn', 'Filled units fed to the line', null, null::jsonb, null),
  ('device-assembly', 'tested', 'Devices tested for function', null, null::jsonb, null),
  ('device-assembly', 'failed', 'Devices that failed the function test', null, '{"high":"0","unit":"units"}'::jsonb, 'each'),
  ('device-assembly', 'force', 'Activation force (mean of the tested devices)', 'forceLimit', null::jsonb, 'each'),
  ('device-assembly', 'inspected', 'Devices inspected (AQL sample)', null, null::jsonb, null),
  ('device-assembly', 'critical', 'Critical defects found', null, null::jsonb, null),
  ('device-assembly', 'major', 'Major defects found', null, null::jsonb, null),
  ('device-assembly', 'minor', 'Minor defects found', null, null::jsonb, null),
  ('device-assembly', 'good', 'Good devices assembled', null, null::jsonb, null),
  ('device-assembly', 'rejected', 'Devices rejected', null, null::jsonb, null),
  ('device-assembly', 'samples', 'Devices taken as samples (QC and reserve)', null, null::jsonb, null),
  ('device-assembly', 'componentRejects', 'Components rejected (damaged, not assembled)', null, null::jsonb, null),
  ('device-assembly', 'returned', 'Components returned to stores', null, null::jsonb, null)
;
