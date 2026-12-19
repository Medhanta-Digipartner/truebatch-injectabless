import type { TDocumentDefinitions } from 'pdfmake/interfaces.js';
import { scan } from '../shared/engine/index.js';
import { roomRefusal } from '../shared/engine/picks.js';
import type { MasterRoom } from './master.js';
import type { LoadedBatch } from './routes/batches.js';

// The labels scanned at the line (client review, 19 Dec 2026): the batch, and each room its stages allow. The code stands
// under its picture in words too, so it can be typed when a scanner is off.
export function batchLabelsDoc(l: LoadedBatch, rooms: readonly MasterRoom[]): TDocumentDefinitions {
  const h = l.doc.header;
  const label = (top: string, big: string, small: string, code: string, last: boolean) => ({
    stack: [{ table: { widths: ['*'], body: [[{ text: top, bold: true, fontSize: 12, color: '#fff', fillColor: '#B8300C', margin: [6, 3, 6, 3] }]] }, layout: 'noBorders', margin: [0, 0, 0, 10] },
      { columns: [{ width: '*', stack: [{ text: big, bold: true, fontSize: 22 }, { text: small, fontSize: 11, margin: [0, 4, 0, 0] }, { text: code, fontSize: 8, color: '#555', margin: [0, 12, 0, 0] }] }, { width: 130, qr: code, fit: 126, eccLevel: 'M' }], columnGap: 10 }],
    ...(last ? {} : { pageBreak: 'after' }),
  });
  const list = rooms.filter((r) => r.active && l.doc.stages.some((s) => s.roomTypes.length > 0 && !roomRefusal(s, r)));
  return { pageSize: 'A6', pageOrientation: 'landscape', pageMargins: [18, 18, 18, 18], info: { title: `Labels ${l.batch.batchNo}` }, defaultStyle: { font: 'Noto' },
    content: [label('BATCH AT THIS LINE', l.batch.batchNo, `${h.productCode} ${h.productName}`, scan.batchCode({ batchNo: l.batch.batchNo, product: h.productCode }), !list.length),
      ...list.map((r, i) => label('ROOM / LINE', r.code, r.name, scan.roomCode(r.code), i === list.length - 1))] } as TDocumentDefinitions;
}
