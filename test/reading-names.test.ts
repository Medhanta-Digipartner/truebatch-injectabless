import { describe, expect, it } from 'vitest';
import { readingName } from '../server/annexes.js';

describe('names of machine readings in the attached reports', () => {
  it.each([
    ['pH', 'pH'], ['F0', 'F0'], ['DissolvedO2', 'Dissolved oxygen'], ['HotZoneTemp', 'Hot zone temperature'], ['N2Pressure', 'Nitrogen pressure'],
    ['ZoneDP', 'Zone pressure difference'], ['RoomRH', 'Room relative humidity'], ['Particles05', 'Particles ≥ 0.5 µm'], ['GradeAParticles5', 'Grade A particles ≥ 5 µm'],
    ['LAFVelocity', 'Laminar air flow velocity'], ['StirrerSpeed', 'Stirrer speed'], ['Temperature of the jacket', 'Temperature of the jacket'],
  ])('%s is written %s', (tag, name) => expect(readingName(tag)).toBe(name));
});
