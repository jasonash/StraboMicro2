/**
 * Automatic placement on a parent that is half of a linked PPL/XPL pair
 * (Claire, Strabo-Micro#69, 2026-12-02: an XPL close-up could not be placed
 * because the matcher only looked at the PPL). The matcher finds an image only
 * on the same kind of view, so both halves are tried and the better match is
 * kept. The two halves share one pixel space (src/utils/siblingPair.ts): a
 * match found on the other half is the same placement on the parent, and what
 * is saved (on the parent) does not depend on which half matched.
 *
 * Pure rules, no app imports, so Node tests can load it
 * (npm run test:pair-placement).
 */

import type { MicrographMetadata } from '@/types/project-types';
import { placementBackdrop } from '../../utils/placementBackdrop.ts';
import { polarizedRole, type PolarizedRole } from '../../utils/polarization.ts';

type Lookup = (id: string) => MicrographMetadata | undefined;

export interface PlacementHalf {
  micrograph: MicrographMetadata;
  /** The name the placement screens' PPL | XPL switch gives this half */
  label: PolarizedRole;
  /** The micrograph the image is placed on (and saved against); false for the other half of its pair */
  isParent: boolean;
}

/** PPL or XPL as the half's own image type says, else the switch's label */
function roleOf(half: PlacementHalf): PolarizedRole {
  return polarizedRole(half.micrograph.imageType) ?? half.label;
}

/**
 * The half that shows the same kind of view as an image of this type, or null
 * (not a pair, the type is neither PPL nor XPL, or both halves claim the same
 * type). The placement screens start on it.
 */
export function matchingHalf(halves: PlacementHalf[], detailImageType: string | null | undefined): PlacementHalf | null {
  const role = polarizedRole(detailImageType);
  if (!role || halves.length < 2) return null;
  const same = halves.filter((h) => roleOf(h) === role);
  return same.length === 1 ? same[0] : null;
}

/**
 * The images to look on, in the order to try them: the parent alone, or for a
 * pair both halves that have an image, starting with the one that shows the
 * same kind of view as the image being placed (else with the parent).
 */
export function placementHalves(
  parent: MicrographMetadata,
  lookup: Lookup,
  detailImageType?: string | null,
): PlacementHalf[] {
  const backdrop = placementBackdrop(parent, lookup, false);
  const halves: PlacementHalf[] = [{ micrograph: parent, label: backdrop.parentLabel === 'XPL' ? 'XPL' : 'PPL', isParent: true }];
  if (backdrop.partner?.imagePath) {
    halves.push({ micrograph: backdrop.partner, label: backdrop.partnerLabel === 'XPL' ? 'XPL' : 'PPL', isParent: false });
  }
  const first = matchingHalf(halves, detailImageType);
  return first && !first.isParent ? [first, halves[0]] : halves;
}

/** Whether showing this half means the pair's hidden (secondary) image: the placement screens' remembered choice */
export function showsSecondary(half: PlacementHalf): boolean {
  return half.micrograph.isPrimarySibling === false;
}

interface Scored {
  status: 'placed' | 'low' | 'ambiguous' | 'none';
  inliers: number;
}

const RANK: Record<Scored['status'], number> = { placed: 3, low: 2, ambiguous: 1, none: 0 };

/** Whether b is a better answer than a: a usable placement first, then more matching features */
export function betterMatch(a: Scored, b: Scored): boolean {
  if (RANK[b.status] !== RANK[a.status]) return RANK[b.status] > RANK[a.status];
  return b.inliers > a.inliers;
}

export interface HalfMatch<R> {
  result: R;
  /** The half the result was found on (for no match: the first one tried) */
  half: PlacementHalf;
  /** Every half that was looked at, in order */
  tried: PlacementHalf[];
}

/**
 * Looks on each half in turn and keeps the better answer. A confident match
 * ends the search, so an image found on the first half costs no more time
 * than before; equal answers keep the earlier half.
 */
export async function placeOnHalves<R extends Scored>(
  halves: PlacementHalf[],
  placeOne: (half: PlacementHalf, index: number, count: number) => Promise<R>,
): Promise<HalfMatch<R>> {
  if (halves.length === 0) throw new Error('No image to place on');
  let best: { result: R; half: PlacementHalf } | null = null;
  const tried: PlacementHalf[] = [];
  for (let i = 0; i < halves.length; i++) {
    const half = halves[i];
    const result = await placeOne(half, i, halves.length);
    tried.push(half);
    if (!best || betterMatch(best.result, result)) best = { result, half };
    if (result.status === 'placed') break;
  }
  // The loop ran at least once
  return { result: best!.result, half: best!.half, tried };
}

/** " on the XPL image" for a result found on a pair, "" for a parent with no pair */
export function onHalfText(half: PlacementHalf, isPair: boolean): string {
  return isPair ? ` on the ${half.label} image` : '';
}

/** What to tell the user when nothing was found */
export function noMatchText(tried: PlacementHalf[]): string {
  if (tried.length > 1) {
    return 'No match found on the PPL or the XPL image of this pair. Automatic placement works when the image '
      + 'shows the same kind of view as one of them and is no more than about 8 times finer than its parent.';
  }
  return 'No match found. Automatic placement works best when both images show the same kind of view '
    + '(PPL on PPL, XPL on XPL) and the image is no more than about 8 times finer than its parent.';
}
