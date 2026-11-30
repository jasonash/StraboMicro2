/**
 * Badges of a sample in the Link Sample From StraboSamples list (src/utils/sampleSubsystems.ts).
 *
 *   npm run test:sample-link-guard
 */

import { SAMPLE_SUBSYSTEM_LABELS, subsystemsOfListedSample } from '../src/utils/sampleSubsystems.ts';

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else {
    failures++;
    console.log(`  FAIL  ${label}\n        ${JSON.stringify(detail)}`);
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

check('a Field sample', same(subsystemsOfListedSample({ has_field_data: true, has_micro_data: false, has_experimental_data: false }), ['field']));
check('a sample a Micro upload put there', same(subsystemsOfListedSample({ has_field_data: false, has_micro_data: true }), ['micro']));
check('all three, in a fixed order', same(subsystemsOfListedSample({ has_experimental_data: true, has_micro_data: true, has_field_data: true }),
  ['field', 'micro', 'experimental']));
check('a server that sends no flags: no badges', same(subsystemsOfListedSample({}), []));
check('null flags: no badges', same(subsystemsOfListedSample({ has_field_data: null, has_micro_data: null, has_experimental_data: null }), []));
check('labels', SAMPLE_SUBSYSTEM_LABELS.field === 'StraboField' && SAMPLE_SUBSYSTEM_LABELS.micro === 'StraboMicro' &&
  SAMPLE_SUBSYSTEM_LABELS.experimental === 'StraboExperimental');

console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASSED (${passes} checks)`);
process.exit(failures ? 1 : 0);
