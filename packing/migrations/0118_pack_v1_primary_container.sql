-- pack_v1 (auditor round 4, 7 Dec 2026): the primary container of the pack's filled units (vial, ampoule, syringe,
-- cartridge, nebule, bag, bottle), read from the bulk product's name in the packing master (the pack product's name when
-- the bulk's names none), by the words batch_fact_v1 names TrueBatch Injectables' good units by; null when neither
-- name says. Nothing new is typed. The same view, one column added at the end.

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create or replace view pack_v1 with (security_barrier) as
select md5('truebatch_injectables_packing:master_version:' || v.id)::uuid as master_version_id,
  v.doc->'header'->>'productCode' as product_code, v.doc->'header'->>'productName' as product_name,
  v.doc->'pack'->>'bulkCode' as bulk_product_code, v.doc->'pack'->>'bulkName' as bulk_product_name, v.doc->'pack'->>'type' as pack_type,
  case when v.doc->'pack'->>'unitsPerPack' ~ '^[0-9]{1,6}$' then (v.doc->'pack'->>'unitsPerPack')::int end as units_per_pack,
  case when v.doc->'pack'->>'packsPerCarton' ~ '^[0-9]{1,6}$' then (v.doc->'pack'->>'packsPerCarton')::int end as packs_per_carton,
  v.doc->'pack'->>'destination' as destination, v.version_no as master_version, v.state as master_state,
  coalesce(rl.n, 0) as released_batches, rl.last_at as last_released_at,
  now() as read_at, greatest(v.created_at, (select max(e.at) from master_events e where e.version_id = v.id), rl.last_at) as data_as_of,
  coalesce(
    (select k.s from (values (1, 'syringe'), (2, 'cartridge'), (3, 'nebule'), (4, 'ampoule'), (5, 'bag'), (6, 'bottle'), (7, 'vial')) k(n, s)
      where lower(v.doc->'pack'->>'bulkName') ~ ('\m' || k.s) order by k.n limit 1),
    (select k.s from (values (1, 'syringe'), (2, 'cartridge'), (3, 'nebule'), (4, 'ampoule'), (5, 'bag'), (6, 'bottle'), (7, 'vial')) k(n, s)
      where lower(v.doc->'header'->>'productName') ~ ('\m' || k.s) order by k.n limit 1)) as primary_container
from master_versions v
left join lateral (
  select count(distinct b.id)::int as n, max(x.at) as last_at
  from batches b join batch_events x on x.batch_id = b.id and x.kind = 'released' where b.master_version_id = v.id
) rl on true
where jsonb_typeof(v.doc->'pack') = 'object' and v.state in ('approved', 'effective', 'retired');

comment on view pack_v1 is 'One row per packing master version in force or once in force: the pack product and its bulk product (master-data codes, as QLIMS names them), pack type, units per pack, packs per carton, destination, the packing batches QA released of it, and the primary container of its filled units (vial, ampoule, syringe ..., from the product names; null when they name none). For stability coverage per pack type.';

reset search_path;
