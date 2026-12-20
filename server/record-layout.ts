// The look of the printed batch record (owner, 19 Dec 2026: clear headings, easy to audit, colour where it helps):
// Medhanta's warm palette on white, about 60 % neutral, 30 % warm tint, 10 % brand; green and red only for verdicts.
// Every text colour here has a contrast of at least 4.5:1 on its background. Nothing in this file knows a batch.
import type { Content, TableCell } from 'pdfmake/interfaces.js';
import type { SummaryRow } from './batch-summary.js';
import type { Annex, AnnexChart, AnnexTable } from './annex.js';
import { plant, runs } from './pdf.js';

export const C = {
  ink: '#2b2320', grey: '#5f5650', line: '#e2d6cc', neutral: '#f6f2ef', tint: '#fff3ea', brand: '#b8300c', orange: '#f4511e', amber: '#f7941d',
  lot: '#1f5e94', place: '#7a2f6b', cppTint: '#fff0da', sign: '#edf1f5', pass: '#1b6e3a', passTint: '#e6f3ea', red: '#b3261e', failTint: '#fce9e7', wait: '#8a4b00', slate: '#665c56',
};
/** The sizes of the text: what was recorded is read first, notes and workings stand back (owner, 20 Dec 2026: easier to read). */
export const F = { base: 9, note: 7.5, sign: 8, head: 14, step: 11.5 };
/** Each stage has its own colour, in the list in front, on its band and on the edge of its steps: white text on it has a contrast of at least 5:1. */
const STAGES = [['#0e6470', '#e3f1f3'], ['#4b4a9e', '#ebebf8'], ['#8a4b00', '#fbefdc'], ['#86305f', '#f7e8f0'], ['#1f5e94', '#e5eff8'], ['#6b4e2e', '#f3ebe2']] as const;
export const stageColor = (i: number): string => STAGES[i % STAGES.length]![0];
export const stageTint = (i: number): string => STAGES[i % STAGES.length]![1];
export const FULL = 786; // the width between the margins of an A4 landscape page (pdf.ts pageFrame)

export type Extra = Record<string, unknown>;
export const small = (text: string, extra: Extra = {}): Content => ({ text: runs(text), fontSize: F.base, ...extra }) as Content;
export const grey = (text: string, extra: Extra = {}): Content => small(text, { fontSize: F.note, color: C.grey, ...extra });
/** A link inside the PDF. */
export const linked = (text: string, to: string, extra: Extra = {}): Content =>
  ({ text: runs(text).map((r) => ({ ...r, linkToDestination: to })), fontSize: F.base, color: C.brand, ...extra }) as unknown as Content;
/** Where a link lands: an invisible line of its own, so a table header repeated on the next page never takes the link. */
export const anchor = (id: string): Content => ({ text: ' ', fontSize: 1, lineHeight: 0.6, id }) as Content;
export const pageOf = (id: string): Content => ({ pageReference: id, fontSize: F.base, alignment: 'right', color: C.grey }) as unknown as Content;

/** A coloured cell that says a state or verdict. */
export const pill = (text: string, fill: string, extra: Extra = {}): TableCell => ({ text: runs(text), fontSize: 8, bold: true, color: '#ffffff', fillColor: fill, alignment: 'center', ...extra }) as TableCell;
export const th = (text: string, extra: Extra = {}): TableCell => ({ text: runs(text), fontSize: F.base, bold: true, fillColor: C.tint, color: C.ink, ...extra }) as TableCell;
/** A verdict beside a figure: PASS and FAIL as a small coloured chip, anything else in words. */
export const chip = (text: string, fill: string): Content => ({ text: `\u00a0${text}\u00a0`, fontSize: F.note, bold: true, color: '#ffffff', background: fill, alignment: 'center' });
/** The CPP badge, as a run beside a label. */
export const CPP_RUN = { text: '\u00a0CPP\u00a0', bold: true, fontSize: 7, color: '#ffffff', background: C.brand };

const num = (t: string) => Number(t.replace(/,/g, '').replace('−', '-'));
/**
 * Where a result stands in its limits, as a small bar: the green part is what the limits allow, the mark is the result.
 * Nothing when the limit is not two figures, a highest or a lowest one (words, a list).
 */
export function limitBar(result: string, limit: string, w = 84, wait = false): Content[] {
  const v = /^([-−+]?[\d,]*\.?\d+)/.exec(result.trim())?.[1];
  const two = /^([-−]?[\d,]*\.?\d+) to ([-−]?[\d,]*\.?\d+)/.exec(limit), around = /^± ?([\d,]*\.?\d+)/.exec(limit);
  const most = /^(?:not more than|at most) ([-−]?[\d,]*\.?\d+)/.exec(limit), least = /^(?:not less than|at least) ([-−]?[\d,]*\.?\d+)/.exec(limit);
  if (!v || !(two || around || most || least)) return [];
  const at = num(v);
  const lo = two ? num(two[1]!) : around ? -num(around[1]!) : least ? num(least[1]!) : Math.min(0, num(most![1]!));
  const hi = two ? num(two[2]!) : around ? num(around[1]!) : most ? num(most[1]!) : Math.max(at, lo + (Math.abs(lo) || 1)) * 1;
  if (![at, lo, hi].every(Number.isFinite) || hi <= lo) return [];
  const pad = (hi - lo) * 0.22, a = most && lo === 0 ? lo : lo - pad, b = hi + pad;
  const x = (n: number) => Math.min(w - 3, Math.max(3, ((n - a) / (b - a)) * w));
  const ok = (least ? at >= lo : most ? at <= hi : at >= lo && at <= hi);
  return [{ svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} 9" width="${w}" height="9"><rect x="0" y="3" width="${w}" height="3" rx="1.5" fill="#e3dad3"/><rect x="${((lo - a) / (b - a) * w).toFixed(1)}" y="3" width="${(((least ? b : hi) - lo) / (b - a) * w).toFixed(1)}" height="3" fill="#8cc5a0"/><circle cx="${x(at).toFixed(1)}" cy="4.5" r="3" fill="${wait ? C.slate : ok ? C.pass : C.red}" stroke="#ffffff" stroke-width="0.8"/></svg>`, width: w, margin: [0, 1, 0, 0] } as unknown as Content];
}

type Node = { table: { widths: unknown[]; body: unknown[] } };
const flat = { hLineWidth: () => 0, vLineWidth: () => 0 };
export const bare = { ...flat, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 0 };
/** Hairlines between rows only: label and value grids, calculations. */
export const grid = { hLineWidth: (i: number, n: Node) => (i === 0 || i === n.table.body.length ? 0 : 0.4), vLineWidth: () => 0, hLineColor: () => C.line,
  paddingLeft: () => 4, paddingRight: () => 4, paddingTop: () => 2, paddingBottom: () => 2 };
/** A list: a brand line under its header, hairlines between its rows. */
export const list = (headers: number) => ({ hLineWidth: (i: number) => (i === headers ? 1 : 0.4), hLineColor: (i: number) => (i === headers ? C.brand : C.line), vLineWidth: () => 0,
  paddingLeft: () => 5, paddingRight: () => 5, paddingTop: () => 2.5, paddingBottom: () => 2.5 });
/** A step's card: a frame, with a thick edge on the left in its stage's colour. */
export const card = (edge: string) => ({ hLineWidth: () => 0.6, hLineColor: () => '#cfc0b4', vLineWidth: (i: number, n: Node) => (i === 0 ? 4 : i === n.table.widths.length ? 0.6 : 0),
  vLineColor: (i: number) => (i === 0 ? edge : '#cfc0b4'), paddingLeft: () => 6, paddingRight: () => 6, paddingTop: () => 3, paddingBottom: () => 3 });
/** The rounds of a step, side by side. */
export const matrix = (edge: string) => ({ ...card(edge), vLineWidth: (i: number, n: Node) => (i === 0 ? 4 : i === n.table.widths.length ? 0.6 : 0.4), vLineColor: (i: number) => (i === 0 ? edge : '#d9ccc2'),
  hLineWidth: (i: number) => (i <= 2 ? 0.6 : 0.4), hLineColor: () => C.line, paddingTop: () => 2, paddingBottom: () => 2, paddingLeft: () => 4, paddingRight: () => 4 });

export const heading = (text: string, id: string): Content[] => [anchor(id), { text: runs(text), bold: true, fontSize: F.head, color: C.brand, margin: [0, 10, 0, 4] } as Content];
/** A section's table under its heading; the heading keeps with the first rows, the column names repeat on every page. */
export function section(title: string, id: string, widths: (number | string)[], head: string[], rows: TableCell[][], empty = 'None.', lead?: string): Content[] {
  const intro = lead ? [grey(lead, { fontSize: F.base, margin: [0, 0, 0, 4] })] : [];
  if (!rows.length) return [{ stack: [...heading(title, id), ...intro, { text: empty, italics: true, fontSize: 8 }], unbreakable: true } as Content];
  // The first rows stand with the heading (unbreakable); a short table stands whole.
  const of = (r: TableCell[][]) => ({ table: { headerRows: 1, dontBreakRows: true, widths, body: [head.map((h) => th(h)), ...r] }, layout: list(1) }) as Content;
  if (rows.length <= 8) return [{ stack: [...heading(title, id), ...intro, of(rows)], unbreakable: true } as Content];
  // A long one: the heading is the table's first header row, so it never stands alone at the foot of a page and every
  // further page says what the list is.
  // The place the contents and links lead to is in the first row below it: a repeated header would take the link to the last page.
  const [first, ...others] = rows; const start = [{ stack: [anchor(id), first![0]!] }, ...first!.slice(1)] as TableCell[];
  const band = [{ stack: [heading(title, id)[1]!, ...intro], colSpan: head.length, margin: [-4, 0, 0, 0] }, ...head.slice(1).map(() => '')] as TableCell[];
  const lines = list(2);
  return [{ table: { headerRows: 2, keepWithHeaderRows: 3, dontBreakRows: true, widths, body: [band, head.map((h) => th(h)), start, ...others] }, layout: { ...lines, hLineWidth: (n: number) => (n < 2 ? 0 : lines.hLineWidth(n)) } } as unknown as Content];
}
const TONE = { good: ['✓', C.pass, C.passTint], bad: ['!', C.red, C.failTint], wait: ['…', C.wait, '#fdf1dc'] } as const;
/** The batch in short (server/batch-summary.ts): a mark that says good, look at it, or still to come; the fact; links to what it names. */
export const summaryTable = (rows: readonly SummaryRow[]): Content[] => [{ stack: [...heading('Batch summary', 'summary'), { table: { widths: [14, 118, '*'], dontBreakRows: true, body: rows.map((r): TableCell[] => {
  const [mark, color, fill] = r.tone ? TONE[r.tone] : ['•', C.grey, undefined] as const;
  return [{ text: runs(mark), bold: true, color, alignment: 'center', fontSize: 9, ...(fill ? { fillColor: fill } : {}) } as TableCell, th(r.label),
    { stack: [{ text: [...runs(r.text).map((t) => ({ ...t, ...(r.tone === 'bad' ? { color: C.red, bold: true } : {}) })), ...(r.more?.length === 1 ? runs(`   ${r.more[0]!.text}`).map((t) => ({ ...t, linkToDestination: r.more![0]!.to, color: C.brand, bold: true })) : [])], fontSize: 9.5 } as unknown as Content, ...(r.more && r.more.length > 1 ? r.more : []).map((m) => linked(m.text, m.to, { margin: [0, 1, 0, 0] }))] } as TableCell];
}) }, layout: list(0) } as Content] } as Content];
/** Facts as label and value, `pairs` to a row. */
export function factGrid(facts: readonly [Content | string, Content | string][], pairs: number, labelWidth: number): Content {
  const cells = facts.map(([l, v]) => [typeof l === 'string' ? small(l, { color: C.grey }) : l, typeof v === 'string' ? small(v, { bold: true }) : v]);
  const body: unknown[][] = [];
  for (let i = 0; i < cells.length; i += pairs) {
    const row = cells.slice(i, i + pairs).flat() as unknown[];
    while (row.length < pairs * 2) row.push('');
    body.push(row);
  }
  return { table: { widths: Array.from({ length: pairs }, () => [labelWidth, '*']).flat(), body }, layout: grid } as Content;
}

/** Roughly how many lines a text takes in a column (to keep a short card whole on one page). */
export const linesIn = (text: string, width: number, size: number) => text.split('\n').reduce((n, l) => n + Math.max(1, Math.ceil((l.length * size * 0.53) / width)), 0);

// ---- The attached reports.
const safe = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Five to six round steps over a range. */
function ticks(lo: number, hi: number): number[] {
  const raw = (hi - lo) / 4 || 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-6; t += step) out.push(Number(t.toPrecision(8)));
  return out;
}
const MOST_POINTS = 600;
/** A line chart of one curve: its readings in brand orange, its limits as dashed lines, times in plant time. */
export function chartSvg(c: AnnexChart, w = 380, h = 170): string {
  const every = Math.ceil(c.points.length / MOST_POINTS);
  const pts = c.points.filter((_p, i) => i % every === 0 || i === c.points.length - 1).map((p) => ({ t: new Date(p.at).getTime(), v: p.value }));
  const all = [...pts.map((p) => p.v), ...(c.low === undefined ? [] : [c.low]), ...(c.high === undefined ? [] : [c.high])];
  const min = Math.min(...all), max = Math.max(...all), pad = (max - min) * 0.08 || Math.abs(max) * 0.05 || 1;
  const lo = min - pad, hi = max + pad, t0 = pts[0]!.t, t1 = pts.at(-1)!.t;
  const L = 42, R = 8, T = 8, B = 18;
  const x = (t: number) => L + (t1 === t0 ? 0.5 : (t - t0) / (t1 - t0)) * (w - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (h - T - B);
  const n = (v: number) => v.toFixed(1);
  const label = (tx: number, ty: number, s: string, a: string, fill = C.grey) => `<text x="${n(tx)}" y="${n(ty)}" font-family="Noto" font-size="7" fill="${fill}" text-anchor="${a}">${safe(s)}</text>`;
  const short = (t: number) => plant(new Date(t).toISOString()).replace(/ \d{4},/, ',').replace(' IST', '');
  const limit = (v: number | undefined, name: string) => (v === undefined ? '' : `<line x1="${L}" x2="${w - R}" y1="${n(y(v))}" y2="${n(y(v))}" stroke="${C.red}" stroke-width="0.9" stroke-dasharray="4 3"/>${label(w - R - 2, y(v) + (name === 'high' ? 8 : -3), `${name === 'high' ? 'Upper' : 'Lower'} limit ${v}`, 'end', C.red)}`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">`
    + `<rect x="${L}" y="${T}" width="${w - L - R}" height="${h - T - B}" fill="#ffffff" stroke="${C.line}" stroke-width="0.6"/>`
    + ticks(lo, hi).map((v) => `<line x1="${L}" x2="${w - R}" y1="${n(y(v))}" y2="${n(y(v))}" stroke="${C.line}" stroke-width="0.4"/>${label(L - 4, y(v) + 2.5, String(v), 'end')}`).join('')
    + [0, 0.5, 1].map((f) => label(x(t0 + f * (t1 - t0)), h - 6, short(t0 + f * (t1 - t0)), f === 0 ? 'start' : f === 1 ? 'end' : 'middle')).join('')
    + limit(c.low, 'low') + limit(c.high, 'high')
    + (pts.length === 1 ? `<circle cx="${n(x(pts[0]!.t))}" cy="${n(y(pts[0]!.v))}" r="2" fill="${C.orange}"/>` : `<polyline points="${pts.map((p) => `${n(x(p.t))},${n(y(p.v))}`).join(' ')}" fill="none" stroke="${C.orange}" stroke-width="1.1"/>`)
    + '</svg>';
}
function annexTable(t: AnnexTable): Content {
  const title = t.title ? [small(t.title, { bold: true, fontSize: 9, margin: [0, 8, 0, 3] })] : [{ text: '', margin: [0, 4, 0, 0] } as Content];
  if (!t.rows.length) return { stack: [...title, { text: t.empty ?? 'None.', italics: true, fontSize: 8 }] } as Content;
  const rows = t.rows.map((r) => t.head.map((_h, i) => small(r.cells[i] ?? '', { ...(r.verdict === 'fail' ? { fillColor: C.failTint } : {}),
    ...(r.verdict && i === t.head.length - 1 ? { bold: true, color: r.verdict === 'pass' ? C.pass : C.red } : {}) })));
  // A short table stays on one page with its title.
  return { unbreakable: rows.length <= 10, stack: [...title, { table: { headerRows: 1, dontBreakRows: true, widths: t.widths ?? t.head.map(() => '*'), body: [t.head.map((h) => th(h)), ...rows] }, layout: list(1) }] } as Content;
}
export const annexName = (a: Annex) => [a.title, a.reference].filter(Boolean).join(' ');
/** One attached report on its own page: what it is, where it was read from and when, the steps that rest on it. */
export function annexPage(a: Annex, n: number, total: number, stepLink: (id: string) => Content, stepNumbers: (ids: readonly string[]) => Content): Content[] {
  const verdict = a.problem ? pill('Not available', C.failTint, { color: C.red }) : a.verdict === 'pass' ? pill('Pass', C.passTint, { color: C.pass }) : a.verdict === 'fail' ? pill('Fail', C.failTint, { color: C.red }) : pill('For information', C.neutral, { color: C.ink });
  const charts = a.charts?.filter((c) => c.points.length) ?? [];
  const chart = (c: AnnexChart): Content => ({ stack: [small(`${c.title}${c.unit ? ` (${c.unit})` : ''}`, { bold: true, margin: [0, 8, 0, 2] }), { svg: chartSvg(c), width: 380, font: 'Noto' }], unbreakable: true }) as unknown as Content;
  const pairs: Content[] = [];
  for (let i = 0; i < charts.length; i += 2) pairs.push({ table: { widths: ['*', '*'], body: [[chart(charts[i]!), charts[i + 1] ? chart(charts[i + 1]!) : '']], dontBreakRows: true }, layout: bare } as Content);
  return [
    { ...(anchor(a.id) as object), pageBreak: 'before' } as Content,
    { table: { widths: [70, '*', 90], body: [[{ text: `ANNEX ${n} of ${total}`, color: '#ffffff', fillColor: C.brand, bold: true, fontSize: 8, margin: [0, 4, 0, 4] },
      { text: runs(annexName(a)), color: '#ffffff', fillColor: C.brand, bold: true, fontSize: 12, margin: [0, 1, 0, 2] }, { ...(verdict as object), margin: [0, 4, 0, 4] }]] }, layout: { ...flat, paddingLeft: () => 6, paddingRight: () => 6, paddingTop: () => 2, paddingBottom: () => 2 } } as Content,
    { margin: [0, 5, 0, 5], columns: [
      { width: '*', stack: [small(`Read from ${a.source}, ${plant(a.asOf)}`, { color: C.grey }),
        ...(a.url ? [{ text: [{ text: 'Open the original in its own system: ', color: C.grey }, { text: a.url, link: a.url, color: C.brand, decoration: 'underline' }], fontSize: F.base } as Content] : [])] },
      { width: '*', stack: !a.steps.length ? [] : a.steps.length <= 6 ? [small('Used by step (go back):', { color: C.grey }), ...a.steps.map(stepLink)]
        // Many steps: their numbers on a line or two, each still a link, so the report itself starts on this page.
        : [small('Used by steps (go back):', { color: C.grey }), stepNumbers(a.steps)] },
    ] } as Content,
    ...(a.problem ? [small(a.problem, { color: C.red, bold: true, fontSize: 9, margin: [0, 2, 0, 6] })] : []),
    ...(a.facts.length ? [factGrid(a.facts, 2, 110)] : []),
    ...a.tables.map(annexTable),
    ...pairs,
  ];
}
