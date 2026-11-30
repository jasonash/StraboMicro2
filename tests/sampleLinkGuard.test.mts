/**
 * When Edit Sample may change a sample's StraboSamples link (src/utils/sampleLinkGuard.ts).
 *
 *   npm run test:sample-link-guard
 */

import { hasPlacedMicrographs, linkChangeBlockedReason } from '../src/utils/sampleLinkGuard.ts';
import type { MicrographMetadata } from '../src/types/project-types.ts';

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else {
    failures++;
    console.log(`  FAIL  ${label}\n        ${JSON.stringify(detail)}`);
  }
}
const m = (id: string, parentID?: string): MicrographMetadata => ({ id, name: id, ...(parentID !== undefined ? { parentID } : {}) }) as MicrographMetadata;

const flat = { micrographs: [m('a'), m('b')] };
const nested = { micrographs: [m('a'), m('b', 'a')] };
const dangling = { micrographs: [m('a'), m('b', 'not-in-this-sample'), m('c', '')] };

check('micrographs side by side: none placed', !hasPlacedMicrographs(flat));
check('one placed on another: placed', hasPlacedMicrographs(nested));
check('a parentID naming no micrograph of the sample nests nothing', !hasPlacedMicrographs(dangling));
check('no sample, no micrographs', !hasPlacedMicrographs(null) && !hasPlacedMicrographs({}) && !hasPlacedMicrographs({ micrographs: [] }));

check('synced + placed: blocked, with the reason', (linkChangeBlockedReason(nested, true) ?? '').includes('placed on other micrographs'),
  linkChangeBlockedReason(nested, true));
check('synced, none placed: allowed', linkChangeBlockedReason(flat, true) === null);
check('not synced: allowed even with placed micrographs', linkChangeBlockedReason(nested, false) === null);
check('no sample: allowed', linkChangeBlockedReason(null, true) === null);

console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASSED (${passes} checks)`);
process.exit(failures ? 1 : 0);
