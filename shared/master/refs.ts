/**
 * Fix S5 (2 Dec 2026, port of TrueBatch Tablets): the places where one part of a master names another by its key, the
 * words people read for them (the name, never the key), and the removal of a line, container, packing material,
 * stage or step together with the references that only make sense while it is there. One place for all of it, so no
 * screen leaves a stale key behind.
 *
 * References by key in a master (Injectables and Injectables Packing):
 *  - formula line → formula line: `adjust.compensates[]` (a filler);
 *  - step → formula line, container or closure, or packing material: a setting `{ formula: key }` (the material
 *    weighed, charged, issued or reconciled; a batch quantity);
 *  - step → an earlier step (of this or an earlier stage): a setting `{ ref: "stage/step/name" }` (also a stage yield's
 *    theoretical quantity);
 *  - step → a step of the same stage: `orderAfter`;
 *  - stage → stage: `uses[]` (the intermediates it uses);
 *  - stage → a step of an earlier stage: `startsAfter` ("stage/step", results that come later);
 *  - time limit → two steps: `timeLimits[].from.step` / `.to.step` ("stage/step", TI-17);
 *  - the answers to warnings, keyed by the warning and its line ("label-basis/<line>") or stage and step
 *    ("order/<stage>/<step>").
 *
 * Removing an item drops the references that only qualify it (a filler's tick, an order rule, a stage's "uses", an
 * answer). A step setting, a time limit or a "starts after" that points at it is LEFT: it says what the step, the limit
 * or the stage does, and clearing it would change that silently. The master check names it ("… (removed)") and the
 * screen lists it, so the author re-points it or removes it.
 */
import { findBlock } from '../blocks/index.js';
import { stepTitle } from '../engine/batch.js';
import { lineName, goneWords, materialLines, type MasterDoc, type Stage } from './schema.js';

/** The words for a key that names nothing any more. */
export const removedWords = (key: string) => `${key} (removed)`;

/** A formula line, container or packing material by its name; a key that names none, as "key (removed)". */
export function lineWords(doc: MasterDoc, key: string): string {
  const l = materialLines(doc).find((x) => x.key === key);
  return (l?.name && lineName(doc, l)) || goneWords(doc, 'line', key);
}
/** A stage by its name; a key that names none, as "key (removed)". */
export function stageWords(doc: MasterDoc, key: string): string {
  return doc.stages.find((s) => s.key === key)?.name || goneWords(doc, 'stage', key);
}
/** A step by its number and title in its stage ("2. Weigh Ondansetron (API-OND)"), or "key (removed)". */
export function stepWords(doc: MasterDoc, stage: Stage | undefined, key: string): string {
  const j = stage?.steps.findIndex((t) => t.key === key) ?? -1;
  return j < 0 ? goneWords(doc, 'step', `${stage?.key ?? ''}/${key}`) : `${j + 1}. ${stepTitle(doc, stage!.steps[j]!)}`;
}
/** A step named by "stage/step" in words: "Compounding › Mix", or with "(removed)" for a part that is gone. */
export function stepRefWords(doc: MasterDoc, ref: string): string {
  const [sk = '', tk = ''] = ref.split('/');
  const s = doc.stages.find((x) => x.key === sk);
  if (!s) return `${goneWords(doc, 'stage', sk)} › ${goneWords(doc, 'step', `${sk}/${tk}`).replace(/ \(removed\)$/, '')}`;
  const t = s.steps.find((x) => x.key === tk);
  return `${s.name} › ${t ? stepTitle(doc, t) : goneWords(doc, 'step', `${sk}/${tk}`)}`;
}
/** An earlier step's value ("stage/step/name") in words: "Compounding › Mix › pH", "(removed)" for a part that is gone. */
export function refWords(doc: MasterDoc, ref: string): string {
  const [sk = '', tk = '', name = ''] = ref.split('/');
  const s = doc.stages.find((x) => x.key === sk);
  if (!s) return `${goneWords(doc, 'stage', sk)} › ${goneWords(doc, 'step', `${sk}/${tk}`).replace(/ \(removed\)$/, '')} › ${name}`;
  const t = s.steps.find((x) => x.key === tk);
  if (!t) return `${s.name} › ${goneWords(doc, 'step', `${sk}/${tk}`)} › ${name}`;
  const b = findBlock(t.block);
  const f = b && [...b.fields, ...b.calcs].find((x) => x.name === name);
  return `${s.name} › ${stepTitle(doc, t)} › ${f?.label ?? removedWords(name)}`;
}

// The answers keyed by a formula line ("<kind>/<line>…") and by a stage and step ("<kind>/<stage>/<step>…").
const LINE_ANSWERS = ['double-adjustment', 'fill-potency', 'hydrate', 'label-basis', 'nominal-content', 'per-gram', 'salt-factor', 'solution', 'solvent-wet', 'two-bases'];
const STEP_ANSWERS = ['after-filter', 'bioburden-basis', 'irradiation-dose', 'low-f0', 'order', 'ratio-basis', 'two-sided'];

/** The answers whose line, or stage and step, is still in the master (an answer to a removed item is dropped). */
function keptAnswers(doc: MasterDoc): MasterDoc {
  if (!doc.answers) return doc;
  const kept = Object.entries(doc.answers).filter(([k]) => {
    const [kind = '', a = '', b = ''] = k.split('/');
    if (LINE_ANSWERS.includes(kind)) return doc.formula.some((l) => l.key === a);
    if (STEP_ANSWERS.includes(kind)) return doc.stages.some((s) => s.key === a && s.steps.some((t) => t.key === b));
    return true;
  });
  if (kept.length === Object.keys(doc.answers).length) return doc;
  const { answers: _, ...rest } = doc;
  return kept.length ? { ...rest, answers: Object.fromEntries(kept) } : rest;
}

/** A key made from a name or item code, as the designer makes them ("API-BCL" → "api-bcl"); newKey adds "-2" … when taken. */
export const keyBase = (base: string) => base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'item';

/** Every formula line or packing material key the master names by reference (step settings, fillers, second APIs, ratios). */
function lineRefs(doc: MasterDoc): Set<string> {
  const out = new Set<string>();
  for (const s of doc.stages) for (const t of s.steps) for (const v of Object.values(t.settings ?? {})) {
    if (v && typeof v === 'object' && 'formula' in v && typeof v.formula === 'string') out.add(v.formula);
  }
  for (const l of doc.formula) {
    const a = l.adjust as { compensates?: string[]; content?: { second?: { line?: string } } } | undefined;
    for (const k of a?.compensates ?? []) out.add(k);
    if (a?.content?.second?.line) out.add(a.content.second.line);
  }
  for (const r of (doc.header as { ratios?: { first: string; second: string }[] }).ratios ?? []) { out.add(r.first); out.add(r.second); }
  return out;
}

/**
 * Screen round 3 Dec 2026 (D11): a line removed before the names of removed items were kept (D8) is named from master
 * data, by the item code its key was made from ("api-bcl" → API-BCL → its name); the key only when no item matches.
 * The names are added to `removed` as D8 keeps them; a name kept already stays.
 */
export function withItemNames(doc: MasterDoc, items: readonly { code: string; name: string }[]): MasterDoc {
  const here = new Set(materialLines(doc).map((l) => l.key));
  const add = [...lineRefs(doc)].filter((k) => !here.has(k) && !doc.removed?.[`line:${k}`]).map((k): [string, string | undefined] => {
    const item = items.find((i) => keyBase(i.code) === k) ?? items.find((i) => k.startsWith(`${keyBase(i.code)}-`) && /^\d+$/.test(k.slice(keyBase(i.code).length + 1)));
    return [`line:${k}`, item?.name];
  });
  return keepName(doc, add);
}

/** The draft with the names of removed items kept (D8), so a reference left to one reads by its name. */
function keepName(doc: MasterDoc, entries: [string, string | undefined][]): MasterDoc {
  const add = entries.filter((e): e is [string, string] => !!e[1]);
  return add.length ? { ...doc, removed: { ...doc.removed, ...Object.fromEntries(add) } } : doc;
}

/** Removes formula line i, and with it every other line's tick that compensates it and its answers. Step settings that name it stay. */
export function withoutLine(doc: MasterDoc, i: number): MasterDoc {
  const gone = doc.formula[i]?.key;
  if (gone !== undefined) doc = keepName(doc, [[`line:${gone}`, doc.formula[i]!.name]]);
  const formula = doc.formula.filter((_, j) => j !== i);
  if (gone === undefined || formula.some((l) => l.key === gone)) return { ...doc, formula };
  const lines = formula.map((l) => {
    const a = l.adjust;
    if (!a?.compensates?.includes(gone)) return l;
    const next = { ...a };
    const left = a.compensates.filter((k) => k !== gone);
    if (left.length) next.compensates = left;
    else delete next.compensates;
    if (Object.keys(next).length) return { ...l, adjust: next };
    const { adjust: _, ...rest } = l;
    return rest;
  });
  return keptAnswers({ ...doc, formula: lines });
}

/** Removes container or closure i. Its issue and count steps stay: the master check names them to re-point or remove. */
export function withoutContainer(doc: MasterDoc, i: number): MasterDoc {
  const c = doc.containers?.[i];
  if (c) doc = keepName(doc, [[`line:${c.key}`, c.name]]);
  const containers = (doc.containers ?? []).filter((_, j) => j !== i);
  if (containers.length) return { ...doc, containers };
  const { containers: _, ...rest } = doc;
  return rest;
}

/** Removes packing material i. Its issue and reconciliation steps stay: the master check names them to re-point or remove. */
export function withoutPackMaterial(doc: MasterDoc, i: number): MasterDoc {
  if (!doc.pack) return doc;
  const m = doc.pack.materials[i];
  const named = m ? keepName(doc, [[`line:${m.key}`, m.name]]) : doc;
  return { ...named, pack: { ...doc.pack, materials: doc.pack.materials.filter((_, j) => j !== i) } };
}

/**
 * Removes stage i, and with it every other stage's "uses" of it (screen round 2 Dec 2026, B2) and its answers. A step,
 * a time limit or a "starts after" that names one of its steps stays: the master check names it.
 */
export function withoutStage(doc: MasterDoc, i: number): MasterDoc {
  const gone = doc.stages[i]?.key;
  const st = doc.stages[i];
  if (st) doc = keepName(doc, [[`stage:${st.key}`, st.name], ...st.steps.map((t): [string, string] => [`step:${st.key}/${t.key}`, stepTitle(doc, t)])]);
  const stages = doc.stages.filter((_, j) => j !== i)
    .map((s) => (gone !== undefined && s.uses.includes(gone) && !doc.stages.some((x, j) => j !== i && x.key === gone) ? { ...s, uses: s.uses.filter((k) => k !== gone) } : s));
  return keptAnswers({ ...doc, stages });
}

/**
 * Removes step ti of stage si, and with it the order rule of a step of the same stage that must come after it, and its
 * answers. A step, a time limit or a "starts after" that names it stays: the master check names it.
 */
export function withoutStep(doc: MasterDoc, si: number, ti: number): MasterDoc {
  if (doc.stages[si]?.steps[ti]) doc = keepName(doc, [[`step:${doc.stages[si]!.key}/${doc.stages[si]!.steps[ti]!.key}`, stepTitle(doc, doc.stages[si]!.steps[ti]!)]]);
  const stage = doc.stages[si];
  if (!stage) return doc;
  const gone = stage.steps[ti]?.key;
  const steps = stage.steps.filter((_, j) => j !== ti).map((t) => {
    if (gone === undefined || t.orderAfter !== gone || stage.steps.some((x, j) => j !== ti && x.key === gone)) return t;
    const { orderAfter: _, ...rest } = t;
    return rest;
  });
  return keptAnswers({ ...doc, stages: doc.stages.map((s, j) => (j === si ? { ...s, steps } : s)) });
}
