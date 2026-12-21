import type { Block } from '../shared/blocks/format.js';
import { deviationStatusWords, type Deviation } from '../shared/engine/release.js';
import type { BatchEvent, StepEvent, StepView } from '../shared/engine/index.js';
import { isHand } from '../shared/engine/links.js';
import type { Annex } from './annex.js';
import { plant } from './pdf.js';

// Owner, 20 Dec 2026: the batch in short, on the first page. Every line is put together here from what was recorded and
// signed: nothing is written by AI, so the same record always gives the same summary.

/** One line of the summary: good (as it should be), bad (a person must look at it), wait (still to come) or a plain fact. */
export interface SummaryRow { label: string; text: string; tone?: 'good' | 'bad' | 'wait'; more?: { text: string; to: string }[] }
/** A check of a step as the record worked it out. */
export interface SummaryCheck { name: string; label: string; cpp: boolean; result: string; limit: string; error?: string; verdicts: { kind: 'pass' | 'fail' | 'wait' }[] }
export interface SummaryInput {
  /** What was made, in words ("2,00,000 tablets of Examplol 100 mg"), and from which master version. */
  made: string; pack: boolean; status: string; ended: boolean;
  steps: readonly StepView[]; stages: readonly string[]; blockOf: (v: StepView) => Block | undefined; checks: (v: StepView) => readonly SummaryCheck[];
  stepName: (v: StepView) => string; events: readonly StepEvent[]; batchEvents: readonly (BatchEvent & { personName: string })[]; deviations: readonly Deviation[]; late: number; signatures: number; annexes: readonly Annex[];
}

const MAX = 6; // the names a line gives before "and n more"
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-IN')} ${n === 1 ? one : many}`;
const list = (xs: readonly string[], max = MAX) => (xs.length > max ? `${xs.slice(0, max).join(', ')} and ${xs.length - max} more` : xs.join(', '));
const item = (v: unknown): v is { code: string; name: string } => !!v && typeof v === 'object' && !Array.isArray(v) && 'itemId' in v && 'code' in v;
const took = (from: Date, to: Date) => {
  const h = Math.round((to.getTime() - from.getTime()) / 3_600_000);
  if (h < 1) return 'less than an hour';
  return h < 48 ? plural(h, 'hour') : plural(Math.round(h / 24), 'day');
};

export function batchSummary(x: SummaryInput): SummaryRow[] {
  const rows: SummaryRow[] = [];
  const add = (label: string, text: string, tone?: SummaryRow['tone'], more?: SummaryRow['more']) => rows.push({ label, text, ...(tone ? { tone } : {}), ...(more?.length ? { more } : {}) });
  const worked = x.steps.filter((v) => v.events.length);
  const to = (v: StepView) => `step-${v.id}`;
  const failed = (c: SummaryCheck) => !!c.error || c.verdicts.some((y) => y.kind === 'fail');
  const passed = (c: SummaryCheck) => !c.error && c.verdicts.some((y) => y.kind === 'pass') && !failed(c);
  const gmp = (v: StepView) => x.blockOf(v)?.gmp;

  // What was made and when.
  const starts = worked.flatMap((v) => v.events.filter((e) => e.kind === 'started').map((e) => e.at.getTime()));
  const ends = worked.flatMap((v) => v.events.filter((e) => ['done', 'checked', 'qa_released_hold'].includes(e.kind)).map((e) => e.at.getTime()));
  const from = starts.length ? new Date(Math.min(...starts)) : null, last = ends.length ? new Date(Math.max(...ends)) : null;
  add(x.pack ? 'Packed' : 'Made', `${x.made}. ${from ? `${plant(from)} to ${last ? plant(last) : 'now'}${last && last > from ? ` (${took(from, last)})` : ''}` : 'Not started'}`);

  // The output: the yield of every stage that has one; the last of them is the batch's own.
  const yields = worked.filter((v) => gmp(v) === 'yield').flatMap((v) => x.checks(v).filter((c) => c.name === 'yield' && c.result).map((c) => ({ v, c })));
  if (yields.length) add('Yield', yields.map(({ v, c }) => `${x.stages[v.key.stage]}${v.key.sub > 1 ? ` (sub-batch ${v.key.sub})` : ''} ${c.result}${c.limit ? ` (limit ${c.limit})` : ''}`).join('; '), yields.some(({ c }) => failed(c)) ? 'bad' : 'good');

  // Materials: the lots used.
  const lots = new Set<string>();
  for (const v of worked) if (/weigh|dispens|issue|lubricate/.test(x.blockOf(v)?.id ?? '')) {
    const l = v.values.lot; if (typeof l === 'string') lots.add(l);
    const more = v.values.lots; if (Array.isArray(more)) for (const m of more) if ((m as unknown as { lot?: string }).lot) lots.add((m as unknown as { lot: string }).lot);
  }
  const dispensed = x.annexes.find((a) => a.kind === 'dispensing' || a.kind === 'materials');
  if (lots.size) add('Materials', `${plural(lots.size, 'lot')} used: ${list([...lots])}${dispensed?.verdict ? `. ${dispensed.source} report: ${dispensed.verdict === 'pass' ? 'all in order' : 'NOT all in order'}` : ''}`, dispensed?.verdict === 'fail' ? 'bad' : 'good');

  // Rooms, machines and their clearance.
  const rooms = new Set<string>(), machines = new Set<string>();
  for (const v of worked) for (const f of x.blockOf(v)?.fields ?? []) { const i = v.values[f.name]; if (item(i)) (f.kind === 'room' ? rooms : machines).add(i.code); }
  const clear = worked.filter((v) => gmp(v) === 'line-clearance' || /clearance/.test(x.blockOf(v)?.id ?? ''));
  if (rooms.size || machines.size) add('Rooms and machines', [rooms.size ? `${plural(rooms.size, 'room')}: ${list([...rooms])}` : '', machines.size ? `${plural(machines.size, 'machine')}: ${list([...machines].map((m) => m.replaceAll('-', '\u2011')), 10)}` : ''].filter(Boolean).join('. '));
  if (clear.length) {
    const bad = clear.filter((v) => x.checks(v).some(failed)), second = clear.filter((v) => v.events.some((e) => e.kind === 'checked'));
    add('Line clearance', `${plural(clear.length, 'line clearance')} done, ${second.length === clear.length ? 'every one accepted' : `${second.length} accepted`} by a second person${bad.length ? `; ${bad.length} with a check not met` : ''}`, bad.length ? 'bad' : second.length === clear.length ? 'good' : 'wait', bad.map((v) => ({ text: x.stepName(v), to: to(v) })));
  }

  // Every check against its limit, the critical parameters by themselves, and the sensors given a known fault.
  const all = worked.flatMap((v) => x.checks(v).map((c) => ({ v, c })));
  const said = (xs: typeof all) => xs.slice(0, MAX).map(({ v, c }) => ({ text: `${x.stepName(v)}: ${c.label} ${c.result || c.error || ''}${c.limit ? ` (limit ${c.limit})` : ''}`.trim(), to: to(v) }));
  const bad = all.filter(({ c }) => failed(c)), good = all.filter(({ c }) => passed(c));
  add('Checks', bad.length ? `${plural(bad.length, 'check')} OUT OF LIMITS, ${good.length.toLocaleString('en-IN')} in limits` : good.length ? `${plural(good.length, 'check')}, all in limits` : 'No result yet', bad.length ? 'bad' : good.length ? 'good' : undefined, said(bad));
  const cpp = all.filter(({ c }) => c.cpp && (failed(c) || passed(c)));
  if (cpp.length) { const out = cpp.filter(({ c }) => failed(c)).length; add('Critical parameters (CPP)', out ? `${out} of ${cpp.length} readings OUT OF LIMITS (named above)` : `${plural(cpp.length, 'reading')} against limits, all in limits`, out ? 'bad' : 'good', [{ text: 'See the list', to: 'cpp' }]); }
  const sensors = worked.filter((v) => x.blockOf(v)?.id === 'sensor-challenge' && v.values.given !== undefined);
  if (sensors.length) {
    const missed = sensors.filter((v) => x.checks(v).some(failed));
    const n = (f: string) => sensors.reduce((s, v) => { const q = v.values[f]; return s + (q && typeof q === 'object' && 'value' in q ? Number(q.value) : 0); }, 0);
    add('Sensors and alarms', `${plural(sensors.length, 'sensor test')} with a known fault: ${n('caught')} of ${n('given')} faults caught`, missed.length ? 'bad' : 'good', missed.map((v) => ({ text: x.stepName(v), to: to(v) })));
  }

  // QC, from the reports attached.
  const qc = x.annexes.filter((a) => a.reference && (a.kind === 'in-process' || a.kind === 'release'));
  if (qc.length) add('QC results', qc.every((a) => a.verdict === 'pass') ? `${plural(qc.length, 'report')}, ${qc.length > 1 ? 'all comply' : 'complies'}:` : qc.filter((a) => a.verdict !== 'pass').map((a) => `${a.reference} ${a.verdict === 'fail' ? 'DOES NOT COMPLY' : 'no decision yet'}`).join('; ') + (qc.some((a) => a.verdict === 'pass') ? `; the others comply` : '') + ':', qc.some((a) => a.verdict === 'fail') ? 'bad' : qc.every((a) => a.verdict === 'pass') ? 'good' : 'wait', qc.map((a) => ({ text: a.reference!, to: a.id })));

  // What went wrong and what was corrected.
  const reports = x.annexes.filter((a) => a.kind === 'deviation' && a.reference);
  const numbers = [...new Set([...x.deviations.map((d) => d.reference), ...reports.map((a) => a.reference!)])];
  const notes = x.events.filter((e) => e.kind === 'note').length;
  const open = numbers.filter((n) => x.deviations.some((d) => d.reference === n && d.open) || (!x.deviations.some((d) => d.reference === n) && reports.some((a) => a.reference === n && a.verdict === 'fail')));
  if (!numbers.length) add('Deviations', notes ? `${plural(notes, 'deviation note')}, none with a deviation number` : 'None', notes ? undefined : 'good', notes ? [{ text: 'See the notes', to: 'deviations' }] : []);
  else add('Deviations', `${plural(numbers.length, 'deviation')}, ${open.length ? `${open.length} STILL OPEN` : 'all closed'}`, open.length ? 'bad' : 'good', numbers.slice(0, MAX).map((n) => {
    const a = reports.find((y) => y.reference === n), d = x.deviations.find((y) => y.reference === n);
    const title = a?.facts.find(([l]) => l === 'Deviation')?.[1] ?? d?.text ?? '';
    const capas = a?.tables.find((t) => /CAPA/i.test(t.title ?? ''))?.rows.length ?? 0;
    return { text: `${n}${title && title !== n ? `: ${title.length > 110 ? `${title.slice(0, 110).replace(/\s+\S*$/, '')} …` : title}` : ''}${d?.status ? ` (${deviationStatusWords(d.status)})` : ''}${capas ? `, ${plural(capas, 'CAPA')}` : ''}`, to: a ? a.id : 'deviations' };
  }));
  const changed = worked.filter((v) => v.replaced.length), values = changed.reduce((s, v) => s + v.replaced.length, 0);
  const hand = worked.reduce((s, v) => s + Object.values(v.source).filter((y) => isHand(y)).length, 0);
  const skipped = x.events.filter((e) => e.kind === 'demo_wait_skipped').length;
  add('Corrections', [values ? `${plural(values, 'value')} changed, each with its reason` : 'No value changed', hand ? `${plural(hand, 'value')} typed by hand because a link was down` : '', x.late ? `${plural(x.late, 'time limit')} ran over` : 'no time limit ran over',
    skipped ? `${plural(skipped, 'waiting time')} skipped (demo)` : ''].filter(Boolean).join('; '), x.late ? 'bad' : undefined, changed.slice(0, MAX).map((v) => ({ text: x.stepName(v), to: to(v) })));

  // Who worked on it, and where it stands.
  const people = new Set(x.events.map((e) => e.person).filter((p): p is number => p !== null));
  add('People', `${plural(people.size, 'person', 'people')} worked on the steps; ${plural(x.signatures, 'electronic signature')}`);
  const says = (kind: string, word: string) => { const e = x.batchEvents.filter((y) => y.kind === kind).at(-1); return e ? `${word} ${e.personName}, ${plant(e.at)}` : ''; };
  const decided = [says('production_approved', 'Production approved:'), says('qc_approved', 'QC approved:'), says('released', 'QA released:'), says('rejected', x.ended ? 'QA terminated:' : 'QA rejected:')].filter(Boolean).join('; ');
  const left = x.steps.filter((v) => !['done', 'checked', 'not_applicable'].includes(v.state)).length;
  const released = x.batchEvents.some((e) => e.kind === 'released'), rejected = x.batchEvents.some((e) => e.kind === 'rejected');
  add('Decision', [decided, released || rejected ? '' : `Not released yet (${x.status})${left ? `: ${plural(left, 'step')} still open` : ''}`].filter(Boolean).join('; '), released ? 'good' : rejected ? 'bad' : 'wait', [{ text: 'See the decision', to: 'decision' }]);
  return rows;
}
