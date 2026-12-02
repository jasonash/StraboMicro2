/**
 * Automatic placement on a PPL/XPL pair (src/services/autoPlace/pairPlacement.ts;
 * Claire, Strabo-Micro#69: an XPL close-up could not be placed on a pair).
 *
 *   npm run test:pair-placement [-- --rules]
 *
 * 1. The rules: which halves are looked at and in what order, which answer is
 *    kept, when the search ends early, the wording.
 * 2. The real matcher (public/opencv.js) on the synthetic pair of
 *    tests/siblingPairFixtures.mts: a 4000 x 3000 PPL and its XPL stored at
 *    0.9 of that size. XPL and PPL close-ups must land where they were cut
 *    (in PPL pixels, whichever half matched), another rock must not be placed.
 *    `--rules` skips this part (it draws the images, about a minute).
 */

import path from 'path';
import { createRequire } from 'module';
import sharp from 'sharp';
import {
  placementHalves, matchingHalf, placeOnHalves, betterMatch, showsSecondary, onHalfText, noMatchText,
  type PlacementHalf,
} from '../src/services/autoPlace/pairPlacement.ts';
import {
  findPlacement, memorySource, cornerDistance, footprint,
  type GrayImage, type PlacementResult, type OpenCV,
} from '../src/services/autoPlace/placementMatch.ts';
import { toAppPixels } from '../src/services/autoPlace/placementFields.ts';
import type { AffineMatrix } from '../src/utils/affineTransform.ts';
import type { MicrographMetadata } from '../src/types/project-types.ts';
import { makeRock, render, cropMatrix, micaShare, WORLD_W, WORLD_H, XPL_FACTOR, type View, type Rock } from './siblingPairFixtures.mts';

const root = path.resolve(import.meta.dirname, '..');
let failures = 0;
let passes = 0;
function check(label: string, ok: boolean, detail: unknown = '') {
  if (ok) passes++;
  else {
    failures++;
    console.log(`  FAIL  ${label}\n        ${JSON.stringify(detail)}`);
  }
}

// ---------------------------------------------------------------- 1. rules

const micro = (id: string, extra: Partial<MicrographMetadata>): MicrographMetadata =>
  ({ id, name: id, imagePath: id, ...extra }) as MicrographMetadata;

const ppl = micro('ppl', { imageType: 'Plane Polarized Light', siblingImageId: 'xpl', isPrimarySibling: true });
const xpl = micro('xpl', { imageType: 'Cross Polarized Light', siblingImageId: 'ppl', isPrimarySibling: false });
const alone = micro('alone', { imageType: 'Plane Polarized Light' });
const all = new Map([ppl, xpl, alone].map((m) => [m.id, m]));
const lookup = (id: string) => all.get(id);
const ids = (halves: PlacementHalf[]) => halves.map((h) => `${h.micrograph.id}:${h.label}${h.isParent ? ':parent' : ''}`).join(' ');

{
  check('no pair: the parent alone', ids(placementHalves(alone, lookup, 'Cross Polarized Light')) === 'alone:PPL:parent');
  check('pair, type unknown: parent first', ids(placementHalves(ppl, lookup)) === 'ppl:PPL:parent xpl:XPL');
  check('pair, BSE: parent first', ids(placementHalves(ppl, lookup, 'Backscattered Electron')) === 'ppl:PPL:parent xpl:XPL');
  check('pair, PPL image: PPL first', ids(placementHalves(ppl, lookup, 'Plane Polarized Light')) === 'ppl:PPL:parent xpl:XPL');
  check('pair, XPL image: XPL first', ids(placementHalves(ppl, lookup, 'Cross Polarized Light')) === 'xpl:XPL ppl:PPL:parent',
    ids(placementHalves(ppl, lookup, 'Cross Polarized Light')));
  check('Scanner names count', ids(placementHalves(ppl, lookup, 'Cross Polarized')) === 'xpl:XPL ppl:PPL:parent');
  // Older projects left children on the hidden XPL itself
  check('parent is the XPL, XPL image: parent first', ids(placementHalves(xpl, lookup, 'Cross Polarized Light')) === 'xpl:XPL:parent ppl:PPL');
  check('parent is the XPL, PPL image: PPL first', ids(placementHalves(xpl, lookup, 'Plane Polarized Light')) === 'ppl:PPL xpl:XPL:parent');

  const oneWay = micro('a', { siblingImageId: 'ppl', isPrimarySibling: false });
  check('a link only one side has is no pair', placementHalves(oneWay, (id) => (id === 'ppl' ? ppl : undefined)).length === 1);
  const noImage = micro('xpl', { ...xpl, imagePath: undefined });
  check('a half with no image is left out', placementHalves(ppl, (id) => (id === 'xpl' ? noImage : lookup(id)), 'Cross Polarized Light').length === 1);

  // The halves' own image types decide, not only primary / secondary
  const xPrimary = micro('p', { imageType: 'Cross Polarized Light', siblingImageId: 's', isPrimarySibling: true });
  const pSecondary = micro('s', { imageType: 'Plane Polarized Light', siblingImageId: 'p', isPrimarySibling: false });
  const odd = (id: string) => (id === 'p' ? xPrimary : id === 's' ? pSecondary : undefined);
  check('primary typed XPL: an XPL image starts on it', placementHalves(xPrimary, odd, 'Cross Polarized Light')[0].micrograph.id === 'p');
  check('primary typed XPL: a PPL image starts on the other', placementHalves(xPrimary, odd, 'Plane Polarized Light')[0].micrograph.id === 's');
  const untyped = (id: string) => (id === 'ppl' ? { ...ppl, imageType: undefined } : id === 'xpl' ? { ...xpl, imageType: undefined } : undefined);
  check('halves with no type: primary is the PPL', placementHalves(untyped('ppl')!, untyped, 'Cross Polarized Light')[0].micrograph.id === 'xpl');
  const bothX = (id: string) => (id === 'ppl' ? { ...ppl, imageType: 'Cross Polarized Light' } : lookup(id));
  check('both halves typed XPL: no matching half', matchingHalf(placementHalves(bothX('ppl')!, bothX), 'Cross Polarized Light') === null);

  const halves = placementHalves(ppl, lookup);
  check('matching half of an XPL image', matchingHalf(halves, 'Cross Polarized Light')?.micrograph.id === 'xpl');
  check('matching half of a PPL image', matchingHalf(halves, 'Plane Polarized Light')?.micrograph.id === 'ppl');
  check('no matching half for BSE', matchingHalf(halves, 'Backscattered Electron') === null);
  check('no matching half without a pair', matchingHalf(placementHalves(alone, lookup), 'Plane Polarized Light') === null);
  check('shows the secondary', showsSecondary(halves[1]) && !showsSecondary(halves[0]));

  check('placed beats low', betterMatch({ status: 'low', inliers: 29 }, { status: 'placed', inliers: 30 }));
  check('low beats ambiguous with more features', betterMatch({ status: 'ambiguous', inliers: 80 }, { status: 'low', inliers: 16 }));
  check('ambiguous beats none', betterMatch({ status: 'none', inliers: 9 }, { status: 'ambiguous', inliers: 20 }));
  check('same status: more features', betterMatch({ status: 'low', inliers: 16 }, { status: 'low', inliers: 20 }));
  check('equal is not better', !betterMatch({ status: 'low', inliers: 20 }, { status: 'low', inliers: 20 }));
  check('none does not beat low', !betterMatch({ status: 'low', inliers: 16 }, { status: 'none', inliers: 40 }));

  const run = async (answers: Record<string, { status: 'placed' | 'low' | 'ambiguous' | 'none'; inliers: number }>, type?: string) => {
    const calls: string[] = [];
    const r = await placeOnHalves(placementHalves(ppl, lookup, type), async (half, index, count) => {
      calls.push(`${half.micrograph.id} ${index}/${count}`);
      return answers[half.micrograph.id];
    });
    return { calls, on: r.half.micrograph.id, status: r.result.status, tried: r.tried.map((h) => h.micrograph.id) };
  };
  let r = await run({ ppl: { status: 'placed', inliers: 50 }, xpl: { status: 'placed', inliers: 90 } });
  check('found on the first half: the other is not looked at', r.calls.join() === 'ppl 0/2' && r.on === 'ppl' && r.tried.join() === 'ppl', r);
  r = await run({ ppl: { status: 'none', inliers: 4 }, xpl: { status: 'placed', inliers: 60 } });
  check('not on the PPL, found on the XPL', r.calls.join() === 'ppl 0/2,xpl 1/2' && r.on === 'xpl' && r.status === 'placed', r);
  r = await run({ ppl: { status: 'none', inliers: 4 }, xpl: { status: 'placed', inliers: 60 } }, 'Cross Polarized Light');
  check('an XPL image: the XPL first, and it ends there', r.calls.join() === 'xpl 0/2' && r.on === 'xpl', r);
  r = await run({ ppl: { status: 'low', inliers: 20 }, xpl: { status: 'low', inliers: 17 } });
  check('two weak answers: the stronger one', r.on === 'ppl' && r.status === 'low' && r.tried.length === 2, r);
  r = await run({ ppl: { status: 'low', inliers: 17 }, xpl: { status: 'low', inliers: 17 } }, 'Cross Polarized Light');
  check('equal answers: the half tried first', r.on === 'xpl', r);
  r = await run({ ppl: { status: 'ambiguous', inliers: 70 }, xpl: { status: 'low', inliers: 18 } });
  check('a repeating pattern on one half, a weak fit on the other: the weak fit', r.on === 'xpl' && r.status === 'low', r);
  r = await run({ ppl: { status: 'none', inliers: 3 }, xpl: { status: 'none', inliers: 5 } });
  check('nothing on either: none, both tried', r.status === 'none' && r.tried.join() === 'ppl,xpl', r);
  const single = await placeOnHalves(placementHalves(alone, lookup), async () => ({ status: 'none' as const, inliers: 0 }));
  check('no pair: one look', single.tried.length === 1 && single.half.isParent);
  let threw = false;
  await placeOnHalves([], async () => ({ status: 'none' as const, inliers: 0 })).catch(() => { threw = true; });
  check('no halves is an error', threw);
  let failed = false;
  await placeOnHalves(halves, async () => { throw new Error('cancelled'); }).catch((e: Error) => { failed = e.message === 'cancelled'; });
  check('a stopped search is passed on', failed);

  check('wording: found on a pair', onHalfText(halves[1], true) === ' on the XPL image');
  check('wording: no pair says nothing', onHalfText(halves[0], false) === '');
  check('wording: no match on a pair names both', noMatchText(halves).includes('on the PPL or the XPL image of this pair'));
  check('wording: no match without a pair is as before', noMatchText([halves[0]]).startsWith('No match found. Automatic placement works best'));
  for (const text of [noMatchText(halves), noMatchText([halves[0]])]) check('wording: no em dash', !text.includes('—'));
}

// ---------------------------------------------------------------- 2. the real matcher

if (process.argv.includes('--rules')) {
  console.log('SKIPPED the matcher on the synthetic pair (--rules)');
} else {
  // The Emscripten module is thenable: always pass it inside a wrapper (see autoPlace.test.mts)
  const { cv } = await new Promise<{ cv: OpenCV }>((resolve) => {
    const g = globalThis as Record<string, unknown>;
    g.Module = { onRuntimeInitialized() { resolve({ cv: g.cv }); } };
    g.cv = createRequire(import.meta.url)(path.join(root, 'public/opencv.js'));
  });

  const gray = async (rock: Rock, view: View, m: AffineMatrix, w: number, h: number): Promise<GrayImage> => {
    const { data } = await sharp(render(rock, view, m, w, h), { raw: { width: w, height: h, channels: 3 } })
      .blur(0.7).greyscale().extractChannel(0).raw().toBuffer({ resolveWithObject: true });
    return { data: new Uint8Array(data), width: w, height: h };
  };

  const t0 = Date.now();
  const rock = makeRock(2026);
  const other = makeRock(3026);
  const xw = Math.round(WORLD_W * XPL_FACTOR);
  const xh = Math.round(WORLD_H * XPL_FACTOR);
  const images = new Map<string, GrayImage>([
    ['ppl', await gray(rock, 'ppl', [1, 0, 0, 0, 1, 0], WORLD_W, WORLD_H)],
    ['xpl', await gray(rock, 'xpl', [1 / XPL_FACTOR, 0, 0, 0, 1 / XPL_FACTOR, 0], xw, xh)],
  ]);
  const parentApp = { width: WORLD_W, height: WORLD_H };

  // A place with biotite and opaques, so the PPL close-up has something to match
  const W = 1280;
  const H = 960;
  let micaAt: [number, number] = [WORLD_W / 2, WORLD_H / 2];
  let bestScore = -Infinity;
  for (let i = 0; i < 300; i++) {
    const cx = 500 + ((i * 7919) % 3000);
    const cy = 500 + ((i * 104729) % 2000);
    const share = micaShare(rock, cropMatrix(cx, cy, 0, 3, W, H), W, H);
    const score = share > 0.1 && share < 0.4 ? 1 - Math.abs(share - 0.22) : -1;
    if (score > bestScore) {
      bestScore = score;
      micaAt = [cx, cy];
    }
  }

  /** The app's steps: each half read from its own image, the matrix taken to the parent's stored pixels */
  const place = async (detail: GrayImage, parent: MicrographMetadata, type?: string) =>
    placeOnHalves(placementHalves(parent, lookup, type), async (half) => {
      const image = images.get(half.micrograph.id)!;
      const result: PlacementResult = await findPlacement(cv, memorySource(cv, detail), memorySource(cv, image));
      const appMatrix = result.matrix ? toAppPixels(result.matrix, detail, detail, image, parentApp) : null;
      return { ...result, appMatrix };
    });
  const errorOf = (m: AffineMatrix | null, truth: AffineMatrix) => {
    if (!m) return Infinity;
    const c = footprint(truth, W, H);
    return cornerDistance(m, truth, W, H) / Math.hypot(c[2][0] - c[0][0], c[2][1] - c[0][1]);
  };

  interface Case { name: string; view: View; at: [number, number]; deg: number; mag: number; type?: string; on: string; tried: number; parent?: MicrographMetadata }
  const cases: Case[] = [
    { name: 'XPL close-up, typed XPL', view: 'xpl', at: [1500, 1200], deg: 20, mag: 3, type: 'Cross Polarized Light', on: 'xpl', tried: 1 },
    // (4 times finer AND turned 35 degrees is beyond the matcher on this rock, on the XPL itself too: mag 3 here)
    { name: 'XPL close-up, no type', view: 'xpl', at: [2600, 1700], deg: -35, mag: 3, on: 'xpl', tried: 2 },
    { name: 'XPL close-up, typed PPL by mistake', view: 'xpl', at: [1500, 1200], deg: 90, mag: 3, type: 'Plane Polarized Light', on: 'xpl', tried: 2 },
    { name: 'PPL close-up, typed PPL', view: 'ppl', at: micaAt, deg: 15, mag: 3, type: 'Plane Polarized Light', on: 'ppl', tried: 1 },
    { name: 'PPL close-up, typed XPL by mistake', view: 'ppl', at: micaAt, deg: -10, mag: 3, type: 'Cross Polarized Light', on: 'ppl', tried: 2 },
    { name: 'XPL close-up, parent is the XPL', view: 'xpl', at: [2600, 1700], deg: 5, mag: 3, type: 'Cross Polarized Light', on: 'xpl', tried: 1, parent: xpl },
  ];
  console.log(`Synthetic pair (drawn in ${((Date.now() - t0) / 1000).toFixed(1)} s):`);
  for (const c of cases) {
    const truth = cropMatrix(c.at[0], c.at[1], c.deg, c.mag, W, H);
    const r = await place(await gray(rock, c.view, truth, W, H), c.parent ?? ppl, c.type);
    const err = errorOf(r.result.appMatrix, truth);
    console.log(`  ${c.name.padEnd(40)} ${r.result.status} on ${r.half.label}, ${r.result.inliers} features, tried ${r.tried.length}, error ${(err * 100).toFixed(2)} %`);
    check(`${c.name}: placed`, r.result.status === 'placed', r.result.status);
    check(`${c.name}: on the ${c.on}`, r.half.micrograph.id === c.on, r.half.micrograph.id);
    check(`${c.name}: looked at ${c.tried}`, r.tried.length === c.tried, r.tried.length);
    // In PPL pixels whichever half matched (the XPL is stored at 0.9 of the size)
    check(`${c.name}: within 1 % of where it was cut`, err < 0.01, err);
  }
  for (const view of ['xpl', 'ppl'] as const) {
    const r = await place(await gray(other, view, cropMatrix(2000, 1500, 20, 3, W, H), W, H), ppl, view === 'xpl' ? 'Cross Polarized Light' : undefined);
    console.log(`  ${`another rock (${view})`.padEnd(40)} ${r.result.status}, ${r.result.inliers} features, tried ${r.tried.length}`);
    check(`another rock (${view}): not placed`, r.result.status !== 'placed' && r.result.status !== 'low', r.result);
    check(`another rock (${view}): both halves looked at`, r.tried.length === 2, r.tried.length);
  }
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures > 0 ? 1 : 0);
