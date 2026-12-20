-- Owner, 20 Dec 2026: a copy says which form of the batch record it has (server/record-copy.ts, FORM). When the record
-- gains a report (the equipment and area logbook), every released batch gets one new copy in the new form; the copies
-- made before stay as they were. Packing does not migrate this file.
alter table record_copies add column form int not null default 1 check (form >= 1);
grant insert (form) on record_copies to truebatch_injectables_app;
