/**
 * Badges of a sample in the Link Sample From StraboSamples list (src/utils/sampleSubsystems.ts).
 *
 *   npm run test:sample-subsystems
 */

import { SAMPLE_SUBSYSTEM_LABELS, fieldOriginLines, linkHoldersById, subsystemsOfListedSample } from '../src/utils/sampleSubsystems.ts';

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

// Which sample of the project holds a link (the line under a row that cannot be picked)
{
  // Christine's project: two samples named AP-585E, one micrograph each
  const datasets = [{
    samples: [
      { id: '1795502022862', sampleID: 'AP-585E', name: '', micrographs: [{ name: 'AP585E-contact' }] },
      { id: 'host-uuid', sampleID: 'AP-585E', name: '', micrographs: [{ name: 'AP585E-host' }] },
      { id: '1795502022873', sampleID: 'AP-79', micrographs: [{ name: 'AP79' }, { name: 'AP91' }, { name: 'AP585A' }] },
      { id: 'two', name: 'Two', micrographs: [{ name: 'a' }, { name: 'b' }] },
      { id: 'empty', label: 'Empty', micrographs: [] },
      { id: 'noname', name: ' ', micrographs: null },
    ],
  }, { samples: null }];
  const holders = linkHoldersById(datasets, 'host-uuid');
  check('the sample being edited is not a holder', !holders.has('host-uuid') && holders.size === 5);
  check('names the sample and its micrograph', holders.get('1795502022862') ===
    'Linked to another sample in this project: AP-585E (micrograph AP585E-contact)', holders.get('1795502022862'));
  check('three micrographs: two names and the rest counted', holders.get('1795502022873') ===
    'Linked to another sample in this project: AP-79 (micrographs AP79, AP91 and 1 more)', holders.get('1795502022873'));
  check('two micrographs', holders.get('two') === 'Linked to another sample in this project: Two (micrographs a and b)', holders.get('two'));
  check('no micrographs: the name alone', holders.get('empty') === 'Linked to another sample in this project: Empty', holders.get('empty'));
  check('no name', holders.get('noname') === 'Linked to another sample in this project: a sample with no name', holders.get('noname'));
  check('New Sample: every sample is a holder', linkHoldersById(datasets).size === 6);
  check('no project', linkHoldersById(undefined).size === 0 && linkHoldersById(null).size === 0);
}

console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASSED (${passes} checks)`);
process.exit(failures ? 1 : 0);
