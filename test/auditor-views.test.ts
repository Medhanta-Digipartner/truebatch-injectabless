import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { call, freshApp, login, proofFor, seedUser, type TestApp } from './helpers.js';
import { small } from './engine-fixture.js';
import { findBlock } from '../shared/blocks/index.js';
import { PACKING_PLAN } from '../packing/migrate.js';

// Release 1.28.42 (auditor views round 2): filter_integrity_v1 and filtration_v1 (request 3), inspection_v1 (request 12)
// and step_signature_v1 (request 21), read from the step events and signatures as the record keeps them. The events are
// written here as the routes write them (the routes' own tests are elsewhere), as in steriliser-cycles.test.ts.

let t: TestApp;
const cookies: Record<string, string> = {};
const ids: Record<string, number> = {};
beforeAll(async () => {
  t = await freshApp();
  t.master.products_.push({ itemId: 'p', code: 'P', name: 'P', version: 1, active: true, strength: null, dosageForm: 'injection' });
  t.master.materials_.push({ itemId: 'm', code: 'M', name: 'M', version: 1, active: true, category: null, unit: 'kg' });
  for (const [name, perms] of Object.entries({ author: ['truebatch_injectables.master.author'], issuer: ['truebatch_injectables.batch.issue'], oper: [], chkr: [] } as const)) {
    ids[name] = await seedUser(t.owner, name, [...perms]);
    cookies[name] = (await login(t.app, name)).cookie;
  }
});
afterAll(async () => { await t?.close(); });

const as = (who: string, method: 'GET' | 'POST', url: string, body?: object) => call(t.app, cookies[who]!, method, url, body);
const lim = (low?: string, high?: string, unit = '') => ({ ...(low ? { low } : {}), ...(high ? { high } : {}), unit });
const steps = [
  { block: { id: 'filter-test', version: 1 }, checker: true, settings: { test: 'bubble point', resultUnit: 'bar g', makerLimit: '3.2 bar g', wettedWith: 'water', temperatureRange: lim('15', '25', '°C') } },
  { block: { id: 'filtration', version: 1 }, checker: true, settings: { pressureLimit: lim(undefined, '2', 'bar') } },
  { block: { id: 'visual-inspect', version: 1 }, checker: true, settings: {} },
  { block: { id: 'leak-test-100', version: 1 }, checker: false, settings: { rejectLimit: lim(undefined, '0.5', '%') } },
  { block: { id: 'aql-sample', version: 1 }, checker: true, settings: { level: 'II', criticalAql: '0.065', majorAql: '0.65', minorAql: '2.5' } },
  { block: { id: 'stage-yield', version: 1 }, checker: true, settings: { theoretical: '0.100 kg', yieldLimit: { low: '97.0', high: '100.5', unit: '%' } } },
];
async function issue() {
  const res = await as('author', 'POST', '/api/masters', { doc: small([{ steps }]) });
  expect(res.statusCode, res.body).toBe(200);
  const { id } = res.json() as { id: number };
  for (const s of ['in_review', 'approved', 'effective']) await t.owner`update master_versions set state = ${s} where id = ${id}`;
  const b = await as('issuer', 'POST', '/api/batches', { masterVersionId: id, proof: proofFor('issuer') });
  expect(b.statusCode, b.body).toBe(200);
  return b.json() as { id: number; batchNo: string };
}
const num = (value: string, unit: string) => ({ value, unit });
const ok = (shown: string, pass = true) => ({ ok: pass, value: '0', unit: '', shown, check: { pass, level: pass ? 'pass' : 'fail', shown, rounded: pass ? 'accept' : 'reject' } });
async function event(batch: number, step: number, kind: string, payload: object = {}, who = 'oper', round = 1) {
  const [e] = await t.owner<{ id: number }[]>`insert into step_events (batch_id, stage, sub, step, round, kind, payload, person_id)
    values (${batch}, 0, 1, ${step}, ${round}, ${kind}, ${t.owner.json(payload as never)}, ${ids[who]!}) returning id::int`;
  const meaning = kind === 'done' ? 'performed' : kind === 'checked' ? 'verified' : null;
  if (meaning) await t.owner`insert into signatures (object_type, object_id, user_id, printed_name, meaning, content_hash)
    values ('step_event', ${e!.id}, ${ids[who]!}, ${who.toUpperCase()}, ${meaning}, ${'a'.repeat(64)})`;
}
const view = (v: string, cols: string, batchNo: string) => t.owner.unsafe(`select ${cols} from ${t.schema}_report.${v} where batch_number = $1 order by step, round`, [batchNo]);

describe('auditor views round 2 (release 1.28.42)', () => {
  it('the manifest publishes the new views; packing does not migrate the manufacturing ones', () => {
    const m = JSON.parse(readFileSync(path.join(import.meta.dirname, '../ops/manifest.draft.json'), 'utf8')) as { publishes: string[] };
    for (const v of ['step_signature_v1', 'master_version_v1', 'filter_integrity_v1', 'filtration_v1', 'inspection_v1', 'batch_certification_v1', 'batch_record_v1']) expect(m.publishes).toContain(v);
    // Release 1.28.44: packing migrates its own batch_certification_v1 (packing/migrations/0120), not this one.
    expect(PACKING_PLAN.dirs[0]!.skip).toContain('0053_batch_certification.sql');
    expect(PACKING_PLAN.dirs[0]!.skip).toContain('0055_record_copies.sql');
    expect(PACKING_PLAN.dirs[0]!.skip).toContain('0056_record_copy_form.sql');
  });

  it('filter integrity, filtration, 100 % inspection and step signatures, once signed done; an undone or unsigned round is not shown', async () => {
    const b = await issue();
    // Pre-use filter test: passed, checked by a second person. Post-use: recorded but not yet signed.
    await event(b.id, 0, 'started', { where: 'Stage 0 › Filter integrity test' });
    await event(b.id, 0, 'value', { values: { filterId: 'F-0042', lot: 'FL-77', role: 'sterilising', useCount: num('3', 'nos'), when: 'pre-use after sterilisation', temperature: num('21', '°C'),
      tester: { code: 'EQI-FIT-01', name: 'Integrity tester', type: 'integrity tester' }, result: num('3.6', 'bar g'), printout: 'FIT-01/1208/01', asMaster: 'yes' },
      results: { filterCheck: ok('as the master'), integrity: ok('3.6 bar g: at least 3.2 bar g') } });
    await event(b.id, 0, 'done');
    await event(b.id, 0, 'checked', {}, 'chkr');
    await event(b.id, 0, 'started', { where: 'Stage 0 › Filter integrity test' }, 'oper', 2);
    await event(b.id, 0, 'value', { values: { filterId: 'F-0042', when: 'post-use', result: num('3.4', 'bar g') } }, 'oper', 2);
    // Filtration, its pressure out of limits.
    await event(b.id, 1, 'started', { where: 'Stage 0 › Sterile filtration' });
    await event(b.id, 1, 'value', { values: { filters: 'F-0041, F-0042', bioburdenId: 'BB-11', vesselLoad: 'L-18', start: '10:05', end: '10:50', pressure: num('2.4', 'bar'), filtered: num('100', 'kg') },
      results: { pressureCheck: ok('2.4 bar: above 2', false) } });
    await event(b.id, 1, 'done');
    // 100 % visual inspection, CCI, AQL.
    await event(b.id, 2, 'value', { values: { qualified: 'yes', unitsIn: num('1000', 'units'), particles: num('3', 'units'), glass: num('1', 'units'), fillLevel: num('0', 'units'),
      closure: num('2', 'units'), other: num('0', 'units'), samples: num('10', 'units'), unitsOut: num('984', 'units') }, results: { balance: ok('100 %') } });
    await event(b.id, 2, 'done');
    await event(b.id, 3, 'value', { values: { machine: { code: 'EQL-HVLD-01' }, standardsBefore: 'yes', standardsAfter: 'yes', tested: num('984', 'units'), rejected: num('2', 'units'), passed: num('982', 'units') },
      results: { balance: ok('100 %'), rejectRate: ok('0.2 %') } });
    await event(b.id, 3, 'done');
    await event(b.id, 4, 'value', { values: { lotSize: num('982', 'units'), critical: num('0', 'units'), major: num('1', 'units'), minor: num('2', 'units') },
      results: { aql: { ...ok('Sample 80 of 982'), check: { pass: true, level: 'pass', shown: 'Sample 80 of 982 (level II): accept', rounded: 'accept' } } } });
    await event(b.id, 4, 'done');

    expect(await view('filter_integrity_v1', `round, filter_id, filter_lot, test_point, filter_as_master, test_method, wetted_with, maker_limit,
      result_value::text, result_unit, test_temperature_c::text, tester_code, printout_ref, integrity_passed, within_limits, tested_by, tested_by_employee_id is not null as emp, checked_by`, b.batchNo))
      .toEqual([{ round: 1, filter_id: 'F-0042', filter_lot: 'FL-77', test_point: 'pre-use after sterilisation', filter_as_master: 'yes', test_method: 'bubble point', wetted_with: 'water',
        maker_limit: '3.2 bar g', result_value: '3.6', result_unit: 'bar g', test_temperature_c: '21', tester_code: 'EQI-FIT-01', printout_ref: 'FIT-01/1208/01',
        integrity_passed: true, within_limits: true, tested_by: 'OPER', emp: true, checked_by: 'CHKR' }]);
    // Release 1.28.44 (auditor 8 Dec): the filter's role and use count, optional in the step, at the end of the view.
    expect(await view('filter_integrity_v1', 'filter_role, filter_use_count::text', b.batchNo)).toEqual([{ filter_role: 'sterilising', filter_use_count: '3' }]);
    const cols = await t.owner<{ c: string }[]>`select column_name as c from information_schema.columns
      where table_schema = ${`${t.schema}_report`} and table_name = 'filter_integrity_v1' order by ordinal_position`;
    expect(cols.map((r) => r.c).slice(-4)).toEqual(['read_at', 'data_as_of', 'filter_role', 'filter_use_count']);
    const f = findBlock({ id: 'filter-test', version: 1 })!.fields;
    expect(f.find((x) => x.name === 'role')).toMatchObject({ kind: 'choice', options: ['sterilising', 'vent', 'clarifying'], optional: true });
    expect(f.find((x) => x.name === 'useCount')).toMatchObject({ kind: 'number', optional: true });
    expect(await view('filtration_v1', `filtration_kind, filter_ids, bioburden_sample_id, receiving_vessel_load, started, ended, pressure_difference_bar::text, filtered_quantity::text, within_limits, recorded_by, checked_by`, b.batchNo))
      .toEqual([{ filtration_kind: 'sterile', filter_ids: 'F-0041, F-0042', bioburden_sample_id: 'BB-11', receiving_vessel_load: 'L-18', started: '10:05', ended: '10:50',
        pressure_difference_bar: '2.4', filtered_quantity: '100', within_limits: false, recorded_by: 'OPER', checked_by: null }]);
    expect(await view('inspection_v1', `inspection_type, machine_code, units_inspected::text, units_passed::text, units_rejected::text, defects_by_class, samples::text, inspector_qualified,
      standards_before, standards_after, aql_decision, within_limits, inspected_by`, b.batchNo)).toEqual([
      { inspection_type: 'visual-inspect', machine_code: null, units_inspected: '1000', units_passed: '984', units_rejected: '6', defects_by_class: { particles: 3, glass: 1, 'fill level': 0, closure: 2, other: 0 },
        samples: '10', inspector_qualified: 'yes', standards_before: null, standards_after: null, aql_decision: null, within_limits: true, inspected_by: 'OPER' },
      { inspection_type: 'leak-test-100', machine_code: 'EQL-HVLD-01', units_inspected: '984', units_passed: '982', units_rejected: '2', defects_by_class: null,
        samples: null, inspector_qualified: null, standards_before: 'yes', standards_after: 'yes', aql_decision: null, within_limits: true, inspected_by: 'OPER' },
      { inspection_type: 'aql-sample', machine_code: null, units_inspected: '982', units_passed: null, units_rejected: null, defects_by_class: { critical: 0, major: 1, minor: 2 },
        samples: null, inspector_qualified: null, standards_before: null, standards_after: null, aql_decision: 'accept', within_limits: true, inspected_by: 'OPER' },
    ]);
    expect((await t.owner.unsafe(`select step, round, action, meaning, signed_by, signed_by_login from ${t.schema}_report.step_signature_v1 where batch_number = $1 order by signature_id`, [b.batchNo]))
      .map((r) => [r.step, r.action, r.meaning, r.signed_by])).toEqual([['s0/t0', 'done', 'performed', 'OPER'], ['s0/t0', 'checked', 'verified', 'CHKR'],
      ['s0/t1', 'done', 'performed', 'OPER'], ['s0/t2', 'done', 'performed', 'OPER'], ['s0/t3', 'done', 'performed', 'OPER'], ['s0/t4', 'done', 'performed', 'OPER']]);
    // A correction after done takes the round back to in progress: it leaves the views until signed again.
    await event(b.id, 1, 'corrected', { values: { pressure: num('1.8', 'bar') }, reason: 'misread', results: { pressureCheck: ok('1.8 bar') } });
    expect(await view('filtration_v1', 'pressure_difference_bar::text', b.batchNo)).toEqual([]);
    await event(b.id, 1, 'done');
    expect(await view('filtration_v1', 'pressure_difference_bar::text, within_limits', b.batchNo)).toEqual([{ pressure_difference_bar: '1.8', within_limits: true }]);
  });

  it('master_version_v1: one row per version, the batches issued from it, its id as batch_fact_v1.mbr_version_id', async () => {
    const b = await issue();
    const [r] = await t.owner.unsafe(`select m.record_type, m.master_state, m.batches_issued from ${t.schema}_report.master_version_v1 m
      join ${t.schema}_report.batch_fact_v1 f on f.mbr_version_id = m.master_version_id where f.batch_number = $1`, [b.batchNo]);
    expect(r).toEqual({ record_type: 'MANUFACTURING', master_state: 'effective', batches_issued: 1 });
  });
});
