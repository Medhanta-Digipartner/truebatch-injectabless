import { describe, expect, it } from 'vitest';
import { batchSummary, type SummaryCheck, type SummaryInput } from '../server/batch-summary.js';
import { limitBar, stageColor, stageTint } from '../server/record-layout.js';
import { findBlock } from '../shared/blocks/index.js';
import { openSteps } from '../shared/engine/index.js';
import { at, ev, small } from './engine-fixture.js';

// Owner, 20 Dec 2026: the batch in short in front of its record, put together by code from what was recorded.
const doc = small([{ name: 'Line', steps: [{ key: 'clear', block: { id: 'line-clearance', version: 2 }, checker: true, settings: {} }, { key: 'sensor', block: { id: 'sensor-challenge', version: 1 }, checker: true, settings: {} }] }]);
const q = (value: string) => ({ value, unit: 'nos' });
const events = [ev('started', '0.1.0.1', { min: 0 }), ev('value', '0.1.0.1', { min: 1, payload: { values: { room: { itemId: 'r', code: 'RM-1', name: 'Room', version: 1 } } } }), ev('done', '0.1.0.1', { min: 2 }), ev('checked', '0.1.0.1', { min: 3, person: 2 }),
  ev('started', '0.1.1.1', { min: 60 }), ev('value', '0.1.1.1', { min: 61, payload: { values: { machine: { itemId: 'm', code: 'EQ-1', name: 'Machine', version: 1 }, given: q('3'), caught: q('3') } } }), ev('done', '0.1.1.1', { min: 180 }), ev('checked', '0.1.1.1', { min: 181, person: 2 })];
const pass = (o: Partial<SummaryCheck> = {}): SummaryCheck => ({ name: 'x', label: 'Speed', cpp: true, result: '30 rpm', limit: '20 to 40 rpm', verdicts: [{ kind: 'pass' }], ...o });
const input = (o: Partial<SummaryInput> = {}): SummaryInput => {
  const { steps } = openSteps(doc, events, at(1000));
  return { made: 'A batch of Examplol', pack: false, status: 'released', ended: false, steps, stages: ['Line'], blockOf: (v) => findBlock(doc.stages[0]!.steps[v.key.step]!.block), checks: () => [pass()], stepName: (v) => `1.${v.key.step + 1}`, events, batchEvents: [], deviations: [], late: 0, signatures: 4, annexes: [], ...o };
};
const row = (o: Partial<SummaryInput>, label: string) => batchSummary(input(o)).find((r) => r.label === label);

describe('the batch summary', () => {
  it('says what was made, where, how it was checked and who worked on it, from the events only', () => {
    expect(row({}, 'Made')!.text).toMatch(/^A batch of Examplol\. .* \(3 hours\)$/);
    expect(row({}, 'Rooms and machines')!.text).toBe('1 room: RM-1. 1 machine: EQ\u20111');
    expect(row({}, 'Line clearance')).toMatchObject({ text: '1 line clearance done, every one accepted by a second person', tone: 'good' });
    expect(row({}, 'Checks')).toMatchObject({ text: '2 checks, all in limits', tone: 'good' });
    expect(row({}, 'Critical parameters (CPP)')).toMatchObject({ text: '2 readings against limits, all in limits', tone: 'good' });
    expect(row({}, 'Sensors and alarms')).toMatchObject({ text: '1 sensor test with a known fault: 3 of 3 faults caught', tone: 'good' });
    expect(row({}, 'Deviations')).toEqual({ label: 'Deviations', text: 'None', tone: 'good' });
    expect(row({}, 'People')!.text).toBe('2 people worked on the steps; 4 electronic signatures');
    expect(batchSummary(input())).toEqual(batchSummary(input()));
  });
  it('a check out of limits, an open deviation and a batch not released stand out, each with a link to its place', () => {
    const bad = { checks: () => [pass({ result: '50 rpm', verdicts: [{ kind: 'fail' as const }] })] };
    expect(row(bad, 'Checks')).toMatchObject({ tone: 'bad', text: '2 checks OUT OF LIMITS, 0 in limits', more: [{ text: '1.1: Speed 50 rpm (limit 20 to 40 rpm)', to: 'step-0.1.0.1' }, { to: 'step-0.1.1.1' }] });
    expect(row(bad, 'Critical parameters (CPP)')!.tone).toBe('bad');
    const open = { deviations: [{ note: 1, step: '0.1.0.1', reference: 'DEV-1', text: 'Belt slipped', open: true, by: 1, status: 'investigation' }] };
    expect(row(open, 'Deviations')).toMatchObject({ tone: 'bad', text: '1 deviation, 1 STILL OPEN', more: [{ text: 'DEV-1: Belt slipped (under investigation)', to: 'deviations' }] });
    expect(row({ status: 'in production' }, 'Decision')).toMatchObject({ tone: 'wait', text: 'Not released yet (in production)' });
    // A round that another followed is neither in nor out of limits.
    expect(row({ checks: () => [pass({ verdicts: [{ kind: 'wait' }] })] }, 'Checks')!.text).toBe('0 checks, all in limits');
  });
});

describe('the look of the record', () => {
  it('a result stands in its limits as a bar: inside green, outside red, and nothing where the limit is words', () => {
    const svg = (r: string, l: string) => (limitBar(r, l)[0] as { svg?: string } | undefined)?.svg ?? '';
    expect(svg('30 rpm', '20 to 40 rpm')).toContain('#1b6e3a" stroke');
    for (const [r, l] of [['50 rpm', '20 to 40 rpm'], ['2.4 %', 'not more than 2.0 %'], ['90 %', 'not less than 95.0 %'], ['-0.7 %', '± 0.5 %']] as const) expect([r, svg(r, l)]).toEqual([r, expect.stringContaining('#b3261e" stroke')]);
    for (const [r, l] of [['1,00,200 units', '99,000 to 1,01,000 units'], ['1.8 %', 'not more than 2.0 %'], ['+0.1 %', '± 0.5 %'], ['100 %', 'not less than 95.0 %']] as const) expect([r, svg(r, l)]).toEqual([r, expect.stringContaining('#1b6e3a" stroke')]);
    for (const [r, l] of [['yes', 'yes'], ['100 %', '100 to 100 %'], ['', '20 to 40 rpm'], ['5', '']] as const) expect(limitBar(r, l)).toEqual([]);
  });
  it('white text on every stage colour, and dark text on its tint, can be read (contrast at least 4.5 to 1)', () => {
    const lum = (h: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(h.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!; };
    const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };
    for (let i = 0; i < 8; i++) { expect(contrast('#ffffff', stageColor(i))).toBeGreaterThan(4.5); expect(contrast(stageColor(i), stageTint(i))).toBeGreaterThan(4.5); }
  });
});
