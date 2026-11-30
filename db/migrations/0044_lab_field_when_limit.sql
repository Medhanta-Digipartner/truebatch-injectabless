-- Loop round 1 (30 Nov 2026, Injectables bulk test): a lab request asks QC only for the in-process tests the master asks
-- for. An optional test with a fixed unit that the block checks against a limit of the master (the bulk test's pH,
-- density, assay, osmolality, dissolved oxygen, residual solvent) is asked only when the master sets that limit
-- (shared/engine/lims.ts limitSetting). lab_field_parameters (not published) gains when_setting at its end, the limit
-- setting; master_lab_field_v1 is replaced in place with the same columns, leaving out a test the master does not ask
-- for (as the lab request). Nothing stored changes. Packing migrates this file too.

create or replace view lab_field_parameters (block, block_name, field, code, label, label_setting, unit, unit_setting, individual, when_setting) as values
  ('blend-uniformity', 'Blend uniformity sampling', 'results', 'blend-uniformity.results', 'Content at 10 locations (% of label claim)', null, '%', null, 10, null::text),
  ('lab-tests', 'In-process lab tests (QC lab)', 'test1', 'lab-tests.test1', 'Lab test 1', 'what1', null, 'unit1', null::int, null),
  ('lab-tests', 'In-process lab tests (QC lab)', 'test2', 'lab-tests.test2', 'Lab test 2', 'what2', null, 'unit2', null::int, null),
  ('lab-tests', 'In-process lab tests (QC lab)', 'test3', 'lab-tests.test3', 'Lab test 3', 'what3', null, 'unit3', null::int, null),
  ('bulk-test', 'In-process bulk test (hold)', 'ph', 'bulk-test.ph', 'pH', null, 'pH', null, null::int, 'phLimit'),
  ('bulk-test', 'In-process bulk test (hold)', 'density', 'bulk-test.density', 'Density', null, 'g/mL', null, null::int, 'densityLimit'),
  ('bulk-test', 'In-process bulk test (hold)', 'assay', 'bulk-test.assay', 'Assay (% of target)', null, '%', null, null::int, 'assayLimit'),
  ('bulk-test', 'In-process bulk test (hold)', 'osmolality', 'bulk-test.osmolality', 'Osmolality', null, 'mOsm/kg', null, null::int, 'osmolalityLimit'),
  ('bulk-test', 'In-process bulk test (hold)', 'oxygen', 'bulk-test.oxygen', 'Dissolved oxygen', null, 'mg/L', null, null::int, 'oxygenLimit'),
  ('bulk-test', 'In-process bulk test (hold)', 'solvent', 'bulk-test.solvent', 'Residual solvent', null, 'ppm', null, null::int, 'solventLimit'),
  ('incubated-bioburden', 'Bioburden results (per 100 mL)', 'count', 'incubated-bioburden.count', 'Count', null, 'CFU', null, null::int, null),
  ('incubated-lab', 'Biological indicator and bioburden results', 'count', 'incubated-lab.count', 'Count (CFU; a BI: 0 = no growth)', null, 'CFU', null, null::int, null)
;

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  execute format('create schema if not exists %I', rep);
  execute format('revoke all on schema %I from public', rep);
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create or replace view master_lab_field_v1 with (security_barrier) as
with steps as (
  select v.id as version_id, s.stage_no, t.step_no, s.stage, t.step,
    count(*) over (partition by v.id, t.step->'block'->>'id') as times,
    row_number() over (partition by v.id, t.step->'block'->>'id' order by s.stage_no, t.step_no) as occurrence
  from master_versions v
  cross join lateral jsonb_array_elements(v.doc->'stages') with ordinality s(stage, stage_no)
  cross join lateral jsonb_array_elements(s.stage->'steps') with ordinality t(step, step_no)
  where v.state not in ('retired', 'deleted')
)
select v.doc->'header'->>'productCode' as product_code, v.version_no as master_version, v.state as master_state,
  x.stage->>'name' as stage_title,
  coalesce(nullif(x.step->>'name', ''), p.block_name || coalesce(': ' || (
    select l->>'name' from jsonb_each(x.step->'settings') e cross join jsonb_array_elements(v.doc->'formula') l
    where jsonb_typeof(e.value) = 'object' and e.value ? 'formula' and l->>'key' = e.value->>'formula' limit 1), '')) as step_title,
  p.code || case when x.times > 1 then '@' || x.occurrence else '' end as code,
  coalesce(nullif(trim(x.step->'settings'->>p.label_setting), ''), p.label) as label,
  coalesce(p.unit, x.step->'settings'->>p.unit_setting) as unit,
  p.individual,
  greatest(v.created_at, (select max(e.at) from master_events e where e.version_id = v.id)) as data_as_of
from steps x
join master_versions v on v.id = x.version_id
join lab_field_parameters p on p.block = x.step->'block'->>'id'
where coalesce(p.unit, x.step->'settings'->>p.unit_setting, '') <> ''
  -- Loop round 1: an optional test with a limit is asked only when the master sets that limit.
  and (p.when_setting is null or coalesce(jsonb_typeof(x.step->'settings'->p.when_setting), 'null') <> 'null');

revoke all on master_lab_field_v1 from public;
comment on view master_lab_field_v1 is 'One row per in-process lab test of each master version that is not retired: product, version, stage and step, the test code as lab_request_v1 names it, label, unit, number of values. For LIMS in-process specifications.';

reset search_path;
