/**
 * Move a micrograph to another sample (tree menu "Move to Another Sample...").
 *
 * What moves is one unit: the micrograph, its PPL/XPL sibling, and every micrograph placed on
 * either of them, at any depth. A micrograph placed on another cannot move alone: the server
 * keeps a micrograph and the one it is placed on in one sample (parent_other_sample), and takes
 * the placed ones along when the bottom one changes sample. Images are stored per project by
 * micrograph id, so a move touches no files.
 *
 * Pure rules, no store and no React: used by the store action, the dialog and the tree menu.
 */

import type { MicrographMetadata, ProjectMetadata, SampleMetadata } from '@/types/project-types';

export interface SampleHome {
  datasetId: string;
  datasetName: string;
  sample: SampleMetadata;
}

/** The sample (and its dataset) a micrograph is in, or null */
export function sampleOfMicrograph(project: ProjectMetadata | null | undefined, micrographId: string): SampleHome | null {
  for (const dataset of project?.datasets ?? []) {
    for (const sample of dataset.samples ?? []) {
      if ((sample.micrographs ?? []).some((micrograph) => micrograph.id === micrographId)) {
        return { datasetId: dataset.id, datasetName: dataset.name, sample };
      }
    }
  }
  return null;
}

export interface MoveUnit {
  /** The micrograph the move was asked for */
  root: MicrographMetadata;
  /** Its PPL/XPL sibling in the same sample, or null */
  sibling: MicrographMetadata | null;
  /** Everything that moves, in the sample's order (root and sibling included) */
  micrographs: MicrographMetadata[];
  /** How many of them are placed on the root or the sibling (at any depth) */
  placedCount: number;
}

/**
 * The micrographs that move with one micrograph, or null when it cannot move: it is not in the
 * sample, it is placed on another micrograph, or the unit would leave part of a nest behind
 * (a sibling that is itself placed on a micrograph outside the unit).
 */
export function moveUnitOf(sample: SampleMetadata | null | undefined, micrographId: string): MoveUnit | null {
  const all = sample?.micrographs ?? [];
  const root = all.find((micrograph) => micrograph.id === micrographId);
  if (!root || root.parentID) return null;

  const ids = new Set<string>([root.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const micrograph of all) {
      const placedOnUnit = !!micrograph.parentID && ids.has(micrograph.parentID);
      const siblingOfUnit = !!micrograph.siblingImageId && ids.has(micrograph.siblingImageId);
      if ((placedOnUnit || siblingOfUnit) && !ids.has(micrograph.id)) {
        ids.add(micrograph.id);
        grew = true;
      }
    }
    // A sibling named by a member that does not name it back still belongs with it
    for (const micrograph of all) {
      if (ids.has(micrograph.id) && micrograph.siblingImageId && !ids.has(micrograph.siblingImageId) &&
          all.some((other) => other.id === micrograph.siblingImageId)) {
        ids.add(micrograph.siblingImageId);
        grew = true;
      }
    }
  }

  const micrographs = all.filter((micrograph) => ids.has(micrograph.id));
  // Nothing that moves may stay placed on a micrograph that does not
  if (micrographs.some((micrograph) => micrograph.parentID && !ids.has(micrograph.parentID))) return null;

  const sibling = root.siblingImageId
    ? micrographs.find((micrograph) => micrograph.id === root.siblingImageId) ?? null
    : null;
  const bottoms = micrographs.filter((micrograph) => !micrograph.parentID).length;
  return { root, sibling, micrographs, placedCount: micrographs.length - bottoms };
}

/** The samples a micrograph can move to: every other sample of the project, in tree order */
export function moveTargets(project: ProjectMetadata | null | undefined, micrographId: string): SampleHome[] {
  const home = sampleOfMicrograph(project, micrographId);
  const out: SampleHome[] = [];
  for (const dataset of project?.datasets ?? []) {
    for (const sample of dataset.samples ?? []) {
      if (sample.id !== home?.sample.id) out.push({ datasetId: dataset.id, datasetName: dataset.name, sample });
    }
  }
  return out;
}

/** Whether the move leaves the micrograph's sample with no micrographs */
export function moveEmptiesSample(sample: SampleMetadata | null | undefined, unit: MoveUnit | null): boolean {
  if (!sample || !unit) return false;
  return (sample.micrographs ?? []).length === unit.micrographs.length;
}

export interface MoveOutcome {
  /** Ids of the micrographs that moved */
  moved: string[];
  fromSampleId: string;
  toSampleId: string;
  /** True when the emptied sample was deleted as asked */
  sourceDeleted: boolean;
}

/**
 * Do the move IN the given project (the store passes its own copy). The unit goes to the end of
 * the target sample, in its old order. With deleteEmptySource, a sample the move leaves with no
 * micrographs is removed. Null (project untouched) when the micrograph cannot move or the target
 * is missing or is the sample it is already in.
 */
export function moveMicrographToSample(
  project: ProjectMetadata,
  micrographId: string,
  targetSampleId: string,
  deleteEmptySource: boolean,
): MoveOutcome | null {
  const home = sampleOfMicrograph(project, micrographId);
  if (!home || home.sample.id === targetSampleId) return null;
  const unit = moveUnitOf(home.sample, micrographId);
  if (!unit) return null;
  let target: SampleMetadata | null = null;
  for (const dataset of project.datasets ?? []) {
    target = (dataset.samples ?? []).find((sample) => sample.id === targetSampleId) ?? target;
  }
  if (!target) return null;

  const moving = new Set(unit.micrographs.map((micrograph) => micrograph.id));
  home.sample.micrographs = (home.sample.micrographs ?? []).filter((micrograph) => !moving.has(micrograph.id));
  target.micrographs = [...(target.micrographs ?? []), ...unit.micrographs];

  let sourceDeleted = false;
  if (deleteEmptySource && home.sample.micrographs.length === 0) {
    for (const dataset of project.datasets ?? []) {
      if (dataset.id !== home.datasetId || !dataset.samples) continue;
      dataset.samples = dataset.samples.filter((sample) => sample.id !== home.sample.id);
      sourceDeleted = true;
    }
  }
  return { moved: [...moving], fromSampleId: home.sample.id, toSampleId: targetSampleId, sourceDeleted };
}

/** A sample's name as the tree shows it */
export function sampleDisplayName(sample: { sampleID?: string | null; name?: string | null; label?: string | null }): string {
  const name = [sample.name, sample.sampleID, sample.label]
    .find((value): value is string => typeof value === 'string' && value.trim().length > 0);
  return name?.trim() ?? 'Unnamed Sample';
}

const nameOf = (micrograph: MicrographMetadata): string => micrograph.name?.trim() || 'Unnamed Micrograph';

/** What will move, for the dialog: "AP585E-host and the 3 micrographs placed on it will move." */
export function moveUnitText(unit: MoveUnit): string {
  const subject = unit.sibling
    ? `${nameOf(unit.root)} and its PPL/XPL sibling ${nameOf(unit.sibling)}`
    : nameOf(unit.root);
  if (unit.placedCount === 0) return `${subject} will move.`;
  const placed = unit.placedCount === 1 ? 'the micrograph' : `the ${unit.placedCount} micrographs`;
  return `${subject} and ${placed} placed on ${unit.sibling ? 'them' : 'it'} will move.`;
}
