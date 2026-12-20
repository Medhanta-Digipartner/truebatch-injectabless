import type { FastifyInstance } from 'fastify';
import type { Block, BlockField } from '../shared/blocks/index.js';
import { findBlock } from '../shared/blocks/index.js';
import type { MasterDoc } from '../shared/master/schema.js';
import { chargeLots, isHand, keyId, roomNotCleared, scan as codes, type Source, type StepKey, type StepView, type Value } from '../shared/engine/index.js';
import { roomRefusal } from '../shared/engine/picks.js';
import { lineKeys, WEIGHED, type Dispense } from '../shared/engine/dispense.js';
import { lineOf, pullItem } from './pull.js';
import { dispenses } from './dispense.js';
import { plantText } from '../shared/plant-time.js';

// Client review, 19 Dec 2026: the right batch and the right material at the right line. The server reads the codes and
// compares them with this batch, the step's material, the lots weighed for it, the containers MMS dispensed and the rooms
// of the stage. Anything else is refused in plain words, so a wrong container can never be signed in.

export interface ScanRead { values: Record<string, Value>; sources: Record<string, Source>; problems: string[] }
const refused = (...problems: string[]): ScanRead => ({ values: {}, sources: {}, problems });

/** Whether the step's machine or room was typed by hand (LEAD absent or down): its facts are then typed too. */
export const handPlace = (block: Block, source: Record<string, Source>) => block.fields.some((f) => (f.kind === 'machine' || f.kind === 'room') && isHand(source[f.name]));

const isWeighing = (b: { id: string; version: number }) => findBlock(b)?.gmp === 'weighing';

export async function readScan(app: FastifyInstance, doc: MasterDoc, key: StepKey, f: BlockField, raw: string, batchNo: string, steps: readonly StepView[]): Promise<ScanRead> {
  const stage = doc.stages[key.stage]!;
  const step = stage.steps[key.step]!;
  const block = findBlock(step.block)!;
  const text = raw.trim();
  if (!text) return refused(`${f.label}: scan the code.`);
  const keep = (found: Record<string, string | undefined>, source: Source): ScanRead => {
    const out: ScanRead = { values: { [f.name]: text }, sources: { [f.name]: source }, problems: [] };
    for (const [k, v] of Object.entries(found)) if (v && block.fields.some((x) => x.name === k)) { out.values[k] = v; out.sources[k] = source; }
    return out;
  };

  if (f.scan === 'batch') {
    const c = codes.readBatch(text);
    if ('error' in c) return refused(c.error);
    if (!codes.same(c.batchNo, batchNo)) return refused(`WRONG BATCH: the label is of batch ${c.batchNo}, this record is ${batchNo}. Nothing of batch ${c.batchNo} belongs at this line.`);
    if (!codes.same(c.product, doc.header.productCode)) return refused(`WRONG PRODUCT: the label names ${c.product}, this batch is ${doc.header.productCode} ${doc.header.productName}.`);
    return keep({ foundBatch: `${batchNo} · ${doc.header.productCode} ${doc.header.productName}` }, { from: 'scan', asOf: null, shown: 'read from the label code' });
  }

  // Packing: the filled units on the trays are of the batch this record was issued for.
  if (f.scan === 'bulk') {
    const c = codes.readBatch(text);
    if ('error' in c) return refused(c.error);
    const bulk = steps.find((s) => keyId(s.key) === '0.1.0.1')?.values.bulk;
    if (typeof bulk !== 'string') return refused('The batch of filled units is not recorded in this packing record.');
    if (!codes.same(c.batchNo, bulk)) return refused(`WRONG FILLED UNITS: the trays are of batch ${c.batchNo}, this record packs batch ${bulk}. Take them away from this line.`);
    if (doc.pack && !codes.same(c.product, doc.pack.bulkCode)) return refused(`WRONG PRODUCT: the label names ${c.product}, this record packs ${doc.pack.bulkCode} ${doc.pack.bulkName}.`);
    return keep({ foundBulk: `${bulk} · ${c.product}${doc.pack ? ` ${doc.pack.bulkName}` : ''}` }, { from: 'scan', asOf: null, shown: 'read from the label code' });
  }

  // Packing: the lot issued to this batch for the step's material, by its issue label.
  if (f.scan === 'issued') {
    const want = lineOf(doc, step);
    if (!want) return refused('This step names no material.');
    const c = codes.readIssue(text);
    if ('error' in c) return refused(c.error);
    if (!codes.same(c.batchNo, batchNo)) return refused(`WRONG BATCH: the material was issued to batch ${c.batchNo}, not ${batchNo}. Take it away from this line.`);
    if (!codes.same(c.material, want.code)) return refused(`WRONG MATERIAL: the label names ${c.material}, not ${want.code} ${want.name}.`);
    const given = steps.filter((s) => { const st = doc.stages[s.key.stage]?.steps[s.key.step]; return st?.block.id === 'pack-material-issue' && lineOf(doc, st)?.key === want.key && typeof s.values.lot === 'string'; });
    const mine = given.find((s) => codes.same(s.values.lot as string, c.lot));
    if (!mine) return refused(`WRONG LOT: lot ${c.lot} of ${want.name} was not issued to this batch${given.length ? ` (issued: lot ${given.map((s) => s.values.lot as string).join(', ')})` : ''}.`);
    const q = mine.values.issued;
    return keep({ foundMaterial: `${want.code} · ${want.name}`, foundLot: c.lot, foundIssued: q && typeof q === 'object' && 'value' in q ? `${String(q.value)} ${String(q.unit)}` : undefined }, { from: 'scan', asOf: null, shown: 'label code read, found in this record\'s issue' });
  }

  if (f.scan === 'room') {
    const code = codes.readRoom(text);
    const room = (await app.master.rooms()).find((r) => codes.same(r.code, code));
    if (!room) return refused(`${code} is not a room of master data: scan the code of the room or line.`);
    const no = !room.active ? `${room.code} is not active in master data.` : roomRefusal(stage, room);
    if (no) return refused(`WRONG AREA: ${no}`);
    const unclear = roomNotCleared(doc, steps, key, room.code);
    if (unclear) return refused(unclear);
    const item = await pullItem(app, block, { name: f.name, label: f.label, kind: 'text' }, room, batchNo, doc.header.productCode);
    if (item.problems.length) return refused(...item.problems);
    return keep({ foundRoom: `${room.code} · ${room.name}${isHand(item.source) ? '' : ` (${item.source.shown})`}` }, { from: 'scan', asOf: null, shown: 'read from the area code' });
  }

  // The containers of the step's material.
  const line = lineOf(doc, step);
  if (!line) return refused('This step names no material.');
  const scans = codes.readMaterials(text);
  if ('error' in scans) return refused(scans.error);
  const lots = chargeLots(doc, steps, key, isWeighing)?.lots ?? [];
  const wrong = codes.materialProblems(scans, { batchNo, code: line.code, name: line.name, lots });
  if (wrong.length) return refused(...wrong);
  const lotText = [...new Set(scans.map((s) => s.lot))].join(', ');
  // The containers MMS dispensed for the weighing steps of this material: each of them, and no other.
  const weighing = [...lineKeys(doc).keys()].map((k) => k.split('.').map(Number)).filter(([s, , t]) => { const st = doc.stages[s!]?.steps[t!]; return !!st && !!WEIGHED[st.block.id] && lineOf(doc, st)?.key === line.key; });
  const rows: Dispense[] = [];
  let link: 'ok' | 'down' | 'none' = 'none';
  for (const [s, sub, t] of weighing) {
    const k = { stage: s!, sub: sub!, step: t!, round: 1 };
    const d = await dispenses(app, doc, k, batchNo, steps.filter((v) => keyId(v.key) === keyId(k)).flatMap((v) => v.events));
    if (d?.state === 'ok') { link = 'ok'; rows.push(...d.rows.filter((r) => r.status === 'dispensed' && !r.beforeUndo)); } else if (d?.state === 'down') link = 'down';
  }
  if (link === 'ok' && rows.length) {
    const of = (x: { lot: string; container: string }) => rows.find((r) => codes.same(r.lotNumber, x.lot) && String(r.containerNo ?? '') === x.container);
    const unknown = scans.filter((x) => !of(x));
    if (unknown.length) return refused(...unknown.map((x) => `Container ${x.container} of lot ${x.lot} was not dispensed for ${line.name} in batch ${batchNo} (MMS).`));
    const missing = rows.filter((r) => !scans.some((x) => of(x) === r));
    if (missing.length) return refused(`${scans.length} of ${rows.length} containers scanned. Still to scan: ${missing.map((r) => `container ${r.containerNo} of lot ${r.lotNumber}`).join(', ')}. Scan all of them in one entry.`);
    const mine = scans.map((x) => of(x)!);
    return keep({ foundLot: lotText, foundContainers: `${mine.length} of ${rows.length}`, foundNet: mine.map((r) => `${r.net} ${r.unit}`).join(' + '),
      foundWeighed: [...new Set(mine.map((r) => `${r.weighedBy ?? '—'}, checked by ${r.verifiedBy ?? '—'}${r.weighedAt ? `, ${plantText(new Date(r.weighedAt).toISOString(), true)}` : ''}`))].join('; ') },
    { from: 'mms', asOf: null, shown: 'label code read, found in MMS dispensing' });
  }
  return keep({ foundLot: lotText, foundContainers: String(scans.length) }, { from: 'scan', asOf: null, shown: `read from the label code${link === 'down' ? '; MMS did not answer, not compared with its dispensing' : ''}` });
}
