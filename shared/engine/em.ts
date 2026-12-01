/**
 * Environmental monitoring from Medhanta LIMS (owner rule 19 Nov 2026: the product that owns a job keeps it; a linked
 * one reads it; duplicates review item 10). LIMS owns the EM results (report.em_v1). While LIMS answers, QC approval of
 * an aseptic batch shows the EM samples of the rooms the batch's aseptic stages used, over the time those stages ran,
 * read-only; QC signs that it reviewed them. Not linked (or down): the EM review is typed as before.
 * Which samples are the batch's: a sample LIMS names with a batch number belongs to that batch only; one without a
 * batch number belongs to the batch when it was taken in one of its aseptic rooms within the aseptic window (at its
 * sampling time when LIMS gives one, else on one of the window's plant days).
 * Approval waits while a sample is not decided in LIMS, or an action excursion (an action level, or an excursion LIMS
 * opened without an alert level) has no deviation number there. An alert is a trend watch in LIMS with no investigation
 * and no deviation number (TI260016 demo, 19 Nov 2026): it is listed, it does not hold approval.
 */
import type { MasterDoc } from '../master/schema.js';
import type { StepEvent } from './state.js';

/** A row of LIMS em_v1 as read (sampledAt and batchNumber appended later: null from an older LIMS). */
export interface EmRow {
  sampleNumber: string; pointCode: string | null; pointName: string | null; roomCode: string | null; grade: string | null; kind: string | null;
  takenOn: string | null; sampledAt: string | null; batchNumber: string | null; value: string | null; unit: string | null; limitText: string | null;
  level: string | null; excursionStatus: string | null; deviationNumber: string | null; decision: string | null;
}
/**
 * The batch's aseptic rooms and the time its aseptic stages ran (null: not started). `grades`: master data's grade of
 * each room (loop round 2, 1 Dec 2026), when read.
 */
export interface EmWindow { rooms: string[]; from: string | null; to: string | null; filling?: boolean; grades?: Record<string, string | null>; used?: string[] }

/** Blocks that fill the product into its containers (a terminally sterilised product's EM window, below). */
export const FILLING_BLOCKS = ['fill', 'fill-suspension', 'powder-fill', 'ffs-run'];
/**
 * The rooms the aseptic stages recorded (a machine's room, or the room itself) and their first start to last event.
 * Loop round 1 (30 Nov 2026, TI260026): a terminally sterilised product has no aseptic stage; QLIMS monitors the room it
 * is filled in (grade C, or B), so the window is its filling stages' (a stage with a filling step), read as for an
 * aseptic batch (`filling: true`; server/pull.ts batchEm types the review only when QLIMS has no sample of them).
 */
/** The rooms a step event recorded (a machine's room, or the room itself). */
const roomsOf = (e: StepEvent): string[] => Object.values((e.payload as { values?: Record<string, unknown> }).values ?? {}).flatMap((v) => {
  const room = v && typeof v === 'object' && !Array.isArray(v) && 'itemId' in v ? (v as { room?: unknown }).room : undefined;
  return typeof room === 'string' && room ? [room] : [];
});
/** Every room the batch used, in any stage (loop round 5: an EM sample QLIMS books to the batch counts only in one of them). */
export const batchRooms = (events: readonly StepEvent[]): string[] => [...new Set(events.flatMap(roomsOf))].sort();

export function emWindow(doc: MasterDoc, events: readonly StepEvent[], now: Date): EmWindow {
  const asepticStages = doc.stages.flatMap((s, i) => (s.aseptic ? [i] : []));
  const filling = !asepticStages.length;
  const aseptic = new Set(filling ? doc.stages.flatMap((s, i) => (s.steps.some((t) => FILLING_BLOCKS.includes(t.block.id)) ? [i] : [])) : asepticStages);
  const mine = events.filter((e) => aseptic.has(e.stage));
  const rooms = new Set(mine.flatMap(roomsOf));
  const started = mine.filter((e) => e.kind === 'started').map((e) => e.at.getTime());
  const fill = filling && aseptic.size ? { filling: true } : {};
  if (!started.length) return { rooms: [...rooms].sort(), from: null, to: null, ...fill };
  // At QC approval the record is complete: the window ends with the aseptic stages' last event (still running: now).
  const last = mine.some((e) => e.kind === 'done') ? Math.max(...mine.map((e) => e.at.getTime())) : now.getTime();
  return { rooms: [...rooms].sort(), from: new Date(Math.min(...started)).toISOString(), to: new Date(last).toISOString(), ...fill };
}

const day = (iso: string, tz: string) => new Date(iso).toLocaleDateString('en-CA', { timeZone: tz });
const same = (a: string | null | undefined, b: string) => (a ?? '').trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Whether an em_v1 row is one of this batch's EM samples. Loop round 5 (1 Dec 2026, TI260034: samples of RM-207 and
 * RM-208 were booked to a batch that never used them and listed in its release decision): a sample QLIMS books to the
 * batch counts only when it is of a room the batch used (`used`, every stage; the window's rooms when not given).
 */
export function emOfBatch(r: EmRow, batchNo: string, w: EmWindow, tz: string): boolean {
  if (r.batchNumber) return same(r.batchNumber, batchNo) && (!r.roomCode || [...w.rooms, ...(w.used ?? [])].some((x) => same(r.roomCode, x)));
  if (!w.from || !w.to || !w.rooms.some((x) => same(r.roomCode, x))) return false;
  if (r.sampledAt) { const t = new Date(r.sampledAt).getTime(); return t >= new Date(w.from).getTime() && t <= new Date(w.to).getTime(); }
  return !!r.takenOn && r.takenOn >= day(w.from, tz) && r.takenOn <= day(w.to, tz);
}

const where = (r: EmRow) => [r.pointName ?? r.pointCode, r.roomCode].filter(Boolean).join(', ');
const excursion = (r: EmRow) => r.level === 'ACTION' || r.level === 'ALERT' || (!!r.excursionStatus && r.excursionStatus !== 'NONE');
/** An excursion LIMS investigates (a deviation number): any but an alert. */
const needsDeviation = (r: EmRow) => excursion(r) && r.level !== 'ALERT';

/** A room's grade as master data or QLIMS gives it ("B", "Grade B"): the letter, upper case; null when none is known. */
const gradeOf = (room: string, rows: readonly EmRow[], w: EmWindow): string | null => {
  const g = w.grades?.[room] ?? rows.find((r) => same(r.roomCode, room) && r.grade)?.grade ?? null;
  const m = g ? /^(?:grade\s*)?([A-D])\b/i.exec(g.trim()) : null;
  return m ? m[1]!.toUpperCase() : null;
};
/** The rooms of the window of grade A or B (master data's grade). */
export const cleanRooms = (w: EmWindow, rows: readonly EmRow[] = []): string[] => w.rooms.filter((x) => { const g = gradeOf(x, rows, w); return g === 'A' || g === 'B'; });
/**
 * Whether QC types the EM review although QLIMS answers: a terminally sterilised batch whose filling rooms have no EM
 * sample in its window, and none of them is grade A or B (loop round 5).
 */
export const emTyped = (rows: readonly EmRow[], w: EmWindow): boolean => !!w.filling && !rows.length && !cleanRooms(w).length;
/** The rooms of the window with no EM sample of the batch. */
const unsampled = (rows: readonly EmRow[], w: EmWindow) => w.rooms.filter((x) => !rows.some((r) => same(r.roomCode, x)));

/**
 * Why QC approval waits on the batch's EM in LIMS, in plain words (none: it may be signed). Loop round 2 (1 Dec 2026,
 * TI260027: RM-209, the grade B lyophiliser loading room, had no EM sample and approval passed on the samples of the
 * other rooms): every grade A or B room the batch used must have EM samples in its window.
 */
export function emProblems(rows: readonly EmRow[], w: EmWindow): string[] {
  // Loop round 5 (1 Dec 2026, TI260033: grade B ampoule filling room RM-218 had no QLIMS EM point, and QC approval of the
  // terminally sterilised batch took a typed EM review): a filling room of grade A or B is monitored in QLIMS, so approval
  // waits for its samples; the review is typed only when every filling room is grade C or D (emTyped).
  if (!rows.length && w.filling) return cleanRooms(w).map((room) => `QLIMS has no EM sample of ${room} (grade ${gradeOf(room, rows, w)}) for this batch: a grade A or B room the batch used is monitored in QLIMS, so QC approval waits for its samples (add the room's EM point to the EM plan in QLIMS if it is missing). A typed EM review is only for grade C or D rooms.`);
  if (!rows.length) return [`QLIMS has no EM samples of ${w.rooms.join(', ') || (w.filling ? 'the filling rooms' : 'the aseptic rooms')} for this batch yet: QC approval waits for them.`];
  const out: string[] = [];
  for (const room of unsampled(rows, w)) {
    const g = gradeOf(room, rows, w);
    if (g === 'A' || g === 'B') out.push(`QLIMS has no EM sample of ${room} (grade ${g}) for this batch: the batch used the room, so QC approval waits for its samples (add the room to the EM plan in QLIMS if it is missing).`);
  }
  for (const r of rows) {
    if (!r.decision) out.push(`EM sample ${r.sampleNumber} (${where(r)}) is not decided in QLIMS yet.`);
    else if (needsDeviation(r) && !r.deviationNumber) out.push(`EM sample ${r.sampleNumber} (${where(r)}): the ${r.level ? `${r.level.toLowerCase()} ` : ''}excursion has no deviation number in QLIMS.`);
  }
  return out;
}

/**
 * The EM QC reviewed, in words, for the record and the PDF: the rooms the samples are of, and (loop round 2) the rooms
 * the batch used that have none, so the record never says a room was covered when it was not.
 */
export function emText(rows: readonly EmRow[], w: EmWindow): string {
  const ex = rows.filter(excursion);
  const none = unsampled(rows, w);
  const of = w.rooms.filter((x) => !none.includes(x));
  const extra = [...new Set(rows.map((r) => r.roomCode ?? '').filter((x) => x && !w.rooms.some((y) => same(x, y))))];
  return `EM from QLIMS: ${rows.length} sample${rows.length === 1 ? '' : 's'} of ${[...of, ...extra].join(', ') || 'no room'}; `
    + (none.length ? `no sample of ${none.map((x) => { const g = gradeOf(x, rows, w); return g ? `${x} (grade ${g})` : x; }).join(', ')}; ` : '')
    + (ex.length ? `${ex.length} excursion${ex.length === 1 ? '' : 's'}: ${ex.map((r) => `${r.sampleNumber} ${(r.level ?? '').toLowerCase()} ${r.value ?? ''}${r.unit ? ` ${r.unit}` : ''}${r.deviationNumber ? ` (${r.deviationNumber})` : ''}`).join(', ')}` : 'no excursion');
}

/**
 * Loop round 3 (TI260029, a terminally sterilised batch filled in grade C room RM-219 only): QLIMS answers but has no
 * EM sample of the batch's filling rooms in its window, so QC types the EM review. Said on the release screen and kept
 * with the approval, so the record says why the review was typed.
 */
export function emNoneText(w: EmWindow): string {
  const rooms = w.rooms.map((x) => { const g = gradeOf(x, [], w); return g ? `${x} (grade ${g})` : x; }).join(', ') || 'the filling rooms';
  return `QLIMS has no EM sample of ${rooms} for this batch`;
}
