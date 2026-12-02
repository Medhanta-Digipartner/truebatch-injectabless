import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { stepTitle } from '../shared/engine/batch.js';
import { masterChecks } from '../shared/master/checks.js';
import type { MasterDoc } from '../shared/master/schema.js';
import { FormulaTable } from '../web/src/designer/Formula.js';
import { StepSettings } from '../web/src/designer/StepSettings.js';
import { lineWords, refWords, withoutContainer, withoutLine, withoutPackMaterial, withoutStage, withoutStep } from '../web/src/designer/model.js';
import { Process } from '../web/src/designer/Process.js';
import type { MasterData } from '../web/src/api-designer.js';
import { tablet } from './engine-fixture.js';
import { packing } from './packing-fixture.js';

// Fix S5 (screen round 2 Dec 2026, S2 and D5): removing a line, packing material, stage or step cleans every reference
// to it in one place; a reference to a key that is gone shows on the screen to clear, and every message names it.

const messages = (d: MasterDoc) => masterChecks(d).map((p) => `${p.path}: ${p.message}`);
const at = (d: MasterDoc, stage: string, step?: string) => {
  const si = d.stages.findIndex((s) => s.key === stage);
  return { si, ti: step === undefined ? -1 : d.stages[si]!.steps.findIndex((t) => t.key === step) };
};
const md = { materials: [], equipment: [], rooms: [], areas: [] } as unknown as MasterData;

describe('fix S5: references by key', () => {
  it('removing a formula line clears the fillers\' ticks and its answers; the steps for it stay, named', () => {
    const d = tablet();
    d.formula.push({ key: 'api2', materialItemId: 'mat-api2', code: 'MAT-009', name: 'Secondol', mg: '1.0', role: 'api', adjust: { potency: { basis: 'as is', standardIs: 'anhydrous' } } });
    d.formula[4]!.adjust = { compensates: ['api', 'api2'] };
    d.answers = { 'label-basis/api': { about: 'x', choice: 'y', reason: '' }, 'solution/mcc': { about: 'x', choice: 'y', reason: '' } };
    const out = withoutLine(d, 0);
    expect(out.formula.map((l) => l.key)).toEqual(['lactose', 'pvp', 'water', 'mcc', 'mgst', 'coat', 'api2']);
    expect(out.formula.find((l) => l.key === 'lactose')!.adjust).toBeUndefined();
    expect(out.formula.find((l) => l.key === 'mcc')!.adjust).toEqual({ compensates: ['api2'] });
    expect(Object.keys(out.answers ?? {})).toEqual(['solution/mcc']);
    // The weighing and charging of the API are not deleted silently: the check names them, never by a bare key.
    const { si, ti } = at(out, 'granulation', 'charge-api');
    expect(out.stages[si]!.steps[ti]!.settings.material).toEqual({ formula: 'api' });
    const m = messages(out).join('\n');
    expect(m).toContain('Examplol (removed) is no longer in the formula or the containers: pick another material, or remove this step');
    expect(m).toMatch(/: Examplol \(removed\) is no longer in the formula: pick another quantity/);
    expect(m).not.toMatch(/No (other )?formula line|to compensate/);
    expect(stepTitle(out, out.stages[si]!.steps[ti]!)).toBe('Charge a material: Examplol (removed)');
  });

  it('removing a container leaves its issue step, named by the check and shown as "(removed)"', () => {
    const d = tablet();
    d.containers = [{ key: 'vial', materialItemId: 'mat-vial', code: 'PM-201', name: 'Glass vial 10 mL' }];
    const { si } = at(d, 'granulation');
    d.stages[si]!.steps.push({ key: 'issue-vials', block: { id: 'container-issue', version: 2 }, checker: true, waitForCheck: false, critical: false, flow: { kind: 'none' }, settings: { material: { formula: 'vial' } } });
    const out = withoutContainer(d, 0);
    expect(out.containers).toBeUndefined();
    expect(messages(out).join('\n')).toContain('Glass vial 10 mL (removed) is no longer in the formula or the containers: pick another material, or remove this step');
    const html = renderToStaticMarkup(createElement(StepSettings, { doc: out, si, ti: out.stages[si]!.steps.length - 1, onChange: () => {} }));
    expect(html).toMatch(/<option value="vial" selected="">Glass vial 10 mL \(removed\)<\/option>/);
  });

  it('a time limit or a "starts after" naming a removed step stays, named "(removed)" by the check and on screen', () => {
    const d = tablet();
    d.timeLimits = [{ key: 'tl', name: 'Granulation to compression', from: { step: 'granulation/granulate', at: 'start' }, to: { step: 'compression/compress', at: 'end' }, hours: 8 }];
    const g = at(d, 'granulation', 'granulate');
    const out = withoutStep(d, g.si, g.ti);
    expect(out.timeLimits![0]!.from.step).toBe('granulation/granulate');
    expect(messages(out)).toContain('timeLimits[0]: Granulation to compression: Granulation › granulate (removed) is no longer a step of this master: choose another step');
    const html = renderToStaticMarkup(createElement(Process, { doc: out, onChange: () => {}, md, place: { tab: 'process', stage: 0 }, onPlace: () => {}, editable: true }));
    expect(html).toContain('>Granulation › granulate (removed)</option>');
  });

  it('S2: a stale filler tick shows ticked as "(removed line)" in the adjustment panel and can be cleared; the check says so by name', () => {
    const d = tablet();
    d.formula[1]!.adjust = { compensates: ['api', 'api-los'] };
    expect(messages(d)).toContain('formula[1].adjust.compensates: api-los (removed) is no longer in the formula: untick it under Compensating filler');
    const html = renderToStaticMarkup(createElement(FormulaTable, { doc: d, onChange: () => {}, md, masters: [], selected: 1, onSelect: () => {}, problems: [] }));
    expect(html).toMatch(/makes up for the adjusted quantity of api-los <span class="error small">\(removed line: untick it\)<\/span>/);
    expect(html).toMatch(/makes up for the adjusted quantity of Examplol<\/label>/);
    // A ticked line that is no longer adjusted also shows, by its name.
    d.formula[0]!.adjust = undefined;
    const again = renderToStaticMarkup(createElement(FormulaTable, { doc: d, onChange: () => {}, md, masters: [], selected: 1, onSelect: () => {}, problems: [] }));
    expect(again).toContain('Examplol <span class="error small">(not adjusted: untick it)</span>');
  });

  it('removing a stage clears the other stages\' "uses" and its answers; a step that reads its values is named', () => {
    const d = tablet();
    const c = at(d, 'compression', 'yield');
    d.stages[c.si]!.steps[c.ti]!.settings.theoretical = { ref: 'granulation/yield/output' };
    d.answers = { 'order/granulation/dry': { about: 'x', choice: 'y', reason: 'z' }, 'order/coating/coat': { about: 'x', choice: 'y', reason: 'z' } };
    const out = withoutStage(d, at(d, 'granulation').si);
    expect(out.stages.some((s) => s.uses.includes('granulation'))).toBe(false);
    expect(Object.keys(out.answers ?? {})).toEqual(['order/coating/coat']);
    const m = messages(out).join('\n');
    expect(m).not.toMatch(/is not an earlier stage/);
    expect(m).toContain('Granulation (removed) › Stage yield › output is no longer in the master: pick another value');
  });

  it('removing a step clears an order rule that names it and its answers; a later step that reads it is named', () => {
    const d = tablet();
    const { si } = at(d, 'granulation');
    d.stages[si]!.steps.find((t) => t.key === 'weigh-lactose')!.orderAfter = 'weigh-api';
    d.answers = { 'two-sided/granulation/weigh-api': { about: 'x', choice: 'y', reason: 'z' } };
    const out = withoutStep(d, si, at(d, 'granulation', 'weigh-api').ti);
    expect(out.stages[si]!.steps.find((t) => t.key === 'weigh-lactose')!.orderAfter).toBeUndefined();
    expect(out.answers).toBeUndefined();
    const c = at(d, 'compression', 'yield');
    d.stages[c.si]!.steps[c.ti]!.settings.theoretical = { ref: 'granulation/yield/output' };
    const gone = withoutStep(d, si, at(d, 'granulation', 'yield').ti);
    expect(messages(gone)).toContain(`stages[${c.si}].steps[${c.ti}].settings.theoretical: Granulation › Stage yield (removed) › output is no longer in the master: pick another value`);
    const html = renderToStaticMarkup(createElement(StepSettings, { doc: gone, si: c.si, ti: c.ti, onChange: () => {} }));
    expect(html).toContain('Granulation › Stage yield (removed) › output</option>');
  });

  it('removing a packing material leaves its issue and reconciliation steps, named by the check', () => {
    const d = packing();
    const out = withoutPackMaterial(d, d.pack!.materials.findIndex((m) => m.key === 'leaflet'));
    expect(out.pack!.materials.map((m) => m.key)).toEqual(['label', 'tray', 'carton']);
    expect(messages(out).join('\n')).toContain('Leaflet (removed) is no longer a packing material: pick another material, or remove this step');
  });

  it('a stale key shows in the step settings as "(removed)", so it can be re-pointed', () => {
    const d = tablet();
    const { si, ti } = at(d, 'granulation', 'charge-api');
    const out = withoutLine(d, 0);
    const html = renderToStaticMarkup(createElement(StepSettings, { doc: out, si, ti, onChange: () => {} }));
    expect(html).toMatch(/<option value="api" selected="">Examplol \(removed\)<\/option>/);
    const w = at(out, 'granulation', 'weigh-api');
    expect(renderToStaticMarkup(createElement(StepSettings, { doc: out, si, ti: w.ti, onChange: () => {} }))).toMatch(/<option value="fa:api" selected="">Examplol \(removed\)<\/option>/);
  });

  it('D5: messages name steps and materials, never a key; an answer given to the earlier wording still counts', () => {
    const d = tablet();
    const { si } = at(d, 'granulation');
    const steps = d.stages[si]!.steps;
    steps.find((t) => t.key === 'weigh-api')!.orderAfter = 'yield';
    const p = masterChecks(d).find((x) => x.question?.key === 'order/granulation/weigh-api')!;
    expect(p.message).toMatch(/^Step 1\. .*Examplol.* is order-critical: it must come after step 7\. .+ in Granulation, and it no longer does/);
    expect(p.message).not.toMatch(/weigh-api|step yield /);
    d.answers = { 'order/granulation/weigh-api': { about: 'Step weigh-api is order-critical: it must come after step yield in Granulation, and it no longer does. Put it back, or confirm the new order with the reason.', choice: 'new order confirmed', reason: 'validated' } };
    expect(masterChecks(d).find((x) => x.question?.key === 'order/granulation/weigh-api')!.question!.answer).toBeDefined();
    expect(lineWords(d, 'api')).toBe('Examplol');
    expect(lineWords(d, 'api-los')).toBe('api-los (removed)');
    expect(refWords(d, 'granulation/yield/output')).toMatch(/^Granulation › .+ › /);
  });
});
