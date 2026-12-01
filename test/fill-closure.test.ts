// End-to-end batch TI260024 (30 Nov 2026): an ampoule line's fill rounds asked "Stoppers seated" (ampoules have no
// stoppers), also on the release screen and the PDF. Fill, version 2: the master step says what is checked every round.
import { describe, expect, it } from 'vitest';
import { findBlock, latestBlock } from '../shared/blocks/index.js';
import { askedFields, doneProblems, type StepView } from '../shared/engine/index.js';
import { small } from './engine-fixture.js';
import { masterChecks } from '../shared/master/checks.js';

describe('fill, version 2: the closing checked every round is the master step\'s', () => {
  it('a new step takes version 2; version 1 stays for the recorded batches', () => {
    expect(latestBlock('fill')?.version).toBe(2);
    expect(findBlock({ id: 'fill', version: 1 })!.fields.find((f) => f.name === 'stoppers')?.label).toBe('Stoppers seated');
  });

  it('an ampoule master asks "Ampoule tips sealed"; a vial master "Stoppers seated"; the check reads the same for both', () => {
    const block = findBlock({ id: 'fill', version: 2 })!;
    const label = (closedBy: string) => {
      const doc = small([{ steps: [{ block: { id: 'fill', version: 2 }, settings: { closedBy, needles: '2' } }] }]);
      return askedFields(doc, block, doc.stages[0]!.steps[0]!).find((f) => f.name === 'stoppers')?.label;
    };
    expect(label('Ampoule tips sealed')).toBe('Ampoule tips sealed');
    expect(label('Stoppers seated')).toBe('Stoppers seated');
    // Loop round 1 (30 Nov 2026, TI260025): a solution is not stirred: the check reads "Units closed".
    expect(block.calcs.find((c) => c.name === 'stopperCheck')?.label).toBe('Units closed');
    expect(block.settings.find((s) => s.name === 'closedBy')?.options).toEqual(['Stoppers seated', 'Ampoule tips sealed', 'Plunger stoppers placed']);
    // Loop round 2 (1 Dec 2026, TI260028): a syringe line places plunger stoppers.
    expect(label('Plunger stoppers placed')).toBe('Plunger stoppers placed');
  });

  it('loop round 1 (TI260026): the step\'s "not recorded" problem names the field as the master does', () => {
    const doc = small([{ steps: [{ block: { id: 'fill', version: 2 }, settings: { closedBy: 'Ampoule tips sealed', needles: '2' } }] }]);
    const v = { key: { stage: 0, sub: 1, step: 0, round: 1 }, events: [], values: {}, source: {}, results: {}, inputChanged: [], replaced: [] } as unknown as StepView;
    const p = doneProblems(doc, v, new Date());
    expect(p).toContain('Ampoule tips sealed is not recorded');
    expect(p).not.toContain('Stoppers seated is not recorded');
  });
});

// Loop round 5 (1 Dec 2026, TI260033): an ampoule fill with a seal check of a "crimp cap" passed the master check.
describe('the seal check\'s closure matches the fill\'s closing', () => {
  const closing = (closedBy: string, closure: string) => {
    const doc = small([{ steps: [{ block: { id: 'fill', version: 2 }, settings: { closedBy, needles: '2' } }, { block: { id: 'seal-check', version: 3 }, settings: { closure } }] }]);
    return masterChecks(doc).filter((p) => p.path.endsWith('.settings.closure')).map((p) => `${p.level} ${p.message}`);
  };
  it('an ampoule fill with a crimp cap is an error; with "ampoule tip" it passes', () => {
    expect(closing('Ampoule tips sealed', 'crimp cap')).toEqual([expect.stringMatching(/^error The fill closes the units as "Ampoule tips sealed" \(ampoules have no closure.*names the closure "crimp cap": choose "ampoule tip"/)]);
    expect(closing('Ampoule tips sealed', 'ampoule tip')).toEqual([]);
  });
  it('a vial or syringe fill needs its own closure, never an ampoule tip', () => {
    expect(closing('Stoppers seated', 'crimp cap')).toEqual([]);
    expect(closing('Stoppers seated', 'ampoule tip')).toHaveLength(1);
    expect(closing('Plunger stoppers placed', 'cartridge crimp')).toEqual([]);
    expect(closing('Plunger stoppers placed', 'crimp cap')).toHaveLength(1);
  });
});
