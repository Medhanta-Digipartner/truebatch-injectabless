import { describe, expect, it } from 'vitest';
import { callTemplate, headline } from '../shared/engine/index.js';
import { skippable } from '../shared/engine/batch.js';
import { valueText } from '../server/batch-record.js';

// Round 4 (every edition): a total of one weighed value keeps its decimals in the headline (API TA260014: "15.4 kg"
// over "15.400 kg"); the demo skip leaves maxima alone (Injectables TI260031 G9); a count of one in the singular
// (Liquids TLP260013 "1 packs").
describe('round 4: headlines, demo skip and record words', () => {
  it('the headline of a total of one value written "15.400 kg" is "15.400 kg"', () => {
    const one = callTemplate('T2', { values: [{ value: '15.400', unit: 'kg' }], unit: 'kg' });
    expect(one).toMatchObject({ ok: true, shown: '15.400 kg' });
    expect(headline(one as never)).toBe('15.400 kg');
  });

  it('G9: a demo skip is offered for a minimum, never for a maximum (hold time or time limit)', () => {
    expect(skippable({ kind: 'minimum', state: 'running' })).toBe(true);
    expect(skippable({ kind: 'periodic', state: 'due soon' })).toBe(true);
    expect(skippable({ kind: 'hold', state: 'running' })).toBe(false);
  });

  it('a recorded count of one is in the singular ("1 pack"; "2 packs"; "1 nos" stays)', () => {
    expect(valueText({ value: '1', unit: 'packs' })).toBe('1 pack');
    expect(valueText({ value: '2', unit: 'packs' })).toBe('2 packs');
    expect(valueText({ value: '1', unit: 'units' }, 'nos')).toBe('1 nos');
  });
});

describe('round 4 (Injectables): packing issue words, weighing digits, cycle waits', () => {
  it('D13: the issue of an unprinted packing material asks for the material only; a printed one for its artwork too', async () => {
    const { packing } = await import('./packing-fixture.js');
    const { evaluate } = await import('../shared/engine/index.js');
    const d = packing();
    const of = (material: string) => {
      for (const [si, s] of d.stages.entries()) for (const [ti, t] of s.steps.entries()) {
        const m = t.settings.material as { formula?: string } | undefined;
        if (t.block.id === 'pack-material-issue' && m?.formula === material) return evaluate(d, [], { stage: si, sub: 1, step: ti, round: 1 }, { matches: 'yes' }).matchesCheck;
      }
      throw new Error(material);
    };
    expect(of('tray')).toMatchObject({ ok: true, shown: 'Material as in the packing master: yes: pass' });
    expect(of('label')).toMatchObject({ ok: true, shown: 'Material and artwork version as in the packing master: yes: pass' });
  });

  it('the cycle waits (sterilisation, freeze-drying) are minimums: the demo skip button is offered for them', () => {
    expect(skippable({ kind: 'minimum', state: 'running' })).toBe(true);
  });
});

describe('round 4: a weighing target\'s worked line to the target\'s digits', () => {
  it('D14 (TI260031 "Target quantity: 0.10111 kg" over "… = 0.1011 kg"): every part of the worked line to the digits of the target', async () => {
    const { tablet, ev } = await import('./engine-fixture.js');
    const { evaluate } = await import('../shared/engine/index.js');
    const d = tablet();
    d.formula.find((l) => l.key === 'api')!.mg = '1.0';
    const values = { lot: 'API-1', assay: { value: '99.5', unit: '%' }, lod: { value: '0.6', unit: '%' }, gross: { value: '0.35111', unit: 'kg' }, tare: { value: '0.25000', unit: 'kg' } };
    const out = evaluate(d, [ev('started', '1.1.0.1'), ev('value', '1.1.0.1', { payload: { values } })], { stage: 1, sub: 1, step: 0, round: 1 }, values as never);
    const t = out.target as unknown as { ok: true; value: string; shown: string; toWeigh: string };
    expect(t.toWeigh).toBe('0.10111');
    expect(t.shown).toMatch(/= 0\.10111 kg$/);
    // Every kg figure written in the line has the target's 5 decimals; the value is unchanged.
    expect([...t.shown.matchAll(/(\d+\.\d+) kg/g)].map((m) => m[1]!.split('.')[1]!.length)).toEqual(expect.arrayContaining([5]));
    expect([...t.shown.matchAll(/(\d+\.\d+) kg/g)].every((m) => m[1]!.split('.')[1]!.length === 5)).toBe(true);
    expect(Number(t.value)).toBeCloseTo(0.1 * 100 / (99.5 * 0.994), 9);
  });
});
