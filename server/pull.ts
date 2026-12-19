import type { FastifyInstance } from 'fastify';
import type { MasterEquipment, MasterRoom } from './master.js';
import type { Block, BlockField } from '../shared/blocks/index.js';
import { materialLines, type Container, type FormulaLine, type MasterDoc, type PackMaterial, type Step } from '../shared/master/schema.js';
import { CERTIFICATE, PROVIDER_NAME, bulkIssueProblem, bulkLeft, clauses, readValue, type BulkIssue, type Provider, type Source, type Value } from '../shared/engine/index.js';
import { LOT_USABLE } from './links.js';
import { coaRefusal, coaText, fieldRefusal, inProcessFit, inProcessText, inProcessUnit, isPick, requestWords, requestFits, resultRefusal, resultText, sameUnit, type Coa, type CoaFor, type QcResult } from '../shared/engine/lims.js';
import type { LinkState } from '../shared/engine/links.js';
import { batchRooms, emNoneText, emOfBatch, emProblems, emTyped, emWindow, type EmRow } from '../shared/engine/em.js';
import type { StepEvent } from '../shared/engine/state.js';
import { plantDate } from '../shared/plant-time.js';
import { Dec } from '../shared/templates/index.js';

// What a link gives a step value at write time (owner 15 Nov 2026, TI-11, TI-12): the value as read now, or a
// refusal in plain words; when the link is absent or down, the value is typed by hand (its questions in
// shared/engine/links.ts). Nothing read is kept but what the record keeps (PL-07).

// taken: typed fields the pull has read itself (the units of a part issue), not read again as typed.
// cleared: values of the step that go with the change (a certificate value of the previous lot the new lot has none of).
export interface Pulled { source: Source; values: Record<string, Value>; sources: Record<string, Source>; problems: string[]; taken?: string[]; cleared?: string[] }
const hand = (link: Provider, state: 'absent' | 'down'): Pulled => ({ source: { from: 'hand', link, state }, values: {}, sources: {}, problems: [] });
// A refusal: nothing is stored, so its source is never used.
const refused = (...problems: string[]): Pulled => ({ source: { from: 'hand', link: 'mms', state: 'absent' }, values: {}, sources: {}, problems });

/** The formula line (or packing material) a step works on (its setting that names one). */
export function lineOf(doc: MasterDoc, st: Step): FormulaLine | PackMaterial | Container | undefined {
  const s = Object.values(st.settings).find((v): v is { formula: string } => typeof v === 'object' && 'formula' in v);
  return s && materialLines(doc).find((l) => l.key === s.formula);
}

/** TI-11: a machine or room the Logbook says is fit for use, and not in use by another batch. Line clearance: its facts. */
export async function pullItem(app: FastifyInstance, block: Block, f: BlockField, item: MasterEquipment | MasterRoom, batchNo: string, productCode: string): Promise<Pulled> {
  const r = await app.links.logbook.status(item.itemId);
  if (r.state !== 'ok' || r.value === 'stale') return hand('logbook', r.state === 'absent' ? 'absent' : 'down');
  const s = r.value;
  if (!s) return refused(`${item.code} is not in LEAD, so it cannot be used.`);
  // The line clearance after packing clears the line this batch has just used (it may already be dirty: a stage that
  // names no rooms does not keep the line in use, equipment_use_v1).
  if (!s.fitForUse && block.id !== 'pack-clearance-after') return refused(`${item.code} is not fit for use (LEAD): ${clauses(s.blockers) || stateWords(s.state)}.`);
  // Owner 17 Nov 2026: after an antibiotic, only that product may follow until a product-changeover cleaning is verified in the Logbook.
  if (s.onlyProduct && s.onlyProduct !== productCode) {
    return refused(`${item.code} was last used for an antibiotic (${s.onlyProduct}): a product-changeover cleaning is needed in LEAD before ${productCode}.`);
  }
  if (s.inUseBatch && s.inUseBatch !== batchNo) return refused(`${item.code} is in use by batch ${s.inUseBatch} (LEAD).`);
  const source: Source = { from: 'logbook', asOf: s.checkedAt, shown: clauses([`${item.code}: ${stateWords(s.state)}`, ...s.warnings]) };
  const out: Pulled = { source, values: {}, sources: {}, problems: [] };
  // The line clearance facts the Logbook has (the room, or a packing line): clean (it is fit for use), when and by whom it was cleaned.
  if ((f.kind === 'room' || f.kind === 'machine') && block.gmp === 'line-clearance') {
    const facts: [string, string | null][] = [['clean', 'yes'], ['cleanedOn', s.cleanedAt], ['cleanedBy', s.cleanedBy]];
    for (const [name, v] of facts) if (v && block.fields.some((x) => x.name === name)) { out.values[name] = v; out.sources[name] = source; }
  }
  // Client review, 19 Dec 2026: the whole status of the machine or room, and how its cleaning was accepted.
  if (block.fields.some((x) => x.pulled)) {
    const a = await app.links.logbook.accepted(item.itemId);
    const { cleaning, sterilised } = a.state === 'ok' ? a.value : { cleaning: null, sterilised: null };
    const facts: Record<string, string | null | undefined> = { state: stateWords(s.state), cleanedOn: s.cleanedAt ?? cleaning?.end, cleanedBy: s.cleanedBy ?? cleaning?.performedBy,
      cleanedCheckedBy: cleaning?.verifiedBy, cleanedCheckedOn: cleaning?.verifiedAt, cleanUntil: s.cleanUntil, qualification: s.qualification, calibrationDue: s.calibrationDue, sterilisedOn: sterilised?.end };
    for (const [name, v] of Object.entries(facts)) if (block.fields.some((x) => x.name === name)) { if (v) { out.values[name] = v; out.sources[name] = source; } else (out.cleared ??= []).push(name); }
  }
  return out;
}

/**
 * The room's temperature, humidity and pressure difference from its air handling unit (HVAC), as the Historian has them
 * (client review, 19 Dec 2026: environmental monitoring from the systems, not typed): the newest hour, at most two hours
 * old. `unit`: the AHU the master names. Historian absent, down or silent: nothing is pulled and the values are typed.
 */
export const AIR: Record<string, RegExp> = { temperature: /RoomTemp$/, humidity: /RoomRH$/, pressure: /RoomDP$/ };
export async function pullAir(app: FastifyInstance, block: Block, unit: string, now: Date): Promise<Pulled> {
  const out = hand('historian', 'absent');
  const ahu = (await app.master.equipment()).find((e) => e.code.toLowerCase() === unit.trim().toLowerCase());
  if (!ahu) return out;
  const r = await app.links.historian.air(ahu.itemId, new Date(now.getTime() - 2 * 3_600_000).toISOString(), now.toISOString());
  if (r.state !== 'ok') return out;
  for (const [name, tag] of Object.entries(AIR)) {
    const f = block.fields.find((x) => x.name === name);
    const x = r.value.filter((y) => tag.test(y.tag)).at(-1);
    if (!f?.unit || !x) continue;
    out.values[name] = { value: new Dec(x.avg).toDecimalPlaces(1).toString(), unit: f.unit };
    out.sources[name] = { from: 'historian', asOf: x.at, shown: `${ahu.code} (HVAC) ${x.tag.split('.').at(-1)}, mean of the hour from ${x.at.slice(0, 19)}Z` };
  }
  return out;
}

// A Logbook status in plain words (equipment_status_v1.state), never its key.
export const stateWords = (state: string) => state.replace(/_/g, ' ').replace(/\bpm\b/, 'PM');

// An MMS lot status in plain words.
const LOT_WORDS: Record<string, string> = { quarantine: 'in quarantine', quarantined: 'in quarantine', under_test: 'under test', on_hold: 'on hold' };
const plantDay = (now: Date, tz: string) => now.toLocaleDateString('en-CA', { timeZone: tz });

/**
 * Loop round 2 (1 Dec 2026, TC260014): the certificate values (CERTIFICATE) a step's line works with: the adjusted
 * quantity's potency (the assay; the water on an anhydrous basis, the LOD on the dried basis) or content. None when the
 * step weighs the line as it stands (engine/values.ts lineQuantity).
 */
export function factsUsed(doc: MasterDoc, st: Step): Set<string> {
  const line = lineOf(doc, st);
  const adjusted = Object.values(st.settings).some((v) => typeof v === 'object' && v !== null && 'formula' in v && v.formula === line?.key && 'adjusted' in v && v.adjusted === true);
  const a = line && adjusted && 'adjust' in line ? line.adjust : undefined;
  const out = new Set<string>();
  if (a?.potency) {
    out.add('assay');
    if (a.potency.basis.startsWith('anhydrous')) out.add('water');
    if (a.potency.basis === 'dried') out.add('lod');
  } else if (a?.content) out.add('content');
  return out;
}

/** TI-12: a lot MMS has, of this step's material, released and in date; its certificate numbers come with it (TI-13). */
export async function pullLot(app: FastifyInstance, doc: MasterDoc, st: Step, block: Block, lot: string, was: Record<string, Value>, now: Date, tz: string, field = 'lot'): Promise<Pulled> {
  const r = await app.links.mms.lot(lot);
  if (r.state !== 'ok') return hand('mms', r.state);
  const l = r.value;
  if (!l) return refused(`Lot ${lot} is not in MMS.`);
  const line = lineOf(doc, st);
  const today = plantDay(now, tz);
  const problems: string[] = [];
  if (line && l.materialMasterId !== line.materialItemId) problems.push(`Lot ${lot} is ${l.materialCode ?? 'another material'} in MMS, not ${line.code} ${line.name}.`);
  if (!LOT_USABLE.includes(l.status)) problems.push(`Lot ${lot} is ${LOT_WORDS[l.status] ?? l.status.replaceAll('_', ' ')} in MMS: only a released lot may be used.`);
  if (l.expiryDate && l.expiryDate < today) problems.push(`Lot ${lot} expired on ${plantDate(l.expiryDate)}.`);
  if (l.retestDate && l.retestDate < today) problems.push(`Lot ${lot} is past its retest date ${plantDate(l.retestDate)}.`);
  const source: Source = { from: 'mms', asOf: l.dataAsOf, shown: `MMS lot ${lot}: ${l.status}, expiry ${l.expiryDate ?? '—'}, retest ${l.retestDate ?? '—'}, QC report ${l.qcReportRef ?? '—'}` };
  const out: Pulled = { source, values: {}, sources: {}, problems, cleared: [] };
  // Engine change 6: the lot's use-by date (expiry or retest, whichever is first) is kept with the step, as the date
  // typed from the label is without the link; signing the step done after it needs a deviation note.
  const useBy = [l.expiryDate, l.retestDate].filter((d): d is string => !!d).sort()[0];
  if (useBy) { out.values[`${field}.expiry`] = useBy.slice(0, 10); out.sources[`${field}.expiry`] = source; }
  const used = factsUsed(doc, st);
  for (const [name, test] of Object.entries(CERTIFICATE)) {
    const f = block.fields.find((x) => x.name === name);
    if (!f) continue;
    const t = l.tests.find((x) => x.test.toLowerCase() === test);
    if (!t?.value) {
      // Loop round 2 (1 Dec 2026, TC260014): a value the line's quantity needs refuses the lot, with a way out before
      // signing; one it does not need is not asked for, and the previous lot's value goes with the lot change.
      if (used.has(name)) problems.push(`MMS has no ${f.label.toLowerCase()} for lot ${lot}, and the adjusted quantity of ${line?.name ?? 'this material'} needs it: use a lot that has it in MMS (a lot already weighed: undo the weighing, with a reason, then weigh the other lot), or raise a deviation.`);
      else if (was[name] !== undefined) out.cleared!.push(name);
      continue;
    }
    if (t.unit !== '%') { problems.push(`MMS gives the ${test} of lot ${lot} in ${t.unit ?? 'no unit'}, not in %.`); continue; }
    const basis = line && 'adjust' in line ? line.adjust?.potency?.basis : undefined;
    if (name === 'assay' && basis && t.basis?.toLowerCase() !== basis) problems.push(`MMS gives the assay of lot ${lot} ${t.basis ? `on the ${t.basis} basis` : 'without its basis'}; the master's line is on the ${basis} basis.`);
    out.values[name] = { value: t.value, unit: '%' };
    out.sources[name] = { from: 'mms', asOf: l.dataAsOf, shown: `${test} ${t.value} %${t.basis ? ` (${t.basis})` : ''}, report ${t.reportRef ?? l.qcReportRef ?? '—'}` };
  }
  return out;
}

/**
 * Packing: a batch TrueBatch Injectables has RELEASED, of this pack's product (its filled, inspected units); its date of
 * manufacture (the date its first processing step started, batch_fact_v1.manufactured_on) comes with it, and so do the
 * units issued (its good units, batch_fact_v1.good_quantity; owner 17 Nov 2026: pull, don't type). Without a good
 * quantity (not given by its view) the units are typed.
 * Suite B2 (17 Nov 2026): the units offered are what is LEFT of the batch: its good units less what the other packing
 * batches of it were issued (`others`, net of what a terminated one gave back; shared/engine/stock.ts bulkLeft).
 * `typed`: a part issue, more than 0 and up to what is left; none issues all that is left.
 */
export async function pullBulk(app: FastifyInstance, doc: MasterDoc, block: Block, batchNo: string, typed: unknown, others: () => Promise<BulkIssue[]>): Promise<Pulled> {
  const r = await app.links.truebatch_injectables.batch(batchNo);
  if (r.state !== 'ok') return hand('truebatch_injectables', r.state);
  const b = r.value;
  if (!b) return refused(`Batch ${batchNo} is not in TrueBatch Injectables.`);
  const problems: string[] = [];
  if (doc.pack && b.productCode !== doc.pack.bulkCode) problems.push(`Batch ${batchNo} is ${b.productCode ?? 'another product'} in TrueBatch Injectables, not ${doc.pack.bulkCode} ${doc.pack.bulkName}.`);
  if (!b.released) problems.push(`Batch ${batchNo} is ${b.status.toLowerCase().replaceAll('_', ' ')} in TrueBatch Injectables: only a released batch may be packed.`);
  if (!b.mfgDate) problems.push(`Batch ${batchNo} has no date of manufacture in TrueBatch Injectables (no processing step started).`);
  const source: Source = { from: 'truebatch_injectables', asOf: b.dataAsOf, shown: `TrueBatch Injectables batch ${batchNo}: ${b.status}, ${b.productCode ?? '—'}, manufactured ${b.mfgDate ?? '—'}` };
  const out: Pulled = { source, values: {}, sources: {}, problems };
  if (b.mfgDate && block.fields.some((x) => x.name === 'mfgDate')) { out.values.mfgDate = b.mfgDate; out.sources.mfgDate = source; }
  const units = block.fields.find((x) => x.name === 'units');
  if (b.goodQuantity && units) {
    const unit = units.unit ?? 'units';
    out.taken = ['units'];
    const left = bulkLeft(b.goodQuantity, await others());
    const part = typed === undefined || typed === null || (typeof typed === 'string' && !typed.trim()) ? null : readValue(units, typed, unit);
    if (part && typeof part === 'object' && 'error' in part) { problems.push(part.error); return out; }
    // Fix round 21 Nov 2026 (A6): not typed, the issue is the packing master's batch (its standard packing batch in
    // filled units), or what is left of the bulk when less: never all of the bulk only because nothing was typed.
    const plan = new Dec(doc.header.batchSize);
    const value = part && typeof part === 'object' && 'value' in part ? part.value : new Dec(left.left).gt(plan) ? plan.toString() : left.left;
    const no = bulkIssueProblem(batchNo, part ? value : null, b.goodQuantity, left);
    if (no) { problems.push(no); return out; }
    out.values.units = { value, unit };
    out.sources.units = { ...source, shown: `${source.shown}, ${b.goodQuantity} good units, ${left.issued} issued to other packing batches, ${left.left} left${part ? `, ${value} issued (typed)` : value !== left.left ? `, ${value} issued (the packing master's batch size)` : ''}` };
  }
  return out;
}

/**
 * The aseptic set-up (owner, 17 Nov 2026): the line's media fill, pulled from Qualification with the isolator, RABS or
 * blow-fill-seal machine: the newest approved media fill of that machine or of the room it stands in, its report number
 * and its next date. Refused when it failed or its next date has passed (as the typed date is); no media fill, refused.
 * Qualification absent or down: both are typed, as before (mediaFillTyped).
 */
export const MEDIA_FILL = ['apsReport', 'apsDue'];
export async function pullMediaFill(app: FastifyInstance, block: Block, item: MasterEquipment | MasterRoom, rooms: readonly MasterRoom[], now: Date, tz: string): Promise<Pulled> {
  const names = MEDIA_FILL.filter((n) => block.fields.some((f) => f.name === n));
  const out: Pulled = { source: { from: 'hand', link: 'qual', state: 'absent' }, values: {}, sources: {}, problems: [] };
  if (!names.length) return out;
  const room = 'room' in item ? rooms.find((r) => r.code === item.room) : undefined;
  const r = await app.links.qual.mediaFill([item.itemId, ...(room ? [room.itemId] : [])]);
  if (r.state !== 'ok') return out;
  const line = [item.code, room?.code].filter(Boolean).join(' or ');
  const m = r.value;
  if (!m) return refused(`Qualification has no approved media fill of ${line}: no aseptic work on this line until one has passed.`);
  if (m.outcome === 'fail') return refused(`The last media fill of ${line} failed (Qualification ${m.number}): no aseptic work on this line until one has passed.`);
  if (!m.nextDue) return refused(`The media fill ${m.number} of ${line} has no next date in Qualification.`);
  if (m.nextDue < plantDay(now, tz)) return refused(`The media fill of ${line} was due on ${plantDate(m.nextDue)} (Qualification ${m.number}): no aseptic work on this line until it is repeated.`);
  const source: Source = { from: 'qual', asOf: m.dataAsOf, shown: `Qualification media fill ${m.number} of ${m.itemCode}: ${m.outcome === 'pass_conditions' ? 'pass with conditions' : m.outcome ?? '—'}, next ${m.nextDue}` };
  const values: Record<string, Value> = { apsReport: m.number, apsDue: m.nextDue };
  for (const n of names) { out.values[n] = values[n]!; out.sources[n] = source; }
  return { ...out, source };
}

/** Packing: a date of manufacture typed from the tray or case labels (no TrueBatch Injectables link): a real date, never in the future. */
export function mfgDateProblem(f: BlockField, v: string, now: Date, tz: string): string | null {
  const d = new Date(`${v}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return `${f.label}: give a date, e.g. 2026-11-15.`;
  if (v > plantDay(now, tz)) return `The date of manufacture ${plantDate(v)} is in the future: give the date on the tray or case labels.`;
  return null;
}

/** The answer to a hand question: yes to every label question, a date in date for the lot. */
export function handProblem(f: BlockField, v: string, now: Date, tz: string): string | null {
  if (f.kind === 'yes-no' && v !== 'yes') return `${f.label}: if not, do not use it; use another, or raise a deviation.`;
  if (f.name.endsWith('.expiry')) {
    const d = new Date(`${v}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return `${f.label}: give a date, e.g. 2026-11-15.`;
    if (v < plantDay(now, tz)) return f.useBy ? `${f.label}: ${plantDate(v)} has passed: the item may not be used (re-sterilise or replace it).` : `The lot expired or passed its retest date on ${plantDate(v)}: it may not be used.`;
  }
  return null;
}

export const pulledWords = (s: Source) => (s.from === 'hand' ? '' : `comes from ${PROVIDER_NAME[s.from]} and cannot be typed over`);

/**
 * A media fill typed in the aseptic set-up: only while Qualification is absent or down, then marked typed by hand (a
 * second person checks the step); while it answers, it is refused: the media fill comes with the machine.
 */
export async function mediaFillTyped(app: FastifyInstance, block: Block, f: BlockField): Promise<{ source: Source } | { problem: string }> {
  const r = await app.links.qual.mediaFill([]);
  if (r.state !== 'ok') return { source: { from: 'hand', link: 'qual', state: r.state } };
  const machine = block.fields.find((x) => x.kind === 'machine');
  const what = machine ? machine.label.charAt(0).toLowerCase() + machine.label.slice(1) : 'machine';
  return { problem: `${f.label} comes from Qualification: record the ${what}, and the line's media fill comes with it` };
}

// ---- LIMS (readers round 2): QC's CoA and results, picked while the link answers (shared/engine/lims.ts).

/** The CoAs LIMS has for this batch or lot number (`all`, one per sample) and those that may be used (approved, of it). */
export async function usableCoas(app: FastifyInstance, want: CoaFor): Promise<{ link: LinkState; coas: Coa[]; all: Coa[] }> {
  const r = await app.links.lims.coas(want.kind === 'PRODUCT' ? want.batchNo : want.lot);
  if (r.state !== 'ok') return { link: r.state, coas: [], all: [] };
  const all = [...new Map(r.value.map((c) => [c.coaId, c])).values()];
  return { link: 'ok', coas: all.filter((c) => !coaRefusal(c, want)), all };
}

/** The results of this batch's approved CoAs that may fill a field in `unit` (round 41: or in any of several units). */
export async function usableResults(app: FastifyInstance, want: Extract<CoaFor, { kind: 'PRODUCT' }>, unit: string | string[]): Promise<{ link: LinkState; results: QcResult[] }> {
  const units = Array.isArray(unit) ? unit : [unit];
  const c = await usableCoas(app, want);
  if (c.link !== 'ok' || !c.coas.length) return { link: c.link, results: [] };
  const r = await app.links.lims.results(c.coas.map((x) => x.coaId));
  if (r.state !== 'ok') return { link: r.state, results: [] };
  return { link: 'ok', results: r.value.filter((x) => units.some((u) => !resultRefusal(x, u))) };
}

/**
 * A QC result field (`qc`): while LIMS answers, the answer is a pick ({ lims: result id }) of a result of this batch's
 * approved CoA, filled with its reported figure; a typed number is refused. Absent or down: typed by hand (a second
 * person checks it, QA's review lists it); a pick is then refused. Round 44: a result that names the field it answers
 * (LIMS does not on a release CoA today) fills only that field of the block's `fields`; round 45: one that names the code
 * of a lab request's test (ipc_code) fills only the field of that code in `codes` (ipcCodes).
 */
export async function pullQcResult(app: FastifyInstance, f: BlockField, fields: readonly BlockField[], raw: unknown, unit: string, batchNo: string, productCode: string,
  codes: Readonly<Record<string, string>> = {}): Promise<Pulled & { value?: Value }> {
  const r = await usableResults(app, { kind: 'PRODUCT', batchNo, productCode }, unit);
  if (r.link !== 'ok') return isPick(raw) ? refused(`QLIMS does not answer now: type ${f.label} from the QC report.`) : hand('lims', r.link);
  if (!isPick(raw)) return refused(`${f.label} comes from QLIMS: pick the result of the approved CoA of batch ${batchNo}.`);
  const x = r.results.find((y) => y.resultId === raw.lims);
  if (!x) return refused(`${f.label}: that result is not a result in ${unit} of an approved CoA of batch ${batchNo} in QLIMS.`);
  const other = fieldRefusal(x, f, fields, codes);
  if (other) return refused(other);
  const source: Source = { from: 'lims', asOf: null, shown: resultText(x) };
  return { source, values: {}, sources: {}, problems: [], value: { value: x.reported!.trim(), unit } };
}

/**
 * A CoA number (the batch's QC approval, a lot's "QC report or certificate number" typed by hand): while LIMS answers
 * it must be an approved CoA of this batch or lot there (picked); absent or down, typed by hand.
 */
export async function pullCoa(app: FastifyInstance, number: string, want: CoaFor): Promise<Pulled> {
  const r = await usableCoas(app, want);
  if (r.link !== 'ok') return hand('lims', r.link);
  const c = r.coas.find((x) => x.coaNumber?.trim().toLowerCase() === number.trim().toLowerCase());
  // The CoA number as LIMS writes it.
  if (c) return { source: { from: 'lims', asOf: c.decidedAt, shown: coaText(c) }, values: { coaNumber: c.coaNumber! }, sources: {}, problems: [] };
  const other = r.all.find((x) => x.coaNumber?.trim().toLowerCase() === number.trim().toLowerCase());
  const what = want.kind === 'PRODUCT' ? `batch ${want.batchNo}` : `lot ${want.lot}`;
  return refused(other ? coaRefusal(other, want)! : `${number} is not an approved CoA of ${what} in QLIMS: pick one${r.coas.length ? '' : ' once QC has approved it there'}.`);
}

/** Round 42: the step's lab request: this batch and product, the request '<batch>/<step key>'. */
export type InProcessFor = { batchNo: string; productCode: string; request: string };

/**
 * The results of the approved in-process reports of this step's lab request, or (round 43) of an earlier round of the
 * same step, in any of `units` (each field checks its own fit). `taken`: results another round of the step picked
 * already (one result fills one round). Each result keeps the request it was sampled for.
 */
export async function usableInProcess(app: FastifyInstance, want: InProcessFor, units: string[], taken: ReadonlySet<string> = new Set()): Promise<{ link: LinkState; results: QcResult[]; approved: boolean }> {
  const c = await usableCoas(app, { kind: 'PRODUCT', ...want });
  if (c.link !== 'ok' || !c.coas.length) return { link: c.link, results: [], approved: false };
  const r = await app.links.lims.results(c.coas.map((x) => x.coaId));
  if (r.state !== 'ok') return { link: r.state, results: [], approved: false };
  const requestOf = new Map(c.coas.map((x) => [x.coaId, x.requestId ?? null]));
  const mine = r.value.map((x) => ({ ...x, requestId: x.requestId ?? requestOf.get(x.coaId) ?? null }))
    .filter((x) => requestOf.has(x.coaId) && requestFits(x.requestId, want.request));
  // Loop round 3 (B6): `approved`: QC approved a report of this request (the screen then never says "not yet approved");
  // a content uniformity's AV has no unit in QLIMS: it fits a field in % (inProcessUnit).
  return { link: 'ok', approved: mine.length > 0, results: mine.filter((x) => !taken.has(x.resultId) && units.some((u) => inProcessUnit(x, u))) };
}

/**
 * An in-process QC field (qc 'in_process', round 42): while LIMS answers, the answer is a pick ({ lims: result id }) of a
 * result of an approved in-process report of THIS step's lab request or (round 43) an earlier round's; a list takes its
 * individual values (and a staged list the other stage's too: `values`), a single number the reported figure. A typed
 * value is refused. Absent or down: typed by hand (a second person checks it, QA's review lists it); a pick is then
 * refused. `taken`: results another round of the step picked (one result fills one round); `sampled`: the round and
 * time a request of the step opened (the record says which sample was used); `codes`: the step's ipcCodes (round 45: a
 * result that names its test's code fills only the field of that code).
 */
export async function pullInProcess(app: FastifyInstance, block: Block, f: BlockField, raw: unknown, unitOf: (f: BlockField) => string, want: InProcessFor,
  recorded: Record<string, Value>, coating: string | undefined, taken: ReadonlySet<string>, sampled: (request: string) => { round?: number; at?: string } | undefined,
  codes: Readonly<Record<string, string>> = {}): Promise<Pulled> {
  const r = await usableInProcess(app, want, [unitOf(f)]);
  if (r.link !== 'ok') return isPick(raw) ? refused(`QLIMS does not answer now: type ${f.label} from the QC report.`) : hand('lims', r.link);
  if (!isPick(raw)) return refused(`${f.label} comes from QLIMS: pick the result of in-process ${requestWords(`request ${want.request}`)} once QC has approved it there.`);
  const x = r.results.find((y) => y.resultId === raw.lims);
  if (!x) return refused(`${f.label}: that result is not a result in ${unitOf(f)} of an approved in-process report of ${requestWords(`request ${want.request}`)} (this step) in QLIMS.`);
  if (taken.has(x.resultId)) return refused(`${f.label}: in-process report ${x.coaNumber} (${requestWords(`request ${x.requestId}`)}) was used in another round of this step: one result fills one round.`);
  const fit = inProcessFit(x, f, unitOf(f), block.fields, recorded, coating, codes);
  if ('error' in fit) return refused(fit.error);
  const request = x.requestId ?? want.request;
  const source: Source = { from: 'lims', asOf: null, shown: inProcessText(x, request, sampled(request)), ref: x.resultId, request };
  const out: Pulled = { source, values: {}, sources: {}, problems: [] };
  for (const [name, v] of Object.entries(fit.take)) {
    const u = unitOf(block.fields.find((y) => y.name === name)!);
    out.values[name] = Array.isArray(v) ? v.map((value) => ({ value, unit: u })) : { value: v, unit: u };
    out.sources[name] = source;
  }
  return out;
}

// ---- EM from LIMS (owner rule 19 Nov 2026: LIMS owns EM; shared/engine/em.ts).

/**
 * The batch's EM samples in LIMS, and why QC approval waits on them. `pulled: false` when the batch has no aseptic room
 * (nothing to read: the EM review is typed as before; a terminal batch: no filling room, or no EM sample of it in its
 * window) or LIMS is absent or down (typed, marked so).
 */
export async function batchEm(app: FastifyInstance, doc: MasterDoc, events: readonly StepEvent[], batchNo: string, now: Date, tz: string) {
  const w = emWindow(doc, events, now);
  // Loop round 2 (1 Dec 2026): master data's grade of each room, so a grade A or B room without EM holds approval.
  const grades = w.rooms.length ? await app.master.rooms().then((rs) => Object.fromEntries(w.rooms.map((x) => [x, rs.find((r) => r.code.toLowerCase() === x.toLowerCase())?.grade ?? null])), () => ({})) : {};
  const window = { ...w, grades, used: batchRooms(events) };
  if (!window.rooms.length || !window.from || !window.to) return { link: app.links.lims.linked ? 'ok' as LinkState : 'absent' as LinkState, pulled: false, window, rows: [] as EmRow[], problems: [] as string[] };
  const day = (iso: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });
  const r = await app.links.lims.em(window.rooms, batchNo, day(window.from), day(window.to));
  if (r.state !== 'ok') return { link: r.state, pulled: false, window, rows: [] as EmRow[], problems: [] as string[] };
  const rows = r.value.filter((x) => emOfBatch(x, batchNo, window, tz));
  // Loop round 1: a terminally sterilised batch's filling room may have no EM sample in its window (routine monitoring
  // of a grade C room): nothing to read, so the review is typed as before, and the record says why (loop round 3).
  // Loop round 5: never for a grade A or B filling room (emProblems holds approval until QLIMS has its samples).
  if (emTyped(rows, window)) return { link: 'ok' as LinkState, pulled: false, window, rows, problems: [] as string[], none: emNoneText(window) };
  return { link: 'ok' as LinkState, pulled: true, window, rows, problems: emProblems(rows, window) };
}
