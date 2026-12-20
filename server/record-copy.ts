import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Sql } from './db.js';
import { audit } from './audit.js';
import { batchRecord, type RecordSection } from './batch-record.js';
import { batchAnnexes, bulkNo } from './annexes.js';
import { completeRecord } from './full-record.js';
import { render } from './pdf.js';
import { PROVIDER_NAME } from '../shared/engine/index.js';
import { deviationsRead, loadBatch, recordInput, type LoadedBatch } from './routes/batches.js';

// The record of one batch as a PDF file, and the copies TrueBatch Injectables keeps of its released batches for the
// packing record (batch_record_v1, db/migrations/0055).

async function ownRecord(app: FastifyInstance, sql: Sql, l: LoadedBatch, by: string) {
  const [input, devs, annexes] = await Promise.all([recordInput(sql, l, app.master), deviationsRead(app, l), batchAnnexes(app, sql, l)]);
  const { def, contents } = batchRecord({ ...input, deviationsRead: devs.read, annexes }, by, new Date(), app.demo);
  return { pdf: await render(def), contents, missing: annexes.some((a) => a.problem) };
}

/**
 * The record as downloaded. Packing: one file with one index, the packing record and then the whole batch record of the
 * filled units. A batch record that cannot be read is said in the index, never left out in silence; without the link
 * (packing sold alone) the packing record is the whole file.
 */
export async function recordPdf(app: FastifyInstance, sql: Sql, l: LoadedBatch, by: string): Promise<{ name: string; pdf: Uint8Array }> {
  const no = l.batch.batchNo;
  const own = await ownRecord(app, sql, l, by);
  if (!l.doc.pack) return { name: `batch-record-${no}`, pdf: own.pdf };
  const name = `packing-record-${no}`;
  const bulk = bulkNo(l);
  const r = bulk ? await app.links.truebatch_injectables.record(bulk) : null;
  if (!bulk || !r || r.state === 'absent') return { name, pdf: own.pdf };
  const copy = r.state === 'ok' ? r.value : null;
  const status = l.batchEvents.some((e) => e.kind === 'released') ? 'Released' : l.batchEvents.some((e) => e.kind === 'rejected') ? 'Rejected' : 'Not released yet';
  return { name, pdf: await completeRecord({
    title: `Complete packing and batch record ${no}`, product: `${l.doc.header.productCode} ${l.doc.header.productName}`, status, by, demo: app.demo,
    parts: [{ name: 'Packing record', no, pdf: own.pdf, contents: own.contents },
      { name: 'Batch record', no: bulk, ...(copy ? { pdf: copy.pdf, contents: copy.contents, madeAt: copy.madeAt }
        : { contents: [], problem: r.state === 'ok' ? `Not attached: ${PROVIDER_NAME.truebatch_injectables} has no copy of this record yet. It is made when the batch is released; download this file again in a few minutes.` : `Not attached: ${PROVIDER_NAME.truebatch_injectables} did not answer. Download this file again.` }) }],
  }) };
}

/** The form of the record. 2: with the equipment and area logbook; 3: who entered each note; 4: a room's period starts at the last use of a machine in it. Raised when the record gains a report: every released batch is then copied once more. */
export const FORM = 4;

/**
 * Keeps the record of released batches that have no copy yet (or none in the present form), and once more half an hour after the release (the
 * Historian reports the last machine readings ten minutes after the machine is free). A report another product could not
 * give is asked for again for an hour. One batch at a time (`limit`), the newest first. Returns the batches copied.
 */
export async function copyRecords(app: FastifyInstance, sql: Sql, limit = 1): Promise<string[]> {
  const due = await sql<{ id: number; fresh: boolean }[]>`
    select b.id::int, r.at > now() - interval '1 hour' as fresh from batches b
    join batch_events r on r.batch_id = b.id and r.kind = 'released'
    left join lateral (select max(c.made_at) as at, max(c.form) as form from record_copies c where c.batch_id = b.id) c on true
    where c.at is null or c.form < ${FORM} or (c.at < r.at + interval '30 minutes' and now() >= r.at + interval '30 minutes')
    order by c.at is not null, r.at desc limit ${limit}`;
  const done: string[] = [];
  for (const { id, fresh } of due) {
    const l = await loadBatch(sql, id);
    if (!l) continue;
    const { pdf, contents, missing } = await ownRecord(app, sql, l, 'TrueBatch Injectables');
    if (missing && fresh) continue;
    const sha256 = createHash('sha256').update(pdf).digest('hex');
    await sql.begin(async (tx) => {
      await tx`insert into record_copies (batch_id, form, contents, sha256, pdf) values (${id}, ${FORM}, ${tx.json(contents as unknown as RecordSection[] as never)}, ${sha256}, ${pdf})`;
      await audit(tx, { actorId: null, action: 'batch.record_copied', objectType: 'batch', objectId: id, new: { sha256, bytes: pdf.length } });
    });
    done.push(l.batch.batchNo);
  }
  return done;
}

/** Looks every minute inside the server process (as server/late.ts). */
export function scheduleCopies(app: FastifyInstance, sql: Sql, log: (msg: string) => void, everyMs = 60_000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { for (const no of await copyRecords(app, sql)) log(`record of ${no} kept for the packing record`); } catch (e) { log(`batch record copy could not be made: ${(e as Error).message}`); } finally { running = false; }
  };
  const timer = setInterval(tick, everyMs);
  return () => clearInterval(timer);
}
