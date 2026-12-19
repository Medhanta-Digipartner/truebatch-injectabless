import { describe, expect, it } from 'vitest';
import { stillMissing } from '../web/src/api-floor.js';

// Seen on the screens, 20 Dec 2026: an empty checklist named every missing point in the bar at the foot and hid the step.
const no = (...labels: string[]) => labels.map((x) => `${x} is not recorded.`);

describe('why Done is off (bar at the foot of a step)', () => {
  it('up to three missing values are named as before', () => {
    expect(stillMissing(no('Room', 'Cleaned on'))).toBe('Room is not recorded. Cleaned on is not recorded.');
  });
  it('more are counted, the first two named', () => {
    expect(stillMissing(no('Room', 'Cleaned on', 'Cleaned by', 'Waste bins empty', 'Room temperature'))).toBe('5 values still to record: Room, Cleaned on and 3 more.');
  });
  it('a reason that is not a missing value is always said in full, first', () => {
    const why = 'B-203 is not clean in LEAD.';
    expect(stillMissing([...no('A', 'B'), why, ...no('C', 'D')])).toBe(`${why} 4 values still to record: A, B and 2 more.`);
  });
});
