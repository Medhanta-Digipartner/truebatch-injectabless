import { describe, expect, it } from 'vitest';
import { findBlock } from '../shared/blocks/index.js';
import { isBalance } from '../shared/engine/picks.js';
import { weighedLine } from '../shared/engine/dispense.js';
import { lineQuantity } from '../shared/engine/values.js';
import { callTemplate } from '../shared/engine/index.js';
import { batchQuantityText } from '../server/batch-record.js';
import { placeChecks } from '../shared/master/places.js';
import { tablet } from './engine-fixture.js';

// Round 3 (Liquids TL260014, the gap behind MMS bug 12; every edition): the master check warns at design when a weighing
// tolerance needs a finer balance than any balance in the master's dispensing rooms (readability <= tolerance / 10).
describe('round 3: balance fine enough for the weighing tolerance (TI-11)', () => {
  it('TI-11 warns when no balance in the dispensing rooms reads to a tenth of the tolerance; a fine one, or one without a readability, is not warned', () => {
    const doc = tablet();
    doc.header.dispensingRooms = ['DSP-01'];
    let at: [number, number] | undefined;
    doc.stages.forEach((s, si) => s.steps.forEach((t, ti) => {
      if (!at && findBlock(t.block)?.fields.some((f) => f.kind === 'machine' && isBalance(f)) && weighedLine(doc, t)) at = [si, ti];
    }));
    const [si, ti] = at!;
    const st = doc.stages[si]!.steps[ti]!;
    st.settings.tolerance = '0.5';
    const q = lineQuantity(doc, [], { stage: si, sub: 1, step: ti, round: 1 }, weighedLine(doc, st)!, false, {});
    expect(q.ok).toBe(true);
    const grams = Number(q.ok ? q.value : 0) * ({ mg: 0.001, g: 1, kg: 1000 } as Record<string, number>)[q.ok ? q.unit : 'g']!;
    const need = grams * 0.005 / 10;
    const rooms = [{ code: 'DSP-01', area: 'Dispensing' }, { code: 'RM-999', area: 'Dispensing' }];
    const bal = (code: string, room: string, readability: string | null, weightUnit: string | null = 'g') => ({ code, name: code, type: 'Balance', room, readability, weightUnit });
    const warned = (equipment: object[]) => placeChecks(doc, { equipment, rooms } as never).filter((x) => /needs a balance reading/.test(x.message));
    const coarse = String(Number((need * 10).toPrecision(2)));
    const fine = String(Number((need / 2).toPrecision(2)));
    const w = warned([bal('BAL-1', 'DSP-01', coarse), bal('BAL-2', 'RM-999', fine)]);
    expect(w.map((x) => [x.level, x.rule, x.path])).toEqual([['error', 'TI-11', `stages[${si}].steps[${ti}]`]]);
    // Loop round 5 (D16): the message names the formula line (number and code) and ends with a full stop.
    const line = weighedLine(doc, st)!;
    expect(w[0]!.message.startsWith(`Formula line ${doc.formula.indexOf(line) + 1}, ${line.code} ${line.name}: `)).toBe(true);
    expect(w[0]!.message.endsWith('(master data).')).toBe(true);
    expect(w[0]!.message).toMatch(/: ± 0\.5 % of .* k?g is ± .* g, which needs a balance reading to .* g or finer \(a tenth of the tolerance\); the finest balance in the master's dispensing rooms \(DSP-01\) is BAL-1, reading to .* g\. MMS would refuse every booth/);
    expect(warned([bal('BAL-1', 'DSP-01', coarse), bal('BAL-3', 'DSP-01', fine)])).toEqual([]);
    expect(warned([bal('BAL-1', 'DSP-01', coarse), bal('BAL-4', 'DSP-01', null, null)])).toEqual([]);
  });

  it('a total of values written in its unit keeps their decimals; one value is the total as written ("0 mL", not "0 mL = 0.00 mL")', () => {
    expect(callTemplate('T2', { values: [{ value: '0', unit: 'mL' }] })).toMatchObject({ ok: true, shown: '0 mL' });
    expect(callTemplate('T2', { values: [{ value: '1.0', unit: 'mL' }] })).toMatchObject({ ok: true, shown: '1.0 mL' });
    expect(callTemplate('T2', { values: [{ value: '1.5', unit: 'mL' }, { value: '2', unit: 'mL' }] })).toMatchObject({ shown: '1.5 mL + 2 mL = 3.5 mL' });
  });

  it('one quantity, one figure (Liquids item 16): the formula table at the decimals of the weighing target; a small adjusted quantity at 4 significant figures in each part', () => {
    const q = { ok: true, value: '0.16', unit: 'kg', shown: '8.000 mg/mL × 20 L = 0.160 kg' } as never;
    expect([batchQuantityText(q, 5), batchQuantityText(q), batchQuantityText({ ok: true, value: '20.16', unit: 'kg', shown: 'x = 20.160 kg' } as never)]).toEqual(['0.16000 kg', '0.1600 kg', '20.160 kg']);
    const doc = tablet();
    const line = doc.formula.find((l) => l.adjust?.potency);
    if (!line) return;
    const here = { stage: 0, sub: 1, step: 0, round: 1 };
    const field = (['mg', 'mgPerTablet', 'mgPerCapsule', 'mgPerUnit'] as const).find((k) => typeof (line as unknown as Record<string, unknown>)[k] === 'string')!;
    const big = lineQuantity(doc, [], here, line, false, {});
    if (!big.ok || big.unit !== 'kg') return;
    (line as unknown as Record<string, unknown>)[field] = String(Number((line as unknown as Record<string, string>)[field]) * 0.01 / Number(big.value));
    const r = lineQuantity(doc, [], here, line, true, { assay: { value: '99.0', unit: '%' }, water: { value: '0', unit: '%' }, lod: { value: '0', unit: '%' } });
    expect(r.ok && r.shown).toMatch(/= 0\.01000 kg; then .*0\.01000 kg × 100/);
  });
});
