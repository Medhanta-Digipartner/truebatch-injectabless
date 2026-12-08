-- Release 1.28.42 (auditor views round 2): TrueBatch Injectables Packing's new published views (as TrueBatch Tablets Packing's 0119). Nothing stored: all read
-- the step events, signatures and master versions when read. Columns only ever added at the end.
--
-- step_signature_v1 and master_version_v1 (requests 21 and 20): as TrueBatch Injectables' (db/migrations/0051, which
-- packing does not migrate), master_version_id here is pack_v1.master_version_id.
-- printed_material_v1 (request 9): one row per printed packing material of each packing batch: its issue to the line
-- (lots, quantity, by, the second person's receipt check, label as the master), the specimens kept at line set-up, the
-- reconciliation (issued = used + destroyed + returned, by, checked by) and the batch's destruction of coded leftovers
-- (what, how, by, witnessed by).
-- line_check_v1 (request 25): one row per signed round of a packing line check (line set-up, forming and sealing,
-- coding, camera challenge, on-line inspection, leak test, carton check) with its recorded values and whether every
-- check of the round was within limits.
--
-- step_round_now: the helper in the base schema (db/migrations/0050).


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
select md5('truebatch_injectables_packing:master_version:' || v.id)::uuid as master_version_id, v.master_id, v.doc->'header'->>'productCode' as product_code,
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

create view printed_material_v1 with (security_barrier) as
select b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code, m.m->>'code' as material_code,
  m.m->>'name' as material_name, m.m->>'kind' as material_kind, (m.m->>'coded')::boolean as coded,
  case when jsonb_typeof(iss.vals->'lots') = 'array' and jsonb_array_length(iss.vals->'lots') > 1
    then (select string_agg(l->>'lot', ', ' order by i) from jsonb_array_elements(iss.vals->'lots') with ordinality t(l, i)) else iss.vals->>'lot' end as lots,
  case when iss.vals->'issued'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (iss.vals->'issued'->>'value')::numeric end as issued_quantity,
  coalesce(iss.vals->'issued'->>'unit', m.m->>'unit') as unit, iss.done_at as issued_at, iss.done_by as issued_by, iss.checked_by as issue_checked_by,
  iss.vals->>'matches' as label_matches_master, ls.vals->>'specimens' as specimens_attached,
  case when rec.vals->'used'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (rec.vals->'used'->>'value')::numeric end as used_quantity,
  case when rec.vals->'destroyed'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (rec.vals->'destroyed'->>'value')::numeric end as destroyed_quantity,
  case when rec.vals->'returned'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (rec.vals->'returned'->>'value')::numeric end as returned_quantity,
  case when iss.vals->'issued'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' and rec.signed_done then (iss.vals->'issued'->>'value')::numeric
    - coalesce(case when rec.vals->'used'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (rec.vals->'used'->>'value')::numeric end, 0)
    - coalesce(case when rec.vals->'destroyed'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (rec.vals->'destroyed'->>'value')::numeric end, 0)
    - coalesce(case when rec.vals->'returned'->>'value' ~ '^-?[0-9]+(\.[0-9]+)?$' then (rec.vals->'returned'->>'value')::numeric end, 0) end as unaccounted_quantity,
  (rec.results->'reconciliation'->>'ok')::boolean as reconciled_within_limit,
  case when rec.signed_done then rec.done_at end as reconciled_at, case when rec.signed_done then rec.done_by end as reconciled_by, rec.checked_by as reconciliation_checked_by,
  case when de.signed_done then de.vals->>'what' end as destruction_what, case when de.signed_done then de.vals->>'method' end as destruction_method,
  case when de.signed_done then de.done_at end as destroyed_at, case when de.signed_done then de.done_by end as destroyed_by, de.checked_by as destruction_witnessed_by,
  now() as read_at, greatest(b.issued_at, iss.last_at, rec.last_at, de.last_at, ls.last_at) as data_as_of
from batches b
join master_versions v on v.id = b.master_version_id
cross join lateral jsonb_array_elements(case when jsonb_typeof(v.doc->'pack'->'materials') = 'array' then v.doc->'pack'->'materials' else '[]' end) m(m)
-- The step of a block (for this material, when given) in the master, and its current round 1.
left join lateral (
  select n.* from jsonb_array_elements(v.doc->'stages') with ordinality rs(stage, si) cross join lateral jsonb_array_elements(rs.stage->'steps') with ordinality rt(step, ti)
  join step_round_now n on n.batch_id = b.id and n.stage = rs.si - 1 and n.step = rt.ti - 1
  where rt.step->'block'->>'id' = 'pack-material-issue' and rt.step->'settings'->'material'->>'formula' = m.m->>'key' order by n.signed_done desc, n.sub, n.round limit 1
) iss on true
left join lateral (
  select n.* from jsonb_array_elements(v.doc->'stages') with ordinality rs(stage, si) cross join lateral jsonb_array_elements(rs.stage->'steps') with ordinality rt(step, ti)
  join step_round_now n on n.batch_id = b.id and n.stage = rs.si - 1 and n.step = rt.ti - 1
  where rt.step->'block'->>'id' = 'printed-reconciliation' and rt.step->'settings'->'material'->>'formula' = m.m->>'key' order by n.signed_done desc, n.sub, n.round limit 1
) rec on true
left join lateral (
  select n.* from jsonb_array_elements(v.doc->'stages') with ordinality rs(stage, si) cross join lateral jsonb_array_elements(rs.stage->'steps') with ordinality rt(step, ti)
  join step_round_now n on n.batch_id = b.id and n.stage = rs.si - 1 and n.step = rt.ti - 1
  where rt.step->'block'->>'id' = 'destruction' order by n.signed_done desc, n.sub, n.round limit 1
) de on true
left join lateral (
  select n.* from jsonb_array_elements(v.doc->'stages') with ordinality rs(stage, si) cross join lateral jsonb_array_elements(rs.stage->'steps') with ordinality rt(step, ti)
  join step_round_now n on n.batch_id = b.id and n.stage = rs.si - 1 and n.step = rt.ti - 1
  where rt.step->'block'->>'id' = 'line-setup' and n.signed_done order by n.sub, n.round limit 1
) ls on true
where (m.m->>'printed')::boolean;

revoke all on printed_material_v1 from public;
comment on view printed_material_v1 is 'One row per printed packing material of each packing batch: issue to the line (lots, quantity, unit, when, by, the second person who checked it at receipt, label and artwork as the master), specimens of the coded materials kept at line set-up, the reconciliation (used, destroyed, returned, unaccounted = issued - used - destroyed - returned, within the zero limit, by, checked by) and the batch''s destruction of batch-coded leftovers (what, how, when, by, witnessed by). Reconciliation and destruction columns are null until signed done.';

create view line_check_v1 with (security_barrier) as
select b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code, st.step->'block'->>'id' as check_type,
  (v.doc->'stages'->n.stage->>'key') || '/' || (st.step->>'key') as step,
  coalesce(nullif(st.step->>'name', ''), n.place, (v.doc->'stages'->n.stage->>'name') || ' › ' || (st.step->>'key')) as step_name,
  n.round, n.done_at as checked_at, n.done_by as checked_by, n.done_by_employee_id as checked_by_employee_id,
  n.checked_by as second_person, n.checked_at as second_person_at, n.vals as recorded_values,
  case when n.results is null then null else not exists (select 1 from jsonb_each(n.results) r where jsonb_typeof(r.value) = 'object' and r.value->>'ok' = 'false') end as within_limits,
  (select string_agg(r.key, ', ' order by r.key) from jsonb_each(coalesce(n.results, '{}')) r where jsonb_typeof(r.value) = 'object' and r.value->>'ok' = 'false') as out_of_limit_checks,
  now() as read_at, n.last_at as data_as_of
from step_round_now n
join batches b on b.id = n.batch_id
join master_versions v on v.id = b.master_version_id
cross join lateral (select v.doc->'stages'->n.stage->'steps'->n.step as step) st
where n.signed_done and st.step->'block'->>'id' in ('line-setup', 'forming-check', 'coding-check', 'vision-challenge', 'online-inspection', 'leak-test', 'carton-check');

revoke all on line_check_v1 from public;
comment on view line_check_v1 is 'One row per signed round of a packing line check (line-setup, forming-check, coding-check, vision-challenge = code reader / camera challenge, online-inspection, leak-test, carton-check): when, by (core employee id), the second person where the check needs one, the values recorded (as the record holds them: a number with its unit, or yes/no/text), within_limits (every check of the round passed) and the names of the checks that did not.';

reset search_path;
