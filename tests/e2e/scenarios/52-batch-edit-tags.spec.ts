/**
 * Edit n Spots (Spot > Edit Selected Spots...) changes the tags of every
 * selected spot (2026-12-03): Tags to Add go on every spot, Tags to Remove
 * come off every spot that has them, a spot's other tags stay, one undo
 * step. Tags to Remove lists only tags a selected spot has; a tag chosen in
 * one list leaves the other.
 */

import { test, expect } from '../lib/test';
import { ACCOUNTS, type Copy } from '../lib/copy';
import { openSmz, viewMicrograph } from '../lib/actions';

function spotTags(copy: Copy, micrographId: string): Promise<string[][]> {
  return copy.state(new Function('e', `
    const m = e.app.getState().micrographIndex.get(${JSON.stringify(micrographId)});
    return (m?.spots ?? []).map((s) => s.tags ?? []);`) as never) as Promise<string[][]>;
}

async function openBatchEdit(copy: Copy, spotIds: string[]) {
  await copy.state(new Function('e', `
    const s = e.app.getState();
    s.clearSpotSelection();
    for (const id of ${JSON.stringify(spotIds)}) s.selectSpot(id, true);`) as never);
  await copy.menu('Spot', 'Edit Selected Spots...');
  const dialog = copy.page.getByRole('dialog', { name: `Edit ${spotIds.length} Spots` });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('tags are added to and removed from every selected spot, other tags stay, one undo step', async ({ launch, project }) => {
  const p = await project('E2E Batch Tags', ['Grain 1', 'Grain 2', 'Grain 3', 'Grain 4']);
  const ana = await launch('Ana', ACCOUNTS.ana, { login: false });
  await openSmz(ana, p.smzPath, p.id);
  await viewMicrograph(ana, p.micrographId);
  const [g1, g2, g3, g4] = p.spots;
  await ana.state(new Function('e', `
    const st = e.app.getState();
    for (const [id, name] of [['tag-rim', 'Garnet rim'], ['tag-dated', 'Dated'], ['tag-check', 'Check again'], ['tag-unused', 'Unused']]) {
      st.createTag({ id, name, tagType: 'other', fillColor: '#aa3333', lineColor: '#000000', transparency: 100, tagSize: 10, spotIDs: [] });
    }
    st.addTagToSpot('tag-rim', ${JSON.stringify(g1.id)});
    st.addTagToSpot('tag-dated', ${JSON.stringify(g1.id)});
    st.addTagToSpot('tag-dated', ${JSON.stringify(g2.id)});`) as never);
  await ana.page.waitForTimeout(600); // its own undo step (bursts end after 300 ms quiet)

  await ana.caption('selects all three spots, opens Edit 3 Spots, ticks Tags');
  const dialog = await openBatchEdit(ana, [g1.id, g2.id, g3.id]);
  const apply = dialog.getByRole('button', { name: 'Apply to 3 Spots' });
  await dialog.getByRole('checkbox', { name: 'Tags' }).check();
  await expect(apply).toBeDisabled(); // no tag chosen yet
  const add = dialog.getByRole('combobox', { name: 'Tags to Add' });
  const remove = dialog.getByRole('combobox', { name: 'Tags to Remove' });

  await ana.caption('Tags to Remove lists only tags a selected spot has, and no + New Tag line');
  await remove.click();
  await expect(ana.page.getByRole('option')).toHaveText(['Garnet rim', 'Dated']);
  await ana.page.getByRole('option', { name: 'Dated' }).click();
  await expect(apply).toBeEnabled();

  await ana.caption('a tag chosen in Tags to Add leaves Tags to Remove');
  await add.click();
  await ana.page.getByRole('option', { name: 'Dated' }).click();
  await expect(dialog.getByRole('button', { name: 'Dated' })).toHaveCount(1);
  await remove.click();
  await ana.page.getByRole('option', { name: 'Dated' }).click();
  await expect(dialog.getByRole('button', { name: 'Dated' })).toHaveCount(1);
  await expect(apply).toBeEnabled();

  await ana.caption('adds Check again, removes Dated');
  await add.click();
  await ana.page.getByRole('option', { name: 'Check again' }).click();
  await apply.click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => spotTags(ana, p.micrographId)).toEqual([
    ['tag-rim', 'tag-check'],
    ['tag-check'],
    ['tag-check'],
    [],
  ]);

  await ana.caption('one Undo puts every spot\'s tags back');
  await ana.menu('Edit', 'Undo');
  await expect.poll(() => spotTags(ana, p.micrographId)).toEqual([['tag-rim', 'tag-dated'], ['tag-dated'], [], []]);

  await ana.caption('spots with no tags: nothing to remove');
  const none = await openBatchEdit(ana, [g3.id, g4.id]);
  await none.getByRole('checkbox', { name: 'Tags' }).check();
  await expect(none.getByText('The selected spots have no tags.')).toBeVisible();
  await none.getByRole('button', { name: 'Cancel' }).click();
});
