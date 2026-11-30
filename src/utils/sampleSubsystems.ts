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
