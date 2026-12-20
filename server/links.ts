import type postgres from 'postgres';
import type { Sql } from './db.js';
import type { LinkState, Provider } from '../shared/engine/links.js';
import type { TrainingRead } from '../shared/engine/training.js';
import type { Coa, QcResult } from '../shared/engine/lims.js';
import type { Dispense, LotPick } from '../shared/engine/dispense.js';
import type { EmRow } from '../shared/engine/em.js';

// Links to the other Medhanta products, the Logbook way (platform PL-08, D-02). Each provider is read live through
// its report views with TrueBatch's own login, from the URL the platform writes only while the link is on
// (<PROVIDER>_DATABASE_URL). Nothing is copied or cached. Every read gives one of three answers:
//   absent: no URL (the product is not licensed, or the link is off);
//   down:   the URL is set but the read was refused or the provider did not answer;
//   ok:     the rows as read now.
// Owner 15 Nov 2026: while a link is ok its values are pulled and cannot be typed over; absent or down, people go on
// by hand with a second-person check and the entry is flagged for QA (shared/engine/links.ts).

export type Read<T> = { state: 'ok'; value: T } | { state: Exclude<LinkState, 'ok'> };

// Refused: no grant (42501), the view is gone (42P01), the login is off (28000). Not answering: admin shutdown
// (57P01), the statement timeout (57014), connection errors (class 08 and the client's own).
const isCut = (e: unknown) => {
  const code = (e as { code?: string }).code ?? '';
  return ['42501', '42P01', '28000', '57P01', '57014', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'CONNECT_TIMEOUT',
    'CONNECTION_CLOSED', 'CONNECTION_ENDED', 'CONNECTION_DESTROYED'].includes(code) || code.startsWith('08');
};

type View = (name: string) => postgres.Helper<string, []>;
export interface Link {
  provider: Provider;
  /** Whether the platform linked it (its URL is set); a linked provider may still be down when read. */
  linked: boolean;
  read<T>(f: (q: Sql, view: View) => Promise<T>): Promise<Read<T>>;
}
/** One provider's link: its connection (null when absent) and the schema of its published views. */
export function link(provider: Provider, q: Sql | null, schema = 'report'): Link {
  return {
    provider,
    linked: !!q,
    async read(f) {
      if (!q) return { state: 'absent' };
      try { return { state: 'ok', value: await f(q, (name) => q(`${schema}.${name}`)) }; } catch (e) {
        if (isCut(e)) return { state: 'down' };
        throw e;
      }
    },
  };
}

/** Reads a view the provider may not publish yet (an older release, or one not granted): nothing then. */
async function optional<T>(f: () => Promise<readonly T[]>): Promise<readonly T[]> {
  try { return await f(); } catch (e) { if (['42P01', '3F000'].includes((e as { code?: string }).code ?? '')) return []; throw e; }
}

// ---- Deviations: report.deviation_v1 (published now).
type Text = string | null | undefined;
export interface DeviationDetail { number: string; status: string; title?: Text; classification?: Text; planned?: boolean | null; event_at?: Text; opened_at?: Text; raised_by?: Text; raised_at?: Text; classified_by?: Text; classified_at?: Text;
  investigator?: Text; initial_impact?: Text; impact_assessment?: Text; five_whys?: Text; root_cause?: Text; root_cause_category?: Text; conclusion?: Text; final_impact?: Text; other_batches?: string[] | null; no_other_batches_reason?: Text;
  batch_disposition?: Text; no_capa_reason?: Text; closure_summary?: Text; investigation_signed_by?: Text; investigation_signed_at?: Text; approved_by?: Text; approved_at?: Text; closed_by?: Text; closed_at?: Text; equipment_code?: Text; equipment_name?: Text }
export interface DiveCapa { number: string; status: string; description?: Text; due_date?: Text; closed_at?: Text; closed_by?: Text; effectiveness_result?: Text }
interface CapaAction { action?: Text; owner?: Text; due?: Text }
export interface QmsCapa { capa_number: string; deviation_number: string; title?: Text; status_text?: Text; status: string; owner_name?: Text; plan_owner_name?: Text; due_date?: Text; closed_at?: Text; root_cause?: Text; corrective_actions?: CapaAction[] | null; preventive_actions?: CapaAction[] | null;
  effectiveness_criteria?: Text; effectiveness_result?: Text; effective?: boolean | null; dev_capa_number?: Text }
export interface DeviationRead { number: string; status: string; title: string | null; closedAt: string | null }
type DevRow = { number: string; status: string; title: string | null; closed_at: string | null };
const dev = (r: DevRow): DeviationRead => ({ number: r.number, status: r.status, title: r.title, closedAt: r.closed_at });
export const deviationsClient = (l: Link) => ({
  byNumbers: (numbers: string[]) => l.read(async (q, v) => new Map((await q<DevRow[]>`
    select distinct on (number) number, status, title, closed_at::text from ${v('deviation_v1')} where number = any(${numbers}) order by number`)
    .map((r) => [r.number, dev(r)]))),
  // The deviations filed from these notes (owner, 17 Nov 2026: the number flows back): deviation_v1.source_ref is the
  // note's deviation_note_v1.source_ref. Read through to_jsonb, so a view without the column finds none.
  bySourceRefs: (refs: string[]) => l.read(async (q, v) => new Map((await q<(DevRow & { source_ref: string })[]>`
    select distinct on (source_ref) source_ref, number, status, title, closed_at from (
      select to_jsonb(d) ->> 'source_ref' as source_ref, number, status, title, closed_at::text from ${v('deviation_v1')} d) x
    where source_ref = any(${refs}) order by source_ref, number`).map((r) => [r.source_ref, dev(r)]))),
  // The whole of these deviations, for the report attached to the record (client review, 20 Dec 2026): what happened, the
  // investigation, the decision and DIVE's own CAPAs. Empty from a DIVE without the views.
  details: (numbers: string[]) => l.read(async (q, v) => ({
    deviations: await optional(() => q<{ d: DeviationDetail }[]>`select to_jsonb(d) as d from ${v('deviation_detail_v1')} d where number = any(${numbers}) order by number`).then((r) => r.map((x) => x.d)),
    capas: await optional(() => q<{ c: DiveCapa }[]>`select to_jsonb(c) as c from ${v('capa_v1')} c where deviation_number = any(${numbers}) order by number`).then((r) => r.map((x) => x.c)),
  })),
  // The deviations that name the batch, matched as Deviations matches batches (its batch_norm).
  byBatch: (batchNo: string) => l.read(async (q, v) => (await q<DevRow[]>`
    select distinct on (number) number, status, title, closed_at::text from ${v('deviation_v1')}
    where batch_norm = ${batchNo.toLowerCase().replace(/[\s\-/._]+/g, '')} order by number`).map(dev)),
});

// ---- QMS: report.change_v1 (planned). A change control counts as approved once QA approved it and it is in one
// of these steps (an easy-to-change constant; the plan's question Q7).
export const CHANGE_STEPS = ['implementation', 'closure', 'closed'];
export interface ChangeRead { number: string; status: string; title: string | null; products: string | null; qaApprovedAt: string | null }
type CcRow = { number: string; status: string; title: string | null; products: string | null; qa_approved_at: string | null };
const cc = (r: CcRow): ChangeRead => ({ number: r.number, status: r.status, title: r.title, products: r.products, qaApprovedAt: r.qa_approved_at });
export const approvedChange = (c: ChangeRead) => c.qaApprovedAt !== null && CHANGE_STEPS.includes(c.status);
// A code or name as a whole word: "FG-INJ-EXF25" is not named by "FG-INJ-EXF25-C5", another product's code (run 2, G14).
const word = (x: string) => new RegExp(`(^|[^a-z0-9-])${x.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9-])`);
/** Whether a change control's products name this product, by its code or its name (case-insensitive); 'none' when it names no product. */
export function namesProduct(c: ChangeRead, product: { productCode: string; productName: string }): 'yes' | 'no' | 'none' {
  const p = c.products?.trim().toLowerCase();
  // ASSURE publishes the text 'none' when "Not product-specific" ("None") is ticked: it names no product (P-1, D-26).
  if (!p || p === 'none' || p === 'not product-specific') return 'none';
  return [product.productCode, product.productName].some((x) => x.trim() && word(x.trim()).test(p)) ? 'yes' : 'no';
}
/** Whether a change control's title names this product's code (a whole word). */
export const titleNames = (c: ChangeRead, productCode: string) => !!productCode.trim() && word(productCode.trim()).test(c.title?.toLowerCase() ?? '');
export const qmsClient = (l: Link) => ({
  // The CAPAs ASSURE holds for these deviations (capa_v1), for the report attached to the record.
  capas: (deviations: string[]) => l.read(async (q, v) => (await optional(() => q<{ c: QmsCapa }[]>`select to_jsonb(c) as c from ${v('capa_v1')} c where deviation_number = any(${deviations}) order by capa_number`)).map((x) => x.c)),
  change: (number: string) => l.read(async (q, v) => {
    const [r] = await q<CcRow[]>`select number, status, title, products, qa_approved_at::text from ${v('change_v1')} where number = ${number} limit 1`;
    return r ? cc(r) : null;
  }),
  approved: () => l.read(async (q, v) => (await q<CcRow[]>`
    select number, status, title, products, qa_approved_at::text from ${v('change_v1')}
    where qa_approved_at is not null and status = any(${CHANGE_STEPS}) order by number desc limit 200`).map(cc)),
});

// ---- Logbook: report.equipment_status_v1 (planned), the status the Logbook computes. fit_for_use leaves out a use in
// progress (that is in_use_batch). only_product (its last column, owner 17 Nov 2026): the product code that alone may
// use the item next, after an antibiotic and until a product-changeover cleaning is verified; null: any product. Read
// through to_jsonb, so a view from before the column was appended reads as null.
export interface EquipmentStatus {
  code: string; state: string; fitForUse: boolean; blockers: string[]; warnings: string[]; inUseBatch: string | null;
  cleanedAt: string | null; cleanedBy: string | null; checkedAt: string; onlyProduct: string | null;
  cleanUntil?: string | null; calibrationDue?: string | null; qualification?: string | null;
}
// One activity of LEAD, as it stands now: who did it, who checked (and released) it.
export interface LeadEntry { id: string; code: string; masterId: string | null; type: string; subtype: string | null; start: string | null; end: string | null; batch: string | null; result: string | null;
  performedBy: string | null; verifiedBy: string | null; verifiedAt: string | null; releasedBy: string | null; agent: string | null; enteredBy: string | null; data: Record<string, unknown> }
type EntryRow = { entry_id: string; equipment_code: string; equipment_master_id: string | null; type: string; subtype: string | null; activity_start: Date | null; activity_end: Date | null; batch: string | null;
  result: string | null; performed_by: string | null; verified_by: string | null; verified_at: Date | null; released_by: string | null; cleaning_agent: string | null; entered_by: string | null; data: Record<string, unknown> | null };
const entryOf = (r: EntryRow): LeadEntry => ({ id: r.entry_id, code: r.equipment_code, masterId: r.equipment_master_id, type: r.type, subtype: r.subtype, start: r.activity_start?.toISOString() ?? null,
  end: r.activity_end?.toISOString() ?? null, batch: r.batch, result: r.result, performedBy: r.performed_by, verifiedBy: r.verified_by, verifiedAt: r.verified_at?.toISOString() ?? null,
  releasedBy: r.released_by, agent: r.cleaning_agent, enteredBy: r.entered_by, data: r.data ?? {} });
const entriesOf = (q: Sql, v: View, ids: string[]) => q`
  select * from (select distinct on (entry_id) entry_id::text, change, equipment_code, equipment_master_id::text, type, subtype, activity_start, activity_end, batch, result,
      performed_by, verified_by, verified_at, released_by, cleaning_agent, to_jsonb(x) ->> 'entered_by' as entered_by, to_jsonb(x) -> 'data' as data
    from ${v('entry_v1')} x where equipment_master_id::text = any(${ids}) order by entry_id, version desc) e
  where change !~* 'void|cancel|delet' order by activity_end nulls last, entry_id`;
// The provider publishes no such view, or this product may not read it: there is nothing, the link is not down.
const noView = (e: unknown) => ['42P01', '42501', '42703'].includes((e as { code?: string }).code ?? '');

// A status older than this is not used (never stale data): the link counts as down.
export const STATUS_MAX_AGE_MS = 5 * 60_000;
export const logbookClient = (l: Link) => ({
  status: (masterId: string) => l.read(async (q, v) => {
    const [r] = await q<{ code: string; state: string; fit_for_use: boolean; blockers: string[] | null; warnings: string[] | null; in_use_batch: string | null;
      cleaned_at: string | null; cleaned_by: string | null; checked_at: Date; age_ms: number; only_product: string | null; clean_until: string | null; calibration_due: string | null; qualification: string | null }[]>`
      select code, state, fit_for_use, blockers, warnings, in_use_batch, cleaned_at::text, cleaned_by, checked_at,
        extract(epoch from now() - checked_at) * 1000 as age_ms, nullif(to_jsonb(s) ->> 'only_product', '') as only_product,
        to_jsonb(s) ->> 'clean_until' as clean_until, to_jsonb(s) ->> 'calibration_due' as calibration_due, to_jsonb(s) ->> 'qualification' as qualification
      from ${v('equipment_status_v1')} s where master_id::text = ${masterId} limit 1`;
    if (!r) return null;
    if (Number(r.age_ms) > STATUS_MAX_AGE_MS) return 'stale' as const;
    return { code: r.code, state: r.state, fitForUse: r.fit_for_use, blockers: r.blockers ?? [], warnings: r.warnings ?? [], inUseBatch: r.in_use_batch,
      cleanedAt: r.cleaned_at, cleanedBy: r.cleaned_by, checkedAt: r.checked_at.toISOString(), onlyProduct: r.only_product, cleanUntil: r.clean_until, calibrationDue: r.calibration_due,
      qualification: r.qualification } satisfies EquipmentStatus;
  }),
  // The last cleaning of a machine or room that a second person checked, and the last sterilisation in place that passed
  // (client review, 19 Dec 2026: how a machine was accepted). entry_v1, each entry as it stands now; null when LEAD has
  // none, or publishes no entry_v1 this product may read.
  accepted: (masterId: string) => l.read(async (q, v) => {
    try {
      const rows = await q<EntryRow[]>`${entriesOf(q, v, [masterId])}`;
      const last = (types: string[]) => rows.filter((r) => types.includes(r.type) && r.verified_at && r.result !== 'fail').at(-1) ?? null;
      const c = last(['equipment_cleaning', 'area_cleaning']);
      const s = last(['steriliser_cycle']);
      return { cleaning: c && entryOf(c), sterilised: s && entryOf(s) };
    } catch (e) { if (noView(e)) return { cleaning: null, sterilised: null }; throw e; }
  }),
  // Every entry of these machines and rooms that ended in the window, oldest first, and their last calibrations.
  entries: (masterIds: string[], from: string, to: string) => l.read(async (q, v) => {
    try {
      const rows = await q<EntryRow[]>`${entriesOf(q, v, masterIds)}`;
      return rows.map(entryOf).filter((e) => e.end && e.end >= from && e.end <= to);
    } catch (e) { if (noView(e)) return []; throw e; }
  }),
  // Every entry of these machines and rooms as it stands now, oldest first, those still open too (a breakdown not repaired).
  book: (masterIds: string[]) => l.read(async (q, v) => {
    try { return (await q<EntryRow[]>`${entriesOf(q, v, masterIds)}`).map(entryOf).sort((a, b) => (a.start ?? '').localeCompare(b.start ?? '')); } catch (e) { if (noView(e)) return []; throw e; }
  }),
  // The master-data ids of every machine, instrument and room the Logbook has, for the pick lists (only these can be used).
  // With each one not fit for use, its first blocker's headline ("Dirty", "Out of service"), to mark it in the picker.
  known: () => l.read(async (q, v) => (await q<{ id: string; fit: boolean; blocker: string | null }[]>`
    select master_id::text as id, bool_and(fit_for_use) as fit, min(blockers[1]) as blocker
    from ${v('equipment_status_v1')} where master_id is not null group by master_id`)
    .map((r) => ({ id: r.id, notFit: r.fit ? null : (r.blocker?.split(/: /)[0] || 'Not fit for use') }))),
});

// ---- MMS: report.lot_v1 and report.lot_test_v1 (planned, with numbers for assay, water and LOD and their basis).
export const LOT_USABLE = ['approved', 'released'];
const s = (x: string | number | null | undefined) => (x === null || x === undefined || x === '' ? null : String(x));
export interface LotTest { test: string; value: string | null; unit: string | null; basis: string | null; reportRef: string | null }
export interface LotRead {
  lotNumber: string; materialMasterId: string | null; materialCode: string | null; status: string; expiryDate: string | null;
  retestDate: string | null; qcReportRef: string | null; dataAsOf: string | null; tests: LotTest[];
  // MMS's own balance of the lot (received − sampled − issued + returned ± adjustments − disposed) in the lot's unit;
  // null from an MMS whose lot_v1 does not give it yet (then nothing is compared with it).
  stock?: string | null; unit?: string | null;
  // MMS D-70 (platform 1.20.0): the lot's stock after what ALL the TrueBatch products linked to MMS used of it, in the
  // same unit; null from an MMS whose lot_v1 does not give it, or while MMS has not read every product lately.
  stockAfterUse?: string | null;
}
type LotRow = { lot_number: string; material_master_id: string | null; material_code: string | null; status: string; expiry_date: string | null;
  retest_date: string | null; qc_report_ref: string | null; data_as_of: string | null };
const lotOf = (r: LotRow, tests: LotTest[] = []): LotRead => ({ lotNumber: r.lot_number, materialMasterId: r.material_master_id, materialCode: r.material_code,
  status: r.status, expiryDate: r.expiry_date, retestDate: r.retest_date, qcReportRef: r.qc_report_ref, dataAsOf: r.data_as_of, tests });
const LOT_COLS = `lot_number, material_master_id::text, material_code, status, expiry_date::text, retest_date::text, qc_report_ref, data_as_of::text`;
async function readLot(q: Sql, v: View, lotNumber: string): Promise<LotRead | null> {
  // stock, unit and stock_after_use through to_jsonb: the columns when MMS's view has them, null on a view from before they were appended.
  const [r] = await q<(LotRow & { stock: string | null; unit: string | null; stock_after_use: string | null })[]>`select ${q.unsafe(LOT_COLS)},
      to_jsonb(l) ->> 'stock' as stock, to_jsonb(l) ->> 'unit' as unit, to_jsonb(l) ->> 'stock_after_use' as stock_after_use
    from ${v('lot_v1')} l where lot_number = ${lotNumber} and kind = 'material' limit 1`;
  if (!r) return null;
  const tests = await q<{ test: string; value: string | null; unit: string | null; basis: string | null; report_ref: string | null }[]>`
    select test, value::text, unit, basis, report_ref from ${v('lot_test_v1')} where lot_number = ${lotNumber} and value is not null`;
  return { ...lotOf(r, tests.map((t) => ({ test: t.test, value: t.value, unit: t.unit, basis: t.basis, reportRef: t.report_ref }))), stock: r.stock, unit: r.unit, stockAfterUse: r.stock_after_use };
}
/**
 * Loop round 3 (1 Dec 2026, a lot at −0.428 kg: Capsules Packing issued its last 0.455 kg 9 s after Tablets Packing):
 * the one lock every product that takes stock off an MMS lot holds while it checks and books an issue, so no two issues
 * can both pass on the last stock. A database cannot lock another database, so the lock is MMS's, in MMS's database
 * (a session advisory lock on the lot number, the key every TrueBatch edition and MMS use), taken on a connection kept
 * for it; the lot is read again on that connection. The caller keeps it until its own transaction has committed, then
 * calls release. A lock not given in time (another product holds the lot that long) answers 'down'.
 */
export const LOT_LOCK_KEY = (lotNumber: string) => `medhanta-lot:${lotNumber.trim().toLowerCase()}`;
export interface LotLock { lot: LotRead | null; release: () => Promise<void> }
export interface BatchDispense { lineKey: string; materialCode: string | null; lotNumber: string; containerNo: number | null; gross: string; tare: string; net: string; unit: string; balanceCode: string | null;
  boothCode: string | null; entry: string; toleranceResult: string; exceptionReason: string | null; qaDecidedBy: string | null; weighedBy: string | null; weighedAt: string | null; verifiedBy: string | null;
  status: string; simulated: boolean }
export const mmsClient = (l: Link) => ({
  lot: (lotNumber: string) => l.read((q, v) => readLot(q, v, lotNumber)),
  lockLot: (lotNumber: string) => l.read(async (q, v): Promise<LotLock> => {
    const c = await q.reserve();
    try {
      await c`select pg_advisory_lock(hashtextextended(${LOT_LOCK_KEY(lotNumber)}, 0))`;
    } catch (e) {
      c.release();
      throw e;
    }
    const release = async () => {
      try { await c`select pg_advisory_unlock(hashtextextended(${LOT_LOCK_KEY(lotNumber)}, 0))`; } catch { /* the session ends the lock too */ } finally { c.release(); }
    };
    try {
      return { lot: await readLot(c as unknown as Sql, v, lotNumber), release };
    } catch (e) {
      await release();
      throw e;
    }
  }),
  // Dispensing in MMS (owner, 29 Nov 2026): MMS's weighings against one line of a batch (report.dispense_v1, one row per
  // weighing, several per line; cancelled ones too, the app leaves them out). 'none': MMS publishes no dispense_v1, or
  // TrueBatch may not read it (the platform grants it only where the manifest reads it): dispensing is not done in MMS,
  // so the weights are typed as before; this is not the link being down.
  // Contract final (29 Nov 2026): simulated and product appended; only this product's rows (product = the manifest's product name).
  dispenses: (batchNo: string, lineKey: string, product: string) => l.read(async (q, v) => {
    try {
      return (await q<Record<string, string | number | null>[]>`
        select dispense_id::text, batch_number, line_key, material_code, material_master_id::text, lot_number, container_no::int, gross::text, tare::text, net::text, unit,
          balance_code, balance_serial, entry, tolerance_result, exception_reason, qa_decided_by, weighed_by, weighed_at::text, verified_by, status, booth_code, data_as_of::text,
          coalesce((to_jsonb(d) ->> 'simulated')::boolean, false) as simulated, to_jsonb(d) ->> 'product' as product, to_jsonb(d) ->> 'readability' as readability
        from ${v('dispense_v1')} d where batch_number = ${batchNo} and line_key = ${lineKey} and to_jsonb(d) ->> 'product' = ${product} order by container_no nulls last, weighed_at, dispense_id limit 500`)
        .map((r): Dispense => ({ dispenseId: String(r.dispense_id), batchNumber: String(r.batch_number), lineKey: String(r.line_key), materialCode: s(r.material_code),
          materialMasterId: s(r.material_master_id), lotNumber: String(r.lot_number ?? ''), containerNo: typeof r.container_no === 'number' ? r.container_no : null,
          gross: String(r.gross ?? ''), tare: String(r.tare ?? ''), net: String(r.net ?? ''), unit: String(r.unit ?? ''), balanceCode: s(r.balance_code), balanceSerial: s(r.balance_serial),
          entry: String(r.entry ?? ''), toleranceResult: String(r.tolerance_result ?? ''), exceptionReason: s(r.exception_reason), qaDecidedBy: s(r.qa_decided_by),
          weighedBy: s(r.weighed_by), weighedAt: s(r.weighed_at), verifiedBy: s(r.verified_by), status: String(r.status ?? ''), boothCode: s(r.booth_code), dataAsOf: s(r.data_as_of),
          simulated: (r.simulated as unknown) === true, product: s(r.product), readability: s(r.readability) }));
    } catch (e) {
      if (['42P01', '42501'].includes((e as { code?: string }).code ?? '')) return 'none' as const;
      throw e;
    }
  }),
  // Every weighing of the batch, for the dispensing report attached to its record.
  batchDispenses: (batchNo: string, product: string) => l.read(async (q, v) => {
    try {
      return await q<BatchDispense[]>`select line_key as "lineKey", material_code as "materialCode", lot_number as "lotNumber", container_no::int as "containerNo", gross::text, tare::text, net::text, unit,
          balance_code as "balanceCode", booth_code as "boothCode", entry, tolerance_result as "toleranceResult", exception_reason as "exceptionReason", qa_decided_by as "qaDecidedBy", weighed_by as "weighedBy",
          weighed_at::text as "weighedAt", verified_by as "verifiedBy", status, coalesce((to_jsonb(d) ->> 'simulated')::boolean, false) as simulated
        from ${v('dispense_v1')} d where lower(batch_number) = lower(${batchNo}) and to_jsonb(d) ->> 'product' = ${product} order by weighed_at, container_no limit 500`;
    } catch (e) { if (noView(e)) return []; throw e; }
  }),
  // Dispensing ahead (1 Dec 2026): the lots MMS picked for the lines of a batch before the batch record has them
  // (report.dispense_lot_pick_v1), only this product's (product = the manifest's product name), the batch number matched
  // without case. 'none' as for dispense_v1: MMS publishes no such view TrueBatch may read (nothing is picked in MMS).
  lotPicks: (batchNo: string, product: string) => l.read(async (q, v) => {
    try {
      return (await q<{ pick_id: string; batch_number: string; line_key: string; material_code: string | null; material_master_id: string | null; lot_number: string | null;
        picked_by: string | null; picked_at: Date | null; product: string | null; pick_reason: string | null; change_reason: string | null; data_as_of: string | null }[]>`
        select pick_id::text, batch_number, line_key, material_code, material_master_id::text, lot_number, picked_by, picked_at, product, pick_reason, change_reason,
          data_as_of::text from ${v('dispense_lot_pick_v1')} where lower(batch_number) = lower(${batchNo}) and product = ${product} order by picked_at nulls first, pick_id limit 500`)
        .map((r): LotPick => ({ pickId: r.pick_id, batchNumber: r.batch_number, lineKey: r.line_key, materialCode: r.material_code, materialMasterId: r.material_master_id,
          lotNumber: r.lot_number ?? '', pickedBy: r.picked_by, pickedAt: r.picked_at ? r.picked_at.toISOString() : null, product: r.product, pickReason: r.pick_reason,
          changeReason: r.change_reason, dataAsOf: r.data_as_of }));
    } catch (e) {
      if (['42P01', '42501'].includes((e as { code?: string }).code ?? '')) return 'none' as const;
      throw e;
    }
  }),
  // The lots of a material that may be used today, for the pick list, with MMS's stock, unit and stock after the use by
  // every TrueBatch product (null from a view without them): the route takes off this product's own use (lotsLeft).
  usable: (materialId: string, today: string) => l.read(async (q, v) => (await q<(LotRow & { stock: string | null; unit: string | null; stock_after_use: string | null })[]>`
    select ${q.unsafe(LOT_COLS)}, to_jsonb(l) ->> 'stock' as stock, to_jsonb(l) ->> 'unit' as unit, to_jsonb(l) ->> 'stock_after_use' as stock_after_use
    from ${v('lot_v1')} l where kind = 'material' and material_master_id::text = ${materialId} and status = any(${LOT_USABLE})
      and (expiry_date is null or expiry_date >= ${today}::date) and (retest_date is null or retest_date >= ${today}::date)
    order by expiry_date nulls last, lot_number limit 100`).map((r) => ({ ...lotOf(r), stock: r.stock, unit: r.unit, stockAfterUse: r.stock_after_use }))),
});

// ---- TrueBatch Injectables: report.batch_fact_v1 (published), read by TrueBatch Injectables Packing for the batch
// whose filled units it packs. The date of manufacture is its manufactured_on: the plant-time date the batch's first
// processing step started (db/migrations/0007_batch_fact_manufactured_on.sql); null until a step has started.
// goodQuantity (owner, 17 Nov 2026: pull, don't type): its good_quantity, the good units of its last reconciliation of
// units (db/migrations/0017_batch_fact_yield.sql), what the packing batch is issued; read through to_jsonb, so a view
// from before the column was appended reads as null (the units are then typed).
export interface BulkRead { batchNo: string; productCode: string | null; status: string; released: boolean; mfgDate: string | null; dataAsOf: string | null; goodQuantity: string | null;
  // What the packing record attaches of the filled units' batch (20 Dec 2026); null from a view without them.
  productName?: string | null; goodUnit?: string | null; releasedAt?: string | null; releasedBy?: string | null; completedAt?: string | null; masterVersion?: string | null; yieldPercent?: string | null }
type BulkRow = { batch_number: string; product_code: string | null; status: string; released: boolean; mfg_date: string | null; data_as_of: string | null; good_quantity: string | null;
  product_name: string | null; good_unit: string | null; released_at: string | null; released_by: string | null; completed_at: string | null; master_version: string | null; yield_percent: string | null };
const bulkOf = (r: BulkRow): BulkRead => ({ batchNo: r.batch_number, productCode: r.product_code, status: r.status, released: r.released, mfgDate: r.mfg_date, dataAsOf: r.data_as_of,
  goodQuantity: r.good_quantity, productName: r.product_name, goodUnit: r.good_unit, releasedAt: r.released_at, releasedBy: r.released_by, completedAt: r.completed_at, masterVersion: r.master_version, yieldPercent: r.yield_percent });
const BULK_COLS = `batch_number, product_code, status, released, manufactured_on::text as mfg_date, data_as_of::text,
  nullif(to_jsonb(f) ->> 'good_quantity', '') as good_quantity, ${['product_name', 'good_unit', 'released_at', 'released_by', 'completed_at', 'master_version', 'yield_percent'].map((c) => `to_jsonb(f) ->> '${c}' as ${c}`).join(', ')}`;
export const injectablesClient = (l: Link) => ({
  batch: (batchNo: string) => l.read(async (q, v) => {
    const [r] = await q<BulkRow[]>`select ${q.unsafe(BULK_COLS)} from ${v('batch_fact_v1')} f where batch_number = ${batchNo} limit 1`;
    return r ? bulkOf(r) : null;
  }),
  // The copy of the released batch's record (batch_record_v1), appended to the packing record; null: none made yet, or a
  // TrueBatch Injectables from before the view.
  record: (batchNo: string) => l.read(async (q, v) => {
    const [r] = await optional(() => q<{ made_at: Date; contents: { title: string; id: string }[]; pdf: Uint8Array }[]>`select made_at, contents, pdf from ${v('batch_record_v1')} where batch_number = ${batchNo} limit 1`);
    return r ? { madeAt: r.made_at, contents: r.contents, pdf: r.pdf } : null;
  }),
  // The released batches of a product, for a pick list.
  released: (productCode: string) => l.read(async (q, v) => (await q<BulkRow[]>`
    select ${q.unsafe(BULK_COLS)} from ${v('batch_fact_v1')} f where product_code = ${productCode} and released order by issued_at desc limit 100`).map(bulkOf)),
});

// ---- Qualification: report.protocol_v1 (published, Qualification D-24). A media fill (aseptic process simulation) is a
// protocol of stage media_fill on the item of master data it was run on (a filling machine or room); once QA approved
// its report, the report's outcome (pass, pass_conditions, fail) and the next media fill date QA gave.
export interface MediaFillRead { number: string; itemCode: string; outcome: string | null; nextDue: string | null; approvedAt: string; dataAsOf: string | null }
export const qualClient = (l: Link) => ({
  // The newest approved media fill of any of these master-data items.
  mediaFill: (masterIds: string[]) => l.read(async (q, v) => {
    const [r] = await q<{ number: string; item_code: string; report_outcome: string | null; due: string | null; approved: string; data_as_of: string | null }[]>`
      select number, item_code, report_outcome, next_review_due_decided::text as due, report_approved_at::text as approved, data_as_of::text
      from ${v('protocol_v1')} where stage = 'media_fill' and report_approved_at is not null and master_id::text = any(${masterIds})
      order by report_approved_at desc limit 1`;
    return r ? { number: r.number, itemCode: r.item_code, outcome: r.report_outcome, nextDue: r.due, approvedAt: r.approved, dataAsOf: r.data_as_of } satisfies MediaFillRead : null;
  }),
});

// ---- Recruitment: report.training_v1 (published, owner 17 Nov 2026), one row per person and skill; qualified is already
// false when the training expired. Read by the signer's login (core's preferred_username, as Recruitment names people).
type TrainingRow = { skill_code: string; skill_title: string | null; qualified: boolean; trained_on: string | null; valid_until: string | null; data_as_of: string | null };
export const recruitmentClient = (l: Link) => ({
  training: (login: string, code: string) => l.read(async (q, v) => {
    const [r] = await q<TrainingRow[]>`
      select skill_code, skill_title, qualified, trained_on::text, valid_until::text, data_as_of::text from ${v('training_v1')}
      where lower(person_login) = lower(${login}) and skill_code = ${code} order by qualified desc, valid_until desc nulls last limit 1`;
    return r ? { code: r.skill_code, title: r.skill_title, qualified: r.qualified === true, trainedOn: r.trained_on, validUntil: r.valid_until, dataAsOf: r.data_as_of } satisfies TrainingRead : null;
  }),
  // The skills Recruitment trains people in, for the designer's pick list.
  skills: () => l.read(async (q, v) => (await q<{ code: string; title: string | null }[]>`
    select distinct on (skill_code) skill_code as code, skill_title as title from ${v('training_v1')} where skill_code is not null
    order by skill_code, skill_title nulls last limit 500`).map((r) => ({ code: r.code, ...(r.title ? { title: r.title } : {}) }))),
});

// ---- LIMS: report.coa_v1 and report.result_v1 (published by Medhanta LIMS, readers round 2). One row per decided
// sample (decision APPROVED with its CoA number, or REJECTED) and one per result of it. lot_number is the lot (MMS) or
// the batch number (TrueBatch) as the sample names it. Read by lot or batch number, without case; whether a CoA may be
// used is decided once in the app (shared/engine/lims.ts coaRefusal), so a refusal says why. `rejected`: LIMS has a
// rejection of the same sample too. result_v1's `reported` and `outside_lab` (appended later) are read through to_jsonb.
// Round 42: coa_v1's and result_v1's request_id (an in-process sample's lab request, lab_request_v1) and result_v1's
// individual_values (numeric[], in LIMS's order, each read as LIMS wrote it) and figure (what `reported` is), appended at
// the end by LIMS, are read through to_jsonb too: a LIMS without them gives none.
// Round 44: result_v1's ipc_field (the TrueBatch field an in-process result answers: LIMS's in-process specification
// names it per test), appended at the end by LIMS, read the same way: an older LIMS gives null (matched by unit only).
// Round 45: result_v1's ipc_code (the code of the lab request's test the result answers, lab_request_v1 tests[].code),
// appended at the end by LIMS, read the same way: a LIMS without it gives null (the round 44 rule).
// Fix 30 Nov 2026 (as TrueBatch Tablets): coa_v1's spec_type (the specification's type, 'In-process' for an in-process
// one), appended at the end by LIMS, read the same way: a LIMS without it gives null.
type CoaRow = { coa_id: string; coa_number: string | null; sample_number: string; lot_number: string | null; item_kind: string | null; item_master_id: string | null;
  item_code: string | null; item_name: string | null; purpose: string | null; decision: string; decided_at: string | null; decided_by: string | null;
  spec_number: string | null; spec_version: number | null; rejected: boolean; request_id: string | null; spec_type: string | null };
const coaOf = (r: CoaRow): Coa => ({ coaId: r.coa_id, coaNumber: r.coa_number, sampleNumber: r.sample_number, lotNumber: r.lot_number, itemKind: r.item_kind,
  itemMasterId: r.item_master_id, itemCode: r.item_code, itemName: r.item_name, purpose: r.purpose, decision: r.decision, decidedAt: r.decided_at,
  decidedBy: r.decided_by, specNumber: r.spec_number, specVersion: r.spec_version, rejected: r.rejected, requestId: r.request_id, specType: r.spec_type });
type EmDbRow = { sample_number: string | null; point_code: string | null; point_name: string | null; room_code: string | null; room_grade: string | null; sampling_kind: string | null; taken_on: string | null; value: string | null; unit: string | null; limit_text: string | null; level: string | null; excursion_status: string | null; deviation_number: string | null; decision: string | null; sampled_at: string | null; batch_number: string | null };
export const limsClient = (l: Link) => ({
  linked: l.linked,
  // EM (owner rule 19 Nov 2026: LIMS owns EM): em_v1 rows of these rooms, or naming this batch, on these plant days
  // (the app keeps the batch's own: shared/engine/em.ts emOfBatch). sampled_at and batch_number, appended later by
  // LIMS, are read through to_jsonb (an older LIMS gives none).
  em: (rooms: string[], batchNo: string, fromDay: string, toDay: string) => l.read(async (q, v) => (await q<EmDbRow[]>`
    select e.sample_number, e.point_code, e.point_name, e.room_code, e.room_grade, e.sampling_kind, e.taken_on::text, e.value::text, e.unit, e.limit_text,
      e.level, e.excursion_status, e.deviation_number, e.decision, nullif(to_jsonb(e) ->> 'sampled_at', '') as sampled_at,
      nullif(to_jsonb(e) ->> 'batch_number', '') as batch_number
    from ${v('em_v1')} e
    where e.point_kind = 'ROOM' and (lower(nullif(to_jsonb(e) ->> 'batch_number', '')) = lower(${batchNo})
      or (lower(e.room_code) = any(${rooms.map((r) => r.toLowerCase())}) and e.taken_on between ${fromDay}::date - 1 and ${toDay}::date + 1))
    order by e.taken_on, e.sample_number limit 500`).map((r): EmRow => ({ sampleNumber: r.sample_number!, pointCode: r.point_code, pointName: r.point_name,
      roomCode: r.room_code, grade: r.room_grade, kind: r.sampling_kind, takenOn: r.taken_on, sampledAt: r.sampled_at, batchNumber: r.batch_number, value: r.value,
      unit: r.unit, limitText: r.limit_text, level: r.level, excursionStatus: r.excursion_status, deviationNumber: r.deviation_number, decision: r.decision }))),
  // The CoAs of a lot or batch number (every decision: the app says why one may not be used).
  coas: (lotNumber: string) => l.read(async (q, v) => (await q<CoaRow[]>`
    select c.coa_id::text, c.coa_number, c.sample_number, c.lot_number, c.item_kind, c.item_master_id::text, c.item_code, c.item_name, c.purpose,
      c.decision, c.decided_at::text, c.decided_by, c.spec_number, c.spec_version::int, nullif(to_jsonb(c) ->> 'request_id', '') as request_id,
      nullif(to_jsonb(c) ->> 'spec_type', '') as spec_type, exists (select 1 from ${v('coa_v1')} x where x.coa_id = c.coa_id and x.decision <> 'APPROVED') as rejected
    from ${v('coa_v1')} c where lower(c.lot_number) = lower(${lotNumber.trim()}) order by c.decided_at desc nulls last limit 50`).map(coaOf)),
  // The results of the given CoAs (approved ones, as the app picked them).
  results: (coaIds: string[]) => l.read(async (q, v) => (await q<{ result_id: string; coa_id: string; coa_number: string | null; test_name: string | null;
    reported: string | null; unit: string | null; limit_text: string | null; analysis_number: string | null; outside_lab: string | null;
    request_id: string | null; individual: string[] | null; figure: string | null; ipc_field: string | null; ipc_code: string | null }[]>`
    select r.result_id::text, r.coa_id::text, r.coa_number, r.test_name, nullif(to_jsonb(r) ->> 'reported', '') as reported, r.unit, r.limit_text,
      r.analysis_number, nullif(to_jsonb(r) ->> 'outside_lab', '') as outside_lab, nullif(to_jsonb(r) ->> 'request_id', '') as request_id,
      case when jsonb_typeof(to_jsonb(r) -> 'individual_values') = 'array' then
        array(select x #>> '{}' from jsonb_array_elements(to_jsonb(r) -> 'individual_values') with ordinality as v(x, i) order by i) end as individual,
      nullif(to_jsonb(r) ->> 'figure', '') as figure, nullif(to_jsonb(r) ->> 'ipc_field', '') as ipc_field,
      nullif(to_jsonb(r) ->> 'ipc_code', '') as ipc_code
    from ${v('result_v1')} r where r.coa_id::text = any(${coaIds}) and r.decision = 'APPROVED' order by r.coa_number, r.test_name limit 500`)
    .map((r): QcResult => ({ resultId: r.result_id, coaId: r.coa_id, coaNumber: r.coa_number, testName: r.test_name, reported: r.reported, unit: r.unit,
      limitText: r.limit_text, analysisNumber: r.analysis_number, outsideLab: r.outside_lab, requestId: r.request_id, individual: r.individual, figure: r.figure,
      ipcField: r.ipc_field, ipcCode: r.ipc_code }))),
});

// ---- Historian: the machines' own readings during a batch (client review, 19 Dec 2026), attached to its record:
// cpv_parameter_v1 (one row per critical tag: count, average, lowest, highest, limits and the time outside them),
// tag_hourly_v1 (the trend) and excursion_v1 (the alarms with who acknowledged them). Nothing is decided on them here.
export interface MachineParameter { equipmentId: string; tag: string; description: string | null; unit: string | null; n: number; avg: string | null; min: string | null; max: string | null; sd: string | null;
  lo: string | null; hi: string | null; limitRef: string | null; outsideSeconds: number; from: string; to: string; note: string | null }
export interface MachinePoint { equipmentId: string; tag: string; at: string; avg: number; min: number; max: number }
export interface MachineAlarm { equipmentId: string; tag: string; level: string | null; direction: string | null; limit: string | null; start: string; end: string | null; worst: string | null; unit: string | null;
  acknowledgedBy: string | null; comment: string | null }
export interface AirReading { tag: string; unit: string | null; at: string; avg: number; min: number; max: number }
export const historianClient = (l: Link) => ({
  linked: l.linked,
  // The room readings of an air handling unit (HVAC) by the hour: temperature, humidity, pressure differences.
  air: (unitId: string, from: string, to: string) => l.read(async (q, v) => (await q<{ name: string; unit: string | null; hour: Date; avg: number; min: number; max: number }[]>`
    select h.name, t.unit, h.hour, h.avg::float8, h.min::float8, h.max::float8 from ${v('tag_hourly_v1')} h join ${v('tag_v1')} t on t.name = h.name
    where h.equipment_id::text = ${unitId} and h.name ~ '(RoomTemp|RoomRH|RoomDP|FilterDP)$' and h.n > 0 and h.hour >= date_trunc('hour', ${from}::timestamptz) and h.hour <= ${to}::timestamptz
    order by h.name, h.hour limit 5000`).map((r): AirReading => ({ tag: r.name, unit: r.unit, at: r.hour.toISOString(), avg: r.avg, min: r.min, max: r.max }))),
  batch: (batchNo: string, equipmentIds: string[]) => l.read(async (q, v) => {
    const parameters = (await q<{ equipment_id: string; tag: string; description: string | null; unit: string | null; n: string; avg: string | null; min: string | null; max: string | null; sd: string | null;
      valid_lo: string | null; valid_hi: string | null; valid_ref: string | null; outside_seconds: string | null; batch_start: Date; batch_end: Date; window_note: string | null }[]>`
      select p.equipment_id::text, p.tag, t.description, p.unit, p.n::text, p.avg::text, p.min::text, p.max::text, p.sd::text, p.valid_lo::text, p.valid_hi::text, p.valid_ref, p.outside_seconds::text,
        p.batch_start, p.batch_end, p.window_note
      from ${v('cpv_parameter_v1')} p left join ${v('tag_v1')} t on t.name = p.tag
      where lower(p.batch_number) = lower(${batchNo}) and p.equipment_id::text = any(${equipmentIds}) and p.n > 0 and p.batch_end is not null order by p.tag limit 200`)
      .map((r): MachineParameter => ({ equipmentId: r.equipment_id, tag: r.tag, description: r.description, unit: r.unit, n: Number(r.n), avg: r.avg, min: r.min, max: r.max, sd: r.sd, lo: r.valid_lo, hi: r.valid_hi,
        limitRef: r.valid_ref, outsideSeconds: Number(r.outside_seconds ?? 0), from: r.batch_start.toISOString(), to: r.batch_end.toISOString(), note: r.window_note }));
    if (!parameters.length) return { parameters, points: [] as MachinePoint[], alarms: [] as MachineAlarm[] };
    const from = parameters.map((p) => p.from).sort()[0]!;
    const to = parameters.map((p) => p.to).sort().at(-1)!;
    const points = (await q<{ equipment_id: string; name: string; hour: Date; avg: number; min: number; max: number }[]>`
      select equipment_id::text, name, hour, avg::float8, min::float8, max::float8 from ${v('tag_hourly_v1')} where name = any(${parameters.map((p) => p.tag)}) and n > 0
        and hour >= date_trunc('hour', ${from}::timestamptz) and hour <= ${to}::timestamptz order by name, hour limit 5000`)
      .map((r): MachinePoint => ({ equipmentId: r.equipment_id, tag: r.name, at: r.hour.toISOString(), avg: r.avg, min: r.min, max: r.max }));
    const alarms = (await q<{ equipment_id: string; tag: string; level: string | null; direction: string | null; limit_value: string | null; start_ts: Date; end_ts: Date | null; worst: string | null; unit: string | null;
      acknowledged_by: string | null; acknowledge_comment: string | null }[]>`
      select equipment_id::text, tag, level, direction, limit_value::text, start_ts, end_ts, worst::text, unit, acknowledged_by, acknowledge_comment from ${v('excursion_v1')}
      where lower(batch_number) = lower(${batchNo}) and equipment_id::text = any(${equipmentIds}) order by start_ts limit 200`)
      .map((r): MachineAlarm => ({ equipmentId: r.equipment_id, tag: r.tag, level: r.level, direction: r.direction, limit: r.limit_value, start: r.start_ts.toISOString(), end: r.end_ts?.toISOString() ?? null,
        worst: r.worst, unit: r.unit, acknowledgedBy: r.acknowledged_by, comment: r.acknowledge_comment }));
    return { parameters, points, alarms };
  }),
});

// ---- Loop round 3 (1 Dec 2026): the other TrueBatch products' live use of an MMS lot (their report.material_use_v1),
// counted with this product's own when a lot is issued, so an issue never takes what another product used minutes ago
// and MMS has not read yet. Each is read through its own link <PRODUCT>_DATABASE_URL (the platform writes it while the
// manifest reads that product's material_use_v1); a product not linked, or not answering, is named in `off` and only
// MMS's lot_v1.stock_after_use (its read of every product, about once a minute) stands for it. A use taken from MMS
// dispensing (from_mms, appended to the process editions' view) is already off MMS's stock and is not counted again.
export const TRUEBATCH_PRODUCTS: Record<string, string> = {
  truebatch: 'TrueBatch Tablets', truebatch_packing: 'TrueBatch Tablets Packing', truebatch_capsules: 'TrueBatch Capsules',
  truebatch_capsules_packing: 'TrueBatch Capsules Packing', truebatch_liquids: 'TrueBatch Oral Liquids', truebatch_liquids_packing: 'TrueBatch Oral Liquids Packing',
  truebatch_api: 'TrueBatch API', truebatch_injectables: 'TrueBatch Injectables', truebatch_injectables_packing: 'TrueBatch Injectables Packing',
};
export interface SiblingUse { product: string; lotNumber: string; quantity: string; unit: string }
export interface Sibling { product: string; link: Link }
export const siblingsClient = (siblings: readonly Sibling[]) => ({
  products: siblings.map((x) => x.product),
  /**
   * What the other products used of these lots now (not taken from MMS dispensing), and the products not read (off or
   * down). Screen round 2 Dec 2026 (D4: a pick list took 5-10 s): one read per product for all the lots, the products
   * read at the same time; `waitMs` (the pick list): a product that has not answered by then is counted as not read.
   */
  usesOf: async (lotNumbers: string | readonly string[], waitMs?: number): Promise<{ uses: SiblingUse[]; off: string[] }> => {
    const lots = [...new Set((typeof lotNumbers === 'string' ? [lotNumbers] : lotNumbers).map((x) => x.toLowerCase()))];
    const uses: SiblingUse[] = [];
    const off: string[] = [];
    if (!lots.length) return { uses, off };
    const reads = await Promise.all(siblings.map(async ({ product, link: l }) => {
      const read = l.read(async (q, v) => q<{ lot_number: string; quantity: string; unit: string }[]>`
        select lot_number, quantity::text, unit from ${v('material_use_v1')} m
        where lower(lot_number) = any(${lots}) and coalesce(to_jsonb(m) ->> 'from_mms', 'false') <> 'true' and quantity is not null limit 5000`);
      if (waitMs === undefined) return { product, r: await read };
      read.catch(() => undefined);   // a late failure after the wait is not an unhandled rejection
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), waitMs); });
      try {
        return { product, r: await Promise.race([read, late]) };
      } finally {
        clearTimeout(timer);
      }
    }));
    for (const { product, r } of reads) {
      if (r?.state === 'ok') uses.push(...r.value.map((x) => ({ product, lotNumber: x.lot_number, quantity: x.quantity, unit: x.unit })));
      else off.push(product);
    }
    return { uses, off };
  },
});

export interface Links {
  deviations: ReturnType<typeof deviationsClient>;
  qms: ReturnType<typeof qmsClient>;
  logbook: ReturnType<typeof logbookClient>;
  mms: ReturnType<typeof mmsClient>;
  truebatch_injectables: ReturnType<typeof injectablesClient>;
  qual: ReturnType<typeof qualClient>;
  recruitment: ReturnType<typeof recruitmentClient>;
  lims: ReturnType<typeof limsClient>;
  historian: ReturnType<typeof historianClient>;
  siblings: ReturnType<typeof siblingsClient>;
}
/** The links, from their connections (null: absent). `schema` lets tests point a provider at its own schema. */
export function links(c: Partial<Record<Provider, Sql | null>> = {}, schema: Partial<Record<Provider, string>> = {},
  siblings: readonly { product: string; sql: Sql | null; schema?: string }[] = []): Links {
  return {
    siblings: siblingsClient(siblings.map((x) => ({ product: x.product, link: link('truebatch_injectables', x.sql, x.schema) }))),
    deviations: deviationsClient(link('deviations', c.deviations ?? null, schema.deviations)),
    qms: qmsClient(link('qms', c.qms ?? null, schema.qms)),
    logbook: logbookClient(link('logbook', c.logbook ?? null, schema.logbook)),
    mms: mmsClient(link('mms', c.mms ?? null, schema.mms)),
    truebatch_injectables: injectablesClient(link('truebatch_injectables', c.truebatch_injectables ?? null, schema.truebatch_injectables)),
    qual: qualClient(link('qual', c.qual ?? null, schema.qual)),
    recruitment: recruitmentClient(link('recruitment', c.recruitment ?? null, schema.recruitment)),
    lims: limsClient(link('lims', c.lims ?? null, schema.lims)),
    historian: historianClient(link('historian', c.historian ?? null, schema.historian)),
  };
}
