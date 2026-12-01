// Loop round 2 (1 Dec 2026, TI260027 and TI260028): the freeze-dried and syringe batches' findings.
import { describe, expect, it } from 'vitest';
import { findBlock, latestBlock } from '../shared/blocks/index.js';
import { cycleWait, doneProblems, emProblems, emText, evaluate, openSteps, stepTitle, timers, type EmRow, type StepEvent } from '../shared/engine/index.js';
import { masterChecks } from '../shared/master/checks.js';
import { callTemplate } from '../shared/engine/templates.js';
import { plantClock } from '../shared/plant-time.js';
import { at, ev, small } from './engine-fixture.js';

const m = (v: string) => ({ value: v, unit: 'min' });

describe('loop round 2 (Injectables)', () => {
  it('the unload step (version 2) no longer asks the capping time; the master limits unloading to capping (TI-31)', () => {
    const v2 = latestBlock('lyo-unload')!;
    expect(v2.version).toBe(2);
    expect(v2.fields.map((f) => f.name)).not.toContain('cappedAt');
    expect(v2.calcs.map((c) => c.name)).not.toContain('toCapping');
    // Version 1 stays for the recorded batches.
    expect(findBlock({ id: 'lyo-unload', version: 1 })!.fields.map((f) => f.name)).toContain('cappedAt');
    const doc = small([{ key: 'filling', steps: [{ key: 'unload', block: { id: 'lyo-unload', version: 2 }, settings: { loaded: '100 units' } }, { key: 'cap', block: { id: 'seal-check', version: 3 }, settings: { closure: 'crimp cap', defectLimit: { high: '0', unit: 'units' } } }] }]);
    const ti31 = () => masterChecks(doc).filter((p) => p.rule === 'TI-31').map((p) => p.message);
    expect(ti31()).toEqual(['Freeze-drying: set the time limit from the end of unloading to the end of capping (Process screen, time limits: from this step to the seal check)']);
    doc.timeLimits = [{ key: 'unload-to-capping', name: 'Unloading to capping', from: { step: 'filling/unload', at: 'end' }, to: { step: 'filling/cap', at: 'end' }, hours: 24 }];
    expect(ti31()).toEqual([]);
  });

  it('a freeze-drying cycle cannot be signed before its phases could have run after loading finished; a demo may skip the wait', () => {
    const doc = small([{ steps: [{ key: 'load', block: { id: 'lyo-load', version: 2 } }, { key: 'cycle', block: { id: 'lyo-cycle', version: 2 } }] }]);
    const phases = [m('180'), m('2100'), m('600')];
    const events: StepEvent[] = [{ ...ev('started', '0.1.0.1'), at: at(0) }, { ...ev('done', '0.1.0.1'), at: at(30) }, { ...ev('started', '0.1.1.1'), at: at(31) },
      { ...ev('value', '0.1.1.1', { payload: { values: { phaseMinutes: phases } } }), at: at(31) }];
    const view = (now: Date, es = events) => openSteps(doc, es, now).steps.find((s) => s.id === '0.1.1.1')!;
    expect(cycleWait(doc, events, view(at(31)))).toEqual({ kind: 'lyo', from: at(30), at: at(30 + 2880), minutes: 2880 });
    expect(doneProblems(doc, view(at(31)), at(31), events)).toContain(`The phases of the cycle add up to 2,880 min and run after loading finished (${plantClock(at(30))}): the cycle can be recorded as done from ${plantClock(at(2910))}. Check the phase times against the printout.`);
    expect(doneProblems(doc, view(at(2910)), at(2910), events).some((p) => p.startsWith('The phases of the cycle'))).toBe(false);
    // The wait is a timer a demo may skip.
    const t = timers(doc, events, at(40)).find((x) => x.id === 'cycle:0.1.1.1')!;
    expect(t).toMatchObject({ kind: 'minimum', state: 'running', at: at(2910) });
    const skipped = [...events, { ...ev('demo_wait_skipped', '0.1.1.1', { payload: { timer: 'cycle:0.1.1.1' } }), at: at(41) }];
    expect(doneProblems(doc, view(at(42), skipped), at(42), skipped).some((p) => p.startsWith('The phases of the cycle'))).toBe(false);
  });

  it('QC approval waits while a grade A or B room the batch used has no EM sample; the record never says a room was covered when it was not', () => {
    const row = (room: string, o: Partial<EmRow> = {}): EmRow => ({ sampleNumber: `EM-${room}`, pointCode: 'P', pointName: 'Point', roomCode: room, grade: 'B', kind: 'settle plate',
      takenOn: '2026-12-01', sampledAt: null, batchNumber: 'TI260027', value: '0', unit: 'CFU', limitText: '< 5', level: 'NONE', excursionStatus: 'NONE', deviationNumber: null, decision: 'APPROVED', ...o });
    const w = { rooms: ['RM-207', 'RM-209', 'RM-210'], from: '2026-11-30T20:00:00.000Z', to: '2026-11-30T21:00:00.000Z', grades: { 'RM-207': 'B', 'RM-209': 'B', 'RM-210': 'C' } };
    const rows = [row('RM-207'), row('RM-210', { grade: 'C' })];
    expect(emProblems(rows, w)).toEqual(['QLIMS has no EM sample of RM-209 (grade B) for this batch: the batch used the room, so QC approval waits for its samples (add the room to the EM plan in QLIMS if it is missing).']);
    expect(emText(rows, w)).toBe('EM from QLIMS: 2 samples of RM-207, RM-210; no sample of RM-209 (grade B); no excursion');
    // A grade C room without a sample does not hold approval; it is named in the record.
    expect(emProblems([row('RM-207'), row('RM-209')], w)).toEqual([]);
    expect(emText([row('RM-207'), row('RM-209')], w)).toBe('EM from QLIMS: 2 samples of RM-207, RM-209; no sample of RM-210 (grade C); no excursion');
  });

  it('the seal check (version 3) names the master\'s closure and refuses a round that checked no unit', () => {
    const b = latestBlock('seal-check')!;
    expect(b.version).toBe(3);
    expect(b.fields.map((f) => f.name)).not.toContain('closure');
    const doc = small([{ steps: [{ key: 'cap', block: { id: 'seal-check', version: 3 }, settings: { closure: 'crimp cap', defectLimit: { high: '0', unit: 'units' } } }] }]);
    expect(stepTitle(doc, doc.stages[0]!.steps[0]!)).toBe('Close and check the seal: crimp cap');
    const values = (checked: string) => ({ checked: { value: checked, unit: 'units' }, defects: { value: '0', unit: 'units' }, sealing: 'finished' });
    expect(evaluate(doc, [], { stage: 0, sub: 1, step: 0, round: 1 }, values('0')).checkedCount).toEqual({ ok: false, message: '0 units checked: at least 1 required' });
    expect(evaluate(doc, [], { stage: 0, sub: 1, step: 0, round: 1 }, values('20')).checkedCount).toMatchObject({ ok: true, check: { pass: true } });
    doc.stages[0]!.steps[0]!.settings.sample = '20';
    expect(evaluate(doc, [], { stage: 0, sub: 1, step: 0, round: 1 }, values('5')).checkedCount).toEqual({ ok: false, message: '5 units checked: at least 20 required' });
  });

  it('a small fill target keeps 4 significant figures, as the fill check names it (0.4536 g, not 0.454 g)', () => {
    const r = callTemplate('I18', { mode: 'convert', quantity: '0.45 mL', density: '1.008 g/mL', unit: 'g', decimals: 3 }) as { ok: true; shown: string };
    expect(r.shown).toBe('0.45 mL × 1.008 g/mL = 0.4536 g');
  });
});
