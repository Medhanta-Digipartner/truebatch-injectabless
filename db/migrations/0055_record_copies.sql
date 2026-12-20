-- Client review, 20 Dec 2026: the packing record carries the whole batch record of the filled units it packed. The record
-- of a released batch is kept as the PDF the app makes (server/record-copy.ts): one copy within a minute of the release
-- and one a quarter of an hour later, when the machine readings of the last steps are in. Insert only: a copy is never
-- changed, the latest one is published.
--
-- batch_record_v1: the latest copy of each released batch: its contents (title and anchor of each section, in order),
-- the SHA-256 of the file and the file. batch_id is batch_fact_v1.batch_id. Packing does not migrate this file.

create table record_copies (
  id bigint generated always as identity primary key,
  batch_id bigint not null references batches (id),
  made_at timestamptz not null default now(),
  contents jsonb not null,
  sha256 text not null,
  pdf bytea not null
);
create index record_copies_batch on record_copies (batch_id, id);
create trigger record_copies_insert_only before update or delete or truncate on record_copies
  for each statement execute function refuse_change();
revoke all on record_copies from truebatch_injectables_app;
revoke all on sequence record_copies_id_seq from truebatch_injectables_app;
grant select on record_copies to truebatch_injectables_app;
grant insert (batch_id, contents, sha256, pdf) on record_copies to truebatch_injectables_app;

do $$
declare
  rep text := case when current_schema() = 'public' then 'report' else current_schema() || '_report' end;
begin
  perform set_config('search_path', format('%I, %I', rep, current_schema()), true);
end $$;

create view batch_record_v1 with (security_barrier) as
select md5('truebatch_injectables:batch:' || b.id)::uuid as batch_id, b.batch_no as batch_number, c.made_at, c.contents, c.sha256, c.pdf,
  now() as read_at, c.made_at as data_as_of
from batches b
cross join lateral (select x.made_at, x.contents, x.sha256, x.pdf from record_copies x where x.batch_id = b.id order by x.id desc limit 1) c;

revoke all on batch_record_v1 from public;
comment on view batch_record_v1 is 'The latest PDF copy of the batch record of each released batch, with its contents and SHA-256 (one row per batch).';

reset search_path;
