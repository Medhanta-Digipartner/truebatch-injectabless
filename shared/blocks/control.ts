import { lineClearance } from './line-clearance.js';
import { dissolve, filterTest, filtration, makeUp, phAdjust, vehicle } from './common.js';
import type { Block, BlockField } from './format.js';

// Client review, 19 Dec 2026: the controls an auditor looks for in an injectables record. Every block is data, as the
// rest of the library; a new version never changes a recorded batch. Line clearance as a full checklist; each machine's
// status and how it was accepted (LEAD); the right batch and the right material at the right line, by their codes; the
// recipe the machine runs; the critical parameters of mixing, pH (acid and alkali), make-up and filtration; the
// challenge of the sensors that reject or stop.

const yes = (name: string, label: string) => ({ name, label, kind: 'yes-no' as const });
const time = (name: string, label: string) => ({ name, label, kind: 'timer' as const });
const num = (name: string, label: string, unit: string, optional = false) => ({ name, label, kind: 'number' as const, unit, ...(optional ? { optional: true } : {}) });
const cpp = <T extends object>(x: T) => ({ ...x, cpp: true as const });
const text = (name: string, label: string, optional = false) => ({ name, label, kind: 'text' as const, ...(optional ? { optional: true } : {}) });
const fact = (name: string, label: string): BlockField => ({ name, label, kind: 'text', optional: true, pulled: true });
const limit = (name: string, label: string, optional = true) => ({ name, label, kind: 'limit' as const, ...(optional ? { optional: true } : {}) });
const within = (name: string, label: string, value: string, lim: string) => ({ name, label, template: 'C1', args: { value: `$${value}`, limit: `$${lim}` } });
const observe = (name: string, label: string, answers: string[]) => ({ name, label, template: 'C4', args: { question: label, answers: answers.map((a) => `$${a}`), expected: ['yes'] } });
const duration = (name: string, label: string, start: string, end: string, lim: string) => ({ name, label, template: 'T13', args: { mode: 'duration', start: `$${start}`, end: `$${end}`, limit: `$${lim}` } });

// The facts of a machine or room as LEAD has them: its status, who cleaned it and who checked and accepted the cleaning.
const acceptance: BlockField[] = [
  fact('state', 'Status in LEAD'),
  fact('cleanedCheckedBy', 'Cleaning checked and accepted by'), fact('cleanedCheckedOn', 'Cleaning accepted on'),
  fact('cleanUntil', 'Clean status valid until'), fact('qualification', 'Qualification status'),
];

/** Line clearance, version 2: the whole checklist, each point answered by itself. */
export const LINE_CHECKS = ['previousRemoved', 'documentsRemoved', 'clean', 'equipmentClean', 'wasteEmpty', 'noOther', 'labelsRemoved', 'materialsRight', 'documentsRight', 'balancesReady', 'environmentRight', 'peopleReady'];
export const lineClearance2: Block = {
  ...lineClearance, version: 2, name: 'Line clearance (checklist)',
  instruction: 'Check the room, its machines and its surroundings point by point before the stage starts. Any "no": put it right, or raise a deviation; nothing starts until a second person has checked the clearance.',
  fields: [
    ...lineClearance.fields.filter((f) => ['room', 'previous'].includes(f.name)),
    { name: 'cleanedOn', label: 'Cleaned on', kind: 'text' }, { name: 'cleanedBy', label: 'Cleaned by', kind: 'text' }, ...acceptance,
    yes('previousRemoved', 'Previous product, batch and samples removed'),
    yes('documentsRemoved', 'Documents of the previous batch removed'),
    yes('labelsRemoved', 'Labels and status boards of the previous batch removed'),
    yes('clean', 'Area clean, status label in date'),
    yes('equipmentClean', 'Machines, vessels and utensils clean, dry and labelled CLEAN'),
    yes('wasteEmpty', 'Waste bins and reject containers empty, drains closed'),
    yes('noOther', 'No materials or documents of other products'),
    yes('materialsRight', 'Only the materials of this batch are in the area, labelled with its number'),
    yes('documentsRight', 'This batch record and the current procedures are at the line'),
    yes('balancesReady', 'Instruments of the line calibrated, label in date'),
    yes('environmentRight', 'Temperature, humidity and pressure difference read and within limits'),
    yes('peopleReady', 'People gowned for the area grade and trained for the stage'),
    num('temperature', 'Room temperature', '°C', true), num('humidity', 'Room relative humidity', '%RH', true), num('pressure', 'Room pressure difference', 'Pa', true),
  ],
  settings: [{ name: 'ahu', label: 'Air handling unit of the room (its code; readings from the Historian)', kind: 'text', optional: true }, limit('temperatureLimit', 'Room temperature limits'), limit('humidityLimit', 'Room humidity limits'), limit('pressureLimit', 'Room pressure difference limits')],
  calcs: [
    { name: 'clearance', label: 'Line clear', template: 'C4', args: { question: 'Line clear', answers: LINE_CHECKS.map((x) => `$${x}`), expected: ['yes'] } },
    within('temperatureCheck', 'Room temperature', 'temperature?', 'temperatureLimit?'), within('humidityCheck', 'Room humidity', 'humidity?', 'humidityLimit?'),
    within('pressureCheck', 'Room pressure difference', 'pressure?', 'pressureLimit?'),
  ],
};

/** A machine's status and how it was accepted, before the stage uses it. */
export const machineAcceptance: Block = {
  id: 'machine-acceptance', version: 1, name: 'Accept a machine for the batch', checker: true,
  instruction: 'Pick the machine. Its status, cleaning, checks and calibration come from LEAD. Look at the machine and its labels, and accept it for this batch or do not use it.',
  fields: [
    { name: 'machine', label: 'Machine', kind: 'machine' }, fact('cleanedOn', 'Cleaned on'), fact('cleanedBy', 'Cleaned by'), ...acceptance,
    fact('calibrationDue', 'Calibration due on'), fact('sterilisedOn', 'Sterilised in place, last cycle passed on'),
    yes('labelRight', 'Status label on the machine agrees'), yes('partsRight', 'Product-contact parts intact, right size and assembled'),
    yes('safetyRight', 'Guards, interlocks and emergency stop working'), yes('accepted', 'Accepted for this batch'),
  ],
  settings: [{ name: 'machineFor', label: 'What the machine is for (shown in the record)', kind: 'text', optional: true }],
  calcs: [observe('acceptance', 'Machine accepted', ['labelRight', 'partsRight', 'safetyRight', 'accepted'])],
};

/** The right batch at the right line: the batch label and the area's code, before a stage. */
export const batchAtLine: Block = {
  id: 'batch-at-line', version: 1, name: 'Right batch at the right line (scan)', checker: true,
  instruction: 'Scan the code on the batch label, then the code of the room or line. A code of another batch, product or area is refused.',
  fields: [
    { name: 'scanBatch', label: 'Batch label (scan its code)', kind: 'text', scan: 'batch' }, { name: 'scanRoom', label: 'Room or line (scan its code)', kind: 'text', scan: 'room' },
    fact('foundBatch', 'Batch and product the label names'), fact('foundRoom', 'Area the code names'),
    yes('match', 'Batch, product and area agree with this record'),
  ],
  settings: [],
  calcs: [observe('matchCheck', 'Right batch at the right line', ['match'])],
};

/** The right material at the right line: every container dispensed for this batch line, by the code on its label. */
export const materialAtLine: Block = {
  id: 'material-at-line', version: 1, name: 'Right material at the right line (scan)', checker: true, title: 'Check {material} at the line (scan)',
  instruction: 'Scan the code on every container of this material brought from dispensing (one after another), then the code of the room. A container of another batch, product, material or lot is refused.',
  fields: [
    { name: 'scan', label: 'Dispensed containers (scan the code on each label)', kind: 'text', scan: 'material' }, { name: 'scanRoom', label: 'Room or line (scan its code)', kind: 'text', scan: 'room' },
    fact('foundLot', 'Lot on the labels'), fact('foundContainers', 'Containers scanned'), fact('foundNet', 'Net weight of the containers'), fact('foundWeighed', 'Weighed and checked in dispensing by'),
    fact('foundRoom', 'Area the code names'),
    yes('intact', 'Containers closed, sealed and labels intact'), yes('match', 'Batch, material, lot and area agree with this record'),
  ],
  settings: [{ name: 'material', label: 'Material (formula line)', kind: 'material' }],
  calcs: [observe('matchCheck', 'Right material at the right line', ['intact', 'match'])],
};

/** The recipe the machine runs: the master names it, the operator reads it back from the machine's screen. */
export const recipeSelect: Block = {
  id: 'recipe-select', version: 1, name: 'Select the recipe', checker: true,
  instruction: 'Select the recipe shown on the machine, read its number and version back from the screen and compare its set points with the ones shown.',
  fields: [
    { name: 'machine', label: 'Machine', kind: 'machine' }, cpp(text('recipeRead', 'Recipe number on the machine\'s screen')), cpp(text('versionRead', 'Recipe version on the machine\'s screen')),
    yes('setPoints', 'Set points on the screen agree with the ones shown'), yes('locked', 'Recipe locked: no set point changed by hand'),
  ],
  settings: [{ name: 'recipe', label: 'Recipe number', kind: 'text' }, { name: 'recipeVersion', label: 'Recipe version', kind: 'text' }, { name: 'setPointList', label: 'Critical set points of the recipe', kind: 'text' }],
  calcs: [
    cpp({ name: 'recipeCheck', label: 'Recipe number', template: 'C4', args: { question: 'Recipe number', answers: ['$recipeRead'], expected: ['$recipe'], options: ['$recipe', '$recipeRead'] } }),
    cpp({ name: 'versionCheck', label: 'Recipe version', template: 'C4', args: { question: 'Recipe version', answers: ['$versionRead'], expected: ['$recipeVersion'], options: ['$recipeVersion', '$versionRead'] } }),
    observe('setPointCheck', 'Set points agree and are locked', ['setPoints', 'locked']),
  ],
};

/** A sensor that rejects, stops or alarms, challenged with a known fault: every challenge must be caught. */
export const sensorChallenge: Block = {
  id: 'sensor-challenge', version: 1, name: 'Challenge a sensor', checker: true,
  instruction: 'Give the sensor the fault shown, as many times as shown. Every challenge must be caught: the machine rejects, stops or alarms. A missed one: stop, put the units since the last good challenge aside and raise a deviation.',
  fields: [
    { name: 'machine', label: 'Machine', kind: 'machine' }, { name: 'when', label: 'When', kind: 'choice', options: ['at start', 'during the run', 'at the end'] },
    num('given', 'Challenges given', 'nos'), num('caught', 'Challenges caught', 'nos'), yes('reacted', 'The machine reacted as it should (rejected, stopped or alarmed)'), yes('reset', 'Challenge pieces counted back, sensor reset'),
  ],
  settings: [{ name: 'sensor', label: 'Sensor', kind: 'text' }, { name: 'fault', label: 'Fault given', kind: 'text' }, { name: 'reaction', label: 'What the machine must do', kind: 'text' }, limit('givenLimit', 'Challenges to give', false)],
  calcs: [
    within('givenCheck', 'Challenges given', 'given', 'givenLimit'),
    cpp({ name: 'caughtCheck', label: 'Challenges caught', template: 'T3', args: { actual: '$caught', theoretical: '$given', limit: { low: '100', high: '100', unit: '%' } } }),
    observe('reactionCheck', 'Sensor reacted and was reset', ['reacted', 'reset']),
  ],
};

/** Collect the vehicle, version 2: the quality of the water and its oxygen after the sparge. */
export const vehicle2: Block = {
  ...vehicle, version: 2,
  instruction: 'Collect the vehicle from the point of use shown. Read its conductivity and TOC, cool and sparge it with nitrogen, and record its temperature, dissolved oxygen and quantity.',
  fields: [
    text('source', 'Point of use'), num('conductivity', 'Conductivity at the point of use', 'µS/cm'), num('toc', 'Total organic carbon', 'µg/L', true),
    cpp(num('temperature', 'Temperature', '°C')), cpp(num('oxygen', 'Dissolved oxygen after the sparge', 'mg/L', true)), num('quantity', 'Quantity collected', 'kg'), vehicle.fields.find((f) => f.name === 'treated')!,
  ],
  settings: [limit('conductivityLimit', 'Conductivity limit', false), limit('tocLimit', 'TOC limit'), limit('temperatureLimit', 'Temperature limits', false), limit('oxygenLimit', 'Dissolved oxygen limit'), limit('quantityLimit', 'Quantity limits')],
  calcs: [
    within('conductivityCheck', 'Conductivity', 'conductivity', 'conductivityLimit'), within('tocCheck', 'TOC', 'toc?', 'tocLimit?'), cpp(within('temperatureCheck', 'Temperature', 'temperature', 'temperatureLimit')),
    cpp(within('oxygenCheck', 'Dissolved oxygen', 'oxygen?', 'oxygenLimit?')), ...vehicle.calcs.filter((c) => ['quantityCheck', 'treatedCheck'].includes(c.name)),
  ],
};

// The critical readings of a stirred, blanketed solution.
const stirred = [cpp(num('speed', 'Stirrer speed', 'rpm')), cpp(num('temperature', 'Solution temperature', '°C')), cpp(num('oxygen', 'Dissolved oxygen', 'mg/L', true)), cpp(num('blanket', 'Nitrogen blanket pressure', 'bar', true))];
const stirredLimits = [limit('speedLimit', 'Stirrer speed limits', false), limit('temperatureLimit', 'Solution temperature limits', false), limit('timeLimit', 'Mixing time limits', false), limit('oxygenLimit', 'Dissolved oxygen limit'), limit('blanketLimit', 'Nitrogen blanket pressure limits')];
const stirredCalcs = [
  cpp(within('speedCheck', 'Stirrer speed', 'speed', 'speedLimit')), cpp(within('temperatureCheck', 'Solution temperature', 'temperature', 'temperatureLimit')),
  cpp(within('oxygenCheck', 'Dissolved oxygen', 'oxygen?', 'oxygenLimit?')), cpp(within('blanketCheck', 'Nitrogen blanket pressure', 'blanket?', 'blanketLimit?')),
];

/** Mix until dissolved, version 2: speed, temperature and time are critical and always recorded, with the nitrogen. */
export const dissolve2: Block = {
  ...dissolve, version: 2, name: 'Mix until dissolved (critical parameters)', checker: true,
  instruction: 'Mix at the speed and temperature shown, under nitrogen, for the time shown. Record the readings, then look at the solution against black and white: clear and fully dissolved.',
  fields: [dissolve.fields.find((f) => f.name === 'machine')!, cpp(time('start', 'Mixing start')), ...stirred, cpp(time('end', 'Mixing end')), yes('clear', 'Solution clear, everything dissolved')],
  settings: stirredLimits,
  calcs: [cpp(duration('mixTime', 'Mixing time', 'start', 'end', 'timeLimit')), ...stirredCalcs, observe('clearCheck', 'Solution clear', ['clear'])],
};

/** Adjust the pH, version 2: acid when it is too high, alkali when it is too low, each with its own total and limit. */
export const phAdjust2: Block = {
  ...phAdjust, version: 2, name: 'Adjust the pH (acid or alkali)',
  instruction: 'Check the meter with the buffers, then measure the pH. Above the window: add the acid shown. Below it: add the alkali shown. Enter 0 for the one not added, mix, and measure again in the next round.',
  fields: [
    { name: 'meter', label: 'pH meter', kind: 'machine', types: ['ph meter'] }, num('slope', 'Meter slope with the buffers', '%'),
    cpp(num('ph', 'pH', 'pH')), num('temperature', 'Temperature', '°C'), cpp(num('acidAdded', 'Acid added this round (pH too high)', 'mL')), cpp(num('alkaliAdded', 'Alkali added this round (pH too low)', 'mL')),
  ],
  settings: [
    limit('phLimit', 'pH window', false), { name: 'acid', label: 'Acid (pH too high)', kind: 'text' }, { name: 'alkali', label: 'Alkali (pH too low)', kind: 'text' }, { name: 'buffers', label: 'Buffers the meter is checked with', kind: 'text' },
    limit('slopeLimit', 'Meter slope limits', false), limit('acidLimit', 'Most acid in total', false), limit('alkaliLimit', 'Most alkali in total', false),
  ],
  calcs: [
    cpp(within('phCheck', 'pH', 'ph', 'phLimit')), within('slopeCheck', 'Meter slope', 'slope', 'slopeLimit'),
    { name: 'acidTotal', label: 'Acid added so far', template: 'T2', args: { values: ['$prev.acidTotal?', '$acidAdded'], limit: '$acidLimit' } },
    { name: 'alkaliTotal', label: 'Alkali added so far', template: 'T2', args: { values: ['$prev.alkaliTotal?', '$alkaliAdded'], limit: '$alkaliLimit' } },
  ],
};

/** Make up, version 2: the final mix with its critical readings. */
export const makeUp2: Block = {
  ...makeUp, version: 2, name: 'Make up to final volume or weight (critical parameters)',
  fields: [...makeUp.fields.map((f) => (f.name === 'temperature' ? { ...f, optional: undefined, cpp: true } : f)).map((f) => JSON.parse(JSON.stringify(f)) as BlockField), ...stirred.filter((f) => f.name !== 'temperature')],
  settings: [...makeUp.settings, ...stirredLimits.filter((s) => ['speedLimit', 'oxygenLimit', 'blanketLimit'].includes(s.name))],
  calcs: [...makeUp.calcs.map((c) => (['mixTime', 'temperatureCheck'].includes(c.name) ? cpp(c) : c)), ...stirredCalcs.filter((c) => c.name !== 'temperatureCheck')],
};

/** Filter integrity test, version 2: the filter by its serial number, how it was wetted and the pressure of the test. */
export const filterTest2: Block = {
  ...filterTest, version: 2, name: 'Filter integrity test (detailed)',
  instruction: 'Fit the filter, wet it as shown and test it. Record the filter\'s serial number from its label: the same one is tested before and after the filtration.',
  fields: [
    { name: 'filterId', label: 'Filter serial number', kind: 'text' }, { name: 'lot', label: 'Filter lot (maker\'s)', kind: 'text' },
    ...filterTest.fields.filter((f) => ['role', 'useCount'].includes(f.name)), filterTest.fields.find((f) => f.name === 'when')!,
    num('wetting', 'Wetting volume', 'L'), num('testPressure', 'Test pressure', 'bar', true), num('temperature', 'Test temperature', '°C'),
    ...filterTest.fields.filter((f) => ['tester'].includes(f.name)), cpp(filterTest.fields.find((f) => f.name === 'result')!), ...filterTest.fields.filter((f) => ['printout', 'asMaster'].includes(f.name)),
  ],
  settings: [{ name: 'filterType', label: 'Filter (membrane, pore size, area)', kind: 'text' }, limit('wettingLimit', 'Wetting volume limits', false), ...filterTest.settings],
  calcs: [within('wettingCheck', 'Wetting volume', 'wetting', 'wettingLimit'), ...filterTest.calcs.map((c) => (c.name === 'integrity' ? cpp(c) : c))],
};

/** Filtration, version 2: the filter by its serial number, the pressures before and after it, their difference, flow and temperature. */
export const filtration2: Block = {
  ...filtration, version: 2, name: 'Filtration through the sterilising filter (detailed)',
  instruction: 'Take the bioburden sample just before the filter. Filter with nitrogen at the pressure shown into the receiving vessel; read the pressures before and after the filter, the flow and the temperature when the flow is steady.',
  fields: [
    { name: 'filters', label: 'Filter serial number (as tested before use)', kind: 'text' }, text('bioburdenId', 'Bioburden sample ID'), time('bioburdenAt', 'Bioburden sample taken at'),
    { name: 'receiver', label: 'Receiving vessel or filling machine', kind: 'machine', types: ['vessel', 'tank', 'fill'], notTypes: ['powder', 'blow', 'bag', 'form'] },
    cpp(time('start', 'Filtration start')), cpp(num('inlet', 'Pressure before the filter', 'bar')), cpp(num('outlet', 'Pressure after the filter', 'bar')), num('pressure', 'Highest pressure difference in the run', 'bar'),
    cpp(num('flow', 'Flow', 'L/min')), cpp(num('temperature', 'Solution temperature', '°C')), cpp(time('end', 'Filtration end')), num('filtered', 'Filtered quantity', 'kg'),
  ],
  settings: [
    limit('inletLimit', 'Pressure before the filter: limits', false), limit('pressureLimit', 'Pressure difference limit', false), limit('flowLimit', 'Flow limits', false), limit('temperatureLimit', 'Solution temperature limits', false),
    limit('timeLimit', 'Filtration time limits', false), limit('filteredLimit', 'Filtered quantity limits', false),
  ],
  calcs: [
    cpp(duration('time', 'Filtration time', 'start', 'end', 'timeLimit')), cpp(within('inletCheck', 'Pressure before the filter', 'inlet', 'inletLimit')),
    cpp({ name: 'dp', label: 'Pressure difference across the filter (ΔP)', template: 'T1', args: { a: '$inlet', b: '$outlet', names: ['pressure before the filter', 'pressure after the filter'], limit: '$pressureLimit' } }), cpp(within('pressureCheck', 'Highest pressure difference', 'pressure', 'pressureLimit')),
    cpp(within('flowCheck', 'Flow', 'flow', 'flowLimit')), cpp(within('temperatureCheck', 'Solution temperature', 'temperature', 'temperatureLimit')), within('filteredCheck', 'Filtered quantity', 'filtered', 'filteredLimit'),
  ],
};
