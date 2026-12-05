import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { pdfJson } from './helpers.js';
import { connect, type Sql } from '../server/db.js';
import { links, namesProduct, type Links } from '../server/links.js';
import { findBlock } from '../shared/blocks/index.js';
import { masterSchema } from '../shared/master/schema.js';
import { batchRefusal, batchView, deviationText, fieldLabel, filedKey, handFields, type BatchEvent } from '../shared/engine/index.js';
import { call, freshApp, handLabels, login, proofFor, seedUser, TEST_DATABASE_URL, type TestApp } from './helpers.js';
import { at, ev, small, tablet, placed } from './engine-fixture.js';
import { inLogbook } from '../shared/engine/picks.js';
import { batchRecordDoc } from '../server/batch-record.js';
import { deviationsRead, loadBatch, recordInput } from '../server/routes/batches.js';

// The shared test master is built from test-only blocks (test/test-blocks.ts).
vi.mock('../shared/blocks/index.js', async (original) => (await import('./test-blocks.js')).withTestBlocks(original as never));

// The links to Deviations, QMS, Logbook and MMS (owner 15 Nov 2026), each read through a fake provider schema in the
// test database with TrueBatch's restricted login, as on the platform: absent (no URL), down (refused or not
// answering: people go on by hand with a second-person check) and ok (pulled, never typed over). And the views
// TrueBatch publishes for the Logbook and Deviations.

let t: TestApp;
let provider: Sql;
const S: Record<'dv' | 'qms' | 'lb' | 'mms' | 'qual', string> = { dv: '', qms: '', lb: '', mms: '', qual: '' };
const cookies: Record<string, string> = {};
const ids: Record<string, number> = {};
const item = (itemId: string, c: string, name: string) => ({ itemId, code: c, name, version: 1, active: true });

beforeAll(async () => {
  t = await freshApp(async (db) => {
    for (const k of Object.keys(S) as (keyof typeof S)[]) S[k] = `${db.schema}_${k}`;
    // The planned and published views, as tables with the same columns (the providers' own contracts).
    await db.owner.unsafe(`
      create schema ${S.dv}; create schema ${S.qms}; create schema ${S.lb}; create schema ${S.mms}; create schema ${S.qual};
      create table ${S.dv}.deviation_v1 (number text, status text, classification text, opened_at timestamptz, closed_at timestamptz, product text, batch text,
        batch_norm text, outcome text, read_at timestamptz default now(), data_as_of timestamptz default now(), title text, source_ref text);
      create table ${S.qms}.change_v1 (number text, status text, title text, products text, qa_approved_at timestamptz, closed_at timestamptz,
        read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${S.lb}.equipment_status_v1 (master_id text, code text, kind text, state text, fit_for_use boolean, blockers text[], warnings text[],
        in_use_batch text, clean_until timestamptz, cleaned_at timestamptz, cleaned_by text, calibration_due date, qualification text,
        checked_at timestamptz default now(), read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${S.mms}.lot_v1 (lot_number text, kind text, material_master_id text, material_code text, product_code text, status text, status_since timestamptz,
        expiry_date date, retest_date date, manufacturer_batch text, supplier_code text, qc_report_ref text, qc_conclusion text,
        read_at timestamptz default now(), data_as_of timestamptz default now(), stock numeric, unit text);
      create table ${S.mms}.lot_test_v1 (lot_number text, report_ref text, test text, specification text, result text, value numeric, unit text, basis text,
        tested_at timestamptz, read_at timestamptz default now(), data_as_of timestamptz default now());
      create table ${S.qual}.protocol_v1 (number text, item_id bigint, master_id text, item_code text, stage text, step text, approved_at timestamptz,
        report_outcome text, report_release text, status_decided text, next_review_due_decided date, report_approved_at timestamptz,
        read_at timestamptz default now(), data_as_of timestamptz default now());
      grant usage on schema ${S.dv}, ${S.qms}, ${S.lb}, ${S.mms}, ${S.qual} to truebatch_injectables_app;
      grant select on all tables in schema ${S.dv}, ${S.qms}, ${S.lb}, ${S.mms}, ${S.qual} to truebatch_injectables_app;
      insert into ${S.qms}.change_v1 (number, status, title, products, qa_approved_at) values
        ('CC-2026-0001', 'implementation', 'New supplier of lactose', 'PRD-001', now()), ('CC-2026-0002', 'qa', 'Press speed', null, null),
        ('CC-2026-0003', 'rejected', 'Drop the coating', null, now()),
        ('CC-2026-0004', 'implementation', 'Larger batch of paracetamol', 'FG-PCM500 Paracetamol 500 mg tablets', now()),
        ('CC-2026-0005', 'closure', 'New sifter screen', null, now());
      insert into ${S.lb}.equipment_status_v1 (master_id, code, kind, state, fit_for_use, blockers, warnings, in_use_batch, cleaned_at, cleaned_by, checked_at) values
        ('eq-str', 'STR-01', 'equipment', 'clean', true, '{}', '{"Use allowed under exception EXC-7"}', null, null, null, now()),
        ('eq-str2', 'STR-02', 'equipment', 'dirty', false, '{"Dirty: clean and verify before the next use.","Calibration overdue."}', '{}', null, null, null, now()),
        ('eq-str3', 'STR-03', 'equipment', 'in use', true, '{}', '{}', 'XB26001', null, null, now()),
        ('eq-str4', 'STR-04', 'equipment', 'clean', true, '{}', '{}', null, null, null, now() - interval '10 minutes'),
        ('eq-bal', 'BAL-01', 'instrument', 'clean', true, '{}', '{}', null, null, null, now()),
        ('eq-rmg', 'RMG-01', 'equipment', 'clean', true, '{}', '{}', null, null, null, now()),
        ('rm-1', 'GRN-01', 'area', 'clean', true, '{}', '{}', null, '2026-11-15 05:30+00', 'CLEANER ONE', now());
      insert into ${S.mms}.lot_v1 (lot_number, kind, material_master_id, material_code, status, expiry_date, retest_date, qc_report_ref) values
        ('API-OK', 'material', 'mat-api', 'MAT-001', 'approved', '2099-01-31', null, 'QC-26-101'),
        ('API-Q', 'material', 'mat-api', 'MAT-001', 'quarantine', '2099-01-31', null, null),
        ('API-EXP', 'material', 'mat-api', 'MAT-001', 'approved', '2020-01-31', null, 'QC-19-001'),
        ('API-RT', 'material', 'mat-api', 'MAT-001', 'approved', '2099-01-31', '2021-06-30', 'QC-20-001'),
        ('API-ASIS', 'material', 'mat-api', 'MAT-001', 'approved', '2099-01-31', null, 'QC-26-102'),
        ('API-NOLOD', 'material', 'mat-api', 'MAT-001', 'approved', '2099-01-31', null, 'QC-26-109'),
        ('LAC-1', 'material', 'mat-lac', 'MAT-002', 'approved', '2099-01-31', null, 'QC-26-103');
      update ${S.mms}.lot_v1 set stock = 25, unit = 'kg' where lot_number = 'API-OK';
      insert into ${S.qual}.protocol_v1 (number, master_id, item_code, stage, report_outcome, next_review_due_decided, report_approved_at) values
        ('MF-2026-0001', 'eq-iso', 'ISO-01', 'media_fill', 'pass', '2099-01-31', now()), ('MF-2026-0002', 'eq-rabs', 'RAB-01', 'media_fill', 'pass', '2099-01-31', now()),
        ('MF-2026-0004', 'rm-a1', 'ASF-01', 'media_fill', 'pass', '2099-01-31', now());
      insert into ${S.mms}.lot_test_v1 (lot_number, report_ref, test, result, value, unit, basis) values
        ('API-OK', 'QC-26-101', 'Assay', '99.1 %', 99.1, '%', 'dried'), ('API-OK', 'QC-26-101', 'LOD', '0.4 %', 0.4, '%', 'as is'),
        ('API-OK', 'QC-26-101', 'Identity', 'complies', null, null, null), ('API-ASIS', 'QC-26-102', 'Assay', '98.0 %', 98.0, '%', 'as is'),
        ('API-NOLOD', 'QC-26-109', 'Assay', '99.0 %', 99.0, '%', 'dried');`);
    provider = connect(TEST_DATABASE_URL, { role: 'truebatch_injectables_app', link: true });
    return links({ deviations: provider, qms: provider, logbook: provider, mms: provider, qual: provider }, { deviations: S.dv, qms: S.qms, logbook: S.lb, mms: S.mms, qual: S.qual });
  });
  t.master.products_.push({ ...item('prd-1', 'PRD-001', 'Examplol 100 mg film-coated tablets'), strength: '100 mg', dosageForm: 'tablet' },
    { ...item('p', 'P', 'P'), strength: null, dosageForm: 'tablet' });
  for (const l of tablet().formula) t.master.materials_.push({ ...item(l.materialItemId, l.code, l.name), category: null, unit: 'kg' });
  t.master.materials_.push({ ...item('m', 'M', 'M'), category: null, unit: 'kg' });
  t.master.equipment_.push(...['', '2', '3', '4', '5'].map((n) => ({ ...item(`eq-str${n}`, `STR-0${n || 1}`, 'Stirrer'), kind: 'equipment' as const, type: 'stirrer', room: 'GRN-01' })),
    { ...item('eq-bal', 'BAL-01', 'Balance 60 kg'), kind: 'instrument', type: 'balance', room: 'DSP-01' },
    { ...item('eq-rmg', 'RMG-01', 'Granulator'), kind: 'equipment', type: 'granulator', room: 'GRN-01' });
  t.master.rooms_.push({ ...item('rm-1', 'GRN-01', 'Granulation room 1'), area: 'granulation', grade: 'D' });
  const people = {
    author: ['truebatch_injectables.master.author'], checker: ['truebatch_injectables.master.check'], quality: ['truebatch_injectables.master.approve'], quality2: ['truebatch_injectables.master.approve'],
    issuer: ['truebatch_injectables.batch.issue'], asha: ['truebatch_injectables.batch.operate', 'truebatch_injectables.batch.check'], ravi: ['truebatch_injectables.batch.check'],
    meera: ['truebatch_injectables.qa.release'], mona: ['truebatch_injectables.qa.release', 'truebatch_injectables.batch.operate'],
    sam: ['truebatch_injectables.batch.supervise'], quinn: ['truebatch_injectables.qc.approve'],
    // Owner decision 20 Nov 2026: decides notes without a number (granted per employee, not by role).
    dina: ['truebatch_injectables.exception.decide'],
  } as const;
  for (const [name, perms] of Object.entries(people)) {
    ids[name] = await seedUser(t.owner, name, [...perms]);
    cookies[name] = (await login(t.app, name)).cookie;
  }
});
afterAll(async () => {
  await provider?.end();
  for (const s of Object.values(S)) if (s) await t.owner.unsafe(`drop schema if exists ${s} cascade`);
  await t?.close();
});

const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
const cut = (schema: string) => t.owner.unsafe(`revoke select on all tables in schema ${schema} from truebatch_injectables_app`);
const restore = (schema: string) => t.owner.unsafe(`grant select on all tables in schema ${schema} to truebatch_injectables_app`);
async function issue(doc: ReturnType<typeof small>) {
  const res = await as('author', 'POST', '/api/masters', { doc });
  expect(res.statusCode).toBe(200);
  const { id } = res.json() as { id: number };
  for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${id}`;
  const b = await as('issuer', 'POST', '/api/batches', { masterVersionId: id, proof: proofFor('issuer') });
  expect(b.statusCode, b.body).toBe(200);
  return b.json() as { id: number; batchNo: string };
}
type StepJson = { id: string; state: string; values: Record<string, unknown>; source: Record<string, { from: string; state?: string; shown?: string }>;
  handFields: { name: string }[]; problems: string[]; contentHash: string; results: Record<string, { ok: boolean; message?: string }> };
const stepOf = async (id: number, key: string) => ((await as('asha', 'GET', `/api/batches/${id}`)).json() as { steps: StepJson[] }).steps.find((s) => s.id === key)!;
const act = (who: string, id: number, key: string, action: string, body: object = {}) => as(who, 'POST', `/api/batches/${id}/steps/${key}/${action}`, body);
// reason: a value changed while the step is out of limits (fix 30 Nov 2026: the weighings here are off target).
const record = (id: number, key: string, values: object, reason?: string) => act('asha', id, key, 'record', { values, ...(reason ? { reason } : {}) });
const sign = async (who: string, id: number, key: string, action: string) => act(who, id, key, action, { proof: proofFor(who), contentHash: (await stepOf(id, key)).contentHash });
const problems = async (p: ReturnType<typeof record>) => ((await p).json() as { problems: string[] }).problems;
const yieldStep = { block: { id: 'stage-yield', version: 1 }, checker: true, settings: { theoretical: '0.100 kg', yieldLimit: { low: '97.0', high: '100.5', unit: '%' } } };

describe('the link client: absent, down (refused or not answering) and ok', () => {
  const reads = (l: Links) => [l.deviations.byNumbers(['DEV-1']), l.qms.change('CC-2026-0001'), l.logbook.status('eq-str'), l.mms.lot('API-OK'), l.qual.mediaFill(['eq-iso'])];

  it('absent: no URL (not licensed, or the link is off) reads nothing', async () => {
    expect((await Promise.all(reads(links()))).map((r) => r.state)).toEqual(['absent', 'absent', 'absent', 'absent', 'absent']);
  });

  it('ok: the rows as the provider has them now, nothing copied', async () => {
    const [d, q, l, m, mf] = await Promise.all(reads(t.app.links));
    expect([d!.state, q!.state, l!.state, m!.state, mf!.state]).toEqual(['ok', 'ok', 'ok', 'ok', 'ok']);
    expect(q).toMatchObject({ value: { number: 'CC-2026-0001', status: 'implementation', title: 'New supplier of lactose' } });
    expect(l).toMatchObject({ value: { code: 'STR-01', fitForUse: true, warnings: ['Use allowed under exception EXC-7'] } });
    expect(m).toMatchObject({ value: { lotNumber: 'API-OK', status: 'approved', tests: [{ test: 'Assay', value: '99.1', basis: 'dried' }, { test: 'LOD', value: '0.4' }] } });
    await t.owner.unsafe(`update ${S.qms}.change_v1 set title = 'Second lactose supplier' where number = 'CC-2026-0001'`);
    expect(await t.app.links.qms.change('CC-2026-0001')).toMatchObject({ value: { title: 'Second lactose supplier' } });
  });

  it('down: a refused read (grant revoked, view missing) or a provider that does not answer', async () => {
    for (const s of Object.values(S)) await cut(s);
    try {
      expect((await Promise.all(reads(t.app.links))).map((r) => r.state)).toEqual(['down', 'down', 'down', 'down', 'down']);
    } finally {
      for (const s of Object.values(S)) await restore(s);
    }
    const gone = links({ deviations: provider, qms: provider, logbook: provider, mms: provider, qual: provider }, { deviations: 'nope', qms: 'nope', logbook: 'nope', mms: 'nope', qual: 'nope' });
    expect((await Promise.all(reads(gone))).map((r) => r.state)).toEqual(['down', 'down', 'down', 'down', 'down']);
    const nowhere = connect('postgres://truebatch_injectables_app:x@127.0.0.1:1/x', { link: true });
    expect((await Promise.all(reads(links({ deviations: nowhere, qms: nowhere, logbook: nowhere, mms: nowhere, qual: nowhere })))).map((r) => r.state)).toEqual(['down', 'down', 'down', 'down', 'down']);
    await nowhere.end();
  });
});

describe('the labels people saw', () => {

  it('a label question shows its label, not its name, wherever it is listed, and whether the link is back or not', () => {
    const weigh = findBlock({ id: 'weigh', version: 1 })!.fields;
    expect(fieldLabel(weigh, 'balance')).toBe('Balance');
    expect(fieldLabel(weigh, 'balance.inService')).toBe('Balance: not tagged out of service, maintenance in date');
    expect(fieldLabel(weigh, 'lot.expiry')).toBe('Lot: expiry or retest date on the label, whichever is first');
    // The same text as the question the operator answered.
    const hand = handFields(weigh, { balance: { from: 'hand', link: 'logbook', state: 'down' }, lot: { from: 'hand', link: 'mms', state: 'absent' } });
    for (const q of hand) expect(fieldLabel(weigh, q.name)).toBe(q.label);
    expect(fieldLabel(weigh, 'balance.unknown')).toBe('balance.unknown');
  });
});

describe('TI-11 LEAD: equipment and rooms fit for use', () => {
  let b: { id: number; batchNo: string };
  beforeAll(async () => {
    b = await issue(small([{ machineTypes: ['stirrer'], steps: [{ block: { id: 'line-clearance', version: 1 }, checker: true, settings: {} },
      { block: { id: 'mix', version: 1 }, settings: {} }, yieldStep] }]));
  });

  it('TI-10 line clearance: the room\'s cleaning facts are pulled from the LEAD and cannot be typed over', async () => {
    await act('asha', b.id, '0.1.0.1', 'start');
    expect((await record(b.id, '0.1.0.1', { room: 'rm-1' })).statusCode).toBe(200);
    const s = await stepOf(b.id, '0.1.0.1');
    expect(s.values).toMatchObject({ room: { code: 'GRN-01' }, clean: 'yes', cleanedBy: 'CLEANER ONE' });
    expect(s.values.cleanedOn).toMatch(/^2026-11-15 05:30/);
    expect(s.source.cleanedBy).toMatchObject({ from: 'logbook' });
    expect(s.handFields).toEqual([]);
    expect(await problems(record(b.id, '0.1.0.1', { cleanedBy: 'SOMEONE ELSE' }))).toEqual(['Cleaned by (name on the label) comes from LEAD and cannot be typed over']);
    expect((await record(b.id, '0.1.0.1', { previousRemoved: 'yes', noOther: 'yes' })).statusCode).toBe(200);
    expect((await sign('asha', b.id, '0.1.0.1', 'done')).statusCode).toBe(200);
  });

  it('TI-11 while the LEAD answers, the machine and room pickers offer only what it has (an empty one names the rest); absent or down, every one', async () => {
    const read = async () => (await as('asha', 'GET', '/api/logbook/items')).json() as { link: string; items: string[]; notFit: Record<string, string> };
    const r = await read();
    expect(r.link).toBe('ok');
    // One not fit for use is marked in the picker with its first blocker's headline (display round 20 Nov).
    expect(r.notFit).toEqual({ 'eq-str2': 'Dirty' });
    expect([...r.items].sort()).toEqual(['eq-bal', 'eq-rmg', 'eq-str', 'eq-str2', 'eq-str3', 'eq-str4', 'rm-1']);
    const stirrers = t.master.equipment_.filter((m) => m.type === 'stirrer');
    const picks = inLogbook(stirrers, r.items);
    expect(picks.offered.map((m) => m.code)).toEqual(['STR-01', 'STR-02', 'STR-03', 'STR-04']);
    // A picker with choices has no note; an empty one names what the Logbook does not have.
    expect(picks.note).toBeNull();
    expect(inLogbook(stirrers.filter((m) => m.code === 'STR-05'), r.items)).toEqual({ offered: [],
      note: 'Not offered, because LEAD does not have it: STR-05. Only what LEAD has can be used while it is linked.' });
    expect(inLogbook(t.master.rooms_, r.items).offered.map((x) => x.code)).toEqual(['GRN-01']);
    await cut(S.lb);
    try {
      expect(await read()).toEqual({ link: 'down', items: [], notFit: {} });
    } finally { await restore(S.lb); }
    expect(inLogbook(stirrers, null)).toEqual({ offered: stirrers, note: null });
    expect((await call(t.app, '', 'GET', '/api/logbook/items')).statusCode).toBe(401);
  });

  it('TI-11 a machine the LEAD says is not fit for use is refused with the LEAD\'s reasons; one in use by another batch too', async () => {
    await act('asha', b.id, '0.1.1.1', 'start');
    expect(await problems(record(b.id, '0.1.1.1', { machine: 'eq-str2' }))).toEqual(['STR-02 is not fit for use (LEAD): Dirty: clean and verify before the next use; Calibration overdue.']);
    expect(await problems(record(b.id, '0.1.1.1', { machine: 'eq-str3' }))).toEqual(['STR-03 is in use by batch XB26001 (LEAD).']);
    expect(await problems(record(b.id, '0.1.1.1', { machine: 'eq-str5' }))).toEqual(['STR-05 is not in LEAD, so it cannot be used.']);
  });

  it('TI-11 F19 the aseptic set-up records the isolator or RABS: refused while the LEAD says it is not fit (glove test, decontamination); taken when fit', async () => {
    t.master.equipment_.push({ ...item('eq-iso', 'ISO-01', 'Isolator'), kind: 'equipment', type: 'Isolator', room: null },
      { ...item('eq-rabs', 'RAB-01', 'RABS'), kind: 'equipment', type: 'RABS', room: null });
    await t.owner.unsafe(`insert into ${S.lb}.equipment_status_v1 (master_id, code, kind, state, fit_for_use, blockers, warnings, checked_at) values
      ('eq-iso', 'ISO-01', 'equipment', 'clean', false, '{"Glove test overdue.","Decontamination expired."}', '{}', now()),
      ('eq-rabs', 'RAB-01', 'equipment', 'clean', true, '{}', '{}', now())`);
    const c = await issue(small([{ steps: [{ block: { id: 'aseptic-ready', version: 2 }, checker: true, settings: {} }, yieldStep] }]));
    await act('asha', c.id, '0.1.0.1', 'start');
    expect(await problems(record(c.id, '0.1.0.1', { isolator: 'eq-iso' }))).toEqual(['ISO-01 is not fit for use (LEAD): Glove test overdue; Decontamination expired.']);
    expect((await record(c.id, '0.1.0.1', { isolator: 'eq-rabs' })).statusCode).toBe(200);
    expect((await stepOf(c.id, '0.1.0.1')).source.isolator).toMatchObject({ from: 'logbook', shown: 'RAB-01: clean' });
  });

  it('TI-11 run 3 H2, H10: a stage names its line\'s room: the line clearance takes only that room, and the isolator or RABS (as any machine) stands in it', async () => {
    t.master.rooms_.push({ ...item('rm-a1', 'ASF-01', 'Aseptic filling room (vials)'), area: 'aseptic filling', grade: 'B' },
      { ...item('rm-a2', 'ASF-02', 'Aseptic filling room (syringes)'), area: 'aseptic filling', grade: 'B' });
    t.master.equipment_.push({ ...item('eq-iso2', 'ISO-02', 'Filling isolator'), kind: 'equipment', type: 'Isolator', room: 'ASF-01' },
      { ...item('eq-rab2', 'RAB-02', 'RABS over the syringe line'), kind: 'equipment', type: 'RABS', room: 'ASF-02' });
    await t.owner.unsafe(`insert into ${S.lb}.equipment_status_v1 (master_id, code, kind, state, fit_for_use, blockers, warnings, checked_at, cleaned_at, cleaned_by) values
      ('rm-a1', 'ASF-01', 'area', 'clean', true, '{}', '{}', now(), now(), 'CLEANER ONE'), ('eq-iso2', 'ISO-02', 'equipment', 'clean', true, '{}', '{}', now(), null, null),
      ('eq-rab2', 'RAB-02', 'equipment', 'clean', true, '{}', '{}', now(), null, null)`);
    const c = await issue(small([{ roomTypes: ['ASF-01'], steps: [{ block: { id: 'line-clearance', version: 1 }, checker: true, settings: {} },
      { block: { id: 'aseptic-ready', version: 3 }, checker: false, settings: {} }, yieldStep] }]));
    await act('asha', c.id, '0.1.0.1', 'start');
    expect(await problems(record(c.id, '0.1.0.1', { room: 'rm-a2' }))).toEqual(['ASF-02 is not one of the rooms this stage allows (ASF-01)']);
    expect((await record(c.id, '0.1.0.1', { room: 'rm-a1', previousRemoved: 'yes', noOther: 'yes' })).statusCode).toBe(200);
    expect((await sign('asha', c.id, '0.1.0.1', 'done')).statusCode).toBe(200);
    await act('asha', c.id, '0.1.1.1', 'start');
    expect(await problems(record(c.id, '0.1.1.1', { isolator: 'eq-rab2' }))).toEqual(['RAB-02 stands in ASF-02 (aseptic filling), not in a room this stage allows (ASF-01): the master names the rooms each stage runs in']);
    expect((await record(c.id, '0.1.1.1', { isolator: 'eq-iso2' })).statusCode).toBe(200);
  });

  it('TI-11 a machine fit for use is pulled with its status: no label questions, no extra check', async () => {
    expect((await record(b.id, '0.1.1.1', { machine: 'eq-str', speed: '300' })).statusCode).toBe(200);
    const s = await stepOf(b.id, '0.1.1.1');
    expect(s.source.machine).toMatchObject({ from: 'logbook', shown: 'STR-01: clean; Use allowed under exception EXC-7' });
    expect(s.handFields).toEqual([]);
    expect((await sign('asha', b.id, '0.1.1.1', 'done')).statusCode).toBe(200);
    expect((await stepOf(b.id, '0.1.1.1')).state).toBe('done');
  });

  it('TI-11 LEAD down or its status too old: the label questions, answered yes, and a second-person check', async () => {
    const c = await issue(small([{ machineTypes: ['stirrer'], steps: [{ block: { id: 'mix', version: 1 }, settings: {} }, yieldStep] }]));
    await act('asha', c.id, '0.1.0.1', 'start');
    expect((await record(c.id, '0.1.0.1', { machine: 'eq-str4', speed: '300' })).statusCode).toBe(200);
    expect((await stepOf(c.id, '0.1.0.1')).source.machine).toEqual({ from: 'hand', link: 'logbook', state: 'down' });
    await cut(S.lb);
    try {
      expect((await record(c.id, '0.1.0.1', { machine: 'eq-str' })).statusCode).toBe(200);
    } finally { await restore(S.lb); }
    const s = await stepOf(c.id, '0.1.0.1');
    expect(s.handFields.map((f) => f.name)).toEqual(['machine.clean', 'machine.calibrated', 'machine.inService', 'machine.qualified']);
    expect(s.problems).toContain('Mixer: the calibration label is in date is not recorded');
    expect(await problems(record(c.id, '0.1.0.1', { 'machine.calibrated': 'no' }))).toEqual(['Mixer: the calibration label is in date: if not, do not use it; use another, or raise a deviation.']);
    expect((await record(c.id, '0.1.0.1', handLabels('machine', 'machine'))).statusCode).toBe(200);
    expect((await sign('asha', c.id, '0.1.0.1', 'done')).statusCode).toBe(200);
    expect((await stepOf(c.id, '0.1.0.1')).state).toBe('done_awaiting_check');
    expect((await sign('asha', c.id, '0.1.0.1', 'check')).json()).toMatchObject({ error: 'own_work' });
    expect((await sign('ravi', c.id, '0.1.0.1', 'check')).statusCode).toBe(200);
    // QA sees every hand entry and why.
    const r = (await as('meera', 'GET', `/api/batches/${c.id}/review`)).json() as { hand: { step: string; field: string; link: string; state: string; personName: string }[] };
    expect(r.hand).toMatchObject([{ step: '0.1.0.1', field: 'machine', link: 'logbook', state: 'down', personName: 'ASHA' }, { field: 'machine', state: 'down' }]);
  });
});

describe('TI-12 MMS: only released, in-date lots of the material; certificate values pulled', () => {
  let b: { id: number; batchNo: string };
  const granulation = () => {
    const d = tablet();
    const g = d.stages[1]!;
    d.stages = [{ ...g, uses: [], steps: [g.steps[0]!, g.steps[2]!, g.steps[6]!] }];
    return d;
  };
  beforeAll(async () => {
    b = await issue(granulation());
    await act('asha', b.id, '0.1.0.1', 'start');
  });

  it.each([
    ['NOPE', 'Lot NOPE is not in MMS.'],
    ['LAC-1', 'Lot LAC-1 is MAT-002 in MMS, not MAT-001 Examplol.'],
    ['API-Q', 'Lot API-Q is in quarantine in MMS: only a released lot may be used.'],
    ['API-EXP', 'Lot API-EXP expired on 31 Jan 2020.'],
    ['API-RT', 'Lot API-RT is past its retest date 30 Jun 2021.'],
    ['API-ASIS', "MMS gives the assay of lot API-ASIS on the as is basis; the master's line is on the dried basis."],
  ])('TI-12 lot %s is refused: %s', async (lot, why) => {
    expect(await problems(record(b.id, '0.1.0.1', { lot }))).toContain(why);
  });

  it('TI-12 run 2 G9: a container issue (version 2) names its container from master data: another material\'s lot is refused', async () => {
    const doc = small([{ steps: [{ block: { id: 'container-issue', version: 2 }, checker: true, settings: { material: { formula: 'vial' }, expected: { header: 'units' } } }, yieldStep] }]);
    const c = await issue({ ...doc, containers: [{ key: 'vial', materialItemId: 'mat-lac', code: 'MAT-002', name: 'Glass vial 3 mL' }] });
    await act('asha', c.id, '0.1.0.1', 'start');
    expect(await problems(record(c.id, '0.1.0.1', { lot: 'API-OK' }))).toContain('Lot API-OK is MAT-001 in MMS, not MAT-002 Glass vial 3 mL.');
    expect((await record(c.id, '0.1.0.1', { lot: 'LAC-1' })).statusCode).toBe(200);
  });

  it('TI-13 a released lot brings its assay and LOD from MMS (pull only): they cannot be typed', async () => {
    expect(await problems(record(b.id, '0.1.0.1', { assay: '99.0' }))).toEqual(['Assay (certificate): record the lot first']);
    expect((await record(b.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '11.000', tare: '0.850' })).statusCode).toBe(200);
    const s = await stepOf(b.id, '0.1.0.1');
    // Engine change 6: the lot's use-by date (expiry or retest, whichever is first) is kept with the step.
    expect(s.values).toMatchObject({ lot: 'API-OK', 'lot.expiry': '2099-01-31', assay: { value: '99.1', unit: '%' }, lod: { value: '0.4', unit: '%' } });
    expect(s.source.lot).toMatchObject({ from: 'mms', shown: 'MMS lot API-OK: approved, expiry 2099-01-31, retest —, QC report QC-26-101' });
    expect(s.source.assay).toMatchObject({ from: 'mms', shown: 'assay 99.1 % (dried), report QC-26-101' });
    expect(s.results.target).toMatchObject({ ok: true });
    expect(s.handFields).toEqual([]);
    expect(await problems(record(b.id, '0.1.0.1', { assay: '101.0' }))).toEqual(['Assay (certificate) comes from MMS and cannot be typed over']);
    expect(await problems(record(b.id, '0.1.0.1', { water: '1.0' }))).toEqual(['Water content (certificate) comes from MMS with the lot and cannot be typed']);
  });

  it('the pick list offers the lots of the material MMS has released and in date', async () => {
    const r = (await as('asha', 'GET', '/api/mms/lots?material=mat-api')).json() as { link: string; lots: { lotNumber: string }[] };
    expect(r).toMatchObject({ link: 'ok' });
    expect(r.lots.map((l) => l.lotNumber)).toEqual(['API-ASIS', 'API-NOLOD', 'API-OK']);
  });

  it('TI-12 MMS down: the lot is typed with its label status and date, refused when expired or not released, and checked', async () => {
    expect((await sign('asha', b.id, '0.1.0.1', 'done')).statusCode).toBe(200);
    await act('asha', b.id, '0.1.1.1', 'start');
    await cut(S.mms);
    try {
      const charge = { lot: 'API-OK', machine: 'eq-rmg', allCharged: 'yes' };
      expect(await problems(record(b.id, '0.1.1.1', { ...charge, 'lot.released': 'yes', 'lot.expiry': '2020-01-31' })))
        .toEqual(['The lot expired or passed its retest date on 31 Jan 2020: it may not be used.']);
      expect(await problems(record(b.id, '0.1.1.1', { ...charge, 'lot.released': 'no', 'lot.expiry': '2099-01-31' })))
        .toEqual(['Lot charged: the label says RELEASED (approved by QC): if not, do not use it; use another, or raise a deviation.']);
      // Loop round 3b (TA260013): a charge takes the lot its line's weighing took (API-OK), typed by hand too.
      expect(await problems(record(b.id, '0.1.1.1', { ...charge, lot: 'API-ASIS', ...handLabels('lot', 'lot') })))
        .toEqual(expect.arrayContaining([expect.stringMatching(/^Lot API-ASIS was not dispensed for .+ in this batch: the weighing took lot API-OK\. Charge the lot weighed\.$/)]));
      expect((await record(b.id, '0.1.1.1', { ...charge, ...handLabels('lot', 'lot') })).statusCode).toBe(200);
    } finally { await restore(S.mms); }
    // The charge step's pick list offers only the lot weighed for its line.
    const offered = (await as('asha', 'GET', `/api/mms/lots?material=mat-api&batch=${b.id}&step=0.1.1.1`)).json() as { lots: { lotNumber: string }[] };
    expect(offered.lots.map((l) => l.lotNumber)).toEqual(['API-OK']);
    expect(await problems(record(b.id, '0.1.1.1', { lot: 'API-ASIS' }))).toEqual([expect.stringMatching(/^Lot API-ASIS was not dispensed for /)]);
    const s = await stepOf(b.id, '0.1.1.1');
    expect(s.source.lot).toEqual({ from: 'hand', link: 'mms', state: 'down' });
    expect(s.values).toMatchObject({ 'lot.released': 'yes', 'lot.expiry': '2099-12-31' });
    const r = (await as('meera', 'GET', `/api/batches/${b.id}/review`)).json() as { hand: { field: string; link: string }[] };
    expect(r.hand).toMatchObject([{ field: 'lot', link: 'mms' }]);
  });

  it('TI-11 a balance is shared by the batches weighing on it: it is no use in equipment_use_v1, so the next weighing on it is not refused', async () => {
    const uses = async (code: string) => (await t.owner.unsafe(`select batch_number from ${t.schema}_report.equipment_use_v1 where equipment_code = $1`, [code])).map((r) => r.batch_number);
    // The weighing above was signed on BAL-01; the charge's mixer is a use of the batch.
    expect(await uses('BAL-01')).toEqual([]);
    expect(await uses('RMG-01')).toEqual([b.batchNo]);
    // Another batch weighs on BAL-01 at once, and the Logbook (its status unchanged: clean, in use by no batch) lets it.
    const other = await issue(granulation());
    await act('asha', other.id, '0.1.0.1', 'start');
    expect((await record(other.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '11.000', tare: '0.850' })).statusCode).toBe(200);
    expect((await stepOf(other.id, '0.1.0.1')).values.balance).toMatchObject({ code: 'BAL-01', type: 'balance' });
    expect(await uses('BAL-01')).toEqual([]);
  });

  // Loop round 2 (1 Dec 2026, TC260014): MMS dispensed another lot than the one first chosen on the unsigned step.
  it('TI-12 a new lot without a certificate value the line does not use: accepted, the previous lot\'s value goes with it', async () => {
    // The API not adjusted for the lot, so the LOD is not used (screen round part 3: an adjusted line is weighed adjusted,
    // the master check refuses its plain quantity; the filler compensates nothing then).
    const d = granulation();
    const w = d.stages[0]!.steps[0]!;
    d.stages[0]!.steps[0] = { ...w, settings: { ...w.settings, target: { formula: (w.settings.target as { formula: string }).formula } } };
    d.formula = d.formula.map(({ adjust: _, ...l }) => l);
    const c = await issue(d);
    await act('asha', c.id, '0.1.0.1', 'start');
    { const r0 = await record(c.id, '0.1.0.1', { lot: 'API-OK' }); expect(r0.statusCode, r0.body).toBe(200); }
    expect((await stepOf(c.id, '0.1.0.1')).values).toMatchObject({ lod: { value: '0.4', unit: '%' } });
    { const r = await record(c.id, '0.1.0.1', { lot: 'API-NOLOD' }); expect(r.statusCode, r.body).toBe(200); }
    const s = await stepOf(c.id, '0.1.0.1');
    expect(s.values).toMatchObject({ lot: 'API-NOLOD', assay: { value: '99.0', unit: '%' } });
    expect(s.values.lod).toBeUndefined();
    expect(s.source.lod).toBeUndefined();
  });

  it('TI-12 a new lot without a certificate value the line uses (LOD, dried basis) is refused with a way out before signing', async () => {
    const c = await issue(granulation());
    await act('asha', c.id, '0.1.0.1', 'start');
    expect((await record(c.id, '0.1.0.1', { lot: 'API-OK' })).statusCode).toBe(200);
    expect(await problems(record(c.id, '0.1.0.1', { lot: 'API-NOLOD' }))).toEqual(['MMS has no loss on drying (certificate) for lot API-NOLOD, and the adjusted quantity of Examplol needs it: use a lot that has it in MMS (a lot already weighed: undo the weighing, with a reason, then weigh the other lot), or raise a deviation.']);
  });

  it('TI-12 a weighing takes no more of a lot than MMS shows available: its stock less what TrueBatch Injectables already dispensed (signed) from it', async () => {
    // API-OK: 25 kg in MMS; 10.150 kg dispensed above (signed done); the other batch's weighing is not signed yet.
    const third = await issue(granulation());
    await act('asha', third.id, '0.1.0.1', 'start');
    expect(await problems(record(third.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '16.000', tare: '0.850' }))).toEqual([
      'Lot API-OK has 14.85 kg available in MMS (25 kg in stock less 10.15 kg already used in TrueBatch Injectables): 15.15 kg cannot be taken from it. Take at most 14.85 kg, or another lot.']);
    expect((await record(third.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '15.000', tare: '0.850' })).statusCode).toBe(200);
    // Bug fix (18 Nov 2026, as TrueBatch Tablets): MMS's stock after the use by all TrueBatch products (lot_v1.stock_after_use,
    // MMS D-70): another product used 12 kg, so 25 − 10.15 − 12 = 2.85 kg is left, in the lot's unit.
    await t.owner.unsafe(`alter table ${S.mms}.lot_v1 add column stock_after_use numeric; update ${S.mms}.lot_v1 set stock_after_use = 2.85 where lot_number = 'API-OK'`);
    try {
      expect(await problems(record(third.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '15.000', tare: '0.850' }))).toEqual([
        'Lot API-OK has 2.85 kg available in MMS (after use in all TrueBatch products): 14.15 kg cannot be taken from it. Take at most 2.85 kg, or another lot.']);
      expect((await record(third.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '3.700', tare: '0.850' }, 'Weighed again: less left')).statusCode).toBe(200);
    } finally {
      await t.owner.unsafe(`alter table ${S.mms}.lot_v1 drop column if exists stock_after_use`);
    }
  });
});

describe('TI-12 a lot typed by hand after an MMS lot', () => {
  it('MMS down: the new lot\'s use-by date is typed from its label, not refused as coming from MMS (the earlier lot\'s)', async () => {
    const d = tablet();
    const g = d.stages[1]!;
    d.stages = [{ ...g, uses: [], steps: [g.steps[0]!, g.steps[2]!, g.steps[6]!] }];
    const x = await issue(d);
    await act('asha', x.id, '0.1.0.1', 'start');
    expect((await record(x.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '1.000', tare: '0.850' })).statusCode).toBe(200);
    expect((await stepOf(x.id, '0.1.0.1')).source['lot.expiry']).toMatchObject({ from: 'mms' });
    await cut(S.mms);
    try {
      const r = await record(x.id, '0.1.0.1', { lot: 'API-ASIS', ...handLabels('lot', 'lot') }, 'Another lot');
      expect(r.statusCode, r.body).toBe(200);
    } finally { await restore(S.mms); }
    const s = await stepOf(x.id, '0.1.0.1');
    expect(s.source.lot).toEqual({ from: 'hand', link: 'mms', state: 'down' });
    expect(s.source['lot.expiry']).toBeUndefined();   // typed from the label, no longer MMS's
    expect(s.values).toMatchObject({ lot: 'API-ASIS', 'lot.expiry': '2099-12-31' });
  });

  it('TI-12 the previous lot\'s date or certificate value is never signed with a new lot: the step waits until they are recorded for it', async () => {
    const d = tablet();
    const g = d.stages[1]!;
    d.stages = [{ ...g, uses: [], steps: [g.steps[0]!, g.steps[2]!, g.steps[6]!] }];
    const x = await issue(d);
    await act('asha', x.id, '0.1.0.1', 'start');
    expect((await record(x.id, '0.1.0.1', { lot: 'API-OK', balance: 'eq-bal', gross: '1.000', tare: '0.850' })).statusCode).toBe(200);
    await cut(S.mms);
    try {
      // Only the lot typed: the step still holds API-OK's use-by date and assay.
      expect((await record(x.id, '0.1.0.1', { lot: 'API-ASIS' }, 'Another lot')).statusCode).toBe(200);
      const stale = await sign('asha', x.id, '0.1.0.1', 'done');
      expect(stale.statusCode).toBe(409);
      expect(JSON.stringify(stale.json())).toMatch(/expiry or retest date on the label, whichever is first is the previous lot's: record it for lot API-ASIS/);
      expect(JSON.stringify(stale.json())).toMatch(/is the previous lot's/);
      // Picking the same lot again is not a new lot.
      { const r = await record(x.id, '0.1.0.1', { ...handLabels('lot', 'lot'), assay: '99.0', lod: '0.5' }, 'The new lot\'s label'); expect(r.statusCode, r.body).toBe(200); }
      expect((await record(x.id, '0.1.0.1', { lot: 'API-ASIS' })).statusCode).toBe(200);
      expect(JSON.stringify((await sign('asha', x.id, '0.1.0.1', 'done')).json())).not.toMatch(/previous lot/);
    } finally { await restore(S.mms); }
  });

  it('TI-12 a lot from MMS after a lot typed by hand (as TrueBatch Tablets, 18 Nov 2026): the typed lot\'s label answers are not asked of it, so the step can be signed; they stay in its history', async () => {
    const d = tablet();
    const g = d.stages[1]!;
    d.stages = [{ ...g, uses: [], steps: [g.steps[0]!, g.steps[2]!, g.steps[6]!] }];
    const x = await issue(d);
    await act('asha', x.id, '0.1.0.1', 'start');
    await cut(S.mms);
    try {
      const r = await record(x.id, '0.1.0.1', { lot: 'API-A', ...handLabels('lot', 'lot'), 'lot.report': 'QC-HAND-1', assay: '99.0', lod: '0.4', balance: 'eq-bal', gross: '10.981', tare: '0.850' });
      expect(r.statusCode, r.body).toBe(200);
    } finally { await restore(S.mms); }
    // MMS answers again: the lot is picked from it.
    { const r = await record(x.id, '0.1.0.1', { lot: 'API-OK' }); expect(r.statusCode, r.body).toBe(200); }
    const s = await stepOf(x.id, '0.1.0.1');
    expect(s.source.lot).toMatchObject({ from: 'mms' });
    expect(s.handFields).toEqual([]);
    // The label answers are not asked for a lot from MMS: the step takes none.
    expect(await problems(record(x.id, '0.1.0.1', { 'lot.released': 'yes' }))).toEqual(['There is no field lot.released']);
    const done = await sign('asha', x.id, '0.1.0.1', 'done');
    expect(done.statusCode, done.body).toBe(200);
    // The typed lot and its label answers stay in the step's history (and the record).
    const h = (await as('asha', 'GET', `/api/batches/${x.id}/steps/0.1.0.1/events`)).json() as { events: { payload: { values?: Record<string, unknown> } }[] };
    expect(h.events.find((e) => e.payload.values?.lot === 'API-A')?.payload.values).toMatchObject({ 'lot.released': 'yes', 'lot.expiry': '2099-12-31', 'lot.report': 'QC-HAND-1' });
    expect((await stepOf(x.id, '0.1.0.1')).values).toMatchObject({ lot: 'API-OK', 'lot.released': 'yes' });
  });
});

describe('TI-21 DIVE: the deviation number and its status come from the DIVE system', () => {
  let b: { id: number; batchNo: string };
  const devs = async () => ((await as('meera', 'GET', `/api/batches/${b.id}`)).json() as { batch: { deviations: { reference: string; open: boolean; status?: string }[]; deviationsLink: string } }).batch;
  beforeAll(async () => {
    b = await issue(small([{ steps: [{ checker: true }, yieldStep] }]));
    await t.owner.unsafe(`insert into ${S.dv}.deviation_v1 (number, status, batch, batch_norm, title) values
      ('DEV-26-0001', 'investigation', '${b.batchNo}', '${b.batchNo.toLowerCase()}', 'pH out of limits'),
      ('DEV-26-0099', 'classification', '${b.batchNo}', '${b.batchNo.toLowerCase()}', 'Label torn'),
      ('DEV-26-0500', 'closed', 'OTHER1', 'other1', 'Another batch')`);
  });

  it('a note\'s reference must be a deviation in the DIVE system; the pick list holds the deviations naming the batch', async () => {
    const picks = (await as('asha', 'GET', `/api/batches/${b.id}/deviations`)).json() as { link: string; deviations: { number: string }[] };
    expect(picks.deviations.map((d) => d.number)).toEqual(['DEV-26-0001', 'DEV-26-0099']);
    expect((await act('asha', b.id, '0.1.0.1', 'note', { text: 'pH 7.4', reference: 'DEV-26-9999' })).json())
      .toMatchObject({ error: 'unknown_deviation', problems: ['DEV-26-9999 is not in the DIVE system: pick one of the deviations of this batch, or check the number.'] });
    expect((await act('asha', b.id, '0.1.0.1', 'note', { text: 'pH 7.4', reference: 'DEV-26-0001' })).statusCode).toBe(200);
  });

  it('TI-21 its status is DIVE\' while the link answers: QA cannot close it by hand, and an unlinked deviation is shown', async () => {
    expect(await devs()).toMatchObject({ deviationsLink: 'ok', deviations: [{ reference: 'DEV-26-0001', open: true, status: 'investigation' }] });
    const note = ((await as('meera', 'GET', `/api/batches/${b.id}/review`)).json() as { deviations: { note: number }[]; unlinked: { number: string }[] });
    expect(note.unlinked.map((d) => d.number)).toEqual(['DEV-26-0099']);
    expect((await as('meera', 'POST', `/api/batches/${b.id}/close-deviation`, { note: note.deviations[0]!.note, reason: 'Closed' })).json())
      .toMatchObject({ problems: ['The status of DEV-26-0001 comes from the DIVE system (now under investigation): it is closed there.'] });
    await t.owner.unsafe(`update ${S.dv}.deviation_v1 set status = 'closed', closed_at = now() where number = 'DEV-26-0001'`);
    expect(await devs()).toMatchObject({ deviations: [{ reference: 'DEV-26-0001', open: false, status: 'closed' }] });
  });

  it('TI-21 release is blocked until DIVE has the deviation closed (the server passes the statuses in)', () => {
    const doc = small([{ steps: [{ checker: true }] }]);
    const events = [ev('started', '0.1.0.1', { min: 1 }), ev('done', '0.1.0.1', { min: 2 }), ev('checked', '0.1.0.1', { person: 2, min: 3 }),
      ev('note', '0.1.0.1', { min: 4, payload: { text: 'pH', reference: 'DEV-26-001' } })];
    const approved: BatchEvent[] = [{ id: 1, kind: 'production_approved', payload: {}, person: 3, at: at(5) }, { id: 2, kind: 'qc_approved', payload: { reportNo: 'QC-1' }, person: 4, at: at(6) }];
    const qa = { id: 9, permissions: ['truebatch_injectables.qa.release'] };
    const release = (status: string) => batchRefusal('release', batchView(doc, events, approved, at(10), new Map([['DEV-26-001', { status, closedAt: null }]])), qa)?.problems ?? null;
    expect(release('investigation')).toEqual(['Deviation DEV-26-001 (Stage 0 › Check a value against limits: pH) is still open in the DIVE system (under investigation): it is closed there first']);
    expect(release('closed')).toBeNull();
    expect(release('rejected')).toBeNull();
  });

  it('TI-21 DIVE down: the number is typed, and a QA person other than the one who typed it closes it by hand', async () => {
    await cut(S.dv);
    try {
      expect((await act('mona', b.id, '0.1.0.1', 'note', { text: 'Second pH reading', reference: 'DEV-PAPER-7' })).statusCode).toBe(200);
      const d = await devs();
      expect(d.deviationsLink).toBe('down');
      const typed = d.deviations.find((x) => x.reference === 'DEV-PAPER-7') as unknown as { note: number; open: boolean };
      expect(typed.open).toBe(true);
      expect((await as('mona', 'POST', `/api/batches/${b.id}/close-deviation`, { note: typed.note, reason: 'Closed on paper' })).json())
        .toMatchObject({ error: 'own_work', problems: ['You typed this deviation number: another QA person closes it.'] });
      expect((await as('meera', 'POST', `/api/batches/${b.id}/close-deviation`, { note: typed.note, reason: 'Closed in the deviation system on 15 Nov' })).statusCode).toBe(200);
      const r = (await as('meera', 'GET', `/api/batches/${b.id}/review`)).json() as { hand: { field: string; link: string; state: string; personName: string }[] };
      expect(r.hand).toMatchObject([{ field: 'reference', link: 'deviations', state: 'down', personName: 'MONA' }]);
    } finally { await restore(S.dv); }
  });
});

describe('TI-02 QMS: a new master version needs a QA-approved change control', () => {
  const draft = async () => {
    const { id } = (await as('author', 'POST', '/api/masters', { doc: placed(tablet()) })).json() as { id: number };
    const hash = async (who: string) => ((await as(who, 'GET', `/api/master-versions/${id}/review`)).json() as { contentHash: string }).contentHash;
    const review = async (who: string, action: string, extra: object = {}) =>
      as(who, 'POST', `/api/master-versions/${id}/${action}`, { proof: proofFor(who), contentHash: await hash(who), ...extra });
    await review('author', 'submit');
    await review('checker', 'pass');
    return { id, review };
  };

  it('TI-02 the change control must be in QMS and approved by QA; its title and approval are kept', async () => {
    const { id, review } = await draft();
    expect((await review('quality', 'approve', { changeControl: 'CC-404' })).json()).toMatchObject({ error: 'unknown_change_control' });
    expect((await review('quality', 'approve', { changeControl: 'CC-2026-0002' })).json())
      .toMatchObject({ error: 'change_not_approved', message: 'CC-2026-0002 is at the step “qa” in ASSURE and not approved by QA: only a QA-approved change control (implementation, closure, closed) can carry a new version.' });
    expect((await review('quality', 'approve', { changeControl: 'CC-2026-0003' })).json()).toMatchObject({ error: 'change_not_approved' });
    expect((await review('quality', 'approve', { changeControl: 'CC-2026-0001' })).statusCode).toBe(200);
    const [e] = await t.owner<{ payload: { source: { changeControl: { from: string; shown: string } } } }[]>`
      select payload from master_events where version_id = ${id} and kind = 'approved'`;
    expect(e!.payload.source.changeControl).toMatchObject({ from: 'qms', shown: expect.stringMatching(/^CC-2026-0001: Second lactose supplier \(implementation, QA approved /) });
    // Pulled from QMS: the approver may make it effective.
    expect((await as('quality', 'POST', `/api/master-versions/${id}/make-effective`, {})).statusCode).toBe(200);
    const picks = (await as('quality', 'GET', '/api/change-controls')).json() as { changes: { number: string }[] };
    expect(picks.changes.map((c) => c.number)).toEqual(['CC-2026-0005', 'CC-2026-0004', 'CC-2026-0001']);
  });

  it('TI-02 only a change control naming the master\'s product is offered and accepted; one naming no product is taken with a warning', async () => {
    const { id, review } = await draft();
    const picks = async () => ((await as('quality', 'GET', `/api/change-controls?version=${id}`)).json() as { changes: { number: string; names: string }[] }).changes.map((c) => [c.number, c.names]);
    // Run 2, G14: those that name the product (by QMS's products, or the code in the title); when none does, those that
    // name no product. Another product whose code starts with this one's (a pack of it) does not name it.
    expect(await picks()).toEqual([['CC-2026-0001', 'yes']]);
    const set = (products: string | null, title: string) => t.owner.unsafe(`update ${S.qms}.change_v1 set products = $1, title = $2 where number = 'CC-2026-0001'`, [products, title]);
    try {
      await set('PRD-001-C5 carton of 5', 'New supplier of lactose');
      expect(await picks()).toEqual([['CC-2026-0005', 'none']]);
      await set(null, 'PRD-001: new supplier of lactose');
      expect(await picks()).toEqual([['CC-2026-0001', 'none']]);
    } finally { await set('PRD-001', 'New supplier of lactose'); }
    expect((await review('quality', 'approve', { changeControl: 'CC-2026-0004' })).json()).toMatchObject({ error: 'other_product',
      message: 'CC-2026-0004 is for FG-PCM500 Paracetamol 500 mg tablets in ASSURE, not for PRD-001 Examplol 100 mg film-coated tablets: pick the change control of this product.' });
    expect((await review('quality', 'approve', { changeControl: 'CC-2026-0005' })).statusCode).toBe(200);
    const [e] = await t.owner<{ payload: { source: { changeControl: { shown: string } } } }[]>`select payload from master_events where version_id = ${id} and kind = 'approved'`;
    expect(e!.payload.source.changeControl.shown).toMatch(/ASSURE names no product: QA checked that it covers PRD-001$/);
    const c = (products: string | null) => ({ number: 'CC', status: 'closed', title: null, qaApprovedAt: 'x', products });
    const prd = { productCode: 'FG-ATV20', productName: 'Atorvastatin calcium tablets 20 mg' };
    expect([c('fg-atv20, FG-ATV40'), c('ATORVASTATIN CALCIUM TABLETS 20 MG'), c('FG-ATV200'), c('FG-ATV20-C5 carton'), c(' '), c(null), c('none'), c(' None '), c('Not product-specific')].map((x) => namesProduct(x, prd))).toEqual(['yes', 'yes', 'no', 'no', 'none', 'none', 'none', 'none', 'none']);
  });

  it('TI-02 QMS down: the number is typed, and another person makes the version effective', async () => {
    const { id, review } = await draft();
    await cut(S.qms);
    try {
      expect((await review('quality', 'approve', { changeControl: 'CC-PAPER-9' })).statusCode).toBe(200);
    } finally { await restore(S.qms); }
    expect((await as('quality', 'POST', `/api/master-versions/${id}/make-effective`, {})).json()).toMatchObject({ error: 'same_person' });
    expect((await as('quality2', 'POST', `/api/master-versions/${id}/make-effective`, {})).statusCode).toBe(200);
  });
});

describe('the views TrueBatch publishes', () => {
  const rep = () => `${t.schema}_report`;
  const columns = async (view: string) => (await t.owner<{ c: string }[]>`
    select column_name || ' ' || data_type as c from information_schema.columns where table_schema = ${rep()} and table_name = ${view} order by ordinal_position`).map((r) => r.c);

  it('batch_fact_v1 and equipment_use_v1 have the names and columns of Batchwright\'s, as the LEAD and DIVE read them', async () => {
    // Batchwright's columns, in its order, as on the platform demo database; then TrueBatch's own manufactured_on, added
    // at the end only (0007), so every reader that selects Batchwright's named columns reads TrueBatch unchanged.
    const batchwright = ['batch_id uuid', 'batch_number text', 'product_code text', 'strength text', 'mbr_version_id uuid', 'family_code text',
      'record_kind text', 'status text', 'issued_at timestamp with time zone', 'completed_at timestamp with time zone', 'released boolean',
      'read_at timestamp with time zone', 'data_as_of timestamp with time zone'];
    expect(await columns('batch_fact_v1')).toEqual([...batchwright, 'manufactured_on date', 'product_name text', 'master_version integer',
      'good_quantity numeric', 'good_unit text', 'yield_percent numeric', 'released_at timestamp with time zone', 'released_by text', 'status_text text']);
    expect(await columns('equipment_use_v1')).toEqual(['batch_number text', 'equipment_code text', 'equipment_type text', 'room_code text', 'step text',
      'started_at timestamp with time zone', 'ended_at timestamp with time zone', 'read_at timestamp with time zone', 'data_as_of timestamp with time zone', 'step_name text',
      // Audit views round 2 (0049): the master-data id of the machine or room.
      'equipment_master_id text']);
    expect(await columns('deviation_note_v1')).toEqual(['note_id bigint', 'source_ref text', 'batch_number text', 'product_code text', 'step text', 'note text',
      'reference text', 'status text', 'noted_at timestamp with time zone', 'read_at timestamp with time zone', 'data_as_of timestamp with time zone',
      // Owner decision 20 Nov 2026 (0025): the decision on a note without a number, and when it was sent to Deviations.
      'decision text', 'sent_at timestamp with time zone',
      // Audit views round 2 (0049): the reason given with the decision, when and by whom.
      'decision_reason text', 'decided_at timestamp with time zone', 'decided_by text']);
  });

  it('the LEAD\'s and DIVE\' own queries read TrueBatch batches, the equipment they used and the notes', async () => {
    const r = rep();
    // The Logbook's batch list (server/batches.ts COLS and IN_PRODUCTION) and "used on".
    const batches = await t.owner.unsafe(`select batch_number, product_code, strength, status, issued_at::text, completed_at::text, coalesce(released, false) as released,
      (completed_at is null and not coalesce(released, false) and status !~* '(complete|review|releas|reject|cancel|clos|destroy|abort)') as in_production
      from ${r}.batch_fact_v1 order by issued_at desc nulls last, batch_number limit 500`);
    expect(batches.length).toBeGreaterThanOrEqual(4);
    expect(batches[0]).toMatchObject({ product_code: 'P', status: 'IN_PRODUCTION', released: false, in_production: true, completed_at: null });
    const used = await t.owner.unsafe(`select distinct batch_number from ${r}.equipment_use_v1 where upper(equipment_code) = any($1) or upper(room_code) = any($1)`, [['STR-01']]);
    expect(used.length).toBeGreaterThanOrEqual(2);
    // Deviations' batch findings (server/readers/batchwright.ts).
    const uses = await t.owner.unsafe(`select batch_number, equipment_code, equipment_type, room_code, step, started_at, ended_at from ${r}.equipment_use_v1 x
      where equipment_code = 'STR-01' order by batch_number, started_at nulls last limit 1000`);
    expect(uses[0]).toMatchObject({ equipment_code: 'STR-01', equipment_type: 'stirrer', room_code: 'GRN-01', step: 's0/t1' });
    expect(uses[0]!.started_at).toBeInstanceOf(Date);
    const facts = await t.owner.unsafe(`select batch_number, product_code, strength, family_code, status, issued_at, completed_at, released from ${r}.batch_fact_v1`);
    expect(facts.length).toBe(batches.length);
    const notes = await t.owner.unsafe(`select source_ref, step, note, reference, status from ${r}.deviation_note_v1 where reference is not null order by note_id`);
    expect(notes.map((n) => [n.reference, n.status])).toEqual([['DEV-26-0001', 'open'], ['DEV-PAPER-7', 'closed']]);
    expect(notes[0]!.source_ref).toMatch(/^truebatch_injectables:note:\d+$/);
    // A deviation filed from a note is titled with where it was written, in words, not the master's keys.
    expect(notes[0]!.step).toBe('Stage 0 › Check a value against limits: pH');
  });

  it('TI-P8 batch_fact_v1.manufactured_on, the date of manufacture, is the plant-time date the first processing step started, not the issue date; null before any step started', async () => {
    const [b] = await t.owner<{ mv: number; by: number }[]>`select master_version_id::int as mv, issued_by::int as by from batches order by id limit 1`;
    const made = async (batchNo: string) => (await t.owner<{ id: number }[]>`
      insert into batches (batch_no, master_version_id, issued_by, issued_at) values (${batchNo}, ${b!.mv}, ${b!.by}, '2026-10-30 10:00+00') returning id::int`)[0]!.id;
    const started = await made('MFG-STARTED');
    await made('MFG-NOT-STARTED');
    // A timer finding before the first start is no start; the first start is 20:00 UTC on 2 Nov, 01:30 on 3 Nov in plant time.
    await t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at) values
      (${started}, 0, 1, 0, 1, 'late', '{"timer":"mfg-test"}', null, '2026-10-31 08:00+00'),
      (${started}, 1, 1, 0, 1, 'started', '{}', ${b!.by}, '2026-11-04 08:00+00'),
      (${started}, 0, 1, 0, 1, 'started', '{}', ${b!.by}, '2026-11-02 20:00+00'),
      (${started}, 0, 1, 0, 1, 'value', '{}', ${b!.by}, '2026-11-02 21:00+00')`;
    const rows = await t.owner.unsafe(`select batch_number, issued_at::date::text as issued, manufactured_on::text from ${rep()}.batch_fact_v1 where batch_number like 'MFG-%' order by batch_number`);
    expect(rows).toEqual([{ batch_number: 'MFG-NOT-STARTED', issued: '2026-10-30', manufactured_on: null }, { batch_number: 'MFG-STARTED', issued: '2026-10-30', manufactured_on: '2026-11-03' }]);
  });

  it('batch_fact_v1 good_quantity, good_unit, yield_percent (owner, 17 Nov 2026): the last reconciliation of units once signed, its current values; null until then', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    const rc = { block: { id: 'unit-reconcile', version: 1 }, settings: {} };
    const doc = small([{ steps: [rc] }, { steps: [{}, rc] }]);
    doc.header.productName = 'Examplazone injection 2 mg/mL, 1 mL prefilled syringe';
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('YLD-1', ${v!.id}, ${u!.id}) returning id::int`;
    const counted = (stage: number, sub: number, step: number, kind: 'value' | 'corrected', good: string, yieldPct: string) => t.owner`
      insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id) values (${b!.id}, ${stage}, ${sub}, ${step}, 1, ${kind},
        ${t.owner.json({ values: { good: { value: good, unit: 'units' } }, results: { yield: { ok: true, value: yieldPct, unit: '%', shown: '' } } })}, ${u!.id})`;
    const done = (stage: number, sub: number, step: number) => t.owner`
      insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id) values (${b!.id}, ${stage}, ${sub}, ${step}, 1, 'done', '{}', ${u!.id})`;
    const fact = async () => (await t.owner.unsafe(`select good_quantity::text, good_unit, yield_percent::text from ${rep()}.batch_fact_v1 where batch_number = 'YLD-1'`))[0];
    // The filling's reconciliation is signed, the inspection's (the last) is not: unknown yet.
    await counted(0, 1, 0, 'value', '1000', '100');
    await done(0, 1, 0);
    await counted(1, 1, 1, 'value', '950', '95');
    expect(await fact()).toEqual({ good_quantity: null, good_unit: 'syringes', yield_percent: null });
    await done(1, 1, 1);
    expect(await fact()).toEqual({ good_quantity: '950', good_unit: 'syringes', yield_percent: '95' });
    // Sent back: null again until it is signed again (as TrueBatch Tablets, 0018).
    await t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id) values (${b!.id}, 1, 1, 1, 1, 'sent_back', '{"reason":"recount"}', ${u!.id})`;
    expect(await fact()).toEqual({ good_quantity: null, good_unit: 'syringes', yield_percent: null });
    await done(1, 1, 1);
    expect(await fact()).toEqual({ good_quantity: '950', good_unit: 'syringes', yield_percent: '95' });
    // A correction counts.
    await counted(1, 1, 1, 'corrected', '948', '94.8');
    expect(await fact()).toEqual({ good_quantity: '948', good_unit: 'syringes', yield_percent: '94.8' });
    // Two sub-batches: their good units added, the yield of the total (948 of 1000 and 500 of 500: 1448 of 1500).
    await counted(1, 2, 1, 'value', '500', '100');
    await done(1, 2, 1);
    expect(await fact()).toEqual({ good_quantity: '1448', good_unit: 'syringes', yield_percent: '96.53' });
    // A product named without its container: units; a master without a reconciliation of units: null.
    const others = await t.owner.unsafe(`select distinct good_unit, good_quantity from ${rep()}.batch_fact_v1 where product_code = 'P' and batch_number <> 'YLD-1'`);
    expect(others).toEqual([{ good_unit: 'units', good_quantity: null }]);
  });

  it('batch_fact_v1 names the product and gives the master version as its number', async () => {
    const [f] = await t.owner.unsafe(`select f.family_code, f.product_name, f.master_version from ${rep()}.batch_fact_v1 f
      join batches b on b.batch_no = f.batch_number join master_versions v on v.id = b.master_version_id order by b.id limit 1`);
    expect(f).toEqual({ family_code: '1', product_name: 'P', master_version: 1 });
  });

  it('material_use_v1 publishes what was dispensed, for MMS to reduce the lot\'s stock: lot, material, net quantity; a correction shows the corrected quantity', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(tablet() as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('MAT-USE-1', ${v!.id}, ${u!.id}) returning id::int`;
    const net = (value: string) => ({ ok: true, value, unit: 'kg', shown: `${value} kg` });
    const e = (step: number, kind: string, payload: object, at: string) => t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at)
      values (${b!.id}, 1, 1, ${step}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id}, ${at})`;
    // Granulation: weigh the API (signed, then its tare corrected) and the lactose (recorded, not signed: not dispensed yet).
    await e(0, 'started', {}, '2026-11-15 08:00+00');
    await e(0, 'value', { values: { lot: 'API-L1', gross: { value: '10.652', unit: 'kg' }, tare: { value: '0.500', unit: 'kg' } }, results: { net: net('10.152') } }, '2026-11-15 08:05+00');
    await e(0, 'done', {}, '2026-11-15 08:06+00');
    await e(1, 'value', { values: { lot: 'LAC-L1' }, results: { net: net('11.800') } }, '2026-11-15 08:10+00');
    const rows = async () => t.owner.unsafe(`select batch_number, lot_number, material_code, material_master_id, quantity::text, unit, dispensed_at, step, status
      from ${rep()}.material_use_v1 where batch_number = 'MAT-USE-1'`);
    expect(await rows()).toEqual([{ batch_number: 'MAT-USE-1', lot_number: 'API-L1', material_code: 'MAT-001', material_master_id: 'mat-api', quantity: '10.152', unit: 'kg',
      dispensed_at: new Date('2026-11-15T08:06:00Z'), step: 'granulation/weigh-api', status: 'dispensed' }]);
    await e(0, 'corrected', { values: { tare: { value: '0.502', unit: 'kg' } }, results: { net: net('10.150') }, reason: 'Tare misread' }, '2026-11-15 08:20+00');
    expect(await rows()).toMatchObject([{ lot_number: 'API-L1', quantity: '10.150', status: 'corrected' }]);
    expect(await columns('material_use_v1')).toEqual(['batch_number text', 'lot_number text', 'material_code text', 'material_master_id text', 'quantity numeric', 'unit text',
      'dispensed_at timestamp with time zone', 'step text', 'event_id bigint', 'status text', 'read_at timestamp with time zone', 'data_as_of timestamp with time zone', 'step_name text', 'from_mms boolean']);
  });

  it('material_use_v1 gives MMS the quantity in the material\'s unit in master data, read at signing: grams exactly in kg; without it, the step\'s unit', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(tablet() as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('MAT-USE-2', ${v!.id}, ${u!.id}) returning id::int`;
    const e = (step: number, kind: string, payload: object) => t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id)
      values (${b!.id}, 1, 1, ${step}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id})`;
    await e(0, 'started', { where: 'Granulation › Weigh a material: Examplol' });
    await e(0, 'value', { values: { lot: 'API-G1' }, results: { net: { ok: true, value: '600.5', unit: 'g', shown: '600.5 g' } } });
    await e(0, 'done', { stockUnit: 'kg' });
    await e(1, 'started', {});
    await e(1, 'value', { values: { lot: 'LAC-G1' }, results: { net: { ok: true, value: '12.5', unit: 'mg', shown: '12.5 mg' } } });
    await e(1, 'done', {});
    const rows = await t.owner.unsafe(`select lot_number, quantity::text, unit, step_name from ${rep()}.material_use_v1 where batch_number = 'MAT-USE-2' order by lot_number`);
    expect(rows).toEqual([{ lot_number: 'API-G1', quantity: '0.6005', unit: 'kg', step_name: 'Granulation › Weigh a material: Examplol' },
      { lot_number: 'LAC-G1', quantity: '12.5', unit: 'mg', step_name: 'Granulation › weigh-lactose' }]);
  });

  it('F20 material_use_v1 publishes containers and closures issued by count: issued less returned, in units, by lot (MMS matches the lot number)', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    const issueStep = (what: string) => ({ block: { id: 'container-issue', version: 1 }, checker: true, settings: { what, expected: { header: 'units' } } });
    const doc = small([{ steps: [issueStep('vials'), issueStep('stoppers')] }]);
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('MAT-USE-3', ${v!.id}, ${u!.id}) returning id::int`;
    const e = (step: number, kind: string, payload: object, at: string) => t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at)
      values (${b!.id}, 0, 1, ${step}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id}, ${at})`;
    const n = (value: string) => ({ value, unit: 'units' });
    // The vials issued and signed; the stoppers recorded, not signed (not issued yet).
    await e(0, 'started', { where: 'Containers and closures › Issue the vials' }, '2026-11-17 08:00+00');
    await e(0, 'value', { values: { lot: 'P26-0012', issued: n('9800') }, results: {} }, '2026-11-17 08:05+00');
    await e(0, 'done', {}, '2026-11-17 08:06+00');
    await e(1, 'value', { values: { lot: 'P26-0013', issued: n('9800') }, results: {} }, '2026-11-17 08:10+00');
    const rows = async () => t.owner.unsafe(`select lot_number, material_code, material_master_id, quantity::text, unit, dispensed_at, step, status, step_name
      from ${rep()}.material_use_v1 where batch_number = 'MAT-USE-3'`);
    expect(await rows()).toEqual([{ lot_number: 'P26-0012', material_code: null, material_master_id: null, quantity: '9800', unit: 'units',
      dispensed_at: new Date('2026-11-17T08:06:00Z'), step: 's0/t0', status: 'dispensed', step_name: 'Containers and closures › Issue the vials' }]);
    // At the end, the count returned unused (a correction of the signed step): MMS gets the rest back.
    await e(0, 'corrected', { values: { returned: n('150') }, results: {}, reason: 'Count returned at the end' }, '2026-11-17 18:00+00');
    expect(await rows()).toMatchObject([{ lot_number: 'P26-0012', quantity: '9650', unit: 'units', status: 'corrected' }]);
  });

  it('run 2 G9 G10 material_use_v1: a version 2 issue names its material (code and id); its count back, once signed, is taken off; a version 1 issue as before', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    const material = { formula: 'vial' };
    const doc = { ...small([{ steps: [{ block: { id: 'container-issue', version: 2 }, checker: true, settings: { material, expected: { header: 'units' } } },
      { block: { id: 'container-return', version: 1 }, checker: true, settings: { material } }] }]),
      containers: [{ key: 'vial', materialItemId: 'mat-vial', code: 'PM-VIAL5', name: 'Glass vial 3 mL' }] };
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('MAT-USE-4', ${v!.id}, ${u!.id}) returning id::int`;
    const e = (step: number, kind: string, payload: object, at: string) => t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at)
      values (${b!.id}, 0, 1, ${step}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id}, ${at})`;
    const n = (value: string) => ({ value, unit: 'units' });
    await e(0, 'value', { values: { lot: 'P26-0012', issued: n('16000') }, results: {} }, '2026-11-17 08:05+00');
    await e(0, 'done', {}, '2026-11-17 08:06+00');
    const rows = async () => t.owner.unsafe(`select lot_number, material_code, material_master_id, quantity::text, unit, data_as_of from ${rep()}.material_use_v1 where batch_number = 'MAT-USE-4'`);
    expect(await rows()).toEqual([{ lot_number: 'P26-0012', material_code: 'PM-VIAL5', material_master_id: 'mat-vial', quantity: '16000', unit: 'units', data_as_of: new Date('2026-11-17T08:06:00Z') }]);
    // The count back recorded, not signed yet: still all issued; signed: the rest goes back to the lot's stock in MMS.
    await e(1, 'value', { values: { returned: n('375') }, results: {} }, '2026-11-17 18:00+00');
    expect(await rows()).toMatchObject([{ quantity: '16000' }]);
    await e(1, 'done', {}, '2026-11-17 18:01+00');
    expect(await rows()).toEqual([{ lot_number: 'P26-0012', material_code: 'PM-VIAL5', material_master_id: 'mat-vial', quantity: '15625', unit: 'units', data_as_of: new Date('2026-11-17T18:01:00Z') }]);
    // The app counts the same (shared/engine/stock.ts).
    const { openSteps, materialUses } = await import('../shared/engine/index.js');
    const events = (await t.owner<{ stage: number; sub: number; step: number; round: number; kind: string; payload: object; at: Date; id: number }[]>`
      select id::int, stage, sub, step, round, kind, payload, at from step_events where batch_id = ${b!.id} order by id`).map((x) => ({ ...x, person: u!.id }));
    expect(materialUses(masterSchema.parse(doc), openSteps(masterSchema.parse(doc), events as never, new Date('2026-11-18T00:00:00Z')).steps).map((x) => x.quantity)).toEqual([n('15625')]);
  });

  it('material_use_v1: plastic granules issued in kg by a version 3 issue and weighed back by a version 2 count back give MMS the kg used (17 Nov 2026)', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    const material = { formula: 'ldpe' };
    const doc = { ...small([{ steps: [{ block: { id: 'container-issue', version: 3 }, checker: true, settings: { material, unit: 'kg', expected: '250 kg' } },
      { block: { id: 'container-return', version: 2 }, checker: true, settings: { material, unit: 'kg' } }] }]),
      containers: [{ key: 'ldpe', materialItemId: 'mat-ldpe', code: 'PM-LDPE', name: 'LDPE granules' }] };
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('MAT-USE-KG', ${v!.id}, ${u!.id}) returning id::int`;
    const e = (step: number, kind: string, payload: object, at: string) => t.owner`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at)
      values (${b!.id}, 0, 1, ${step}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id}, ${at})`;
    const kg = (value: string) => ({ value, unit: 'kg' });
    await e(0, 'value', { values: { lot: 'LDPE-26-004', issued: kg('255.0') }, results: {} }, '2026-11-17 08:05+00');
    await e(0, 'done', { stockUnit: 'kg' }, '2026-11-17 08:06+00');
    await e(1, 'value', { values: { returned: kg('12.5') }, results: {} }, '2026-11-17 18:00+00');
    await e(1, 'done', {}, '2026-11-17 18:01+00');
    const rows = await t.owner.unsafe(`select lot_number, material_code, quantity::text, unit from ${rep()}.material_use_v1 where batch_number = 'MAT-USE-KG'`);
    expect(rows).toEqual([{ lot_number: 'LDPE-26-004', material_code: 'PM-LDPE', quantity: '242.5', unit: 'kg' }]);
  });

  it('equipment_use_v1: one use per batch and machine or room, open across the stages of the batch that name it or may run in its room; another batch, another use; a balance, none', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    // The binder preparation runs in RM-104; the granulation in the Granulation area, RM-104's area; the balance stands in dispensing.
    const doc = tablet();
describe('a note without a number is closed here or sent to DIVE (owner decision 20 Nov 2026)', () => {
  type Exc = { note: number; decision: string; decided?: { personName: string; payload: { reason?: string } } };
  let b: { id: number; batchNo: string };
  const batch = async () => ((await as('dina', 'GET', `/api/batches/${b.id}`)).json() as { batch: { exceptions: Exc[]; contentHash: string } }).batch;
  const row = async (note: number) => (await t.owner.unsafe(`select decision, sent_at from ${t.schema}_report.deviation_note_v1 where note_id = $1`, [note]))[0] as unknown as { decision: string; sent_at: Date | null };
  // Audit views round 2 (0049): the reason given with the decision, when and by whom.
  const decided = async (note: number) => (await t.owner.unsafe(`select decision_reason, decided_at, decided_by, decided_at = coalesce(sent_at, decided_at) as same
    from ${t.schema}_report.deviation_note_v1 where note_id = $1`, [note]))[0] as unknown as { decision_reason: string | null; decided_at: Date | null; decided_by: string | null; same: boolean | null };
  beforeAll(async () => { b = await issue(small([{ steps: [{ checker: true }, yieldStep] }])); });

  it('TI-21 send to DIVE: the view says "sent" with the time, so DIVE files it; only a person holding the permission decides, once', async () => {
    expect((await act('asha', b.id, '0.1.0.1', 'note', { text: 'Binder added late' })).statusCode).toBe(200);
    const [x] = (await batch()).exceptions;
    expect(x).toMatchObject({ decision: 'open' });
    expect(await row(x!.note)).toEqual({ decision: 'open', sent_at: null });
    expect(await decided(x!.note)).toEqual({ decision_reason: null, decided_at: null, decided_by: null, same: null });
    // QA release alone is not the permission.
    expect((await as('meera', 'POST', `/api/batches/${b.id}/send-exception`, { note: x!.note, reason: 'Needs an investigation' })).statusCode).toBe(403);
    // Fix 30 Nov 2026: never in one click: a reason is asked (the screen confirms it in a dialog) and kept with the decision.
    expect((await as('dina', 'POST', `/api/batches/${b.id}/send-exception`, { note: x!.note })).statusCode).toBe(400);
    const sent = await as('dina', 'POST', `/api/batches/${b.id}/send-exception`, { note: x!.note, reason: 'Needs an investigation' });
    expect((await batch()).exceptions).toMatchObject([{ decision: 'sent', decided: { payload: { reason: 'Needs an investigation' } } }]);
    expect(sent.statusCode, sent.body).toBe(200);
    const r = await row(x!.note);
    expect(r.decision).toBe('sent');
    expect(r.sent_at).toBeInstanceOf(Date);
    // Sending is not signed: the person who sent it, by name; decided_at is sent_at.
    expect(await decided(x!.note)).toMatchObject({ decision_reason: 'Needs an investigation', decided_by: 'DINA', same: true });
    expect((await as('dina', 'POST', `/api/batches/${b.id}/close-exception`, { note: x!.note, reason: 'x', proof: proofFor('dina'), contentHash: (await batch()).contentHash })).json())
      .toMatchObject({ problems: ['This note is already sent to DIVE.'] });
    const [audit] = await t.owner`select action from audit_log where object_type = 'batch' and object_id = ${String(b.id)} and action = 'batch.exception_sent'`;
    expect(audit).toBeDefined();
  });

  it('TI-21 close here: reason and e-signature; the view says "closed" and is never sent; a note with a number has no decision', async () => {
    expect((await act('asha', b.id, '0.1.0.1', 'note', { text: 'Sieve screen changed mid-run' })).statusCode).toBe(200);
    expect((await act('asha', b.id, '0.1.0.1', 'note', { text: 'pH', reference: 'DEV-26-0001' })).statusCode).toBe(200);
    const x = (await batch()).exceptions.find((e) => e.decision === 'open')!;
    const res = await as('dina', 'POST', `/api/batches/${b.id}/close-exception`, { note: x.note, reason: 'Same mesh size, documented in the step', proof: proofFor('dina'), contentHash: (await batch()).contentHash });
    expect(res.statusCode, res.body).toBe(200);
    expect(await row(x.note)).toEqual({ decision: 'closed', sent_at: null });
    // Closed here: the reason, the time of the decision and the name printed on its e-signature.
    const d = await decided(x.note);
    expect(d).toMatchObject({ decision_reason: 'Same mesh size, documented in the step', decided_by: 'DINA', same: true });
    expect(d.decided_at).toBeInstanceOf(Date);
    expect((await batch()).exceptions.find((e) => e.note === x.note)).toMatchObject({ decision: 'closed', decided: { personName: 'DINA', payload: { reason: 'Same mesh size, documented in the step' } } });
    const [sig] = await t.owner`select meaning from signatures where object_type = 'batch_event' and object_id = ${(res.json() as { eventId: number }).eventId}`;
    expect(sig).toEqual({ meaning: 'exception_closed' });
    const numbered = await t.owner.unsafe(`select decision, sent_at, decision_reason, decided_at, decided_by from ${t.schema}_report.deviation_note_v1 where batch_number = $1 and reference is not null`, [b.batchNo]);
    expect(numbered).toEqual([{ decision: null, sent_at: null, decision_reason: null, decided_at: null, decided_by: null }]);
    // QA's review lists both decisions.
    const rv = (await as('meera', 'GET', `/api/batches/${b.id}/review`)).json() as { exceptions: Exc[] };
    expect(rv.exceptions.map((e) => e.decision).sort()).toEqual(['closed', 'sent']);
  });
});

    doc.stages[0]!.roomTypes = ['RM-104'];
    doc.stages[1]!.roomTypes = ['Granulation'];
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${u!.id}) returning id::int`;
    const batch = async (no: string) => (await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values (${no}, ${v!.id}, ${u!.id}) returning id::int`)[0]!.id;
    const [b1, b2] = [await batch('EQ-USE-1'), await batch('EQ-USE-2')];
    const room = { itemId: 'rm-104', code: 'RM-104', name: 'Granulation room 4', version: 1, type: 'Granulation', room: 'RM-104', area: 'Granulation' };
    const bal = { itemId: 'eq-bal', code: 'BAL-01', name: 'Balance', version: 1, type: 'Platform balance', room: 'DSP-01', area: 'Dispensing' };
    const e = (b: number, stage: number, sub: number, step: number, kind: string, payload: object, at: string) => t.owner`
      insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at)
      values (${b}, ${stage}, ${sub}, ${step}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id}, ${at})`;
    const closed = (b: number, stage: number, at: string) => t.owner`
      insert into batch_events (batch_id, kind, payload, person_id, at) values (${b}, 'stage_closed', ${t.owner.json({ stage } as never)}, ${u!.id}, ${at})`;
    const rows = (no: string) => t.owner.unsafe(`select equipment_code, step, step_name, started_at, ended_at from ${rep()}.equipment_use_v1
      where batch_number = $1 order by equipment_code`, [no]);
    const ends = async (no: string) => (await rows(no)).map((r) => [r.equipment_code, r.ended_at]);
    await e(b1, 0, 1, 0, 'started', { where: 'Binder solution › Weigh a material: Povidone K30' }, '2026-11-15 08:00+00');
    await e(b1, 0, 1, 0, 'value', { values: { room, balance: bal } }, '2026-11-15 08:01+00');
    await e(b1, 0, 1, 0, 'done', {}, '2026-11-15 08:05+00');
    // The balance the weighing names is no use (shared by the batches weighing on it); the room is, from the time it was
    // recorded on the step, not the step's start (whole-suite run, S17: a room refused until its cleaning was done).
    expect(await rows('EQ-USE-1')).toEqual([
      { equipment_code: 'RM-104', step: 'binder/weigh-pvp', step_name: 'Binder solution › Weigh a material: Povidone K30', started_at: new Date('2026-11-15T08:01:00Z'), ended_at: null }]);
    // The binder preparation closes: the granulation, still to run, may run in RM-104 (its area), so the room stays in use by the
    // batch, not dirty.
    await closed(b1, 0, '2026-11-15 08:30+00');
    expect(await ends('EQ-USE-1')).toEqual([['RM-104', null]]);
    // The granulation names it again, in two sub-batch rows too: still one use, open until the granulation closes.
    await e(b1, 1, 1, 0, 'started', {}, '2026-11-15 09:00+00');
    await e(b1, 1, 1, 0, 'value', { values: { room, balance: bal } }, '2026-11-15 09:01+00');
    await e(b1, 1, 2, 1, 'started', {}, '2026-11-15 09:10+00');
    await e(b1, 1, 2, 1, 'value', { values: { room } }, '2026-11-15 09:11+00');
    await e(b1, 1, 2, 1, 'done', {}, '2026-11-15 09:20+00');
    // Its step is the one that named it last (17 Nov 2026 run, F41): the Logbook's "last used by … (stage › step)".
    const last = `${doc.stages[1]!.key}/${doc.stages[1]!.steps[1]!.key}`;
    expect(await rows('EQ-USE-1')).toMatchObject([{ equipment_code: 'RM-104', step: last, step_name: `${doc.stages[1]!.name} › ${doc.stages[1]!.steps[1]!.key}`,
      started_at: new Date('2026-11-15T08:01:00Z'), ended_at: null }]);
    // Dirty after the last stage that names it.
    await closed(b1, 1, '2026-11-15 10:00+00');
    expect(await ends('EQ-USE-1')).toEqual([['RM-104', new Date('2026-11-15T10:00:00Z')]]);
    await expect(t.owner`insert into batch_events (batch_id, kind, payload, person_id) values (${b1}, 'stage_closed', '{"stage":0}', ${u!.id})`).rejects.toMatchObject({ code: '23505' });
    // Another batch in the same room is another use; rejected before its stages closed, its use ends then.
    await e(b2, 0, 1, 0, 'started', {}, '2026-11-15 11:00+00');
    await e(b2, 0, 1, 0, 'value', { values: { room, balance: bal } }, '2026-11-15 11:01+00');
    expect(await rows('EQ-USE-2')).toMatchObject([{ equipment_code: 'RM-104', started_at: new Date('2026-11-15T11:01:00Z'), ended_at: null }]);
    expect(await ends('EQ-USE-1')).toEqual([['RM-104', new Date('2026-11-15T10:00:00Z')]]);
    await t.owner`insert into batch_events (batch_id, kind, payload, person_id, at) values (${b2}, 'rejected', '{}', ${u!.id}, '2026-11-15 12:00+00')`;
    expect(await ends('EQ-USE-2')).toEqual([['RM-104', new Date('2026-11-15T12:00:00Z')]]);
    // Audit views round 2 (0049): the master-data id the step pulled, so the auditor need not match codes.
    expect(await t.owner.unsafe(`select batch_number, equipment_master_id from ${rep()}.equipment_use_v1 where batch_number like 'EQ-USE-%' and equipment_code = 'RM-104' order by batch_number`))
      .toEqual([{ batch_number: 'EQ-USE-1', equipment_master_id: 'rm-104' }, { batch_number: 'EQ-USE-2', equipment_master_id: 'rm-104' }]);
  });

  it('equipment_use_v1: a room or machine named only in line clearance steps was used by the stage: its step_name is the stage (17 Nov 2026 run, F3)', async () => {
    const [u] = await t.owner<{ id: number }[]>`select id::int from users order by id limit 1`;
    // Every stage starts with a line clearance (step 0); a later step of the stage names the stirrer again.
    const doc = placed(tablet());
    const [v] = await t.owner<{ id: number }[]>`insert into master_versions (version_no, doc, created_by) values (1, ${t.owner.json(doc as never)}, ${u!.id}) returning id::int`;
    const [b] = await t.owner<{ id: number }[]>`insert into batches (batch_no, master_version_id, issued_by) values ('EQ-USE-3', ${v!.id}, ${u!.id}) returning id::int`;
    const e = (stage: number, step: number, kind: string, payload: object, at: string) => t.owner`
      insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id, at)
      values (${b!.id}, ${stage}, 1, ${step}, 1, ${kind}, ${t.owner.json(payload as never)}, ${u!.id}, ${at})`;
    const room = { itemId: 'rm-105', code: 'RM-105', name: 'Compounding room 5', version: 1, type: 'Compounding', room: 'RM-105', area: 'Compounding' };
    const stirrer = { itemId: 'eq-str', code: 'STR-01', name: 'Stirrer', version: 1, type: 'stirrer', room: 'RM-105', area: 'Compounding' };
    // The room in the clearance of the first stage only; the stirrer in its clearance and then in a process step.
    await e(0, 0, 'started', {}, '2026-11-16 08:00+00');
    await e(0, 0, 'value', { values: { room, machine: stirrer } }, '2026-11-16 08:01+00');
    await e(0, 2, 'started', {}, '2026-11-16 08:10+00');
    await e(0, 2, 'value', { values: { machine: stirrer } }, '2026-11-16 08:11+00');
    const rows = await t.owner.unsafe(`select equipment_code, step, step_name from ${rep()}.equipment_use_v1 where batch_number = 'EQ-USE-3' order by equipment_code`);
    const st = doc.stages[0]!;
    expect(st.steps[0]!.block.id).toBe('line-clearance');
    expect(rows).toEqual([
      { equipment_code: 'RM-105', step: `${st.key}/${st.steps[0]!.key}`, step_name: st.name },
      { equipment_code: 'STR-01', step: `${st.key}/${st.steps[2]!.key}`, step_name: `${st.name} › ${st.steps[2]!.key}` }]);
  });

  it('nobody reads the views without a link: the app login itself has no grant', async () => {
    await expect(t.sql.unsafe(`select * from ${rep()}.batch_fact_v1`)).rejects.toMatchObject({ code: '42501' });
  });
});

describe('TI-11 LEAD: an antibiotic\'s line kept for it', () => {
  it('TI-11 after an antibiotic only that product may follow until the LEAD verifies a product-changeover cleaning (its only_product); a view without the column reads as any product', async () => {
    // The stand-in view has no only_product yet (as the Logbook's before it was appended): read as null.
    expect(await t.app.links.logbook.status('eq-str')).toMatchObject({ state: 'ok', value: { code: 'STR-01', onlyProduct: null } });
    await t.owner.unsafe(`alter table ${S.lb}.equipment_status_v1 add column only_product text`);
    try {
      await t.owner.unsafe(`update ${S.lb}.equipment_status_v1 set only_product = 'FG-PWD-EXC1' where master_id = 'eq-str'`);
      const c = await issue(small([{ machineTypes: ['stirrer'], steps: [{ block: { id: 'mix', version: 1 }, settings: {} }, yieldStep] }]));
      await act('asha', c.id, '0.1.0.1', 'start');
      expect(await problems(record(c.id, '0.1.0.1', { machine: 'eq-str' }))).toEqual(
        ['STR-01 was last used for an antibiotic (FG-PWD-EXC1): a product-changeover cleaning is needed in LEAD before P.']);
      // The same product follows: allowed, pulled.
      await t.owner.unsafe(`update ${S.lb}.equipment_status_v1 set only_product = 'P' where master_id = 'eq-str'`);
      expect((await record(c.id, '0.1.0.1', { machine: 'eq-str', speed: '300' })).statusCode).toBe(200);
      expect((await stepOf(c.id, '0.1.0.1')).source.machine).toMatchObject({ from: 'logbook' });
      // Logbook down: by hand, as before.
      await t.owner.unsafe(`update ${S.lb}.equipment_status_v1 set only_product = 'FG-PWD-EXC1' where master_id = 'eq-str'`);
      await cut(S.lb);
      try {
        expect((await record(c.id, '0.1.0.1', { machine: 'eq-str' })).statusCode).toBe(200);
      } finally { await restore(S.lb); }
      expect((await stepOf(c.id, '0.1.0.1')).source.machine).toEqual({ from: 'hand', link: 'logbook', state: 'down' });
    } finally {
      await t.owner.unsafe(`alter table ${S.lb}.equipment_status_v1 drop column only_product`);
    }
  });
});

describe('the aseptic set-up: the line\'s media fill from Qualification (owner, 17 Nov 2026)', () => {
  let c: { id: number; batchNo: string };
  const refusal = async () => problems(record(c.id, '0.1.1.1', { isolator: 'eq-iso3' }));
  const media = (number: string, masterId: string, code: string, outcome: string, due: string, approvedDaysAgo: number) => t.owner.unsafe(`
    insert into ${S.qual}.protocol_v1 (number, master_id, item_code, stage, report_outcome, next_review_due_decided, report_approved_at)
    values ('${number}', '${masterId}', '${code}', 'media_fill', '${outcome}', ${due}, now() - interval '${approvedDaysAgo} days')`);
  beforeAll(async () => {
    t.master.rooms_.push({ ...item('rm-a3', 'ASF-03', 'Aseptic filling room (ampoules)'), area: 'aseptic filling', grade: 'B' });
    t.master.equipment_.push({ ...item('eq-iso3', 'ISO-03', 'Ampoule isolator'), kind: 'equipment', type: 'Isolator', room: 'ASF-03' });
    await t.owner.unsafe(`insert into ${S.lb}.equipment_status_v1 (master_id, code, kind, state, fit_for_use, blockers, warnings, checked_at, cleaned_at, cleaned_by) values
      ('eq-iso3', 'ISO-03', 'equipment', 'clean', true, '{}', '{}', now(), null, null), ('rm-a3', 'ASF-03', 'area', 'clean', true, '{}', '{}', now(), now(), 'CLEANER ONE')`);
    c = await issue(small([{ roomTypes: ['ASF-03'], steps: [{ block: { id: 'line-clearance', version: 1 }, checker: true, settings: {} },
      { block: { id: 'aseptic-ready', version: 4 }, checker: false, settings: {} }, yieldStep] }]));
    await act('asha', c.id, '0.1.0.1', 'start');
    expect((await record(c.id, '0.1.0.1', { room: 'rm-a3', previousRemoved: 'yes', noOther: 'yes' })).statusCode).toBe(200);
    const done = await sign('asha', c.id, '0.1.0.1', 'done');
    expect(done.statusCode, done.body).toBe(200);
    await act('asha', c.id, '0.1.1.1', 'start');
  });

  it('Qualification down: the media fill is typed as before (a past date refused) and marked typed by hand for QA\'s review', async () => {
    await cut(S.qual);
    try {
      expect((await record(c.id, '0.1.1.1', { isolator: 'eq-iso3' })).statusCode).toBe(200);
      expect(await problems(record(c.id, '0.1.1.1', { apsDue: '2020-01-31' }))).toEqual(['Line media fill next due: 31 Jan 2020 has passed: the item may not be used (re-sterilise or replace it).']);
      expect((await record(c.id, '0.1.1.1', { apsReport: 'MF-PAPER-9', apsDue: '2099-01-31' })).statusCode).toBe(200);
    } finally { await restore(S.qual); }
    const s = await stepOf(c.id, '0.1.1.1');
    expect(s.values).toMatchObject({ apsReport: 'MF-PAPER-9', apsDue: '2099-01-31' });
    expect([s.source.apsReport, s.source.apsDue]).toEqual([{ from: 'hand', link: 'qual', state: 'down' }, { from: 'hand', link: 'qual', state: 'down' }]);
    const r = (await as('meera', 'GET', `/api/batches/${c.id}/review`)).json() as { hand: { field: string; link: string; state: string }[] };
    expect(r.hand.filter((h) => h.link === 'qual').map((h) => `${h.field} ${h.state}`).sort()).toEqual(['apsDue down', 'apsReport down']);
  });

  it('refused while Qualification has no approved media fill of the machine or its room, the last one failed, or its next date has passed', async () => {
    expect(await refusal()).toEqual(['Qualification has no approved media fill of ISO-03 or ASF-03: no aseptic work on this line until one has passed.']);
    // While Qualification answers the media fill is not typed: it comes with the machine.
    expect(await problems(record(c.id, '0.1.1.1', { apsReport: 'MF-PAPER-10' }))).toEqual(
      ['Line media fill report comes from Qualification: record the isolator, RABS or blow-fill-seal machine, and the line\'s media fill comes with it']);
    // Not yet approved: not counted.
    await t.owner.unsafe(`insert into ${S.qual}.protocol_v1 (number, master_id, item_code, stage, report_outcome) values ('MF-2026-0009', 'eq-iso3', 'ISO-03', 'media_fill', null)`);
    expect(await refusal()).toEqual(['Qualification has no approved media fill of ISO-03 or ASF-03: no aseptic work on this line until one has passed.']);
    await media('MF-2026-0010', 'eq-iso3', 'ISO-03', 'pass', `(now() at time zone 'Asia/Kolkata')::date - 1`, 30);
    expect(await refusal()).toEqual([expect.stringMatching(/^The media fill of ISO-03 or ASF-03 was due on .+ \(Qualification MF-2026-0010\): no aseptic work on this line until it is repeated\.$/)]);
    await media('MF-2026-0011', 'rm-a3', 'ASF-03', 'fail', 'null', 2);
    expect(await refusal()).toEqual(['The last media fill of ISO-03 or ASF-03 failed (Qualification MF-2026-0011): no aseptic work on this line until one has passed.']);
  });

  it('the latest passed media fill of the line is pulled with its report number and next date, and cannot be typed over', async () => {
    await media('MF-2026-0012', 'rm-a3', 'ASF-03', 'pass_conditions', `(now() at time zone 'Asia/Kolkata')::date + 150`, 1);
    expect((await record(c.id, '0.1.1.1', { isolator: 'eq-iso3' })).statusCode).toBe(200);
    const s = await stepOf(c.id, '0.1.1.1');
    expect(s.values.apsReport).toBe('MF-2026-0012');
    expect(s.values.apsDue).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(s.source.apsReport).toMatchObject({ from: 'qual', shown: expect.stringMatching(/^Qualification media fill MF-2026-0012 of ASF-03: pass with conditions, next \d{4}-\d{2}-\d{2}$/) });
    expect(s.source.apsDue).toMatchObject({ from: 'qual' });
    expect(await problems(record(c.id, '0.1.1.1', { apsReport: 'MF-PAPER-9' }))).toEqual(['Line media fill report comes from Qualification and cannot be typed over']);
    expect(await problems(record(c.id, '0.1.1.1', { apsDue: '2099-12-31' }))).toEqual(['Line media fill next due comes from Qualification and cannot be typed over']);
  });
});

describe('gap 6: the deviation number DIVE gave a note written without one (owner, 17 Nov 2026)', () => {
  let b: { id: number; batchNo: string };
  type Dev = { note: number; reference: string; open: boolean; status?: string; filed?: boolean; typed?: boolean };
  const devs = async () => ((await as('meera', 'GET', `/api/batches/${b.id}`)).json() as { batch: { deviations: Dev[]; deviationsLink: string } }).batch;
  beforeAll(async () => {
    b = await issue(small([{ steps: [{ checker: true }, yieldStep] }]));
  });

  it('read by its source_ref ("truebatch_injectables:note:<note id>", as DIVE files it): shown with its number and status, and release waits until it is closed there', async () => {
    expect((await act('asha', b.id, '0.1.0.1', 'note', { text: 'Stirrer stopped for 2 minutes' })).statusCode).toBe(200);
    const [n] = await t.owner<{ id: number }[]>`select id::int from step_events where batch_id = ${b.id} and kind = 'note'`;
    // Not filed yet: a note, no deviation.
    expect((await devs()).deviations).toEqual([]);
    await t.owner.unsafe(`insert into ${S.dv}.deviation_v1 (number, status, batch, batch_norm, title, source_ref) values
      ('DEV-2026-0040', 'classification', '${b.batchNo}', '${b.batchNo.toLowerCase()}', 'Stirrer stopped', 'truebatch_injectables:note:${n!.id}'),
      ('DEV-2026-0041', 'closed', 'OTHER2', 'other2', 'Tablets note of the same id', 'truebatch:note:${n!.id}')`);
    const d = (await devs()).deviations;
    expect(d).toMatchObject([{ note: n!.id, reference: 'DEV-2026-0040', filed: true, open: true, status: 'classification' }]);
    expect(deviationText(d[0]!)).toBe('DEV-2026-0040 (filed in DIVE from this note) · waiting for classification (DIVE)');
    const r = (await as('meera', 'GET', `/api/batches/${b.id}/review`)).json() as { deviations: Dev[]; unlinked: { number: string }[] };
    expect(r.deviations.map((d) => d.reference)).toEqual(['DEV-2026-0040']);
    // It is the note's deviation, no longer one "no note links".
    expect(r.unlinked).toEqual([]);
    // QA cannot close it by hand: its status is Deviations'.
    expect((await as('meera', 'POST', `/api/batches/${b.id}/close-deviation`, { note: n!.id, reason: 'Closed' })).json())
      .toMatchObject({ problems: ['The status of DEV-2026-0040 comes from the DIVE system (now waiting for classification): it is closed there.'] });
    // The batch record names it.
    const l = (await loadBatch(t.sql, b.id))!;
    const pdf = pdfJson(batchRecordDoc({ ...await recordInput(t.sql, l), deviationsRead: (await deviationsRead(t.app, l)).read }, 'QA'));
    expect(pdf).toContain('"DEV-2026-0040 (filed in DIVE from this note)"');
    expect(pdf).toContain('deviation DEV-2026-0040 (filed in DIVE from this note) · waiting for classification (DIVE): Stirrer stopped for 2 minutes');
    expect(pdf).toContain('OPEN: waiting for classification in the DIVE system');
    await t.owner.unsafe(`update ${S.dv}.deviation_v1 set status = 'closed', closed_at = now() where number = 'DEV-2026-0040'`);
    expect((await devs()).deviations).toMatchObject([{ reference: 'DEV-2026-0040', open: false, status: 'closed' }]);
  });

  it('whole-suite run, S14: QA release through the API is refused while the deviation DIVE filed from a note of this batch is open; closed there, it goes through', async () => {
    const c = await issue(small([{ steps: [{}, yieldStep] }]));
    await act('asha', c.id, '0.1.0.1', 'start');
    await record(c.id, '0.1.0.1', { reading: '6.0' });
    expect((await sign('asha', c.id, '0.1.0.1', 'done')).statusCode).toBe(200);
    // The note written on the step, without a number (as TI260014's refused room).
    expect((await act('asha', c.id, '0.1.0.1', 'note', { text: 'Room refused at line clearance' })).statusCode).toBe(200);
    await act('asha', c.id, '0.1.1.1', 'start');
    await record(c.id, '0.1.1.1', { output: '0.099', samples: '0.000', rejects: '0.001' });
    expect((await sign('asha', c.id, '0.1.1.1', 'done')).statusCode).toBe(200);
    expect((await sign('ravi', c.id, '0.1.1.1', 'check')).statusCode).toBe(200);
    const batchSign = async (who: string, action: string, extra: object = {}) => as(who, 'POST', `/api/batches/${c.id}/${action}`,
      { proof: proofFor(who), contentHash: ((await as('meera', 'GET', `/api/batches/${c.id}`)).json() as { batch: { contentHash: string } }).batch.contentHash, ...extra });
    expect((await batchSign('sam', 'production-approve')).statusCode).toBe(200);
    expect((await batchSign('quinn', 'qc-approve', { reportNo: 'QC-26-0045', emReview: 'EM-26-0045: no excursion' })).statusCode).toBe(200);
    // Deviations files it from the note (its source_ref names the note): open, so release waits.
    const [n] = await t.owner<{ id: number }[]>`select id::int from step_events where batch_id = ${c.id} and kind = 'note'`;
    await t.owner.unsafe(`insert into ${S.dv}.deviation_v1 (number, status, batch, batch_norm, title, source_ref) values
      ('DEV-2026-0045', 'classification', '${c.batchNo}', '${c.batchNo.toLowerCase()}', 'Room refused', 'truebatch_injectables:note:${n!.id}')`);
    const held = await batchSign('meera', 'release');
    expect(held.statusCode).toBe(409);
    expect(held.json()).toMatchObject({ problems: ['Deviation DEV-2026-0045 (Stage 0 › Check a value against limits: pH) is still open in the DIVE system (waiting for classification): it is closed there first'] });
    // The view names the note by the same ref Deviations filed it under (S22).
    expect(await t.owner.unsafe(`select source_ref from ${t.schema}_report.deviation_note_v1 where note_id = $1`, [n!.id])).toEqual([{ source_ref: `truebatch_injectables:note:${n!.id}` }]);
    await t.owner.unsafe(`update ${S.dv}.deviation_v1 set status = 'closed', closed_at = now() where number = 'DEV-2026-0045'`);
    expect((await batchSign('meera', 'release')).statusCode).toBe(200);
  });

  it('release is refused while the filed deviation is open (the server passes it in under the note)', () => {
    const doc = small([{ steps: [{ checker: true }] }]);
    const note = ev('note', '0.1.0.1', { min: 4, payload: { text: 'Stirrer stopped' } });
    const events = [ev('started', '0.1.0.1', { min: 1 }), ev('done', '0.1.0.1', { min: 2 }), ev('checked', '0.1.0.1', { person: 2, min: 3 }), note];
    const approved: BatchEvent[] = [{ id: 1, kind: 'production_approved', payload: {}, person: 3, at: at(5) }, { id: 2, kind: 'qc_approved', payload: { reportNo: 'QC-1' }, person: 4, at: at(6) }];
    const qa = { id: 9, permissions: ['truebatch_injectables.qa.release'] };
    const release = (read: Map<string, { status: string; closedAt: null; number?: string }> | null) => batchRefusal('release', batchView(doc, events, approved, at(10), read), qa)?.problems ?? null;
    expect(release(new Map([[filedKey(note.id), { status: 'investigation', closedAt: null, number: 'DEV-2026-0040' }]])))
      .toEqual(['Deviation DEV-2026-0040 (Stage 0 › Check a value against limits: pH) is still open in the DIVE system (under investigation): it is closed there first']);
    expect(release(new Map([[filedKey(note.id), { status: 'closed', closedAt: null, number: 'DEV-2026-0040' }]]))).toBeNull();
    // Deviations down or absent: the note is an exception of the record, decided here first (owner decision 20 Nov 2026).
    expect(release(null)).toEqual(['Deviation note “Stirrer stopped” (Stage 0 › Check a value against limits: pH) waits for a decision: close it here or send it to DIVE']);
  });

  it('DIVE down: the filed number is not shown (never stale); a number typed with a note says "typed by hand"', async () => {
    await cut(S.dv);
    try {
      expect((await devs())).toMatchObject({ deviationsLink: 'down', deviations: [] });
      expect((await act('mona', b.id, '0.1.0.1', 'note', { text: 'Second stop', reference: 'DEV-PAPER-9' })).statusCode).toBe(200);
      const d = await devs();
      expect(d.deviations).toMatchObject([{ reference: 'DEV-PAPER-9', open: true, typed: true }]);
      expect(d.deviations[0]!.filed).toBeUndefined();
      expect(deviationText(d.deviations[0]!)).toBe('DEV-PAPER-9 (typed by hand) · open');
    } finally { await restore(S.dv); }
  });

  it('the batch record PDF shows the number and status on the step where the note was written, and a typed number as typed by hand', async () => {
    const l = (await loadBatch(t.sql, b.id))!;
    const note = l.events.find((e) => e.kind === 'note' && !e.payload.reference)!;
    const pdf = pdfJson(batchRecordDoc({ ...await recordInput(t.sql, l), deviationsRead: new Map([[filedKey(note.id), { status: 'capa', closedAt: null, number: 'DEV-2026-0040' }]]) }, 'QA'));
    expect(pdf).toContain('deviation DEV-2026-0040 (filed in DIVE from this note) · waiting for its CAPA (DIVE): Stirrer stopped for 2 minutes');
    expect(pdf).toContain('deviation DEV-PAPER-9 (typed by hand) · open: Second stop');
    expect(pdf).toContain('OPEN: waiting for its CAPA in the DIVE system');
  });
});
