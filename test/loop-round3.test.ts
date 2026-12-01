// Loop round 3 (TI260029 and TI260030): the terminally sterilised batches' findings.
import { describe, expect, it } from 'vitest';
import { findBlock, latestBlock } from '../shared/blocks/index.js';
import { cycleWait, doneProblems, emNoneText, openSteps, stepTitle, timers, valueConflicts, type StepEvent } from '../shared/engine/index.js';
import { machineRefusal } from '../shared/engine/picks.js';
import { plantClock } from '../shared/plant-time.js';
import { at, ev, small } from './engine-fixture.js';

const q = (value: string, unit: string) => ({ value, unit });

describe('loop round 3 (Injectables)', () => {
  it('G5: a terminal sterilisation load cannot be signed before its exposure and printout time has passed since the step started; a demo may skip the wait', () => {
    const doc = small([{ steps: [{ key: 'ts', block: { id: 'terminal-sterilise', version: 2 }, checker: true,
      settings: { medium: 'moist heat', readings: '20', interval: '3 min', lethalityLimit: { low: '15', unit: 'F-min' } } }] }]);
    const probe = Array.from({ length: 20 }, () => q('121.5', '°C'));
    const events: StepEvent[] = [{ ...ev('started', '0.1.0.1'), at: at(0) },
      { ...ev('value', '0.1.0.1', { payload: { values: { exposure: q('60', 'min'), probe1: probe } } }), at: at(1) }];
    const view = (now: Date, es = events) => openSteps(doc, es, now).steps.find((s) => s.id === '0.1.0.1')!;
    // The longest of the exposure (60 min) and the readings' span (19 x 3 min = 57 min).
    expect(cycleWait(doc, events, view(at(1)))).toEqual({ kind: 'load', from: at(0), at: at(60), minutes: 60 });
    expect(doneProblems(doc, view(at(1)), at(1), events)).toContain(`The sterilisation cycle takes 60 min (exposure time, cycle phases or temperature readings of the printout) from the start of this step (${plantClock(at(0))}): the load can be recorded as done from ${plantClock(at(60))}. Check the times against the printout.`);
    expect(doneProblems(doc, view(at(60)), at(60), events).some((p) => p.startsWith('The sterilisation cycle'))).toBe(false);
    // Readings spanning longer than the exposure set the time.
    const long = [...events, { ...ev('value', '0.1.0.1', { payload: { values: { probe1: Array.from({ length: 31 }, () => q('121.5', '°C')) } } }), at: at(2) }];
    expect(cycleWait(doc, long, view(at(2), long))?.minutes).toBe(90);
    const t = timers(doc, events, at(5)).find((x) => x.id === 'cycle:0.1.0.1')!;
    expect(t).toMatchObject({ kind: 'minimum', state: 'running', at: at(60) });
    expect(t.label).toContain('Sterilisation cycle of');
    const skipped = [...events, { ...ev('demo_wait_skipped', '0.1.0.1', { payload: { timer: 'cycle:0.1.0.1' } }), at: at(6) }];
    expect(doneProblems(doc, view(at(7), skipped), at(7), skipped).some((p) => p.startsWith('The sterilisation cycle'))).toBe(false);
    // Sterilising items: the same, from the exposure time.
    const items = small([{ steps: [{ key: 'st', block: { id: 'sterilise', version: 1 }, checker: true, settings: { what: 'items and parts' } }] }]);
    const es: StepEvent[] = [{ ...ev('started', '0.1.0.1'), at: at(0) }, { ...ev('value', '0.1.0.1', { payload: { values: { exposure: q('20', 'min') } } }), at: at(1) }];
    expect(cycleWait(items, es, openSteps(items, es, at(1)).steps[0]!)).toEqual({ kind: 'load', from: at(0), at: at(20), minutes: 20 });
  });

  it('G6: the pH adjustment refuses a volume with no solution, and a solution with no volume', () => {
    expect(valueConflicts('ph-adjust', { solution: 'none', added: q('1.0', 'mL') })).toEqual(['Adjusting solution "none" with 1.0 mL added this round: pick the solution that was added, or record 0 mL when nothing was added.']);
    expect(valueConflicts('ph-adjust', { solution: 'sodium hydroxide', added: q('0', 'mL') })).toEqual(['Adjusting solution "sodium hydroxide" with 0 mL added this round: record the volume added, or pick "none" when nothing was added.']);
    expect(valueConflicts('ph-adjust', { solution: 'none', added: q('0.0', 'mL') })).toEqual([]);
    expect(valueConflicts('ph-adjust', { solution: 'hydrochloric acid', added: q('2.5', 'mL') })).toEqual([]);
    expect(valueConflicts('check', { solution: 'none', added: q('1.0', 'mL') })).toEqual([]);
    const doc = small([{ steps: [{ key: 'ph', block: { id: 'ph-adjust', version: 1 }, flow: { kind: 'repeat-until', maxRounds: 5 }, settings: { phLimit: { low: '6.8', high: '7.2', unit: 'pH' } } }] }]);
    const events: StepEvent[] = [{ ...ev('started', '0.1.0.1'), at: at(0) },
      { ...ev('value', '0.1.0.1', { payload: { values: { ph: q('7.0', 'pH'), temperature: q('25', '°C'), solution: 'none', added: q('1.0', 'mL') } } }), at: at(1) }];
    const v = openSteps(doc, events, at(2)).steps.find((s) => s.id === '0.1.0.1')!;
    expect(doneProblems(doc, v, at(2), events)).toContain('Adjusting solution "none" with 1.0 mL added this round: pick the solution that was added, or record 0 mL when nothing was added.');
  });

  it('G7: sterilising items and parts does not take a terminal (superheated-water) or steam-air steriliser, and says why', () => {
    const f = findBlock({ id: 'sterilise', version: 2 })!.fields.find((x) => x.name === 'steriliser')!;
    const stage = small([{}]).stages[0]!;
    const m = (code: string, type: string) => machineRefusal(stage, f, { code, type, room: 'RM-211' }, []);
    expect(m('EQS-TST-01', 'Terminal steriliser')).toBe('EQS-TST-01 is a terminal steriliser (master data): a terminal, superheated-water, water-cascade or steam-air steriliser is for filled, sealed containers. Items, parts and equipment need a saturated-steam autoclave with air removal, dry heat or SIP');
    expect(m('EQS-SAM-01', 'Steam-air mixture steriliser')).toMatch(/^EQS-SAM-01 is a steam-air mixture steriliser \(master data\)/);
    expect([m('EQS-ATC-01', 'Autoclave'), m('EQS-STS-01', 'Steam steriliser'), m('EQS-DHS-01', 'Dry heat steriliser'), m('EQS-CIP-01', 'CIP SIP station')]).toEqual([null, null, null, null]);
    // Terminal sterilisation still takes them.
    const tf = latestBlock('terminal-sterilise')!.fields.find((x) => x.name === 'steriliser')!;
    expect(machineRefusal(stage, tf, { code: 'EQS-TST-01', type: 'Terminal steriliser', room: 'RM-211' }, [])).toBeNull();
  });

  it('D11: a seal check the master renames still names its closure', () => {
    const doc = small([{ steps: [{ key: 'cap', name: 'Cap the vials and check the seals', block: { id: 'seal-check', version: 3 }, settings: { closure: 'crimp cap', defectLimit: { high: '0', unit: 'units' } } }] }]);
    expect(stepTitle(doc, doc.stages[0]!.steps[0]!)).toBe('Cap the vials and check the seals: crimp cap');
    doc.stages[0]!.steps[0]!.name = 'Crimp cap the vials';
    expect(stepTitle(doc, doc.stages[0]!.steps[0]!)).toBe('Crimp cap the vials');
    doc.stages[0]!.steps[0]!.name = undefined;
    expect(stepTitle(doc, doc.stages[0]!.steps[0]!)).toBe('Close and check the seal: crimp cap');
  });

  it('G1: a terminal batch whose filling rooms have no EM sample in QLIMS says why the review is typed', () => {
    expect(emNoneText({ rooms: ['RM-219'], from: 'x', to: 'y', filling: true, grades: { 'RM-219': 'C' } }))
      .toBe('QLIMS has no EM sample of RM-219 (grade C) for this batch');
  });
});
