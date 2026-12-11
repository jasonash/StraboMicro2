/**
 * Link StraboSample Dialog
 *
 * Picker for linking a sample from the StraboSamples system (the central
 * cross-system sample spine shared by StraboField, StraboMicro, and
 * StraboExperimental). Replaces the old StraboField project/dataset/spot
 * drill-down: one flat, searchable list from GET /mysamples, with the full
 * record fetched on selection.
 *
 * Samples the user collaborates on but does not own are shown disabled:
 * a Micro upload registers samples under the uploader's own account, so
 * linking someone else's sample would create a duplicate instead of a link.
 *
 * Each row shows which Strabo systems hold data for the sample (badges), so
 * two samples of one name can be told apart: the one a Micro upload put
 * there and the one from StraboField. The sample being edited is listed as
 * "(this sample)" and cannot be picked: picking it changed nothing.
 *
 * A sample that another sample of this project is linked to cannot be picked
 * either (one id, one sample per project): its row says which sample has it.
 */

import { useState, useEffect, useMemo } from 'react';
import {
  Dialog,
  DialogTitle,
  DialogContent,
  DialogActions,
  Button,
  Box,
  Typography,
  TextField,
  List,
  ListItemButton,
  ListItemText,
  CircularProgress,
  Alert,
  InputAdornment,
  Chip,
  Stack,
} from '@mui/material';
import SearchIcon from '@mui/icons-material/Search';
import { useAuthStore } from '@/store/useAuthStore';
import { getRestServerUrl } from '@/components/dialogs/PreferencesDialog';
import { loadFailureText, logLoadFailure } from '@/utils/networkError';
import {
  fetchMySamples,
  fetchSample,
  SAMPLE_MATERIAL_TYPE_LABELS,
  SAMPLE_PURPOSE_LABELS,
  type SpineSampleSummary,
  type SpineSampleRecord,
} from '@/services/straboSamplesApi';
import { SAMPLE_SUBSYSTEM_LABELS, fieldOriginLines, subsystemsOfListedSample } from '@/utils/sampleSubsystems';

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

interface LinkStraboSampleDialogProps {
  open: boolean;
  onClose: () => void;
  /** Called with the full spine record when the user picks a sample */
  onSelectSample: (record: SpineSampleRecord) => void;
  /**
   * Samples of this project that cannot be linked to again, by id, each with the
   * line shown under its row (linkHoldersById in src/utils/sampleSubsystems.ts)
   */
  linkHolders?: Map<string, string>;
  /** Id of the sample being edited: listed as "(this sample)", not selectable */
  currentSampleId?: string;
}

// ============================================================================
// DISPLAY HELPERS
// ============================================================================

function sampleDisplayName(sample: SpineSampleSummary): string {
  return sample.name || `Sample ${sample.id}`;
}

function sampleSecondaryText(sample: SpineSampleSummary): string {
  const parts: string[] = [];
  if (sample.display_sample_type) {
    parts.push(SAMPLE_MATERIAL_TYPE_LABELS[sample.display_sample_type] ?? sample.display_sample_type);
  }
  if (sample.display_sample_purpose) {
    parts.push(SAMPLE_PURPOSE_LABELS[sample.display_sample_purpose] ?? sample.display_sample_purpose);
  }
  if (sample.description) {
    parts.push(sample.description);
  }
  return parts.join(' | ');
}

const COLLABORATED_HINT =
  "Owned by another user. Samples you collaborate on can't be linked from StraboMicro yet.";

// ============================================================================
// COMPONENT
// ============================================================================

export function LinkStraboSampleDialog({
  open,
  onClose,
  onSelectSample,
  linkHolders,
  currentSampleId,
}: LinkStraboSampleDialogProps) {
  const [loading, setLoading] = useState(false);
  const [selecting, setSelecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [samples, setSamples] = useState<SpineSampleSummary[]>([]);
  const [searchText, setSearchText] = useState('');

  const myPkey = useAuthStore((state) => state.user?.pkey);

  // Load the sample list when the dialog opens
  useEffect(() => {
    if (!open) return;
    setSamples([]);
    setSearchText('');
    setError(null);
    setSelecting(null);
    setLoading(true);

    let cancelled = false;
    (async () => {
      try {
        const list = await fetchMySamples();
        if (!cancelled) setSamples(list);
      } catch (err) {
        if (cancelled) return;
        if (err instanceof Error && err.message === 'Login cancelled') {
          onClose();
          return;
        }
        logLoadFailure('[LinkStraboSampleDialog] Error loading samples:', err);
        setError(loadFailureText(err, getRestServerUrl(), 'Failed to load samples'));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const filteredSamples = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    if (!query) return samples;
    return samples.filter((sample) => {
      const haystack = [sample.name, sample.igsn, sample.description, sample.id, ...fieldOriginLines(sample)]
        .filter((value): value is string => typeof value === 'string' && value.length > 0)
        .join(' ')
        .toLowerCase();
      return haystack.includes(query);
    });
  }, [samples, searchText]);

  const handleSampleClick = async (sample: SpineSampleSummary) => {
    if (selecting) return;
    setSelecting(sample.id);
    setError(null);
    try {
      const record = await fetchSample(sample.id);
      onSelectSample(record);
      onClose();
    } catch (err) {
      if (err instanceof Error && err.message === 'Login cancelled') {
        onClose();
        return;
      }
      logLoadFailure('[LinkStraboSampleDialog] Error loading sample record:', err);
      setError(loadFailureText(err, getRestServerUrl(), 'Failed to load sample'));
    } finally {
      setSelecting(null);
    }
  };

  const renderList = () => {
    if (samples.length === 0) {
      return (
        <Box sx={{ py: 2, textAlign: 'center' }}>
          <Typography gutterBottom sx={{
            color: 'text.secondary'
          }}>
            No samples found in your StraboSamples account.
          </Typography>
          <Typography variant="body2" sx={{
            color: 'text.secondary'
          }}>
            Samples appear here after they are created in StraboField, StraboMicro,
            or StraboExperimental and uploaded to the server.
          </Typography>
        </Box>
      );
    }

    if (filteredSamples.length === 0) {
      return (
        <Typography
          sx={{
            color: 'text.secondary',
            py: 2,
            textAlign: 'center'
          }}>No samples match your search.
                  </Typography>
      );
    }

    return (
      <List sx={{ maxHeight: 400, overflow: 'auto' }}>
        {filteredSamples.map((sample) => {
          const isCollaborated = myPkey != null && String(sample.userpkey) !== String(myPkey);
          const isCurrent = currentSampleId !== undefined && String(sample.id) === currentSampleId;
          const holderLine = isCurrent ? undefined : linkHolders?.get(String(sample.id));
          const alreadyLinked = holderLine !== undefined;
          const disabled = isCollaborated || alreadyLinked || isCurrent || selecting !== null;
          const subsystems = subsystemsOfListedSample(sample);
          const origins = fieldOriginLines(sample);
          const suffix = isCurrent ? ' (this sample)' : alreadyLinked ? ' (already linked)' : '';
          return (
            <ListItemButton
              key={`${sample.id}-${sample.userpkey}`}
              onClick={() => !disabled && handleSampleClick(sample)}
              disabled={disabled}
              divider
            >
              <ListItemText
                primary={sampleDisplayName(sample) + suffix}
                secondary={
                  <>
                    <Box component="span" sx={{ display: 'block', fontStyle: isCollaborated ? 'italic' : undefined }}>
                      {isCollaborated ? COLLABORATED_HINT : sampleSecondaryText(sample)}
                    </Box>
                    {origins.map((line) => (
                      <Box component="span" key={line} sx={{ display: 'block', mt: 0.25, color: 'text.primary', fontWeight: 500 }}>{line}</Box>
                    ))}
                    {holderLine !== undefined && (
                      <Box component="span" data-testid="link-holder" sx={{ display: 'block', mt: 0.25, color: 'text.primary', fontWeight: 500 }}>{holderLine}</Box>
                    )}
                  </>
                }
              />
              {subsystems.length > 0 && (
                <Stack direction="row" spacing={0.5} sx={{ ml: 1, flexShrink: 0 }}>
                  {subsystems.map((subsystem) => (
                    <Chip key={subsystem} size="small" variant="outlined" label={SAMPLE_SUBSYSTEM_LABELS[subsystem]} />
                  ))}
                </Stack>
              )}
              {selecting === sample.id && <CircularProgress size={20} sx={{ ml: 1 }} />}
            </ListItemButton>
          );
        })}
      </List>
    );
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>Link Sample From StraboSamples</DialogTitle>
      <DialogContent>
        <Typography
          variant="body2"
          sx={{
            color: 'text.secondary',
            mb: 2
          }}>
          Your samples across StraboField, StraboMicro, and StraboExperimental.
          Select one to link it to this project.
        </Typography>
        <TextField
          value={searchText}
          onChange={(e) => setSearchText(e.target.value)}
          placeholder="Search by name, IGSN, or description..."
          size="small"
          fullWidth
          autoFocus
          sx={{ mb: 1 }}
          slotProps={{
            input: {
              startAdornment: (
                <InputAdornment position="start">
                  <SearchIcon fontSize="small" />
                </InputAdornment>
              ),
            }
          }}
        />
        {error && (
          <Alert severity="error" sx={{ my: 2 }}>
            {error}
          </Alert>
        )}
        {loading ? (
          <Box sx={{ display: 'flex', justifyContent: 'center', py: 4 }}>
            <CircularProgress />
          </Box>
        ) : (
          renderList()
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
      </DialogActions>
    </Dialog>
  );
}
