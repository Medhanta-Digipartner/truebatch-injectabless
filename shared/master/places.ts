/**
 * The master against master data's machines and rooms (TI-11): a step that records a machine is offered on the floor
 * only the machines of its type standing in a room its stage allows (balances also in the master's dispensing rooms),
 * shared/engine/picks.ts. When no machine of master data fits, the floor's picker would be empty: the master check
 * warns while the master is written. A warning, not an error: master data changes (a machine is moved or added) without
 * a new master version, and the floor checks it again. A stage that names an area of several rooms is warned too: the
 * author picks the line's room (run 3, H2).
 */
import { findBlock } from '../blocks/index.js';
import { BALANCE_MIN_SHARE, balanceCapacity, dispensingRooms, fitsType, isBalance, machineRefusal, type PickMachine, type PickQuantity, type PickRoom } from '../engine/picks.js';
import { weighedLine } from '../engine/dispense.js';
import { lineQuantity, stepFields } from '../engine/values.js';
import { Dec } from '../templates/index.js';
import type { Problem } from './checks.js';
import type { MasterDoc } from './schema.js';
import { weighTarget } from '../engine/values.js';

/** A balance's readability and its unit (g or kg) from master data (core instrument_v1, D-166); null where not given. */
export interface BalanceFigures { readability?: string | number | null; weightUnit?: string | null }
export interface PlaceData { equipment: readonly (PickMachine & BalanceFigures & { active?: boolean })[]; rooms: readonly (PickRoom & { active?: boolean })[] }

export function placeChecks(doc: MasterDoc, md: PlaceData): Problem[] {
  const out: Problem[] = [];
  const machines = md.equipment.filter((m) => m.active !== false);
  const rooms = md.rooms.filter((r) => r.active !== false);
  const dispensing = dispensingRooms(doc, rooms);
  doc.stages.forEach((s, si) => s.steps.forEach((t, ti) => {
    const block = findBlock(t.block);
    for (const f of block ? stepFields(block, t) : []) {
      if (f.kind !== 'machine' || f.optional) continue;
      // A8: a balance for the formula quantity this step weighs (before any adjustment for the lot).
      const qty = isBalance(f) ? weighTarget(doc, { stage: si, sub: 1, step: ti, round: 1 }) : undefined;
      if (machines.some((m) => machineRefusal(s, f, m, rooms, dispensing, qty) === null)) continue;
      // The machines of the right type, wherever they stand: the author sees where they are.
      const typed = machines.filter((m) => machineRefusal({ ...s, roomTypes: [], machineTypes: [] }, f, m, rooms, [], qty) === null);
      const where = typed.slice(0, 3).map((m) => `${m.code} stands in ${m.room ?? 'no room'}`).join('; ') + (typed.length > 3 ? `; and ${typed.length - 3} more` : '');
      const allowed = [...s.roomTypes, ...(isBalance(f) ? dispensing : [])].join(', ');
      const what = f.label.toLowerCase();
      // Screen round S3 (D1): a balance does stand in an allowed room, but the quantity is outside its range: say so.
      const inRooms = qty ? machines.filter((m) => machineRefusal(s, f, m, rooms, dispensing) === null) : [];
      if (qty && inRooms.length) {
        const line = weighedLine(doc, t);
        out.push({ level: 'warning', path: `stages[${si}].steps[${ti}]`, rule: 'TI-11', message: rangeMessage(qty, line?.name, inRooms, allowed, typed.length ? where : '') });
        continue;
      }
      out.push({ level: 'warning', path: `stages[${si}].steps[${ti}]`, rule: 'TI-11', message: !typed.length
        ? `Master data has no ${what} (no machine of its type): the floor could not record this step. Engineering adds it in master data`
        : s.machineTypes.length && !typed.some((m) => s.machineTypes.some((x) => x.toLowerCase() === (m.type ?? '').toLowerCase())) && !isBalance(f)
          ? `No ${what} is offered on the floor: the stage allows only the machine types ${s.machineTypes.join(', ')}. Add its type to the stage's machine types (${where})`
          : `No ${what} stands in a room this stage allows (${allowed}): ${where}. Allow its room in the stage settings, or engineering moves it in master data` });
    }
  }));
  // Run 3, H2: the master names the line's own room. An area with several rooms (the vial, syringe and bag filling rooms
  // are all "Aseptic filling") would let the line clearance take another line's room: the author picks the room.
  // One warning per area, naming its stages (display backlog 13: a new master's aseptic stages share one area).
  const byArea = new Map<string, number[]>();
  doc.stages.forEach((s, si) => s.roomTypes.forEach((a) => byArea.set(a, [...(byArea.get(a) ?? []), si])));
  for (const [a, stages] of byArea) {
    const of = rooms.filter((r) => r.area === a).map((r) => r.code);
    if (of.length < 2 || rooms.some((r) => r.code === a)) continue;
    const names = stages.map((si) => doc.stages[si]!.name);
    out.push({ level: 'warning', path: `stages[${stages[0]}].roomTypes`, rule: 'TI-11',
      message: `${names.join(', ')}: pick the line's room. The area ${a} has ${of.length} rooms (${of.join(', ')}): ${names.length > 1 ? 'choose the one each stage runs in, in its stage settings' : 'choose the one this stage runs in, in the stage settings'}, in place of the area` });
  }
  out.push(...balanceChecks(doc, machines, dispensing));
  return out;
}

const massText = (kg: number) => (kg >= 1 ? `${+kg.toFixed(3)} kg` : `${+(kg * 1000).toFixed(3)} g`);
const KG: Record<string, number> = { mg: 1e-6, g: 1e-3, kg: 1 };
/**
 * Screen round S3 (D1, Injectables): every balance in the stage's rooms is refused for the quantity alone (A8: below its
 * minimum weight, 0.5 % of its capacity, or above its capacity). The warning names that reason and each balance's
 * limit, not "no balance stands in a room this stage allows". `elsewhere`: the balances that fit, and where they stand.
 */
export function rangeMessage(q: PickQuantity, material: string | undefined, balances: readonly PickMachine[], allowed: string, elsewhere: string): string {
  const kg = Number(q.value) * (KG[q.unit] ?? 1);
  const limits = balances.map((m) => {
    const cap = balanceCapacity(m) ?? 0;
    return kg > cap ? { low: false, text: `${m.code} max ${massText(cap)}` } : { low: true, text: `${m.code} min ${massText(cap * BALANCE_MIN_SHARE)}` };
  });
  const side = limits.every((l) => l.low) ? 'below the minimum weight' : limits.every((l) => !l.low) ? 'above the capacity' : 'outside the range';
  const shown = limits.slice(0, 3).map((l) => l.text).join(', ') + (limits.length > 3 ? ` and ${limits.length - 3} more` : '');
  return `${q.value} ${q.unit}${material ? ` ${material.charAt(0).toLowerCase()}${material.slice(1)}` : ''} is ${side} of every balance in the rooms this stage allows (${allowed}): ${shown}`
    + ` (a balance weighs ${BALANCE_MIN_SHARE * 100} % to 100 % of its capacity).${elsewhere ? ` Balances that fit: ${elsewhere}.` : ''}`
    + ` Engineering puts a balance of the right range in one of those rooms (master data), or allow the room of one that fits`;
}

/**
 * Round 4 (API TA260015: MMS refused every booth of an approved master; every edition): the balance fineness check
 * alone, for the server: an error (balanceChecks) when no balance in the master's dispensing rooms can weigh a line.
 * The check answer, "Send for review" and approval refuse it (server/routes/masters.ts); a batch of an effective
 * master still issues (master data may have changed since), and MMS checks the booth again at weighing.
 */
export function finenessChecks(doc: MasterDoc, md: PlaceData): Problem[] {
  return balanceChecks(doc, md.equipment.filter((m) => m.active !== false), dispensingRooms(doc, md.rooms.filter((r) => r.active !== false)));
}

/** A balance's readability in g; null when master data does not give it. */
export function readabilityG(m: BalanceFigures): Dec | null {
  const r = m.readability === null || m.readability === undefined || m.readability === '' ? null : new Dec(String(m.readability));
  if (!r || !r.isPositive() || r.isZero()) return null;
  const u = (m.weightUnit ?? '').trim().toLowerCase();
  return u === 'kg' ? r.times(1000) : u === 'g' ? r : u === 'mg' ? r.div(1000) : null;
}
const gText = (g: Dec) => `${Number(g.toPrecision(3))} g`;
const GRAMS: Record<string, number> = { mg: 0.001, g: 1, kg: 1000 };

/**
 * Round 3 (Liquids TL260014, the gap behind MMS bug 12; ported to Injectables): a weighing whose tolerance needs a finer
 * balance than any balance of the master's dispensing rooms. MMS weighs a line only on a booth of those rooms whose
 * balance reads to a tenth of the tolerance or finer (± 0.5 % of 10 g = ± 0.05 g needs 0.005 g): the master check says
 * so while the master is written. Balances without a readability in master data are not judged (no warning while one of
 * them stands there). The line's nominal batch quantity is used (an adjusted target differs by a few per cent). A
 * warning, as TI-11: master data changes (a finer balance is added) without a new master version, and MMS checks again.
 */
export function balanceChecks(doc: MasterDoc, machines: readonly (PickMachine & BalanceFigures)[], dispensing: readonly string[]): Problem[] {
  const out: Problem[] = [];
  const there = machines.filter((m) => dispensing.some((r) => r.toLowerCase() === (m.room ?? '').toLowerCase()));
  doc.stages.forEach((s, si) => s.steps.forEach((t, ti) => {
    const f = findBlock(t.block)?.fields.find((x) => x.kind === 'machine' && isBalance(x));
    const line = f && weighedLine(doc, t);
    const tol = typeof t.settings.tolerance === 'string' && /^\d+(\.\d+)?$/.test(t.settings.tolerance.trim()) ? new Dec(t.settings.tolerance.trim()) : null;
    if (!f || !line || !tol || tol.isZero()) return;
    const q = lineQuantity(doc, [], { stage: si, sub: 1, step: ti, round: 1 }, line, false, {});
    const per = q.ok ? GRAMS[q.unit] : undefined;
    if (!q.ok || per === undefined) return;
    const qG = new Dec(q.value).times(per);
    const bandG = qG.times(tol).div(100);
    const need = bandG.div(10);
    const balances = there.filter((m) => fitsType(f, m));
    const known = balances.map((m) => ({ m, r: readabilityG(m) }));
    if (!balances.length || known.some((k) => !k.r)) return;
    if (known.some((k) => k.r!.lte(need))) return;
    const finest = known.reduce((a, b) => (b.r!.lt(a.r!) ? b : a));
    out.push({ level: 'error', path: `stages[${si}].steps[${ti}]`, rule: 'TI-11', message: `Formula line ${doc.formula.indexOf(line) + 1}, ${line.code} ${line.name}: ± ${tol.toString()} % of ${Number(new Dec(q.value).toPrecision(4))} ${q.unit} is ± ${gText(bandG)}, which needs a balance reading to ${gText(need)} or finer (a tenth of the tolerance); the finest balance in the master's dispensing rooms (${dispensing.join(', ')}) is ${finest.m.code}, reading to ${gText(finest.r!)}. MMS would refuse every booth for this line: widen the tolerance, or engineering puts a finer balance in a dispensing room (master data).` });
  }));
  return out;
}
