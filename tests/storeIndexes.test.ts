/**
 * Every store action that writes a new project keeps both lookup indexes on
 * that project (src/store/helpers.ts projectIndexes). Before, deleting or
 * editing spots rebuilt only spotIndex, so readers of micrographIndex (the
 * Grain Size summary and analysis) kept counting deleted grains.
 *
 *   npm run test:store-indexes
 */

import './nodeLocalStorage';
import { useAppStore } from '@/store/useAppStore';
import type { ProjectMetadata } from '@/types/project-types';

let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else {
    failures++;
    console.log(`  FAIL  ${label}\n        ${JSON.stringify(detail)}`);
  }
}

const square = (x: number, y: number) => [{ X: x, Y: y }, { X: x + 10, Y: y }, { X: x + 10, Y: y + 10 }, { X: x, Y: y + 10 }];
const grain = (id: string, x: number) => ({
  id, name: id, geometryType: 'polygon', points: square(x, 0), tags: ['T1'],
});

function project(): ProjectMetadata {
  return {
    id: 'P', name: 'p',
    tags: [{ id: 'T1', name: 't1' }, { id: 'T2', name: 't2' }],
    groups: [{ id: 'G1', name: 'g1', micrographs: ['M1'] }],
    datasets: [{
      id: 'D1', name: 'd',
      samples: [{
        id: 'A1', name: 's',
        micrographs: [{
          id: 'M1', name: 'm1', width: 1000, height: 1000, scalePixelsPerCentimeter: 1000,
          spots: [grain('S1', 0), grain('S2', 20), grain('S3', 40), grain('S4', 60)],
        }],
      }],
    }],
  } as unknown as ProjectMetadata;
}

/** Both indexes hold exactly the objects in the current project */
function indexesMatch(label: string) {
  const s = useAppStore.getState();
  const micros = s.project!.datasets![0].samples![0].micrographs!;
  const m = micros[0];
  check(`${label}: micrographIndex holds the project's micrograph`, s.micrographIndex.get(m.id) === m);
  const spots = m.spots || [];
  check(`${label}: spotIndex holds the project's spots`,
    spots.every((sp) => s.spotIndex.get(sp.id) === sp) && s.spotIndex.size === spots.length,
    { index: [...s.spotIndex.keys()], project: spots.map((sp) => sp.id) });
}
const indexedSpotIds = () => (useAppStore.getState().micrographIndex.get('M1')?.spots || []).map((s) => s.id);
const reset = () => useAppStore.getState().loadProject(project(), null);

reset();
indexesMatch('load');

// Jason's case (2026-10-25): delete every grain one by one
reset();
for (const id of ['S1', 'S2', 'S3', 'S4']) useAppStore.getState().deleteSpot(id);
check('deleteSpot x4: micrographIndex has no spots left', indexedSpotIds().length === 0, indexedSpotIds());
indexesMatch('deleteSpot');

reset();
useAppStore.getState().batchDeleteSpots(['S1', 'S2']);
check('batchDeleteSpots: micrographIndex drops them', JSON.stringify(indexedSpotIds()) === '["S3","S4"]', indexedSpotIds());
indexesMatch('batchDeleteSpots');

reset();
useAppStore.getState().clearAllSpots('M1');
check('clearAllSpots: micrographIndex empty', indexedSpotIds().length === 0, indexedSpotIds());
indexesMatch('clearAllSpots');

reset();
useAppStore.getState().updateSpotData('S1', { name: 'renamed' });
check('updateSpotData: micrographIndex sees the new name',
  useAppStore.getState().micrographIndex.get('M1')?.spots?.[0].name === 'renamed');
indexesMatch('updateSpotData');

reset();
useAppStore.getState().batchUpdateSpots(['S1', 'S2'], { color: '#ff0000' });
indexesMatch('batchUpdateSpots');

// Edit n Spots: each spot its own changes, one store write
reset();
{
  let writes = 0;
  const stop = useAppStore.subscribe(() => { writes++; });
  const before = useAppStore.getState().project;
  useAppStore.getState().updateSpotsData({ S1: { color: '#ff0000' }, S3: { opacity: 20, tags: ['T2'] }, gone: { color: '#000000' } });
  stop();
  const spots = useAppStore.getState().micrographIndex.get('M1')?.spots || [];
  check('updateSpotsData: one store write', writes === 1, writes);
  check('updateSpotsData: each spot gets its own changes',
    spots[0].color === '#ff0000' && spots[2].opacity === 20 && JSON.stringify(spots[2].tags) === '["T2"]', spots);
  check('updateSpotsData: other spots and other fields stay',
    spots[1].color === undefined && spots[3].opacity === undefined && JSON.stringify(spots[0].tags) === '["T1"]', spots);
  check('updateSpotsData: marks the project changed', useAppStore.getState().isDirty === true);
  check('updateSpotsData: the project before is not touched',
    before?.datasets?.[0].samples?.[0].micrographs?.[0].spots?.[0].color === undefined);
  indexesMatch('updateSpotsData');

  let none = 0;
  const stopNone = useAppStore.subscribe(() => { none++; });
  const same = useAppStore.getState().project;
  useAppStore.getState().updateSpotsData({});
  useAppStore.getState().updateSpotsData({ gone: { color: '#000000' } });
  stopNone();
  check('updateSpotsData: nothing to change leaves the project as it is', useAppStore.getState().project === same && none <= 2, none);
}

// The tag's spot checklist: on some spots, off others, one store write
reset();
{
  let writes = 0;
  const stop = useAppStore.subscribe(() => { writes++; });
  useAppStore.getState().changeTagOnSpots('T2', ['S1', 'S2'], []);
  useAppStore.getState().changeTagOnSpots('T1', [], ['S2', 'S3']);
  stop();
  const tags = (useAppStore.getState().micrographIndex.get('M1')?.spots || []).map((s) => (s.tags || []).join('+'));
  check('changeTagOnSpots: two calls, two store writes', writes === 2, writes);
  check('changeTagOnSpots: tag put on and taken off the named spots only', JSON.stringify(tags) === '["T1+T2","T2","","T1"]', tags);
  indexesMatch('changeTagOnSpots');
  const same = useAppStore.getState().project;
  useAppStore.getState().changeTagOnSpots('T2', [], []);
  useAppStore.getState().changeTagOnSpots('T2', ['gone'], ['gone too']);
  check('changeTagOnSpots: nothing to change leaves the project as it is', useAppStore.getState().project === same);
}

// Several micrographs, each its own changes, one store write
reset();
{
  let writes = 0;
  const stop = useAppStore.subscribe(() => { writes++; });
  useAppStore.getState().updateMicrographsMetadata({ M1: { opacity: 0.4 }, gone: { opacity: 0.1 } });
  stop();
  const m = useAppStore.getState().micrographIndex.get('M1');
  check('updateMicrographsMetadata: one store write', writes === 1, writes);
  check('updateMicrographsMetadata: changed, other fields stay', m?.opacity === 0.4 && m?.name === 'm1' && (m?.spots || []).length === 4, m);
  indexesMatch('updateMicrographsMetadata');
  const same = useAppStore.getState().project;
  useAppStore.getState().updateMicrographsMetadata({ gone: { opacity: 0.1 } });
  check('updateMicrographsMetadata: nothing to change leaves the project as it is', useAppStore.getState().project === same);
}

reset();
{
  let writes = 0;
  const stop = useAppStore.subscribe(() => { writes++; });
  useAppStore.getState().setMicrographsVisible(new Map([['M1', false], ['gone', true]]));
  stop();
  check('setMicrographsVisible: one store write, micrograph hidden',
    writes === 1 && useAppStore.getState().micrographIndex.get('M1')?.isMicroVisible === false, writes);
  indexesMatch('setMicrographsVisible');
}

reset();
useAppStore.getState().startEditingSpot('S1', square(0, 0));
useAppStore.getState().updateEditingGeometry(square(500, 500));
useAppStore.getState().saveEditingGeometry();
indexesMatch('saveEditingGeometry');

reset();
useAppStore.getState().addTagToSpot('T2', 'S1');
indexesMatch('addTagToSpot');
useAppStore.getState().removeTagFromSpot('T2', 'S1');
indexesMatch('removeTagFromSpot');
useAppStore.getState().deleteTag('T1');
check('deleteTag: spots in micrographIndex lose the tag',
  (useAppStore.getState().micrographIndex.get('M1')?.spots || []).every((s) => !(s.tags || []).includes('T1')));
indexesMatch('deleteTag');
useAppStore.getState().createTag({ id: 'T3', name: 't3' } as never);
indexesMatch('createTag');
useAppStore.getState().updateTag('T3', { name: 't3b' } as never);
indexesMatch('updateTag');

reset();
useAppStore.getState().createGroup({ id: 'G2', name: 'g2', micrographs: [] } as never);
indexesMatch('createGroup');
useAppStore.getState().deleteGroup('G2');
indexesMatch('deleteGroup');
useAppStore.getState().reorderDatasets(['D1']);
indexesMatch('reorderDatasets');
useAppStore.getState().reorderSamples('D1', ['A1']);
indexesMatch('reorderSamples');

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
