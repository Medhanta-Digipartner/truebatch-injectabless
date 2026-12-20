import type { TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { openSteps, scan } from '../shared/engine/index.js';
import { roomRefusal } from '../shared/engine/picks.js';
import type { MasterRoom } from './master.js';
import type { LoadedBatch } from './routes/batches.js';

// The labels scanned at the line (client review, 19 Dec 2026): the batch, and each room its stages allow. The code stands
// under its picture in words too, so it can be typed when a scanner is off. Packing (20 Dec 2026): also the filled units and
// each lot of packing material issued.
export function batchLabelsDoc(l: LoadedBatch, rooms: readonly MasterRoom[]): TDocumentDefinitions {
  const h = l.doc.header;
  const label = (top: string, big: string, small: string, code: string, last: boolean) => ({
    stack: [{ table: { widths: ['*'], body: [[{ text: top, bold: true, fontSize: 12, color: '#fff', fillColor: '#B8300C', margin: [6, 3, 6, 3] }]] }, layout: 'noBorders', margin: [0, 0, 0, 10] },
      { columns: [{ width: '*', stack: [{ text: big, bold: true, fontSize: 22 }, { text: small, fontSize: 11, margin: [0, 4, 0, 0] }, { text: code, fontSize: 8, color: '#555', margin: [0, 12, 0, 0] }] }, { width: 130, qr: code, fit: 126, eccLevel: 'M' }], columnGap: 10 }],
    ...(last ? {} : { pageBreak: 'after' }),
  });
  const list = rooms.filter((r) => r.active && l.doc.stages.some((s) => s.roomTypes.length > 0 && !roomRefusal(s, r)));
  type Label = [top: string, big: string, small: string, code: string];
  const all: Label[] = [['BATCH AT THIS LINE', l.batch.batchNo, `${h.productCode} ${h.productName}`, scan.batchCode({ batchNo: l.batch.batchNo, product: h.productCode })], ...packLabels(l),
    ...list.map((r): Label => ['ROOM / LINE', r.code, r.name, scan.roomCode(r.code)])];
  return { pageSize: 'A6', pageOrientation: 'landscape', pageMargins: [18, 18, 18, 18], info: { title: `Labels ${l.batch.batchNo}` }, defaultStyle: { font: 'Noto' },
    content: all.map((x, i) => label(...x, i === all.length - 1)) } as TDocumentDefinitions;
}

/** Packing: the batch label of the filled units and an issue label for every lot of packing material issued so far. */
export function packLabels(l: LoadedBatch): [string, string, string, string][] {
  const pack = l.doc.pack;
  if (!pack) return [];
  const steps = openSteps(l.doc, l.events, l.now).steps;
  const bulk = steps.find((s) => s.id === '0.1.0.1')?.values.bulk;
  return [
    ...(typeof bulk === 'string' ? [['FILLED UNITS', bulk, `${pack.bulkCode} ${pack.bulkName}`, scan.batchCode({ batchNo: bulk, product: pack.bulkCode })] as [string, string, string, string]] : []),
    ...steps.flatMap((s): [string, string, string, string][] => {
      const st = l.doc.stages[s.key.stage]!.steps[s.key.step]!;
      const key = (st.settings.material as { formula?: string } | undefined)?.formula;
      const m = st.block.id === 'pack-material-issue' ? pack.materials.find((x) => x.key === key) : undefined;
      const lot = s.values.lot, q = s.values.issued;
      if (!m || typeof lot !== 'string') return [];
      const quantity = q && typeof q === 'object' && 'value' in q ? ` · ${String(q.value)} ${String(q.unit)}` : '';
      return [[`ISSUED FOR BATCH ${l.batch.batchNo}`, m.code, `${m.name} · lot ${lot}${quantity}`, scan.issueCode({ batchNo: l.batch.batchNo, material: m.code, lot })]];
    }),
  ];
}
