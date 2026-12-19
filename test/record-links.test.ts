import { describe, expect, it } from 'vitest';
import type { Annex } from '../server/annex.js';
import { annexPage, section, small } from '../server/record-layout.js';

type Node = { id?: string; stack?: unknown; table?: { headerRows: number; body: unknown[][] }; columns?: unknown };
const ids = (x: unknown): string[] => (Array.isArray(x) ? x.flatMap(ids) : x && typeof x === 'object' ? [...((x as Node).id ? [(x as Node).id!] : []), ...Object.entries(x).filter(([k]) => k !== 'id').flatMap(([, v]) => ids(v))] : []);
const rows = (n: number) => Array.from({ length: n }, (_, i) => [small(`row ${i}`), small('x')]);

describe('links inside the batch record', () => {
  it('a list over several pages is linked at its first row, never in the header that repeats on each page', () => {
    const [list] = section('Signatures', 'signatures', ['*', '*'], ['A', 'B'], rows(60)) as unknown as Node[];
    const t = list!.table!;
    expect(ids(t.body.slice(0, t.headerRows))).toEqual([]);
    expect(ids(t.body[t.headerRows])).toEqual(['signatures']);
    expect(ids(list)).toEqual(['signatures']);
    expect(t.body).toHaveLength(62);
  });
  it.each([0, 3, 8, 9])('a list of %i rows has its place exactly once', (n) => expect(ids(section('T', 'here', ['*', '*'], ['A', 'B'], rows(n)))).toEqual(['here']));

  const annex = (n: number): Annex => ({ id: 'a', kind: 'equipment', title: 'Cleaning', source: 'LEAD', asOf: '2026-12-19T20:00:00Z', facts: [], tables: [], steps: Array.from({ length: n }, (_, i) => `0.1.${i}.1`) });
  const page = (n: number) => JSON.stringify(annexPage(annex(n), 1, 1, (id) => small(`step ${id}`), (all) => small(`numbers of ${all.length}`)));
  it('a report used by a few steps names them; one used by many gives their numbers on a line', () => {
    expect(page(6)).toContain('step 0.1.5.1'); expect(page(6)).not.toContain('numbers of');
    expect(page(7)).toContain('numbers of 7'); expect(page(7)).not.toContain('step 0.1.5.1');
  });
});
