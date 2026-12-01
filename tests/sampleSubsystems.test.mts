/**
 * Badges of a sample in the Link Sample From StraboSamples list (src/utils/sampleSubsystems.ts).
 *
 *   npm run test:sample-subsystems
 */

import { SAMPLE_SUBSYSTEM_LABELS, fieldOriginLines, subsystemsOfListedSample } from '../src/utils/sampleSubsystems.ts';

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

// Where a Field sample comes from (project / dataset), under its name in the list
check('project and dataset', same(fieldOriginLines({ field_origins: [{ project_name: 'Ashland 2024', dataset_name: 'Traverse 1' }] }),
  ['StraboField: Ashland 2024 / Traverse 1']));
check('two projects: two lines', same(fieldOriginLines({ field_origins: [{ project_name: 'A', dataset_name: 'd1' }, { project_name: 'B', dataset_name: 'd2' }] }),
  ['StraboField: A / d1', 'StraboField: B / d2']));
check('the same project and dataset once', fieldOriginLines({ field_origins: [{ project_name: 'A', dataset_name: 'd' }, { project_name: ' A ', dataset_name: 'd' }] }).length === 1);
check('a missing dataset name', same(fieldOriginLines({ field_origins: [{ project_name: 'A', dataset_name: '' }] }), ['StraboField: A']));
check('no names: no line', same(fieldOriginLines({ field_origins: [{ project_name: null, dataset_name: ' ' }] }), []));
check('an older server (no field_origins): no line', same(fieldOriginLines({}), []) && same(fieldOriginLines({ field_origins: null }), []));

console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASSED (${passes} checks)`);
process.exit(failures ? 1 : 0);
