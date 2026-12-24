// TI-22: the batch record as a PDF, the way the Logbook makes its copies. Everything comes from the master version and
// the events, worked out by the engine as on screen; nothing is typed again. Changed values are marked: the original
// is struck through and kept with the reason, the person and the time.
import { findUnit } from '../shared/templates/index.js';
import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { findBlock, labelled, masterTexts, type Block } from '../shared/blocks/index.js';
import { refsIn } from '../shared/blocks/format.js';
import { materialLines } from '../shared/master/schema.js';
import { groupedNumbers, batchText, batchView, deviations, exceptions, exceptionText, NOTE_EVENTS, deviationNumber, deviationText, fieldLabel, handFields, lateItems, lineQuantity, notYetText, followedBy, cutShort, terminatedText, TERMINATED_STATE, openSteps, PROVIDER_NAME, deviationStatusWords, stepTitle, unitName, countWords, headline, limitOf, withoutVerdict, statusWords, CERTIFICATE, handWhy, isHand, perPackText, trainingOf, trainingText, trainingTyped, skillText, qcReportText, requestWords, roomLines, ROOM_CLEARANCE, outOfLimitsThen, type DeviationStatus, type EventKind, type Source, type Stored, type StepEvent, type StepView, type Value } from '../shared/engine/index.js';
import type { LoadedBatch } from './routes/batches.js';
import { Dec, roundedText } from '../shared/templates/index.js';
import type { Annex } from './annex.js';
import { batchSummary } from './batch-summary.js';
import { pageFrame, plant, runs } from './pdf.js';
import { anchor, annexName, annexPage, bare, C, card, chip, CPP_RUN, factGrid, summaryTable, F, limitBar, stageColor, stageTint, FULL, grey, grid, heading, linesIn, linked, list, matrix, pageOf, pill, section, small, th, type Extra } from './record-layout.js';
import { plantText } from '../shared/plant-time.js';

// A signature of the batch; `step` is the step instance of a step signature.
export interface Signature { objectType: string; objectId: number; printedName: string; meaning: string; signedAt: Date; step: string | null }
// deviationsRead: the deviations as the Deviations system has them now (null without the link). units: master data's
// units of the materials by item id, a quantity named as master data names the same unit (nos for units), as on screen.
export interface RecordInput extends LoadedBatch { versionNo: number; issuedByName: string; signatures: Signature[]; deviationsRead?: ReadonlyMap<string, DeviationStatus> | null;
  units?: ReadonlyMap<string, string>;
  /** The reports of the other products, attached (server/annex.ts). */
  annexes?: readonly Annex[] }

const MEANING: Record<string, string> = {
  issued: 'Issued', performed: 'Performed', verified: 'Verified (second person)', released: 'Released', rejected: 'Rejected',
  production_approved: 'Production approved', qc_approved: 'QC approved', exception_closed: 'Exception closed here', abandoned: 'Abandoned',
};
const EVENT: Record<EventKind, string> = {
  started: 'Started', value: 'Recorded', done: 'Signed as done', checked: 'Checked', sent_back: 'Sent back', corrected: 'Corrected',
  not_applicable: 'Not applicable', late: 'Ran over (server timer)', qa_released_hold: 'QA released the hold', note: 'Deviation note',
  demo_wait_skipped: 'DEMO: wait skipped', undone: 'Weighing undone (another lot)',
};
const STATE: Record<string, string> = {
  waiting: 'not started', open: 'not started', in_progress: 'in progress', done_awaiting_check: 'waiting for check', done: 'done', checked: 'checked', not_applicable: 'not applicable',
};

const isItem = (v: Value): v is { itemId: string; code: string; name: string; version: number } => typeof v === 'object' && !Array.isArray(v) && 'itemId' in v;
/** Round 4 (Liquids TLP260013: "1 packs"): a count of one in the singular, as the worked lines write it ("1 pack"; nos stays). */
const oneOf = (value: string, unit: string) => (Number(value) === 1 && unit !== 'nos' && /[^s]s$/.test(unit) && findUnit(unit)?.kind === 'count' ? unit.slice(0, -1) : unit);
export function valueText(v: Value | undefined, stockUnit?: string): string {
  if (v === undefined) return '—';
  if (Array.isArray(v)) return v.map((x) => x.value).join(', ') + (v[0]?.unit ? ` ${unitName(v[0].unit, stockUnit)}` : '');
  // Master data's version of a machine or room stays in the event; the record names the item (owner, 17 Nov 2026).
  if (isItem(v)) return `${v.code} · ${v.name}`;
  if (typeof v === 'object') return `${v.value}${v.unit ? ` ${oneOf(v.value, unitName(v.unit, stockUnit))}` : ''}`;
  // A time stays on one line in a narrow column: runs() keeps every plant date and time whole (pdf.ts).
  return plantText(v, true);
}
/** The value at the end of a worked line ("… = 10.152 kg"). */
// Round 3 Liquids item 16 ("0.160 kg" in the formula table beside "0.16000 kg (target 0.1600 kg)"): a formula line's
// batch quantity to the decimals of its weighing target (the balance's readability once weighed), at least 3 and 4
// significant figures, as the step shows its target.
export const batchQuantityText = (q: Stored, dp = 3) => (q.ok && q.unit === 'kg' ? roundedText(new Dec(q.value), q.unit, dp) : endOf(q));
const decimalsOfFigure = (f: unknown) => (typeof f === 'string' ? /\.(\d+)$/.exec(f.trim())?.[1]?.length ?? 0 : 0);
const endOf = (r: Stored) => (r.ok ? (typeof r.toWeigh === 'string' ? `${r.toWeigh} ${r.unit}` : /=\s*([^=;]+)$/.exec(r.shown)?.[1]?.trim() ?? `${r.value} ${r.unit}`) : '');
// A formula line's role in words, never its key (owner, 17 Nov 2026).
const ROLE: Record<string, string> = { api: 'API', excipient: 'Excipient', solvent: 'Solvent' };
const checksOf = (r: Stored) => (r.ok ? Object.entries(r).filter(([k, v]) => /check$/i.test(k) && v && typeof v === 'object') as [string, { pass: boolean; shown: string }][] : []);

// What the record shows of a step, worked out once and laid out as a card, a checklist or a table of rounds.
interface Shown { name: string; label: string; cpp: boolean; text: string; note: string; hand: boolean; changes: StepView['replaced']; is?: 'lot' | 'place' | 'yes' | 'no' }
interface Verdict { text: string; kind: 'pass' | 'fail' | 'wait' }
interface Worked { name: string; label: string; cpp: boolean; result: string; limit: string; lines: string[]; verdicts: Verdict[]; error?: string }
const VERDICT_FILL = { pass: C.pass, fail: C.red, wait: C.slate };
const FINAL = ['done', 'checked', 'not_applicable'];
const stateFill = (state: string, ended: boolean) => (state === 'checked' || state === 'done' ? C.pass : ended || state === 'waiting' || state === 'open' || state === 'not_applicable' ? C.slate : C.wait);
const capital = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
const ROUNDS_ACROSS = 5;

/** A section of the record: its title and the id its first page carries. */
export interface RecordSection { title: string; id: string }
export const GLANCE_BREAK = 'glance-break';
/** pdfmake calls this for every node in order: it notes the page the summary starts on, then breaks before the glance
 *  only when the glance would start on that same page. */
export function summaryBreak(): Pick<TDocumentDefinitions, 'pageBreakBefore'> {
  let summaryPage = -1;
  return { pageBreakBefore: (node) => {
    const at = node.pageNumbers?.[0] ?? -1;
    if (node.id === 'summary') summaryPage = at;
    return node.id === GLANCE_BREAK && at === summaryPage;
  } };
}
export const batchRecordDoc = (r: RecordInput, by: string, printedAt = new Date(), demo = false): TDocumentDefinitions => batchRecord(r, by, printedAt, demo).def;
/** The record and its contents, so a complete record (server/full-record.ts) can list them in one index. */
export function batchRecord(r: RecordInput, by: string, printedAt = new Date(), demo = false): { def: TDocumentDefinitions; contents: RecordSection[] } {
  const { doc, events, batchEvents, now } = r;
  const h = doc.header;
  const view = batchView(doc, events, batchEvents, now, r.deviationsRead);
  const { steps } = openSteps(doc, events, now);
  const names = new Map(events.map((e) => [e.person, e.personName]));
  const who = (id: number | null) => (id === null ? 'server' : names.get(id) ?? `person ${id}`);
  const sigOf = new Map(r.signatures.filter((s) => s.objectType === 'step_event').map((s) => [s.objectId, s]));
  const stepOf = (v: StepView) => doc.stages[v.key.stage]!.steps[v.key.step]!;
  // Master data's unit of a step's material.
  const unitOf = (v: StepView) => {
    const m = Object.values(stepOf(v).settings).find((x): x is { formula: string } => typeof x === 'object' && 'formula' in x);
    return m && r.units?.get(materialLines(doc).find((l) => l.key === m.formula)?.materialItemId ?? '');
  };
  const nameOf = (v: StepView, round = true) => {
    const s = doc.stages[v.key.stage]!;
    const st = stepOf(v);
    // Owner 30 Nov 2026: a line clearance per room of the stage: each says its room.
    const room = st.block.id === ROOM_CLEARANCE ? v.values.room : undefined;
    const inRoom = room !== undefined ? ` · room ${isItem(room) ? room.code : valueText(room)}` : '';
    return `${v.key.stage + 1}.${v.key.step + 1} ${stepTitle(doc, st)}${s.kind === 'sub-batch' ? ` · sub-batch ${v.key.sub}` : ''}${round && st.flow.kind === 'repeat-until' ? ` · round ${v.key.round}` : ''}${inRoom}`;
  };
  const stepName = (v: StepView) => nameOf(v);
  const byId = new Map(steps.map((v) => [v.id, v]));
  const rooms = roomLines(doc, steps);
  const stepLabel = (id: string) => { const v = byId.get(id); return v ? `${doc.stages[v.key.stage]!.name} · ${stepName(v)}` : id; };
  const stepAt = (id: string) => `step-${id}`;
  const stepLink = (id: string, text?: string): Content => (byId.has(id) ? linked(text ?? stepLabel(id), stepAt(id)) : small(text ?? stepLabel(id)));

  const record = doc.pack ? 'Packing record' : 'Batch record';
  // A batch QA terminated: said at the top and in the decisions.
  const ended = batchEvents.find((b) => b.payload.terminated);
  const endedText = ended && terminatedText(ended, plant);
  // What a terminated batch never did is not "yet" to come (owner 16 Nov 2026).
  // 4,854 units: Indian grouping on a number, any other text as it is.
  const grouped = (v: unknown) => (typeof v === 'string' || typeof v === 'number') && /^\d+$/.test(String(v)) ? `${Number(v).toLocaleString('en-IN')} units` : valueText(v as Value);
  const notYet = (what: string) => (ended ? `not ${what} (terminated)` : `not ${what} yet`);
  const facts = doc.pack ? steps.find((v) => v.id === '0.1.0.1') : undefined;
  const stateWords = (v: StepView) => capital((ended && TERMINATED_STATE[v.state]) || (STATE[v.state] ?? v.state));

  const blockOf = new Map<string, Block | undefined>();
  const blockFor = (v: StepView) => {
    const k = `${v.key.stage}.${v.key.step}`;
    // Loop round 1 (30 Nov 2026, TI260026): the fields as the master names them ("Ampoule tips sealed"), as the step screen.
    if (!blockOf.has(k)) { const b = findBlock(stepOf(v).block); blockOf.set(k, b && { ...b, fields: labelled(b.fields, stepOf(v).settings) }); }
    return blockOf.get(k);
  };
  const workedOf = new Map(steps.map((v) => { const b = blockFor(v); return [v.id, b ? workedLines(b, v, cutShort(ended, v, steps), unitOf(v), followedBy(v, steps)).map((w) => asTyped(w, v)) : []] as const; }));
  const bad = (v: StepView) => workedOf.get(v.id)!.some((w) => w.error || w.verdicts.some((x) => x.kind === 'fail'));
  // A check counts once, as the summary counts it: out of limits when any of its verdicts fails (or it has an error),
  // in limits when it has a pass and no fail (owner, 21 Dec 2026: the tile said 169, the summary 168).
  const isKind = (w: Worked, kind: Verdict['kind']) => { const fail = !!w.error || w.verdicts.some((x) => x.kind === 'fail'); return kind === 'fail' ? fail : kind === 'pass' ? !fail && w.verdicts.some((x) => x.kind === 'pass') : !fail && w.verdicts.some((x) => x.kind === kind); };
  const count = (vs: readonly StepView[], kind: Verdict['kind']) => vs.reduce((n, v) => n + workedOf.get(v.id)!.filter((w) => isKind(w, kind)).length, 0);

  // The deviations of the notes: the number written with the note, or the one Deviations filed from it (read live).
  const devs = deviations(events, batchEvents, r.deviationsRead);
  const devOf = (e: { id: number }) => devs.find((x) => x.note === e.id);
  // Owner decision 20 Nov 2026: a note without a number is closed here or sent to Deviations (with who, when and why).
  const excs = exceptions(events, batchEvents, r.deviationsRead);
  const excText = (e: { id: number }) => {
    const x = excs.find((y) => y.note === e.id);
    return x ? exceptionText({ decision: x.decision, decided: x.decided && batchEvents.find((b) => b.id === x.decided!.id) }, plant) : '';
  };
  const annexes = r.annexes ?? [];
  const annexesOf = (ids: readonly string[]) => annexes.filter((a) => a.steps.some((s) => ids.includes(s)));
  const annexLinks = (ids: readonly string[]): Content[] => { const mine = annexesOf(ids); return !mine.length ? [] : [{ text: [{ text: 'Reports:  ', bold: true, color: C.grey }, ...mine.flatMap((a, i) => [...(i ? [{ text: '   ·   ', color: C.grey }] : []), ...runs(annexName(a)).map((t) => ({ ...t, linkToDestination: a.id, color: C.brand, bold: true }))])], fontSize: F.base, margin: [4, 3, 0, 0] } as unknown as Content]; };

  const stageAt = (si: number) => `stage-${si + 1}`;
  const stageSteps = doc.stages.map((_s, si) => steps.filter((v) => v.key.stage === si));
  const yieldsOf = (si: number) => stageSteps[si]!.filter((v) => findBlock(stepOf(v).block)?.gmp === 'yield' && v.results.yield?.ok)
    .map((v) => `yield ${endOf(v.results.yield!)}${checksOf(v.results.yield!).some(([, c]) => !c.pass) ? ' (OUT OF LIMITS)' : ''}${doc.stages[si]!.kind === 'sub-batch' ? ` in sub-batch ${v.key.sub}` : ''}`);

  // ---- The first page: what it is, whether it is released, and the batch at a glance.
  const decision = batchEvents.find((b) => b.kind === 'released' || b.kind === 'rejected');
  const banner = endedText ? [endedText, C.red] as const
    : decision?.kind === 'released' ? [`RELEASED by ${decision.personName}, ${plant(decision.at)}`, C.pass] as const
      : decision ? [`REJECTED by ${decision.personName}, ${plant(decision.at)}${decision.payload.reason ? `: ${decision.payload.reason}` : ''}`, C.red] as const
        : [`NOT RELEASED: the batch is ${statusWords(view.status, !!doc.pack)}`, C.wait] as const;
  const passed = count(steps, 'pass'), failedChecks = count(steps, 'fail');
  const changed = steps.reduce((n, v) => n + v.replaced.length, 0);
  const content: Content[] = [
    { table: { widths: ['*'], body: [[{ stack: [
      { text: runs(`${record} ${r.batch.batchNo}`), fontSize: 18, bold: true, color: '#ffffff' },
      { text: runs(`${h.productCode} · ${h.productName}`), fontSize: 11, color: '#ffffff', margin: [0, 1, 0, 0] }], fillColor: C.brand, margin: [6, 4, 6, 6] }],
    [{ text: runs(banner[0]), fontSize: 10.5, bold: true, color: '#ffffff', fillColor: banner[1], margin: [6, 3, 6, 3] }]] }, layout: bare } as Content,
    { margin: [0, 8, 0, 0], table: { widths: [80, '*', 80, '*', 90, 120], body: [
      doc.pack ? [th('Pack'), small(`${doc.pack.type}, ${doc.pack.unitsPerPack} ${doc.pack.unitsPerPack === 1 ? 'filled unit' : 'filled units'} per pack, ${doc.pack.packsPerCarton} ${doc.pack.packsPerCarton === 1 ? 'pack' : 'packs'} per carton; ${doc.pack.destination}${doc.pack.mrp ? `, MRP Rs. ${doc.pack.mrp}` : ''}`),
        th('Filled units'), small(`${doc.pack.bulkCode} · batch ${valueText(facts?.values.bulk)} · ${grouped(facts?.values.units)} issued · line ${valueText(facts?.values.line)}${facts?.results.expiry?.ok ? ` · ${facts.results.expiry.shown}` : ''}`),
        th('Master version'), small(`version ${r.versionNo}`)]
        : [th('Batch'), small(batchText(doc)), th('Formula'), small(`mg per ${h.batchUnit === 'units' ? 'unit' : 'mL'}`), th('Master version'), small(`version ${r.versionNo}`)],
      [th('Status'), small(statusWords(view.status, !!doc.pack, true), { bold: true }), th('Issued'), small(`${r.issuedByName}, ${plant(r.batch.issuedAt)}`), th('Times'), small('plant time (IST)')],
    ] }, layout: list(0) } as Content,
    // The figures an auditor looks for first.
    { margin: [0, 8, 0, 0], table: { widths: ['*', '*', '*', '*', '*', '*'], body: [([
      ['Checks in limits', String(passed), C.pass], ['Checks out of limits', String(failedChecks), failedChecks ? C.red : C.ink], ['Values changed', String(changed), changed ? C.wait : C.ink],
      ['Deviation notes', String(events.filter((e) => e.kind === 'note').length), C.ink], ['Timers that ran over', String(lateItems(doc, events, now).length), C.ink], ['Signatures', String(r.signatures.length), C.lot],
    ] as const).map(([l, n, color]) => ({ stack: [{ text: n, fontSize: 20, bold: true, color, alignment: 'center' }, small(l, { color: C.ink, alignment: 'center' })], fillColor: color === C.pass ? C.passTint : color === C.red ? C.failTint : color === C.wait ? '#fdf1dc' : color === C.lot ? '#e5eff8' : C.neutral, margin: [0, 3, 0, 4] }))] },
    layout: { hLineWidth: () => 0, vLineWidth: (i: number) => (i === 0 || i === 6 ? 0 : 3), vLineColor: () => '#ffffff' } } as unknown as Content,
  ];

  // Every stage in one line: how far it is, when, its yield, its checks and what went wrong.
  const span = (vs: readonly StepView[]) => {
    const started = vs.flatMap((v) => v.events.filter((e) => e.kind === 'started').map((e) => e.at)).sort((a, b) => a.getTime() - b.getTime())[0];
    const last = vs.flatMap((v) => v.events.filter((e) => ['done', 'checked', 'qa_released_hold'].includes(e.kind)).map((e) => e.at)).sort((a, b) => a.getTime() - b.getTime()).at(-1);
    return [started ? plant(started) : '—', last ? plant(last) : '—'] as const;
  };
  const glance = section('Batch at a glance', 'at-a-glance', ['*', 70, 98, 98, 92, 42, 52, 62, ...(annexes.length ? [48] : [])],
    ['Stage', 'Status', 'First step started', 'Last signature', 'Yield', 'In limits', 'Out of limits', 'Deviation notes', ...(annexes.length ? ['Reports'] : [])],
    doc.stages.map((s, si) => {
      const mine = stageSteps[si]!;
      const all = mine.length > 0 && mine.every((v) => FINAL.includes(v.state));
      const some = mine.some((v) => v.events.length);
      const out = count(mine, 'fail'), notes = mine.reduce((n, v) => n + v.events.filter((e) => e.kind === 'note').length, 0);
      const [from, to] = span(mine);
      return [{ ...(linked(`${si + 1}. ${s.name}`, stageAt(si), { bold: true, color: '#ffffff' }) as object), fillColor: stageColor(si) },
        all ? pill('Complete', C.pass) : ended ? pill('Terminated', C.slate) : some ? pill('Under way', C.wait) : pill('To do', C.slate),
        small(from), small(to), small(yieldsOf(si).map((y) => y.replace(/^yield /, '')).join('\n') || '—'), small(String(count(mine, 'pass')), { alignment: 'right' }), small(String(out), { alignment: 'right', ...(out ? { bold: true, color: C.red } : {}) }),
        small(String(notes), { alignment: 'right' }), ...(annexes.length ? [small(String(annexesOf(mine.map((v) => v.id)).length), { alignment: 'right' })] : [])] as TableCell[];
    }));
  const summary = batchSummary({ pack: !!doc.pack, status: statusWords(view.status, !!doc.pack), ended: !!ended, steps, stages: doc.stages.map((s) => s.name), blockOf: blockFor, checks: (v) => workedOf.get(v.id)!, stepName, events, batchEvents,
    made: `${doc.pack ? `${h.productName}, batch ${valueText(facts?.values.bulk)}` : `${batchText(doc).split(' · ')[0]} of ${h.productName}`}, to master version ${r.versionNo}`,
    deviations: devs, late: lateItems(doc, events, now).length, signatures: r.signatures.length, annexes });
  // The glance starts a new page only when the summary ended on its first page: a summary that runs over by a line goes
  // on with the glance under it, so no page holds just its last line (owner, 24 Dec 2026: page 3 held only "Decision").
  content.push(...summaryTable(summary), { text: ' ', fontSize: 1, id: GLANCE_BREAK } as Content, ...glance);

  // ---- The sections, first collected, so the contents list only what the record has.
  const body: Content[] = [];
  const toc: [string, string][] = [];
  const add = (title: string, id: string, c: Content[]) => { toc.push([title, id]); body.push(...c); };

  // Critical process parameters: every check of one (a calculation the block marks cpp), and every one recorded without a check.
  const cpps = steps.filter((v) => v.events.length).flatMap((v) => {
    const b = blockFor(v);
    if (!b) return [];
    const worked = workedOf.get(v.id)!.filter((w) => w.cpp);
    const checked = new Set(b.calcs.filter((c) => c.cpp && v.results[c.name]).flatMap((c) => refsIn(c.args)));
    const plain = b.fields.filter((f) => f.cpp && v.values[f.name] !== undefined && !checked.has(f.name));
    // New cells for each row: pdfmake lays out (and changes) the object it is given.
    const place = () => [small(doc.stages[v.key.stage]!.name), stepLink(v.id, stepName(v))];
    return [...worked.map((w) => [...place(), small(w.label), small(w.result || (w.error ?? w.lines[0] ?? ''), { bold: true }), { stack: [small(w.limit || '—'), ...limitBar(w.result, w.limit, 100, w.verdicts.some((x) => x.kind === 'wait'))] }, verdictCell(w)] as TableCell[]),
      ...plain.map((f) => [...place(), small(f.label), small(valueText(v.values[f.name], unitOf(v)), { bold: true }), small('—'), small('recorded', { color: C.grey, alignment: 'center' })] as TableCell[])];
  });
  if (cpps.length) add('Critical process parameters', 'cpp', section('Critical process parameters', 'cpp', [95, '*', 160, 110, 120, 78], ['Stage', 'Step', 'Parameter', 'Result', 'Limit', 'Verdict'], cpps));

  /** The steps a report belongs to, by number, in order, each once and each a link. */
  const stepNumbers = (ids: readonly string[]): Content => {
    const seen = new Map<string, StepView>();
    for (const id of ids) { const v = byId.get(id); if (v) { const n = `${v.key.stage + 1}.${v.key.step + 1}`; if (!seen.has(n)) seen.set(n, v); } }
    const all = [...seen].sort(([, a], [, b]) => a.key.stage - b.key.stage || a.key.step - b.key.step);
    return all.length ? { text: all.flatMap(([n, v], i) => [...(i ? [{ text: ', ', color: C.grey }] : []), { text: n, linkToDestination: stepAt(v.id), color: C.brand }]), fontSize: F.base } as unknown as Content : small('—');
  };
  if (annexes.length) add('Reports attached', 'reports', section('Reports attached', 'reports', [42, '*', 80, 115, 190, 70], ['Annex', 'Report (opens the annex)', 'From', 'Read', 'Used by steps', 'Result'], annexes.map((a, i) => [
    small(`Annex ${i + 1}`, { bold: true }), linked(annexName(a), a.id), small(a.source), small(plant(a.asOf)), stepNumbers(a.steps),
    a.problem ? chip('Not available', C.red) as TableCell : a.verdict ? chip(a.verdict === 'pass' ? 'Pass' : 'Fail', a.verdict === 'pass' ? C.pass : C.red) as TableCell : small('—', { alignment: 'center' }),
  ] as TableCell[])));

  // Packing: the packing materials, with the lots and quantities issued and their reconciliation.
  const naming = (v: StepView, key: string, block: string) => stepOf(v).block.id === block && Object.values(stepOf(v).settings).some((x) => typeof x === 'object' && 'formula' in x && x.formula === key);
  if (doc.pack) add('Packing materials', 'materials', section('Packing materials', 'materials', [150, 70, 60, '*', '*'], ['Material', 'Kind', 'Quantity', 'Lots and quantities issued', 'Reconciliation'], doc.pack.materials.map((m) => [
    small(`${m.code} · ${m.name}`), small(`${m.kind}${m.printed ? ', printed' : ''}${m.coded ? ', coded' : ''}`), small(perPackText(m, r.units?.get(m.materialItemId))),
    small(steps.filter((v) => naming(v, m.key, 'pack-material-issue')).map((v) => `${v.values.lot === undefined ? 'not issued' : `Lot ${valueText(v.values.lot)}: ${valueText(v.values.issued, unitOf(v))}`} · ${stepName(v)}`).join('\n') || notYet('issued')),
    // A count in master data's name for it (nos), as the per-pack column; the verdict once, after the line.
    small(steps.filter((v) => naming(v, m.key, 'printed-reconciliation')).map((v) => {
      const rec = v.results.reconciliation;
      if (!rec?.ok) return notYet('reconciled');
      const shown = countWords(withoutVerdict(rec.shown), r.units?.get(m.materialItemId));
      return `${shown}: ${checksOf(rec).every(([, c]) => c.pass) ? 'PASS' : 'FAIL'}`;
    }).join('\n') || (m.printed ? notYet('reconciled') : steps.filter((v) => naming(v, m.key, 'pack-material-return')).map((v) => {
      // Loop round 2 (1 Dec 2026): a material that is not printed is counted back; what was used is issued less returned.
      const used = v.results.used;
      return used?.ok ? `Issued − returned = used: ${countWords(used.shown, r.units?.get(m.materialItemId))}` : notYet('counted back');
    }).join('\n') || '—')),
  ])));

  // The formula, with the lots and the quantities dispensed (the weighing steps that name the line).
  if (!doc.pack) add('Formula and lots', 'formula', section('Formula', 'formula', [170, 60, 55, 80, '*'], ['Material', 'Role', `mg per ${h.batchUnit === 'units' ? 'unit' : 'mL'}`, 'Batch quantity', 'Lots and dispensed quantities'], doc.formula.map((l) => {
    const q = lineQuantity(doc, [], { stage: 0, sub: 1, step: 0, round: 1 }, l, false, {});
    const weighed = steps.filter((v) => Object.values(stepOf(v).settings).some((s) => typeof s === 'object' && 'formula' in s && s.formula === l.key && (findBlock(stepOf(v).block)?.gmp === 'weighing' || stepOf(v).block.id === 'device-assembly')));
    return [small(`${l.code} · ${l.name}`, { bold: true }), small(ROLE[l.role] ?? l.role), small(l.mg ?? 'q.s.'), small(batchQuantityText(q, Math.min(6, Math.max(3, ...weighed.map((v) => decimalsOfFigure(v.results.target?.ok ? v.results.target.toWeigh : undefined)))))),
      small(weighed.map((v) => {
        const net = v.results.net;
        if (!net) return `${notYet('weighed')} · ${stepName(v)}`;
        return `Lot ${valueText(v.values.lot)}: ${endOf(net)}${v.results.target?.ok ? ` (target ${endOf(v.results.target)})` : ''} · ${stepName(v)}`;
      }).join('\n') || '—')];
  })));

  // ---- Every stage and step: values, worked calculation lines with limits and pass/fail, who did and checked what and when.
  // A remark the Logbook or Qualification gives on a machine or room with every use is written out once, and named after that.
  const remarks = new Map<string, string>();
  // LEAD's remark about a media fill is for aseptic filling; a batch sterilised in its final container says so beside it.
  const terminal = doc.stages.some((s) => s.steps.some((t) => t.block.id === 'terminal-sterilise'));
  const shownValues = (block: Block, v: StepView) => valuesOf(block, v, unitOf(v), (said) => {
    const remark = terminal && /no approved media fill/i.test(said) ? `${said} (not needed for this batch: it is sterilised in its final container)` : said;
    const first = remarks.get(remark);
    if (first === undefined) remarks.set(remark, `${v.key.stage + 1}.${v.key.step + 1}`);
    return first === undefined || first === `${v.key.stage + 1}.${v.key.step + 1}` ? remark : `remark as at step ${first}`;
  });
  const changeLines = (x: Shown, stockUnit?: string): Content[] => x.changes.map((c) => ({ text: [{ text: 'was ' }, ...runs(valueText(c.was, stockUnit)).map((t) => ({ ...t, decoration: 'lineThrough' as const })),
    ...runs(`${c.outOfLimits?.length ? ` · OUT OF LIMITS then (${outOfLimitsThen(c.outOfLimits, true)}), changed before signing` : ''} · reason: ${c.reason} · ${who(c.person)}, ${plant(c.at)}`)], fontSize: F.note, color: C.red }) as Content);
  const CHANGED = { text: '\u00a0CHANGED\u00a0', bold: true, fontSize: 7, color: C.red, background: '#ffe58a' };
  const labelText = (label: string, cpp: boolean, extra: Extra = {}): Content => ({ text: [...runs(label), ...(cpp ? [{ text: ' ' }, CPP_RUN] : [])], fontSize: F.base, ...extra }) as Content;
  // A note the same for several values of the step (one MMS weighing gives gross and tare) is written once, under them.
  const shared = (xs: readonly Shown[]) => [...new Set(xs.map((x) => x.note).filter((n, _i, a) => n && a.filter((m) => m === n).length > 1))];
  const noteRef = (notes: readonly string[], n: string) => `(${notes.indexOf(n) + 1})`;
  const refRun = (x: Shown, notes: readonly string[]) => (x.note && notes.includes(x.note) ? [{ text: ` ${noteRef(notes, x.note)}`, fontSize: 7, bold: false, color: x.hand ? C.wait : C.grey }] : []);
  const noteLine = (x: Shown, notes: readonly string[]): Content[] => (!x.note || notes.includes(x.note) ? [] : [grey(x.note, x.hand ? { color: C.wait, bold: true } : {})]);
  const valueCell = (x: Shown, notes: readonly string[], stockUnit?: string): Content => ({ stack: [
    { text: [...runs(x.text), ...(x.is === 'yes' ? runs(' ✓') : x.is === 'no' ? runs(' ×') : []), ...refRun(x, notes), ...(x.changes.length ? [{ text: '  ' }, CHANGED] : [])], fontSize: F.base, bold: true, ...(x.is ? { color: VALUE_COLOR[x.is] } : {}) } as Content, ...changeLines(x, stockUnit), ...noteLine(x, notes)] });
  const noteList = (notes: readonly string[], xs: readonly Shown[]): Content[] => notes.map((n, i) => grey(`(${i + 1}) ${n}`, { margin: [3, 2, 0, 0], ...(xs.some((x) => x.note === n && x.hand) ? { color: C.wait, bold: true } : {}) }));

  const eventLine = (v: StepView, e: StepEvent): Content => {
    // Demo installations only (server/demo.ts).
    if (e.kind === 'demo_wait_skipped') return small(`DEMO: wait skipped by ${who(e.person)} at ${plant(e.at)} · ${String(e.payload.label ?? '')}`, { color: C.red, bold: true });
    const sig = sigOf.get(e.id);
    const d = e.kind === 'note' ? devOf(e) : undefined;
    const extra = e.payload.reason ? ` · reason: ${e.payload.reason}` : e.payload.text ? ` · ${d ? `deviation ${deviationText(d)}: ` : ''}${e.payload.text}` : '';
    // Packing: the batch facts are recorded when the batch is issued (the issuer starts the first step); the
    // operator then receives the filled units and signs it done.
    const kind = doc.pack && v.id === '0.1.0.1' && e.kind === 'started' ? 'Batch facts recorded at issue' : EVENT[e.kind];
    // The signer's training in the step's skill (owner, 17 Nov 2026): from Recruitment, or typed by hand.
    const trained = trainingOf(e);
    const training = trained ? ` · ${trained.from === 'hand' ? trainingText(trained).toUpperCase() : trainingText(trained)}` : '';
    return { text: [{ text: `${kind}: `, bold: true }, ...runs(`${who(e.person)}, ${plant(e.at)}${sig ? ` · signed "${MEANING[sig.meaning] ?? sig.meaning}"` : ''}${training}${extra}`)], fontSize: F.sign,
      ...(e.kind === 'late' || e.kind === 'sent_back' || trained?.from === 'hand' ? { color: C.red } : {}) } as Content;
  };
  const signed = (v: StepView) => v.events.filter((e) => e.kind !== 'value').map((e) => eventLine(v, e));
  const PLAIN: EventKind[] = ['started', 'done', 'checked', 'qa_released_hold'];
  /** Who and when: side by side when it went straight through, one under the other when more happened. */
  const strip = (v: StepView): Content => {
    const lines = signed(v);
    const kinds = v.events.filter((e) => e.kind !== 'value');
    if (!lines.length) return grey('No one has worked on this step.', { italics: true });
    if (lines.length > 4 || kinds.some((e) => !PLAIN.includes(e.kind) || trainingOf(e)) || new Set(kinds.map((e) => e.kind)).size < kinds.length) return { stack: lines };
    return { table: { widths: lines.map((_l, i) => (lines.length > 3 || i === lines.length - 1 ? '*' : 'auto')), body: [lines as TableCell[]] }, layout: { ...bare, paddingRight: () => 14 } } as Content;
  };
  const statePill = (v: StepView): TableCell => {
    const words = stateWords(v);
    return bad(v) ? { stack: [{ text: words, fontSize: F.sign, bold: true, color: '#ffffff', alignment: 'center' }, { text: 'OUT OF LIMITS', fontSize: 7, bold: true, color: '#ffffff', alignment: 'center' }], fillColor: C.red, margin: [0, 5, 0, 0] } as TableCell
      : pill(words, stateFill(v.state, !!ended), { fontSize: 9, margin: [0, 8, 0, 0] });
  };
  const titleCell = (v: StepView, text: string, extra: Extra = {}): TableCell => {
    const kind = stepKind(blockFor(v));
    return { stack: [...(kind ? [{ text: kind, fontSize: 7, bold: true, characterSpacing: 0.6, color: stageColor(v.key.stage) }] : []), { text: runs(text), bold: true, fontSize: F.step, color: C.ink }], fillColor: stageTint(v.key.stage), margin: [0, 1, 0, 2], ...extra } as unknown as TableCell;
  };
  // Parameter, result, limit, verdict; how it was worked out in small type under it, across the whole width.
  const failed = (w: Worked) => !!w.error || w.verdicts.some((x) => x.kind === 'fail');
  const tone = (w: Worked): Extra => (failed(w) ? { fillColor: C.failTint } : w.cpp ? { fillColor: C.cppTint } : {});
  const calcTable = (ws: readonly Worked[], more: Content[]): Content => {
    const body: TableCell[][] = [];
    const joined = new Set<number>();
    if (ws.some((w) => w.result || w.error)) body.push(['Calculation or check', 'Result', 'Limit', 'Verdict'].map((t, i) => ({ text: t, fontSize: F.note, bold: true, color: C.grey, fillColor: C.neutral, ...(i === 3 ? { alignment: 'center' } : {}) })) as TableCell[]);
    for (const w of ws) {
      if (w.error) { body.push([labelText(w.label, w.cpp, { bold: true }) as TableCell, { ...(small(w.error, { color: C.red }) as object), colSpan: 3 } as TableCell, '', '']); continue; }
      // A check in words: the words stand where the figure would.
      if (!w.result) { body.push([{ colSpan: 3, text: [...runs(w.label).map((t) => ({ ...t, bold: true })), ...(w.cpp ? [{ text: ' ' }, CPP_RUN] : []), ...(w.lines.length ? runs(`: ${w.lines.join(' · ')}`) : [])], fontSize: F.base, ...tone(w) } as TableCell, '', '', { ...(verdictCell(w) as object), ...tone(w) } as TableCell]); continue; }
      body.push([labelText(w.label, w.cpp, { bold: true }) as TableCell, small(w.result, { bold: true, fontSize: 10, ...(failed(w) ? { color: C.red } : {}) }) as TableCell, { stack: [small(w.limit), ...limitBar(w.result, w.limit, 84, w.verdicts.some((x) => x.kind === 'wait'))] } as TableCell, verdictCell(w)].map((c) => ({ ...(c as object), ...tone(w) })) as TableCell[]);
      if (w.lines.length) { joined.add(body.length); body.push([{ colSpan: 4, stack: w.lines.map((l) => grey(l)) } as TableCell, '', '', '']); }
    }
    return { stack: [...(body.length ? [{ table: { dontBreakRows: true, widths: ['*', 84, 100, 62], body }, layout: { ...grid, hLineWidth: (i: number) => (i === 0 || i === body.length || joined.has(i) ? 0 : 0.4) } } as Content] : []), ...more] };
  };

  // How tall a card will be, about: a short one stays whole on its page, a tall one may run on (no white half pages).
  const height = (left: number, right: number, under: number) => Math.max(left, right) * 13.5 + under * 11 + 44;
  const leftLines = (xs: readonly Shown[], notes: readonly string[], w: number) => xs.reduce((n, x) => n + Math.max(linesIn(x.label, w * 0.36, F.base), linesIn(x.text, w * 0.6, F.base) + (x.note && !notes.includes(x.note) ? linesIn(x.note, w * 0.6, F.note) : x.note ? 1 : 0) + x.changes.length * 2) + 0.4, 0) + notes.reduce((n, t) => n + linesIn(t, w, F.note), 0);
  const rightLines = (ws: readonly Worked[], w: number) => 1 + ws.reduce((n, x) => n + Math.max(1, 1 + x.lines.reduce((m, l) => m + linesIn(l, w, F.note) * 0.85, 0)) + 0.4, 0);

  const moreLines = (v: StepView): Content[] => [
    ...(v.inputChanged.length ? [small(`Worked out again: an input was corrected later (${v.inputChanged.map((e) => `${who(e.person)}, ${plant(e.at)}`).join('; ')})`, { color: C.red })] : []),
    ...(!workedOf.get(v.id)!.length && !v.inputChanged.length && stepOf(v).flow.kind === 'qa-hold' ? [small('QA hold')] : []),
  ];
  type Part = { content: Content; tall: number; whole: boolean };
  /** What the master wrote for the step (recipe, acid and alkali, sensor and fault): one line under its title. */
  const setBy = (v: StepView, block: Block | undefined) => {
    const texts = block ? masterTexts(block, stepOf(v).settings) : [];
    return { texts, lines: linesIn(`Set by the master ${texts.map((t) => t.join(': ')).join(' · ')}`, FULL - 20, F.base),
      cell: { text: [{ text: 'Set by the master   ', bold: true, color: C.brand }, ...texts.flatMap(([l, t], i) => [{ text: runs(`${i ? '   ·   ' : ''}${l}: `), color: C.grey }, { text: runs(t), bold: true }])], fontSize: F.base, fillColor: '#FFF7F0' } as unknown as TableCell };
  };
  const stepCard = (v: StepView): Part => {
    const block = blockFor(v);
    const ws = workedOf.get(v.id)!;
    const links = annexLinks([v.id]);
    const xs = block ? shownValues(block, v) : [];
    const more = [...moreLines(v), ...links];
    const isCheck = (x: Shown) => block?.gmp === 'line-clearance' && block.fields.some((f) => f.name === x.name && f.kind === 'yes-no');
    const checks = xs.filter(isCheck);
    const rest = xs.filter((x) => !isCheck(x));
    const notes = shared(xs);
    const line = strip(v);
    const stripLines = 'stack' in (line as object) ? signed(v).length + 1 : 2;
    const rows: TableCell[][] = [];
    let tall: number;
    if (checks.length) {
      // A clearance: the room and its cleaning, who cleared and who accepted it, then every check with its answer.
      const last = (k: EventKind) => v.events.filter((e) => e.kind === k).at(-1);
      const facts: [string, Content][] = rest.map((x) => [x.label, valueCell(x, notes, unitOf(v))]);
      if (last('done')) facts.push(['Cleared by', small(`${who(last('done')!.person)}, ${plant(last('done')!.at)}`, { bold: true })]);
      if (last('checked')) facts.push(['Accepted by (second person)', small(`${who(last('checked')!.person)}, ${plant(last('checked')!.at)}`, { bold: true })]);
      const half = Math.ceil(checks.length / 2);
      const two = checks.length > 8;
      const checkRows = (part: readonly Shown[], from: number): Content => ({ table: { widths: [14, '*', 46, 16], body: [
        ['#', 'Check', 'Answer', ''].map((t) => ({ text: t, fontSize: F.note, bold: true, color: C.grey })) as TableCell[],
        ...part.map((x, i) => {
          const ok = x.text === expectedOf(block!, x.name);
          return [small(String(from + i + 1), { color: C.grey }), { stack: [labelText(x.label, x.cpp), ...changeLines(x), ...noteLine(x, notes)] },
            { text: [...runs(x.text), ...(x.changes.length ? [CHANGED] : [])], fontSize: F.base, bold: true, color: ok ? C.pass : C.red }, { text: runs(ok ? '✓' : '×'), fontSize: 9, bold: true, color: ok ? C.pass : C.red, alignment: 'center' }] as TableCell[];
        })] }, layout: grid }) as Content;
      rows.push([{ ...(factGrid(facts, 3, 100) as object), colSpan: 3 } as TableCell, '', '']);
      rows.push([{ colSpan: 3, stack: [two ? { table: { widths: ['*', 10, '*'], body: [[checkRows(checks.slice(0, half), 0), '', checkRows(checks.slice(half), half)]] }, layout: bare } as Content : checkRows(checks, 0), ...noteList(notes, xs)] } as TableCell, '', '']);
      rows.push([{ ...(calcTable(ws, more) as object), colSpan: 3 } as TableCell, '', '']);
      tall = 40 + Math.ceil(facts.length / 3) * 24 + (two ? half : checks.length) * 13 + rightLines(ws, 780) * 10 + stripLines * 10 + links.length * 10;
    } else if (rest.length >= 6 && rest.every((x) => x.text.length <= 110 && !x.changes.length)) {
      // Many short facts (a machine accepted, a label read): three across, the checks under them, so the card stays whole.
      rows.push([{ colSpan: 3, stack: [factGrid(rest.map((x) => [labelText(x.label, x.cpp, { color: C.grey }), valueCell(x, notes, unitOf(v))].map((c) => ({ ...(c as object), ...(x.cpp ? { fillColor: C.cppTint } : {}) })) as [Content, Content]), 3, 100), ...noteList(notes, xs)] } as TableCell, '', '']);
      rows.push([{ ...(calcTable(ws, more) as object), colSpan: 3 } as TableCell, '', '']);
      const lines = (x: Shown) => Math.max(linesIn(x.cpp ? `${x.label} CPP` : x.label, 84, F.base), linesIn(x.text, 160, F.base) + (x.note && !notes.includes(x.note) ? linesIn(x.note, 160, F.note) : 0));
      let under = 0; for (let i = 0; i < rest.length; i += 3) under += Math.max(...rest.slice(i, i + 3).map(lines)) * 10 + 5;
      tall = 30 + under + notes.reduce((n, x) => n + linesIn(x, 780, F.note), 0) * 9 + rightLines(ws, 780) * 10 + stripLines * 10 + links.length * 10;
    } else {
      rows.push([rest.length ? { stack: [{ table: { dontBreakRows: true, widths: [140, '*'], body: rest.map((x) => [labelText(x.label, x.cpp, { color: C.grey }), valueCell(x, notes, unitOf(v))].map((c) => ({ ...(c as object), ...(x.cpp ? { fillColor: C.cppTint } : {}) })) as TableCell[]) }, layout: grid } as Content, ...noteList(notes, xs)] } as TableCell : grey(ended || v.state === 'not_applicable' ? 'Nothing recorded.' : 'Nothing recorded so far.') as TableCell,
        { ...(calcTable(ws, more) as object), colSpan: 2 } as TableCell, '']);
      tall = height(leftLines(rest, notes, 330), rightLines(ws, 420) + links.length, stripLines);
    }
    const set = setBy(v, block);
    if (set.texts.length) { rows.unshift([{ ...(set.cell as object), colSpan: 3 } as TableCell, '', '']); tall += set.lines * 10 + 4; }
    // A step not begun is one line under its title.
    const begun = v.events.length || xs.length || checks.length;
    if (!begun) rows[rows.length - 1]![0] = grey(`${ended || v.state === 'not_applicable' ? 'Nothing recorded.' : 'Nothing recorded so far.'} No one has worked on this step.`, { italics: true }) as TableCell;
    else rows.push([{ ...(line as object), colSpan: 3, fillColor: C.sign } as TableCell, '', '']);
    const fits = tall < 250 || (checks.length > 0 && tall < 470);
    return { tall, whole: fits, content: { stack: [anchor(stepAt(v.id)), { table: { headerRows: 1, keepWithHeaderRows: 1, widths: [360, '*', 84], body: [[titleCell(v, stepName(v), { colSpan: 2 }), '', statePill(v)], ...rows] }, layout: card(stageColor(v.key.stage)) } as Content], margin: [0, 0, 0, 10], ...(fits ? { unbreakable: true } : {}) } as Content };
  };

  /** The rounds of one step side by side: what is the same in all of them once, what differs per round. */
  const roundsCard = (vs: readonly StepView[]): Part => {
    const last = vs.at(-1)!;
    const block = blockFor(last);
    const unit = unitOf(last);
    const values = vs.map((v) => (block ? shownValues(block, v) : []));
    // What a value came with is written once when it is the same in every round; where it changed, both ("clean", then "in use").
    const alike = (xs: readonly (Shown | undefined)[]) => xs.length > 1 && xs.every((x) => x && x.text === xs[0]!.text && !x.changes.length);
    const always = new Set((values[0] ?? []).map((x) => x.name).filter((n) => alike(values.map((m) => m.find((x) => x.name === n)))));
    const notes = shared(values.flatMap((m) => m.filter((x) => !always.has(x.name))));
    // As many columns as rounds, at most ROUNDS_ACROSS; the last one is split so the state stands at the card's right edge.
    const across = Math.min(ROUNDS_ACROSS, vs.length);
    const outer = (FULL - 5 - 158) / across;
    const width = outer - 8;
    const widths = [150, ...Array.from({ length: across - 1 }, () => width), outer - 84 - 8, 76];
    /** A label and its cells, each over `spans` rounds, as the table's columns. */
    const physical = (label: TableCell, cells: { c: TableCell; span: number }[]): TableCell[] => {
      const out: TableCell[] = [label];
      let col = 0;
      for (const { c, span } of cells) {
        const end = col + span;
        const cols = span + (end === across ? 1 : 0);
        out.push((cols > 1 ? { ...(typeof c === 'string' ? { text: c } : c as object), colSpan: cols } : c) as TableCell, ...Array.from({ length: cols - 1 }, () => ''));
        col = end;
      }
      return out;
    };
    const out: Content[] = [];
    let tall = 0;
    const rowNames = (per: readonly (readonly { name: string }[])[]) => [...new Set(per.flatMap((xs) => xs.map((x) => x.name)))];
    for (let at = 0; at < vs.length; at += across) {
      const part = vs.slice(at, at + across);
      const mine = values.slice(at, at + across);
      const blank = part.length < across ? [{ c: '' as TableCell, span: across - part.length }] : [];
      const row = (label: Content, cells: Content[], same?: boolean): TableCell[] => physical(label as TableCell,
        [...(same && part.length > 1 ? [{ c: cells[0] as TableCell, span: part.length }] : cells.map((c) => ({ c: c as TableCell, span: 1 }))), ...blank]);
      const rows: TableCell[][] = [];
      const set = setBy(last, block);
      if (at === 0 && set.texts.length) { rows.push([{ ...(set.cell as object), colSpan: widths.length } as TableCell, ...widths.slice(1).map(() => '')]); tall += set.lines * 10 + 4; }
      for (const name of rowNames(mine)) {
        const xs = mine.map((m) => m.find((x) => x.name === name));
        const first = xs.find((x) => x)!;
        // The same value in every round, when nothing was changed: once, across them (its remark from the first round).
        const same = alike(xs);
        const came = [...new Set(xs.flatMap((x) => (x?.note ? [x.note] : [])))].join(' · in a later round: ');
        rows.push(row(labelText(first.label, first.cpp, { color: C.grey }), same ? [valueCell({ ...first, note: came }, notes, unit)] : xs.map((x) => (x ? valueCell(x, notes, unit) : small('—'))), same));
        tall += same ? 14 : Math.max(...xs.map((x) => (x ? linesIn(x.text, width, F.base) + (x.note ? (notes.includes(x.note) ? 1 : linesIn(x.note, width, F.note)) : 0) + x.changes.length * 4 : 1))) * 10 + 4;
      }
      const worked = part.map((v) => workedOf.get(v.id)!);
      for (const name of rowNames(worked)) {
        const ws = worked.map((m) => m.find((x) => x.name === name));
        const first = ws.find((x) => x)!;
        const limits = new Set(ws.flatMap((w) => (w?.limit ? [w.limit] : [])));
        const oneLimit = limits.size === 1 ? [...limits][0]! : '';
        rows.push(row({ stack: [labelText(first.label, first.cpp, { bold: true }), ...(oneLimit ? [grey(`limit ${oneLimit}`)] : [])] }, ws.map((w): Content => (!w ? small('—') : w.error ? small(w.error, { color: C.red }) : { stack: [
          ...(w.result ? [small(w.result, { bold: true })] : []), ...(w.limit && !oneLimit ? [grey(`limit ${w.limit}`)] : []),
          ...w.verdicts.map((x) => ({ ...(verdictText(x) as object), alignment: 'left' }) as Content), ...w.lines.map((l) => grey(l, { fontSize: 7 }))] }))));
        tall += Math.max(...ws.map((w) => (w ? 1 + w.verdicts.length + w.lines.reduce((m, l) => m + linesIn(l, width, 7), 0) : 1))) * 8.5 + 5;
      }
      if (part.some((v) => v.inputChanged.length)) rows.push(row(small('Worked out again', { color: C.red }), part.map((v) => ({ stack: moreLines(v) }))));
      rows.push(row(small('Who and when', { bold: true }), part.map((v) => ({ stack: signed(v).length ? signed(v) : [grey('not worked on')] }))).map((c) => (c && typeof c === 'object' ? { ...c, fillColor: C.sign } : c) as TableCell));
      tall += Math.max(...part.map((v) => v.events.filter((e) => e.kind !== 'value').length)) * 26 + 40;
      const more = at > 0 ? ' (continued)' : '';
      out.push({ table: { headerRows: 2, keepWithHeaderRows: 1, dontBreakRows: true, widths, body: [
        [titleCell(last, `${nameOf(last, false)} · ${vs.length} rounds${more}`, { colSpan: across + 1 }), ...Array.from({ length: across }, () => ''), statePill(last)],
        physical(th('Recorded values and checks', { fillColor: C.neutral }), [...part.map((v) => ({ span: 1, c: th(`Round ${v.key.round}${bad(v) ? ' · OUT OF LIMITS' : v.state !== last.state ? ` · ${stateWords(v).toLowerCase()}` : ''}`, { fillColor: bad(v) ? C.failTint : C.neutral, ...(bad(v) ? { color: C.red } : {}) }) })), ...blank]),
        ...rows] }, layout: matrix(stageColor(last.key.stage)), margin: [0, 0, 0, 3] } as Content);
    }
    const links = annexLinks(vs.map((v) => v.id));
    return { tall, whole: tall < 300, content: { stack: [...vs.map((v) => anchor(stepAt(v.id))), ...out, ...noteList(notes, values.flat()), ...links], margin: [0, 0, 0, 10], ...(tall < 300 ? { unbreakable: true } : {}) } as Content };
  };

  doc.stages.forEach((s, si) => {
    const mine = stageSteps[si]!;
    const about = [s.kind === 'preparation' ? 'Preparation' : s.kind === 'sub-batch' ? `${s.count} sub-batches` : 'Stage', s.role, s.roomTypes.length ? `rooms: ${s.roomTypes.join(', ')}` : '', ...yieldsOf(si)].filter(Boolean).join(' · ');
    const out = count(mine, 'fail');
    // The link lands on the stage's own title: an invisible first line of an unbreakable block was lost on its way to
    // the PDF for every stage that did not start a page (21 Dec 2026: the index skipped those stages).
    const head: Content[] = [
      { table: { widths: ['*', 'auto'], body: [[{ text: runs(`Stage ${si + 1}: ${s.name}`), id: stageAt(si), bold: true, fontSize: 16, color: '#ffffff', fillColor: stageColor(si), margin: [8, 5, 0, 6] },
        { text: runs(`${count(mine, 'pass')} checks in limits${out ? ` · ${out} OUT OF LIMITS` : ''}`), bold: true, fontSize: 9.5, color: '#ffffff', fillColor: out ? C.red : stageColor(si), margin: [8, 10, 8, 0] }]] }, layout: bare, margin: [0, 8, 0, 3] } as Content,
      small(about, { margin: [0, 0, 0, 2] }),
      // Owner 30 Nov 2026: each room the stage used, with its own line clearance (a room used without one in red).
      ...rooms.filter((y) => y.stage === si).map((x) => small(`Line clearance per room${s.kind === 'sub-batch' ? ` (sub-batch ${x.sub})` : ''}: ${[...x.cleared, ...x.notCleared].join(' · ')}`, { margin: [0, 0, 0, 2], ...(x.notCleared.length ? { color: C.red } : {}) })),
      { text: ' ', fontSize: 3 }];
    const done = new Set<string>();
    const parts: Part[] = [];
    for (const v of mine) {
      if (done.has(v.id)) continue;
      const same = stepOf(v).flow.kind === 'repeat-until' && stepOf(v).block.id !== ROOM_CLEARANCE ? mine.filter((x) => x.key.sub === v.key.sub && x.key.step === v.key.step) : [v];
      same.forEach((x) => done.add(x.id));
      parts.push(same.length > 1 ? roundsCard(same) : stepCard(v));
    }
    // The stage's band is a block of its own, and starts the next page when it would stand low on this one (headline
    // level 1, server/pdf.ts). It was kept in one unbreakable block with its first step: pdfmake drops a block taller
    // than a page without a word, and so the band and the first step (the line clearance) of most stages were missing
    // from the PDF (found 21 Dec 2026).
    const first = parts.shift();
    const stage: Content[] = !first ? [{ stack: [...head, { text: 'No steps.', italics: true, fontSize: 8 }], unbreakable: true }]
      : [{ stack: head, unbreakable: true, headlineLevel: 1 } as Content, first.content];
    add(`Stage ${si + 1}: ${s.name}`, stageAt(si), [...stage, ...parts.map((p) => p.content)]);
  });

  // Timers that ran over, with the deviation notes made after them.
  add('Timers that ran over', 'timers', section('Timers that ran over', 'timers', [250, 120, '*'], ['Timer', 'Due', 'Deviation notes'], lateItems(doc, events, now).map((l) => [
    small(l.timer.label), small(plant(l.timer.at)), small(l.notes.map((n) => `${devOf(n) ? `${devOf(n)!.reference}: ` : ''}${n.payload.text ?? ''} (${who(n.person)}, ${plant(n.at)})`).join('\n') || 'NO DEVIATION NOTE', l.notes.length ? {} : { color: C.red }),
  ])));

  // Deviation notes with their number and status (a note with a deviation number is open until it is closed: in the
  // Deviations system while it answers, else by QA); a number typed by hand, or filed in Deviations from the note, says so.
  add('Deviation notes', 'deviations', section('Deviation notes', 'deviations', [80, 170, '*', 110, 170], ['Deviation', 'Step', 'Note', 'Written', 'Status'], events.filter((e) => e.kind === 'note').map((e) => {
    const d = devOf(e);
    const closed = d?.closed && batchEvents.find((b) => b.id === d.closed!.id);
    const report = d && annexes.find((a) => a.kind === 'deviation' && a.reference === d.reference);
    return [report ? linked(deviationNumber(d), report.id, { bold: true }) : small(d ? deviationNumber(d) : '—', { bold: true }), stepLink(`${e.stage}.${e.sub}.${e.step}.${e.round}`), small(e.payload.text ?? ''), small(`${who(e.person)}, ${plant(e.at)}`),
      small(!d ? excText(e) || 'note (no deviation number)' : d.status ? `${d.open ? 'OPEN: ' : ''}${deviationStatusWords(d.status)} in the DIVE system${d.closedAt ? `, ${plant(d.closedAt)}` : ''}` : d.open ? 'OPEN' : `closed by ${closed?.personName ?? ''}, ${plant(closed?.at)}: ${closed?.payload.reason ?? ''}`, d?.open || excs.some((x) => x.note === e.id && x.decision !== 'closed') ? { color: C.red } : {})];
  })));

  // Signatures whose training was typed by hand because Recruitment was not reachable, for QA (owner, 17 Nov 2026);
  // only when the master names a training.
  if (doc.stages.some((s) => s.steps.some((t) => t.training))) {
    add('Training typed by hand', 'training', section('Training typed by hand (TIDE not reachable)', 'training', [170, 150, 120, '*'], ['Step', 'Signed by', 'When', 'Training'], trainingTyped(events).map((x) => [
      small(stepLabel(x.step)), small(`${who(x.person)} (${x.kind === 'checked' ? 'checked' : 'performed'})`), small(plant(x.at)),
      small(`${skillText(x)}: ticked "I am trained", TIDE ${x.state === 'down' ? 'link down' : 'not linked'}`, { color: C.red }),
    ]), 'None: every training was read from TIDE.'));
  }

  // Every signature of the batch with its meaning.
  add('Signatures', 'signatures', section('Signatures', 'signatures', [150, 140, 130, '*'], ['Meaning', 'Signed by', 'When', 'What was signed'], r.signatures.map((s) => [
    small(MEANING[s.meaning] ?? s.meaning, { bold: true }), small(s.printedName), small(plant(s.signedAt)),
    s.objectType === 'batch' ? small(`Batch ${r.batch.batchNo}`) : s.step ? stepLink(s.step) : small('The batch record')])));

  // The decisions: production approval, QC approval (with the QC report), QA release or rejection.
  const decisions = batchEvents.filter((b) => !NOTE_EVENTS.includes(b.kind));
  add('Release decision', 'decision', [{ stack: [...heading('Release decision', 'decision'), decisions.length ? { stack: decisions.map((b) => {
    const good = b.kind === 'released', no = b.kind === 'rejected';
    return { text: runs(b === ended ? endedText! :
      `${MEANING[b.kind] ?? b.kind}: ${b.personName}, ${plant(b.at)}${b.payload.reportNo ? ` · ${plantText(qcReportText(b.payload), true)}` : ''}${b.payload.emReview ? ` · EM review: ${b.payload.emReview}${isHand(b.payload.emSource) ? ` (typed by hand: ${handWhy(b.payload.emSource)})` : b.payload.emNone ? ` (typed by hand: ${b.payload.emNone})` : ''}` : ''}${b.payload.em ? ` · ${b.payload.em.shown}` : ''}${b.payload.reason ? ` · reason: ${b.payload.reason}` : ''}`),
    fontSize: 9, bold: good || no, ...(no ? { color: C.red } : good ? { color: C.pass } : {}), margin: [0, 0, 0, 3] } as Content;
  }) } : { text: `No decision yet: the batch is ${statusWords(view.status, !!doc.pack)}.`, italics: true, fontSize: 9 },
  ...(view.status !== 'released' && view.status !== 'rejected' ? [small(`This copy was made while the batch is ${statusWords(view.status, !!doc.pack)}: it is not a released record.`, { color: C.red, margin: [0, 4, 0, 0] })] : [])], unbreakable: true } as Content]);

  // The reports of the other products, each on its own page.
  const pages = annexes.flatMap((a, i) => annexPage(a, i + 1, annexes.length, (id) => stepLink(id), stepNumbers));
  annexes.forEach((a, i) => toc.push([`Annex ${i + 1}: ${annexName(a)}`, a.id]));

  // The contents in three columns, then the colours.
  const perColumn = Math.ceil(toc.length / 3);
  const column = (k: number): Content => ({ table: { widths: ['*', 32], body: toc.slice(k * perColumn, (k + 1) * perColumn).map(([t, id]) => [linked(t, id), pageOf(id)] as TableCell[]).concat(toc.length <= k * perColumn ? [['', '']] : []) }, layout: grid }) as Content;
  content.push({ stack: [{ text: 'Contents', bold: true, fontSize: 12, color: C.brand, margin: [0, 10, 0, 4] }, { table: { widths: ['*', '*', '*'], body: [[column(0), column(1), column(2)]] }, layout: bare },
    { margin: [0, 8, 0, 0], table: { widths: ['*'], body: [[{ fillColor: C.neutral, margin: [4, 3, 4, 3], fontSize: F.sign, text: [{ text: 'How to read the colours:   ', bold: true },
      { text: '\u00a0PASS\u00a0', bold: true, color: '#ffffff', background: C.pass }, { text: ' in limits     ' }, { text: '\u00a0FAIL\u00a0', bold: true, color: '#ffffff', background: C.red }, { text: ' out of limits     ' },
      ...(cpps.length ? [CPP_RUN, { text: ' critical process parameter, on amber     ' }] : []), { text: 'lot or batch', bold: true, color: C.lot }, { text: '     ' }, { text: 'room or machine', bold: true, color: C.place }, { text: '     ' },
      { text: '\u00a0CHANGED\u00a0', bold: true, color: C.red, background: '#ffe58a' }, { text: ' a corrected value, the original struck through, with the reason     ' }, { text: 'this colour', bold: true, color: C.brand }, { text: ' a link inside this file' }] }]] }, layout: bare }], unbreakable: true } as unknown as Content);
  content.push({ ...(anchor('record-start') as object), pageBreak: 'before' } as Content, ...body, ...pages);

  return { contents: toc.map(([title, id]) => ({ title, id })), def: { ...summaryBreak(), ...pageFrame(`${doc.pack ? 'TrueBatch Injectables Packing' : 'TrueBatch Injectables'} · ${record} ${r.batch.batchNo} · ${h.productCode} ${h.productName}`, by, content, printedAt, demo) } };
}

/** What kind of step it is, for the line over its title. */
const STEP_KIND: Record<string, string> = { 'sensor-challenge': 'SENSOR AND ALARM TEST', 'recipe-select': 'RECIPE', 'machine-acceptance': 'MACHINE ACCEPTED', 'pack-machine-acceptance': 'MACHINE ACCEPTED', 'batch-at-line': 'SCAN AT THE LINE', 'material-at-line': 'SCAN AT THE LINE',
  'pack-batch-at-line': 'SCAN AT THE LINE', 'pack-material-at-line': 'SCAN AT THE LINE', 'in-process-check': 'IN-PROCESS CHECK', 'lab-tests': 'QC', 'pack-material-issue': 'MATERIAL ISSUE', 'printed-reconciliation': 'RECONCILIATION' };
function stepKind(b: Block | undefined): string | undefined {
  if (!b) return undefined;
  const by = STEP_KIND[b.id] ?? (b.gmp === 'line-clearance' || /clearance/.test(b.id) ? 'LINE CLEARANCE' : b.gmp === 'weighing' ? 'WEIGHING' : b.gmp === 'yield' ? 'YIELD' : undefined);
  return by ?? (b.calcs.some((c) => c.cpp) ? 'CRITICAL PROCESS STEP' : 'PROCESS STEP');
}

const verdictText = (x: Verdict): Content => (x.kind === 'wait' ? { text: x.text, fontSize: 7, bold: true, color: C.slate, alignment: 'center' } : chip(x.text, VERDICT_FILL[x.kind]));
const verdictCell = (w: Worked): TableCell => (w.verdicts.length ? { stack: w.verdicts.map(verdictText) } : small('—', { alignment: 'center', color: C.grey })) as TableCell;
/** What a check of a list must answer (its C4 calculation), "yes" when no calculation says. */
function expectedOf(block: Block, name: string): string {
  const c = block.calcs.find((x) => x.template === 'C4' && refsIn(x.args.answers).includes(name));
  const want = c && (c.args.expected as unknown[] | undefined);
  return typeof want?.[0] === 'string' && !want[0].startsWith('$') ? want[0] : 'yes';
}

/** What a value is, for its colour: a lot or batch, a room or machine, an answer as it should be or not. */
function kindOf(block: Block, name: string, v: Value | undefined): Pick<Shown, 'is'> {
  const f = block.fields.find((x) => x.name === name);
  if (v !== undefined && isItem(v)) return { is: 'place' };
  if (f?.kind === 'lot' || f?.kind === 'bulk' || /^(lots?|bulk|foundLot|foundBatch|foundBulk|reportNo|printedBatch)$/.test(name)) return { is: 'lot' };
  // "Filling finished: no" in a round that another follows is no fault: only the answers a check waits for at once.
  if (f?.kind === 'yes-no' && typeof v === 'string' && block.stop === undefined) return { is: v === expectedOf(block, name) ? 'yes' : 'no' };
  return {};
}
const VALUE_COLOR = { lot: C.lot, place: C.place, yes: C.pass, no: C.red } as const;

/** The recorded values; a corrected value keeps its original, the reason, the person and the time. */
function valuesOf(block: Block, v: StepView, stockUnit: string | undefined, remark: (text: string) => string): Shown[] {
  // Label answers typed while a link was off stay in the record when the link gives the value again.
  const names = new Set([...block.fields, ...handFields(block.fields, v.source)].map((f) => f.name).concat(Object.keys(v.values), v.replaced.map((x) => x.field)));
  return [...names].filter((name) => v.values[name] !== undefined || v.replaced.some((x) => x.field === name)).map((name) => ({
    name, label: fieldLabel(block.fields, name), cpp: block.fields.find((f) => f.name === name)?.cpp === true, text: valueText(v.values[name], stockUnit),
    note: name in CERTIFICATE ? certificateText(v.source[name]) : sourceText(v.source[name], remark), hand: isHand(v.source[name]), changes: v.replaced.filter((x) => x.field === name), ...kindOf(block, name, v.values[name]),
  }));
}

// Where a value came from: pulled through a link (as read), or typed by hand while the link was off or down.
// A LIMS pick says so first (round 42: "from LIMS in-process report IPR…", the report, its analysis and request).
// Round 43: a step started before LIMS in-process requests says so ("BY HAND: started before LIMS in-process requests").
// A machine or room: its state, then its remarks ("No approved media fill of …"), each written out the first time only.
function sourceText(s: Source | undefined, remark: (text: string) => string): string {
  if (!s) return '';
  if (s.from === 'hand') return `BY HAND: ${handWhy(s)}`;
  if (s.from === 'logbook') {
    const [state, ...more] = s.shown.split('; ');
    return [plantText(state!, true), ...new Set(more.map((m) => remark(plantText(m, true))))].join('; ');
  }
  return `${s.from === 'lims' ? 'from ' : ''}${plantText(s.from === 'lims' ? requestWords(s.shown) : s.shown, true)}`;
}

// A certificate value from MMS: its basis and report, without the value said again ("as is, MMS report QC/RM/26/1171").
function certificateText(s: Source | undefined): string {
  const m = s && s.from !== 'hand' ? /^\S+ [\d.]+ %(?: \(([^)]*)\))?, report (.+)$/.exec(s.shown) : null;
  return m ? `${m[1] ? `${m[1]}, ` : ''}${PROVIDER_NAME[(s as { from: keyof typeof PROVIDER_NAME }).from]} report ${m[2]}` : sourceText(s, (t) => t);
}

/** A code read back (a recipe) as it was typed: results recorded before 20 Dec 2026 hold it in small letters. */
const asTyped = (w: Worked, v: StepView): Worked => {
  const codes = Object.values(v.values).filter((x): x is string => typeof x === 'string' && /[A-Z]/.test(x)).map((x) => x.trim());
  const of = (t: string) => codes.find((c) => c.toLowerCase() === t.trim().toLowerCase()) ?? t;
  return { ...w, result: of(w.result), lines: w.lines.map(of) };
};
/** The worked calculation lines, with the limits and pass or fail; a count of the step's material in master data's name
 *  for it (nos for units), as its recorded values and the floor's worked lines. */
/**
 * Loop round 3 (1 Dec 2026, Capsules roller compaction "finished, gap, fines, force, screen …"): the results in the
 * block's order of calculations, as the step screen shows them (a stored record keeps its keys in another order); a
 * result that is not a calculation (a target from the settings) keeps its place.
 */
export function inCalcOrder<T>(block: Block, results: Readonly<Record<string, T>>): [string, T][] {
  const all = Object.entries(results);
  const rank = (n: string) => block.calcs.findIndex((c) => c.name === n);
  const calcs = all.filter(([n]) => rank(n) >= 0).sort(([a], [b]) => rank(a) - rank(b));
  return all.map((e) => (rank(e[0]) >= 0 ? calcs.shift()! : e));
}
function workedLines(block: Block, v: StepView, terminated: boolean, stockUnit?: string, followed = false): Worked[] {
  return inCalcOrder(block, v.results).map(([name, r]) => {
    const calc = block.calcs.find((c) => c.name === name);
    const label = calc?.label ?? block.settings.find((s) => s.name === name)?.label ?? name;
    const base = { name, label, cpp: calc?.cpp === true, result: '', limit: '', lines: [] as string[], verdicts: [] as Verdict[] };
    if (!r.ok) return { ...base, error: r.message };
    const checks = checksOf(r);
    // A round whose stop check is not reached yet is not out of limits: the rounds go on.
    const notYet = name === v.notYet;
    const counted = (t: string) => countWords(t, stockUnit);
    const text = (t: string) => counted(plantText(notYet ? notYetText(t, terminated, followed) : t, true));
    // A figure leads, with its limit (owner, 17 Nov 2026); the worked lines follow without their verdict, which the
    // verdict says once. A check's worked line may start with its own question ("Packing finished: no"): not said twice.
    const h = headline(r) && groupedNumbers(counted(headline(r)!));
    const limit = limitOf(r) && groupedNumbers(counted(limitOf(r)!));
    const shown = withoutVerdict(text(r.shown));
    // The limit and "not reached in this round" stand in their own places (the limit column, the verdict).
    const cut = (raw: string) => {
      const t = notYet ? raw.replace(/: not (?:reached[^:]*|yet)$/, '') : raw;
      return h && limit && t.endsWith(`; limit ${limit}`) ? t.slice(0, -`; limit ${limit}`.length) : t;
    };
    const own = !h && shown.toLowerCase().startsWith(`${label.toLowerCase()}: `) ? capital(shown.slice(label.length + 2)) : shown;
    return { ...base, result: h || '', limit: limit || '',
      // The limit stands in its own column; a worked line that is only the figure again adds nothing.
      lines: [own, ...checks.filter(([, c]) => c.shown !== r.shown).map(([, c]) => withoutVerdict(text(c.shown)))].map(cut).filter((l, i, a) => l && a.indexOf(l) === i && l !== h),
      verdicts: checks.map(([, c]): Verdict => (c.pass ? { text: 'PASS', kind: 'pass' } : notYet ? { text: terminated ? 'NOT REACHED: terminated' : followed ? 'NOT REACHED IN THIS ROUND: the next round followed' : 'NOT YET: the rounds go on', kind: 'wait' } : { text: 'FAIL: out of limits', kind: 'fail' })) };
  });
}
