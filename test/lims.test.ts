import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pdfJson } from './helpers.js';
import { connect, type Sql } from '../server/db.js';
import { links } from '../server/links.js';
import { findBlock, labelled } from '../shared/blocks/index.js';
import { blockProblems, type Block, type BlockField } from '../shared/blocks/format.js';
import { answersField, coaRefusal, fieldRefusal, inProcessFit, inProcessText, ipcCodes, labFieldParameters, labRequestId, labTests, requestFits, resultRefusal, type Coa, type QcResult, requestStep } from '../shared/engine/lims.js';
import { masterChecks } from '../shared/master/checks.js';
import { Dec, roundHalfUp, t14ContentUniformity } from '../shared/templates/index.js';
import { qcReportText } from '../shared/engine/release.js';
import { batchRecordDoc } from '../server/batch-record.js';
import { loadBatch, recordInput } from '../server/routes/batches.js';
import { call, freshApp, handLabels, login, proofFor, seedUser, TEST_DATABASE_URL, type TestApp } from './helpers.js';
import { small } from './engine-fixture.js';

vi.mock('../shared/blocks/index.js', async (original) => (await import('./test-blocks.js')).withTestBlocks(original as never));

// Readers round 2: QC's certificate of analysis (CoA) and results from Medhanta LIMS (coa_v1, result_v1), read through
// a fake LIMS schema in the test database with TrueBatch's restricted login, as on the platform. While LIMS answers a
// QC result, the batch's QC approval and the QC report of a lot typed by hand are PICKED from an approved CoA of this
// batch or lot; absent or down, they are typed by hand as before. As TrueBatch Tablets round 40: no injectables block
// asks for a release-CoA result in a step, so the step pick runs on the test-only block qc-assay (test-blocks.ts).

const coa = (o: Partial<Coa> = {}): Coa => ({ coaId: 'c1', coaNumber: 'COA26001', sampleNumber: 'LS26001', lotNumber: 'TI260001', itemKind: 'PRODUCT', itemMasterId: 'p',
  itemCode: 'P', itemName: 'P', purpose: 'release', decision: 'APPROVED', decidedAt: '2026-11-19T06:00:00Z', decidedBy: 'QC ONE', specNumber: 'SPEC-P', specVersion: 1, ...o });
const batch = { kind: 'PRODUCT' as const, batchNo: 'TI260001', productCode: 'P' };
const lot = { kind: 'MATERIAL' as const, lot: 'LOT-1', materialId: 'm', materialCode: 'M' };

describe('the QLIMS rules (shared/engine/lims.ts): only an approved CoA of this batch or lot', () => {
  it('TI-21 an approved release CoA of this batch, of its product, may be used; the batch number without case', () => {
    expect(coaRefusal(coa(), batch)).toBeNull();
    expect(coaRefusal(coa({ lotNumber: 'ti260001 ' }), batch)).toBeNull();
    expect(coaRefusal(coa({ specType: 'Finished product' }), batch)).toBeNull();
  });

  it.each([
    ['rejected', { decision: 'REJECTED', coaNumber: null }, 'CoA of sample LS26001 is not approved in QLIMS (rejected): only an approved CoA may be used.'],
    ['approved, then rejected', { rejected: true }, 'CoA COA26001 is not approved in QLIMS (approved): only an approved CoA may be used.'],
    ['of another batch', { lotNumber: 'TI260002' }, 'CoA COA26001 is for batch TI260002, not batch TI260001.'],
    ['of another product', { itemCode: 'Q' }, 'CoA COA26001 is of Q, not P.'],
    ['of a material', { itemKind: 'MATERIAL' }, 'CoA COA26001 is of a material sample, not of batch TI260001.'],
    ['of a stability sample', { purpose: 'stability' }, 'CoA COA26001 is of a stability sample: only the release CoA of batch TI260001 may be used.'],
    // Fix 30 Nov 2026 (as TrueBatch Tablets): a release sample tested on the in-process specification (coa_v1.spec_type), or of a lab request.
    ['on an in-process specification', { specType: 'In-process', specNumber: 'SPEC-IP-P' }, 'CoA COA26001 is on the in-process specification SPEC-IP-P v1: only a CoA on the release specification of batch TI260001 may be used. Ask QC to test the release sample on the release specification in QLIMS.'],
    ['of a lab request', { requestId: 'TI260001/1.1.4.1' }, 'CoA COA26001 is on in-process request of step 2.5: only a CoA on the release specification of batch TI260001 may be used. Ask QC to test the release sample on the release specification in QLIMS.'],
    ['of an in-process sample', { purpose: 'in_process', specType: 'In-process' }, 'CoA COA26001 is of an in-process sample: only the release CoA of batch TI260001 may be used.'],
  ] as [string, Partial<Coa>, string][])('TI-21 a CoA %s may not be used', (_, o, why) => {
    expect(coaRefusal(coa(o), batch)).toBe(why);
  });

  it('TI-12 a lot\'s CoA: approved, of this lot and the step\'s material, of a release or retest sample', () => {
    const m = (o: Partial<Coa> = {}) => coa({ lotNumber: 'LOT-1', itemKind: 'MATERIAL', itemMasterId: 'm', itemCode: 'M', ...o });
    expect(coaRefusal(m(), lot)).toBeNull();
    expect(coaRefusal(m({ purpose: 'retest' }), lot)).toBeNull();
    expect(coaRefusal(m({ itemMasterId: 'x', itemCode: 'X' }), lot)).toBe('CoA COA26001 is of X, not M.');
    expect(coaRefusal(m({ lotNumber: 'LOT-2' }), lot)).toBe('CoA COA26001 is for lot LOT-2, not lot LOT-1.');
    expect(coaRefusal(m({ decision: 'REJECTED' }), lot)).toMatch(/not approved in QLIMS/);
  });

  it('TI-14 a QC result gives QLIMS\'s reported figure, in the unit the step asks for', () => {
    const r = (o: Partial<QcResult> = {}): QcResult => ({ resultId: 'r1', coaId: 'c1', coaNumber: 'COA26001', testName: 'Assay', reported: '99.4', unit: '%', limitText: '95.0 - 105.0', analysisNumber: 'LA26001', outsideLab: null, ...o });
    expect(resultRefusal(r(), '%')).toBeNull();
    expect(resultRefusal(r({ reported: null }), '%')).toBe('Assay of CoA COA26001 has no reported figure in QLIMS.');
    expect(resultRefusal(r({ reported: 'complies' }), '%')).toBe('Assay of CoA COA26001 has no reported figure in QLIMS.');
    expect(resultRefusal(r({ unit: 'mg' }), '%')).toBe('Assay of CoA COA26001 is in mg, not in %.');
    // round 41: the same unit written two ways matches; a different unit still does not
    expect(resultRefusal(r({ unit: null, testName: 'pH' }), 'pH')).toBeNull();
    expect(resultRefusal(r({ unit: 'pH', testName: 'pH' }), 'pH')).toBeNull();
    expect(resultRefusal(r({ unit: 'mPa.s', testName: 'Viscosity' }), 'mPa·s')).toBeNull();
    expect(resultRefusal(r({ unit: 'g/ml', testName: 'Density' }), 'g/mL')).toBeNull();
    expect(resultRefusal(r({ unit: '% w/w' }), '%w/w')).toBeNull();
    expect(resultRefusal(r({ unit: '%w/v' }), '%w/w')).toBe('Assay of CoA COA26001 is in %w/v, not in %w/w.');
    expect(resultRefusal(r({ unit: null }), '%')).toBe('Assay of CoA COA26001 is in no unit, not in %.');
  });

  it('a QC result field is a single number (the block check)', () => {
    const b = findBlock({ id: 'qc-assay', version: 1 })!;
    expect(b.fields.find((f) => f.name === 'assay')).toMatchObject({ qc: true });
    expect(blockProblems(b)).toEqual([]);
    const bad: Block = { ...b, fields: [...b.fields, { name: 'weights', label: 'Weights', kind: 'number', unit: 'mg', count: 10, qc: true }, { name: 'ok', label: 'OK', kind: 'yes-no', qc: true }] };
    expect(blockProblems(bad)).toEqual(['field weights: only a single number is a QC result from QLIMS', 'field ok: only a single number is a QC result from QLIMS']);
  });

  it('QC approval\'s report in words: from QLIMS, or typed by hand', () => {
    expect(qcReportText({ reportNo: 'COA26001', source: { from: 'lims', asOf: null, shown: 'QLIMS CoA COA26001: sample LS26001' } })).toBe('QC report COA26001 (QLIMS CoA COA26001: sample LS26001)');
    expect(qcReportText({ reportNo: 'QC-1', source: { from: 'hand', link: 'lims', state: 'down' } })).toBe('QC report QC-1 (typed by hand: QLIMS link down)');
    expect(qcReportText({ reportNo: 'QC-1' })).toBe('QC report QC-1');
  });
});

let t: TestApp;
let provider: Sql;
let L = '';
const cookies: Record<string, string> = {};

beforeAll(async () => {
  t = await freshApp(async (db) => {
    L = `${db.schema}_lims`;
    // LIMS's published views, as tables with the same columns (db/migrations 0009, 0018, 0022 of LIMS).
    await db.owner.unsafe(`
      create schema ${L};
      create table ${L}.coa_v1 (coa_id uuid, coa_number text, sample_number text, lot_number text, item_kind text, item_master_id text, item_code text,
        item_name text, purpose text, decision text, decided_at timestamptz, decided_by text, spec_number text, spec_version int, reason text,
        read_at timestamptz default now(), data_as_of timestamptz default now(), request_id text);
      create table ${L}.result_v1 (result_id uuid, coa_id uuid, coa_number text, sample_number text, lot_number text, item_master_id text, item_code text,
        test_key text, test_name text, value numeric, unit text, shown text, limit_text text, passed boolean, method_code text, analysis_number text,
        decision text, decided_at timestamptz, read_at timestamptz default now(), data_as_of timestamptz default now(), reported text, outside_lab text,
        request_id text, individual_values numeric[], figure text);
      grant usage on schema ${L} to truebatch_injectables_app;
      grant select on all tables in schema ${L} to truebatch_injectables_app;`);
    provider = connect(TEST_DATABASE_URL, { role: 'truebatch_injectables_app', link: true });
    return links({ lims: provider }, { lims: L });
  });
  t.master.products_.push({ itemId: 'p', code: 'P', name: 'P', version: 1, active: true, strength: null, dosageForm: 'injection' });
  t.master.materials_.push({ itemId: 'm', code: 'M', name: 'M', version: 1, active: true, category: null, unit: 'kg' });
  t.master.equipment_.push({ itemId: 'eq-bal', code: 'BAL-01', name: 'Balance', version: 1, active: true, kind: 'instrument', type: 'balance', room: 'DSP-01' });
  const people = { author: ['truebatch_injectables.master.author'], issuer: ['truebatch_injectables.batch.issue'], asha: ['truebatch_injectables.batch.operate', 'truebatch_injectables.batch.check'], quinn: ['truebatch_injectables.qc.approve'] } as const;
  for (const [name, perms] of Object.entries(people)) {
    await seedUser(t.owner, name, [...perms]);
    cookies[name] = (await login(t.app, name)).cookie;
  }
});
afterAll(async () => {
  await provider?.end();
  if (L) await t.owner.unsafe(`drop schema if exists ${L} cascade`);
  await t?.close();
});

const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
const cut = () => t.owner.unsafe(`revoke select on all tables in schema ${L} from truebatch_injectables_app`);
const restore = () => t.owner.unsafe(`grant select on all tables in schema ${L} to truebatch_injectables_app`);
async function issue(steps: object[]) {
  const yieldStep = { block: { id: 'stage-yield', version: 1 }, checker: true, settings: { theoretical: '0.100 kg', yieldLimit: { low: '97.0', high: '100.5', unit: '%' } } };
  const res = await as('author', 'POST', '/api/masters', { doc: small([{ steps: [...steps, yieldStep] }]) });
  expect(res.statusCode, res.body).toBe(200);
  const { id } = res.json() as { id: number };
  for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${id}`;
  const b = await as('issuer', 'POST', '/api/batches', { masterVersionId: id, proof: proofFor('issuer') });
  expect(b.statusCode, b.body).toBe(200);
  return b.json() as { id: number; batchNo: string };
}
type StepJson = { id: string; values: Record<string, unknown>; source: Record<string, { from: string; state?: string; link?: string; shown?: string }> };
const stepOf = async (id: number, key: string) => ((await as('asha', 'GET', `/api/batches/${id}`)).json() as { steps: StepJson[] }).steps.find((s) => s.id === key)!;
const record = (id: number, values: object) => as('asha', 'POST', `/api/batches/${id}/steps/0.1.0.1/record`, { values });
const problems = async (p: ReturnType<typeof record>) => ((await p).json() as { problems: string[] }).problems;
/** A decided LIMS sample of `lotNo` with its results (test name, reported figure, unit). */
let n = 0;
async function decided(lotNo: string, o: { kind?: string; item?: string; code?: string; purpose?: string; decision?: string; results?: [string, string | null, string][] } = {}) {
  n += 1;
  const number = `COA26${String(n).padStart(3, '0')}`;
  const id = `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  const decision = o.decision ?? 'APPROVED';
  await t.owner.unsafe(`insert into ${L}.coa_v1 (coa_id, coa_number, sample_number, lot_number, item_kind, item_master_id, item_code, item_name, purpose, decision, decided_at, decided_by, spec_number, spec_version)
    values ($1, $2, $3, $4, $5, $6, $7, 'Item', $8, $9, now(), 'QC ONE', 'SPEC-1', 2)`,
  [id, decision === 'APPROVED' ? number : null, `LS26${String(n).padStart(3, '0')}`, lotNo, o.kind ?? 'PRODUCT', o.item ?? 'p', o.code ?? 'P', o.purpose ?? 'release', decision]);
  for (const [i, [test, reported, unit]] of (o.results ?? []).entries()) {
    await t.owner.unsafe(`insert into ${L}.result_v1 (result_id, coa_id, coa_number, lot_number, test_key, test_name, value, unit, limit_text, analysis_number, decision, decided_at, reported)
      values ($1, $2, $3, $4, $5, $5, $6, $7, '95.0 - 105.0', 'LA26001', $8, now(), $9)`,
    [`00000000-0000-0000-${String(n).padStart(4, '0')}-${String(i).padStart(12, '0')}`, id, decision === 'APPROVED' ? number : null, lotNo, test, reported ? Number(reported) + 0.004 : null, unit, decision, reported]);
  }
  return number;
}
type Picks = { link: string; coas: { coaNumber: string; shown: string }[]; results: { resultId: string; coaNumber: string; testName: string; reported: string; shown: string }[] };
const picks = async (id: number, q: string) => (await as('asha', 'GET', `/api/batches/${id}/lims${q}`)).json() as Picks;
const qcAssay = { block: { id: 'qc-assay', version: 1 }, checker: true, settings: { assayLimit: { low: '95.0', high: '105.0', unit: '%' } } };

describe('a QC result of the batch, picked from QLIMS', () => {
  let b: { id: number; batchNo: string };
  let good = '';
  beforeAll(async () => {
    b = await issue([qcAssay]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/start`, {});
    good = await decided(b.batchNo, { results: [['Assay', '99.4', '%'], ['Average weight', '250.1', 'mg'], ['Water', null, '%']] });
    await decided(b.batchNo, { decision: 'REJECTED', results: [['Assay', '91.0', '%']] });
    await decided(b.batchNo, { purpose: 'stability', results: [['Assay', '98.0', '%']] });
    await decided(b.batchNo, { code: 'Q', results: [['Assay', '97.0', '%']] });
    await decided('TI269999', { results: [['Assay', '96.0', '%']] });
  });

  it('TI-14 only the results in % of the approved release CoA of this batch, with a reported figure, are offered', async () => {
    const p = await picks(b.id, '?unit=%25');
    expect(p.link).toBe('ok');
    expect(p.results.map((r) => [r.coaNumber, r.testName, r.reported])).toEqual([[good, 'Assay', '99.4']]);
    expect(p.results[0]!.shown).toBe(`QLIMS CoA ${good}: Assay 99.4 % as reported (limit 95.0 - 105.0), analysis LA26001`);
  });

  it('TI-14 round 41: one read gives the results for every QC field of a step, each in its own unit', async () => {
    const both = await picks(b.id, `?units=${encodeURIComponent(encodeURIComponent('%'))},${encodeURIComponent(encodeURIComponent('mg'))}`);
    expect(both.results.map((r) => [r.testName, r.reported]).sort()).toEqual([['Assay', '99.4'], ['Average weight', '250.1']]);
    expect((await picks(b.id, `?units=${encodeURIComponent(encodeURIComponent('mg'))}`)).results.map((r) => r.testName)).toEqual(['Average weight']);
  });

  it('TI-14 while QLIMS answers the assay is picked (its reported figure, kept with the CoA number); typing it is refused', async () => {
    expect(await problems(record(b.id, { assay: '99.0' }))).toEqual([`Assay (% of label claim, QC report) comes from QLIMS: pick the result of the approved CoA of batch ${b.batchNo}.`]);
    expect(await problems(record(b.id, { assay: { lims: 'not-a-result' } }))).toEqual([`Assay (% of label claim, QC report): that result is not a result in % of an approved CoA of batch ${b.batchNo} in QLIMS.`]);
    const [r] = (await picks(b.id, '?unit=%25')).results;
    expect((await record(b.id, { assay: { lims: r!.resultId } })).statusCode).toBe(200);
    const s = await stepOf(b.id, '0.1.0.1');
    expect(s.values.assay).toEqual({ value: '99.4', unit: '%' });
    expect(s.source.assay).toEqual({ from: 'lims', asOf: null, shown: `QLIMS CoA ${good}: Assay 99.4 % as reported (limit 95.0 - 105.0), analysis LA26001` });
    // A pick may be picked again (another result, or the same); a typed number over it is still refused.
    expect((await record(b.id, { assay: { lims: r!.resultId } })).statusCode).toBe(200);
    expect(await problems(record(b.id, { assay: '98.0' }))).toEqual([`Assay (% of label claim, QC report) comes from QLIMS: pick the result of the approved CoA of batch ${b.batchNo}.`]);
  });

  it('TI-14 a rejected CoA, a stability sample, another product or another batch: their results cannot be picked', async () => {
    const ids = (await t.owner.unsafe(`select r.result_id::text as id from ${L}.result_v1 r join ${L}.coa_v1 c using (coa_id)
      where c.decision = 'REJECTED' or c.purpose = 'stability' or c.item_code = 'Q' or c.lot_number = 'TI269999'`)).map((x) => x.id as string);
    expect(ids).toHaveLength(4);
    for (const id of ids) expect(await problems(record(b.id, { assay: { lims: id } }))).toEqual([`Assay (% of label claim, QC report): that result is not a result in % of an approved CoA of batch ${b.batchNo} in QLIMS.`]);
  });

  it('TI-14 QLIMS down: the assay is typed from the QC report, marked typed by hand (a second person checks it); a pick is refused', async () => {
    await cut();
    try {
      expect((await picks(b.id, '?unit=%25')).link).toBe('down');
      expect(await problems(record(b.id, { assay: { lims: 'x' } }))).toEqual(['QLIMS does not answer now: type Assay (% of label claim, QC report) from the QC report.']);
      expect((await record(b.id, { assay: '99.1' })).statusCode).toBe(200);
    } finally { await restore(); }
    const s = await stepOf(b.id, '0.1.0.1');
    expect(s.values.assay).toEqual({ value: '99.1', unit: '%' });
    expect(s.source.assay).toEqual({ from: 'hand', link: 'lims', state: 'down' });
    const review = (await as('asha', 'GET', `/api/batches/${b.id}/review`)).json() as { hand: { field: string; link: string }[] };
    expect(review.hand).toContainEqual(expect.objectContaining({ field: 'assay', link: 'lims' }));
  });
});

describe('QC approval of the batch with its CoA from QLIMS', () => {
  let b: { id: number; batchNo: string };
  let good = '';
  let rejected = '';
  beforeAll(async () => {
    b = await issue([{}]);
    // The record is complete and production approved (the steps' own tests are elsewhere): its event, as the route writes it.
    await t.owner`insert into batch_events (batch_id, kind, payload, person_id) values (${b.id}, 'production_approved', '{}', (select id from users where username = 'asha'))`;
    good = await decided(b.batchNo);
    rejected = await decided(b.batchNo, { decision: 'REJECTED' });
    await decided('TI269998');
  });
  const approve = async (reportNo: string) => as('quinn', 'POST', `/api/batches/${b.id}/qc-approve`,
    { proof: proofFor('quinn'), reportNo, emReview: 'EM-26-118: no excursion', contentHash: ((await as('quinn', 'GET', `/api/batches/${b.id}`)).json() as { batch: { contentHash: string } }).batch.contentHash });

  it('TI-21 QC picks the approved release CoA of this batch: only it is offered', async () => {
    const p = await picks(b.id, '');
    expect(p.coas.map((c) => c.coaNumber)).toEqual([good]);
    expect(p.coas[0]!.shown).toBe(`QLIMS CoA ${good}: sample LS26${good.slice(5)}, P ${b.batchNo}, approved by QC ONE, specification SPEC-1 v2`);
    expect(rejected).toMatch(/^COA26/);
  });

  it('TI-21 while QLIMS answers, a number that is not an approved CoA of this batch there is refused', async () => {
    expect((await approve('QC-26-0042')).json()).toMatchObject({ error: 'not_in_lims', problems: [`QC-26-0042 is not an approved CoA of batch ${b.batchNo} in QLIMS: pick one.`] });
    // The rejected sample has no CoA number; another batch's CoA is not this batch's.
    expect((await approve('COA26' + String(Number(good.slice(5)) + 2).padStart(3, '0'))).json()).toMatchObject({ error: 'not_in_lims' });
  });

  it('TI-21 the picked CoA is kept with the approval (signed with it), on the release screen and in the PDF', async () => {
    const r = await approve(good.toLowerCase());
    expect(r.statusCode, r.body).toBe(200);
    const [e] = await t.owner<{ payload: { reportNo: string; source: { from: string; shown: string } } }[]>`select payload from batch_events where batch_id = ${b.id} and kind = 'qc_approved'`;
    // The CoA number as LIMS writes it.
    expect(e!.payload).toMatchObject({ reportNo: good, source: { from: 'lims', shown: expect.stringContaining(`QLIMS CoA ${good}`) } });
    const l = (await loadBatch(t.sql, b.id))!;
    const pdf = pdfJson(batchRecordDoc(await recordInput(t.sql, l, t.master), 'QUINN', new Date(), false));
    expect(pdf).toContain(`QC report ${good} (QLIMS CoA ${good}`);
  });

  it('TI-21 QLIMS absent or down: the QC report number is typed, marked typed by hand', async () => {
    const c = await issue([{}]);
    await t.owner`insert into batch_events (batch_id, kind, payload, person_id) values (${c.id}, 'production_approved', '{}', (select id from users where username = 'asha'))`;
    await cut();
    try {
      const hash = ((await as('quinn', 'GET', `/api/batches/${c.id}`)).json() as { batch: { contentHash: string } }).batch.contentHash;
      const r = await as('quinn', 'POST', `/api/batches/${c.id}/qc-approve`, { proof: proofFor('quinn'), reportNo: 'QC-26-0042', emReview: 'EM-26-118: no excursion', contentHash: hash });
      expect(r.statusCode, r.body).toBe(200);
    } finally { await restore(); }
    const [e] = await t.owner<{ payload: object }[]>`select payload from batch_events where batch_id = ${c.id} and kind = 'qc_approved'`;
    expect(e!.payload).toEqual({ reportNo: 'QC-26-0042', emReview: 'EM-26-118: no excursion', source: { from: 'hand', link: 'lims', state: 'down' } });
  });
});

describe('the QC report of a lot typed by hand, picked from QLIMS', () => {
  const weigh = { block: { id: 'weigh', version: 1 }, checker: true, settings: { target: { formula: 'x' }, tolerance: '0.5' } };
  let b: { id: number; batchNo: string };
  let good = '';
  let other = '';
  beforeAll(async () => {
    b = await issue([weigh]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/start`, {});
    good = await decided('LOT-1', { kind: 'MATERIAL', item: 'm', code: 'M' });
    other = await decided('LOT-1', { kind: 'MATERIAL', item: 'x', code: 'X' });
  });

  it('TI-12 MMS not linked, QLIMS answers: the lot\'s QC report is an approved CoA of this lot and material in QLIMS', async () => {
    expect((await record(b.id, { lot: 'LOT-1', ...handLabels('lot', 'lot') })).statusCode).toBe(200);
    expect((await picks(b.id, '?key=0.1.0.1&lot=LOT-1')).coas.map((c) => c.coaNumber)).toEqual([good]);
    expect(await problems(record(b.id, { 'lot.report': 'SUP-123' }))).toEqual(['SUP-123 is not an approved CoA of lot LOT-1 in QLIMS: pick one.']);
    expect(await problems(record(b.id, { 'lot.report': other }))).toEqual([`CoA ${other} is of X, not M.`]);
    expect((await record(b.id, { 'lot.report': good.toLowerCase() })).statusCode).toBe(200);
    const s = await stepOf(b.id, '0.1.0.1');
    expect(s.values['lot.report']).toBe(good);
    expect(s.source['lot.report']).toMatchObject({ from: 'lims', shown: expect.stringContaining(`QLIMS CoA ${good}: sample`) });
    expect(s.source.lot).toEqual({ from: 'hand', link: 'mms', state: 'absent' });
  });

  it('TI-12 QLIMS down too: the QC report number is typed as before', async () => {
    await cut();
    try { expect((await record(b.id, { 'lot.report': 'SUP-123' })).statusCode).toBe(200); } finally { await restore(); }
    const s = await stepOf(b.id, '0.1.0.1');
    expect(s.values['lot.report']).toBe('SUP-123');
    expect(s.source['lot.report']).toEqual({ from: 'hand', link: 'lims', state: 'down' });
  });
});

// ---- Round 42: in-process lab tests picked from LIMS (the step's own lab request, lab_request_v1).

const L1_PASS = ['99.0', '100.0', '101.0', '98.5', '100.5', '99.5', '100.2', '99.8', '100.1', '99.9'];
const L1_FAIL = ['85.0', '115.0', '88.0', '112.0', '90.0', '110.0', '92.0', '108.0', '95.0', '105.0'];
const MORE = ['99.0', '101.0', '100.0', '99.5', '100.5', '98.0', '102.0', '99.0', '101.0', '100.0', '99.8', '100.2', '99.6', '100.4', '98.8', '101.2', '99.9', '100.1', '99.7', '100.3'];
const av = (values: string[]) => { const t = t14ContentUniformity({ method: 'content uniformity', coating: 'uncoated', results: { values, unit: '%' } }); if (!t.ok) throw new Error(t.message); return t.value.toFixed(1); };
const mean = (values: string[]) => roundHalfUp(values.reduce((a, v) => a.plus(v), new Dec(0)).div(values.length), 1).toFixed(1);

describe('the in-process rules (shared/engine/lims.ts): this step\'s request, the values as QLIMS keeps them', () => {
  const req = 'TI260001/0.1.0.1';
  const want = { ...batch, request: req };
  const ipr = (o: Partial<Coa> = {}) => coa({ coaNumber: 'IPR2600001', purpose: 'in_process', requestId: req, ...o });
  const cu = findBlock({ id: 'content-uniformity', version: 1 })!;
  const bu = findBlock({ id: 'blend-uniformity', version: 1 })!;
  const results = cu.fields.find((f) => f.name === 'results')!;
  const more = cu.fields.find((f) => f.name === 'moreResults')!;
  const r = (individual: string[] | null, o: Partial<QcResult> = {}): QcResult => ({ resultId: 'r', coaId: 'c', coaNumber: 'IPR2600001', testName: 'Content uniformity', reported: individual?.length === 10 || individual?.length === 30 ? av(individual) : '99.0',
    unit: '%', limitText: null, analysisNumber: 'LA26009', outsideLab: null, requestId: req, individual, figure: 'AV', ...o });

  it('TI-14 an approved in-process report of this step\'s request may be used; another request, a release CoA or an unapproved report not', () => {
    expect(coaRefusal(ipr(), want)).toBeNull();
    expect(coaRefusal(ipr({ requestId: 'TI260001/0.1.1.1' }), want)).toBe(`In-process report IPR2600001 is for request of step 1.2, not request of ${requestStep(req)} (this step) or an earlier round of it.`);
    expect(coaRefusal(ipr({ purpose: 'release', requestId: null }), want)).toBe(`CoA IPR2600001 is of a release sample: only an in-process report of request of ${requestStep(req)} (this step) may be used.`);
    expect(coaRefusal(ipr({ decision: 'REJECTED' }), want)).toMatch(/not approved in QLIMS/);
    expect(coaRefusal(ipr({ lotNumber: 'TI260002' }), want)).toBe('CoA IPR2600001 is for batch TI260002, not batch TI260001.');
    // ... and an in-process report is never the batch's release CoA.
    expect(coaRefusal(ipr(), batch)).toBe('CoA IPR2600001 is of an in-process sample: only the release CoA of batch TI260001 may be used.');
    expect(labRequestId('TI260001', '0.1.0.1')).toBe(req);
  });

  it('round 43: a step takes its own request or an EARLIER round of the same step, never a later round, another step or batch', () => {
    expect(requestFits('TI260001/0.1.0.1', 'TI260001/0.1.0.1')).toBe(true);
    expect(requestFits('ti260001/0.1.0.1', 'TI260001/0.1.0.5')).toBe(true);
    expect(requestFits('TI260001/0.1.0.6', 'TI260001/0.1.0.5')).toBe(false);
    expect(requestFits('TI260001/0.1.1.1', 'TI260001/0.1.0.5')).toBe(false);
    expect(requestFits('TI260001/0.2.0.1', 'TI260001/0.1.0.5')).toBe(false);
    expect(requestFits('TI260002/0.1.0.1', 'TI260001/0.1.0.5')).toBe(false);
    expect(requestFits(null, req)).toBe(false);
    const w3 = { ...batch, request: 'TI260001/0.1.0.3' };
    expect(coaRefusal(ipr(), w3)).toBeNull();
    expect(coaRefusal(ipr({ requestId: 'TI260001/0.1.0.4' }), w3)).toBe('In-process report IPR2600001 is for request of step 1.1 · round 4, not request of step 1.1 · round 3 (this step) or an earlier round of it.');
  });

  it('round 43: the record says which round\'s sample was used and when it was sampled (a step without rounds: when its request opened)', () => {
    const x = r(L1_PASS);
    expect(inProcessText(x, req, { round: 1, at: '2026-11-19T05:10:00.000Z' })).toBe(`QLIMS in-process report IPR2600001: Content uniformity (request of ${requestStep(req)}, sampled in round 1 at 2026-11-19T05:10:00.000Z), 10 values, acceptance value ${av(L1_PASS)} % as reported, analysis LA26009`);
    expect(inProcessText(x, req, { at: '2026-11-19T05:10:00.000Z' })).toContain(`(request of ${requestStep(req)}, requested 2026-11-19T05:10:00.000Z), 10 values`);
    expect(inProcessText(x, req)).toContain(`(request of ${requestStep(req)}), 10 values`);
  });

  it('round 43: a field whose unit is not set is not asked for (none of Tablets\' in-process fields: their unit is fixed)', () => {
    expect(labTests(cu.fields, () => '', {})).toEqual([]);
    for (const b of [cu, bu]) expect(b.fields.filter((f) => f.qc === 'in_process').every((f) => f.unit && !f.unit.startsWith('$'))).toBe(true);
  });

  it('TI-14 a list takes exactly its count of QLIMS\'s values in order: 9 or 11 are refused, never padded or cut', () => {
    expect(inProcessFit(r(L1_PASS), results, '%', cu.fields)).toEqual({ take: { results: L1_PASS } });
    expect(inProcessFit(r(L1_PASS.slice(0, 9), { figure: null }), results, '%', cu.fields)).toEqual({ error: 'Content uniformity of in-process report IPR2600001 has 9 values in QLIMS; Content of 10 tablets (% of label claim) takes exactly 10 (or 30 with content of 20 more tablets (% of label claim)). Values are never added or left out: ask QC to check the result in QLIMS.' });
    expect(inProcessFit(r([...L1_PASS, '99.0'], { figure: null }), results, '%', cu.fields)).toMatchObject({ error: expect.stringContaining('has 11 values in QLIMS') });
    expect(inProcessFit(r(null, { figure: 'result' }), results, '%', cu.fields)).toMatchObject({ error: expect.stringContaining('has no individual values in QLIMS') });
    expect(inProcessFit(r(L1_PASS, { unit: 'mg' }), results, '%', cu.fields)).toEqual({ error: 'Content uniformity of in-process report IPR2600001 is in mg, not in %.' });
    expect(inProcessFit(r(L1_PASS, { figure: 'mean' }), results, '%', cu.fields)).toMatchObject({ error: expect.stringContaining('reports the mean, not the acceptance value') });
  });

  it('TI-14 QLIMS\'s reported figure must agree with the step\'s own from the same values; else both numbers are named', () => {
    expect(inProcessFit(r(L1_PASS, { reported: '9.9' }), results, '%', cu.fields)).toEqual({ error: `QLIMS reports the acceptance value of Content uniformity of in-process report IPR2600001 as 9.9; TrueBatch works it out from the same 10 values as ${av(L1_PASS)}: ask QC to check the result in QLIMS.` });
    const loc = bu.fields.find((f) => f.name === 'results')!;
    expect(inProcessFit(r(L1_PASS, { figure: 'mean', reported: mean(L1_PASS) }), loc, '%', bu.fields)).toEqual({ take: { results: L1_PASS } });
    expect(inProcessFit(r(L1_PASS, { figure: 'mean', reported: '101.0' }), loc, '%', bu.fields)).toMatchObject({ error: expect.stringContaining(`as 101.0; TrueBatch works it out from the same 10 values as ${mean(L1_PASS)}`) });
  });

  it('TI-14 content uniformity in two stages: 30 values give L1 and L2; the 20 more are values 11 to 30, refused when the first 10 differ', () => {
    const all = [...L1_FAIL, ...MORE];
    expect(inProcessFit(r(all), results, '%', cu.fields)).toEqual({ take: { results: L1_FAIL, moreResults: MORE } });
    const had = { results: L1_FAIL.map((value) => ({ value, unit: '%' })) };
    expect(inProcessFit(r(all), more, '%', cu.fields, had)).toEqual({ take: { moreResults: MORE } });
    // The same figures written another way are the same values.
    expect(inProcessFit(r(all), more, '%', cu.fields, { results: L1_FAIL.map((v) => ({ value: `${v}0`, unit: '%' })) })).toEqual({ take: { moreResults: MORE } });
    const other = [...L1_PASS, ...MORE];
    expect(inProcessFit(r(other), more, '%', cu.fields, had)).toEqual({ error: `The first 10 values of Content uniformity of in-process report IPR2600001 (${L1_PASS.join(', ')}) are not the 10 recorded for content of 10 tablets (% of label claim) (${L1_FAIL.join(', ')}): ask QC to check the result in QLIMS.` });
    // A separate result of the 20 more: LIMS's AV is of all 30 (L1's recorded 10 and these 20).
    expect(inProcessFit(r(MORE, { reported: av(all) }), more, '%', cu.fields, had)).toEqual({ take: { moreResults: MORE } });
    expect(inProcessFit(r(MORE, { reported: av(all) }), more, '%', cu.fields)).toMatchObject({ error: expect.stringMatching(/^Pick content of 10 tablets .* first/) });
  });

  it('the blocks: blend and content uniformity are in-process lab tests; a staged list names another in-process list', () => {
    expect(bu.fields.find((f) => f.name === 'results')).toMatchObject({ qc: 'in_process', count: 10, figure: 'mean' });
    expect(cu.fields.filter((f) => f.qc === 'in_process').map((f) => [f.name, f.count])).toEqual([['results', 10], ['moreResults', 20]]);
    for (const b of [bu, cu]) expect(blockProblems(b)).toEqual([]);
    const bad: Block = { ...cu, fields: cu.fields.map((f) => (f.name === 'moreResults' ? { ...f, qc: undefined } : f)) };
    expect(blockProblems(bad)).toContain('field results: the next stage is another in-process list of readings');
    // Shop-floor IPC stays typed at the press.
    // Injectables: the fill-weight checks, the gas and the in-process checks on the line stay typed where they are done.
    for (const id of ['fill', 'powder-fill', 'ffs-run', 'nitrogen', 'check', 'compress', 'dry']) expect(findBlock({ id, version: 1 })!.fields.some((f) => f.qc)).toBe(false);
    // A list whose count is a step setting ("$needles") is never an in-process list from LIMS: LIMS gives the request's count.
    const fill = findBlock({ id: 'fill', version: 1 })!;
    const counted: Block = { ...fill, fields: fill.fields.map((f) => (f.name === 'weights' ? { ...f, qc: 'in_process' as const } : f)) };
    expect(blockProblems(counted)).toContain('field weights: an in-process list from QLIMS has a fixed count, not $needles');
  });
});

/** An approved (or other) in-process report of a lab request with one result: its individual values, figure and reported figure. */
async function inProcess(lotNo: string, request: string | null, o: { values?: string[] | null; reported?: string | null; figure?: string | null; unit?: string; purpose?: string; decision?: string; test?: string } = {}) {
  n += 1;
  const number = `IPR26${String(n).padStart(5, '0')}`;
  const id = `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
  const decision = o.decision ?? 'APPROVED';
  await t.owner.unsafe(`insert into ${L}.coa_v1 (coa_id, coa_number, sample_number, lot_number, item_kind, item_master_id, item_code, item_name, purpose, decision, decided_at, decided_by, request_id)
    values ($1, $2, $3, $4, 'PRODUCT', 'p', 'P', 'P', $5, $6, now(), 'QC ONE', $7)`, [id, decision === 'APPROVED' ? number : null, `LS26${n}`, lotNo, o.purpose ?? 'in_process', decision, request]);
  const rid = `00000000-0000-0000-9999-${String(n).padStart(12, '0')}`;
  await t.owner.unsafe(`insert into ${L}.result_v1 (result_id, coa_id, coa_number, lot_number, test_key, test_name, unit, analysis_number, decision, decided_at, reported, request_id, individual_values, figure)
    values ($1, $2, $3, $4, 'cu', $5, $6, 'LA26009', $7, now(), $8, $9, $10::numeric[], $11)`,
  [rid, id, decision === 'APPROVED' ? number : null, lotNo, o.test ?? 'Uniformity', o.unit ?? '%', decision, o.reported ?? null, request, o.values ? `{${o.values.join(',')}}` : null, o.figure ?? null]);
  return { number, resultId: rid };
}
type IpPicks = { link: string; request: string; results: { resultId: string; coaNumber: string; individual: string[] | null; figure: string | null; shown: string }[] };
const ipPicks = async (id: number, key: string) => (await as('asha', 'GET', `/api/batches/${id}/lims?request=${key}&units=${encodeURIComponent(encodeURIComponent('%'))}`)).json() as IpPicks;
const recordAt = (id: number, key: string, values: object) => as('asha', 'POST', `/api/batches/${id}/steps/${key}/record`, { values });
type Row = { request_id: string; batch_no: string; product_code: string; stage_title: string; step_key: string; step_title: string; tests: object[]; status: string };
const requests = async (batchNo: string) => (await t.owner.unsafe(`select request_id, batch_no, product_code, stage_title, step_key, step_title, tests, status
  from ${t.schema}_report.lab_request_v1 where batch_no = $1 order by request_id`, [batchNo])) as unknown as Row[];
const cuStep = (o: object = {}) => ({ block: { id: 'content-uniformity', version: 1 }, checker: true, settings: { coating: 'uncoated' }, ...o });
const buStep = { block: { id: 'blend-uniformity', version: 1 }, checker: true,
  settings: { meanLimit: { low: '90.0', high: '110.0', unit: '%' }, rsdLimit: { high: '5.0', unit: '%' }, individualLimit: { low: '75.0', high: '125.0', unit: '%' } } };

describe('the lab request a step opens (report.lab_request_v1)', () => {
  it('TI-14 lab_request_v1 has the columns agreed with QLIMS (the same in every TrueBatch edition)', async () => {
    const cols = await t.owner<{ c: string }[]>`select column_name || ' ' || data_type as c from information_schema.columns
      where table_schema = ${`${t.schema}_report`} and table_name = 'lab_request_v1' order by ordinal_position`;
    expect(cols.map((r) => r.c)).toEqual(['request_id text', 'batch_no text', 'product_code text', 'stage_title text', 'step_key text', 'step_title text', 'tests jsonb',
      'requested_at timestamp with time zone', 'status text', 'read_at timestamp with time zone', 'data_as_of timestamp with time zone']);
  });

  it('TI-14 a step with in-process tests opens its request when it starts; it is done once its result is picked', async () => {
    const b = await issue([cuStep(), {}]);
    expect(await requests(b.batchNo)).toEqual([]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/start`, {});
    expect(await requests(b.batchNo)).toEqual([{ request_id: `${b.batchNo}/0.1.0.1`, batch_no: b.batchNo, product_code: 'P', stage_title: 'Stage 0', step_key: '0.1.0.1',
      step_title: 'Content uniformity sampling', status: 'open', tests: [{ code: 'content-uniformity', name: 'results',
        label: 'Content of 10 tablets (% of label claim), then content of 20 more tablets (% of label claim)', unit: '%', individual: 30, stages: [10, 20] }] }]);
    const { resultId } = await inProcess(b.batchNo, `${b.batchNo}/0.1.0.1`, { values: L1_PASS, reported: av(L1_PASS), figure: 'AV' });
    expect((await recordAt(b.id, '0.1.0.1', { results: { lims: resultId } })).statusCode).toBe(200);
    // Round 43: done once its result is picked (a later round may pick it too), not when the step is signed.
    expect((await requests(b.batchNo)).map((r) => r.status)).toEqual(['done']);
    const s = (await stepOf(b.id, '0.1.0.1')) as StepJson & { contentHash: string };
    const done = await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/done`, { proof: proofFor('asha'), contentHash: s.contentHash });
    expect(done.statusCode, done.body).toBe(200);
    expect((await requests(b.batchNo)).map((r) => r.status)).toEqual(['done']);
    // The next step (no in-process test) opens none.
    await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.1.1/start`, {});
    expect((await requests(b.batchNo)).map((r) => r.request_id)).toEqual([`${b.batchNo}/0.1.0.1`]);
  });

  it('TI-14 a request is cancelled when its step is set not applicable, or the batch is terminated, before it was signed', async () => {
    const b = await issue([cuStep({ flow: { kind: 'optional-with-reason' } }), buStep]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/start`, {});
    const s = (await stepOf(b.id, '0.1.0.1')) as StepJson & { contentHash: string };
    const na = await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/not-applicable`, { proof: proofFor('asha'), contentHash: s.contentHash, reason: 'Not needed for this batch size' });
    expect(na.statusCode, na.body).toBe(200);
    expect((await requests(b.batchNo)).map((r) => [r.request_id, r.status])).toEqual([[`${b.batchNo}/0.1.0.1`, 'cancelled']]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.1.1/start`, {});
    expect((await requests(b.batchNo)).map((r) => [r.step_title, r.status])).toEqual([['Content uniformity sampling', 'cancelled'], ['Blend uniformity sampling', 'open']]);
    // QA terminates the batch (its signed rejection, as the route writes it).
    await t.owner`insert into batch_events (batch_id, kind, payload, person_id) values (${b.id}, 'rejected', '{"terminated": true}', (select id from users where username = 'asha'))`;
    expect((await requests(b.batchNo)).map((r) => r.status)).toEqual(['cancelled', 'cancelled']);
  });
});

describe('an in-process result picked from QLIMS: blend uniformity', () => {
  let b: { id: number; batchNo: string };
  let other: { id: number; batchNo: string };
  let good = { number: '', resultId: '' };
  const key = '0.1.0.1';
  const BU = ['98.0', '101.0', '99.5', '100.5', '97.5', '102.0', '99.0', '100.0', '101.5', '98.5'];
  beforeAll(async () => {
    t.master.equipment_.push({ itemId: 'eq-bl', code: 'BL-01', name: 'Blender', version: 1, active: true, kind: 'equipment', type: 'bin blender', room: 'DSP-01' });
    b = await issue([buStep, buStep]);
    other = await issue([buStep]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
    const req = `${b.batchNo}/${key}`;
    good = await inProcess(b.batchNo, req, { values: BU, reported: mean(BU), figure: 'mean' });
    await inProcess(b.batchNo, `${b.batchNo}/0.1.1.1`, { values: BU, reported: mean(BU), figure: 'mean' });          // another step of this batch
    await inProcess(other.batchNo, `${other.batchNo}/${key}`, { values: BU, reported: mean(BU), figure: 'mean' });    // another batch
    await inProcess(b.batchNo, null, { values: BU, reported: mean(BU), figure: 'mean', purpose: 'release' });         // a release sample
    await inProcess(b.batchNo, req, { values: BU, reported: mean(BU), figure: 'mean', decision: 'REJECTED' });         // not approved
    await inProcess(b.batchNo, req, { values: BU, reported: '250.0', figure: 'mean', unit: 'mg' });                    // another unit
    await inProcess(b.batchNo, req, { values: BU.slice(0, 9), reported: mean(BU.slice(0, 9)), figure: 'mean' });      // 9 values
  });

  it('TI-14 only the approved in-process reports of THIS step\'s request in % are offered', async () => {
    const p = await ipPicks(b.id, key);
    expect(p.link).toBe('ok');
    expect(p.request).toBe(`${b.batchNo}/${key}`);
    expect(p.results.map((r) => [r.coaNumber, r.individual?.length])).toEqual([[good.number, 10], [expect.stringMatching(/^IPR26/), 9]]);
    expect(p.results[0]!.individual).toEqual(BU);
  });

  it('TI-14 a result of another step, another batch, a release sample, an unapproved report or another unit is refused', async () => {
    const ids = (await t.owner.unsafe(`select r.result_id::text as id from ${L}.result_v1 r join ${L}.coa_v1 c using (coa_id)
      where c.lot_number in ($2, $3) and r.test_key = 'cu' and r.result_id <> $1 and coalesce(array_length(r.individual_values, 1), 0) = 10`, [good.resultId, b.batchNo, other.batchNo])).map((x) => x.id as string);
    expect(ids).toHaveLength(5);
    for (const id of ids) {
      expect(await problems(recordAt(b.id, key, { results: { lims: id } }))).toEqual([`Content at 10 locations (% of label claim): that result is not a result in % of an approved in-process report of request of ${requestStep(`${b.batchNo}/${key}`)} (this step) in QLIMS.`]);
    }
  });

  it('TI-14 a result with 9 values for 10 locations is refused in plain words', async () => {
    const nine = (await ipPicks(b.id, key)).results.find((r) => r.individual?.length === 9)!;
    expect(await problems(recordAt(b.id, key, { results: { lims: nine.resultId } }))).toEqual([expect.stringMatching(/has 9 values in QLIMS; Content at 10 locations \(% of label claim\) takes exactly 10\. Values are never added or left out/)]);
  });

  it('TI-14 while QLIMS answers typing the results is refused; the pick fills the 10 locations in QLIMS\'s order and the block\'s calculations run on them', async () => {
    expect(await problems(recordAt(b.id, key, { results: BU }))).toEqual([`Content at 10 locations (% of label claim) comes from QLIMS: pick the result of in-process request of ${requestStep(`${b.batchNo}/${key}`)} once QC has approved it there.`]);
    expect((await recordAt(b.id, key, { results: { lims: good.resultId } })).statusCode).toBe(200);
    const s = (await stepOf(b.id, key)) as StepJson & { results: Record<string, { ok: boolean; value: string; shown: string }> };
    expect(s.values.results).toEqual(BU.map((value) => ({ value, unit: '%' })));
    expect(s.source.results).toEqual({ from: 'lims', asOf: null, ref: good.resultId, request: `${b.batchNo}/${key}`,
      shown: expect.stringMatching(new RegExp(`^QLIMS in-process report ${good.number}: Uniformity \\(request of ${requestStep(`${b.batchNo}/${key}`)!.replace(/\./g, '\\.')}, requested \\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z\\), 10 values, mean ${mean(BU).replace('.', '\\.')} % as reported, analysis LA26009$`)) });
    // The mean and RSD (T7) and each location (C3) as on typed values.
    const typed = await issue([buStep]);
    await as('asha', 'POST', `/api/batches/${typed.id}/steps/${key}/start`, {});
    await cut();
    try { expect((await recordAt(typed.id, key, { results: BU })).statusCode).toBe(200); } finally { await restore(); }
    const h = (await stepOf(typed.id, key)) as StepJson & { results: Record<string, unknown> };
    expect(s.results).toEqual(h.results);
    expect(s.results.meanContent).toMatchObject({ ok: true });
    expect(Number(s.results.meanContent!.value)).toBeCloseTo(Number(mean(BU)), 1);
    expect(h.source.results).toEqual({ from: 'hand', link: 'lims', state: 'down' });
  });

  it('TI-22 the batch record PDF shows the values from QLIMS with the report and request', async () => {
    const l = (await loadBatch(t.sql, b.id))!;
    const pdf = pdfJson(batchRecordDoc(await recordInput(t.sql, l, t.master), 'ASHA', new Date(), false));
    expect(pdf).toContain(`from QLIMS in-process report ${good.number}: Uniformity (request of ${requestStep(`${b.batchNo}/${key}`)}, requested `);
  });

  it('TI-14 QLIMS down: the 10 results are typed from the QC report (a second person checks them, QA sees them); a pick is refused', async () => {
    await cut();
    try {
      expect((await ipPicks(b.id, key)).link).toBe('down');
      expect(await problems(recordAt(b.id, key, { results: { lims: good.resultId } }))).toEqual(['QLIMS does not answer now: type Content at 10 locations (% of label claim) from the QC report.']);
      expect((await recordAt(b.id, key, { results: BU })).statusCode).toBe(200);
    } finally { await restore(); }
    const s = await stepOf(b.id, key);
    expect(s.source.results).toEqual({ from: 'hand', link: 'lims', state: 'down' });
    const review = (await as('asha', 'GET', `/api/batches/${b.id}/review`)).json() as { hand: { field: string; link: string }[] };
    expect(review.hand).toContainEqual(expect.objectContaining({ field: 'results', link: 'lims' }));
  });
});

describe('an in-process result picked from QLIMS: content uniformity in two stages', () => {
  const key = '0.1.0.1';
  type CuStep = StepJson & { results: Record<string, { ok: boolean; decision?: string; stageReached?: string; shown?: string }> };

  it('loop round 3 (B6): QLIMS reports the AV without a unit; the content uniformity result is offered and picked into the field in %', async () => {
    const b = await issue([cuStep()]);
    const req = `${b.batchNo}/${key}`;
    await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
    const before = (await (await as('asha', 'GET', `/api/batches/${b.id}/lims?request=${key}&units=%25`)).json()) as IpPicks & { approved: boolean };
    expect(before).toMatchObject({ approved: false, results: [] });
    const r = await inProcess(b.batchNo, req, { values: L1_PASS, reported: av(L1_PASS), figure: 'AV', unit: '' });
    // B7 too: a unit encoded once (%25) is "%" after the query is decoded; never "URI malformed".
    const once = await as('asha', 'GET', `/api/batches/${b.id}/lims?request=${key}&units=%25`);
    expect(once.statusCode).toBe(200);
    expect(((once.json()) as IpPicks & { approved: boolean })).toMatchObject({ approved: true, results: [expect.objectContaining({ resultId: r.resultId, figure: 'AV' })] });
    expect((await ipPicks(b.id, key)).results.map((x) => x.resultId)).toEqual([r.resultId]);
    expect((await recordAt(b.id, key, { results: { lims: r.resultId } })).statusCode).toBe(200);
    const s = (await stepOf(b.id, key)) as CuStep;
    expect(s.values.results).toEqual(L1_PASS.map((value) => ({ value, unit: '%' })));
    expect(s.results.acceptance).toMatchObject({ ok: true, decision: 'pass' });
  });

  it('loop round 3 (B6): an approved report with no result for the field says so (approved), not "not yet approved"', async () => {
    const b = await issue([cuStep()]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
    await inProcess(b.batchNo, `${b.batchNo}/${key}`, { reported: '2.1', unit: 'mg' });
    expect(((await as('asha', 'GET', `/api/batches/${b.id}/lims?request=${key}&units=%25`)).json())).toMatchObject({ approved: true, results: [] });
  });

  it('loop round 3 (B7): the release results read takes a unit encoded once or twice, never a 500', async () => {
    const b = await issue([cuStep()]);
    for (const q of ['%25', '%2525', '%25,mg', '%E0%A4%A']) expect((await as('asha', 'GET', `/api/batches/${b.id}/lims?units=${q}`)).statusCode).toBe(200);
  });

  it('TI-14 L1 fails ("test 20 more"); QLIMS keeps 30 values in the same result: the 20 more are values 11 to 30 and L2 is worked out', async () => {
    const b = await issue([cuStep()]);
    const req = `${b.batchNo}/${key}`;
    await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
    const r = await inProcess(b.batchNo, req, { values: L1_FAIL, reported: av(L1_FAIL), figure: 'AV', test: 'Content uniformity' });
    expect((await recordAt(b.id, key, { results: { lims: r.resultId } })).statusCode).toBe(200);
    let s = (await stepOf(b.id, key)) as CuStep;
    expect(s.results.acceptance).toMatchObject({ ok: true, decision: 'next stage' });
    expect(s.values.moreResults).toBeUndefined();
    // Before L2 is in LIMS the 10-value result does not fit the 20 more.
    expect(await problems(recordAt(b.id, key, { moreResults: { lims: r.resultId } }))).toEqual([expect.stringMatching(/has 10 values in QLIMS; Content of 20 more tablets \(% of label claim\) takes exactly 20 \(or 30 with the first 10/)]);
    // QC tests 20 more: the same result row now has all 30 values (L1's first) and the AV of the 30.
    const all = [...L1_FAIL, ...MORE];
    await t.owner.unsafe(`update ${L}.result_v1 set individual_values = $1::numeric[], reported = $2 where result_id = $3`, [`{${all.join(',')}}`, av(all), r.resultId]);
    expect((await recordAt(b.id, key, { moreResults: { lims: r.resultId } })).statusCode).toBe(200);
    s = (await stepOf(b.id, key)) as CuStep;
    expect(s.values.results).toEqual(L1_FAIL.map((value) => ({ value, unit: '%' })));
    expect(s.values.moreResults).toEqual(MORE.map((value) => ({ value, unit: '%' })));
    expect(s.source.moreResults).toMatchObject({ from: 'lims', shown: expect.stringContaining('30 values, acceptance value') });
    expect(s.results.acceptance).toMatchObject({ ok: true, decision: 'pass', stageReached: 2 });
    expect(s.results.acceptance!.shown).toMatch(/^L2: /);
  });

  it('TI-14 L2 refused when the first 10 of the 30 are not the 10 recorded for L1', async () => {
    const b = await issue([cuStep()]);
    const req = `${b.batchNo}/${key}`;
    await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
    const r = await inProcess(b.batchNo, req, { values: L1_FAIL, reported: av(L1_FAIL), figure: 'AV' });
    expect((await recordAt(b.id, key, { results: { lims: r.resultId } })).statusCode).toBe(200);
    const changed = ['86.0', ...L1_FAIL.slice(1), ...MORE];
    const r2 = await inProcess(b.batchNo, req, { values: changed, reported: av(changed), figure: 'AV' });
    expect(await problems(recordAt(b.id, key, { moreResults: { lims: r2.resultId } }))).toEqual([expect.stringMatching(/^The first 10 values of Uniformity of in-process report IPR26\d+ \(86\.0, /)]);
    expect((await stepOf(b.id, key)).values.moreResults).toBeUndefined();
  });

  it('TI-14 all 30 at once: one pick of the 30-value result fills L1 and L2; an AV that does not agree is refused naming both', async () => {
    const b = await issue([cuStep()]);
    const req = `${b.batchNo}/${key}`;
    await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
    const all = [...L1_FAIL, ...MORE];
    const wrong = await inProcess(b.batchNo, req, { values: all, reported: '3.0', figure: 'AV' });
    expect(await problems(recordAt(b.id, key, { results: { lims: wrong.resultId } }))).toEqual([`QLIMS reports the acceptance value of Uniformity of in-process report ${wrong.number} as 3.0; TrueBatch works it out from the same 30 values as ${av(all)}: ask QC to check the result in QLIMS.`]);
    const r = await inProcess(b.batchNo, req, { values: all, reported: av(all), figure: 'AV' });
    expect((await recordAt(b.id, key, { results: { lims: r.resultId } })).statusCode).toBe(200);
    const s = (await stepOf(b.id, key)) as CuStep;
    expect([(s.values.results as object[]).length, (s.values.moreResults as object[]).length]).toEqual([10, 20]);
    expect(s.results.acceptance).toMatchObject({ ok: true, decision: 'pass', stageReached: 2 });
  });
});

// ---- TrueBatch Injectables: the in-process bulk test (QA hold), each result one figure from the QC lab.

describe('the in-process bulk test: one figure per test, picked from QLIMS', () => {
  const bt = findBlock({ id: 'bulk-test', version: 1 })!;
  const ph = bt.fields.find((f) => f.name === 'ph')!;
  const assay = bt.fields.find((f) => f.name === 'assay')!;
  const one = (o: Partial<QcResult> = {}): QcResult => ({ resultId: 'r', coaId: 'c', coaNumber: 'IPR2600001', testName: 'pH', reported: '6.8', unit: null, limitText: '6.5 - 7.5',
    analysisNumber: 'LA26010', outsideLab: null, requestId: 'TI260001/0.1.0.1', individual: null, figure: 'result', ...o });

  it('TI-14 the bulk test\'s six results are in-process lab tests of one figure each (no figure named, no count)', () => {
    expect(bt.fields.filter((f) => f.qc === 'in_process').map((f) => [f.name, f.count, f.figure])).toEqual([
      ['ph', undefined, undefined], ['density', undefined, undefined], ['assay', undefined, undefined],
      ['osmolality', undefined, undefined], ['oxygen', undefined, undefined], ['solvent', undefined, undefined]]);
    expect(bt.fields.find((f) => f.name === 'reference')!.qc).toBeUndefined();
    expect(blockProblems(bt)).toEqual([]);
  });

  it('TI-14 a single figure takes QLIMS\'s reported result (pH with no unit in QLIMS is pH); a list or a mean is not one result', () => {
    expect(inProcessFit(one(), ph, 'pH', bt.fields)).toEqual({ take: { ph: '6.8' } });
    expect(inProcessFit(one({ figure: null }), ph, 'pH', bt.fields)).toEqual({ take: { ph: '6.8' } });
    expect(inProcessFit(one({ testName: 'Assay', unit: '%', reported: '99.6' }), assay, '%', bt.fields)).toEqual({ take: { assay: '99.6' } });
    expect(inProcessFit(one({ unit: 'mg' }), ph, 'pH', bt.fields)).toEqual({ error: 'pH of in-process report IPR2600001 is in mg, not in pH.' });
    expect(inProcessFit(one({ individual: ['6.8', '6.9', '6.7'] }), ph, 'pH', bt.fields)).toEqual({ error: 'pH of in-process report IPR2600001 is a list of 3 values: pH takes one result.' });
    expect(inProcessFit(one({ figure: 'mean' }), ph, 'pH', bt.fields)).toEqual({ error: 'pH of in-process report IPR2600001 reports the mean, not one result: it is not pH.' });
    expect(inProcessFit(one({ reported: 'complies' }), ph, 'pH', bt.fields)).toEqual({ error: 'pH of in-process report IPR2600001 has no reported figure in QLIMS.' });
  });
});

describe('the in-process bulk test on a batch', () => {
  const key = '0.1.0.1';
  const btStep = { block: { id: 'bulk-test', version: 1 }, checker: true, settings: { phLimit: { low: '6.5', high: '7.5', unit: 'pH' }, assayLimit: { low: '95.0', high: '105.0', unit: '%' } } };
  let b: { id: number; batchNo: string };
  let phR = { number: '', resultId: '' };
  let assayR = { number: '', resultId: '' };
  beforeAll(async () => {
    b = await issue([btStep]);
    await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
    const req = `${b.batchNo}/${key}`;
    phR = await inProcess(b.batchNo, req, { reported: '6.9', figure: 'result', unit: '', test: 'pH' });
    assayR = await inProcess(b.batchNo, req, { reported: '99.6', figure: 'result', test: 'Assay' });
  });

  // Loop round 1 (30 Nov 2026, TI260025): only the tests the master limits (pH and assay), not all six of the block.
  it('TI-14 the bulk test opens its lab request with the tests the master limits, each one figure', async () => {
    expect(await requests(b.batchNo)).toEqual([{ request_id: `${b.batchNo}/${key}`, batch_no: b.batchNo, product_code: 'P', stage_title: 'Stage 0', step_key: key,
      step_title: 'In-process bulk test (hold)', status: 'open', tests: [
        { code: 'bulk-test.ph', name: 'ph', label: 'pH', unit: 'pH', individual: null },
        { code: 'bulk-test.assay', name: 'assay', label: 'Assay (% of target)', unit: '%', individual: null }] }]);
  });

  it('TI-14 while QLIMS answers pH and assay are picked (typing refused); the limit checks run on the picked figures', async () => {
    expect(await problems(recordAt(b.id, key, { ph: '6.9' }))).toEqual([`pH comes from QLIMS: pick the result of in-process request of ${requestStep(`${b.batchNo}/${key}`)} once QC has approved it there.`]);
    expect(await problems(recordAt(b.id, key, { ph: { lims: assayR.resultId } }))).toEqual([`pH: that result is not a result in pH of an approved in-process report of request of ${requestStep(`${b.batchNo}/${key}`)} (this step) in QLIMS.`]);
    expect((await recordAt(b.id, key, { ph: { lims: phR.resultId }, assay: { lims: assayR.resultId } })).statusCode).toBe(200);
    const s = (await stepOf(b.id, key)) as StepJson & { results: Record<string, { ok: boolean; pass?: boolean }> };
    expect([s.values.ph, s.values.assay]).toEqual([{ value: '6.9', unit: 'pH' }, { value: '99.6', unit: '%' }]);
    // Round 43: the source keeps the result and its request, and says when the request opened.
    expect(s.source.ph).toEqual({ from: 'lims', asOf: null, ref: phR.resultId, request: `${b.batchNo}/${key}`,
      shown: expect.stringMatching(new RegExp(`^QLIMS in-process report ${phR.number}: pH \\(request of ${requestStep(`${b.batchNo}/${key}`)}, requested 2026-[^)]+\\), 6\\.9 as reported, analysis LA26009$`)) });
    expect(s.results.phCheck).toMatchObject({ ok: true });
    expect(s.results.assayCheck).toMatchObject({ ok: true });
  });

  it('TI-14 QLIMS down: the bulk test results are typed from the QC report and marked typed by hand', async () => {
    await cut();
    try { expect((await recordAt(b.id, key, { density: '1.012' })).statusCode).toBe(200); } finally { await restore(); }
    expect((await stepOf(b.id, key)).source.density).toEqual({ from: 'hand', link: 'lims', state: 'down' });
  });
});

// Round 43 (found by the API edition's periodic reactions): a step with rounds takes an earlier round's sample, each
// result filling one round; lab_request_v1 follows the picks, and the round that ends the rounds closes the rest.
describe('round 43: an in-process result of an earlier round of the same step', () => {
  const FAIL30 = [...L1_FAIL, ...L1_FAIL, ...L1_FAIL];
  let b: { id: number; batchNo: string };
  let first = { number: '', resultId: '' };
  let third = { number: '', resultId: '' };
  const done = async (key: string) => as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/done`, { proof: proofFor('asha'), contentHash: ((await stepOf(b.id, key)) as StepJson & { contentHash: string }).contentHash });
  beforeAll(async () => {
    b = await issue([cuStep({ checker: false, flow: { kind: 'repeat-until', maxRounds: 3, stop: 'acceptance' } })]);
    // Round 1 is sampled; its result is not back yet, so round 1 is signed with results typed from the QC report while
    // LIMS is down (they fail: the rounds go on).
    expect((await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/start`, {})).statusCode).toBe(200);
    await cut();
    try { expect((await recordAt(b.id, '0.1.0.1', { results: FAIL30.slice(0, 10), moreResults: FAIL30.slice(10) })).statusCode).toBe(200); } finally { await restore(); }
    const d1 = await done('0.1.0.1');
    expect(d1.statusCode, d1.body).toBe(200);
    expect((await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.2/start`, {})).statusCode).toBe(200);
    first = await inProcess(b.batchNo, `${b.batchNo}/0.1.0.1`, { values: FAIL30, reported: av(FAIL30), figure: 'AV' });
  });

  it('round 2 is offered round 1\'s sample and picks it; the record says it was sampled in round 1 and when', async () => {
    const p = await ipPicks(b.id, '0.1.0.2');
    expect(p.request).toBe(`${b.batchNo}/0.1.0.2`);
    expect(p.results.map((r) => [r.coaNumber, (r as { requestId?: string }).requestId])).toEqual([[first.number, `${b.batchNo}/0.1.0.1`]]);
    expect(p.results[0]!.shown).toMatch(/sampled in round 1 at \d{4}-/);
    expect((await recordAt(b.id, '0.1.0.2', { results: { lims: first.resultId } })).statusCode).toBe(200);
    const s = await stepOf(b.id, '0.1.0.2');
    expect((s.values.moreResults as unknown[]).length).toBe(20);
    expect(s.source.results).toMatchObject({ from: 'lims', ref: first.resultId, request: `${b.batchNo}/0.1.0.1`,
      shown: expect.stringMatching(new RegExp(`\\(request of step 1\\.1, sampled in round 1 at .+\\), 30 values`)) });
    expect((await requests(b.batchNo)).map((r) => [r.step_key, r.status])).toEqual([['0.1.0.1', 'done'], ['0.1.0.2', 'open']]);
    const d2 = await done('0.1.0.2');
    expect(d2.statusCode, d2.body).toBe(200);
  });

  it('a later round never takes the same result again; an earlier round never takes a later round\'s sample', async () => {
    third = await inProcess(b.batchNo, `${b.batchNo}/0.1.0.3`, { values: L1_PASS, reported: av(L1_PASS), figure: 'AV' });
    // Round 2 is offered only the result it picked itself, never round 3's sample: a later round's sample never fills an earlier round.
    expect((await ipPicks(b.id, '0.1.0.2')).results.map((r) => r.coaNumber)).toEqual([first.number]);
    expect((await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.3/start`, {})).statusCode).toBe(200);
    expect((await ipPicks(b.id, '0.1.0.3')).results.map((r) => r.coaNumber)).toEqual([third.number]);
    expect(await problems(recordAt(b.id, '0.1.0.3', { results: { lims: first.resultId } })))
      .toEqual([`Content of 10 tablets (% of label claim): in-process report ${first.number} (request of step 1.1) was used in another round of this step: one result fills one round.`]);
  });

  it('the round that ends the rounds closes the requests no round picked (cancelled); the picked ones stay done', async () => {
    expect((await recordAt(b.id, '0.1.0.3', { results: { lims: third.resultId } })).statusCode).toBe(200);
    expect((await requests(b.batchNo)).map((r) => r.status)).toEqual(['done', 'open', 'done']);
    const d3 = await done('0.1.0.3');
    expect(d3.statusCode, d3.body).toBe(200);
    expect((await requests(b.batchNo)).map((r) => [r.step_key, r.status])).toEqual([['0.1.0.1', 'done'], ['0.1.0.2', 'cancelled'], ['0.1.0.3', 'done']]);
  });

  it('a request still open when production approves the batch record is cancelled (nothing more is sampled)', async () => {
    const c = await issue([cuStep()]);
    await as('asha', 'POST', `/api/batches/${c.id}/steps/0.1.0.1/start`, {});
    expect((await requests(c.batchNo)).map((r) => r.status)).toEqual(['open']);
    await t.owner`insert into batch_events (batch_id, kind, payload, person_id) values (${c.id}, 'production_approved', '{}', (select id from users where username = 'asha'))`;
    expect((await requests(c.batchNo)).map((r) => r.status)).toEqual(['cancelled']);
  });
});

// Round 43 (found by the Injectables edition): a step started before round 42 opened no lab request, so no pick could
// ever come: its in-process fields are typed by hand, marked so, checked by a second person and listed for QA.
describe('round 43: a step started before QLIMS in-process requests', () => {
  let b: { id: number; batchNo: string };
  const key = '0.1.0.1';
  beforeAll(async () => {
    b = await issue([cuStep({ checker: false })]);
    // Started as before round 42: a "started" event without a lab request.
    await t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id)
      values (${b.id}, 0, 1, 0, 1, 'started', ${t.owner.json({ where: 'Stage 0' })}, (select id from users where username = 'asha'))`;
  });

  it('it has no lab request; while QLIMS answers its results are typed, marked "started before QLIMS in-process requests"; a pick is refused', async () => {
    expect(await requests(b.batchNo)).toEqual([]);
    const p = (await ipPicks(b.id, key)) as IpPicks & { noRequest?: boolean };
    expect([p.link, p.noRequest, p.results]).toEqual(['ok', true, []]);
    const r = await inProcess(b.batchNo, `${b.batchNo}/${key}`, { values: L1_PASS, reported: av(L1_PASS), figure: 'AV' });
    expect(await problems(recordAt(b.id, key, { results: { lims: r.resultId } })))
      .toEqual(['Content of 10 tablets (% of label claim): this step was started before QLIMS in-process requests: type it from the QC report.']);
    const typed = await recordAt(b.id, key, { results: L1_PASS });
    expect(typed.statusCode, typed.body).toBe(200);
    const s = await stepOf(b.id, key);
    expect(s.values.results).toEqual(L1_PASS.map((value) => ({ value, unit: '%' })));
    expect(s.source.results).toEqual({ from: 'hand', link: 'lims', state: 'no_request' });
  });

  it('a second person checks it (the master asks for no check), QA\'s review lists it and the PDF says why it was typed', async () => {
    const s = (await stepOf(b.id, key)) as StepJson & { contentHash: string; state: string };
    const d = await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/done`, { proof: proofFor('asha'), contentHash: s.contentHash });
    expect(d.statusCode, d.body).toBe(200);
    expect(((await stepOf(b.id, key)) as StepJson & { state: string }).state).toBe('done_awaiting_check');
    const review = (await as('asha', 'GET', `/api/batches/${b.id}/review`)).json() as { hand: { field: string; link: string; state: string }[] };
    expect(review.hand).toContainEqual(expect.objectContaining({ field: 'results', link: 'lims', state: 'no_request' }));
    const l = (await loadBatch(t.sql, b.id))!;
    expect(pdfJson(batchRecordDoc(await recordInput(t.sql, l, t.master), 'ASHA', new Date(), false))).toContain('BY HAND: started before QLIMS in-process requests');
  });

  it('a step with its own lab request is not one: typing is still refused while QLIMS answers', async () => {
    const c = await issue([cuStep()]);
    await as('asha', 'POST', `/api/batches/${c.id}/steps/${key}/start`, {});
    expect(await problems(recordAt(c.id, key, { results: L1_PASS })))
      .toEqual([`Content of 10 tablets (% of label claim) comes from QLIMS: pick the result of in-process request of ${requestStep(`${c.batchNo}/${key}`)} once QC has approved it there.`]);
  });
});

// Round 44 (found by the Injectables bulk test: assay, oxygen and solvent, all in %): LIMS's result_v1 names the
// TrueBatch field each in-process result answers (ipc_field, from its in-process specification). Such a result fills
// only that field; one that names none (an older LIMS) is still matched by its unit.
describe('round 44: a result fills only the field it answers (result_v1.ipc_field)', () => {
  const bulk: BlockField[] = [
    { name: 'assay', label: 'Assay (%)', kind: 'number', unit: '%', qc: 'in_process' },
    { name: 'oxygen', label: 'Dissolved oxygen (%)', kind: 'number', unit: '%', qc: 'in_process' },
  ] as BlockField[];
  const [assay, oxygen] = bulk as [BlockField, BlockField];
  const one = (test: string, reported: string, ipcField: string | null): QcResult => ({ resultId: test, coaId: 'c', coaNumber: 'IPR2600001', testName: test, reported, unit: '%',
    limitText: null, analysisNumber: null, outsideLab: null, requestId: 'TI260001/0.1.0.1', individual: null, figure: 'result', ipcField });

  it('TI-14 two fields in the same unit: each is offered and filled with its own result only', () => {
    const rs = [one('Assay', '99.6', 'assay'), one('Oxygen', '0.8', 'oxygen')];
    expect(rs.filter((r) => answersField(r, assay, bulk)).map((r) => r.testName)).toEqual(['Assay']);
    expect(rs.filter((r) => answersField(r, oxygen, bulk)).map((r) => r.testName)).toEqual(['Oxygen']);
    expect(inProcessFit(rs[0]!, assay, '%', bulk)).toEqual({ take: { assay: '99.6' } });
    expect(inProcessFit(rs[1]!, oxygen, '%', bulk)).toEqual({ take: { oxygen: '0.8' } });
  });

  it('TI-14 a result picked into another field is refused, naming the field it answers', () => {
    expect(inProcessFit(one('Oxygen', '0.8', 'oxygen'), assay, '%', bulk)).toEqual({ error: 'Oxygen of report IPR2600001 answers Dissolved oxygen (%), not Assay (%).' });
    expect(fieldRefusal(one('Water', '0.5', 'water'), assay, bulk)).toBe('Water of report IPR2600001 answers water, not Assay (%).');
  });

  it('TI-14 a result that names no field (an older QLIMS) is matched by its unit, as before', () => {
    expect(answersField(one('Assay', '99.6', null), oxygen, bulk)).toBe(true);
    expect(answersField({ individual: null }, assay, bulk)).toBe(true);
    expect(inProcessFit(one('Assay', '99.6', null), oxygen, '%', bulk)).toEqual({ take: { oxygen: '99.6' } });
  });

  it('TI-14 a staged list is one test in QLIMS: a result with both stages\' values fills either stage; one stage\'s values only their own', () => {
    const cu = findBlock({ id: 'content-uniformity', version: 1 })!;
    const [l1, l2] = [cu.fields.find((f) => f.name === 'results')!, cu.fields.find((f) => f.name === 'moreResults')!];
    const all = [...L1_FAIL, ...MORE];
    expect(answersField({ ipcField: 'results', individual: all }, l2, cu.fields)).toBe(true);
    expect(answersField({ ipcField: 'moreResults', individual: all }, l1, cu.fields)).toBe(true);
    expect(answersField({ ipcField: 'moreResults', individual: L1_PASS }, l1, cu.fields)).toBe(false);
    expect(answersField({ ipcField: 'results', individual: MORE }, l2, cu.fields)).toBe(false);
  });

  describe('on the server', () => {
    const key = '0.1.0.1';
    const name = (resultId: string, field: string | null) => t.owner.unsafe(`update ${L}.result_v1 set ipc_field = $1 where result_id = $2`, [field, resultId]);
    // LIMS appends ipc_field at the end of result_v1 (the tests above read a LIMS without it).
    beforeAll(async () => { await t.owner.unsafe(`alter table ${L}.result_v1 add column ipc_field text`); });

    it('TI-14 the 20 more tablets\' result is never picked as the first 10; each stage\'s own result is', async () => {
      const b = await issue([cuStep()]);
      const req = `${b.batchNo}/${key}`;
      await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
      const l1 = await inProcess(b.batchNo, req, { values: L1_PASS, reported: av(L1_PASS), figure: 'AV', test: 'Content uniformity' });
      const l2 = await inProcess(b.batchNo, req, { values: L1_PASS, reported: av(L1_PASS), figure: 'AV', test: 'Content uniformity L2' });
      await name(l1.resultId, 'results');
      await name(l2.resultId, 'moreResults');
      const p = (await (await as('asha', 'GET', `/api/batches/${b.id}/lims?request=${key}&units=${encodeURIComponent(encodeURIComponent('%'))}`)).json()) as { results: { resultId: string; ipcField: string | null }[] };
      expect(p.results.map((r) => [r.resultId, r.ipcField]).sort()).toEqual([[l1.resultId, 'results'], [l2.resultId, 'moreResults']].sort());
      expect(await problems(recordAt(b.id, key, { results: { lims: l2.resultId } })))
        .toEqual([`Content uniformity L2 of report ${l2.number} answers Content of 20 more tablets (% of label claim), not Content of 10 tablets (% of label claim).`]);
      expect((await stepOf(b.id, key)).values.results).toBeUndefined();
      expect((await recordAt(b.id, key, { results: { lims: l1.resultId } })).statusCode).toBe(200);
      expect((await stepOf(b.id, key)).values.results).toEqual(L1_PASS.map((value) => ({ value, unit: '%' })));
    });

    it('TI-14 L2 from the 30-value result that names the first stage (one test in QLIMS)', async () => {
      const b = await issue([cuStep()]);
      const req = `${b.batchNo}/${key}`;
      await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
      const r = await inProcess(b.batchNo, req, { values: L1_FAIL, reported: av(L1_FAIL), figure: 'AV' });
      await name(r.resultId, 'results');
      expect((await recordAt(b.id, key, { results: { lims: r.resultId } })).statusCode).toBe(200);
      const all = [...L1_FAIL, ...MORE];
      await t.owner.unsafe(`update ${L}.result_v1 set individual_values = $1::numeric[], reported = $2 where result_id = $3`, [`{${all.join(',')}}`, av(all), r.resultId]);
      expect((await recordAt(b.id, key, { moreResults: { lims: r.resultId } })).statusCode).toBe(200);
      expect((await stepOf(b.id, key)).values.moreResults).toEqual(MORE.map((value) => ({ value, unit: '%' })));
    });

    it('TI-14 a release CoA result that names another field is refused; one naming this field, or none, is picked', async () => {
      const b = await issue([qcAssay]);
      await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
      const no = await decided(b.batchNo, { results: [['Assay', '99.4', '%']] });
      const [r] = (await picks(b.id, '?unit=%25')).results;
      await name(r!.resultId, 'water');
      expect(await problems(record(b.id, { assay: { lims: r!.resultId } }))).toEqual([`Assay of report ${no} answers water, not Assay (% of label claim, QC report).`]);
      await name(r!.resultId, 'assay');
      expect((await record(b.id, { assay: { lims: r!.resultId } })).statusCode).toBe(200);
      await name(r!.resultId, null);
      expect((await record(b.id, { assay: { lims: r!.resultId } })).statusCode).toBe(200);
      expect((await stepOf(b.id, key)).values.assay).toEqual({ value: '99.4', unit: '%' });
    });

    it('TI-14 the injectables bulk test: a result QLIMS names for another field is not offered to this one and is refused', async () => {
      const btStep = { block: { id: 'bulk-test', version: 1 }, checker: true, settings: { assayLimit: { low: '95.0', high: '105.0', unit: '%' } } };
      const b = await issue([btStep]);
      await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
      const req = `${b.batchNo}/${key}`;
      const assayR = await inProcess(b.batchNo, req, { reported: '99.6', figure: 'result', test: 'Assay' });
      const other = await inProcess(b.batchNo, req, { reported: '0.04', figure: 'result', test: 'Residual solvent (as % w/w)' });
      await name(assayR.resultId, 'assay');
      await name(other.resultId, 'solvent');
      const offered = ((await as('asha', 'GET', `/api/batches/${b.id}/lims?request=${key}&units=${encodeURIComponent(encodeURIComponent('%'))}`)).json() as { results: { resultId: string; ipcField: string | null }[] }).results;
      expect(offered.map((r) => [r.resultId, r.ipcField]).sort()).toEqual([[assayR.resultId, 'assay'], [other.resultId, 'solvent']].sort());
      expect(await problems(recordAt(b.id, key, { assay: { lims: other.resultId } }))).toEqual([`Residual solvent (as % w/w) of report ${other.number} answers Residual solvent, not Assay (% of target).`]);
      expect((await recordAt(b.id, key, { assay: { lims: assayR.resultId } })).statusCode).toBe(200);
      expect((await stepOf(b.id, key)).values.assay).toEqual({ value: '99.6', unit: '%' });
    });
  });
});

// Round 45 (agreed with LIMS: its in-process specification is per PRODUCT): each test of a lab request has a code unique
// within the master ('<block id>.<field name>', content uniformity 'content-uniformity', '@<n>' for a block in the
// master more than once), and LIMS's result_v1 names it back (ipc_code): such a result fills only the field of that code.
describe('round 45: in-process test codes unique within the product (lab_request_v1 tests[].code, result_v1.ipc_code)', () => {
  const cu = findBlock({ id: 'content-uniformity', version: 1 })!;
  const bu = findBlock({ id: 'blend-uniformity', version: 1 })!;
  // Injectables: no uniformity-by-weight; the in-process bulk test (six one-figure tests) is the step with several codes.
  const bulk = { block: { id: 'bulk-test', version: 1 }, checker: true, settings: { assayLimit: { low: '95.0', high: '105.0', unit: '%' } } };
  const [l1, l2] = [cu.fields.find((f) => f.name === 'results')!, cu.fields.find((f) => f.name === 'moreResults')!];
  const loc = bu.fields.find((f) => f.name === 'results')!;
  // Blend uniformity after pre-blend (stage 0) and after lubrication (stage 1), then content uniformity and the assay.
  const doc = small([{ steps: [buStep, {}] }, { steps: [{}, buStep, cuStep(), bulk] }]);
  const codesAt = (stage: number, step: number) => ipcCodes(doc, stage, step, findBlock(doc.stages[stage]!.steps[step]!.block)!.fields);
  const res = (o: Partial<QcResult>): QcResult => ({ resultId: 'r', coaId: 'c', coaNumber: 'IPR2600001', testName: 'Content uniformity', reported: null, unit: '%', limitText: null,
    analysisNumber: null, outsideLab: null, requestId: 'TI260001/1.1.2.1', individual: null, figure: 'AV', ipcField: null, ipcCode: null, ...o });

  it('TI-14 each in-process test has a code unique within the master; a repeated block adds @n by its order in the master', () => {
    expect(codesAt(0, 0)).toEqual({ results: 'blend-uniformity.results@1' });
    expect(codesAt(1, 1)).toEqual({ results: 'blend-uniformity.results@2' });
    expect(codesAt(1, 2)).toEqual({ results: 'content-uniformity', moreResults: 'content-uniformity' });
    expect(codesAt(1, 3)).toEqual({ ph: 'bulk-test.ph', density: 'bulk-test.density', assay: 'bulk-test.assay', osmolality: 'bulk-test.osmolality', oxygen: 'bulk-test.oxygen', solvent: 'bulk-test.solvent' });
    expect(codesAt(0, 1)).toEqual({});
    const all = doc.stages.flatMap((s, si) => s.steps.flatMap((_, ti) => [...new Set(Object.values(codesAt(si, ti)))]));
    expect(all).toHaveLength(9);
    expect(new Set(all).size).toBe(all.length);
    // Not repeated: no @n.
    const once = small([{ steps: [buStep] }]);
    expect(ipcCodes(once, 0, 0, bu.fields)).toEqual({ results: 'blend-uniformity.results' });
  });

  it('TI-14 content uniformity is ONE test of the request: name results, 30 values in stages of 10 and 20', () => {
    expect(labTests(cu.fields, (f) => f.unit ?? '', codesAt(1, 2))).toEqual([{ code: 'content-uniformity', name: 'results',
      label: 'Content of 10 tablets (% of label claim), then content of 20 more tablets (% of label claim)', unit: '%', individual: 30, stages: [10, 20] }]);
    expect(labTests(bu.fields, (f) => f.unit ?? '', codesAt(1, 1))).toEqual([{ code: 'blend-uniformity.results@2', name: 'results', label: loc.label, unit: '%', individual: 10 }]);
  });

  it('TI-14 the master check says a repeated in-process block must be mapped in QLIMS for each occurrence (info, not blocking)', () => {
    const info = masterChecks(doc).filter((p) => p.level === 'info');
    expect(info.map((p) => [p.path, p.message])).toEqual([
      ['stages[0].steps[0]', 'Blend uniformity sampling is in this master 2 times: this step is occurrence 1 (in-process test: Content at 10 locations (% of label claim)). The QLIMS specification must map each occurrence.'],
      ['stages[1].steps[1]', 'Blend uniformity sampling is in this master 2 times: this step is occurrence 2 (in-process test: Content at 10 locations (% of label claim)). The QLIMS specification must map each occurrence.'],
    ]);
    expect(masterChecks(small([{ steps: [buStep, cuStep()] }])).filter((p) => p.level === 'info')).toEqual([]);
  });

  it('TI-14 a result that names its test\'s code (ipc_code) fills only the field of that code; another code is refused', () => {
    const at2 = codesAt(1, 1);
    const BU = L1_PASS;
    expect(answersField(res({ ipcCode: 'blend-uniformity.results@2', individual: BU }), loc, bu.fields, at2)).toBe(true);
    expect(answersField(res({ ipcCode: 'blend-uniformity.results@1', individual: BU }), loc, bu.fields, at2)).toBe(false);
    // The code wins over ipc_field: a result of the first occurrence is refused in the second even when it names the field.
    expect(inProcessFit(res({ testName: 'Blend uniformity', ipcCode: 'blend-uniformity.results@1', ipcField: 'results', individual: BU, figure: 'mean', reported: mean(BU) }), loc, '%', bu.fields, {}, undefined, at2))
      .toEqual({ error: 'Blend uniformity of report IPR2600001 answers in-process test blend-uniformity.results@1, not Content at 10 locations (% of label claim).' });
    expect(inProcessFit(res({ ipcCode: 'blend-uniformity.results@2', individual: BU, figure: 'mean', reported: mean(BU) }), loc, '%', bu.fields, {}, undefined, at2)).toEqual({ take: { results: BU } });
    // Two tests in one unit: the assay's code never fills content uniformity.
    expect(answersField(res({ ipcCode: 'bulk-test.assay', individual: L1_PASS }), l1, cu.fields, codesAt(1, 2))).toBe(false);
  });

  it('TI-14 content uniformity by its one code: 30 values fill L1 and L2, 10 values fill L1 (not L2 alone)', () => {
    const codes = codesAt(1, 2);
    const all = [...L1_FAIL, ...MORE];
    const r30 = res({ ipcCode: 'content-uniformity', individual: all, reported: av(all) });
    const r10 = res({ ipcCode: 'content-uniformity', individual: L1_PASS, reported: av(L1_PASS) });
    expect(answersField(r30, l1, cu.fields, codes) && answersField(r30, l2, cu.fields, codes)).toBe(true);
    expect(inProcessFit(r30, l1, '%', cu.fields, {}, 'uncoated', codes)).toEqual({ take: { results: L1_FAIL, moreResults: MORE } });
    expect(inProcessFit(r10, l1, '%', cu.fields, {}, 'uncoated', codes)).toEqual({ take: { results: L1_PASS } });
    expect(inProcessFit(r10, l2, '%', cu.fields, {}, 'uncoated', codes)).toMatchObject({ error: expect.stringContaining('has 10 values in QLIMS; Content of 20 more tablets') });
  });

  it('TI-14 a result without ipc_code (an older QLIMS) keeps the round 44 rule: ipc_field, else the unit', () => {
    const codes = codesAt(1, 2);
    expect(answersField(res({ ipcField: 'moreResults', individual: L1_PASS }), l1, cu.fields, codes)).toBe(false);
    expect(answersField(res({ ipcField: 'results', individual: L1_PASS }), l1, cu.fields, codes)).toBe(true);
    expect(answersField(res({ individual: L1_PASS }), l2, cu.fields, codes)).toBe(true);
    expect(answersField(res({ ipcCode: '', ipcField: 'results', individual: [...L1_FAIL, ...MORE] }), l2, cu.fields, codes)).toBe(true);
  });

  describe('on the server', () => {
    const code = (resultId: string, c: string | null) => t.owner.unsafe(`update ${L}.result_v1 set ipc_code = $1 where result_id = $2`, [c, resultId]);
    const BU = ['98.0', '101.0', '99.5', '100.5', '97.5', '102.0', '99.0', '100.0', '101.5', '98.5'];
    // LIMS appends ipc_code at the end of result_v1 (every test above reads a LIMS without it).
    beforeAll(async () => {
      t.master.equipment_.push({ itemId: 'eq-bl45', code: 'BL-45', name: 'Blender', version: 1, active: true, kind: 'equipment', type: 'bin blender', room: 'DSP-01' });
      await t.owner.unsafe(`alter table ${L}.result_v1 add column ipc_code text`);
    });

    /** A batch with blend uniformity twice: the first started (its request open) and set not applicable, so the second may start. */
    async function twice() {
      const b = await issue([{ ...buStep, flow: { kind: 'optional-with-reason' } }, buStep]);
      await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/start`, {});
      const s = (await stepOf(b.id, '0.1.0.1')) as StepJson & { contentHash: string };
      const na = await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.0.1/not-applicable`, { proof: proofFor('asha'), contentHash: s.contentHash, reason: 'Pre-blend sample not needed' });
      expect(na.statusCode, na.body).toBe(200);
      return b;
    }

    it('TI-14 lab_request_v1 publishes each test\'s code: blend uniformity twice in the master is @1 and @2', async () => {
      const b = await twice();
      await as('asha', 'POST', `/api/batches/${b.id}/steps/0.1.1.1/start`, {});
      expect((await requests(b.batchNo)).map((r) => [r.request_id, (r.tests as { code: string }[]).map((x) => x.code)])).toEqual([
        [`${b.batchNo}/0.1.0.1`, ['blend-uniformity.results@1']], [`${b.batchNo}/0.1.1.1`, ['blend-uniformity.results@2']]]);
    });

    it('TI-14 a request opened before round 45 publishes code null for its tests (QLIMS matches it by name)', async () => {
      const b = await issue([buStep]);
      await t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id) values (${b.id}, 0, 1, 0, 1, 'started',
        ${t.owner.json({ labRequest: { stage: 'Stage 0', step: 'Blend uniformity sampling', tests: [{ name: 'results', label: 'L', unit: '%', individual: 10 }] } })}, (select id from users where username = 'asha'))`;
      expect((await requests(b.batchNo)).map((r) => r.tests)).toEqual([[{ code: null, name: 'results', label: 'L', unit: '%', individual: 10 }]]);
    });

    it('TI-14 a result naming another test\'s code is refused; one naming this step\'s code is picked; without ipc_code, ipc_field decides', async () => {
      const b = await twice();
      const key = '0.1.1.1';
      const req = `${b.batchNo}/${key}`;
      await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
      const r = await inProcess(b.batchNo, req, { values: BU, reported: mean(BU), figure: 'mean', test: 'Blend uniformity' });
      const p = (await (await as('asha', 'GET', `/api/batches/${b.id}/lims?request=${key}&units=${encodeURIComponent(encodeURIComponent('%'))}`)).json()) as { results: { resultId: string; ipcCode: string | null }[] };
      expect(p.results.map((x) => [x.resultId, x.ipcCode])).toEqual([[r.resultId, null]]);
      const field = (f: string | null) => t.owner.unsafe(`update ${L}.result_v1 set ipc_field = $1 where result_id = $2`, [f, r.resultId]);
      // ipc_code names the first occurrence (stage 0's step): refused here, even though ipc_field names this field.
      await code(r.resultId, 'blend-uniformity.results@1');
      await field('results');
      expect(await problems(recordAt(b.id, key, { results: { lims: r.resultId } })))
        .toEqual([`Blend uniformity of report ${r.number} answers in-process test blend-uniformity.results@1, not Content at 10 locations (% of label claim).`]);
      // Without ipc_code the round 44 rule: ipc_field naming another field is refused.
      await code(r.resultId, null);
      await field('other');
      expect(await problems(recordAt(b.id, key, { results: { lims: r.resultId } }))).toEqual([`Blend uniformity of report ${r.number} answers other, not Content at 10 locations (% of label claim).`]);
      // This step's code is picked (the code decides, not ipc_field).
      await code(r.resultId, 'blend-uniformity.results@2');
      expect((await recordAt(b.id, key, { results: { lims: r.resultId } })).statusCode).toBe(200);
      expect((await stepOf(b.id, key)).values.results).toEqual(BU.map((value) => ({ value, unit: '%' })));
    });

    it('TI-14 content uniformity by its code: the 30-value result fills L1 and L2 in one pick', async () => {
      const b = await issue([cuStep()]);
      const key = '0.1.0.1';
      await as('asha', 'POST', `/api/batches/${b.id}/steps/${key}/start`, {});
      const all = [...L1_FAIL, ...MORE];
      const r = await inProcess(b.batchNo, `${b.batchNo}/${key}`, { values: all, reported: av(all), figure: 'AV', test: 'Content uniformity' });
      await code(r.resultId, 'content-uniformity');
      expect((await recordAt(b.id, key, { results: { lims: r.resultId } })).statusCode).toBe(200);
      const s = await stepOf(b.id, key);
      expect(s.values.results).toEqual(L1_FAIL.map((value) => ({ value, unit: '%' })));
      expect(s.values.moreResults).toEqual(MORE.map((value) => ({ value, unit: '%' })));
    });
  });
});

describe('A3 (Tablets, ported) an in-process staged list of three stages, picked from QLIMS (fix round 21 Nov 2026)', () => {
  // TrueBatch Injectables has no dissolution block: the engine rule is the same, shown on a block of three stages.
  const d: Block = { id: 'dissolution', version: 1, name: 'Staged test', checker: true, instruction: 'Send the units to QC; pick the results from QLIMS.', settings: [], calcs: [],
    fields: [
      { name: 'results', label: 'Dissolved, 6 units (% of label claim)', kind: 'number', unit: '%', count: 6, qc: 'in_process', figure: 'mean', nextStage: 'moreResults' },
      { name: 'moreResults', label: 'Dissolved, 6 more units (% of label claim)', kind: 'number', unit: '%', count: 6, optional: true, qc: 'in_process', figure: 'mean', nextStage: 'lastResults' },
      { name: 'lastResults', label: 'Dissolved, 12 more units (% of label claim)', kind: 'number', unit: '%', count: 12, optional: true, qc: 'in_process', figure: 'mean' },
    ] };
  const [s1, s2, s3] = d.fields;
  const six = ['85', '88', '90', '86', '87', '89'];
  const r = (individual: string[], reported?: string): QcResult => ({ resultId: 'r', coaId: 'c', coaNumber: 'IPR2600009', testName: 'Dissolution', unit: '%', limitText: null, analysisNumber: null, outsideLab: null,
    requestId: 'TI260001/0.1.0.1', individual, figure: 'mean', reported: reported ?? null, ipcCode: 'dissolution' });
  const codes = ipcCodes({ stages: [{ steps: [{ block: { id: 'dissolution' } }] }] }, 0, 0, d.fields);
  it('one test of 24 values in QLIMS: code, label and stages of the lab request', () => {
    expect(codes).toEqual({ results: 'dissolution', moreResults: 'dissolution', lastResults: 'dissolution' });
    expect(labTests(d.fields, () => '%', codes)).toEqual([{ code: 'dissolution', name: 'results', unit: '%', individual: 24, stages: [6, 6, 12],
      label: 'Dissolved, 6 units (% of label claim), then dissolved, 6 more units (% of label claim), then dissolved, 12 more units (% of label claim)' }]);
    expect(blockProblems(d)).toEqual([]);
    expect(findBlock({ id: 'dissolution', version: 1 })).toBeUndefined();
  });
  it('6, 12 or 24 values fill the stages in order; a later stage alone needs the earlier ones recorded and agreeing', () => {
    const twelve = [...six, '70', '75', '80', '82', '84', '86'];
    const all = [...twelve, ...Array.from({ length: 12 }, () => '80')];
    expect(inProcessFit(r(six), s1!, '%', d.fields, {}, undefined, codes)).toEqual({ take: { results: six } });
    expect(inProcessFit(r(twelve), s1!, '%', d.fields, {}, undefined, codes)).toEqual({ take: { results: six, moreResults: twelve.slice(6) } });
    expect(inProcessFit(r(all), s1!, '%', d.fields, {}, undefined, codes)).toEqual({ take: { results: six, moreResults: twelve.slice(6), lastResults: all.slice(12) } });
    expect(inProcessFit(r(six.slice(0, 5)), s1!, '%', d.fields, {}, undefined, codes)).toMatchObject({ error: expect.stringContaining('takes exactly 6 (or 12 with dissolved, 6 more units (% of label claim), or 24 with') });
    const rec = (vals: string[]) => vals.map((value) => ({ value, unit: '%' }));
    // Stage 3 alone: stages 1 and 2 recorded first.
    expect(inProcessFit(r(all.slice(12)), s3!, '%', d.fields, { results: rec(six) }, undefined, codes)).toMatchObject({ error: 'Pick dissolved, 6 more units (% of label claim) first: Dissolution of in-process report IPR2600009 has only the 12 values of the next stage.' });
    expect(inProcessFit(r(all.slice(12)), s3!, '%', d.fields, { results: rec(six), moreResults: rec(twelve.slice(6)) }, undefined, codes)).toEqual({ take: { lastResults: all.slice(12) } });
    // All 24 to stage 3 with stage 1 recorded otherwise: refused.
    expect(inProcessFit(r(all), s3!, '%', d.fields, { results: rec(['1', ...six.slice(1)]), moreResults: rec(twelve.slice(6)) }, undefined, codes)).toMatchObject({ error: expect.stringContaining('are not the 12 recorded') });
    // LIMS's mean of all 24 must agree.
    expect(inProcessFit(r(all.slice(12), '50.0'), s3!, '%', d.fields, { results: rec(six), moreResults: rec(twelve.slice(6)) }, undefined, codes)).toMatchObject({ error: expect.stringContaining('works it out from the same 24 values') });
    expect(s2!.optional).toBe(true);
  });
});

describe('A2 more than one in-process lab test in one step (fix round 21 Nov 2026)', () => {
  const b = findBlock({ id: 'lab-tests', version: 1 })!;
  it('each test set by the master is one test of the lab request, named as the master names it; an unset one is left out', () => {
    const settings = { what1: 'Assay of ondansetron', unit1: '%', what2: 'Assay of the preservative', unit2: '%' };
    const fields = labelled(b.fields, settings);
    const codes = ipcCodes({ stages: [{ steps: [{ block: { id: 'lab-tests' } }] }] }, 0, 0, b.fields);
    const unitOf = (f: BlockField) => { const u = f.unit?.startsWith('$') ? (settings as Record<string, string>)[f.unit.slice(1)] : f.unit; return u ?? ''; };
    expect(labTests(fields, unitOf, codes)).toEqual([
      { code: 'lab-tests.test1', name: 'test1', label: 'Assay of ondansetron', unit: '%', individual: null },
      { code: 'lab-tests.test2', name: 'test2', label: 'Assay of the preservative', unit: '%', individual: null },
    ]);
    expect(blockProblems(b)).toEqual([]);
    // A result naming test 2's code fills test 2 only.
    const r = { testName: 'Assay', coaNumber: 'IPR1', unit: '%', reported: '99.1', individual: null, figure: 'result', ipcField: null, ipcCode: 'lab-tests.test2' };
    expect(inProcessFit(r, b.fields[1]!, '%', b.fields, {}, undefined, codes)).toEqual({ take: { test2: '99.1' } });
    expect(inProcessFit(r, b.fields[0]!, '%', b.fields, {}, undefined, codes)).toMatchObject({ error: expect.stringContaining('answers Lab test 2, not Lab test 1') });
  });
});

describe('A12 master_lab_field_v1: the in-process lab tests of each master version, for QLIMS (fix round 21 Nov 2026)', () => {
  it('the list of in-process fields in the database is the blocks\' (a new in-process field needs a migration replacing lab_field_parameters)', async () => {
    const db = await t.owner`select block, block_name as "blockName", field, code, label, label_setting as "labelSetting", unit, unit_setting as "unitSetting", individual,
      when_setting as "whenSetting" from lab_field_parameters`;
    // The real blocks (this file adds test blocks to the library).
    const { BLOCKS } = await vi.importActual<typeof import('../shared/blocks/index.js')>('../shared/blocks/index.js');
    expect([...db]).toEqual(labFieldParameters(BLOCKS));
  });
  it('one row per test with the code a lab request names (@n for a block twice), the master\'s label and unit; a test without its unit is left out; a retired version not', async () => {
    const lab = { block: { id: 'lab-tests', version: 1 }, checker: true, settings: { what1: 'Assay of ondansetron', unit1: '%', limit1: { low: '95.0', high: '105.0', unit: '%' } } };
    const doc = small([{ steps: [buStep, { ...buStep, name: 'Blend uniformity, layer 2' }, lab, { block: { id: 'stage-yield', version: 1 }, checker: true, settings: { theoretical: '0.100 kg', yieldLimit: { low: '97.0', high: '100.5', unit: '%' } } }] }]);
    doc.stages[0]!.name = 'A12 stage';
    const res = await as('author', 'POST', '/api/masters', { doc });
    expect(res.statusCode, res.body).toBe(200);
    const { id } = res.json() as { id: number };
    const rows = () => t.owner.unsafe(`select product_code, master_version, master_state, stage_title, step_title, code, label, unit, individual
      from ${t.schema}_report.master_lab_field_v1 where stage_title = 'A12 stage' order by code`);
    expect(await rows()).toEqual([
      { product_code: 'P', master_version: 1, master_state: 'draft', stage_title: 'A12 stage', step_title: 'Blend uniformity sampling', code: 'blend-uniformity.results@1', label: 'Content at 10 locations (% of label claim)', unit: '%', individual: 10 },
      { product_code: 'P', master_version: 1, master_state: 'draft', stage_title: 'A12 stage', step_title: 'Blend uniformity, layer 2', code: 'blend-uniformity.results@2', label: 'Content at 10 locations (% of label claim)', unit: '%', individual: 10 },
      { product_code: 'P', master_version: 1, master_state: 'draft', stage_title: 'A12 stage', step_title: 'In-process lab tests (QC lab)', code: 'lab-tests.test1', label: 'Assay of ondansetron', unit: '%', individual: null },
    ]);
    // The same codes as a batch's lab request.
    const v = (await as('author', 'GET', `/api/master-versions/${id}`)).json() as { doc: Parameters<typeof ipcCodes>[0] };
    expect(ipcCodes(v.doc, 0, 1, findBlock({ id: 'blend-uniformity', version: 1 })!.fields)).toEqual({ results: 'blend-uniformity.results@2' });
    for (const s of ['in_review', 'approved', 'effective', 'retired']) await t.owner`update master_versions set state = ${s} where id = ${id}`;
    expect(await rows()).toEqual([]);
    const cols = await t.owner<{ c: string }[]>`select column_name || ' ' || data_type as c from information_schema.columns
      where table_schema = ${`${t.schema}_report`} and table_name = 'master_lab_field_v1' order by ordinal_position`;
    expect(cols.map((r) => r.c)).toEqual(['product_code text', 'master_version integer', 'master_state text', 'stage_title text', 'step_title text', 'code text', 'label text', 'unit text',
      'individual integer', 'data_as_of timestamp with time zone']);
  });
  it('loop round 1: a bulk test lists only the tests the master limits (as its lab request)', async () => {
    const bulk = { block: { id: 'bulk-test', version: 1 }, checker: true, settings: { phLimit: { low: '4.0', high: '5.0', unit: 'pH' }, assayLimit: { low: '98.0', high: '102.0', unit: '%' } } };
    const doc = small([{ steps: [bulk, { block: { id: 'stage-yield', version: 1 }, checker: true, settings: { theoretical: '0.100 kg', yieldLimit: { low: '97.0', high: '100.5', unit: '%' } } }] }]);
    doc.stages[0]!.name = 'R1 bulk stage';
    expect((await as('author', 'POST', '/api/masters', { doc })).statusCode).toBe(200);
    const rows = await t.owner.unsafe(`select code from ${t.schema}_report.master_lab_field_v1 where stage_title = 'R1 bulk stage' order by code`);
    expect(rows.map((r) => r.code)).toEqual(['bulk-test.assay', 'bulk-test.ph']);
  });
});
