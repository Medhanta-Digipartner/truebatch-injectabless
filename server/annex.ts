// The reports attached to a batch record (owner, 19 Dec 2026): what the other products know of this batch, read live
// through their report views when the copy is made and printed as annexes of the same PDF. Every step that rests on a
// report links to its annex, and the annex links back and to the report in its own product. Nothing is copied into
// TrueBatch: an annex says where it was read from and when.

/** One curve of machine data: readings in time order, with the limits they are judged against. */
export interface AnnexChart { title: string; unit: string; points: { at: string; value: number }[]; low?: number; high?: number }
/** verdict colours the row: pass green, fail red, none plain. */
export interface AnnexRow { cells: string[]; verdict?: 'pass' | 'fail' }
export interface AnnexTable { title?: string; head: string[]; /** pdfmake column widths; none: equal. */ widths?: (number | string)[]; rows: AnnexRow[]; empty?: string }
export type AnnexKind = 'dispensing' | 'equipment' | 'equipment-log' | 'in-process' | 'environment' | 'machine' | 'release' | 'filled-units' | 'materials' | 'deviation';
export interface Annex {
  /** A stable id, used as the link destination inside the PDF ("annex-in-process-IPR2600061"). */
  id: string;
  kind: AnnexKind;
  title: string;
  /** The report's own number (a CoA, an in-process report), when it has one. */
  reference?: string;
  /** The product it was read from, as people know it ("QLIMS", "LEAD", "MMS", "Historian"). */
  source: string;
  /** Opens the report in its own product (sign-in needed); none when that product has no page for it. */
  url?: string;
  /** When its data was read (ISO). */
  asOf: string;
  facts: [string, string][];
  tables: AnnexTable[];
  charts?: AnnexChart[];
  /** The step instances (StepView ids, "0.1.4.1") that rest on it. */
  steps: string[];
  verdict?: 'pass' | 'fail';
  /** Said in red: the product did not answer, or has nothing for this batch. */
  problem?: string;
}
