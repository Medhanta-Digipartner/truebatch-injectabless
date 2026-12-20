import type { FastifyInstance } from 'fastify';
import type { Content } from 'pdfmake/interfaces.js';
import type { Step } from '../shared/master/schema.js';
import { PLANT_TZ, plantDate } from '../shared/plant-time.js';
import { findBlock } from '../shared/blocks/index.js';
import { openSteps, PROVIDER_NAME, stepTitle, type Provider, type StepView } from '../shared/engine/index.js';
import { WEIGHED } from '../shared/engine/dispense.js';
import type { Annex, AnnexChart, AnnexRow, AnnexTable } from './annex.js';
import { LOT_USABLE, type LeadEntry } from './links.js';
import { batchEm } from './pull.js';
import { pageFrame, plant } from './pdf.js';
import { annexName, annexPage, small } from './record-layout.js';
import { DEVIATION_DONE, deviationStatusWords, filedKey } from '../shared/engine/release.js';
import { deviationsRead, type LoadedBatch } from './routes/batches.js';

// The reports of the other products attached to a batch record (client review, 19 Dec 2026): dispensing (MMS), cleaning,
// sterilisation and calibration (LEAD), QC reports (QLIMS), environmental monitoring (QLIMS samples and the HVAC
// readings in the Historian) and the machines' own data (Historian). Read when the copy is made, through the report
// views only; a product that is not linked gives no report, one that does not answer gives one that says so in red.

/** A step instance with the master's step it runs. */
type Live = StepView & { step: Step };
const live = (l: LoadedBatch): Live[] => openSteps(l.doc, l.events, l.now).steps.flatMap((v) => { const step = l.doc.stages[v.key.stage]?.steps[v.key.step]; return step ? [{ ...v, step }] : []; });

interface Used { itemId: string; code: string; name: string; steps: string[]; from: string; to: string }
const isItem = (v: unknown): v is { itemId: string; code: string; name: string } => !!v && typeof v === 'object' && !Array.isArray(v) && 'itemId' in v && 'code' in v;

/** Every machine, instrument and room the batch's steps recorded, with those steps and the time they ran. */
export function usedItems(steps: readonly Live[], kinds: readonly string[], now: Date): Used[] {
  const out = new Map<string, Used>();
  for (const s of steps) {
    const block = findBlock(s.step.block);
    if (!block || !s.events.length) continue;
    const at = s.events.map((e) => e.at.getTime());
    const from = new Date(Math.min(...at)).toISOString();
    const to = s.state === 'done' ? new Date(Math.max(...at)).toISOString() : now.toISOString();
    for (const f of block.fields) {
      const v = s.values[f.name];
      if (!kinds.includes(f.kind) || !isItem(v)) continue;
      const u = out.get(v.itemId) ?? { itemId: v.itemId, code: v.code, name: v.name, steps: [], from, to };
      if (!u.steps.includes(s.id)) u.steps.push(s.id);
      if (from < u.from) u.from = from;
      if (to > u.to) u.to = to;
      out.set(v.itemId, u);
    }
  }
  return [...out.values()].sort((a, b) => a.code.localeCompare(b.code));
}

const down = (base: Omit<Annex, 'facts' | 'tables'>, provider: Provider): Annex =>
  ({ ...base, facts: [], tables: [], problem: `${PROVIDER_NAME[provider]} did not answer when this copy was made: open the record again later to attach this report.` });
const dash = (x: string | number | null | undefined) => (x === null || x === undefined || x === '' ? '—' : String(x));
const figure = (x: string | number | null | undefined) => (x === null || x === undefined || x === '' || !Number.isFinite(Number(x)) ? '—' : String(Number(Number(x).toPrecision(5))));
/** A machine reading as a person writes it: "DissolvedO2" is "Dissolved oxygen", "HotZoneTemp" is "Hot zone temperature". A written description stays as it is. */
const READING_WORDS: Record<string, string> = { o2: 'oxygen', n2: 'nitrogen', temp: 'temperature', dp: 'pressure difference', rh: 'relative humidity', laf: 'laminar air flow' };
export function readingName(tag: string): string {
  if (/\s/.test(tag)) return tag;
  if (/^(pH|F0)$/.test(tag)) return tag;
  const size = /^(.*)Particles(05|5)$/.exec(tag);
  const text = (size ? size[1]! : tag).replace(/_/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(' ').filter(Boolean).map((w) => READING_WORDS[w.toLowerCase()] ?? w.toLowerCase()).join(' ').replace(/\bgrade a\b/, 'grade A');
  const full = size ? `${text ? `${text} ` : ''}particles ≥ ${size[2] === '05' ? '0.5' : '5'} µm` : text;
  return full.replace(/^./, (c) => c.toUpperCase());
}
const words = (x: string | null) => (x ?? '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const stepsOf = (steps: readonly Live[], ok: (id: string) => boolean) => steps.filter((s) => s.events.length && ok(s.step.block.id)).map((s) => s.id);

async function dispensing(app: FastifyInstance, l: LoadedBatch, steps: readonly Live[], asOf: string): Promise<Annex[]> {
  const mine = stepsOf(steps, (b) => b in WEIGHED || b === 'material-at-line');
  const base = { id: 'annex-dispensing', kind: 'dispensing' as const, title: 'Dispensing report', source: PROVIDER_NAME.mms, url: app.suite('mms'), asOf, steps: mine };
  const r = await app.links.mms.batchDispenses(l.batch.batchNo, app.product.id);
  if (r.state !== 'ok') return r.state === 'absent' ? [] : [down(base, 'mms')];
  if (!r.value.length) return [];
  const bad = (x: (typeof r.value)[number]) => x.status !== 'dispensed' || (x.toleranceResult !== 'within' && !x.qaDecidedBy);
  return [{ ...base, verdict: r.value.some((x) => x.status === 'dispensed' && bad(x)) ? 'fail' : 'pass',
    facts: [['Batch', l.batch.batchNo], ['Containers weighed', String(r.value.filter((x) => x.status === 'dispensed').length)],
      ['Booth', [...new Set(r.value.map((x) => x.boothCode).filter(Boolean))].join(', ') || '—'], ...(r.value.some((x) => x.simulated) ? [['Balance', 'Simulated balance'] as [string, string]] : [])],
    tables: [{ title: 'Every container weighed', head: ['Material', 'Lot', 'Container', 'Gross', 'Tare', 'Net', 'Balance', 'Weighed by', 'Checked by', 'Weighed at', 'Result'],
      widths: [50, 60, 45, 60, 60, 60, 60, 75, 75, 90, '*'],
      rows: r.value.map((x): AnnexRow => ({ cells: [dash(x.materialCode), x.lotNumber, dash(x.containerNo), `${x.gross} ${x.unit}`, `${x.tare} ${x.unit}`, `${x.net} ${x.unit}`, dash(x.balanceCode), dash(x.weighedBy),
        dash(x.verifiedBy), x.weighedAt ? plant(new Date(x.weighedAt)) : '—',
        x.status !== 'dispensed' ? words(x.status) : `${words(x.toleranceResult)}${x.exceptionReason ? `: ${x.exceptionReason}${x.qaDecidedBy ? ` (QA ${x.qaDecidedBy})` : ''}` : ''}`], verdict: bad(x) ? 'fail' : 'pass' })) }] }];
}

async function equipment(app: FastifyInstance, l: LoadedBatch, steps: readonly Live[], asOf: string): Promise<Annex[]> {
  const all = usedItems(steps, ['machine', 'room'], l.now);
  // A balance, meter or tester is accepted on its calibration, a machine or room on its cleaning.
  const known = await app.master.equipment();
  const isInstrument = (u: Used) => known.find((e) => e.itemId === u.itemId)?.kind === 'instrument';
  const places = all.filter((u) => !isInstrument(u));
  const instruments = all.filter(isInstrument);
  if (!all.length) return [];
  const base = { id: 'annex-equipment', kind: 'equipment' as const, title: 'Cleaning, sterilisation and calibration of the rooms and machines used', source: PROVIDER_NAME.logbook, url: app.suite('logbook'), asOf,
    steps: [...new Set(all.flatMap((u) => u.steps))] };
  const from = new Date(Math.min(...all.map((u) => Date.parse(u.from))) - 400 * 86_400_000).toISOString();
  const r = await app.links.logbook.entries(all.map((u) => u.itemId), from, l.now.toISOString());
  if (r.state !== 'ok') return r.state === 'absent' ? [] : [down(base, 'logbook')];
  // The last one finished before the item's first use in the batch: what it was accepted on.
  const before = (u: Used, types: string[]) => r.value.filter((e) => e.masterId === u.itemId && types.includes(e.type) && e.end! <= u.from).at(-1);
  const rows: AnnexRow[] = places.flatMap((u) => {
    const found = [before(u, ['equipment_cleaning', 'area_cleaning']), before(u, ['steriliser_cycle'])].filter((e): e is LeadEntry => !!e);
    if (!found.length) return [{ cells: [u.code, u.name, 'No cleaning found before first use', '—', '—', '—', '—', plant(u.from)], verdict: 'fail' as const }];
    return found.map((e) => ({ cells: [u.code, u.name, `${words(e.type)}${e.subtype ? ` (${words(e.subtype).toLowerCase()})` : ''}${e.agent ? `: ${e.agent}` : ''}`, plant(e.end), dash(e.performedBy),
      e.verifiedBy ? `${e.verifiedBy}, ${plant(e.verifiedAt)}` : 'Not checked', dash(e.batch), plant(u.from)], verdict: e.verifiedBy && e.result !== 'fail' ? 'pass' as const : 'fail' as const }));
  });
  const cal: AnnexRow[] = instruments.map((u) => {
    const e = before(u, ['calibration']);
    return { cells: [u.code, u.name, e ? plant(e.end) : 'No calibration found before first use', dash(e && words(e.result)), dash(e?.performedBy), e ? dash(e.verifiedBy) : '—', plant(u.from)], verdict: e && e.result !== 'fail' ? 'pass' : 'fail' };
  });
  return [{ ...base, verdict: [...rows, ...cal].some((x) => x.verdict === 'fail') ? 'fail' : 'pass', facts: [['Rooms and machines', String(places.length)], ['Instruments', String(instruments.length)]],
    tables: [{ title: 'Rooms and machines: how each was accepted', head: ['Code', 'Name', 'Last cleaning or sterilisation', 'Finished', 'Done by', 'Checked by', 'After batch', 'First used'], widths: [55, '*', 170, 85, 80, 110, 55, 85], rows },
      ...(cal.length ? [{ title: 'Instruments: last calibration', head: ['Code', 'Name', 'Calibrated', 'Result', 'Done by', 'Checked by', 'First used'], rows: cal } satisfies AnnexTable] : [])] }];
}

/** Packing (20 Dec 2026): the batch of TrueBatch Injectables whose filled units are packed, as it was released. */
export const bulkNo = (l: LoadedBatch, steps: readonly Live[] = live(l)) => { const b = l.doc.pack && steps.find((s) => s.id === '0.1.0.1')?.values.bulk; return typeof b === 'string' ? b : null; };
async function filledUnits(app: FastifyInstance, l: LoadedBatch, steps: readonly Live[], asOf: string): Promise<Annex[]> {
  const no = bulkNo(l, steps);
  if (!no) return [];
  const base = { id: 'annex-filled-units', kind: 'filled-units' as const, title: 'Release of the filled units', reference: no, source: PROVIDER_NAME.truebatch_injectables, url: app.suite('truebatch_injectables'), asOf,
    steps: stepsOf(steps, (b) => b === 'bulk-issue' || b === 'pack-batch-at-line' || b === 'finished-goods') };
  const r = await app.links.truebatch_injectables.batch(no);
  if (r.state !== 'ok') return r.state === 'absent' ? [] : [down(base, 'truebatch_injectables')];
  const b = r.value;
  if (!b) return [];
  const at = (x: string | null | undefined) => (x ? plant(new Date(x)) : '—');
  return [{ ...base, verdict: b.released ? 'pass' : 'fail', facts: [['Batch', no], ['Product', `${dash(b.productCode)} ${b.productName ?? ''}`.trim()], ['Status', words(b.status.toLowerCase())], ['Date of manufacture', b.mfgDate ? plantDate(b.mfgDate) : '—']],
    tables: [{ title: 'What the batch record of the filled units says', head: ['Fact', 'Value'], widths: [200, '*'], rows: ([
      ['Released by', dash(b.releasedBy)], ['Released on', at(b.releasedAt)], ['Manufacture completed', at(b.completedAt)], ['Master batch record', b.masterVersion ? `version ${b.masterVersion}` : '—'],
      ['Good units after inspection', b.goodQuantity ? `${figure(b.goodQuantity)} ${b.goodUnit ?? 'units'}` : '—'], ['Yield', b.yieldPercent ? `${Number(b.yieldPercent).toFixed(1)} %` : '—'],
    ] as const).map((cells) => ({ cells: [...cells] })) }] }];
}

/** Packing: every lot of packing material issued, as MMS has it: its status, its dates and the report QC passed it on. */
async function packMaterials(app: FastifyInstance, l: LoadedBatch, steps: readonly Live[], asOf: string): Promise<Annex[]> {
  const pack = l.doc.pack;
  if (!pack) return [];
  const of = (s: Live) => pack.materials.find((m) => m.key === (s.step.settings.material as { formula?: string } | undefined)?.formula);
  const issues = steps.filter((s) => s.step.block.id === 'pack-material-issue' && typeof s.values.lot === 'string' && of(s));
  if (!issues.length) return [];
  const base = { id: 'annex-packing-materials', kind: 'materials' as const, title: 'Packing materials issued: status and QC report of each lot', source: PROVIDER_NAME.mms, url: app.suite('mms'), asOf,
    steps: stepsOf(steps, (b) => ['pack-material-issue', 'pack-material-at-line', 'printed-reconciliation', 'pack-material-return'].includes(b)) };
  const read = await Promise.all(issues.map((s) => app.links.mms.lot(s.values.lot as string)));
  if (read.some((r) => r.state === 'down')) return [down(base, 'mms')];
  if (read.every((r) => r.state !== 'ok')) return [];
  const day = (x: string | null | undefined) => (x ? plantDate(x.slice(0, 10)) : '—');
  const rows = issues.map((s, i): AnnexRow => {
    const r = read[i]!; const m = of(s)!; const lot = r.state === 'ok' ? r.value : null; const q = s.values.issued;
    const ok = !!lot && LOT_USABLE.includes(lot.status);
    return { cells: [m.code, m.name, s.values.lot as string, q && typeof q === 'object' && 'value' in q ? `${String(q.value)} ${String(q.unit)}` : '—', lot ? words(lot.status) : 'Not in MMS', day(lot?.expiryDate), day(lot?.retestDate), dash(lot?.qcReportRef)], verdict: ok ? 'pass' : 'fail' };
  });
  return [{ ...base, verdict: rows.some((x) => x.verdict === 'fail') ? 'fail' : 'pass', facts: [['Batch', l.batch.batchNo], ['Lots issued', String(rows.length)]],
    tables: [{ title: 'Every lot issued', head: ['Code', 'Material', 'Lot', 'Issued', 'Status in MMS', 'Expiry', 'Retest', 'QC report'], widths: [55, '*', 75, 75, 75, 70, 70, 80], rows }] }];
}

/** The QC reports of the batch; `bulk`: those of the filled units a packing batch packs. */
async function qc(app: FastifyInstance, l: LoadedBatch, steps: readonly Live[], asOf: string, bulk: string | null = null): Promise<Annex[]> {
  const c = await app.links.lims.coas(bulk ?? l.batch.batchNo);
  const base = { id: bulk ? 'annex-qc-filled-units' : 'annex-qc', kind: 'release' as const, title: bulk ? `QC reports of the filled units ${bulk}` : 'QC reports of the batch', source: PROVIDER_NAME.lims, url: app.suite('lims'), asOf, steps: [] as string[] };
  if (c.state !== 'ok') return c.state === 'absent' ? [] : [down(base, 'lims')];
  if (!c.value.length) return [];
  const r = await app.links.lims.results(c.value.map((x) => x.coaId));
  if (r.state !== 'ok') return [down(base, 'lims')];
  return [...c.value].sort((a, b) => (a.decidedAt ?? '').localeCompare(b.decidedAt ?? '')).map((x): Annex => {
    const ipc = /in.?process/i.test(`${x.purpose ?? ''} ${x.specType ?? ''}`) || !!x.requestId;
    const results = r.value.filter((y) => y.coaId === x.coaId);
    // The steps that took a result of this report.
    const took = steps.filter((s) => Object.values(s.source).some((src) => 'ref' in src && !!src.ref && results.some((y) => y.resultId === src.ref))).map((s) => s.id);
    return { id: `annex-qc-${(x.coaNumber ?? x.coaId).replace(/[^\w-]/g, '-')}`, kind: ipc ? 'in-process' : 'release', title: `${bulk ? 'Filled units: ' : ''}${ipc ? (bulk ? 'in-process QC report' : 'In-process QC report') : bulk ? 'certificate of analysis' : 'Certificate of analysis'}`, reference: x.coaNumber ?? undefined,
      source: PROVIDER_NAME.lims, url: app.suite('lims'), asOf, steps: took.length || !bulk ? took : stepsOf(steps, (b) => b === 'bulk-issue'), verdict: x.decision === 'APPROVED' ? 'pass' : 'fail',
      facts: [['Sample', dash(x.sampleNumber)], ['Item', `${dash(x.itemCode)} ${x.itemName ?? ''}`.trim()], ['Specification', x.specNumber ? `${x.specNumber}${x.specVersion ? `, version ${x.specVersion}` : ''}` : '—'],
        ['Decision', `${words((x.decision ?? '').toLowerCase())}${x.decidedBy ? ` by ${x.decidedBy}` : ''}${x.decidedAt ? `, ${plant(new Date(x.decidedAt))}` : ''}`]],
      tables: [{ title: 'Results', head: ['Test', 'Limit', 'Result', 'Analysis', 'Laboratory'], widths: ['*', 200, 130, 90, 110], empty: 'QLIMS publishes no approved result for this report.',
        rows: results.map((y) => ({ cells: [dash(y.testName), dash(y.limitText), `${dash(y.reported)}${y.unit && y.reported ? ` ${y.unit}` : ''}`, dash(y.analysisNumber), y.outsideLab ?? 'Own laboratory'] })) }] };
  });
}

/** The air handling units the master names for its rooms, with the steps that read them. */
const airUnits = (steps: readonly Live[]) => {
  const out = new Map<string, string[]>();
  for (const s of steps) { const a = s.step.settings.ahu; if (typeof a === 'string' && a.trim() && s.events.length) out.set(a.trim(), [...(out.get(a.trim()) ?? []), s.id]); }
  return out;
};
const AIR_NAME: Record<string, string> = { RoomTemp: 'Room temperature', RoomRH: 'Relative humidity', RoomDP: 'Room pressure difference', FilterDP: 'Filter pressure difference' };

async function environment(app: FastifyInstance, l: LoadedBatch, steps: readonly Live[], asOf: string): Promise<Annex[]> {
  const out: Annex[] = [];
  const em = await batchEm(app, l.doc, l.events, l.batch.batchNo, l.now, PLANT_TZ);
  const filling = steps.filter((s) => s.events.length && (findBlock(s.step.block)?.fields ?? []).some((f) => { const v = s.values[f.name]; const room = v && typeof v === 'object' && 'room' in v ? (v as { room?: unknown }).room : undefined; return typeof room === 'string' && em.window.rooms.includes(room); })).map((s) => s.id);
  const base = { id: 'annex-environment', kind: 'environment' as const, title: 'Environmental monitoring report', source: PROVIDER_NAME.lims, url: app.suite('lims'), asOf, steps: filling };
  if (em.link === 'down') out.push(down(base, 'lims'));
  else if (em.link === 'ok' && em.window.rooms.length && em.window.from && em.window.to) {
    const grades: Record<string, string | null> = em.window.grades;
    const bad = (level: string | null) => /action/i.test(level ?? '');
    const waiting = em.rows.filter((x) => !x.decision).length;
    out.push({ ...base, verdict: !em.rows.length || waiting ? undefined : em.problems.length || em.rows.some((x) => bad(x.level)) ? 'fail' : 'pass',
      facts: [['Rooms', em.window.rooms.map((r) => `${r}${grades[r] ? ` (grade ${grades[r]})` : ''}`).join(', ')], ['Monitored', `${plant(em.window.from)} to ${plant(em.window.to)}`],
        ['Samples', String(em.rows.length)], ['Waiting for results', String(waiting)]],
      tables: [{ title: 'Samples taken', head: ['Sample', 'Point', 'Room', 'Grade', 'Kind', 'Taken', 'Result', 'Limit', 'Level', 'Decision', 'Deviation'], widths: [65, '*', 45, 35, 75, 85, 65, 80, 45, 55, 60],
        empty: 'QLIMS has no environmental sample of these rooms for this batch.',
        rows: em.rows.map((x) => ({ cells: [x.sampleNumber, dash(x.pointName ?? x.pointCode), dash(x.roomCode), dash(x.grade), words(x.kind), x.sampledAt ? plant(new Date(x.sampledAt)) : dash(x.takenOn),
          x.value ? `${x.value} ${x.unit ?? ''}`.trim() : 'Waiting', dash(x.limitText), words(x.level) || '—', x.decision ? words(x.decision.toLowerCase()) : 'Waiting', dash(x.deviationNumber)],
        verdict: bad(x.level) ? 'fail' as const : x.decision ? 'pass' as const : undefined })) }],
      ...(em.problems.length ? { problem: em.problems.join(' ') } : {}) });
  }
  for (const [code, mine] of airUnits(steps)) {
    const unit = (await app.master.equipment()).find((e) => e.code.toLowerCase() === code.toLowerCase());
    if (!unit) continue;
    const at = steps.filter((s) => s.events.length).flatMap((s) => s.events.map((e) => e.at.getTime()));
    const b = { id: `annex-hvac-${code.replace(/[^\w-]/g, '-')}`, kind: 'environment' as const, title: `HVAC report: ${unit.name}`, reference: unit.code, source: PROVIDER_NAME.historian,
      url: app.suite('historian') && `${app.suite('historian')}/#/m/${unit.itemId}`, asOf, steps: mine };
    const r = await app.links.historian.air(unit.itemId, new Date(Math.min(...at)).toISOString(), new Date(Math.max(...at)).toISOString());
    if (r.state !== 'ok') { if (r.state === 'down') out.push(down(b, 'historian')); continue; }
    const tags = [...new Set(r.value.map((x) => x.tag))];
    const name = (t: string) => AIR_NAME[t.split('.').at(-1)!] ?? t;
    out.push({ ...b, facts: [['Unit', `${unit.code} ${unit.name}`], ['Readings', `${plant(new Date(Math.min(...at)))} to ${plant(new Date(Math.max(...at)))}`]],
      tables: [{ title: 'Summary of the hourly readings', head: ['Reading', 'Unit', 'Hours read', 'Average', 'Lowest', 'Highest'], empty: 'The Historian has no reading of this unit during the batch.',
        rows: tags.map((t) => { const p = r.value.filter((x) => x.tag === t);
          return { cells: [name(t), dash(p[0]!.unit), String(p.length), figure(p.reduce((s, x) => s + x.avg, 0) / p.length), figure(Math.min(...p.map((x) => x.min))), figure(Math.max(...p.map((x) => x.max)))] }; }) }],
      charts: tags.map((t): AnnexChart => { const p = r.value.filter((x) => x.tag === t); return { title: name(t), unit: p[0]!.unit ?? '', points: p.map((x) => ({ at: x.at, value: x.avg })) }; }).filter((x) => x.points.length > 1) });
  }
  return out;
}

async function machines(app: FastifyInstance, l: LoadedBatch, steps: readonly Live[], asOf: string): Promise<Annex[]> {
  const used = usedItems(steps, ['machine'], l.now);
  if (!used.length) return [];
  const r = await app.links.historian.batch(l.batch.batchNo, used.map((u) => u.itemId));
  if (r.state !== 'ok') return r.state === 'absent' ? [] : [down({ id: 'annex-machine', kind: 'machine', title: 'Machine data report', source: PROVIDER_NAME.historian, url: app.suite('historian'), asOf, steps: used.flatMap((u) => u.steps) }, 'historian')];
  return used.flatMap((u): Annex[] => {
    const params = r.value.parameters.filter((p) => p.equipmentId === u.itemId);
    if (!params.length) return [];
    const alarms = r.value.alarms.filter((a) => a.equipmentId === u.itemId);
    const name = (p: { tag: string; description: string | null }) => readingName(p.description && p.description !== p.tag ? p.description : p.tag.split('.').at(-1)!);
    // Judged on the time outside the limits, never on the lowest and highest alone (a heating and cooling phase is no failure).
    const out = params.some((p) => p.outsideSeconds > 0);
    const open = alarms.filter((a) => !a.acknowledgedBy).length;
    return [{ id: `annex-machine-${u.code.replace(/[^\w-]/g, '-')}`, kind: 'machine', title: `Machine data: ${u.name}`, reference: u.code, source: PROVIDER_NAME.historian,
      url: app.suite('historian') && `${app.suite('historian')}/#/m/${u.itemId}`, asOf, steps: u.steps, verdict: out ? undefined : 'pass',
      facts: [['Machine', `${u.code} ${u.name}`], ['Run', `${plant(params.map((p) => p.from).sort()[0]!)} to ${plant(params.map((p) => p.to).sort().at(-1)!)}`], ['Alarms', `${alarms.length}${open ? `, ${open} not acknowledged` : ''}`]],
      tables: [{ title: 'Critical parameters', head: ['Parameter', 'Unit', 'Readings', 'Average', 'Lowest', 'Highest', 'Limits', 'Time outside limits'], widths: ['*', 50, 55, 60, 60, 60, 110, 110],
        rows: params.map((p) => ({ cells: [name(p), dash(p.unit), String(p.n), figure(p.avg), figure(p.min), figure(p.max), p.lo || p.hi ? `${figure(p.lo)} to ${figure(p.hi)}` : 'No limit set',
          p.outsideSeconds ? `${Math.max(1, Math.round(p.outsideSeconds / 60))} min (heating and cooling included)` : 'None'], verdict: p.outsideSeconds || !(p.lo || p.hi) ? undefined : 'pass' as const })) },
      ...(alarms.length ? [{ title: 'Alarms during the batch', head: ['Parameter', 'Level', 'Started', 'Ended', 'Worst', 'Acknowledged by', 'Comment'], widths: [110, 55, 95, 95, 60, 100, '*'],
        rows: alarms.map((a) => ({ cells: [readingName(a.tag.split('.').at(-1)!), `${words(a.level)} ${a.direction ?? ''}`.trim(), plant(a.start), a.end ? plant(a.end) : 'Still open', `${figure(a.worst)} ${a.unit ?? ''}`.trim(), a.acknowledgedBy ?? 'Not acknowledged', dash(a.comment)],
          verdict: a.acknowledgedBy ? undefined : 'fail' as const })) } satisfies AnnexTable] : [])],
      charts: params.map((p): AnnexChart => ({ title: name(p), unit: p.unit ?? '', points: r.value.points.filter((x) => x.tag === p.tag).map((x) => ({ at: x.at, value: x.avg })),
        ...(p.lo ? { low: Number(p.lo) } : {}), ...(p.hi ? { high: Number(p.hi) } : {}) })).filter((x) => x.points.length > 1) }];
  });
}

/** DIVE keeps 200 characters of a title: a cut one ends at its last whole word. */
const wholeWords = (t: string) => (t.length < 200 ? t : `${t.replace(/[\s,;:.]+\S*$/, '')} …`);

/**
 * Every deviation of the batch, from DIVE, with its CAPAs from ASSURE and DIVE (client review, 20 Dec 2026): what happened,
 * the investigation, the decision on the batch and who signed. The deviations are those the batch's notes name or were
 * filed from, and those DIVE has on this batch number.
 */
async function deviations(app: FastifyInstance, l: LoadedBatch, asOf: string): Promise<Annex[]> {
  const source = PROVIDER_NAME.deviations;
  const notes = l.events.filter((e) => e.kind === 'note');
  const [named, ofBatch] = await Promise.all([deviationsRead(app, l), app.links.deviations.byBatch(l.batch.batchNo)]);
  if (ofBatch.state === 'absent') return [];
  const numberOf = (e: (typeof notes)[number]) => e.payload.reference ?? (named.read?.get(filedKey(e.id)) as { number?: string } | undefined)?.number;
  const numbers = [...new Set([...notes.flatMap((e) => numberOf(e) ?? []), ...(ofBatch.state === 'ok' ? ofBatch.value.map((d) => d.number) : [])])].sort();
  const base = (n: string) => ({ id: `annex-deviation-${n}`, kind: 'deviation' as const, title: 'Deviation report', reference: n, source, url: app.suite('deviations'), asOf,
    steps: [...new Set(notes.filter((e) => numberOf(e) === n).map((e) => `${e.stage}.${e.sub}.${e.step}.${e.round}`))] });
  if (!numbers.length) return ofBatch.state === 'ok' ? [] : [down({ ...base('') , id: 'annex-deviations', title: 'Deviations of this batch', reference: undefined }, 'deviations')];
  const [r, q] = await Promise.all([app.links.deviations.details(numbers), app.links.qms.capas(numbers)]);
  if (r.state !== 'ok') return numbers.map((n) => down(base(n), 'deviations'));
  const at = (x: string | null | undefined) => (x ? plant(new Date(x)) : '—');
  const day = (x: string | null | undefined) => (x ? plantDate(x.slice(0, 10)) : '—');
  return numbers.flatMap((n): Annex[] => {
    const d = r.value.deviations.find((x) => x.number === n);
    // Typed by hand and not known to DIVE: the note says so in the record; there is no report to attach.
    if (!d) return [];
    const text = (rows: [string, string | null | undefined][]): AnnexRow[] => rows.filter(([, v]) => v?.trim()).map(([k, v]) => ({ cells: [k, v!] }));
    const others = d.other_batches?.length ? d.other_batches.join(', ') : d.no_other_batches_reason ? `None. ${d.no_other_batches_reason}` : null;
    const actions = (xs: { action?: string | null; owner?: string | null; due?: string | null }[] | null | undefined) =>
      (xs ?? []).filter((x) => x.action && x.action.trim().toLowerCase() !== 'none').map((x) => `${x.action}${[x.owner, x.due && `due ${day(x.due)}`].filter(Boolean).length ? ` (${[x.owner, x.due && `due ${day(x.due)}`].filter(Boolean).join(', ')})` : ''}`).join('\n') || '—';
    const qms = q.state === 'ok' ? q.value.filter((c) => c.deviation_number === n) : [];
    const capas: AnnexRow[] = [...qms.map((c) => ({ cells: [c.capa_number, PROVIDER_NAME.qms, c.title ?? '—', actions(c.corrective_actions), actions(c.preventive_actions), dash(c.plan_owner_name ?? c.owner_name), day(c.due_date), c.closed_at ? `Closed, ${at(c.closed_at)}` : c.status_text ?? words(c.status),
      c.effective === true ? 'Effective' : c.effective === false ? 'Not effective' : c.effectiveness_result ?? 'Not checked yet'] })),
    // A CAPA DIVE sent to ASSURE is shown once, as ASSURE has it.
    ...r.value.capas.filter((c) => (c as { deviation_number?: string }).deviation_number === n && !qms.some((x) => x.dev_capa_number === c.number)).map((c) => ({ cells: [c.number, source, c.description ?? '—', '—', '—', '—', day(c.due_date), c.closed_at ? `Closed, ${at(c.closed_at)}` : words(c.status), c.effectiveness_result ?? '—'] }))];
    const signed = ([['Raised', d.raised_by, d.raised_at], ['Classified', d.classified_by, d.classified_at], ['Investigation signed', d.investigation_signed_by, d.investigation_signed_at], ['Approved', d.approved_by, d.approved_at], ['Closed', d.closed_by, d.closed_at]] as const)
      .filter(([, who]) => who).map(([k, who, t]) => ({ cells: [k, who!, at(t)] }));
    const open = !DEVIATION_DONE.includes(d.status);
    return [{ ...base(n), ...(open ? { verdict: 'fail' as const } : {}), facts: [['Deviation', wholeWords(d.title ?? n)], ['Status', `${open ? 'OPEN: ' : ''}${deviationStatusWords(d.status)}`], ['Class', d.classification ? words(d.classification) : '—'], ['Happened on', at(d.event_at ?? d.opened_at)],
      ...(d.equipment_code ? [['Machine or room', [d.equipment_code, d.equipment_name].filter(Boolean).join(' ')] as [string, string]] : []), ['Investigated by', dash(d.investigator)]],
    tables: [{ title: 'Investigation and decision', head: ['Point', 'What DIVE has'], widths: [150, '*'], empty: 'Not investigated yet.', rows: text([['First impact assessment', d.initial_impact], ['Impact assessment', d.impact_assessment], ['Why it happened', d.five_whys?.replaceAll(' / ', '\n')],
      ['Root cause', [d.root_cause, d.root_cause_category && `Category: ${d.root_cause_category}.`].filter(Boolean).join(' ')], ['Conclusion', d.conclusion], ['Other batches affected', others], ['Final impact on the batch', d.final_impact], ['Decision on the batch', d.batch_disposition], ['Closure summary', d.closure_summary]]) },
    { title: 'Corrective and preventive actions (CAPA)', head: ['CAPA', 'In', 'What', 'Corrective actions', 'Preventive actions', 'Owner', 'Due', 'Status', 'Effectiveness'], widths: [72, 42, '*', 120, 120, 60, 55, 70, 62], rows: capas,
      empty: q.state === 'down' && !capas.length ? `${PROVIDER_NAME.qms} did not answer: its CAPAs are not shown.` : d.no_capa_reason ? `No CAPA. Reason: ${d.no_capa_reason}` : 'No CAPA recorded.' },
    { title: 'Signed by', head: ['Step', 'Person', 'When'], widths: [150, '*', 150], rows: signed, empty: 'Nothing signed yet.' }] }];
  });
}

/** The reports attached to the batch's record, in the order the batch is made. */
export async function batchAnnexes(app: FastifyInstance, l: LoadedBatch): Promise<Annex[]> {
  const steps = live(l);
  const asOf = l.now.toISOString();
  const bulk = bulkNo(l, steps);
  const [a, b, c, d, e, f, g, h, dev] = await Promise.all([dispensing(app, l, steps, asOf), equipment(app, l, steps, asOf), qc(app, l, steps, asOf), environment(app, l, steps, asOf), machines(app, l, steps, asOf),
    filledUnits(app, l, steps, asOf), bulk ? qc(app, l, steps, asOf, bulk) : Promise.resolve([]), packMaterials(app, l, steps, asOf), deviations(app, l, asOf)]);
  return [...f, ...g, ...h, ...a, ...b, ...c.filter((x) => x.kind === 'in-process'), ...d, ...e, ...dev, ...c.filter((x) => x.kind !== 'in-process')];
}

/** One attached report as a PDF of its own: the same page as in the record. */
export function annexDoc(a: Annex, l: LoadedBatch, by: string, demo = false) {
  const steps = new Map(live(l).map((v) => [v.id, v]));
  const page = annexPage(a, 1, 1, (id) => small(steps.has(id) ? stepTitle(l.doc, steps.get(id)!.step) : id),
    (ids) => small([...new Set(ids.map((id) => steps.get(id)?.key).filter((k) => !!k).sort((x, y) => x.stage - y.stage || x.step - y.step).map((k) => `${k.stage + 1}.${k.step + 1}`))].join(', '))).map((c, i) => (i ? c : { ...(c as object), pageBreak: undefined }));
  return pageFrame(`${annexName(a)}: batch ${l.batch.batchNo}`, by, page as Content[], new Date(), demo);
}
