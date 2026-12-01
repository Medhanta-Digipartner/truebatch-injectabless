// Loop round 5 (1 Dec 2026, TI260033 and TI260034): display finding D15 and the steriliser of a terminal step's process.
import { describe, expect, it } from 'vitest';
import { findBlock } from '../shared/blocks/index.js';
import { outOfLimitsThen, stepFields } from '../shared/engine/index.js';
import { machineRefusal } from '../shared/engine/picks.js';
import { small } from './engine-fixture.js';

describe('D15: the "was" note of a changed value says its times in plant time', () => {
  it('a time limit worked from two time stamps prints them as plant time, never raw UTC', () => {
    const out = ['Filtration time: 2026-12-01T04:46:30Z − 2026-12-01T04:46:29Z = 0 min: OUT OF LIMITS (below the lower limit)'];
    expect(outOfLimitsThen(out, true)).toBe('Filtration time: 1 Dec 2026, 10:16 IST − 1 Dec 2026, 10:16 IST = 0 min: OUT OF LIMITS (below the lower limit)');
    expect(outOfLimitsThen(['Gross: 1.500 kg: OUT OF LIMITS', 'Net: 1.2 kg: OUT OF LIMITS'])).toBe('Gross: 1.500 kg: OUT OF LIMITS; Net: 1.2 kg: OUT OF LIMITS');
  });
});

describe('G7 class: a terminal sterilisation step takes only a steriliser of its process', () => {
  const block = findBlock({ id: 'terminal-sterilise', version: 2 })!;
  const stage = small([{}]).stages[0]!;
  const MD = { 'EQS-ATC-01': ['Autoclave', 'Autoclave 1000 L (double door)'], 'EQS-STS-01': ['Steam steriliser', 'Steam steriliser 500 L'],
    'EQS-TST-01': ['Terminal steriliser', 'Terminal steriliser (superheated water)'], 'EQS-SAM-01': ['Steam-air mixture steriliser', 'Steam-air mixture steriliser'],
    'EQS-DHS-01': ['Dry heat steriliser', 'Dry heat steriliser (double door)'] } as const;
  const taken = (step: { name?: string; settings: Record<string, string> }) => {
    const f = stepFields(block, step).find((x) => x.name === 'steriliser')!;
    return Object.entries(MD).filter(([code, [type, name]]) => machineRefusal(stage, f, { code, type, name, room: 'RM-211' }, []) === null).map(([code]) => code);
  };
  it('a superheated-water step takes only the superheated-water steriliser, and says why it refuses an autoclave', () => {
    const step = { name: 'Terminally sterilise the bottles (superheated water, 116 °C, each load)', settings: { medium: 'moist heat' } };
    expect(taken(step)).toEqual(['EQS-TST-01']);
    const f = stepFields(block, step).find((x) => x.name === 'steriliser')!;
    expect(machineRefusal(stage, f, { code: 'EQS-ATC-01', type: 'Autoclave', name: 'Autoclave 1000 L (double door)', room: 'RM-211' }, []))
      .toBe('EQS-ATC-01 (master data: Autoclave, Autoclave 1000 L (double door)): a superheated-water step runs only in a superheated-water or water-cascade steriliser');
  });
  it('a saturated-steam step only a steam autoclave; steam-air only its own; dry heat only dry heat; the setting wins over the name', () => {
    expect(taken({ name: 'Terminally sterilise the ampoules (saturated steam, 121 °C, each load)', settings: { medium: 'moist heat' } })).toEqual(['EQS-ATC-01', 'EQS-STS-01']);
    expect(taken({ name: 'Terminally sterilise the vials (steam-air mixture, 121 °C, each load)', settings: { medium: 'moist heat' } })).toEqual(['EQS-SAM-01']);
    expect(taken({ settings: { medium: 'dry heat (sealed ampoules)' } })).toEqual(['EQS-DHS-01']);
    expect(taken({ name: 'Terminally sterilise', settings: { medium: 'moist heat', process: 'superheated water or water cascade' } })).toEqual(['EQS-TST-01']);
    // Neither the setting nor the name says: any moist heat steriliser, never dry heat.
    expect(taken({ settings: { medium: 'moist heat' } })).toEqual(['EQS-ATC-01', 'EQS-STS-01', 'EQS-TST-01', 'EQS-SAM-01']);
  });
});
