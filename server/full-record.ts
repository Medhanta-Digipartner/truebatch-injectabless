import { PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, StandardFonts, rgb, type PDFObject, type PDFPage, type PDFRef } from 'pdf-lib';
import type { Content, TableCell } from 'pdfmake/interfaces.js';
import type { RecordSection } from './batch-record.js';
import { pageFrame, plant, render, runs } from './pdf.js';
import { C, factGrid, grid } from './record-layout.js';

// One file from several records (client review, 20 Dec 2026): an index with the page of every section, then each record as
// its app made it. Every link inside the records still works, every page carries its number in the whole file, and the
// sections are the bookmarks of the PDF reader.

export interface RecordPart { name: string; no: string; contents: RecordSection[]; pdf?: Uint8Array; madeAt?: Date; problem?: string }
export interface CompleteRecord { title: string; product: string; status: string; by: string; demo?: boolean; parts: RecordPart[] }

const N = PDFName.of;
const INDEX = 'https://index.invalid/'; // how the index names a page until the file is joined
const textOf = (v: PDFObject | undefined) => (v instanceof PDFString || v instanceof PDFHexString || v instanceof PDFName ? v.decodeText() : null);
const annotations = (p: PDFPage): PDFDict[] => { const a = p.node.lookupMaybe(N('Annots'), PDFArray); return a ? a.asArray().map((_, i) => a.lookup(i, PDFDict)) : []; };

interface Place { page: number; top: number | null }
/** The named places of a document (pdfmake's ids): the page, from 0, and the height on it. */
function places(doc: PDFDocument): Map<string, Place> {
  const out = new Map<string, Place>();
  const pages = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));
  const walk = (n: PDFDict) => {
    const kids = n.lookupMaybe(N('Kids'), PDFArray);
    for (let i = 0; i < (kids?.size() ?? 0); i++) walk(kids!.lookup(i, PDFDict));
    const names = n.lookupMaybe(N('Names'), PDFArray);
    for (let i = 0; i + 1 < (names?.size() ?? 0); i += 2) {
      const v = names!.lookup(i + 1);
      const at = v instanceof PDFDict ? v.lookup(N('D')) : v;
      const page = at instanceof PDFArray ? pages.get(at.get(0).toString()) : undefined;
      const name = textOf(names!.lookup(i));
      if (name === null || page === undefined) continue;
      const top = (at as PDFArray).size() > 3 ? (at as PDFArray).lookup(3) : undefined;
      out.set(name, { page, top: top instanceof PDFNumber ? top.asNumber() : null });
    }
  };
  const root = doc.catalog.lookupMaybe(N('Names'), PDFDict)?.lookupMaybe(N('Dests'), PDFDict);
  if (root) walk(root);
  return out;
}

const letter = (i: number) => String.fromCharCode(65 + i);
interface Laid { part: RecordPart; doc: PDFDocument | null; at: Map<string, Place>; sections: { title: string; page: number }[]; pages: number }

function indexDoc(r: CompleteRecord, laid: readonly Laid[], own: number, now: Date) {
  let first = own;
  const total = own + laid.reduce((n, x) => n + x.pages, 0);
  const cells = laid.map((x, i) => {
    const start = first;
    first += x.pages;
    const line = (title: string, page: number, extra: object = {}): TableCell[] => [{ text: runs(title), link: `${INDEX}${page}`, fontSize: 8, color: title.startsWith('Annex ') ? C.brand : C.ink, ...extra } as TableCell,
      { text: String(page + 1), link: `${INDEX}${page}`, fontSize: 8, bold: true, alignment: 'right', ...extra } as TableCell];
    const head = { bold: true, fontSize: 10, color: '#ffffff', fillColor: C.brand };
    const title = `Part ${letter(i)}: ${x.part.name} ${x.part.no}`;
    return { table: { widths: ['*', 28], headerRows: 1, body: [x.pages ? line(title, start, head) : [{ text: runs(title), ...head, colSpan: 2 } as TableCell, ''],
      ...(x.part.problem ? [[{ text: runs(x.part.problem), colSpan: 2, fontSize: 8, bold: true, color: C.red } as TableCell, '']] : [line('Summary and contents', start), ...x.sections.map((s) => line(s.title, start + s.page))])] }, layout: grid } as Content;
  });
  const content: Content[] = [
    { table: { widths: ['*'], body: [[{ text: runs(r.title), bold: true, fontSize: 16, color: '#ffffff', fillColor: C.brand, margin: [6, 5, 6, 5] }]] }, layout: 'noBorders' },
    { margin: [0, 6, 0, 8], ...(factGrid([['Product', r.product], ['Status of the packing batch', r.status],
      ...laid.map((x): [string, string] => [`Part ${letter(laid.indexOf(x))}`, x.pages ? `${x.part.name} ${x.part.no}: ${x.pages} pages${x.part.madeAt ? `, copy made ${plant(x.part.madeAt)}` : ''}` : `${x.part.name} ${x.part.no}: not attached`]),
      ['Pages in this file', String(total)]], 2, 130) as object) } as Content,
    { columns: cells, columnGap: 16 },
    { text: 'Click a line to open its page. The page numbers are those of the whole file, at the top right of every page.', fontSize: 7, color: C.grey, margin: [0, 8, 0, 0] },
  ];
  return pageFrame(`${r.title} · index`, r.by, content, now, r.demo);
}

export async function completeRecord(r: CompleteRecord, now = new Date()): Promise<Uint8Array> {
  const laid: Laid[] = [];
  for (const part of r.parts) {
    const doc = part.pdf ? await PDFDocument.load(part.pdf) : null;
    const at = doc ? places(doc) : new Map<string, Place>();
    laid.push({ part, doc, at, pages: doc?.getPageCount() ?? 0, sections: part.contents.flatMap((s) => { const p = at.get(s.id); return p ? [{ title: s.title, page: p.page }] : []; }) });
  }
  // The index names pages after itself, so it is laid out again when it takes more than one page.
  let own = 1;
  let index = await PDFDocument.load(await render(indexDoc(r, laid, own, now)));
  while (index.getPageCount() !== own) { own = index.getPageCount(); index = await PDFDocument.load(await render(indexDoc(r, laid, own, now))); }

  const out = await PDFDocument.create();
  const links: { page: number; nth: number; to: Place }[] = [];
  let base = 0;
  for (const { doc, at } of [{ doc: index, at: places(index) }, ...laid]) {
    if (!doc) continue;
    const before = base;
    const wanted = doc.getPages().map((p) => annotations(p).map((a): Place | null => {
      const action = a.lookupMaybe(N('A'), PDFDict);
      const uri = textOf(action?.lookup(N('URI')));
      if (uri?.startsWith(INDEX)) return { page: Number(uri.slice(INDEX.length)), top: null };
      const to = at.get(textOf(a.lookup(N('Dest')) ?? action?.lookup(N('D'))) ?? '');
      return to ? { page: to.page + before, top: to.top } : null;
    }));
    for (const [i, p] of (await out.copyPages(doc, doc.getPageIndices())).entries()) {
      out.addPage(p);
      wanted[i]!.forEach((to, nth) => { if (to) links.push({ page: before + i, nth, to }); });
    }
    base += doc.getPageCount();
  }
  const pages = out.getPages();
  const cx = out.context;
  for (const { page, nth, to } of links) {
    const a = annotations(pages[page]!)[nth]!;
    a.delete(N('A'));
    a.set(N('Dest'), cx.obj([pages[to.page]!.ref, N('XYZ'), null, to.top ?? pages[to.page]!.getHeight(), null]));
  }

  // The page's number in the whole file, at the top right.
  const bold = await out.embedFont(StandardFonts.HelveticaBold);
  let from = 0;
  for (const [label, n] of [['Index', own], ...laid.map((x, i) => [`Part ${letter(i)}: ${x.part.name.toLowerCase()}`, x.pages])] as [string, number][]) {
    for (let i = from; i < from + n; i++) {
      const text = `${label} - page ${i + 1} of ${pages.length} of the complete record`;
      pages[i]!.drawText(text, { x: pages[i]!.getWidth() - 28 - bold.widthOfTextAtSize(text, 7), y: pages[i]!.getHeight() - 12, size: 7, font: bold, color: rgb(0.54, 0.14, 0.035) });
    }
    from += n;
  }

  // The bookmarks: each part, and its sections under it.
  type Mark = { ref: PDFRef; dict: PDFDict };
  const chain = (parent: PDFDict, marks: Mark[]) => {
    if (!marks.length) return;
    parent.set(N('First'), marks[0]!.ref); parent.set(N('Last'), marks.at(-1)!.ref); parent.set(N('Count'), PDFNumber.of(marks.length));
    marks.forEach((m, i) => { if (i) m.dict.set(N('Prev'), marks[i - 1]!.ref); if (marks[i + 1]) m.dict.set(N('Next'), marks[i + 1]!.ref); });
  };
  const mark = (title: string, page: number, parent: PDFRef, under: { title: string; page: number }[] = []): Mark => {
    const ref = cx.nextRef();
    const dict = cx.obj({ Title: PDFHexString.fromText(title), Parent: parent, Dest: [pages[page]!.ref, 'Fit'] }) as PDFDict;
    chain(dict, under.map((u) => mark(u.title, u.page, ref)));
    cx.assign(ref, dict);
    return { ref, dict };
  };
  const root = cx.nextRef();
  const outlines = cx.obj({ Type: 'Outlines' }) as PDFDict;
  const marks = [mark('Index', 0, root)];
  from = own;
  laid.forEach((x, i) => { if (x.pages) { const start = from; marks.push(mark(`Part ${letter(i)}: ${x.part.name} ${x.part.no}`, start, root, x.sections.map((s) => ({ title: s.title, page: start + s.page })))); } from += x.pages; });
  chain(outlines, marks);
  cx.assign(root, outlines);
  out.catalog.set(N('Outlines'), root);
  out.catalog.set(N('PageMode'), N('UseOutlines'));
  out.setTitle(r.title);
  out.setCreationDate(now);
  return out.save();
}
