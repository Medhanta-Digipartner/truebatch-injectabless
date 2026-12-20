/**
 * What is open in a batch, and its timers, computed from the master version and the step events. Nothing is stored:
 * the event log is the single source of truth.
 */
import { findBlock, labelled, type Block } from '../blocks/index.js';
import { lineName, lineQualifier, goneWords, materialLines, type MasterDoc, type Step } from '../master/schema.js';
import { keyId, sinceUndo, stepState, type EventKind, type State, type StepEvent, type StepKey } from './state.js';
import { c1WithinLimits, convert, Dec, findUnit } from '../templates/index.js';
import { currentValues, sameValue, durationId, durations, evaluate, failed, headerValue, HEADER_WORDS, inputChanges, type Current } from './values.js';
import { CERTIFICATE, fieldLabel, handEntered, handFields, isHand } from './links.js';
import { ROOM_CLEARANCE } from './rooms.js';
import { PLANT_TZ, plantClock, plantDate } from '../plant-time.js';

/** The plant's calendar day of a moment (YYYY-MM-DD). */
const plantDayOf = (t: Date) => t.toLocaleDateString('en-CA', { timeZone: PLANT_TZ });

export interface StepView extends Current {
  key: StepKey;
  id: string;
  stageKey: string;
  stepKey: string;
  state: State;
  needsResign: boolean;
  // Why a waiting step is not open yet.
  blocked?: string;
  events: StepEvent[];
  // The changes to inputs from other steps since the results were worked out: the results shown are worked out
  // again (not stored), and the step must be signed again (and checked again).
  inputChanged: StepEvent[];
  // F4 by rule: the master's rule left this step out (it is not applicable without an operator's choice).
  leftOut?: string;
  // The stop check of a repeat-until round that may still be repeated has not passed: "not yet", not out of limits.
  notYet?: string;
}

/**
 * A step as people name it: the master's name for it, or the block's name and the formula line or the thing checked.
 * A packing material step names its material first ("Issue Printed aluminium foil (PM-101)"), so the issue steps of
 * the pack's materials never look alike.
 */
export function stepTitle(doc: MasterDoc, st: Step): string {
  const block = findBlock(st.block);
  // Loop round 3 (TI260030, D11): a seal check the master renames ("Cap the vials and check the seals") still names the
  // master's closure, so every round of the record says which closure was checked.
  const closure = block?.id === 'seal-check' && typeof st.settings.closure === 'string' ? st.settings.closure : undefined;
  if (st.name) return closure && !st.name.toLowerCase().includes(closure.toLowerCase()) ? `${st.name}: ${closure}` : st.name;
  const line = Object.values(st.settings).find((v): v is { formula: string } => typeof v === 'object' && 'formula' in v);
  const m = line && materialLines(doc).find((l) => l.key === line.formula);
  // D12: a material in two layers (or places) of the master says which one.
  const q = m ? lineQualifier(doc, m.key) : '';
  if (m && block?.title) return block.title.replace('{material}', `${m.name} (${m.code}${q ? `, ${q}` : ''})`);
  // Fix S5 (D5): a material no longer in the master reads as its key and "(removed)" (the master check names it).
  const what = line ? (m ? lineName(doc, m) : goneWords(doc, 'line', line.formula)) : typeof st.settings.what === 'string' ? st.settings.what : undefined;
  // A pack without a leaflet has its cartons checked, not a leaflet (owner, 17 Nov 2026).
  if (block?.id === 'carton-check' && doc.pack && !doc.pack.materials.some((x) => x.kind === 'leaflet')) return 'Carton check';
  // Loop round 2 (1 Dec 2026): the seal check (version 3) names the master's closure.
  if (closure) return `${block!.name}: ${closure}`;
  return [block?.name ?? st.key, what].filter(Boolean).join(': ');
}
/** The fields a step asks for: a pack without a leaflet is not asked about a leaflet. */
export function askedFields(doc: MasterDoc, block: Block, st?: { settings: Readonly<Record<string, unknown>> }): Block['fields'] {
  const noLeaflet = block.id === 'carton-check' && doc.pack && !doc.pack.materials.some((x) => x.kind === 'leaflet');
  const fields = noLeaflet ? block.fields.filter((f) => f.name !== 'leaflet') : block.fields;
  // A2: the labels the master step gives (a lab test's "what is tested").
  return st ? labelled(fields, st.settings) : fields;
}
/** Where a step instance is, in words: "Granulation › Dry to an LOD limit (round 2)". */
export function stepLabel(doc: MasterDoc, k: StepKey): string {
  const s = doc.stages[k.stage];
  const st = s?.steps[k.step];
  if (!s || !st) return `step ${keyId(k)}`;
  // Owner 30 Nov 2026: a line clearance round after the first clears another room of the stage (shared/engine/rooms.ts).
  const extra = [s.kind === 'sub-batch' ? `sub-batch ${k.sub}` : '', st.flow.kind === 'repeat-until' ? `round ${k.round}` : '',
    st.block.id === ROOM_CLEARANCE && k.round > 1 ? `room ${k.round}` : ''].filter(Boolean).join(', ');
  return `${s.name} › ${stepTitle(doc, st)}${extra ? ` (${extra})` : ''}`;
}

/**
 * A step as the other products read it (equipment_use_v1.step_name, material_use_v1.step_name): "Granulation ›
 * Granulate to an end point", with the sub-batch, without the round. Kept with the step's "started" event.
 */
export function stepPlace(doc: MasterDoc, k: StepKey): string {
  const s = doc.stages[k.stage];
  const st = s?.steps[k.step];
  return s && st ? `${s.name} › ${stepTitle(doc, st)}${s.kind === 'sub-batch' ? ` (sub-batch ${k.sub})` : ''}` : `step ${keyId(k)}`;
}

/** F4 by a rule of the master on a header value (e.g. the bag premix only for a batch of at most 50 kg); null when the step is in. */
export function leftOutBy(doc: MasterDoc, st: Step): string | null {
  if (!st.onlyIf) return null;
  const h = headerValue(doc, st.onlyIf.header);
  const value = typeof h === 'string' ? h : h.ok ? { value: h.value, unit: h.unit } : undefined;
  const r = value === undefined ? undefined : c1WithinLimits({ value, limit: st.onlyIf.limit });
  return r?.ok && r.check?.pass ? null : `Left out by the master's rule: only when the ${HEADER_WORDS[st.onlyIf.header]} is ${r?.ok ? r.check?.shown ?? '' : 'within its limit'}`;
}
export interface StageView { index: number; key: string; name: string; open: boolean; blocked?: string; closed: boolean }
export interface Timer {
  id: string;
  kind: 'hold' | 'periodic' | 'minimum' | 'duration';
  // The step it applies to (where the timer job records "late").
  key: StepKey;
  label: string;
  from: Date;
  at: Date;
  state: 'running' | 'due soon' | 'due' | 'late';
  // Demo installations only (server/demo.ts): the wait was ended at once by this person; `at` is then the skip.
  skipped?: { person: number | null; at: Date };
}

const MINUTE = 60_000;
// As in the Logbook: due soon once 85 % of the allowed time has passed.
const DUE_SOON = 0.85;
const phase = (from: Date, at: Date, now: Date): Timer['state'] =>
  now > at ? 'late' : now.getTime() - from.getTime() >= (at.getTime() - from.getTime()) * DUE_SOON ? 'due soon' : 'running';
const earliest = (events: readonly StepEvent[], kind: EventKind) =>
  events.filter((e) => e.kind === kind).map((e) => e.at).sort((a, b) => a.getTime() - b.getTime())[0];
const latest = (events: readonly StepEvent[], kinds: EventKind[]) => events.filter((e) => kinds.includes(e.kind)).at(-1)?.at;
const noteAfter = (events: readonly StepEvent[], t: Date | undefined) => events.some((e) => e.kind === 'note' && (!t || e.at > t));
const plus = (t: Date, minutes: number) => new Date(t.getTime() + minutes * MINUTE);
// Demo only: a 'demo_wait_skipped' event satisfies its timer's wait: the timer is due from the skip and never late.
const skipOf = (events: readonly StepEvent[], id: string) => events.find((e) => e.kind === 'demo_wait_skipped' && e.payload.timer === id);
const skipped = (e: StepEvent | undefined) => (e ? { skipped: { person: e.person, at: e.at } } : {});
/**
 * Loop round 2 (1 Dec 2026, TI260027: a 2,880 min freeze-drying cycle signed in the minute its loading finished): the
 * phases of a freeze-drying cycle from its printout run after the freeze-dryer was loaded, so the cycle step is finished
 * no sooner than the end of loading (the loading step's "Loading finished at", else its signing) plus the phases' total.
 * Loop round 3 (TI260029: a 60 min terminal sterilisation load signed 1 minute after the step started): a sterilisation
 * load (terminal sterilisation, or items and equipment) is finished no sooner than its start plus the longest of the
 * recorded exposure time, the cycle's phases (from the printout) and the time its temperature readings span
 * (readings x the time between them). Null when there is nothing to compare yet (no times recorded, or not started).
 */
export function cycleWait(doc: MasterDoc, events: readonly StepEvent[], v: Pick<StepView, 'key' | 'values'> & { events?: readonly StepEvent[] }): CycleWait | null {
  const stage = doc.stages[v.key.stage];
  const step = stage?.steps[v.key.step];
  const id = step?.block.id;
  if (!stage || !step) return null;
  if (id === 'lyo-cycle') {
    const total = minutesOf(v.values.phaseMinutes);
    const ti = stage.steps.findIndex((t) => t.block.id === 'lyo-load');
    const load = ti < 0 ? [] : events.filter((e) => e.stage === v.key.stage && e.sub === v.key.sub && e.step === ti);
    const done = earliest(load, 'done');
    if (!done || !total) return null;
    const typed = currentValues(load).values.loadedAt;
    const at = typeof typed === 'string' ? new Date(typed) : null;
    const from = at && !Number.isNaN(at.getTime()) && at < done ? at : done;
    return { kind: 'lyo', from, at: plus(from, total), minutes: total };
  }
  if (id !== 'terminal-sterilise' && id !== 'sterilise') return null;
  const started = earliest(v.events ?? [], 'started');
  // The readings of a probe span (readings - 1) intervals (the first is taken at the start of the printout's time).
  const interval = minutesOf(typeof step.settings.interval === 'string' ? quantityOf(step.settings.interval) : undefined);
  const readings = Math.max(0, ...['probe1', 'probe2', 'probe3'].map((n) => (Array.isArray(v.values[n]) ? (v.values[n] as unknown[]).length : 0)));
  const minutes = Math.max(minutesOf(v.values.exposure) ?? 0, minutesOf(v.values.phaseMinutes) ?? 0, interval && readings > 1 ? interval * (readings - 1) : 0);
  if (!started || !minutes) return null;
  return { kind: 'load', from: started, at: plus(started, minutes), minutes };
}
export interface CycleWait { kind: 'lyo' | 'load'; from: Date; at: Date; minutes: number }
/** "3 min" (a master setting) as a recorded quantity. */
const quantityOf = (text: string) => { const m = /^\s*(\d+(?:\.\d+)?)\s*(\S+)\s*$/.exec(text); return m ? { value: m[1], unit: m[2] } : undefined; };
/** A recorded time (or a list of times, added up) in minutes; null when there is none or it is not a time. */
function minutesOf(x: unknown): number | null {
  const list = Array.isArray(x) ? x : x === undefined ? [] : [x];
  if (!list.length) return null;
  const min = findUnit('min')!;
  let total = new Dec(0);
  for (const q of list as { value?: unknown; unit?: unknown }[]) {
    const u = typeof q?.unit === 'string' ? findUnit(q.unit) : undefined;
    if (!u || u.kind !== 'time' || typeof q.value !== 'string' || !/^\d+(\.\d+)?$/.test(q.value)) return null;
    total = total.plus(convert(new Dec(q.value), u, min));
  }
  return total.isZero() ? null : total.toNumber();
}

/**
 * Demo only: a wait that can be skipped now (running and not skipped yet). Round 4 (Injectables TI260031 G9): only a
 * minimum (a minimum time, a cycle, a mixing time, the next periodic check), never a maximum (a hold time or a time
 * limit, kind 'hold'): a maximum is not waited for, and a skip would stop it from ever going late.
 */
export const skippable = (t: { kind: Timer['kind']; state: Timer['state']; skipped?: unknown }) => t.kind !== 'hold' && !t.skipped && (t.state === 'running' || t.state === 'due soon');
/** Demo only: the step a skip is recorded on: the step that waits (a periodic check: the round that started it). */
export const skipKey = (t: Pick<Timer, 'kind' | 'key'>): StepKey => (t.kind === 'periodic' ? { ...t.key, round: t.key.round - 1 } : t.key);

const stopName = (st: Step) => (st.flow.kind === 'repeat-until' ? st.flow.stop ?? findBlock(st.block)?.stop : undefined);
const maxRounds = (st: Step) => (st.flow.kind === 'repeat-until' ? st.flow.maxRounds ?? 1 : 1);
const notYetOf = (st: Step, round: number, results: Current['results']) => {
  const stop = stopName(st);
  return stop && round < maxRounds(st) && failed(results[stop]) ? stop : undefined;
};
/**
 * End-to-end run 29 Nov 2026: the values a step leaves empty although the master gives them limits (an in-process pH or
 * assay with its limits set, every result field optional): their labels. Such a value is recorded before the step is
 * signed (picked from QLIMS once QC approved it, or typed while QLIMS cannot be reached), the check and a QA hold wait
 * for it, and the release review lists one left empty: an empty value is never "within its limits".
 */
export function limitedMissing(doc: MasterDoc, v: Pick<StepView, 'key' | 'values'>): string[] {
  const st = doc.stages[v.key.stage]?.steps[v.key.step];
  const block = st && findBlock(st.block);
  if (!st || !block) return [];
  return limitedFields(block, askedFields(doc, block, st), st.settings).filter((f) => v.values[f.name] === undefined).map((f) => f.label);
}
/** The optional fields the master gives limits (checked by a C1 calculation against a limit it sets): required to sign. */
export function limitedFields(block: Block, fields: Block['fields'], settings: Readonly<Record<string, unknown>>): Block['fields'] {
  const ref = (x: unknown) => (typeof x === 'string' && x.startsWith('$') ? x.slice(1).replace(/\?$/, '') : undefined);
  return block.calcs.flatMap((c) => {
    const f = c.template === 'C1' ? fields.find((x) => x.name === ref(c.args.value)) : undefined;
    const limit = ref(c.args.limit);
    return f?.optional && limit && settings[limit] !== undefined ? [f] : [];
  });
}
/** The results out of limits: a real limit failure, never a round that is "not yet" (TI-14). */
export const outOfLimits = (v: Pick<StepView, 'results' | 'notYet'>) => Object.entries(v.results).filter(([n, r]) => n !== v.notYet && failed(r));
/**
 * Fix 30 Nov 2026 (data integrity): the recorded values a new record changes while the step shows results out of
 * limits, and those results in words. A change then needs a reason; the first value stays in the record (values.ts),
 * in QA's review and in the PDF as a corrected out-of-limit reading. A value recorded for the first time, or the same
 * value again, is no change.
 */
export function outOfLimitsChange(doc: MasterDoc, v: Pick<StepView, 'key' | 'values' | 'results' | 'notYet'>, values: Record<string, unknown>,
  after?: StepView['results']): { fields: string[]; out: string[]; now: string[]; within: boolean } {
  const out = outOfLimits(v);
  const fields = out.length ? Object.keys(values).filter((k) => v.values[k] !== undefined && !sameValue(v.values[k], values[k])) : [];
  if (!fields.length) return { fields: [], out: [], now: [], within: false };
  const calcs = findBlock(doc.stages[v.key.stage]!.steps[v.key.step]!.block)?.calcs ?? [];
  const text = (n: string, r: StepView['results'][string] | undefined) => `${calcs.find((c) => c.name === n)?.label ?? n}: ${r?.ok ? r.shown : 'not worked out'}`;
  // Screen round S3 (Injectables TI260045): the reason dialog showed only the old result while the new value brings the
  // step back within limits; the same results worked out with the new values are said too.
  const now = after ? out.map(([n]) => text(n, after[n])) : [];
  return { fields, out: out.map(([n, r]) => text(n, r)), now, within: !!after && out.every(([n]) => after[n] !== undefined && !failed(after[n]!)) };
}
/** A "not yet" worked line in plain words: the stop check is not reached yet and the rounds go on (a terminated batch: they do not). */
export const notYetText = (shown: string, terminated = false, followed = false) => {
  // A round that another followed (a record read afterwards): said in the past, not as an open step.
  const again = terminated ? 'not reached (terminated)' : followed ? 'not reached in this round; the next round followed' : 'not reached yet';
  return shown.replace(/:\s*OUT OF LIMITS(?: \([^)]*\))?/g, `: ${again}`).replace(/:\s*FAIL\b/g, `: ${terminated ? 'not reached (terminated)' : followed ? 'not reached in this round; the next round followed' : 'not yet'}`);
};
/** A later round of the step was started: this round's stop check not being reached is history. */
export const followedBy = (v: { key: StepKey }, all: readonly { key: StepKey; state?: string }[]) =>
  all.some((o) => o.key.stage === v.key.stage && o.key.sub === v.key.sub && o.key.step === v.key.step && o.key.round > v.key.round && o.state !== 'waiting' && o.state !== 'open');
/** A round of a terminated batch whose stop check is "not reached (terminated)": only the last round of its step. An earlier round was followed by another: its rounds went on. */
// A later round counts only if it was started: a next round that never started (waiting or open) does not mean the rounds went on.
export const cutShort = (terminated: unknown, v: { key: StepKey }, all: readonly { key: StepKey; state?: string }[]) =>
  !!terminated && !all.some((o) => o.key.stage === v.key.stage && o.key.sub === v.key.sub && o.key.step === v.key.step && o.key.round > v.key.round
    && o.state !== 'waiting' && o.state !== 'open');
/** A step a terminated batch left unfinished, in words that never say it is still to come (PDF and screens; owner 16 Nov 2026). */
export const TERMINATED_STATE: Partial<Record<State, string>> = {
  waiting: 'terminated, not started', open: 'terminated, not started', in_progress: 'terminated, not finished', done_awaiting_check: 'terminated, not checked',
};
function stopPassed(v: StepView, st: Step): boolean {
  const r = v.results[stopName(st) ?? ''];
  return r?.ok === true && r.check?.pass === true;
}
/** Round 43: this round, signed done, ends the step's rounds (a step without rounds always): its open lab requests close. */
export const endsTheRounds = (v: StepView, st: Step) => st.flow.kind !== 'repeat-until' || stopPassed(v, st) || v.key.round >= maxRounds(st);
// Done enough for what follows: with `wait`, a step that needs a check must be checked.
const finished = (v: StepView, wait: boolean) =>
  v.state === 'done' || v.state === 'checked' || v.state === 'not_applicable' || (v.state === 'done_awaiting_check' && !wait);

/** Why what comes after a step (its last round) cannot open yet; null when it can. */
function after(doc: MasterDoc, st: Step, last: StepView, wait: boolean): string | null {
  const label = `“${stepTitle(doc, st)}”`;
  if (!finished(last, wait)) return `Waits for ${label}${last.state === 'done_awaiting_check' ? ' to be checked' : ''}`;
  if (last.state === 'not_applicable') return null;
  if (st.flow.kind === 'qa-hold' && !last.events.some((e) => e.kind === 'qa_released_hold')) return `Waits for QA to release the hold on ${label}`;
  if (st.flow.kind === 'repeat-until' && !stopPassed(last, st) && !noteAfter(last.events, latest(last.events, ['done']))) {
    return `${label}: the stop check did not pass in ${last.key.round} round(s), the most allowed: a deviation note is needed`;
  }
  return null;
}

/** Where a time limit's point is: the stage and step indexes of "stage/step", or undefined. */
const pointOf = (doc: MasterDoc, ref: string) => {
  const [sk, tk] = ref.split('/') as [string, string];
  const si = doc.stages.findIndex((s) => s.key === sk);
  const ti = doc.stages[si]?.steps.findIndex((t) => t.key === tk) ?? -1;
  return ti < 0 ? undefined : { si, ti, st: doc.stages[si]!.steps[ti]! };
};
/**
 * Engine change 5: the master's time limits, from step X (start or end) to step Y (start or end), on the hold-time
 * timer (kind 'hold': the same display, due soon, late and deviation note). A start is the step's first start, an end
 * its first time done (any copy or round), as a hold time runs from the first copy done.
 */
/** The shorter of a hold time and the validated maximum (check 49: where a source gives two, the shorter applies). */
const shorter = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));
function limitTimers(doc: MasterDoc, events: readonly StepEvent[], now: Date): Timer[] {
  const out: Timer[] = [];
  for (const l of doc.timeLimits ?? []) {
    const a = pointOf(doc, l.from.step);
    const b = pointOf(doc, l.to.step);
    if (!a || !b) continue;
    const at1 = (p: { si: number; ti: number }, end: boolean) => earliest(events.filter((e) => e.stage === p.si && e.step === p.ti), end ? 'done' : 'started');
    const from = at1(a, l.from.at === 'end');
    if (!from) continue;
    const id = `limit:${l.key}`;
    const skip = skipOf(events, id);
    const hours = shorter(l.hours, l.validatedMaxHours) ?? l.hours;
    const at = skip?.at ?? plus(from, hours * 60);
    const reached = at1(b, l.to.at === 'end');
    const state = reached ? (reached > at && !skip ? 'late' : null) : skip ? 'due' : phase(from, at, now);
    const words = (p: { st: Step }, end: boolean) => `${end ? 'the end' : 'the start'} of “${stepTitle(doc, p.st)}”`;
    if (state) out.push({ id, kind: 'hold', key: { stage: b.si, sub: 1, step: b.ti, round: 1 }, label: `${l.name} (at most ${hours} h, from ${words(a, l.from.at === 'end')} to ${words(b, l.to.at === 'end')})`, from, at, state, ...skipped(skip) });
  }
  return out;
}

// Results compared as stored: a database returns the keys of a JSON object in its own order.
const canonical = (x: unknown): unknown => (Array.isArray(x) ? x.map(canonical) : x && typeof x === 'object'
  ? Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => [k, canonical(v)])) : x);
const sameResults = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Hold times: from the producing stage's last step done (the earliest copy) to the start of the stage that uses it; and the time limits. */
export function holdTimers(doc: MasterDoc, events: readonly StepEvent[], now: Date): Timer[] {
  const out: Timer[] = limitTimers(doc, events, now);
  doc.stages.forEach((s, si) => {
    for (const u of s.uses) {
      const pi = doc.stages.findIndex((p) => p.key === u);
      const p = doc.stages[pi];
      const hours = shorter(p?.produces?.holdHours, p?.produces?.validatedMaxHours);
      if (!p?.produces || !hours) continue;
      const from = earliest(events.filter((e) => e.stage === pi && e.step === p.steps.length - 1), 'done');
      if (!from) continue;
      const id = `hold:${pi}:${si}`;
      const skip = skipOf(events, id);
      const at = skip?.at ?? plus(from, hours * 60);
      const started = earliest(events.filter((e) => e.stage === si), 'started');
      const state = started ? (started > at && !skip ? 'late' : null) : skip ? 'due' : phase(from, at, now);
      if (state) out.push({ id, kind: 'hold', key: { stage: si, sub: 1, step: 0, round: 1 }, label: `Hold time of ${p.produces.name} (${hours} h) before ${s.name}`, from, at, state, ...skipped(skip) });
    }
  });
  return out;
}

/**
 * Every step instance with its state. The next step opens when the previous is done (or checked, when the master
 * says wait for the check); the next stage opens when the previous stage is closed. Preparation stages open any time
 * and must be closed before the stage that uses them. Repeat-until: rounds of the same step until its stop check
 * passes or the most rounds are reached. A sub-batch stage runs N numbered copies side by side.
 */
export function openSteps(doc: MasterDoc, events: readonly StepEvent[], now: Date): { stages: StageView[]; steps: StepView[] } {
  const byKey = new Map<string, StepEvent[]>();
  for (const e of [...events].sort((a, b) => a.id - b.id)) byKey.set(keyId(e), [...(byKey.get(keyId(e)) ?? []), e]);
  const holds = holdTimers(doc, events, now);
  const stages: StageView[] = [];
  const steps: StepView[] = [];
  doc.stages.forEach((s, si) => {
    const why: string[] = [];
    const prev = doc.stages.slice(0, si).map((x, i) => (x.kind === 'preparation' ? -1 : i)).filter((i) => i >= 0).at(-1);
    if (s.kind !== 'preparation' && prev !== undefined && !stages[prev]!.closed) why.push(`Waits for stage ${doc.stages[prev]!.name} to close`);
    for (const u of s.uses) {
      const pi = doc.stages.findIndex((p) => p.key === u);
      if (doc.stages[pi]?.kind === 'preparation' && !stages[pi]?.closed) why.push(`Waits for the preparation ${doc.stages[pi]!.name} to close`);
    }
    // Engine change 3: a stage of results that come later opens once the step it starts after is done (every copy).
    if (s.startsAfter) {
      const [sk, tk] = s.startsAfter.split('/') as [string, string];
      const pi = doc.stages.findIndex((x) => x.key === sk);
      const ti = doc.stages[pi]?.steps.findIndex((t) => t.key === tk) ?? -1;
      const st = doc.stages[pi]?.steps[ti];
      const views = steps.filter((v) => v.key.stage === pi && v.key.step === ti && (v.events.length > 0 || !findBlock(st!.block)?.log));
      if (!st || !views.length || !views.every((v) => finished(v, st.waitForCheck))) why.push(`Starts after “${st ? stepTitle(doc, st) : s.startsAfter}”`);
    }
    const mine = events.filter((e) => e.stage === si);
    for (const h of holds) {
      if (h.key.stage === si && h.state === 'late' && !earliest(mine, 'started') && !noteAfter(mine, h.at)) why.push(`${h.label} ran out: a deviation note is needed`);
    }
    let closed = true;
    // The entry offered next in each event log of the stage: gone once the stage is closed.
    const logs: StepView[] = [];
    for (let sub = 1; sub <= (s.kind === 'sub-batch' ? s.count ?? 1 : 1); sub++) {
      let gate: string | null = why[0] ?? null;
      let running: string | null = null;
      s.steps.forEach((st, ti) => {
        let last: StepView;
        const isLog = !!findBlock(st.block)?.log;
        // 20 Dec 2026: the checks alongside a packing line run beside each other; a step after them that is not one of them
        // (the sensors challenged again at the end) opens only when the line has finished.
        if (running && gate === null && !findBlock(st.block)?.periodic?.alongside) gate = running;
        const before = gate;
        const log: StepView[] = [];
        for (let round = 1; ; round++) {
          const key = { stage: si, sub, step: ti, round };
          const evs = byKey.get(keyId(key)) ?? [];
          const c = currentValues(evs);
          let inputChanged = inputChanges(events, c.uses);
          // A value entered by hand (a link absent or down) needs a second-person check (owner 15 Nov 2026).
          let { state, needsResign } = stepState(evs, st.checker || handEntered(c.source));
          const leftOut = leftOutBy(doc, st);
          if (leftOut) state = 'not_applicable';
          if (inputChanged.length) {
            // Loop round 1 (30 Nov 2026, Capsules TC260012): an input signed again with the same figure (a compensating
            // filler's target unchanged) changes nothing here: the step is not reopened.
            const again = evaluate(doc, events, key, c.values);
            if (sameResults(again, c.results)) inputChanged = [];
            else {
              c.results = again;
              if (state === 'done' || state === 'done_awaiting_check' || state === 'checked') [state, needsResign] = ['in_progress', true];
            }
          }
          const notYet = notYetOf(st, round, c.results);
          last = { key, id: keyId(key), stageKey: s.key, stepKey: st.key, state: state === 'waiting' && gate === null ? 'open' : state, needsResign,
            ...(state === 'waiting' && gate !== null ? { blocked: gate } : {}), events: evs, ...c, inputChanged, ...(leftOut ? { leftOut } : {}), ...(notYet ? { notYet } : {}) };
          steps.push(last);
          if (isLog) log.push(last);
          // A round that has events is always shown (an earlier round may be back in progress after a correction).
          // An event log (engine change 2) offers one more entry after each finished one.
          const more = isLog ? finished(last, st.waitForCheck) && evs.length > 0
            : st.flow.kind === 'repeat-until' && finished(last, st.waitForCheck) && !stopPassed(last, st) && round < maxRounds(st);
          if (!byKey.has(keyId({ ...key, round: round + 1 })) && !more) break;
          gate = isLog ? before : null;
        }
        if (isLog) {
          // An event log holds the stage only while an entry is under way; what follows does not wait for it.
          if (log.some((v) => v.events.length > 0 && !finished(v, true))) closed = false;
          gate = before;
          logs.push(...log.filter((v) => v.events.length === 0));
          return;
        }
        // A periodic check that runs alongside (packing): what follows opens once its first round is done.
        const first = findBlock(st.block)?.periodic?.alongside ? steps.find((x) => x.id === keyId({ stage: si, sub, step: ti, round: 1 })) : undefined;
        gate = first ? (finished(first, st.waitForCheck) ? null : `Waits for the first check of “${stepTitle(doc, st)}”`) : after(doc, st, last!, st.waitForCheck);
        if (first && findBlock(st.block)?.packing && after(doc, st, last!, st.waitForCheck) !== null) running ??= `Waits for the end of “${stepTitle(doc, st)}”`;
        if (after(doc, st, last!, true) !== null) closed = false;
        // Owner 30 Nov 2026: every room's line clearance (each round) is finished and checked before the stage closes.
        if (st.block.id === ROOM_CLEARANCE && steps.some((x) => x.key.stage === si && x.key.sub === sub && x.key.step === ti && after(doc, st, x, true) !== null)) closed = false;
      });
    }
    // A stage with only an event log is closed when its other steps are and no entry is under way, once it has started.
    if (closed && logs.length && s.steps.every((st) => findBlock(st.block)?.log) && !events.some((e) => e.stage === si)) closed = false;
    if (closed) for (const v of logs) steps.splice(steps.indexOf(v), 1);
    stages.push({ index: si, key: s.key, name: s.name, open: why.length === 0, ...(why[0] ? { blocked: why[0] } : {}), closed });
  });
  return { stages, steps };
}

/**
 * A7 (fix round 21 Nov 2026): why a step cannot be undone to weigh another lot; null when it can. Only a weighing of a
 * lot (a weigh step; not a packing master), and only while no later step uses it: the next step of the stage
 * has nothing recorded, and no result of another step was worked out from it.
 */
export function undoRefusal(doc: MasterDoc, events: readonly StepEvent[], key: StepKey): string | null {
  const st = doc.stages[key.stage]?.steps[key.step];
  const block = st && findBlock(st.block);
  if (!block || doc.pack || block.gmp !== 'weighing' || !block.fields.some((f) => f.kind === 'lot')) return 'Only a weighing of a lot can be undone.';
  const mine = events.filter((e) => e.stage === key.stage && e.sub === key.sub && e.step === key.step).map((e) => e.id);
  const next = events.some((e) => e.stage === key.stage && e.sub === key.sub && e.step === key.step + 1);
  const used = events.some((e) => !(e.stage === key.stage && e.sub === key.sub && e.step === key.step) && (e.payload.uses ?? []).some((u) => mine.includes(u)));
  return next || used ? 'A later step has been recorded after this weighing: it cannot be undone now. Correct the value with a reason, or raise a deviation.' : null;
}

/**
 * Loop round 3 (TI260029: "Adjusting solution: none" was accepted with "Volume added this round: 1.0 mL"): values of
 * one step that contradict each other, in plain words (none: they agree). The pH adjustment: no solution means nothing
 * was added (0 mL or empty); a volume added means a solution was picked; a solution picked means a volume was added.
 * Refused when the values are recorded and when the step is signed.
 */
export function valueConflicts(blockId: string, values: Readonly<Record<string, unknown>>): string[] {
  if (blockId !== 'ph-adjust') return [];
  const solution = typeof values.solution === 'string' ? values.solution : undefined;
  const q = values.added as { value?: unknown; unit?: unknown } | undefined;
  const added = q && typeof q.value === 'string' && Number.isFinite(Number(q.value)) ? Number(q.value) : undefined;
  const volume = q ? `${String(q.value)} ${String(q.unit ?? '')}`.trim() : '';
  if (solution === 'none' && added !== undefined && added > 0) return [`Adjusting solution "none" with ${volume} added this round: pick the solution that was added, or record 0 mL when nothing was added.`];
  if (solution && solution !== 'none' && added === 0) return [`Adjusting solution "${solution}" with 0 mL added this round: record the volume added, or pick "none" when nothing was added.`];
  return [];
}

/** Why the performer cannot sign the step as done now; empty when they can. */
export function doneProblems(doc: MasterDoc, all: StepView, now: Date, batchEvents: readonly StepEvent[] = []): string[] {
  // A7: an undone weighing is recorded again: only what came after counts (the start keeps its time).
  const v = { ...all, events: [...all.events.filter((e) => e.kind === 'started'), ...sinceUndo(all.events).filter((e) => e.kind !== 'started')] };
  const st = doc.stages[v.key.stage]?.steps[v.key.step];
  const block = st && findBlock(st.block);
  if (!st || !block) return ['This step has no block'];
  const p: string[] = [];
  // Loop round 1 (30 Nov 2026, TI260026): a field the master names ("Ampoule tips sealed") is named so.
  for (const f of [...labelled(block.fields, st.settings), ...handFields(block.fields, v.source)]) if (!f.optional && v.values[f.name] === undefined) p.push(`${f.label} is not recorded`);
  for (const label of limitedMissing(doc, v)) p.push(`${label} is not recorded: the master sets its limits`);
  for (const r of Object.values(v.results)) if (!r.ok) p.push(r.message);
  p.push(...valueConflicts(st.block.id, v.values));
  // A value of the lot (its use-by date, "released", a certificate value) recorded before the step's current lot is the
  // previous lot's: recorded again for this lot before the step is signed (a lot typed by hand after an MMS lot).
  const setAt = (k: string) => v.events.filter((e) => (e.kind === 'value' || e.kind === 'corrected') && e.payload.values && k in e.payload.values).map((e) => e.id).at(-1);
  for (const lf of block.fields.filter((f) => f.kind === 'lot')) {
    // The event that set the current lot (the same lot picked again is not a new lot).
    let lotAt: number | undefined, prev: unknown;
    for (const e of v.events) if ((e.kind === 'value' || e.kind === 'corrected') && e.payload.values && lf.name in e.payload.values) {
      const lot = e.payload.values[lf.name];
      if (JSON.stringify(lot) !== JSON.stringify(prev)) lotAt = e.id;
      prev = lot;
    }
    if (lotAt === undefined) continue;
    // The label answers ("lot.released", "lot.expiry", "lot.report") are asked only while the lot is typed by hand. A
    // lot pulled from MMS after a lot typed by hand does not ask them: the earlier answers stay in the step's history
    // and the record, but are not the current lot's to record again (they could not be: the step does not take them).
    // Certificate values still count: MMS gives them with the lot, or refuses a lot without one the step holds.
    const asked = isHand(v.source[lf.name]);
    for (const k of Object.keys(v.values).filter((x) => (asked && x.startsWith(`${lf.name}.`)) || CERTIFICATE[x])) {
      const at = setAt(k);
      if (at !== undefined && at < lotAt) p.push(`${fieldLabel([...block.fields, ...handFields(block.fields, v.source)], k)} is the previous lot's: record it for lot ${String(v.values[lf.name])}`);
    }
  }
  const stop = stopName(st);
  const out = block.calcs.filter((c) => c.name !== stop && failed(v.results[c.name])).map((c) => c.label);
  // The note must come after the last value, or after the last change of an input from another step.
  const since = [...v.events.filter((e) => e.kind === 'value' || e.kind === 'corrected'), ...v.inputChanged].map((e) => e.at).sort((a, b) => a.getTime() - b.getTime()).at(-1);
  if (out.length && !noteAfter(v.events, since)) p.push(`Out of limits: ${out.join(', ')}. Add a deviation note first.`);
  // Engine change 6: an item that expired while the step was under way (its use-by date, from MMS or typed from the
  // label, has passed since it was taken: taking an expired one is refused) needs a deviation note written after it.
  const today = plantDayOf(now);
  for (const [name, d] of Object.entries(v.values)) {
    const useBy = block.fields.find((f) => f.name === name)?.useBy;
    if ((!name.endsWith('.expiry') && !useBy) || typeof d !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(d) || d >= today) continue;
    const what = useBy ? fieldLabel(block.fields, name) : `${fieldLabel(block.fields, name.slice(0, -'.expiry'.length))} ${String(v.values[name.slice(0, -'.expiry'.length)] ?? '')}`;
    if (!v.events.some((e) => e.kind === 'note' && plantDayOf(e.at) > d)) p.push(`${what} expired on ${plantDate(d)}, during this step. Add a deviation note first.`);
  }
  const started = earliest(v.events, 'started');
  if (st.minMinutes && started && now < plus(started, st.minMinutes) && !skipOf(v.events, `min:${v.id}`)) {
    p.push(`The minimum time is ${st.minMinutes} min: the step can be finished from ${plantClock(plus(started, st.minMinutes))}`);
  }
  const cycle = cycleWait(doc, batchEvents, v);
  if (cycle && now < cycle.at && !skipOf(v.events, `cycle:${v.id}`)) {
    p.push(cycle.kind === 'lyo'
      ? `The phases of the cycle add up to ${cycle.minutes.toLocaleString('en-IN')} min and run after loading finished (${plantClock(cycle.from)}): the cycle can be recorded as done from ${plantClock(cycle.at)}. Check the phase times against the printout.`
      : `The sterilisation cycle takes ${cycle.minutes.toLocaleString('en-IN')} min (exposure time, cycle phases or temperature readings of the printout) from the start of this step (${plantClock(cycle.from)}): the load can be recorded as done from ${plantClock(cycle.at)}. Check the times against the printout.`);
  }
  return p;
}

/** Hold times, periodic checks (every N minutes from the previous round's start), minimum times and mixing times. */
export function timers(doc: MasterDoc, events: readonly StepEvent[], now: Date): Timer[] {
  const out = holdTimers(doc, events, now);
  const { steps } = openSteps(doc, events, now);
  for (const v of steps) {
    const st = doc.stages[v.key.stage]!.steps[v.key.step]!;
    const started = earliest(v.events, 'started');
    if (!started) continue;
    const cycle = v.state === 'in_progress' && !v.events.some((e) => e.kind === 'done') ? cycleWait(doc, events, v) : null;
    if (cycle) {
      const skip = skipOf(v.events, `cycle:${v.id}`);
      const at = skip?.at ?? cycle.at;
      out.push({ id: `cycle:${v.id}`, kind: 'minimum', key: v.key, label: cycle.kind === 'lyo' ? `Freeze-drying cycle of “${stepTitle(doc, st)}” (${cycle.minutes.toLocaleString('en-IN')} min of phases from the end of loading)`
          : `Sterilisation cycle of “${stepTitle(doc, st)}” (${cycle.minutes.toLocaleString('en-IN')} min from the start of the step)`,
        from: cycle.from, at, state: skip || now >= at ? 'due' : 'running', ...skipped(skip) });
    }
    if (st.minMinutes && v.state === 'in_progress' && !v.events.some((e) => e.kind === 'done')) {
      const skip = skipOf(v.events, `min:${v.id}`);
      const at = skip?.at ?? plus(started, st.minMinutes);
      out.push({ id: `min:${v.id}`, kind: 'minimum', key: v.key, label: `Minimum time of “${stepTitle(doc, st)}” (${st.minMinutes} min)`, from: started, at,
        state: skip || now >= at ? 'due' : 'running', ...skipped(skip) });
    }
    // A mixing time with a lower limit: from its recorded start until the lower limit is reached (or the end is recorded).
    for (const d of v.state === 'in_progress' ? durations(findBlock(st.block), st) : []) {
      const begun = v.values[d.start];
      const from = new Date(typeof begun === 'string' ? begun : NaN);
      const unit = findUnit(d.limit.unit);
      const ms = Number(d.limit.low) * (unit?.kind === 'time' ? convert(new Dec(1000), unit, findUnit('s')!).toNumber() : NaN);
      if (v.values[d.end] !== undefined || Number.isNaN(from.getTime() + ms)) continue;
      const id = durationId(v.key, d.calc);
      const skip = skipOf(v.events, id);
      const at = skip?.at ?? new Date(from.getTime() + ms);
      out.push({ id, kind: 'duration', key: v.key, label: `${d.label} of “${stepTitle(doc, st)}” (at least ${d.limit.low} ${d.limit.unit})`, from, at,
        state: skip || now >= at ? 'due' : phase(from, at, now), ...skipped(skip) });
    }
    if (st.everyMinutes) {
      const key = { ...v.key, round: v.key.round + 1 };
      const next = steps.find((x) => x.id === keyId(key));
      const nextStart = next && earliest(next.events, 'started');
      // F6 with a changing interval: after the set time from the first round's start, the later interval (F0030).
      const first = steps.find((x) => x.id === keyId({ ...v.key, round: 1 }));
      const firstStart = first && earliest(first.events, 'started');
      const later = st.everyMinutesLater && firstStart && started >= plus(firstStart, st.everyMinutesLater.afterMinutes);
      const every = later ? st.everyMinutesLater!.everyMinutes : st.everyMinutes;
      const id = `every:${keyId(key)}`;
      const skip = skipOf(v.events, id);
      const at = skip?.at ?? plus(started, every);
      const t = { id, kind: 'periodic' as const, key, label: `Check ${key.round} of “${stepTitle(doc, st)}” (every ${every} min)`, from: started, at, ...skipped(skip) };
      if (nextStart) { if (nextStart > at && !skip) out.push({ ...t, state: 'late' }); }
      else if (!stopPassed(v, st) && v.key.round < maxRounds(st)) out.push({ ...t, state: skip ? 'due' : phase(started, at, now) });
    }
  }
  return out;
}
