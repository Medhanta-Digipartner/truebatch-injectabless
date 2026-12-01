-- packing_batch_v1 (loop round 5, 1 Dec 2026: a lot made and released in TrueBatch reached MMS without its QC report):
-- one new last column, every other column as 0111 (create or replace keeps the grants the platform's set_link gave):
--   coa_number: the report number QC approved the batch with (the CoA picked from QLIMS, or typed by hand while QLIMS
--               was not linked), from the batch's 'qc_approved' event; null before QC approval.
-- MMS keeps it with the finished-goods lot it receives and publishes it in lot_v1.qc_report_ref.

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create or replace view packing_batch_v1 with (security_barrier) as
select md5('truebatch_injectables_packing:batch:' || b.id)::uuid as batch_id, b.batch_no as batch_number, f.v->>'bulk' as coded_batch_number,
  v.doc->'header'->>'productCode' as product_code, v.doc->'pack'->>'bulkCode' as bulk_product_code, v.doc->'pack'->>'type' as pack_type,
  (v.doc->'pack'->>'unitsPerPack')::int as units_per_pack, f.v->>'mfgDate' as mfg_date, fr.r->'expiry'->>'expiry' as expiry_month,
  (g.v->'packs'->>'value')::numeric as packs, (g.v->'cartons'->>'value')::numeric as cartons,
  case when e.released then 'RELEASED' when e.rejected then 'REJECTED' when e.qc then 'QC_APPROVED'
       when e.produced is not null then 'PRODUCTION_APPROVED' else 'IN_PRODUCTION' end as status,
  b.issued_at, e.produced as completed_at, coalesce(e.released, false) as released, now() as read_at, greatest(b.issued_at, s.last, e.last) as data_as_of,
  nullif(g.v->'shippers'->>'value', '')::numeric as shippers,
  case when fd.done then nullif(g.v->'packs'->>'value', '')::numeric end as good_quantity, 'packs'::text as good_unit,
  case when fd.done then fd.yield end as yield_percent,
  rl.at as released_at, rl.by as released_by,
  (select x.payload->>'reportNo' from batch_events x where x.batch_id = b.id and x.kind = 'qc_approved' order by x.id desc limit 1) as coa_number
from batches b
join master_versions v on v.id = b.master_version_id
left join lateral (
  select bool_or(x.kind = 'released') as released, bool_or(x.kind = 'rejected') as rejected, bool_or(x.kind = 'qc_approved') as qc,
    min(x.at) filter (where x.kind = 'production_approved') as produced, max(x.at) as last
  from batch_events x where x.batch_id = b.id
) e on true
left join lateral (select max(x.at) as last from step_events x where x.batch_id = b.id) s on true
-- QA's release: the time of the 'released' batch event and the name its e-signature printed (null until released).
left join lateral (
  select x.at, (select g.printed_name from signatures g where g.object_type = 'batch_event' and g.object_id = x.id and g.meaning = 'released') as by
  from batch_events x where x.batch_id = b.id and x.kind = 'released' order by x.id limit 1
) rl on true
left join lateral (
  select (st.i - 1)::int as stage, (sp.j - 1)::int as step
  from jsonb_array_elements(v.doc->'stages') with ordinality st(x, i), jsonb_array_elements(st.x->'steps') with ordinality sp(y, j)
  where sp.y->'block'->>'id' = 'finished-goods' order by st.i, sp.j limit 1
) fg on true
-- The current values of a step instance (round 1, sub 1): the latest value or correction of each field.
left join lateral (
  select jsonb_object_agg(k, val) as v from (
    select distinct on (x.key) x.key as k, x.value as val
    from step_events y cross join lateral jsonb_each(y.payload->'values') x
    where y.batch_id = b.id and y.stage = 0 and y.sub = 1 and y.step = 0 and y.round = 1 and y.kind in ('value', 'corrected')
    order by x.key, y.id desc) q
) f on true
left join lateral (
  select y.payload->'results' as r from step_events y
  where y.batch_id = b.id and y.stage = 0 and y.sub = 1 and y.step = 0 and y.round = 1 and y.payload ? 'results' order by y.id desc limit 1
) fr on true
left join lateral (
  select jsonb_object_agg(k, val) as v from (
    select distinct on (x.key) x.key as k, x.value as val
    from step_events y cross join lateral jsonb_each(y.payload->'values') x
    where y.batch_id = b.id and y.stage = fg.stage and y.sub = 1 and y.step = fg.step and y.round = 1 and y.kind in ('value', 'corrected')
    order by x.key, y.id desc) q
) g on true
-- The finished goods step signed done (and not sent back since), and its yield in packs as last worked out.
left join lateral (
  select (array_agg(y.kind order by y.id desc) filter (where y.kind in ('done', 'sent_back')))[1] = 'done' as done,
    (select (z.payload->'results'->'yield'->>'value')::numeric from step_events z
       where z.batch_id = b.id and z.stage = fg.stage and z.sub = 1 and z.step = fg.step and z.round = 1 and z.payload->'results' ? 'yield' order by z.id desc limit 1) as yield
  from step_events y where y.batch_id = b.id and y.stage = fg.stage and y.sub = 1 and y.step = fg.step and y.round = 1
) fd on true
where v.doc ? 'pack';

reset search_path;
