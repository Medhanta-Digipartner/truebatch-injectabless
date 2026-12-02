import { describe, expect, it } from 'vitest';
import { findBlock } from '../shared/blocks/index.js';
import { masterChecks } from '../shared/master/checks.js';
import type { MasterDoc } from '../shared/master/schema.js';
import { answerDoc, packingMaterials, qtyText, unitOptions, workedText } from '../web/src/designer/model.js';
import { tablet } from './engine-fixture.js';
import { pack, packing } from './packing-fixture.js';

// Screen round 2 Dec 2026 (ported from the Capsules screen round, display items D2, D3, D5, D6).

describe('screen round 2 Dec 2026 (port of Capsules)', () => {
  it('D2: the calculation preview: no trailing zeros, thousands separators, no material name at the end of a line', () => {
    expect(['0.52', '0.04', '0.02014', '1.2625'].map((value) => qtyText({ ok: true, value, unit: 'kg', shown: '' })))
      .toEqual(['0.520 kg', '0.040 kg', '0.02014 kg', '1.263 kg']);
    expect(workedText('10.0 mg × 20000 units = 0.200 kg; then 0.200 kg − 0.005 kg = 0.195 kg Sodium chloride', 'Sodium chloride'))
      .toBe('10.0 mg × 20,000 units = 0.200 kg; then 0.200 kg − 0.005 kg = 0.195 kg');
  });

  it('D3: a packing master offers packaging items, and its material steps count or weigh as packing materials do', () => {
    const md = [{ code: 'API-1', category: 'starting' }, { code: 'PKG-LBL', category: 'packaging' }, { code: 'MAT-X', category: null }];
    expect(packingMaterials(md, false).map((m) => m.code)).toEqual(['PKG-LBL']);
    expect(packingMaterials(md, true)).toHaveLength(3);
    const issue = findBlock({ id: 'pack-material-issue', version: 1 })!;
    expect(unitOptions(packing(), issue)).toEqual(['units', 'm', 'g']);
    expect(unitOptions(packing(), issue, 'kg')).toEqual(['units', 'm', 'g', 'kg']);
  });

  it('D5: a cold-form (alu-alu) blister is not asked for forming temperature limits; a thermoformed one is', () => {
    const form = (d: MasterDoc) => masterChecks(d).filter((p) => p.path.endsWith('.settings.formLimit'));
    const film = (name: string) => ({ key: 'film', materialItemId: 'pm-flm', code: 'PM-105', name, kind: 'blister film' as const, printed: false, coded: false, perPack: '0.1', unit: 'm' as const });
    expect(form(packing({ type: 'blister', materials: [...pack().materials, film('PVC film 250 micron')] }))).toHaveLength(1);
    expect(form(packing({ type: 'blister', materials: [...pack().materials, film('Cold-form aluminium laminate (alu-alu)')] }))).toEqual([]);
  });

  it('D6: the label-claim question names a line without a salt factor once; an answer to the earlier wording still counts', () => {
    const d = tablet();
    d.formula[0]!.name = 'Examplol hydrobromide (invented supplier lot)';
    const n = d.formula[0]!.name;
    const q = masterChecks(d).find((p) => p.question?.key === 'label-basis/api')!;
    expect(q.message.split(n).length - 1).toBe(1);
    expect(masterChecks(answerDoc(d, q, `as ${n}`, '')).find((p) => p.question?.key === 'label-basis/api')!.question!.answer).toMatchObject({ choice: `as ${n}` });
    const old = q.message.replace(`stated as the salt, as written in the formula, or as`, `stated as ${n} or as`).replace(/ mg per /, ` mg of ${n} per `);
    const legacy = { ...d, answers: { 'label-basis/api': { about: old, choice: `as ${n}`, reason: '' } } };
    expect(masterChecks(legacy).find((p) => p.question?.key === 'label-basis/api')!.question!.answer).toBeDefined();
  });
});
