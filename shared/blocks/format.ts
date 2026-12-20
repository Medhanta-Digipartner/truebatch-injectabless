/**
 * The block description format. A block is DATA: the fields a person records, the settings a master step fills, the
 * templates it applies to them, its default instruction and signatures. One engine runs every block the same way; a
 * new block is a new description file (listed in index.ts).
 *
 * Calculation arguments are the template's own input object, written as JSON. A string "$name" is replaced by the
 * value of this step's field, setting or earlier calculation of that name; everything else is passed as written.
 * "$name?" names an optional setting or field (left out when it is not set, and left out of a list). "$prev.name" is the
 * same field or calculation in the previous round of a repeat-until step (in round 1 the calculation waits).
 */
import { z } from 'zod';
import { findUnit } from '../templates/index.js';
import { TEMPLATES } from '../engine/templates.js';

const name = z.string().regex(/^[a-z][a-zA-Z0-9]{0,39}$/);

// bulk: a released batch of TrueBatch Injectables, its filled and inspected units (packing; pulled from its
// batch_fact_v1, server/pull.ts).
export const FIELD_KINDS = ['number', 'text', 'yes-no', 'choice', 'timer', 'lot', 'machine', 'room', 'bulk'] as const;
export const fieldSchema = z.object({
  name,
  label: z.string().min(1),
  // Fix round 21 Nov 2026 (A2): the text setting whose value the master gives as this field's label (what a lab test
  // is: "Assay of ondansetron"); the label above while the master leaves it empty.
  labelFrom: name.optional(),
  kind: z.enum(FIELD_KINDS),
  // number: the unit from the unit list, or "$setting" when the master step names it.
  unit: z.string().optional(),
  // number: a list of exactly this many readings (e.g. 20 tablet weights), or engine change 4: "$setting", a number
  // setting of the block the master step sets (1-100: one reading per filling needle or probe).
  count: z.union([z.number().int().min(2).max(100), z.string().regex(/^\$[a-z][a-zA-Z0-9]*$/)]).optional(),
  // choice: the fixed list.
  options: z.array(z.string().min(1)).optional(),
  optional: z.boolean().optional(),
  // A critical process parameter (owner, 19 Dec 2026): marked so on screen and in the batch record, and listed there.
  cpp: z.boolean().optional(),
  // text: read from a label's code with a scanner (or typed from under the code): never kept as typed only, the server
  // reads what the code says and refuses another batch, product, material, lot or area (server/scan.ts). Packing: 'bulk'
  // the batch label on the filled units, 'issued' the issue label of a packing material.
  scan: z.enum(['material', 'batch', 'room', 'bulk', 'issued']).optional(),
  // Comes only from a link while it answers (the cleaning facts of a machine or room): never asked for then.
  pulled: z.boolean().optional(),
  // text: a calendar date, picked from a date picker and kept as YYYY-MM-DD; shown as "31 Oct 2029".
  date: z.boolean().optional(),
  // Engine change 6: a date that is an item's use-by (a sterilised load, a decontaminated isolator, a held bulk): an
  // expired one is refused when recorded, and one that expires while the step is under way needs a deviation note.
  useBy: z.boolean().optional(),
  // machine: words of master data's type it takes (any of them, without case), e.g. ["balance"]; none: any type. A type
  // with one of the notTypes words is not taken (a QC lab "Analytical balance" is not a dispensing balance).
  types: z.array(z.string().regex(/^[a-z][a-z ]*$/)).optional(),
  notTypes: z.array(z.string().regex(/^[a-z][a-z ]*$/)).optional(),
  // machine (loop round 3): why a type with a notTypes word is not taken, said when such a machine is refused.
  notTypesWhy: z.string().min(1).optional(),
  // machine (fix round 21 Nov 2026, A8): a capability the machine must have, named in master data's type or name (any
  // of these words, without case): an isolator filler is "Vial filling machine (isolator)".
  capability: z.array(z.string().regex(/^[a-z][a-z -]*$/)).optional(),
  // machine (loop round 5): the sterilising process of the master step (shared/engine/picks.ts STERILISING): only a
  // steriliser of that process is taken. Never in a block: the step's settings or name give it (stepFields).
  process: z.enum(['saturated steam', 'superheated water', 'steam-air mixture', 'moist heat', 'dry heat']).optional(),
  // number: a QC result of this batch (from the QC report). While the LIMS link answers it is picked from the batch's
  // approved CoA in LIMS (result_v1, its reported figure); absent or down, typed by hand (shared/engine/lims.ts).
  // Round 42 (owner: in-process lab tests are picked from LIMS, not typed): 'in_process' is an in-process test done in
  // the QC lab on a sample of THIS step. The step publishes a lab request when it starts (report.lab_request_v1); the
  // field picks a result of an approved in-process report of that request (its reported figure; a list of readings
  // picks LIMS's individual values, in order, exactly `count` of them). `true` stays the release CoA's result (no
  // injectables block uses it; kept as in every edition). Round 44: a result fills only the field LIMS names in
  // result_v1.ipc_field.
  qc: z.union([z.literal(true), z.literal('in_process')]).optional(),
  // An in-process list (qc 'in_process', count): what LIMS's reported figure of the result is, worked out again from the
  // values picked and compared (rounded as LIMS wrote it): 'mean' of the values, or 'AV' the acceptance value of
  // content uniformity (T14, with the step's coating). LIMS's own figure must then agree.
  figure: z.enum(['mean', 'AV']).optional(),
  // A staged in-process list: the field that holds the next stage's readings (content uniformity: 20 more after 10).
  // LIMS keeps one result with every value in order (10, then 30 after the second stage): this field takes the first
  // values, the next stage's field the rest.
  nextStage: name.optional(),
}).strict();
// A packing line: master data's labelling machines, cartoners, tray and blister packers, and packing lines.
export const PACKING_LINE = ['label', 'carton', 'tray', 'blister', 'packing line'];
// Any machine of a packing line (the cartoner after the labeller): each is cleared before its own stage.
export const LINE_OR_MACHINE = [...PACKING_LINE, 'check weigh', 'case packer', 'bundling', 'capper', 'coder'];

export const SETTING_KINDS = ['quantity', 'limit', 'number', 'text', 'material'] as const;
export const settingSchema = z.object({
  name,
  label: z.string().min(1),
  kind: z.enum(SETTING_KINDS),
  // text: the fixed list the master picks from.
  options: z.array(z.string().min(1)).optional(),
  optional: z.boolean().optional(),
  // quantity: never a batch quantity (as TrueBatch Tablets), so a formula line (its batch quantity) and a batch value of
  // the header (the batch size, volume, mass, expected units) are refused (checks.ts), and the designer does not offer
  // them. 'tablet': a value per vial or container (the fill target); the header's nominal fill and fill target, an
  // earlier step's result and a typed value are taken. 'tolerance': a small difference (the largest change between
  // rounds of drying to constant weight); typed only, no header value or earlier step.
  notBatch: z.enum(['tablet', 'tolerance']).optional(),
}).strict();

export const calcSchema = z.object({
  name,
  label: z.string().min(1),
  template: z.string(),
  // A critical process parameter's check (owner, 19 Dec 2026).
  cpp: z.boolean().optional(),
  args: z.record(z.string(), z.unknown()),
}).strict();

export const blockSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9-]{0,39}$/),
  version: z.number().int().min(1),
  name: z.string().min(1),
  instruction: z.string().min(1),
  // TI-08: weighing, charge-in, yield and line clearance always need a second-person check.
  gmp: z.enum(['weighing', 'charge-in', 'yield', 'line-clearance']).optional(),
  // Default signatures: the performer always signs; a second person checks when true.
  checker: z.boolean(),
  fields: z.array(fieldSchema).min(1),
  settings: z.array(settingSchema),
  calcs: z.array(calcSchema),
  // For repeat-until: the calculation whose check stops the rounds (the master step may name another).
  stop: name.optional(),
  // Rounds every N minutes (periodic in-process checks); the master may not set more than maxMinutes (TI-15).
  // alongside: the steps after it open once its first round is done, and its rounds go on beside them; the stage
  // closes only when its stop check passes (packing: the periodic checks of a running line).
  periodic: z.object({ maxMinutes: z.number().int().positive(), alongside: z.boolean().optional() }).strict().optional(),
  // Engine change 2: an event log beside the stage (interventions, stoppages, time out of the fridge). Its entries are
  // rounds of the step that the operator adds at any time while the stage runs, each recorded and signed like a step:
  // none is needed, what follows does not wait for it, and when the stage closes no new entry starts. A later step
  // reads a field of all its entries as a list (to total the units removed or the time).
  log: z.boolean().optional(),
  // TI-30: a step only people with this QA-given permission may record and sign (visual inspection).
  needs: z.enum(['inspect']).optional(),
  // Packing: the fields recorded when the batch is issued, as the first step of the record (TI-P2, TI-P7).
  atIssue: z.array(name).min(1).optional(),
  // A block of TrueBatch Injectables Packing (a packing master uses these and the general ones; an injectables master
  // never).
  packing: z.boolean().optional(),
  // A new master step from this block starts as a QA hold (the master may change it).
  qaHold: z.boolean().optional(),
  // The name of a step that names a material, "{material}" its name and code: "Issue {material}".
  title: z.string().regex(/\{material\}/).optional(),
}).strict();

/**
 * The master's written settings of a step, as the person and the auditor read them: the recipe and its set points, the
 * acid and the alkali, the sensor and its fault (client review, 20 Dec 2026). Not a unit's name, and not a text that
 * already is a field's label.
 */
export function masterTexts(block: Pick<Block, 'settings' | 'fields'>, settings: Readonly<Record<string, unknown>>): [label: string, text: string][] {
  return block.settings.flatMap((s): [string, string][] => {
    const v = settings[s.name];
    const hidden = s.kind !== 'text' || /^unit\d*$|Unit$/.test(s.name) || block.fields.some((f) => f.labelFrom === s.name);
    // A hint for the author of the master, in brackets after the label, is not for the reader.
    const label = s.label.replace(/\s*\((shown in the record|membrane,[^)]*|its code[^)]*|e\.g\.[^)]*|moist heat:.*)\)$/, '').trim();
    return hidden || typeof v !== 'string' || !v.trim() ? [] : [[label, v.trim()]];
  });
}

export type BlockField = z.infer<typeof fieldSchema>;
/** A2: the block's fields with the labels the master step gives them (labelFrom). */
export function labelled(fields: readonly BlockField[], settings: Readonly<Record<string, unknown>>): BlockField[] {
  return fields.map((f) => { const v = f.labelFrom ? settings[f.labelFrom] : undefined; return typeof v === 'string' && v.trim() ? { ...f, label: v.trim() } : f; });
}
export type BlockSetting = z.infer<typeof settingSchema>;
export type Block = z.infer<typeof blockSchema>;

// Packing: "$pack.name" is the master's pack fact, "$batch.name" a batch fact recorded at issue, "$earlier.name" this
// field in the earlier rounds of the step (shared/engine/values.ts).
export const PACK_FACTS = ['unitsPerPack', 'packsPerCarton', 'shelfLifeMonths', 'expiryRule', 'type', 'destination', 'gtin', 'mrp'];
export const BATCH_FACTS = ['line', 'bulk', 'mfgDate', 'units', 'packs'];

/** The names inside "$name" strings of calculation arguments ("$name?" optional, "$prev.name" the previous round). */
export function refsIn(x: unknown): string[] {
  if (typeof x === 'string') return x.startsWith('$') ? [x.slice(1).replace(/^(prev|earlier)\./, '').replace(/\?$/, '')] : [];
  if (Array.isArray(x)) return x.flatMap(refsIn);
  if (x && typeof x === 'object') return Object.values(x).flatMap(refsIn);
  return [];
}

/** Problems in a block description; empty when it can be used. */
export function blockProblems(b: Block): string[] {
  const p: string[] = [];
  const parsed = blockSchema.safeParse(b);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
  const names = new Set<string>();
  for (const x of [...b.fields, ...b.settings, ...b.calcs]) {
    if (names.has(x.name)) p.push(`"${x.name}" is used twice`);
    names.add(x.name);
  }
  const settings = new Set(b.settings.map((s) => s.name));
  for (const f of b.fields) {
    if (f.kind === 'number' && !f.unit) p.push(`field ${f.name}: a number needs a unit`);
    if (f.qc === true && (f.kind !== 'number' || f.count !== undefined)) p.push(`field ${f.name}: only a single number is a QC result from QLIMS`);
    if (f.qc === 'in_process' && f.kind !== 'number') p.push(`field ${f.name}: only a number or a list of readings is an in-process result from QLIMS`);
    // TrueBatch Injectables: LIMS gives exactly the values the request names, so an in-process list has a fixed count.
    if (f.qc === 'in_process' && typeof f.count === 'string') p.push(`field ${f.name}: an in-process list from QLIMS has a fixed count, not ${f.count}`);
    if (f.figure && (f.qc !== 'in_process' || f.count === undefined)) p.push(`field ${f.name}: only an in-process list of readings names QLIMS's figure`);
    if (f.figure === 'AV' && !b.settings.some((s) => s.name === 'coating')) p.push(`field ${f.name}: the acceptance value needs the coating setting`);
    if (f.nextStage) {
      const next = b.fields.find((x) => x.name === f.nextStage);
      // A3 (fix round 21 Nov 2026): a chain of stages (dissolution 6, 6, 12), never back to an earlier one.
      const seen = new Set([f.name]);
      for (let x = next; x?.nextStage; x = b.fields.find((y) => y.name === x!.nextStage)) { if (seen.has(x.name)) { p.push(`field ${f.name}: the stages go round in a circle`); break; } seen.add(x.name); }
      if (!next || next.qc !== 'in_process' || next.count === undefined || f.count === undefined || f.qc !== 'in_process') {
        p.push(`field ${f.name}: the next stage is another in-process list of readings`);
      }
    }
    if (f.unit?.startsWith('$') ? !settings.has(f.unit.slice(1)) : f.unit !== undefined && !findUnit(f.unit)) p.push(`field ${f.name}: unknown unit ${f.unit}`);
    if (f.kind === 'choice' && !f.options?.length) p.push(`field ${f.name}: a choice needs options`);
    if (typeof f.count === 'string' && b.settings.find((s) => s.name === String(f.count).slice(1))?.kind !== 'number') p.push(`field ${f.name}: its count ${f.count} is not a number setting`);
  }
  for (const f of b.fields) if (f.labelFrom && b.settings.find((s) => s.name === f.labelFrom)?.kind !== 'text') p.push(`field ${f.name}: its label comes from a text setting`);
  for (const s of b.settings) if (s.options && (s.kind !== 'text' || !s.options.length)) p.push(`setting ${s.name}: only a text setting has a list`);
  for (const s of b.settings) if (s.notBatch && s.kind !== 'quantity') p.push(`setting ${s.name}: only a quantity setting is marked not a batch quantity`);
  const known = new Set([...b.fields.map((f) => f.name), ...b.settings.map((s) => s.name), ...PACK_FACTS.map((x) => `pack.${x}`), ...BATCH_FACTS.map((x) => `batch.${x}`)]);
  for (const f of b.atIssue ?? []) if (!b.fields.some((x) => x.name === f)) p.push(`atIssue: no field ${f}`);
  for (const c of b.calcs) {
    if (!(c.template in TEMPLATES)) p.push(`calculation ${c.name}: unknown template ${c.template}`);
    // "$prev.name" may also name this calculation: its result in the previous round (a running total).
    const prev = new Set(JSON.stringify(c.args).match(/"\$prev\.[a-zA-Z0-9]+/g)?.map((x) => x.slice(7)) ?? []);
    for (const r of refsIn(c.args)) if (!known.has(r) && !(prev.has(r) && r === c.name)) p.push(`calculation ${c.name}: "$${r}" is not a field, setting or earlier calculation`);
    known.add(c.name);
  }
  if (b.stop && !b.calcs.some((c) => c.name === b.stop)) p.push(`stop: no calculation ${b.stop}`);
  return p;
}
