/**
 * Unit tests of moving a micrograph to another sample (src/utils/moveMicrograph.ts: what moves
 * together, where it can go, the move itself, the dialog's sentence).
 *
 *   npm run test:move-micrograph
 */

import {
  moveEmptiesSample,
  moveMicrographToSample,
  moveTargets,
  moveUnitOf,
  moveUnitText,
  sampleDisplayName,
  sampleOfMicrograph,
} from '@/utils/moveMicrograph';
import type { MicrographMetadata, ProjectMetadata, SampleMetadata } from '@/types/project-types';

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

const micro = (id: string, extra: Partial<MicrographMetadata> = {}): MicrographMetadata => ({ id, name: id, ...extra });

function project(): ProjectMetadata {
  return {
    id: 'P',
    name: 'p',
    datasets: [{
      id: 'D1', name: 'Thin sections',
      samples: [
        // Christine's two samples of one name, one micrograph each
        { id: 'contact', name: '', sampleID: 'AP-585E', micrographs: [micro('AP585E-contact', { spots: [{ id: 'S1', name: 's' }] })] },
        { id: 'host', name: '', sampleID: 'AP-585E', micrographs: [micro('AP585E-host')] },
        // A PPL/XPL pair, micrographs placed on each (two deep on the PPL), and one more on its own
        { id: 'nest', name: 'Nest', micrographs: [
          micro('ppl', { siblingImageId: 'xpl', isPrimarySibling: true }),
          micro('on-ppl', { parentID: 'ppl' }),
          micro('alone'),
          micro('xpl', { siblingImageId: 'ppl', isPrimarySibling: false }),
          micro('on-on-ppl', { parentID: 'on-ppl' }),
          micro('on-xpl', { parentID: 'xpl' }),
        ] },
      ],
    }, {
      id: 'D2', name: 'Other', samples: [{ id: 'far', name: 'Far', micrographs: null }],
    }],
  };
}
const sampleIn = (p: ProjectMetadata, id: string): SampleMetadata | undefined =>
  (p.datasets ?? []).flatMap((d) => d.samples ?? []).find((s) => s.id === id);
const idsOf = (p: ProjectMetadata, id: string) => (sampleIn(p, id)?.micrographs ?? []).map((m) => m.id);

// Where a micrograph is, and where it can go
{
  const p = project();
  check('finds the sample and its dataset', sampleOfMicrograph(p, 'on-xpl')?.sample.id === 'nest' && sampleOfMicrograph(p, 'on-xpl')?.datasetName === 'Thin sections');
  check('an unknown micrograph has no sample', sampleOfMicrograph(p, 'nope') === null && sampleOfMicrograph(null, 'ppl') === null);
  check('targets: every other sample, in tree order', same(moveTargets(p, 'AP585E-host').map((t) => t.sample.id), ['contact', 'nest', 'far']));
  check('a sample is named as in the tree', sampleDisplayName({ name: '', sampleID: 'AP-585E' }) === 'AP-585E' &&
    sampleDisplayName({ name: 'N', sampleID: 'S' }) === 'N' && sampleDisplayName({}) === 'Unnamed Sample');
}

// What moves together
{
  const nest = sampleIn(project(), 'nest');
  const unit = moveUnitOf(nest, 'ppl');
  check('a pair takes the sibling and everything placed on both, in the sample order',
    same(unit?.micrographs.map((m) => m.id), ['ppl', 'on-ppl', 'xpl', 'on-on-ppl', 'on-xpl']), unit?.micrographs.map((m) => m.id));
  check('the sibling is named, three are placed on the pair', unit?.sibling?.id === 'xpl' && unit?.placedCount === 3);
  check('asked from the hidden sibling: the same unit', same(moveUnitOf(nest, 'xpl')?.micrographs.map((m) => m.id), ['ppl', 'on-ppl', 'xpl', 'on-on-ppl', 'on-xpl']));
  check('a micrograph on its own moves alone', same(moveUnitOf(nest, 'alone')?.micrographs.map((m) => m.id), ['alone']) && moveUnitOf(nest, 'alone')?.placedCount === 0);
  check('a micrograph placed on another cannot move alone', moveUnitOf(nest, 'on-ppl') === null && moveUnitOf(nest, 'on-on-ppl') === null);
  check('not in the sample: nothing', moveUnitOf(nest, 'AP585E-host') === null && moveUnitOf(null, 'ppl') === null);

  // A sibling that is itself placed on a micrograph outside the unit would split a nest
  const split: SampleMetadata = { id: 's', name: 's', micrographs: [
    micro('a', { siblingImageId: 'b', isPrimarySibling: true }), micro('base'),
    micro('b', { siblingImageId: 'a', isPrimarySibling: false, parentID: 'base' }),
  ] };
  check('a unit that would leave part of a nest behind cannot move', moveUnitOf(split, 'a') === null);

  check('empties its sample: the only micrograph', moveEmptiesSample(sampleIn(project(), 'host'), moveUnitOf(sampleIn(project(), 'host'), 'AP585E-host')));
  check('does not empty a sample with more in it', !moveEmptiesSample(nest, unit) && !moveEmptiesSample(nest, null));
}

// The dialog's sentence
{
  const nest = sampleIn(project(), 'nest');
  const text = (id: string) => { const u = moveUnitOf(nest, id); return u ? moveUnitText(u) : null; };
  check('alone', text('alone') === 'alone will move.', text('alone'));
  check('pair with placed micrographs', text('ppl') === 'ppl and its PPL/XPL sibling xpl and the 3 micrographs placed on them will move.', text('ppl'));
  const one: SampleMetadata = { id: 's', name: 's', micrographs: [micro('base'), micro('top', { parentID: 'base' })] };
  const u = moveUnitOf(one, 'base');
  check('one placed micrograph', !!u && moveUnitText(u) === 'base and the micrograph placed on it will move.', u && moveUnitText(u));
  const pair: SampleMetadata = { id: 's', name: 's', micrographs: [micro('p', { siblingImageId: 'x' }), micro('x', { siblingImageId: 'p' })] };
  const pu = moveUnitOf(pair, 'p');
  check('a pair with nothing on it', !!pu && moveUnitText(pu) === 'p and its PPL/XPL sibling x will move.', pu && moveUnitText(pu));
}

// The move
{
  // Christine: host joins contact, the emptied sample goes
  const p = project();
  const out = moveMicrographToSample(p, 'AP585E-host', 'contact', true);
  check('host moved to the end of contact', same(idsOf(p, 'contact'), ['AP585E-contact', 'AP585E-host']), idsOf(p, 'contact'));
  check('the emptied sample was deleted', sampleIn(p, 'host') === undefined && out?.sourceDeleted === true &&
    same(out?.moved, ['AP585E-host']) && out?.fromSampleId === 'host' && out?.toSampleId === 'contact');
  check('spots of the sample it joined are untouched', sampleIn(p, 'contact')?.micrographs?.[0]?.spots?.length === 1);

  // Without the checkbox the empty sample stays
  const q = project();
  const kept = moveMicrographToSample(q, 'AP585E-host', 'contact', false);
  check('unticked: the empty sample stays', same(idsOf(q, 'host'), []) && sampleIn(q, 'host') !== undefined && kept?.sourceDeleted === false);

  // A pair with its nest, to a sample of another dataset that had no micrograph list
  const r = project();
  const moved = moveMicrographToSample(r, 'ppl', 'far', true);
  check('the whole unit arrives in its old order', same(idsOf(r, 'far'), ['ppl', 'on-ppl', 'xpl', 'on-on-ppl', 'on-xpl']), idsOf(r, 'far'));
  check('what was not part of it stays, and its sample is not deleted', same(idsOf(r, 'nest'), ['alone']) && moved?.sourceDeleted === false);
  check('placements and the pair are unchanged', sampleIn(r, 'far')?.micrographs?.[1]?.parentID === 'ppl' &&
    sampleIn(r, 'far')?.micrographs?.[2]?.siblingImageId === 'ppl');

  // Refusals leave the project as it was
  const s = project();
  const before = JSON.stringify(s);
  check('a placed micrograph: refused', moveMicrographToSample(s, 'on-ppl', 'far', false) === null);
  check('to its own sample: refused', moveMicrographToSample(s, 'ppl', 'nest', false) === null);
  check('to a sample that is not there: refused', moveMicrographToSample(s, 'ppl', 'gone', false) === null);
  check('an unknown micrograph: refused', moveMicrographToSample(s, 'nope', 'far', false) === null);
  check('refusals change nothing', JSON.stringify(s) === before);
}

console.log(failures ? `\n${failures} FAILED (${passes} passed)` : `\nALL PASSED (${passes} checks)`);
process.exit(failures ? 1 : 0);
