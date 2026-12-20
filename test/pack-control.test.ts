import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Sql } from '../server/db.js';
import { batchAnnexes } from '../server/annexes.js';
import { links } from '../server/links.js';
import { loadBatch } from '../server/routes/batches.js';
import { PACKING } from '../packing/product.js';
import { PACKING_APP_ROLE } from '../packing/migrate.js';
import { findBlock } from '../shared/blocks/index.js';
import { blockProblems } from '../shared/blocks/format.js';
import { PACK_AFTER_CHECKS, PACK_LINE_CHECKS } from '../shared/blocks/pack-control.js';
import { blocking, masterChecks } from '../shared/master/checks.js';
import { masterSchema, type MasterDoc, type Step } from '../shared/master/schema.js';
import { evaluate, parseKey, scan, type Value } from '../shared/engine/index.js';
import { writeFileSync } from 'node:fs';
import { call, freshApp, login, proofFor, seedUser, TEST_DATABASE_URL, type TestApp } from './helpers.js';
import { packing } from './packing-fixture.js';

// Client review, 20 Dec 2026: the packing record as auditable as the batch record: the line clearance checklist before
// every stage with LEAD's status of each machine, the right filled units and printed material at the right line by their
// codes, recipe, sensor challenges, the critical parameters of labelling and cartoning, and the reports attached.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LBL = id(1), LBL2 = id(2), CTN = id(3), ROOM = id(4), ROOM2 = id(5);
const PM: Record<string, string> = { label: id(11), tray: id(12), carton: id(13), leaflet: id(14) };
const lim = (unit: string, low?: string, high?: string) => ({ ...(low ? { low } : {}), ...(high ? { high } : {}), unit });
const s1 = (key: string, block: string, version: number, settings: object = {}, o: object = {}) => ({ key, block: { id: block, version }, checker: true, settings, flow: { kind: 'none' }, ...o }) as unknown as Step;
const rounds = (key: string, block: string, settings: object = {}) => s1(key, block, 1, settings, { checker: false, flow: { kind: 'repeat-until', maxRounds: 100 }, everyMinutes: 30 });
const challenge = (key: string, sensor: string) => s1(key, 'sensor-challenge', 1, { sensor, fault: 'a piece without it', reaction: 'reject the piece', givenLimit: lim('nos', '3', '3') }, { critical: true });
const recipe = (key: string, r: string) => s1(key, 'recipe-select', 1, { recipe: r, recipeVersion: '2', setPointList: 'speed 200 per minute' }, { critical: true });
const clearance = { temperatureLimit: lim('°C', '18', '27'), humidityLimit: lim('%RH', undefined, '60') };

/** The packing master of the client review: every stage cleared, its machine accepted, challenged and watched. */
export function controlled(): MasterDoc {
  const d = JSON.parse(JSON.stringify(packing())) as MasterDoc;
  for (const m of d.pack!.materials) m.materialItemId = PM[m.key]!;
  const [issue, , end] = d.stages as [MasterDoc['stages'][0], MasterDoc['stages'][0], MasterDoc['stages'][0]];
  const area = ['Sterile packing'];
  d.stages = [
    { ...issue, machineTypes: [], roomTypes: area, steps: [issue.steps[0]!, s1('issue-clear', 'pack-clearance', 2, clearance), ...issue.steps.slice(1)] },
    { ...issue, key: 'labelling', name: 'Labelling', machineTypes: [], roomTypes: area, steps: [
      s1('clear', 'pack-clearance', 2, clearance), s1('accept', 'pack-machine-acceptance', 1), s1('units-at-line', 'pack-batch-at-line', 1), s1('labels-at-line', 'pack-material-at-line', 1, { material: { formula: 'label' } }),
      s1('setup', 'line-setup', 1), recipe('recipe', 'LBL-01'), challenge('missing-label', 'Missing-label sensor'), rounds('coding', 'coding-check'),
      rounds('running', 'labelling-run', { speedLimit: lim('units/min', '150', '250'), coderTempLimit: lim('°C', '110', '140'), positionLimit: lim('mm', undefined, '1.0') }), rounds('inspection', 'online-inspection'), challenge('missing-label-end', 'Missing-label sensor')] },
    { ...issue, key: 'cartoning', name: 'Cartoning', machineTypes: [], roomTypes: area, steps: [
      s1('clear', 'pack-clearance', 2, clearance), s1('accept', 'pack-machine-acceptance', 1), s1('cartons-at-line', 'pack-material-at-line', 1, { material: { formula: 'carton' } }), recipe('recipe', 'CTN-01'), challenge('missing-leaflet', 'Leaflet sensor'),
      rounds('running', 'cartoning-run', { speedLimit: lim('packs/min', '20', '40'), glueTempLimit: lim('°C', '140', '170'), packWeightLimit: lim('g', '80', '90') }), rounds('cartons', 'carton-check')] },
    end,
  ];
  return masterSchema.parse(d);
}

describe('the new packing steps: every check of theirs fails when it should', () => {
  const run = (block: string, version: number, settings: object, values: Record<string, Value>) => {
    const d = controlled(); d.stages[1]!.steps = [s1('x', block, version, settings)];
    return evaluate(d, [], parseKey('1.1.0.1')!, values) as Record<string, { ok: boolean; check?: { pass: boolean } }>;
  };
  const q = (value: string, unit: string) => ({ value, unit });
  it('every block is well made, and the master that uses them all can be approved', () => {
    for (const [b, v] of [['pack-clearance', 2], ['pack-clearance-after', 2], ['pack-machine-acceptance', 1], ['pack-batch-at-line', 1], ['pack-material-at-line', 1], ['labelling-run', 1], ['cartoning-run', 1]] as const) {
      expect([b, findBlock({ id: b, version: v }) && blockProblems(findBlock({ id: b, version: v })!)]).toEqual([b, []]);
    }
    expect(masterChecks(controlled()).filter(blocking)).toEqual([]);
  });
  it('line clearance before and after: one "no" fails it', () => {
    for (const [b, list] of [['pack-clearance', PACK_LINE_CHECKS], ['pack-clearance-after', PACK_AFTER_CHECKS]] as const) {
      const all = Object.fromEntries(list.map((x) => [x, 'yes']));
      expect(run(b, 2, {}, all).clearance!.check!.pass).toBe(true);
      for (const x of list) expect([b, x, run(b, 2, {}, { ...all, [x]: 'no' }).clearance!.check!.pass]).toEqual([b, x, false]);
    }
    expect(run('pack-clearance', 2, clearance, { temperature: q('28', '°C') }).temperatureCheck!.check!.pass).toBe(false);
  });
  it('labelling and cartoning: each critical parameter out of its limits fails', () => {
    const L = { speedLimit: lim('units/min', '150', '250'), coderTempLimit: lim('°C', '110', '140'), positionLimit: lim('mm', undefined, '1.0') };
    const v = { speed: q('200', 'units/min'), coderTemp: q('125', '°C'), position: q('0.4', 'mm'), sensorsOn: 'yes', packingDone: 'no' };
    const ok = run('labelling-run', 1, L, v);
    expect(['speedCheck', 'coderTempCheck', 'positionCheck', 'sensorsCheck'].map((x) => ok[x]!.check!.pass)).toEqual([true, true, true, true]);
    expect(run('labelling-run', 1, L, { ...v, speed: q('260', 'units/min') }).speedCheck!.check!.pass).toBe(false);
    expect(run('labelling-run', 1, L, { ...v, coderTemp: q('100', '°C') }).coderTempCheck!.check!.pass).toBe(false);
    expect(run('labelling-run', 1, L, { ...v, position: q('1.4', 'mm') }).positionCheck!.check!.pass).toBe(false);
    expect(run('labelling-run', 1, L, { ...v, sensorsOn: 'no' }).sensorsCheck!.check!.pass).toBe(false);
    const C = { speedLimit: lim('packs/min', '20', '40'), glueTempLimit: lim('°C', '140', '170'), packWeightLimit: lim('g', '80', '90') };
    const w = { speed: q('30', 'packs/min'), glueTemp: q('155', '°C'), packWeight: q('85.2', 'g'), sensorsOn: 'yes', packingDone: 'yes' };
    for (const [x, bad] of [['speed', q('10', 'packs/min')], ['glueTemp', q('180', '°C')], ['packWeight', q('78', 'g')]] as const) expect([x, run('cartoning-run', 1, C, w)[`${x}Check`]!.check!.pass, run('cartoning-run', 1, C, { ...w, [x]: bad })[`${x}Check`]!.check!.pass]).toEqual([x, true, false]);
  });
  it('an issue label names the batch, material and lot', () => {
    expect(scan.issueCode({ batchNo: 'TIP1', material: 'PM 1', lot: 'NV/26/1' })).toBe('P|TIP1|PM%201|NV/26/1');
    expect(scan.readIssue('p|TIP1|PM%201|NV/26/1')).toEqual({ batchNo: 'TIP1', material: 'PM 1', lot: 'NV/26/1' });
    expect(scan.readIssue('D|TIP1|X|1|1')).toMatchObject({ error: expect.stringContaining('not the code of an issue label') });
  });
});

let t: TestApp;
let provider: Sql;
let TB = '', M = '', L = '', Q = '';
const cookies: Record<string, string> = {};
const item = (itemId: string, c: string, name: string) => ({ itemId, code: c, name, version: 1, active: true });

beforeAll(async () => {
  t = await freshApp(async (db) => {
    [TB, M, L, Q] = ['tb', 'mms', 'lb', 'qc'].map((x) => `${db.schema}_${x}`) as [string, string, string, string];
    await db.owner.unsafe(`
      create schema ${TB}; create schema ${M}; create schema ${L}; create schema ${Q};
      create table ${TB}.batch_fact_v1 (batch_number text, product_code text, product_name text, status text, issued_at timestamptz default now(), completed_at timestamptz, released boolean, released_at timestamptz, released_by text,
        manufactured_on date, good_quantity numeric, good_unit text, yield_percent numeric, master_version int, read_at timestamptz default now(), data_as_of timestamptz default now());
      insert into ${TB}.batch_fact_v1 values ('TI260001', 'PRD-001', 'Examplocin 1 g injection', 'RELEASED', now(), now(), true, now(), 'QA HEAD', '2026-11-03', 10000, 'vials', 97.5, 2);
      create table ${M}.lot_v1 (lot_number text, kind text, material_master_id text, material_code text, product_code text, status text, expiry_date date, retest_date date, qc_report_ref text,
        read_at timestamptz default now(), data_as_of timestamptz default now(), stock numeric, unit text);
      create table ${M}.lot_test_v1 (lot_number text, report_ref text, test text, value numeric, unit text, basis text, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${L}.equipment_status_v1 (master_id text, code text, kind text, state text, fit_for_use boolean, blockers text[], warnings text[], in_use_batch text, cleaned_at timestamptz, cleaned_by text,
        checked_at timestamptz default now(), read_at timestamptz default now(), data_as_of timestamptz default now(), clean_until timestamptz, calibration_due date, qualification text);
      create table ${L}.entry_v1 (entry_id bigint, version int, equipment_code text, equipment_kind text, type text, change text, activity_start timestamptz, activity_end timestamptz, product_code text, batch text,
        equipment_master_id uuid, subtype text, result text, cleaning_agent text, performed_by text, verified_by text, verified_at timestamptz, released_by text, data jsonb);
      create table ${Q}.coa_v1 (coa_id uuid, coa_number text, sample_number text, lot_number text, item_kind text, item_master_id text, item_code text, item_name text, purpose text, decision text, decided_at timestamptz,
        decided_by text, spec_number text, spec_version int, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${Q}.result_v1 (result_id uuid, coa_id uuid, coa_number text, test_name text, reported text, unit text, limit_text text, analysis_number text, decision text, read_at timestamptz default now(), data_as_of timestamptz default now());
      insert into ${Q}.coa_v1 (coa_id, coa_number, sample_number, lot_number, purpose, decision, decided_at, decided_by) values ('${id(50)}', 'COA1', 'LS1', 'TI260001', 'release', 'APPROVED', now(), 'QC');
      insert into ${Q}.result_v1 (result_id, coa_id, coa_number, test_name, reported, unit, limit_text, decision) values ('${id(60)}', '${id(50)}', 'COA1', 'Assay', '99.8', '%', '95.0 to 105.0', 'APPROVED');`);
    for (const [k, v] of Object.entries(PM)) await db.owner.unsafe(`insert into ${M}.lot_v1 (lot_number, kind, material_master_id, material_code, status, expiry_date, qc_report_ref, stock, unit) values ($1, 'material', $2, $3, 'approved', '2099-01-31', $4, 100000, 'nos')`,
      [`${k.toUpperCase()}-1`, v, packing().pack!.materials.find((m) => m.key === k)!.code, `QC-${k}`]);
    for (const [n, [master, code, kind]] of ([[LBL, 'LL-01', 'equipment'], [LBL2, 'LL-02', 'equipment'], [CTN, 'CT-01', 'equipment'], [ROOM, 'PK-01', 'room']] as const).entries()) {
      await db.owner.unsafe(`insert into ${L}.equipment_status_v1 (master_id, code, kind, state, fit_for_use, blockers, warnings, cleaned_at, cleaned_by, clean_until, qualification) values ($1, $2, $3, 'clean', true, '{}', '{}', now() - interval '4 hours', 'SEEMA', now() + interval '2 days', 'qualified')`, [master, code, kind]);
      await db.owner.unsafe(`insert into ${L}.entry_v1 (entry_id, version, equipment_code, type, change, activity_start, activity_end, batch, equipment_master_id, performed_by, verified_by, verified_at) values ($1, 1, $2, $3, 'created', now() - interval '5 hours', now() - interval '4 hours', 'TIP-BEFORE', $4, 'SEEMA', 'PRIYA', now() - interval '3 hours')`,
        [n + 1, code, kind === 'room' ? 'area_cleaning' : 'equipment_cleaning', master]);
    }
    await db.owner.unsafe(`grant usage on schema ${TB}, ${M}, ${L}, ${Q} to ${PACKING_APP_ROLE}; grant select on all tables in schema ${TB}, ${M}, ${L}, ${Q} to ${PACKING_APP_ROLE};`);
    provider = connect(TEST_DATABASE_URL, { role: PACKING_APP_ROLE, link: true });
    return links({ truebatch_injectables: provider, mms: provider, logbook: provider, lims: provider }, { truebatch_injectables: TB, mms: M, logbook: L, lims: Q });
  }, false, PACKING);
  t.master.products_.push({ ...item('pk-1', 'PK-001', 'Examplocin 1 g injection, 10 vials per carton'), strength: '1 g', dosageForm: 'injection' }, { ...item('prd-1', 'PRD-001', 'Examplocin 1 g injection (filled vials)'), strength: '1 g', dosageForm: 'injection' });
  for (const m of controlled().pack!.materials) t.master.materials_.push({ ...item(m.materialItemId, m.code, m.name), category: 'packing', unit: 'nos' });
  t.master.rooms_.splice(0, t.master.rooms_.length, { ...item(ROOM, 'PK-01', 'Labelling room'), area: 'Sterile packing', grade: 'CNC' }, { ...item(ROOM2, 'ST-208', 'Filling room'), area: 'Aseptic filling', grade: 'B' });
  t.master.equipment_.push({ ...item(LBL, 'LL-01', 'Labeller 1'), kind: 'equipment', type: 'Labeller', room: 'PK-01' }, { ...item(LBL2, 'LL-02', 'Labeller 2'), kind: 'equipment', type: 'Labeller', room: 'PK-01' },
    { ...item(CTN, 'CT-01', 'Cartoner 1'), kind: 'equipment', type: 'Cartoner', room: 'PK-01' });
  for (const [name, perm] of [['author', 'master.author'], ['issuer', 'batch.issue'], ['op1', 'batch.operate'], ['chk1', 'batch.check']] as const) {
    await seedUser(t.owner, name, [`truebatch_injectables_packing.${perm}`, 'truebatch_injectables_packing.view']);
    cookies[name] = (await login(t.app, name)).cookie;
  }
});
afterAll(async () => {
  await provider?.end();
  for (const s of [TB, M, L, Q]) if (s) await t.owner.unsafe(`drop schema if exists ${s} cascade`);
  await t?.close();
});

const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
type S = { id: string; state: string; actions: string[]; values: Record<string, unknown>; contentHash: string };
const yes = (...names: readonly string[]) => Object.fromEntries(names.map((n) => [n, 'yes']));

describe('a packing batch through the new steps, linked', () => {
  let b = 0, no = '';
  const stepOf = async (k: string) => ((await as('op1', 'GET', `/api/batches/${b}`)).json() as { steps: S[] }).steps.find((s) => s.id === k)!;
  const start = async (k: string) => { if ((await stepOf(k)).actions.includes('start')) { const r = await as('op1', 'POST', `/api/batches/${b}/steps/${k}/start`); expect(r.statusCode, `${k}: ${r.body}`).toBe(200); } };
  const record = (k: string, values: object) => as('op1', 'POST', `/api/batches/${b}/steps/${k}/record`, { values });
  const refused = async (k: string, values: object) => (((await record(k, values)).json() as { problems?: string[] }).problems ?? ['ACCEPTED']).join(' ');
  const step = async (k: string, values: object) => {
    await start(k);
    const r = await record(k, values); expect(r.statusCode, `${k}: ${r.body}`).toBe(200);
    const d = await as('op1', 'POST', `/api/batches/${b}/steps/${k}/done`, { proof: proofFor('op1'), contentHash: (await stepOf(k)).contentHash }); expect(d.statusCode, `${k} done: ${d.body}`).toBe(200);
    if ((await stepOf(k)).state === 'done_awaiting_check') { const c = await as('chk1', 'POST', `/api/batches/${b}/steps/${k}/check`, { proof: proofFor('chk1'), contentHash: (await stepOf(k)).contentHash }); expect(c.statusCode, `${k} check: ${c.body}`).toBe(200); }
    return (await stepOf(k)).values;
  };
  const clear = { previous: 'None', ...yes(...PACK_LINE_CHECKS.filter((x) => x !== 'clean')), temperature: '22.4', humidity: '48' };

  beforeAll(async () => {
    const m = await as('author', 'POST', '/api/masters', { doc: controlled() }); expect(m.statusCode, m.body).toBe(200);
    const { id: v } = m.json() as { id: number };
    for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${v}`;
    const r = await as('issuer', 'POST', '/api/batches', { masterVersionId: v, proof: proofFor('issuer'), values: { line: LBL, bulk: 'TI260001' } }); expect(r.statusCode, r.body).toBe(200);
    ({ id: b, batchNo: no } = r.json() as { id: number; batchNo: string });
    await step('0.1.0.1', { received: 'yes' });
    await step('0.1.1.1', { line: LBL, ...clear });
    for (const [i, [k, n]] of Object.entries({ label: '10200', tray: '1000', carton: '1010', leaflet: '1010' }).entries()) await step(`0.1.${i + 2}.1`, { lot: `${k.toUpperCase()}-1`, issued: n, matches: 'yes' });
  });

  it('the line clearance and the acceptance take the machine\'s status and who accepted its cleaning from LEAD; another labeller is refused, the cartoner is not', async () => {
    await start('1.1.0.1');
    expect(await refused('1.1.0.1', { line: LBL2 })).toContain('this batch was issued to line LL-01, not LL-02');
    expect(await step('1.1.0.1', { line: LBL, ...clear })).toMatchObject({ clean: 'yes', state: 'clean', cleanedBy: 'SEEMA', cleanedCheckedBy: 'PRIYA', qualification: 'qualified' });
    expect(await step('1.1.1.1', { machine: LBL, ...yes('labelRight', 'partsRight', 'safetyRight', 'accepted') })).toMatchObject({ cleanedCheckedBy: 'PRIYA' });
  });
  it('the filled units of another batch or product, and another area, are refused at the line', async () => {
    const k = '1.1.2.1'; await start(k);
    expect(await refused(k, { scanBatch: 'B|TIP-OTHER|PK-001' })).toContain('WRONG BATCH');
    expect(await refused(k, { scanBulk: 'B|TI260009|PRD-001' })).toContain('WRONG FILLED UNITS: the trays are of batch TI260009, this record packs batch TI260001');
    expect(await refused(k, { scanBulk: 'B|TI260001|PRD-002' })).toContain('WRONG PRODUCT');
    expect(await refused(k, { scanRoom: 'R|ST-208' })).toContain('WRONG AREA');
    expect(await step(k, { scanBatch: `B|${no}|PK-001`, scanBulk: 'B|TI260001|PRD-001', scanRoom: 'R|PK-01', ...yes('intact', 'match') })).toMatchObject({ foundBulk: expect.stringContaining('TI260001'), foundRoom: expect.stringContaining('PK-01') });
  });
  it('the printed material of another batch, material or lot is refused at the line', async () => {
    const k = '1.1.3.1'; await start(k);
    const code = (o: object) => scan.issueCode({ batchNo: no, material: 'PM-101', lot: 'LABEL-1', ...o });
    expect(await refused(k, { scan: code({ batchNo: 'TIP-OTHER' }) })).toContain('WRONG BATCH');
    expect(await refused(k, { scan: code({ material: 'PM-103' }) })).toContain('WRONG MATERIAL');
    expect(await refused(k, { scan: code({ lot: 'LABEL-9' }) })).toContain('WRONG LOT');
    expect(await step(k, { scan: code({}), scanRoom: 'PK-01', ...yes('specimen', 'match') })).toMatchObject({ foundLot: 'LABEL-1', foundIssued: '10200 units' });
  });
  it('labelling and cartoning run with recipe, challenge and critical parameters; the cartoner is cleared and accepted for its own stage', async () => {
    await step('1.1.4.1', yes('components', 'changeParts', 'coderSet', 'specimens'));
    await step('1.1.5.1', { machine: LBL, recipeRead: 'LBL-01', versionRead: '2', ...yes('setPoints', 'locked') });
    await step('1.1.6.1', { machine: LBL, when: 'at start', given: '3', caught: '3', ...yes('reacted', 'reset') });
    await step('1.1.7.1', { printedBatch: 'TI260001', printedMfg: '11/2026', printedExpiry: '10/2028', printedMrp: '125.00', ...yes('legible', 'packingDone') });
    await step('1.1.8.1', { speed: '200', coderTemp: '125', position: '0.4', good: '4000', rejected: '4', sensorsOn: 'yes', packingDone: 'no' });
    await step('1.1.9.1', yes('appearance', 'complete', 'samplesKept', 'packingDone'));
    // The challenge at the end waits for the end of the run: not offered, and refused, after its first round only.
    expect(await stepOf('1.1.10.1')).toMatchObject({ state: 'waiting', blocked: expect.stringContaining('Waits for the end of') });
    expect((await as('op1', 'POST', `/api/batches/${b}/steps/1.1.10.1/start`)).statusCode).toBe(409);
    await step('1.1.8.2', { speed: '200', coderTemp: '125', position: '0.4', good: '9990', rejected: '10', ...yes('sensorsOn', 'packingDone') });
    await step('1.1.10.1', { machine: LBL, when: 'at the end', given: '3', caught: '3', ...yes('reacted', 'reset') });
    expect(await step('2.1.0.1', { line: CTN, ...clear })).toMatchObject({ state: 'clean', cleanedCheckedBy: 'PRIYA' });
    await step('2.1.1.1', { machine: CTN, ...yes('labelRight', 'partsRight', 'safetyRight', 'accepted') });
    await step('2.1.2.1', { scan: scan.issueCode({ batchNo: no, material: 'PM-103', lot: 'CARTON-1' }), scanRoom: 'PK-01', ...yes('specimen', 'match') });
    await step('2.1.3.1', { machine: CTN, recipeRead: 'CTN-01', versionRead: '2', ...yes('setPoints', 'locked') });
    await step('2.1.4.1', { machine: CTN, when: 'at start', given: '3', caught: '3', ...yes('reacted', 'reset') });
    await step('2.1.5.1', { speed: '30', glueTemp: '155', packWeight: '85.1', good: '995', rejected: '3', ...yes('sensorsOn', 'packingDone') });
    await step('2.1.6.1', { cartons: '10', ...yes('leaflet', 'count', 'coded', 'packingDone') });
  });
  it('the release and QC reports of the filled units, the lots of packing material and the cleaning records are attached', async () => {
    const list = (await as('op1', 'GET', `/api/batches/${b}/reports`)).json() as { id: string; source: string; problem?: string; verdict?: string; steps: string[] }[];
    expect(list.map((x) => [x.id, x.source, x.problem ?? null, x.verdict ?? null])).toEqual([['annex-filled-units', 'TrueBatch Injectables', null, 'pass'], ['annex-qc-COA1', 'QLIMS', null, 'pass'],
      ['annex-packing-materials', 'MMS', null, 'pass'], ['annex-equipment', 'LEAD', null, 'pass'], ['annex-equipment-log', 'LEAD', null, null]]);
    for (const x of list) expect([x.id, (await as('op1', 'GET', `/api/batches/${b}/reports/${x.id}/pdf`)).statusCode]).toEqual([x.id, 200]);
    for (const u of ['pdf', 'labels/pdf']) { const p = await as('op1', 'GET', `/api/batches/${b}/${u}`); expect([u, p.statusCode]).toEqual([u, 200]); if (process.env.PACK_PDF) writeFileSync(`${process.env.PACK_PDF}-${u.replace('/', '-')}.pdf`, p.rawPayload); }
  });
  it('TI-P12 every LEAD entry of the rooms and machines used is attached, from the batch before to the end of this one', async () => {
    const add = (id: number, type: string, subtype: string | null, start: string, end: string | null, data: object, released: string | null = null) => t.owner.unsafe(`insert into ${L}.entry_v1 (entry_id, version, equipment_code, type, subtype, change, activity_start, activity_end, equipment_master_id, performed_by, verified_by, verified_at, released_by, data)
      values ($1, 1, 'LL-01', $2, $3, 'created', now() - $4::interval, now() - $5::interval, $6, 'RAVI', $7, case when $7::text is null then null else now() end, $7, $8::text::jsonb)`, [id, type, subtype, start, end, LBL, released, JSON.stringify(data)] as never[]);
    await add(90, 'maintenance', 'breakdown', '3 hours', '2 hours', { kind: 'breakdown', description: 'Label sensor did not react', rootCause: 'Loose cable', workDone: 'Cable fixed', parts: [{ name: 'Cable clamp', quantity: 2 }], postRepairChecks: '20 labels checked' }, 'QA ONE');
    await add(91, 'general_log', null, '1 hour', '1 hour', { notes: 'Glass guard closed', checklist: { 'Guard closed': true, 'Lamp on': false } });
    await add(92, 'maintenance', 'preventive', '45 days', '45 days', { description: 'Before the period' }, 'QA ONE');
    const log = async () => (await batchAnnexes(t.app, t.sql, (await loadBatch(t.sql, b))!)).find((x) => x.kind === 'equipment-log')!;
    let a = await log();
    expect(a.tables.map((x) => x.title)).toEqual(['Areas (rooms)', 'Machines and instruments']);
    expect(a.tables[0]!.rows.map((x) => x.cells.slice(0, 1).concat(x.cells[2]!))).toEqual([['PK-01 Labelling room', 'Area cleaning']]);
    // The steps of packing name the machines only: the room counts as used when a machine standing in it was used.
    await t.owner.unsafe(`insert into ${L}.entry_v1 (entry_id, version, equipment_code, type, change, activity_start, activity_end, equipment_master_id) values (94, 1, 'PK-01', 'area_cleaning', 'created', now() - interval '20 days', now() - interval '20 days', $1)`, [ROOM]);
    const areas = async () => (await log()).tables[0]!.rows.length;
    expect(await areas()).toBe(2);
    const [old] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by, issued_at) select 'TIP-OLD', master_version_id, issued_by, now() - interval '11 days' from batches where id = ${b} returning id::int`;
    await t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at) select ${old!.id}, stage, sub, step, round, kind, jsonb_build_object('values', jsonb_build_object('machine', jsonb_build_object('itemId', ${LBL2}::text))), person_id, now() - interval '10 days' from step_events where batch_id = ${b} and kind = 'value' limit 1`;
    expect(await areas()).toBe(1);
    const mine = a.tables[1]!.rows.filter((x) => x.cells[0] === 'LL-01 Labeller 1');
    expect(mine.map((x) => [x.cells[2], x.cells[3], x.cells[5]!.replace(/, .*?IST/, ''), x.verdict ?? null])).toEqual([
      ['Equipment cleaning', 'After batch TIP-BEFORE. No text recorded', 'PRIYA', null],
      ['BREAKDOWN', 'Label sensor did not react. Cause: Loose cable. Work done: Cable fixed. Parts: Cable clamp × 2. Checks after the work: 20 labels checked', 'QA ONE. Released: QA ONE', 'fail'],
      ['General log', 'Glass guard closed. Checklist ticked: Guard closed. NOT ticked: Lamp on', 'Not needed', null]]);
    expect(Object.fromEntries(a.facts)).toMatchObject({ Breakdowns: '1, repaired and released' });
    expect(a.verdict).toBeUndefined();
    await add(93, 'maintenance', 'breakdown', '10 minutes', null, { kind: 'breakdown', description: 'Stopped again' });
    a = await log();
    expect(a).toMatchObject({ verdict: 'fail' });
    expect(Object.fromEntries(a.facts)).toMatchObject({ Breakdowns: '2, 1 not closed' });
    expect(a.tables[1]!.rows.find((x) => x.cells[3] === 'Stopped again')!.cells[2]).toBe('BREAKDOWN: still open');
    expect((await as('op1', 'GET', `/api/batches/${b}/reports/annex-equipment-log/pdf`)).statusCode).toBe(200);
  });
});
