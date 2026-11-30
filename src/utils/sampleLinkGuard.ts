/**
 * When a sample's link to StraboSamples may not change (Edit Sample: Link Sample From
 * StraboSamples, Link to Different Sample, Unlink from StraboSamples).
 *
 * Linking or unlinking gives the sample a new id. In a synced project that is a new sample,
 * its micrographs moved to it, and the old sample deleted. StraboSpot keeps a micrograph and
 * the micrograph it is placed on in one sample and checks each change on its own, so it turns
 * down such a move for both of them: the link could never sync (and until 2.0.64 the old
 * sample's delete still went through and removed its micrographs on StraboSpot; found
 * 2026-11-30). Until StraboSpot can take such a change, the dialog does not offer it.
 * Only type imports, so Node tests can load it.
 */

import type { SampleMetadata } from '../types/project-types';

/** Whether any micrograph of the sample is placed on another micrograph of the sample */
export function hasPlacedMicrographs(sample: Pick<SampleMetadata, 'micrographs'> | null | undefined): boolean {
  const micrographs = sample?.micrographs ?? [];
  const ids = new Set(micrographs.map((m) => m.id));
  // A parentID naming no micrograph of the sample (kept from old v1 files) nests nothing
  return micrographs.some((m) => typeof m.parentID === 'string' && m.parentID !== '' && ids.has(m.parentID));
}

/**
 * Why the sample's StraboSamples link cannot change, or null when it can.
 * @param synced - whether the open project is synced to StraboSpot
 */
export function linkChangeBlockedReason(
  sample: Pick<SampleMetadata, 'micrographs'> | null | undefined,
  synced: boolean,
): string | null {
  if (!synced || !hasPlacedMicrographs(sample)) return null;
  return 'This sample has micrographs placed on other micrographs. In a project that is synced to ' +
    'StraboSpot, such a sample cannot be linked to or unlinked from StraboSamples yet.';
}
