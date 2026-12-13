/**
 * Manual figures for 2.0.68: the Edit n Spots dialog with its Tags row
 * (section 5, Editing Several Spots at Once; retakes batch-edit-panel) and
 * the Apply Preset menu of a spot ending with New Preset... (section 7,
 * Applying Presets; apply-preset-menu). The image is the Image Stitcher's demo
 * mosaic (~/Desktop/ImageStitcherPrototype/handheld-mosaic.jpg, or
 * MANUAL_TAGS_IMAGE); the project is built here.
 *
 *   npm run manual:screenshots -- release2068
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { test, expect } from '../e2e/lib/test';
import { ACCOUNTS } from '../e2e/lib/copy';
import { makeProject } from '../e2e/lib/fixtures';
import { openSmz, viewMicrograph } from '../e2e/lib/actions';
import { setWindowSize, settle, shot, shotRect, unionBox } from './lib';

const IMAGE = process.env.MANUAL_TAGS_IMAGE
  || path.join(os.homedir(), 'Desktop', 'ImageStitcherPrototype', 'handheld-mosaic.jpg');

test('2.0.68 Edit n Spots tags, Apply Preset > New Preset...', async ({ launch, runDir }) => {
  if (!fs.existsSync(IMAGE)) throw new Error(`image missing: ${IMAGE} (set MANUAL_TAGS_IMAGE)`);
  const base = await sharp(IMAGE).resize({ width: 2400, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
  const { width = 0, height = 0 } = await sharp(base).metadata();
  const p = await makeProject(`${runDir}/fixtures`, 'Thin Section Demo', ['Garnet 1', 'Garnet 2', 'Garnet 3'], {
    overviewImage: base,
    overview: { name: 'GB-07 host', width, height, imageWidth: width, imageHeight: height },
  });

  const ana = await launch('Ana', ACCOUNTS.ana, { login: false });
  await setWindowSize(ana, 1500, 950);
  await openSmz(ana, p.smzPath, p.id);
  await viewMicrograph(ana, p.micrographId);
  const page = ana.page;
  const ids = p.spots.map((s) => s.id);

  await ana.state(new Function('e', `
    const st = e.app.getState();
    const tag = (id, name, fillColor) => st.createTag({ id, name, tagType: 'other', fillColor, lineColor: '#000000', transparency: 100, tagSize: 10, spotIDs: [] });
    tag('tag-rim', 'Garnet rim', '#c62828');
    tag('tag-dated', 'Dated', '#1565c0');
    tag('tag-check', 'Check again', '#f9a825');
    const ids = ${JSON.stringify(ids)};
    st.addTagToSpot('tag-check', ids[0]);
    st.addTagToSpot('tag-check', ids[1]);
    st.addTagToSpot('tag-rim', ids[0]);
    const now = new Date().toISOString();
    st.createPreset({ id: 'preset-garnet', name: 'Garnet porphyroblast', createdAt: now, modifiedAt: now,
      data: { color: '#c62828', mineralogy: { minerals: [{ name: 'Garnet', operator: 'eq', percentage: 100 }] }, tags: ['tag-rim'] } }, 'project');
    st.createPreset({ id: 'preset-matrix', name: 'Quartz matrix', createdAt: now, modifiedAt: now,
      data: { color: '#1565c0', mineralogy: { minerals: [{ name: 'Quartz', operator: 'eq', percentage: 100 }] } } }, 'project');
    st.clearSpotSelection();
    for (const id of ids) st.selectSpot(id, true);`) as never);
  await settle(ana, 800);

  // ---- Edit 3 Spots with Tags checked: one tag to add, one to remove
  await ana.menu('Spot', 'Edit Selected Spots...');
  const dialog = page.getByRole('dialog', { name: 'Edit 3 Spots' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('checkbox', { name: 'Tags' }).check();
  await dialog.getByRole('combobox', { name: 'Tags to Add' }).click();
  await page.getByRole('option', { name: 'Dated', exact: true }).click();
  await dialog.getByRole('combobox', { name: 'Tags to Remove' }).click();
  await page.getByRole('option', { name: 'Check again', exact: true }).click();
  await dialog.getByText('Check the fields you want to update').click(); // closes the list
  await settle(ana, 500);
  await shot(ana, 'batch-edit-panel', dialog, 0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();

  // ---- Apply Preset menu of a spot, ending with New Preset...
  await ana.state(new Function('e', `
    const st = e.app.getState();
    st.clearSpotSelection();
    return st.selectActiveSpot(${JSON.stringify(ids[0])});`) as never);
  await expect(page.getByText('Spot Details')).toBeVisible();
  const button = page.getByRole('button', { name: 'Apply Preset' });
  // Measured before the menu opens: behind an open menu the button is hidden from role lookups
  const buttonBox = await button.boundingBox();
  if (!buttonBox) throw new Error('Apply Preset button not visible');
  await button.click();
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem', { name: 'New Preset...' })).toBeVisible();
  await settle(ana, 500);
  const menuBox = await unionBox(menu);
  const left = Math.min(buttonBox.x, menuBox.x) - 12;
  const top = buttonBox.y - 12;
  const right = Math.max(buttonBox.x + buttonBox.width, menuBox.x + menuBox.width) + 12;
  const bottom = menuBox.y + menuBox.height + 12;
  await shotRect(ana, 'apply-preset-menu', { x: left, y: top, width: right - left, height: bottom - top });
  await page.keyboard.press('Escape');
});
