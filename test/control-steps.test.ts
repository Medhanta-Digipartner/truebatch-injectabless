import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { connect, type Sql } from '../server/db.js';
import { links } from '../server/links.js';
import { suiteUrl } from '../server/config.js';
import { findBlock } from '../shared/blocks/index.js';
import { blockProblems } from '../shared/blocks/format.js';
import { LINE_CHECKS } from '../shared/blocks/control.js';
import { evaluate, parseKey, scan, type Value } from '../shared/engine/index.js';
import { masterSchema, type MasterDoc } from '../shared/master/schema.js';
import { call, freshApp, login, proofFor, seedUser, TEST_DATABASE_URL, type TestApp } from './helpers.js';
import { small, tablet } from './engine-fixture.js';

// Client review, 19 Dec 2026: line clearance as a checklist with LEAD's status and the HVAC readings, the right batch and
// material at the right line by their codes, critical parameters, and the reports of the other products attached.

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PVP = id(1), ROOM = id(2), BAL = id(3), VES = id(4), AHU = id(5), ROOM2 = id(6);
const CHECKS = Object.fromEntries(LINE_CHECKS.map((x) => [x, 'yes']));

describe('the codes on the labels', () => {
  it('a code names the batch, material, lot and container; anything else is refused in words', () => {
    const c = scan.materialCode({ batchNo: 'TI1', material: 'RM A|8', lot: '5%X', container: 1 });
    expect(c).toBe('D|TI1|RM%20A%7C8|5%25X|1');
    expect(scan.readMaterials(`${c} D|TI1|M|L|2`)).toEqual([{ batchNo: 'TI1', material: 'RM A|8', lot: '5%X', container: '1' }, { batchNo: 'TI1', material: 'M', lot: 'L', container: '2' }]);
    expect(scan.readMaterials('D|TI1|M|L|2 d|TI1|M|L|2')).toEqual({ error: 'Container 2 of lot L was scanned twice.' });
    for (const bad of ['hello', 'B|TI1|P', 'D|TI1|M|L']) expect(scan.readMaterials(bad)).toMatchObject({ error: expect.stringContaining('is not the code of a dispensed container') });
    expect(scan.readBatch('B|TI1|FG-1')).toEqual({ batchNo: 'TI1', product: 'FG-1' });
    expect(scan.readRoom('R|B-205')).toBe('B-205');
    expect(scan.readRoom(' B-205 ')).toBe('B-205');
  });
});

describe('the new steps: every check of theirs fails when it should', () => {
  const run = (block: { id: string; version: number }, settings: object, values: Record<string, Value>, earlier: object[] = []) =>
    evaluate(small([{ steps: [{ block, settings, ...(earlier.length ? { repeat: 'until' } : {}) }] }]), [], parseKey('0.1.0.1')!, values) as Record<string, { ok: boolean; value?: string; check?: { pass: boolean } }>;
  const q = (value: string, unit: string) => ({ value, unit });
  const lim = (unit: string, low?: string, high?: string) => ({ ...(low ? { low } : {}), ...(high ? { high } : {}), unit });

  it('every block is well made', () => {
    for (const [b, v] of [['line-clearance', 2], ['machine-acceptance', 1], ['batch-at-line', 1], ['material-at-line', 1], ['recipe-select', 1], ['sensor-challenge', 1], ['vehicle', 2], ['dissolve', 2], ['ph-adjust', 2], ['make-up', 2], ['filter-test', 2], ['filtration', 2]] as const) {
      expect([b, findBlock({ id: b, version: v }) && blockProblems(findBlock({ id: b, version: v })!)]).toEqual([b, []]);
    }
  });
  it('line clearance: one "no" of the twelve points fails it', () => {
    expect(run({ id: 'line-clearance', version: 2 }, {}, CHECKS).clearance!.check!.pass).toBe(true);
    for (const x of LINE_CHECKS) expect([x, run({ id: 'line-clearance', version: 2 }, {}, { ...CHECKS, [x]: 'no' }).clearance!.check!.pass]).toEqual([x, false]);
  });
  it('recipe: another number or version on the screen fails', () => {
    const s = { recipe: 'R-OND2', recipeVersion: '3', setPointList: 'x' };
    const v = { recipeRead: 'R-OND2', versionRead: '3', setPoints: 'yes', locked: 'yes' };
    const ok = run({ id: 'recipe-select', version: 1 }, s, v);
    expect([ok.recipeCheck!.check!.pass, ok.versionCheck!.check!.pass, ok.setPointCheck!.check!.pass]).toEqual([true, true, true]);
    expect(run({ id: 'recipe-select', version: 1 }, s, { ...v, recipeRead: 'R-OND4' }).recipeCheck!.check!.pass).toBe(false);
    expect(run({ id: 'recipe-select', version: 1 }, s, { ...v, versionRead: '2' }).versionCheck!.check!.pass).toBe(false);
  });
  it('sensor challenge: one missed challenge fails', () => {
    const s = { sensor: 'x', fault: 'x', reaction: 'x', givenLimit: lim('nos', '3') };
    const v = { given: q('3', 'nos'), caught: q('3', 'nos'), reacted: 'yes', reset: 'yes' };
    expect(run({ id: 'sensor-challenge', version: 1 }, s, v).caughtCheck!.check!.pass).toBe(true);
    expect(run({ id: 'sensor-challenge', version: 1 }, s, { ...v, caught: q('2', 'nos') }).caughtCheck!.check!.pass).toBe(false);
    expect(run({ id: 'sensor-challenge', version: 1 }, s, { ...v, given: q('2', 'nos'), caught: q('2', 'nos') }).givenCheck!.check!.pass).toBe(false);
  });
  it('filtration: the pressure difference is worked out from the two pressures and judged', () => {
    const s = { inletLimit: lim('bar', '0.8', '2.0'), pressureLimit: lim('bar', undefined, '1.0'), flowLimit: lim('L/min', '0.5', '3.0'), temperatureLimit: lim('°C', '15', '25'), timeLimit: lim('min', '10', '120'), filteredLimit: lim('kg', '39', '41') };
    const v = { inlet: q('1.5', 'bar'), outlet: q('0.9', 'bar'), pressure: q('0.7', 'bar'), flow: q('1.2', 'L/min'), temperature: q('21', '°C'), filtered: q('40', 'kg'), start: '2026-12-19T05:00:00Z', end: '2026-12-19T05:40:00Z' };
    const ok = run({ id: 'filtration', version: 2 }, s, v);
    expect(ok.dp).toMatchObject({ ok: true, value: '0.6', check: { pass: true } });
    expect(Object.entries(ok).filter(([, r]) => r.check && !r.check.pass)).toEqual([]);
    expect(run({ id: 'filtration', version: 2 }, s, { ...v, outlet: q('0.1', 'bar') }).dp!.check!.pass).toBe(false);
  });
  it('pH: acid and alkali are totalled and limited each by itself', () => {
    const s = { phLimit: lim('pH', '3.4', '3.8'), acid: 'HCl', alkali: 'NaOH', buffers: '4 and 7', slopeLimit: lim('%', '95', '105'), acidLimit: lim('mL', undefined, '100'), alkaliLimit: lim('mL', undefined, '50') };
    const v = { slope: q('98.7', '%'), ph: q('3.6', 'pH'), temperature: q('22', '°C'), acidAdded: q('0', 'mL'), alkaliAdded: q('60', 'mL') };
    const r = run({ id: 'ph-adjust', version: 2 }, s, v);
    expect([r.phCheck!.check!.pass, r.acidTotal!.check!.pass, r.alkaliTotal!.check!.pass]).toEqual([true, true, false]);
  });
});

describe('links to the other products\' own pages', () => {
  it('their address comes from this product\'s own, never guessed from another host', () => {
    expect(suiteUrl('https://plant.example/oidc', 'https://truebatch-injectables.plant.example/cb')('lims')).toBe('https://lims.plant.example');
    expect(suiteUrl('https://core.example/oidc', 'https://injectables.other/cb')('lims')).toBeUndefined();
  });
});

let t: TestApp;
let provider: Sql;
let M = '', L = '', Q = '', H = '';
const cookies: Record<string, string> = {};
const item = (itemId: string, code: string, name: string) => ({ itemId, code, name, version: 1, active: true });

function master(): MasterDoc {
  const d = tablet();
  const binder = d.stages[0]!;
  d.formula.find((l) => l.key === 'pvp')!.materialItemId = PVP;
  d.stages = [
    { ...binder, key: 'weighing', name: 'Dispensing', uses: [], steps: [binder.steps[0]!] },
    { ...binder, key: 'mix', name: 'Compounding', kind: 'normal', produces: undefined, uses: [], roomTypes: ['Sterile compounding'], machineTypes: ['Compounding vessel'], steps: [
      { key: 'clear', block: { id: 'line-clearance', version: 2 }, checker: true, settings: { ahu: 'UT-AHU-1', temperatureLimit: { low: '18', high: '25', unit: '°C' }, pressureLimit: { low: '10', unit: 'Pa' } } },
      { key: 'accept', block: { id: 'machine-acceptance', version: 1 }, checker: true, settings: {} },
      { key: 'batch', block: { id: 'batch-at-line', version: 1 }, checker: true, settings: {} },
      { key: 'material', block: { id: 'material-at-line', version: 1 }, checker: true, settings: { material: { formula: 'pvp' } } },
      { key: 'yield', block: { id: 'stage-yield', version: 1 }, checker: true, settings: { theoretical: '1.000 kg', yieldLimit: { low: '97.0', high: '100.5', unit: '%' } } },
    ] as never },
  ];
  return masterSchema.parse(JSON.parse(JSON.stringify(d)));
}

beforeAll(async () => {
  t = await freshApp(async (db) => {
    [M, L, Q, H] = ['mms', 'lb', 'qc', 'hist'].map((x) => `${db.schema}_${x}`) as [string, string, string, string];
    await db.owner.unsafe(`
      create schema ${M}; create schema ${L}; create schema ${Q}; create schema ${H};
      create table ${M}.lot_v1 (lot_number text, kind text, material_master_id text, material_code text, product_code text, status text, expiry_date date, retest_date date, qc_report_ref text,
        read_at timestamptz default now(), data_as_of timestamptz default now(), stock numeric, unit text);
      create table ${M}.lot_test_v1 (lot_number text, report_ref text, test text, value numeric, unit text, basis text, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${M}.dispense_v1 (dispense_id uuid default gen_random_uuid(), batch_number text, line_key text, material_code text, material_master_id uuid, lot_number text, container_no int, gross numeric, tare numeric,
        net numeric, unit text, balance_code text, balance_serial text, entry text default 'balance', tolerance_result text default 'within', exception_reason text, qa_decided_by text, weighed_by text default 'OP ONE',
        weighed_at timestamptz default now(), verified_by text, status text default 'dispensed', booth_code text, read_at timestamptz default now(), data_as_of timestamptz default now(), simulated boolean default false,
        product text default 'truebatch_injectables');
      create table ${M}.dispense_lot_pick_v1 (pick_id uuid default gen_random_uuid(), batch_number text, line_key text, material_code text, material_master_id uuid, lot_number text, picked_by text, picked_at timestamptz default now(),
        product text default 'truebatch_injectables', pick_reason text, change_reason text, read_at timestamptz default now(), data_as_of timestamptz default now());
      insert into ${M}.lot_v1 (lot_number, kind, material_master_id, material_code, status, expiry_date, qc_report_ref) values ('PVP-1', 'material', '${PVP}', 'MAT-003', 'approved', '2099-01-31', 'QC-1');
      create table ${L}.equipment_status_v1 (master_id text, code text, kind text, state text, fit_for_use boolean, blockers text[], warnings text[], in_use_batch text, cleaned_at timestamptz, cleaned_by text,
        checked_at timestamptz default now(), read_at timestamptz default now(), data_as_of timestamptz default now(), clean_until timestamptz, calibration_due date, qualification text);
      insert into ${L}.equipment_status_v1 (master_id, code, kind, state, fit_for_use, blockers, warnings, cleaned_at, cleaned_by, clean_until, calibration_due, qualification) values
        ('${ROOM}', 'ST-205', 'room', 'clean', true, '{}', '{}', now() - interval '5 hours', 'SEEMA', now() + interval '2 days', null, 'qualified'), ('${BAL}', 'BAL-01', 'instrument', 'clean', true, '{}', '{}', null, null, null, '2027-01-08', null),
        ('${VES}', 'VES-21', 'equipment', 'clean', true, '{}', '{}', now() - interval '4 hours', 'SEEMA', now() + interval '2 days', '2027-02-01', 'qualified');
      create table ${L}.entry_v1 (entry_id bigint, version int, equipment_code text, equipment_kind text, type text, change text, activity_start timestamptz, activity_end timestamptz, product_code text, batch text,
        equipment_master_id uuid, subtype text, result text, cleaning_agent text, performed_by text, verified_by text, verified_at timestamptz, released_by text);
      insert into ${L}.entry_v1 (entry_id, version, equipment_code, type, change, activity_start, activity_end, batch, equipment_master_id, subtype, result, cleaning_agent, performed_by, verified_by, verified_at) values
        (1, 1, 'ST-205', 'area_cleaning', 'created', now() - interval '6 hours', now() - interval '5 hours', 'TI-BEFORE', '${ROOM}', 'batch_to_batch', null, 'IPA 70 %', 'SEEMA', 'PRIYA', now() - interval '270 minutes'),
        (2, 1, 'VES-21', 'equipment_cleaning', 'created', now() - interval '5 hours', now() - interval '4 hours', 'TI-BEFORE', '${VES}', 'batch_to_batch', null, 'WFI', 'SEEMA', 'PRIYA', now() - interval '230 minutes'),
        (3, 1, 'VES-21', 'steriliser_cycle', 'created', now() - interval '3 hours', now() - interval '2 hours', null, '${VES}', 'sip', 'pass', null, 'SEEMA', 'PRIYA', now() - interval '110 minutes'),
        (4, 1, 'BAL-01', 'calibration', 'created', now() - interval '9 hours', now() - interval '8 hours', null, '${BAL}', null, 'pass', null, 'SEEMA', 'PRIYA', now() - interval '7 hours');
      create table ${Q}.em_v1 (em_id uuid, sample_number text, point_code text, point_name text, point_kind text, room_code text, room_grade text, sampling_kind text, taken_on date, value numeric, unit text, limit_text text,
        level text, excursion_status text, deviation_number text, decision text, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${Q}.coa_v1 (coa_id uuid, coa_number text, sample_number text, lot_number text, item_kind text, item_master_id text, item_code text, item_name text, purpose text, decision text, decided_at timestamptz,
        decided_by text, spec_number text, spec_version int, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${Q}.result_v1 (result_id uuid, coa_id uuid, coa_number text, test_name text, reported text, unit text, limit_text text, analysis_number text, decision text, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${H}.tag_v1 (tag_id int, name text, equipment_id uuid, description text, unit text, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${H}.tag_hourly_v1 (tag_id int, name text, equipment_id uuid, hour timestamptz, avg float8, min float8, max float8, n int, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${H}.cpv_parameter_v1 (batch_number text, equipment_id uuid, tag text, unit text, batch_start timestamptz, batch_end timestamptz, n int, avg float8, min float8, max float8, sd float8, valid_lo float8,
        valid_hi float8, valid_ref text, outside_seconds float8, window_note text, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${H}.excursion_v1 (equipment_id uuid, tag text, unit text, level text, direction text, limit_value float8, start_ts timestamptz, end_ts timestamptz, worst float8, acknowledged_by text, acknowledge_comment text,
        batch_number text, read_at timestamptz default now(), data_as_of timestamptz default now());
      insert into ${H}.tag_v1 (tag_id, name, equipment_id, description, unit) values (1, 'UT-AHU-1.RoomTemp', '${AHU}', 'RoomTemp', '°C'), (2, 'UT-AHU-1.RoomRH', '${AHU}', 'RoomRH', '%'), (3, 'UT-AHU-1.RoomDP', '${AHU}', 'RoomDP', 'Pa'),
        (4, 'VES-21.StirrerSpeed', '${VES}', 'StirrerSpeed', 'rpm');
      insert into ${H}.tag_hourly_v1 (tag_id, name, equipment_id, hour, avg, min, max, n) select x.id, x.name, '${AHU}', date_trunc('hour', now()), x.v, x.v - 0.4, x.v + 0.4, 60
        from (values (1, 'UT-AHU-1.RoomTemp', 20.46), (2, 'UT-AHU-1.RoomRH', 42.1), (3, 'UT-AHU-1.RoomDP', 16.0)) x(id, name, v);
      grant usage on schema ${M}, ${L}, ${Q}, ${H} to truebatch_injectables_app;
      grant select on all tables in schema ${M}, ${L}, ${Q}, ${H} to truebatch_injectables_app;`);
    provider = connect(TEST_DATABASE_URL, { role: 'truebatch_injectables_app', link: true });
    return links({ mms: provider, logbook: provider, lims: provider, historian: provider }, { mms: M, logbook: L, lims: Q, historian: H });
  });
  t.master.products_.push({ ...item('prd-1', 'PRD-001', 'Examplol'), strength: null, dosageForm: 'injection' });
  for (const l of master().formula) t.master.materials_.push({ ...item(l.materialItemId, l.code, l.name), category: null, unit: 'kg' });
  t.master.rooms_.push({ ...item(ROOM, 'ST-205', 'Compounding room'), area: 'Sterile compounding', grade: 'C' }, { ...item(ROOM2, 'ST-208', 'Filling room'), area: 'Aseptic filling', grade: 'B' });
  t.master.equipment_.push({ ...item(BAL, 'BAL-01', 'Balance 60 kg'), kind: 'instrument', type: 'balance', room: 'DSP-01' }, { ...item(VES, 'VES-21', 'Compounding vessel'), kind: 'equipment', type: 'Compounding vessel', room: 'ST-205' },
    { ...item(AHU, 'UT-AHU-1', 'Air handling unit 1'), kind: 'equipment', type: 'AHU', room: null });
  for (const [name, perms] of Object.entries({ author: ['truebatch_injectables.master.author'], issuer: ['truebatch_injectables.batch.issue'], asha: ['truebatch_injectables.batch.operate', 'truebatch_injectables.batch.check'], ravi: ['truebatch_injectables.batch.check'] } as const)) {
    await seedUser(t.owner, name, [...perms]);
    cookies[name] = (await login(t.app, name)).cookie;
  }
});
afterAll(async () => {
  await provider?.end();
  for (const s of [M, L, Q, H]) if (s) await t.owner.unsafe(`drop schema if exists ${s} cascade`);
  await t?.close();
});

const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
async function issue() {
  const res = await as('author', 'POST', '/api/masters', { doc: { ...master(), header: { ...master().header, productItemId: 'prd-1', productCode: 'PRD-001' } } });
  expect(res.statusCode, res.body).toBe(200);
  const { id: v } = res.json() as { id: number };
  for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${v}`;
  const b = await as('issuer', 'POST', '/api/batches', { masterVersionId: v, proof: proofFor('issuer') });
  expect(b.statusCode, b.body).toBe(200);
  return b.json() as { id: number; batchNo: string };
}
type S = { id: string; state: string; values: Record<string, unknown>; source: Record<string, { from: string; shown?: string }>; contentHash: string; problems: string[] };
const stepOf = async (b: number, key: string) => ((await as('asha', 'GET', `/api/batches/${b}`)).json() as { steps: S[] }).steps.find((s) => s.id === key)!;
const record = (b: number, key: string, values: object) => as('asha', 'POST', `/api/batches/${b}/steps/${key}/record`, { values });
const start = (b: number, key: string) => as('asha', 'POST', `/api/batches/${b}/steps/${key}/start`, {});
async function finish(b: number, key: string) {
  const d = await as('asha', 'POST', `/api/batches/${b}/steps/${key}/done`, { proof: proofFor('asha'), contentHash: (await stepOf(b, key)).contentHash });
  expect(d.statusCode, d.body).toBe(200);
  const c = await as('ravi', 'POST', `/api/batches/${b}/steps/${key}/check`, { proof: proofFor('ravi'), contentHash: (await stepOf(b, key)).contentHash });
  expect(c.statusCode, c.body).toBe(200);
}
const problems = async (p: ReturnType<typeof record>) => { const r = await p; return (r.json() as { problems?: string[] }).problems ?? [r.body]; };

describe('a batch through the new steps, linked', () => {
  let b: { id: number; batchNo: string };
  beforeAll(async () => {
    b = await issue();
    const put = (line: string, c: number) => t.owner.unsafe(`insert into ${M}.dispense_v1 (batch_number, line_key, material_code, material_master_id, lot_number, container_no, gross, tare, net, unit, balance_code, balance_serial, verified_by, booth_code)
      values ($1, $2, 'MAT-003', '${PVP}', 'PVP-1', $3, 0.6, 0.1, 0.5, 'kg', 'BAL-01', 'SN', 'OP TWO', 'SD-01')`, [b.batchNo, line, c]);
    await put('pvp', 1); await put('pvp', 2);
    await start(b.id, '0.1.0.1');
    const r = await record(b.id, '0.1.0.1', { dispense: 'mms' });
    expect(r.statusCode, r.body).toBe(200);
    await finish(b.id, '0.1.0.1');
  });

  it('line clearance takes the room\'s status, who accepted its cleaning and the HVAC readings; none of them can be typed', async () => {
    const k = '1.1.0.1';
    await start(b.id, k);
    expect((await record(b.id, k, { room: ROOM })).statusCode).toBe(200);
    const s = await stepOf(b.id, k);
    expect(s.values).toMatchObject({ clean: 'yes', state: 'clean', cleanedBy: 'SEEMA', cleanedCheckedBy: 'PRIYA', qualification: 'qualified', temperature: { value: '20.5', unit: '°C' }, humidity: { value: '42.1', unit: '%RH' }, pressure: { value: '16', unit: 'Pa' } });
    expect(s.source.temperature).toMatchObject({ from: 'historian', shown: expect.stringContaining('UT-AHU-1 (HVAC) RoomTemp') });
    expect(await problems(record(b.id, k, { state: 'clean' }))).toEqual(['Status in LEAD comes from LEAD with the machine or room and cannot be typed']);
    expect((await problems(record(b.id, k, { temperature: '21' }))).join()).toMatch(/Historian/);
    const r = await record(b.id, k, { previous: 'None', ...CHECKS, clean: undefined });
    expect(r.statusCode, r.body).toBe(200);
    await finish(b.id, k);
  });

  it('a machine is accepted on its cleaning, sterilisation and calibration', async () => {
    const k = '1.1.1.1';
    await start(b.id, k);
    const got = await record(b.id, k, { machine: VES });
    expect(got.statusCode, got.body).toBe(200);
    const s = await stepOf(b.id, k);
    expect(s.values).toMatchObject({ cleanedCheckedBy: 'PRIYA', calibrationDue: '2027-02-01', sterilisedOn: expect.stringMatching(/^20/) });
    await record(b.id, k, { labelRight: 'yes', partsRight: 'yes', safetyRight: 'yes', accepted: 'yes' });
    await finish(b.id, k);
  });

  it('the wrong batch, product or area is refused at the line; the right one names what was found', async () => {
    const k = '1.1.2.1';
    await start(b.id, k);
    expect(await problems(record(b.id, k, { scanBatch: 'B|TI-OTHER|PRD-001' }))).toEqual([expect.stringContaining('WRONG BATCH')]);
    expect(await problems(record(b.id, k, { scanBatch: `B|${b.batchNo}|PRD-002` }))).toEqual([expect.stringContaining('WRONG PRODUCT')]);
    expect(await problems(record(b.id, k, { scanRoom: 'R|ST-208' }))).toEqual([expect.stringContaining('WRONG AREA')]);
    expect(await problems(record(b.id, k, { scanRoom: 'R|ST-999' }))).toEqual([expect.stringContaining('is not a room of master data')]);
    expect(await problems(record(b.id, k, { foundBatch: b.batchNo }))).toEqual([expect.stringContaining('cannot be typed')]);
    const r = await record(b.id, k, { scanBatch: `B|${b.batchNo}|PRD-001`, scanRoom: 'R|ST-205', match: 'yes' });
    expect(r.statusCode, r.body).toBe(200);
    expect((await stepOf(b.id, k)).values).toMatchObject({ foundBatch: expect.stringContaining(b.batchNo), foundRoom: expect.stringContaining('ST-205') });
    await finish(b.id, k);
  });

  it('the wrong material, lot, batch or container is refused; every dispensed container must be scanned', async () => {
    const k = '1.1.3.1';
    await start(b.id, k);
    const code = (o: object) => scan.materialCode({ batchNo: b.batchNo, material: 'MAT-003', lot: 'PVP-1', container: 1, ...o });
    expect(await problems(record(b.id, k, { scan: code({ batchNo: 'TI-OTHER' }) }))).toEqual([expect.stringContaining('WRONG BATCH')]);
    expect(await problems(record(b.id, k, { scan: code({ material: 'MAT-001' }) }))).toEqual([expect.stringContaining('WRONG MATERIAL')]);
    expect(await problems(record(b.id, k, { scan: code({ lot: 'PVP-9' }) }))).toEqual([expect.stringContaining('WRONG LOT')]);
    expect(await problems(record(b.id, k, { scan: code({ container: 7 }) }))).toEqual([expect.stringContaining('was not dispensed for')]);
    expect(await problems(record(b.id, k, { scan: code({}) }))).toEqual([expect.stringContaining('1 of 2 containers scanned. Still to scan: container 2 of lot PVP-1')]);
    const r = await record(b.id, k, { scan: `${code({})}\n${code({ container: 2 })}`, scanRoom: 'ST-205', intact: 'yes', match: 'yes' });
    expect(r.statusCode, r.body).toBe(200);
    const s = await stepOf(b.id, k);
    expect(s.values).toMatchObject({ foundLot: 'PVP-1', foundContainers: '2 of 2', foundNet: '0.5 kg + 0.5 kg', foundWeighed: expect.stringContaining('OP ONE, checked by OP TWO') });
    expect(s.source.scan).toMatchObject({ from: 'mms' });
    await finish(b.id, k);
  });

  it('the reports of the other products are listed and open as PDFs, alone and inside the record', async () => {
    await t.owner.unsafe(`insert into ${H}.cpv_parameter_v1 (batch_number, equipment_id, tag, unit, batch_start, batch_end, n, avg, min, max, sd, valid_lo, valid_hi, outside_seconds) values ($1, '${VES}', 'VES-21.StirrerSpeed', 'rpm', now() - interval '2 hours', now(), 120, 120.1, 117, 123, 1, 116, 124, 0)`, [b.batchNo]);
    await t.owner.unsafe(`insert into ${Q}.coa_v1 (coa_id, coa_number, sample_number, lot_number, purpose, decision, decided_at, decided_by) values ('${id(50)}', 'IPR1', 'LS1', $1, 'in_process', 'APPROVED', now(), 'QC'), ('${id(51)}', 'COA1', 'LS2', $1, 'release', 'APPROVED', now(), 'QC')`, [b.batchNo]);
    await t.owner.unsafe(`insert into ${Q}.result_v1 (result_id, coa_id, coa_number, test_name, reported, unit, limit_text, decision) values ('${id(60)}', '${id(50)}', 'IPR1', 'pH', '3.6', '', '3.4 to 3.8', 'APPROVED')`);
    const list = (await as('asha', 'GET', `/api/batches/${b.id}/reports`)).json() as { id: string; title: string; source: string; problem?: string; verdict?: string; steps: string[] }[];
    expect(list.map((x) => [x.id, x.source, x.problem ?? null, x.verdict ?? null])).toEqual([
      ['annex-dispensing', 'MMS', null, 'pass'], ['annex-equipment', 'LEAD', null, 'pass'], ['annex-equipment-log', 'LEAD', null, null], ['annex-qc-IPR1', 'QLIMS', null, 'pass'],
      ['annex-hvac-UT-AHU-1', 'Historian', null, null], ['annex-machine-VES-21', 'Historian', null, 'pass'], ['annex-qc-COA1', 'QLIMS', null, 'pass']]);
    expect(list[0]!.steps).toEqual(['0.1.0.1', '1.1.3.1']);
    for (const x of list) {
      const p = await as('asha', 'GET', `/api/batches/${b.id}/reports/${x.id}/pdf`);
      expect([x.id, p.statusCode, p.headers['content-type']]).toEqual([x.id, 200, 'application/pdf']);
    }
    expect((await as('asha', 'GET', `/api/batches/${b.id}/reports/nope/pdf`)).statusCode).toBe(404);
    expect((await call(t.app, '', 'GET', `/api/batches/${b.id}/reports`)).statusCode).toBe(401);
    for (const u of ['pdf', 'labels/pdf']) expect([u, (await as('asha', 'GET', `/api/batches/${b.id}/${u}`)).statusCode]).toEqual([u, 200]);
  });

  it('a product that does not answer says so in its report, and the record still opens', async () => {
    await t.owner.unsafe(`revoke select on ${Q}.coa_v1 from truebatch_injectables_app`);
    const list = (await as('asha', 'GET', `/api/batches/${b.id}/reports`)).json() as { id: string; problem?: string }[];
    expect(list.find((x) => x.id === 'annex-qc')?.problem).toContain('QLIMS did not answer');
    expect((await as('asha', 'GET', `/api/batches/${b.id}/pdf`)).statusCode).toBe(200);
  });
});
