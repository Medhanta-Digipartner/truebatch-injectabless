-- Release 1.28.44 (auditor views round 4: QP / release certification and the packaging record's approval): TrueBatch
-- Injectables Packing's batch_certification_v1, as TrueBatch Injectables' (db/migrations/0053, which packing does not
-- migrate; ported from TrueBatch Tablets 7f5ea01), with the packing ids and permission codes. Nothing stored: it reads the batch events and their
-- e-signatures when read. Columns only ever added at the end.
--
-- One row per packing batch once production has approved its packing record or it is decided: production's approval
-- of the packing record, QC's approval of the packed product with its report number, and QA's decision, each with the
-- signer's core employee id, login, printed name and time; for a release also the bulk batch whose deviations QA
-- checked (through the links, or confirmed by hand, typed, while a link was off or down).
-- batch_id is packing_batch_v1.batch_id; master_version_id is master_version_v1.master_version_id.
-- bulk_batch_number, bulk_deviations_link, bulk_deviations_typed: as TrueBatch Tablets' columns (the same shape); null for
-- now: TrueBatch Injectables Packing checks the bulk batch's deviations at release but does not record the check in the
-- release event (Tablets does, payload 'bulk').
--
-- line_check_v1 (0119): two new last columns, every other column as 0119 (create or replace keeps the grants the
-- platform's set_link gave), for the code reader / camera / label counter challenge (check_type vision-challenge):
--   challenge_device: camera, code reader or label counter, as recorded (optional on the step; null if not said);
--   challenge_when: start, every N packs, end or after a stop, as recorded (optional; null if not said).
-- Both null for every other check type.

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create view batch_certification_v1 with (security_barrier) as
select md5('truebatch_injectables_packing:batch:' || b.id)::uuid as batch_id, b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code,
  v.doc->'header'->>'productName' as product_name,
  case when jsonb_typeof(v.doc->'pack') = 'object' then 'PACKAGING' else 'MANUFACTURING' end as record_type,
  md5('truebatch_injectables_packing:master_version:' || v.id)::uuid as master_version_id, v.version_no as master_version,
  case when d.kind = 'released' then 'released' when d.kind = 'rejected' and (d.payload->>'abandoned')::boolean then 'abandoned'
       when d.kind = 'rejected' and (d.payload->>'terminated')::boolean then 'terminated' when d.kind = 'rejected' then 'rejected' end as decision,
  case when d.kind is not null then d.kind when e.qc then 'qc_approved' else 'production_approved' end as status,
  d.at as decided_at, dg.printed_name as decided_by, du.employee_id as decided_by_employee_id, du.username as decided_by_login, dg.meaning as decision_meaning,
  case when d.kind = 'released' or (d.kind = 'rejected' and not coalesce((d.payload->>'abandoned')::boolean, false)) then 'truebatch_injectables_packing.qa.release'
       when d.kind = 'rejected' then 'truebatch_injectables_packing.batch.issue' end as decision_permission,
  d.payload->>'reason' as decision_reason,
  pa.at as production_approved_at, pg.printed_name as production_approved_by, pu.employee_id as production_approved_by_employee_id,
  qa.at as qc_approved_at, qg.printed_name as qc_approved_by, qu.employee_id as qc_approved_by_employee_id,
  qa.payload->>'reportNo' as qc_report_number, qa.payload->'source'->>'from' as qc_report_source,
  e.deviations_closed as deviations_closed_by_qa, e.exceptions_closed, e.exceptions_sent as exceptions_sent_to_dive,
  d.payload->'bulk'->>'bulk' as bulk_batch_number, d.payload->'bulk'->>'state' as bulk_deviations_link, d.payload->'bulk'->>'typed' as bulk_deviations_typed,
  now() as read_at, greatest(b.issued_at, e.last) as data_as_of
from batches b
join master_versions v on v.id = b.master_version_id
cross join lateral (
  select bool_or(x.kind = 'qc_approved') as qc, max(x.at) as last,
    (count(*) filter (where x.kind = 'deviation_closed'))::int as deviations_closed,
    (count(*) filter (where x.kind = 'exception_closed'))::int as exceptions_closed,
    (count(*) filter (where x.kind = 'exception_sent'))::int as exceptions_sent
  from batch_events x where x.batch_id = b.id
) e
-- The decision (QA's release or rejection, a termination or an abandonment), production's approval of the record and
-- QC's approval, each the last of its kind, with its e-signature and the signer's core employee id.
left join lateral (select x.id, x.kind, x.at, x.payload from batch_events x where x.batch_id = b.id and x.kind in ('released', 'rejected') order by x.id desc limit 1) d on true
left join signatures dg on dg.object_type = 'batch_event' and dg.object_id = d.id
left join users du on du.id = dg.user_id
left join lateral (select x.id, x.at from batch_events x where x.batch_id = b.id and x.kind = 'production_approved' order by x.id desc limit 1) pa on true
left join signatures pg on pg.object_type = 'batch_event' and pg.object_id = pa.id
left join users pu on pu.id = pg.user_id
left join lateral (select x.id, x.at, x.payload from batch_events x where x.batch_id = b.id and x.kind = 'qc_approved' order by x.id desc limit 1) qa on true
left join signatures qg on qg.object_type = 'batch_event' and qg.object_id = qa.id
left join users qu on qu.id = qg.user_id
where d.id is not null or pa.id is not null;

revoke all on batch_certification_v1 from public;
comment on view batch_certification_v1 is 'One row per batch once production has approved its record or it is decided (released, rejected, terminated or abandoned): production''s approval of the record (review), QC''s approval with its report number (source lims or hand), and the decision with its e-signature (core employee id, login, printed name, time, meaning), the permission the app checks for that decision, its reason, and what the app records at that point: deviation notes closed by QA here, exceptions closed here or sent to DIVE and, for a packing batch, the bulk batch whose deviations were checked (link state; typed: QA''s confirmation while the link was off or down). decision null: waiting for QC or QA.';

create or replace view line_check_v1 with (security_barrier) as
select b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code, st.step->'block'->>'id' as check_type,
  (v.doc->'stages'->n.stage->>'key') || '/' || (st.step->>'key') as step,
  coalesce(nullif(st.step->>'name', ''), n.place, (v.doc->'stages'->n.stage->>'name') || ' › ' || (st.step->>'key')) as step_name,
  n.round, n.done_at as checked_at, n.done_by as checked_by, n.done_by_employee_id as checked_by_employee_id,
  n.checked_by as second_person, n.checked_at as second_person_at, n.vals as recorded_values,
  case when n.results is null then null else not exists (select 1 from jsonb_each(n.results) r where jsonb_typeof(r.value) = 'object' and r.value->>'ok' = 'false') end as within_limits,
  (select string_agg(r.key, ', ' order by r.key) from jsonb_each(coalesce(n.results, '{}')) r where jsonb_typeof(r.value) = 'object' and r.value->>'ok' = 'false') as out_of_limit_checks,
  now() as read_at, n.last_at as data_as_of,
  case when st.step->'block'->>'id' = 'vision-challenge' then n.vals->>'device' end as challenge_device,
  case when st.step->'block'->>'id' = 'vision-challenge' then n.vals->>'occasion' end as challenge_when
from step_round_now n
join batches b on b.id = n.batch_id
join master_versions v on v.id = b.master_version_id
cross join lateral (select v.doc->'stages'->n.stage->'steps'->n.step as step) st
where n.signed_done and st.step->'block'->>'id' in ('line-setup', 'forming-check', 'coding-check', 'vision-challenge', 'online-inspection', 'leak-test', 'carton-check');

comment on view line_check_v1 is 'One row per signed round of a packing line check (line-setup, forming-check, coding-check, vision-challenge = code reader / camera challenge, online-inspection, leak-test, carton-check): when, by (core employee id), the second person where the check needs one, the values recorded (as the record holds them: a number with its unit, or yes/no/text), within_limits (every check of the round passed) and the names of the checks that did not; for the code reader / camera / label counter challenge the device challenged and when (start, every N packs, end, after a stop) as recorded.';

reset search_path;
