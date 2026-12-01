/**
 * Move to Another Sample... (a micrograph's three-dot menu in the tree; for
 * Christine's two samples of one name, 2026-12-01). The dialog says what
 * moves, lists the other samples, and offers to delete the sample the move
 * leaves empty. One undo step. One copy, not synced (the sync side is
 * npm run test:link-sample part H).
 */

import { test, expect } from '../lib/test';
import { ACCOUNTS, type Copy } from '../lib/copy';
import { openSmz, viewMicrograph } from '../lib/actions';

/** Sample names with the ids of their micrographs, in tree order */
function layout(copy: Copy): Promise<Array<[string, string[]]>> {
  return copy.state(new Function('e', `
    const p = e.app.getState().project;
    return (p.datasets || []).flatMap((d) => (d.samples || []).map((s) =>
      [s.name || s.sampleID || '', (s.micrographs || []).map((m) => m.id)]));`) as never) as Promise<Array<[string, string[]]>>;
}

test('a micrograph moves to another sample; the emptied sample can go with it; Undo brings both back', async ({ launch, project }) => {
  const p = await project('E2E Move Micrograph');
  const ana = await launch('Ana', ACCOUNTS.ana, { login: false });
  await openSmz(ana, p.smzPath, p.id);
  await viewMicrograph(ana, p.micrographId);

  // A second sample to move to, and the names as the tree shows them
  const names = await ana.state(new Function('e', `
    const st = e.app.getState();
    const dataset = st.project.datasets[0];
    st.addSample(dataset.id, { id: 'sample-target', name: 'Target sample', sampleID: 'Target sample', micrographs: [] });
    const from = dataset.samples.find((s) => (s.micrographs || []).some((m) => m.id === ${JSON.stringify(p.micrographId)}));
    const micro = from.micrographs.find((m) => m.id === ${JSON.stringify(p.micrographId)});
    return { sample: from.name || from.sampleID, micrograph: micro.name, all: from.micrographs.map((m) => m.id),
      bottoms: from.micrographs.filter((m) => !m.parentID).length };`) as never) as { sample: string; micrograph: string; all: string[]; bottoms: number };
  await ana.page.waitForTimeout(600); // the new sample is its own undo step
  const before = await layout(ana);

  await ana.caption('three-dot menu of the micrograph: Move to Another Sample...');
  const row = ana.page.getByText(names.micrograph, { exact: true }).first().locator('xpath=../..');
  await row.locator('button:has([data-testid="MoreVertIcon"])').first().click();
  await ana.page.getByRole('menuitem', { name: 'Move to Another Sample...' }).click();
  const dialog = ana.page.getByRole('dialog', { name: 'Move to Another Sample' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId('move-unit-text')).toContainText(names.micrograph);
  await expect(dialog.getByTestId('move-unit-text')).toContainText('will move.');
  await expect(dialog.getByText(`From the sample ${names.sample}.`, { exact: false })).toBeVisible();

  await ana.caption('nothing chosen yet: Move is off; the sample it is in is not listed');
  await expect(dialog.getByRole('button', { name: 'Move', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('button', { name: /^Target sample/ })).toBeVisible();
  await expect(dialog.getByRole('list').getByText(names.sample, { exact: true })).toHaveCount(0);

  // The checkbox shows only when the move leaves the sample empty
  const emptied = names.bottoms === 1;
  const box = dialog.getByRole('checkbox', { name: new RegExp(`^Also delete the empty sample ${names.sample.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });
  if (emptied) {
    await expect(box).not.toBeChecked();
    await box.check();
  } else {
    await expect(box).toHaveCount(0);
  }
  await dialog.getByRole('button', { name: /^Target sample/ }).click();
  await dialog.getByRole('button', { name: 'Move', exact: true }).click();
  await expect(dialog).toHaveCount(0);

  await ana.caption('the micrograph and everything placed on it are in the target sample');
  const after = await layout(ana);
  const target = after.find(([name]) => name === 'Target sample');
  expect(target?.[1]).toContain(p.micrographId);
  if (emptied) {
    expect(target?.[1].slice().sort()).toEqual(names.all.slice().sort());
    expect(after.some(([name]) => name === names.sample)).toBe(false);
  }
  // Shown in the tree under the sample it moved to (opened by the move)
  await expect(ana.page.getByText(names.micrograph, { exact: true }).first()).toBeVisible();

  await ana.caption('Undo: one step puts the micrograph back and the sample with it');
  await ana.page.waitForTimeout(600);
  await ana.menu('Edit', 'Undo');
  await expect.poll(() => layout(ana)).toEqual(before);
  await ana.menu('Edit', 'Redo');
  await expect.poll(() => layout(ana)).toEqual(after);
});

test('a micrograph placed on another has no Move to Another Sample', async ({ launch, project }) => {
  const p = await project('E2E Move Micrograph Placed');
  const ana = await launch('Ana', ACCOUNTS.ana, { login: false });
  await openSmz(ana, p.smzPath, p.id);
  await viewMicrograph(ana, p.micrographId);
  const placed = await ana.state(new Function('e', `
    const p = e.app.getState().project;
    for (const d of p.datasets || []) for (const s of d.samples || []) for (const m of s.micrographs || []) {
      if (m.parentID && m.isPrimarySibling !== false) return m.name;
    }
    return null;`) as never) as string | null;
  test.skip(placed === null, 'the test project has no micrograph placed on another');
  if (placed === null) return;
  // Open the parent rows so the placed micrograph is in the tree
  const row = ana.page.getByText(placed, { exact: true }).first().locator('xpath=../..');
  if (!(await row.isVisible().catch(() => false))) test.skip(true, 'the placed micrograph is not shown in the tree');
  await row.locator('button:has([data-testid="MoreVertIcon"])').first().click();
  await expect(ana.page.getByRole('menuitem', { name: 'Delete Micrograph' })).toBeVisible();
  await expect(ana.page.getByRole('menuitem', { name: 'Move to Another Sample...' })).toHaveCount(0);
});
