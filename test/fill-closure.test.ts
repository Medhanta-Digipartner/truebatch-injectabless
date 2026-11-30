// End-to-end batch TI260024 (30 Nov 2026): an ampoule line's fill rounds asked "Stoppers seated" (ampoules have no
// stoppers), also on the release screen and the PDF. Fill, version 2: the master step says what is checked every round.
import { describe, expect, it } from 'vitest';
import { findBlock, latestBlock } from '../shared/blocks/index.js';
import { askedFields } from '../shared/engine/index.js';
import { small } from './engine-fixture.js';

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
    expect(block.calcs.find((c) => c.name === 'stopperCheck')?.label).toBe('Units closed (and stirring on)');
    expect(block.settings.find((s) => s.name === 'closedBy')?.options).toEqual(['Stoppers seated', 'Ampoule tips sealed']);
  });
});
