/**
 * Manual figure for 2.0.67 (section 5, Editing Micrographs): the Move to
 * Another Sample dialog, for a micrograph whose sample the move leaves empty
 * (the checkbox shows). The image is the Image Stitcher's demo mosaic
 * (~/Desktop/ImageStitcherPrototype/handheld-mosaic.jpg, or MANUAL_TAGS_IMAGE).
 * The other samples' micrographs are entries only (the figure is the dialog).
 *
 *   npm run manual:screenshots -- release2067
 */

import fs from 'fs';
import os from 'os';
import path from 'path';
import sharp from 'sharp';
import { test, expect } from '../e2e/lib/test';
import { ACCOUNTS } from '../e2e/lib/copy';
import { makeProject } from '../e2e/lib/fixtures';
import { openSmz, viewMicrograph } from '../e2e/lib/actions';
import { setWindowSize, settle, shot } from './lib';

const IMAGE = process.env.MANUAL_TAGS_IMAGE
  || path.join(os.homedir(), 'Desktop', 'ImageStitcherPrototype', 'handheld-mosaic.jpg');

test('2.0.67 Move to Another Sample', async ({ launch, runDir }) => {
  if (!fs.existsSync(IMAGE)) throw new Error(`image missing: ${IMAGE} (set MANUAL_TAGS_IMAGE)`);
  const base = await sharp(IMAGE).resize({ width: 2400, withoutEnlargement: true }).jpeg({ quality: 90 }).toBuffer();
  const { width = 0, height = 0 } = await sharp(base).metadata();
  const p = await makeProject(`${runDir}/fixtures`, 'Thin Section Demo', [], {
    overviewImage: base,
    overview: { name: 'GB-07 host', width, height, imageWidth: width, imageHeight: height },
  });

  const ana = await launch('Ana', ACCOUNTS.ana, { login: false });
  await setWindowSize(ana, 1500, 950);
  await openSmz(ana, p.smzPath, p.id);
  await viewMicrograph(ana, p.micrographId);
  const page = ana.page;

  // The micrograph's own sample, and three more to move to
  await ana.state(new Function('e', `
    const st = e.app.getState();
    const dataset = st.project.datasets[0];
    const own = dataset.samples[0];
    st.updateSample(own.id, { name: 'GB-07 (second entry)', label: 'GB-07 (second entry)', sampleID: 'GB-07 (second entry)' });
    const entry = (id, name) => ({ id, name, width: ${width}, height: ${height}, imageWidth: ${width}, imageHeight: ${height}, scalePixelsPerCentimeter: 3000, spots: [] });
    st.addSample(dataset.id, { id: 's-gb07', name: 'GB-07', label: 'GB-07', sampleID: 'GB-07', micrographs: [entry('m-contact', 'GB-07 contact')] });
    st.addSample(dataset.id, { id: 's-gb09', name: 'GB-09', label: 'GB-09', sampleID: 'GB-09', micrographs: [entry('m-a', 'GB-09 PPL'), entry('m-b', 'GB-09 BSE')] });
    st.addSample(dataset.id, { id: 's-qz02', name: 'QZ-02', label: 'QZ-02', sampleID: 'QZ-02', micrographs: [] });`) as never);
  await settle(ana, 1000);

  const row = page.getByText('GB-07 host (Reference)', { exact: true }).first().locator('xpath=../..');
  await row.locator('button:has([data-testid="MoreVertIcon"])').first().click();
  await page.getByRole('menuitem', { name: 'Move to Another Sample...' }).click();
  const dialog = page.getByRole('dialog', { name: 'Move to Another Sample' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: /^GB-07/ }).first().click();
  await dialog.getByRole('checkbox', { name: /^Also delete the empty sample/ }).check();
  await settle(ana, 500);
  await shot(ana, 'move-micrograph-dialog', dialog, 0);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
});
