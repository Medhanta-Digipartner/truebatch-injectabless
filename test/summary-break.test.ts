import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import type { Content } from 'pdfmake/interfaces.js';
import { GLANCE_BREAK, summaryBreak } from '../server/batch-record.js';
import { render } from '../server/pdf.js';
import { summaryTable } from '../server/record-layout.js';

// 24 Dec 2026: a packing record's summary ran over by one row, and the glance after it began a new page, so page 3 held
// only the "Decision" line. The glance now starts a new page only when the summary ended on its first page.
const pageOf = async (pdf: Buffer) => {
  const d = await PDFDocument.load(pdf); const out = new Map<string, number>();
  const pages = new Map(d.getPages().map((p, i) => [p.ref.toString(), i]));
  const walk = (n: PDFDict) => {
    const k = n.lookupMaybe(PDFName.of('Kids'), PDFArray); for (let i = 0; i < (k?.size() ?? 0); i++) walk(k!.lookup(i, PDFDict));
    const a = n.lookupMaybe(PDFName.of('Names'), PDFArray);
    for (let i = 0; i + 1 < (a?.size() ?? 0); i += 2) { const at = a!.lookup(i + 1); const arr = at instanceof PDFDict ? at.lookup(PDFName.of('D')) : at; out.set(String(a!.lookup(i)).replace(/[()]/g, ''), pages.get((arr as PDFArray).get(0).toString())!); }
  };
  const t = d.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict); if (t) walk(t);
  return { at: out, pages: d.getPageCount() };
};
const rows = Array.from({ length: 10 }, (_, i) => ({ label: `Row ${i}`, text: `summary line ${i}`, tone: 'good' as const }));
const doc = (fillerLines: number) => ({ ...summaryBreak(), defaultStyle: { font: 'Noto' }, content: [
  ...Array.from({ length: fillerLines }, (_, i) => ({ text: `header line ${i}` })),
  ...summaryTable([...rows, { label: 'Decision', text: 'QA released', tone: 'good' }]),
  { text: ' ', fontSize: 1, id: GLANCE_BREAK }, { text: 'Batch at a glance', id: 'at-a-glance' },
] as Content[] }) as never;

describe('the page after the batch summary', () => {
  it('a summary that fits its page: the glance starts on the next page', async () => {
    const { at } = await pageOf(await render(doc(5)));
    expect(at.get('summary')).toBe(0);
    expect(at.get('at-a-glance')).toBe(1);
  });
  it('a summary that runs over: the glance follows its last rows, no page holds only the tail', async () => {
    const { at, pages } = await pageOf(await render(doc(44)));
    expect(at.get('summary')).toBe(0);
    expect(at.get('at-a-glance')).toBe(1);
    expect(pages).toBe(2);
  });
});
