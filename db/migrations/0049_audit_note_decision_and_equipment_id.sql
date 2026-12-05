-- Audit views round 2 (5 Dec 2026): new last columns for the GMP auditor (cards B0028-P08, B0695-P04; equipment key).
-- Every other column as 0029 / 0020, in the same order, names and types; create or replace keeps the grants the
-- platform's set_link gave. Nothing is stored: all is read from the batch events, signatures and step values.
-- deviation_note_v1 (a note without a deviation number, decided once: closed here or sent to Deviations, 0024):
--   decision_reason: the reason typed with the decision (closing here, or sending: asked since 30 Nov 2026; an older
--                    send may have none); null while open and for a note written with a number;
--   decided_at:      when the decision was taken (for 'sent' the same as sent_at);
--   decided_by:      closed here: the name printed on its e-signature (meaning 'exception_closed'); sent: the
--                    person's name (sending is not signed).
-- equipment_use_v1:
--   equipment_master_id: the master-data id of the machine or room (master data's equipment, instrument or room id)
--                        the step pulled (text, as material_use_v1.material_master_id), so readers need not match codes.
-- Not run for TrueBatch Injectables Packing (packing/migrations/0116 is its own views).
do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create or replace view deviation_note_v1 with (security_barrier) as
select n.id as note_id, 'truebatch_injectables:note:' || n.id as source_ref, b.batch_no as batch_number, v.doc->'header'->>'productCode' as product_code,
  coalesce(n.payload->>'where', (v.doc->'stages'->n.stage->>'key') || '/' || (v.doc->'stages'->n.stage->'steps'->n.step->>'key')) as step,
  n.payload->>'text' as note, n.payload->>'reference' as reference,
  case when n.payload->>'reference' is null then null when c.at is not null then 'closed' else 'open' end as status,
  n.at as noted_at, now() as read_at, greatest(n.at, c.at, x.at) as data_as_of,
  case when n.payload->>'reference' is not null then null when x.kind = 'exception_closed' then 'closed' when x.kind = 'exception_sent' then 'sent' else 'open' end as decision,
  case when x.kind = 'exception_sent' then x.at end as sent_at,
  -- Audit views round 2: the reason given with the decision, when it was taken and by whom (null while open).
  x.payload->>'reason' as decision_reason, x.at as decided_at, coalesce(x.signed_by, x.person_name) as decided_by
from step_events n
join batches b on b.id = n.batch_id
join master_versions v on v.id = b.master_version_id
left join lateral (
  select min(x.at) as at from batch_events x where x.batch_id = n.batch_id and x.kind = 'deviation_closed' and x.payload->>'note' = n.id::text
) c on true
left join lateral (
  select e.kind, e.at, e.payload,
    (select g.printed_name from signatures g where g.object_type = 'batch_event' and g.object_id = e.id and g.meaning = 'exception_closed') as signed_by,
    (select u.full_name from users u where u.id = e.person_id) as person_name
  from batch_events e where e.batch_id = n.batch_id and e.kind in ('exception_closed', 'exception_sent') and e.payload->>'note' = n.id::text
  order by e.id limit 1
) x on true
where n.kind = 'note';

create or replace view equipment_use_v1 with (security_barrier) as
select b.batch_no as batch_number, u.value->>'code' as equipment_code, u.value->>'type' as equipment_type, u.value->>'room' as room_code,
  (v.doc->'stages'->u.stage->>'key') || '/' || (v.doc->'stages'->u.stage->'steps'->u.step->>'key') as step,
  u.started_at, case when c.closed then least(c.at, d.at) else d.at end as ended_at, now() as read_at, greatest(u.last, c.at, d.at) as data_as_of,
  case when u.clearance_only then v.doc->'stages'->u.stage->>'name'
       else coalesce(u.place, (v.doc->'stages'->u.stage->>'name') || ' › ' || (v.doc->'stages'->u.stage->'steps'->u.step->>'key')) end as step_name,
  -- Audit views round 2: the master-data id of the machine or room (master_data equipment_v1 / room_v1 / instrument_v1 id),
  -- as pulled from master data when the step recorded it (text, as material_use_v1.material_master_id).
  u.value->>'itemId' as equipment_master_id
from (
  -- each machine or room once per batch (its value as the step that names it first recorded it); the step that names
  -- it last, the latest started (the Logbook's "last used by … (stage › step)"); the stages that name it
  select n.batch_id, (array_agg(n.stage order by n.started_at desc nulls last, n.stage desc, n.sub desc, n.step desc, n.round desc))[1] as stage,
    (array_agg(n.step order by n.started_at desc nulls last, n.stage desc, n.sub desc, n.step desc, n.round desc))[1] as step,
    (array_agg(n.value order by n.started_at nulls last, n.stage, n.sub, n.step, n.round))[1] as value,
    (array_agg(n.place order by n.started_at desc nulls last, n.stage desc, n.sub desc, n.step desc, n.round desc))[1] as place,
    min(n.recorded_at) as started_at, max(n.at) as last, array_agg(distinct n.stage) as stages, bool_and(n.clearance) as clearance_only
  from (
    select x.batch_id, x.stage, x.sub, x.step, x.round, x.value, x.at, x.recorded_at, t.started_at, t.place,
      coalesce(xv.doc->'stages'->x.stage->'steps'->x.step->'block'->>'id' in ('line-clearance', 'pack-clearance', 'pack-clearance-after'), false) as clearance
    from (
      -- recorded_at: when this item was first recorded in this field of the step (a correction to it keeps that time)
      select distinct on (e.batch_id, e.stage, e.sub, e.step, e.round, f.key) e.batch_id, e.stage, e.sub, e.step, e.round, f.value, e.at,
        min(e.at) over (partition by e.batch_id, e.stage, e.sub, e.step, e.round, f.key, f.value->>'code') as recorded_at
      from step_events e cross join lateral jsonb_each(e.payload->'values') f
      where e.kind in ('value', 'corrected') and jsonb_typeof(f.value) = 'object' and f.value ? 'itemId'
        -- a weighing instrument (a machine whose type names a balance, the rule of shared/engine/picks.ts) is no use
        and not (f.value->>'room' is distinct from f.value->>'code' and lower(coalesce(f.value->>'type', '')) like '%balance%')
      order by e.batch_id, e.stage, e.sub, e.step, e.round, f.key, e.id desc
    ) x
    join batches xb on xb.id = x.batch_id
    join master_versions xv on xv.id = xb.master_version_id
    cross join lateral (
      select min(y.at) as started_at, (array_agg(y.payload->>'where' order by y.id))[1] as place from step_events y
      where y.batch_id = x.batch_id and y.stage = x.stage and y.sub = x.sub and y.step = x.step and y.round = x.round and y.kind = 'started'
    ) t
  ) n
  group by n.batch_id, n.value->>'code'
) u
join batches b on b.id = u.batch_id
join master_versions v on v.id = b.master_version_id
-- the stages that name it or may run in its room (a room's area is its type; a machine's, the area recorded with it): all closed?
cross join lateral (
  select bool_and(z.at is not null) as closed, max(z.at) as at
  from jsonb_array_elements(v.doc->'stages') with ordinality m(st, i)
  left join batch_events z on z.batch_id = u.batch_id and z.kind = 'stage_closed' and z.payload->>'stage' = (m.i - 1)::text
  where (m.i - 1)::int = any(u.stages) or exists (
    select 1 from jsonb_array_elements_text(m.st->'roomTypes') r
    where lower(r) in (lower(u.value->>'room'), lower(coalesce(u.value->>'area', case when u.value->>'room' = u.value->>'code' then u.value->>'type' end))))
) c
left join lateral (
  select min(z.at) as at from batch_events z where z.batch_id = u.batch_id and z.kind in ('production_approved', 'rejected')
) d on true;

reset search_path;
