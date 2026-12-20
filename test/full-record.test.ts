import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import type { Content } from 'pdfmake/interfaces.js';
import { describe, expect, it } from 'vitest';
import { completeRecord } from '../server/full-record.js';
import { pageFrame, render } from '../server/pdf.js';

// TI-P10: one file with one index: every line and every link inside the records opens the right page.
const N = PDFName.of;
const record = async (name: string, sections: [string, string, number][]) => ({
  contents: sections.map(([title, id]) => ({ title, id })),
  pdf: await render(pageFrame(name, 'QA', [{ text: 'Contents' }, ...sections.map(([t, id]): Content => ({ text: t, linkToDestination: id })), ...sections.flatMap(([t, id, pages]): Content[] =>
    Array.from({ length: pages }, (_, i) => ({ text: `${t} ${i}`, pageBreak: 'before', ...(i ? {} : { id }) }) as Content))])),
});
/** The pages (from 1) the links of a page open. */
const opens = (doc: PDFDocument, page: number) => {
  const refs = doc.getPages().map((p) => p.ref.toString());
  const a = doc.getPage(page - 1).node.lookupMaybe(N('Annots'), PDFArray);
  return a ? a.asArray().map((_, i) => refs.indexOf((a.lookup(i, PDFDict).lookup(N('Dest'), PDFArray)).get(0).toString()) + 1) : [];
};
const base = { title: 'Complete packing and batch record TIP260001', product: 'PK-001 Example', status: 'Released', by: 'QA' };

describe('the complete record', () => {
  it('an index, the packing record, then the batch record, with every link on its page', async () => {
    const a = await record('A', [['Stage 1', 's1', 2], ['Annex 1: Release', 'x1', 1]]);
    const b = await record('B', [['Stage 1', 's1', 1], ['Stage 2', 's2', 3]]);
    const doc = await PDFDocument.load(await completeRecord({ ...base, parts: [{ name: 'Packing record', no: 'TIP260001', ...a }, { name: 'Batch record', no: 'TI260001', ...b, madeAt: new Date() }] }));
    expect(doc.getPageCount()).toBe(1 + 4 + 5);
    // Each index line is linked by its title and its number: part A, its summary, stage 1 and annex; part B and its own.
    expect([...new Set(opens(doc, 1))].sort((x, y) => x - y)).toEqual([2, 3, 5, 6, 7, 8]);
    expect([...new Set(opens(doc, 2))]).toEqual([3, 5]);
    expect([...new Set(opens(doc, 6))]).toEqual([7, 8]); // the same id in both records: each opens its own
    const marks = doc.catalog.lookup(N('Outlines'), PDFDict);
    expect(marks.lookup(N('Count'))!.toString()).toBe('3');
  });

  it('an index of more than one page still names the right pages', async () => {
    const many = Array.from({ length: 90 }, (_, i): [string, string, number] => [`Section ${i}`, `s${i}`, 1]);
    const a = await record('A', many);
    const doc = await PDFDocument.load(await completeRecord({ ...base, parts: [{ name: 'Packing record', no: 'TIP260001', ...a }] }));
    const index = doc.getPageCount() - (await PDFDocument.load(a.pdf)).getPageCount();
    expect(index).toBeGreaterThan(1);
    const all = Array.from({ length: index }, (_, i) => opens(doc, i + 1)).flat();
    expect(Math.max(...all)).toBe(doc.getPageCount());
    expect(Math.min(...all)).toBe(index + 1);
  });

  it('a batch record that could not be read is said in the index', async () => {
    const a = await record('A', [['Stage 1', 's1', 1]]);
    const doc = await PDFDocument.load(await completeRecord({ ...base, parts: [{ name: 'Packing record', no: 'TIP260001', ...a }, { name: 'Batch record', no: 'TI260001', contents: [], problem: 'Not attached: no copy yet.' }] }));
    expect(doc.getPageCount()).toBe(3);
  });
});
