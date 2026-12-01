/**
 * Which Strabo systems hold data for a sample in the StraboSamples list (the badges in the
 * Link Sample From StraboSamples picker). The list carries one yes/no per system when asked
 * with include_subsystem_flags=1; a server that does not send them gives no badges.
 * No imports, so Node tests can load it.
 */

export type SampleSubsystem = 'field' | 'micro' | 'experimental';

export const SAMPLE_SUBSYSTEM_LABELS: Record<SampleSubsystem, string> = {
  field: 'StraboField',
  micro: 'StraboMicro',
  experimental: 'StraboExperimental',
};

export interface SampleSubsystemFlags {
  has_field_data?: boolean | null;
  has_micro_data?: boolean | null;
  has_experimental_data?: boolean | null;
}

/** The systems a listed sample has data in, in a fixed order (Field, Micro, Experimental) */
export function subsystemsOfListedSample(sample: SampleSubsystemFlags): SampleSubsystem[] {
  const out: SampleSubsystem[] = [];
  if (sample.has_field_data === true) out.push('field');
  if (sample.has_micro_data === true) out.push('micro');
  if (sample.has_experimental_data === true) out.push('experimental');
  return out;
}

/** Where a sample was collected in StraboField (sent with include_field_origins=1) */
export interface SampleFieldOrigin {
  project_name?: string | null;
  dataset_name?: string | null;
}

/**
 * One line per StraboField project and dataset a listed sample comes from, so two samples
 * with the same name can be told apart: "StraboField: <project> / <dataset>". Empty when the
 * server sends none (an older server, or a sample that is not in StraboField).
 */
export function fieldOriginLines(sample: { field_origins?: SampleFieldOrigin[] | null }): string[] {
  const out: string[] = [];
  for (const origin of Array.isArray(sample.field_origins) ? sample.field_origins : []) {
    const names = [origin?.project_name, origin?.dataset_name]
      .filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
      .map((name) => name.trim());
    if (names.length === 0) continue;
    const line = `${SAMPLE_SUBSYSTEM_LABELS.field}: ${names.join(' / ')}`;
    if (!out.includes(line)) out.push(line);
  }
  return out;
}

/** The parts of a project the picker needs to say which sample holds a link */
export interface LinkHolderDataset {
  samples?: Array<{
    id: string;
    sampleID?: string | null;
    name?: string | null;
    label?: string | null;
    micrographs?: Array<{ name?: string | null }> | null;
  }> | null;
}

/** At most this many micrograph names are spelled out for a sample that holds a link */
const HOLDER_MICROGRAPH_NAMES = 2;

/**
 * The samples of this project a StraboSamples sample cannot be linked to again, by id, each with
 * the line the picker shows under that row: "Linked to another sample in this project: AP-585E
 * (micrograph AP585E-contact)". A project cannot hold two samples with one id, so such a row
 * cannot be picked; the line says which sample has it (two samples of one name are told apart by
 * their micrographs). exceptSampleId = the sample being edited, which is not "another sample".
 */
export function linkHoldersById(
  datasets: LinkHolderDataset[] | null | undefined,
  exceptSampleId?: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const dataset of datasets ?? []) {
    for (const sample of dataset.samples ?? []) {
      if (sample.id === exceptSampleId) continue;
      const name = [sample.sampleID, sample.name, sample.label]
        .find((value): value is string => typeof value === 'string' && value.trim().length > 0)
        ?.trim();
      const micrographs = (sample.micrographs ?? [])
        .map((micrograph) => micrograph.name?.trim() ?? '')
        .filter((micrographName) => micrographName.length > 0);
      const shown = micrographs.slice(0, HOLDER_MICROGRAPH_NAMES);
      const more = micrographs.length - shown.length;
      let detail = '';
      if (shown.length > 0) {
        const names = more > 0
          ? `${shown.join(', ')} and ${more} more`
          : shown.join(' and ');
        detail = ` (${micrographs.length === 1 ? 'micrograph' : 'micrographs'} ${names})`;
      }
      out.set(String(sample.id), `Linked to another sample in this project: ${name ?? 'a sample with no name'}${detail}`);
    }
  }
  return out;
}
