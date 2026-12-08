-- Release 1.28.42 (auditor views round 2): step_round_now, the current state of each step round, in the base schema
-- (not published): the last state-changing event, the done and checked events with their signers (as signed), and the
-- values and results recorded since the round was last undone. The helper of the auditor views of both editions
-- (0051, packing 0119); nothing stored. As TrueBatch Tablets' packing 0119.

create view step_round_now as
select r.batch_id, r.stage, r.sub, r.step, r.round, s.last_kind, s.last_kind in ('done', 'checked') as signed_done,
  s.done_id, s.done_at, dg.printed_name as done_by, du.employee_id as done_by_employee_id,
  case when s.last_kind = 'checked' then s.checked_at end as checked_at, case when s.last_kind = 'checked' then cg.printed_name end as checked_by,
  s.place, coalesce(cv.vals, '{}'::jsonb) as vals, rs.results, s.last_at
from (select distinct batch_id, stage, sub, step, round from step_events) r
cross join lateral (
  select (array_agg(x.kind order by x.id desc) filter (where x.kind in ('started', 'done', 'checked', 'sent_back', 'corrected', 'not_applicable', 'undone')))[1] as last_kind,
    max(x.id) filter (where x.kind = 'undone') as undone_id,
    max(x.id) filter (where x.kind = 'done') as done_id, (array_agg(x.at order by x.id desc) filter (where x.kind = 'done'))[1] as done_at,
    max(x.id) filter (where x.kind = 'checked') as checked_id, (array_agg(x.at order by x.id desc) filter (where x.kind = 'checked'))[1] as checked_at,
    (array_agg(x.payload->>'where' order by x.id) filter (where x.kind = 'started'))[1] as place, max(x.at) as last_at
  from step_events x where x.batch_id = r.batch_id and x.stage = r.stage and x.sub = r.sub and x.step = r.step and x.round = r.round
) s
left join signatures dg on dg.object_type = 'step_event' and dg.object_id = s.done_id and dg.meaning = 'performed'
left join users du on du.id = dg.user_id
left join signatures cg on cg.object_type = 'step_event' and cg.object_id = s.checked_id and cg.meaning = 'verified'
-- The current value of each field: the last value or correction that recorded or cleared it, since the last undo.
left join lateral (
  select jsonb_object_agg(f.key, f.value) filter (where f.value is not null) as vals from (
    select distinct on (k.key) k.key, k.value from (
      select x.id, f.key, f.value from step_events x cross join jsonb_each(case when jsonb_typeof(x.payload->'values') = 'object' then x.payload->'values' else '{}' end) f
      where x.batch_id = r.batch_id and x.stage = r.stage and x.sub = r.sub and x.step = r.step and x.round = r.round
        and x.kind in ('value', 'corrected') and x.id > coalesce(s.undone_id, 0)
      union all
      select x.id, c.key, null from step_events x cross join jsonb_array_elements_text(case when jsonb_typeof(x.payload->'cleared') = 'array' then x.payload->'cleared' else '[]' end) c(key)
      where x.batch_id = r.batch_id and x.stage = r.stage and x.sub = r.sub and x.step = r.step and x.round = r.round
        and x.kind in ('value', 'corrected') and x.id > coalesce(s.undone_id, 0)
    ) k order by k.key, k.id desc
  ) f
) cv on true
-- The results (calculations) as last recorded since the last undo.
left join lateral (
  select x.payload->'results' as results from step_events x
  where x.batch_id = r.batch_id and x.stage = r.stage and x.sub = r.sub and x.step = r.step and x.round = r.round
    and x.payload ? 'results' and jsonb_typeof(x.payload->'results') = 'object' and x.id > coalesce(s.undone_id, 0)
  order by x.id desc limit 1
) rs on true;
revoke all on step_round_now from public;
