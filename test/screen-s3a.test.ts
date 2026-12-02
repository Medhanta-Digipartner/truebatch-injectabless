import { describe, expect, it } from 'vitest';
import { placeChecks } from '../shared/master/places.js';
import { packingChecks } from '../shared/master/packing.js';
import { tablet } from './engine-fixture.js';
import { packing } from './packing-fixture.js';

// Screen round S3 (D1): the master check named "no balance stands in a room this stage allows" while one did; the real
// reason was the quantity, below that balance's minimum weight. The warning names the real reason.
describe('screen round S3: the master check names why no balance fits (TI-11)', () => {
  const rooms = [{ code: 'DSP-01', area: 'Dispensing' }, { code: 'RM-201', area: 'Compounding' }, { code: 'RM-105', area: 'Store' }];
  const bal = (code: string, room: string, name: string) => ({ code, name, type: 'Balance', room });
  const balanceWarnings = (equipment: object[]) => {
    const doc = tablet();
    doc.stages[0]!.roomTypes = ['RM-201'];
    // The fixture's first step weighs 1 kg Povidone K30.
    return placeChecks(doc, { equipment, rooms } as never).filter((p) => p.path === 'stages[0].steps[0]').map((p) => p.message);
  };

  it('a balance in an allowed room whose minimum weight is above the quantity: "below the minimum weight", naming the balance and its minimum', () => {
    const w = balanceWarnings([bal('BAL-201-02', 'RM-201', 'Platform balance 300 kg'), bal('BAL-105-01', 'RM-105', 'Balance 30 kg')]);
    expect(w).toEqual([
      '1 kg povidone K30 is below the minimum weight of every balance in the rooms this stage allows (RM-201, DSP-01): BAL-201-02 min 1.5 kg'
      + ' (a balance weighs 0.5 % to 100 % of its capacity). Balances that fit: BAL-105-01 stands in RM-105.'
      + ' Engineering puts a balance of the right range in one of those rooms (master data), or allow the room of one that fits',
    ]);
    expect(w[0]).not.toMatch(/No balance stands/);
  });

  it('a balance too small for the quantity: "above the capacity"', () => {
    expect(balanceWarnings([bal('BAL-201-03', 'RM-201', 'Balance 620 g')])[0]).toMatch(/^1 kg povidone K30 is above the capacity of every balance in the rooms this stage allows \(RM-201, DSP-01\): BAL-201-03 max 620 g /);
  });

  it('no balance in the allowed rooms at all: still "No balance stands in a room this stage allows"', () => {
    expect(balanceWarnings([bal('BAL-105-01', 'RM-105', 'Balance 30 kg')])).toEqual([
      'No balance stands in a room this stage allows (RM-201, DSP-01): BAL-105-01 stands in RM-105. Allow its room in the stage settings, or engineering moves it in master data',
    ]);
  });

  it('a balance that fits in an allowed room: no warning', () => {
    expect(balanceWarnings([bal('BAL-201-04', 'RM-201', 'Balance 30 kg')])).toEqual([]);
  });
});

// Screen round S3 (copy PK-KVX to PK-TRZ): the packing master check did not compare a label's count per pack with the
// units per pack. A label goes on each filled unit: a different count is refused (TI-P4, as a material counted in
// another unit than its steps).
describe('screen round S3: labels per pack match the units per pack (TI-P4)', () => {
  const labelErrors = (unitsPerPack: number, perPack: string) => {
    const doc = packing({ unitsPerPack });
    doc.pack!.materials = doc.pack!.materials.map((m) => (m.kind === 'label' ? { ...m, perPack } : m));
    return packingChecks(doc).filter((p) => /labels per pack/.test(p.message));
  };

  it('10 units per pack with 10 labels per pack: no error', () => {
    expect(labelErrors(10, '10')).toEqual([]);
  });

  it('5 units per pack with 10 labels per pack (copied from another pack): refused, naming both counts', () => {
    expect(labelErrors(5, '10')).toEqual([{ level: 'error', rule: 'TI-P4', path: 'pack.materials[0].perPack',
      message: 'Vial label: 10 per pack, but a pack holds 5 units and each unit carries one label: make the labels per pack 5' }]);
  });

  it('a carton (one per pack) is not compared with the units per pack', () => {
    const doc = packing({ unitsPerPack: 5 });
    doc.pack!.materials = doc.pack!.materials.map((m) => (m.kind === 'label' ? { ...m, perPack: '5' } : m));
    expect(packingChecks(doc).filter((p) => p.rule === 'TI-P4' && /per pack/.test(p.message))).toEqual([]);
  });
});
