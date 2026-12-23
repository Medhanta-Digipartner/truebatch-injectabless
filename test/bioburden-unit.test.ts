import { describe, expect, it } from 'vitest';
import { inProcessUnit } from '../shared/engine/lims.js';

// A bioburden result QLIMS reports per volume sampled (its limit needs a per-volume unit) fills a count field in CFU.
describe('in-process bioburden unit', () => {
  const r = (unit: string) => ({ unit, figure: 'result', individual: null }) as never;
  it('a CFU count field takes CFU per volume or amount', () => {
    for (const u of ['CFU/100 mL', 'CFU / 100 ml', 'CFU/mL', 'CFU/g', 'CFU/10 units']) expect(inProcessUnit(r(u), 'CFU')).toBe(true);
  });
  it('other units stay apart', () => {
    expect(inProcessUnit(r('CFU/100 mL'), 'mL')).toBe(false);
    expect(inProcessUnit(r('EU/mL'), 'CFU')).toBe(false);
    expect(inProcessUnit(r('CFU per plate'), 'CFU')).toBe(false);
    expect(inProcessUnit(r('mg'), '%')).toBe(false);
  });
});
