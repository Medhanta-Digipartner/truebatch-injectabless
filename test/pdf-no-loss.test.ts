import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { render } from '../server/pdf.js';

// 21 Dec 2026: pdfmake dropped an unbreakable block taller than a page, without a word; the stage band and the first
// step of most stages were missing from batch records. render() lays such a block out again, allowed to run over.
const targets = async (pdf: Buffer) => {
  const d = await PDFDocument.load(pdf); const names: string[] = [];
  const walk = (n: PDFDict) => { const k = n.lookupMaybe(PDFName.of('Kids'), PDFArray); for (let i = 0; i < (k?.size() ?? 0); i++) walk(k!.lookup(i, PDFDict)); const a = n.lookupMaybe(PDFName.of('Names'), PDFArray); for (let i = 0; i < (a?.size() ?? 0); i += 2) names.push(String(a!.lookup(i)).replace(/[()]/g, '')); };
  const t = d.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict); if (t) walk(t);
  return { names, pages: d.getPageCount() };
};
const rows = (n: number) => ({ table: { widths: ['*'], body: Array.from({ length: n }, (_, i) => [`row ${i}`]) } });

describe('no content is lost from a PDF', () => {
  it('an unbreakable block taller than a page is printed, running over pages', async () => {
    const out = await render({ defaultStyle: { font: 'Noto' }, content: [{ text: 'before', id: 'before' }, { stack: [{ text: 'the block', id: 'tall' }, rows(80)], unbreakable: true }, { text: 'after', id: 'after' }] } as never);
    const { names, pages } = await targets(out);
    expect(names).toEqual(expect.arrayContaining(['before', 'tall', 'after']));
    expect(pages).toBeGreaterThan(1);
  });
  it('a short unbreakable block still keeps together on the next page', async () => {
    const filler = Array.from({ length: 45 }, (_, i) => ({ text: `line ${i}` }));
    const out = await render({ defaultStyle: { font: 'Noto' }, content: [...filler, { stack: [{ text: 'kept', id: 'kept' }, rows(8)], unbreakable: true }] } as never);
    expect((await targets(out)).names).toContain('kept');
  });
});
