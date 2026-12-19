import { writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { at, ev, small } from './engine-fixture.js';
import { pdfJson } from './helpers.js';
import { batchRecordDoc, type RecordInput } from '../server/batch-record.js';
import type { Annex } from '../server/annex.js';
import { chartSvg } from '../server/record-layout.js';
import { render } from '../server/pdf.js';
import { findBlock } from '../shared/blocks/index.js';
import { evaluate, type Payload, type StepEvent, type Value } from '../shared/engine/index.js';

// Owner, 19 Dec 2026: a batch record an auditor reads easily: line clearance as a checklist, the rounds of a step in one
// table, the critical process parameters in front, and the reports of the other products attached and linked.

const n = (value: string, unit: string) => ({ value, unit });
const room = { itemId: 'room-1', code: 'B-205', name: 'Compounding room', version: 1, type: 'Room', room: 'B-205', area: 'Compounding' };
const vessel = { itemId: 'eq-1', code: 'EQ-VES-21', name: 'Compounding vessel 1', version: 1, type: 'vessel', room: 'B-205', area: 'Compounding' };
const stamp = (min: number) => `${at(min).toISOString().slice(0, 19)}Z`;
const REMARK = 'No approved media fill of EQ-VES-21 in Qualification: no aseptic filling on this line until one has passed';
const lead = (shown: string) => ({ from: 'logbook' as const, asOf: at(0).toISOString(), shown });

const doc = small([
  { name: 'Compounding', roomTypes: ['Compounding'], steps: [
    { key: 'clear', block: { id: 'line-clearance', version: 1 }, checker: true, settings: {} },
    { key: 'mix', block: { id: 'dissolve', version: 1 }, settings: { timeLimit: { low: '10', high: '30', unit: 'min' } } },
    { key: 'ph', block: { id: 'ph-adjust', version: 1 }, settings: { phLimit: { low: '4.3', high: '4.7', unit: 'pH' } }, flow: { kind: 'repeat-until', maxRounds: 12, stop: 'phCheck' } },
    { key: 'mix-2', name: 'Mix again', block: { id: 'dissolve', version: 1 }, settings: {} },
  ] },
]);
const recorded = (key: string, values: object, source: object, min: number) => ev('value', key, { min, payload: { values, source, results: evaluate(doc, [], (([stage, sub, step, round]) => ({ stage, sub, step, round }))(key.split('.').map(Number) as [number, number, number, number]), values as Record<string, Value>) } as Payload });
const PH = ['5.20', '5.05', '4.96', '4.90', '4.84', '4.79', '4.52'];
const events: StepEvent[] = [
  ev('started', '0.1.0.1', { min: 1, payload: { eachRoom: true } }),
  recorded('0.1.0.1', { room, previousRemoved: 'yes', clean: 'yes', cleanedOn: '2026-11-15', cleanedBy: 'SEEMA', noOther: 'no' }, { room: lead('B-205: clean'), clean: lead('B-205: clean') }, 2),
  ev('done', '0.1.0.1', { min: 3 }), ev('checked', '0.1.0.1', { min: 4, person: 2 }),
  ev('started', '0.1.1.1', { min: 5 }),
  recorded('0.1.1.1', { machine: vessel, start: stamp(5), end: stamp(23), clear: 'yes' }, { machine: lead(`EQ-VES-21: clean; ${REMARK}`) }, 24),
  ev('done', '0.1.1.1', { min: 25 }),
  ...PH.flatMap((ph, i) => [ev('started', `0.1.2.${i + 1}`, { min: 30 + i * 5 }),
    recorded(`0.1.2.${i + 1}`, { ph: n(ph, 'pH'), temperature: n('22', '°C'), solution: 'hydrochloric acid', added: n('1.5', 'mL') }, {}, 31 + i * 5), ev('done', `0.1.2.${i + 1}`, { min: 33 + i * 5 })]),
  ev('started', '0.1.3.1', { min: 80 }),
  recorded('0.1.3.1', { machine: vessel, start: stamp(80), end: stamp(90), clear: 'yes' }, { machine: lead(`EQ-VES-21: in use; ${REMARK}`) }, 90),
];
const input = (annexes?: readonly Annex[]): RecordInput => ({ batch: { id: 1, batchNo: 'TI260099', masterVersionId: 1, issuedBy: 1, issuedAt: at(0) }, doc, batchEvents: [], now: at(1000),
  events: events.map((e) => ({ ...e, personName: e.person === 2 ? 'RAVI' : 'ASHA' })), versionNo: 1, issuedByName: 'SUPER', signatures: [], ...(annexes ? { annexes } : {}) }) as RecordInput;
const annexes: Annex[] = [
  { id: 'annex-in-process-IPR1', kind: 'in-process', title: 'In-process report', reference: 'IPR2600001', source: 'QLIMS', url: 'https://lims.example/reports/1', asOf: at(900).toISOString(), facts: [['Sample', 'LS1']],
    tables: [{ title: 'Results', head: ['Test', 'Result', 'Verdict'], rows: [{ cells: ['pH', '4.5', 'PASS'], verdict: 'pass' }, { cells: ['Assay', '92 %', 'FAIL'], verdict: 'fail' }] }], steps: ['0.1.2.7'], verdict: 'fail' },
  { id: 'annex-machine', kind: 'machine', title: 'Machine data', source: 'Historian', asOf: at(900).toISOString(), facts: [], tables: [], steps: ['0.1.1.1'],
    charts: [{ title: 'Speed', unit: 'rpm', points: Array.from({ length: 900 }, (_, i) => ({ at: at(i / 10).toISOString(), value: 100 + (i % 7) })), low: 95, high: 110 }] },
  { id: 'annex-environment', kind: 'environment', title: 'Environmental monitoring', source: 'QLIMS', asOf: at(900).toISOString(), facts: [], tables: [], steps: [], problem: 'QLIMS did not answer.' },
];
const pdf = (x: RecordInput) => pdfJson(batchRecordDoc(x, 'QA'));
/** Every table of the document, as its rows. */
function tables(def: TDocumentDefinitions): unknown[][][] {
  const out: unknown[][][] = [];
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) return x.forEach(walk);
    if (!x || typeof x !== 'object') return;
    const t = (x as { table?: { body: unknown[][] } }).table;
    if (t) out.push(t.body);
    Object.values(x).forEach(walk);
  };
  walk(def.content);
  return out;
}

describe('the batch record PDF, laid out for an audit', () => {
  it('a line clearance is a checklist: each check numbered, its answer ticked or crossed, with who cleared and who accepted', () => {
    const list = tables(batchRecordDoc(input(), 'QA')).find((b) => pdfJson(b[0]).includes('"Check"'))!;
    expect(list.slice(1).map((r) => [r[0], r[2], r[3]].map((c) => /"text":"([^"]*)"/.exec(pdfJson(c))![1]))).toEqual([['1', 'yes', '✓'], ['2', 'yes', '✓'], ['3', 'no', '×']]);
    const text = pdf(input());
    for (const t of ['Cleared by', 'Accepted by (second person)', 'RAVI, 15 Nov 2026, 13:34 IST', 'OUT OF LIMITS']) expect(text).toContain(t);
  });

  it('the rounds of one step stand in one table, five across, each with its value, verdict and signatures; the same value once', () => {
    const rounds = tables(batchRecordDoc(input(), 'QA')).filter((b) => /"text":"1\.3 [^"]* · 7 rounds/.test(pdfJson(b[0])));
    expect(rounds).toHaveLength(2);
    expect(pdfJson(rounds[0]![1]).match(/Round \d/g)).toEqual(['Round 1', 'Round 2', 'Round 3', 'Round 4', 'Round 5']);
    expect(pdfJson(rounds[1]![1]).match(/Round \d/g)).toEqual(['Round 6', 'Round 7']);
    const all = pdfJson(rounds);
    for (const ph of PH) expect(all).toContain(`"pH ${ph}"`);
    // 22 °C and the acid in every round: once per table.
    expect(all.match(/"22 °C"/g)).toHaveLength(2);
    expect(all.match(/NOT REACHED IN THIS ROUND: the next round followed/g)).toHaveLength(6);
    expect(all.match(/Signed as done: /g)).toHaveLength(7);
  });

  it('a remark that comes with every use of a machine is written once, then named by the step that has it', () => {
    const text = pdf(input());
    expect(text.split(REMARK)).toHaveLength(2);
    expect(text).toContain('EQ-VES-21: in use; remark as at step 1.2');
  });

  it('the critical process parameters stand in front, linked to their step, only when the blocks mark some', () => {
    expect(pdf(input())).not.toContain('Critical process parameters');
    const b = findBlock({ id: 'dissolve', version: 1 })!;
    const calc = b.calcs.find((c) => c.name === 'mixTime')!, field = b.fields.find((f) => f.name === 'clear')!;
    calc.cpp = true; field.cpp = true;
    try {
      const summary = tables(batchRecordDoc(input(), 'QA')).find((t) => pdfJson(t[0]).includes('"Parameter"'))!;
      expect(summary.slice(1).map((r) => (r as unknown[]).slice(2).map((c) => /"text":"\u00a0?([^"\u00a0]*)/.exec(pdfJson(c))![1]))).toEqual([
        ['Mixing time', '18 min', '10 to 30 min', 'PASS'], ['Solution clear, everything dissolved', 'yes', '—', 'recorded'],
        ['Mixing time', '10 min', '—', '—'], ['Solution clear, everything dissolved', 'yes', '—', 'recorded']]);
      expect(pdfJson(summary[1]![1])).toContain('"linkToDestination":"step-0.1.1.1"');
    } finally { delete calc.cpp; delete field.cpp; }
  });

  it('attached reports: listed in front, linked from their steps and back, each on its own page; none, and nothing of it shows', () => {
    const plain = pdf(input());
    for (const t of ['Reports attached', 'ANNEX', 'Report: ']) expect(plain).not.toContain(t);
    const text = pdf(input(annexes));
    for (const t of ['Reports attached', 'ANNEX 1 of 3', 'ANNEX 3 of 3', 'Report: In-process report IPR2600001', '"link":"https://lims.example/reports/1"', 'QLIMS did not answer.', 'Lower limit 95', 'Upper limit 110']) expect(text).toContain(t);
    // Every link lands on an id that is there, and no id is given twice (pdfmake refuses that).
    const ids = [...text.matchAll(/"id":"([^"]+)"/g)].map((m) => m[1]);
    expect(new Set(ids).size).toBe(ids.length);
    for (const m of text.matchAll(/"(?:linkToDestination|pageReference)":"([^"]+)"/g)) expect(ids).toContain(m[1]);
    expect(text.match(/"linkToDestination":"annex-in-process-IPR1"/g)!.length).toBeGreaterThanOrEqual(3);
    expect(text).toContain('"linkToDestination":"step-0.1.2.7"');
  });

  it('a chart thins a long curve and keeps its last reading; a single reading is a dot', () => {
    const c = annexes[1]!.charts![0]!;
    expect(chartSvg(c).match(/points="([^"]+)"/)![1]!.split(' ').length).toBeLessThanOrEqual(601);
    expect(chartSvg({ ...c, points: c.points.slice(0, 1) })).toContain('<circle');
  });

  it('prints: every feature together', async () => {
    const out = await render(batchRecordDoc(input(annexes), 'QA', at(1000), true));
    expect(out.subarray(0, 5).toString()).toBe('%PDF-');
    if (process.env.SAMPLE_PDF) writeFileSync(process.env.SAMPLE_PDF, out);
  });
});
