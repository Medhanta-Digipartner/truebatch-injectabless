import type { Block } from './format.js';

// Packing, TI-P5: the code reader or camera challenged at the start: a bad code must be rejected. Checked by a second
// person. Release 1.28.44 (auditor views round 4, as TrueBatch Tablets 7f5ea01): which device was challenged (camera,
// code reader or label counter) and when (field occasion: start, every N packs, end or after a stop), both optional
// choices; the master may place the step more than once (start and end). line_check_v1 gives both (challenge_device,
// challenge_when).
export const visionChallenge: Block = {
  id: 'vision-challenge', version: 1, name: 'Camera challenge', checker: true, packing: true,
  instruction: 'Run the challenge packs through the camera (or code reader, or label counter): a pack with a wrong code, one with no or an unreadable code, and a good pack.',
  fields: [
    { name: 'device', label: 'Device challenged', kind: 'choice', options: ['camera', 'code reader', 'label counter'], optional: true },
    { name: 'occasion', label: 'When', kind: 'choice', options: ['start', 'every N packs', 'end', 'after a stop'], optional: true },
    { name: 'wrongRejected', label: 'The pack with a wrong code was rejected', kind: 'yes-no' },
    { name: 'missingRejected', label: 'The pack with no or an unreadable code was rejected', kind: 'yes-no' },
    { name: 'goodAccepted', label: 'The good pack was accepted', kind: 'yes-no' },
  ],
  settings: [],
  calcs: [
    { name: 'challenge', label: 'Camera rejects bad codes', template: 'C4', args: { question: 'Camera challenge', answers: ['$wrongRejected', '$missingRejected', '$goodAccepted'], expected: ['yes'] } },
  ],
};
