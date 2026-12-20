/**
 * The codes on labels (client review, 19 Dec 2026): what a scanner reads, so the right batch and the right material go to
 * the right line. A code says what the label says in words, so it can be typed from under the code when a scanner is off:
 *   D|batch|material code|lot|container   a container dispensed for a batch (MMS prints it on the dispensed label)
 *   B|batch|product code                  a batch (TrueBatch prints it: the batch labels of a batch record)
 *   P|batch|material code|lot        a packing material issued to a packing batch (TrueBatch prints it with the batch labels)
 *   R|room code                           a room or line (TrueBatch prints it with the batch labels; the bare code is taken too)
 * Spaces inside a part are written %20, so several codes scanned one after another are separated by spaces.
 */
const part = (x: string) => x.trim().replace(/%/g, '%25').replace(/\|/g, '%7C').replace(/\s/g, '%20');
const plain = (x: string) => { try { return decodeURIComponent(x); } catch { return x; } };
export const materialCode = (c: { batchNo: string; material: string; lot: string; container: number | string }) => ['D', part(c.batchNo), part(c.material), part(c.lot), String(c.container)].join('|');
export const batchCode = (c: { batchNo: string; product: string }) => ['B', part(c.batchNo), part(c.product)].join('|');
export const roomCode = (code: string) => `R|${part(code)}`;

export const issueCode = (c: { batchNo: string; material: string; lot: string }) => ['P', part(c.batchNo), part(c.material), part(c.lot)].join('|');

export interface MaterialScan { batchNo: string; material: string; lot: string; container: string }
/** The dispensed containers in one entry (codes separated by spaces or new lines), or what is wrong with it. */
export function readMaterials(raw: string): MaterialScan[] | { error: string } {
  const out: MaterialScan[] = [];
  for (const x of raw.trim().split(/[\s,;]+/).filter(Boolean)) {
    const p = x.split('|').map(plain);
    if (p[0]?.toUpperCase() !== 'D' || p.length !== 5 || p.some((y) => !y)) return { error: `"${x}" is not the code of a dispensed container: scan the code on the label MMS printed at dispensing.` };
    const c = { batchNo: p[1]!, material: p[2]!, lot: p[3]!, container: p[4]! };
    if (out.some((y) => same(y.lot, c.lot) && y.container === c.container)) return { error: `Container ${c.container} of lot ${c.lot} was scanned twice.` };
    out.push(c);
  }
  return out.length ? out : { error: 'Scan the code on the container.' };
}
export function readBatch(raw: string): { batchNo: string; product: string } | { error: string } {
  const p = raw.trim().split('|').map(plain);
  return p[0]?.toUpperCase() === 'B' && p.length === 3 && p[1] && p[2] ? { batchNo: p[1], product: p[2] } : { error: `"${raw.trim()}" is not a batch label's code: scan the code on the batch label.` };
}
export function readIssue(raw: string): { batchNo: string; material: string; lot: string } | { error: string } {
  const p = raw.trim().split('|').map(plain);
  return p[0]?.toUpperCase() === 'P' && p.length === 4 && p[1] && p[2] && p[3] ? { batchNo: p[1], material: p[2], lot: p[3] } : { error: `"${raw.trim()}" is not the code of an issue label: scan the issue label of the packing material.` };
}
export const readRoom = (raw: string) => { const p = raw.trim().split('|').map(plain); return p[0]?.toUpperCase() === 'R' && p[1] ? p[1] : plain(raw.trim()); };
export const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Why the containers scanned are not this batch's material, in words; empty when they are. `lots`: the lots weighed for the line. */
export function materialProblems(scans: readonly MaterialScan[], want: { batchNo: string; code: string; name: string; lots: readonly string[] }): string[] {
  const p: string[] = [];
  for (const s of scans) {
    const what = `Container ${s.container} of lot ${s.lot}`;
    if (!same(s.batchNo, want.batchNo)) p.push(`WRONG BATCH: ${what} was dispensed for batch ${s.batchNo}, not ${want.batchNo}. Take it away from this line.`);
    else if (!same(s.material, want.code)) p.push(`WRONG MATERIAL: ${what} is ${s.material}, not ${want.code} ${want.name}.`);
    else if (want.lots.length && !want.lots.some((l) => same(l, s.lot))) p.push(`WRONG LOT: ${what} was not weighed for ${want.name} in this batch (weighed: lot ${want.lots.join(', ')}).`);
  }
  return p;
}
