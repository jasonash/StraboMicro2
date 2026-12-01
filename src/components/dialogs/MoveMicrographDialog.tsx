/**
 * Move to Another Sample (tree menu of a micrograph that is not placed on another).
 *
 * Lists the project's other samples; the micrograph moves with its PPL/XPL sibling and
 * everything placed on them (rules in src/utils/moveMicrograph.ts). When the move leaves its
 * sample empty, a checkbox offers to delete that sample too (off unless ticked). The move, with
 * or without the delete, is one undo step.
 */

import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  List,
  ListItemButton,
  ListItemText,
  ListSubheader,
  Typography,
} from '@mui/material';
import { useAppStore } from '@/store';
import { usePermissions } from '@/hooks/usePermissions';
import { canEditEntity, othersBeneath } from '@/utils/permissions';
import {
  moveEmptiesSample,
  moveTargets,
  moveUnitOf,
  moveUnitText,
  sampleDisplayName,
  sampleOfMicrograph,
} from '@/utils/moveMicrograph';

interface MoveMicrographDialogProps {
  open: boolean;
  onClose: () => void;
  micrographId: string;
}

export function MoveMicrographDialog({ open, onClose, micrographId }: MoveMicrographDialogProps) {
  const project = useAppStore((state) => state.project);
  const moveMicrographToSample = useAppStore((state) => state.moveMicrographToSample);
  const perms = usePermissions();

  const [targetSampleId, setTargetSampleId] = useState<string | null>(null);
  const [deleteEmpty, setDeleteEmpty] = useState(false);

  useEffect(() => {
    if (open) {
      setTargetSampleId(null);
      setDeleteEmpty(false);
    }
  }, [open, micrographId]);

  const home = useMemo(() => sampleOfMicrograph(project, micrographId), [project, micrographId]);
  const unit = useMemo(() => moveUnitOf(home?.sample, micrographId), [home, micrographId]);
  const targets = useMemo(() => moveTargets(project, micrographId), [project, micrographId]);

  // Samples by dataset, in tree order
  const byDataset = useMemo(() => {
    const groups: Array<{ datasetId: string; datasetName: string; samples: typeof targets }> = [];
    for (const target of targets) {
      const last = groups[groups.length - 1];
      if (last && last.datasetId === target.datasetId) last.samples.push(target);
      else groups.push({ datasetId: target.datasetId, datasetName: target.datasetName, samples: [target] });
    }
    return groups;
  }, [targets]);

  const emptiesSample = moveEmptiesSample(home?.sample, unit);
  // Deleting the emptied sample needs the right to delete it (a shared project's roles)
  const mayDeleteSample = !!home && canEditEntity(perms, 'sample', home.sample.id) &&
    othersBeneath(perms, project, 'sample', home.sample.id) === 0;
  const sourceName = home ? sampleDisplayName(home.sample) : '';

  const handleMove = () => {
    if (!targetSampleId) return;
    moveMicrographToSample(micrographId, targetSampleId, emptiesSample && mayDeleteSample && deleteEmpty);
    onClose();
  };

  return (
    <Dialog open={open} onClose={onClose} maxWidth="xs" fullWidth>
      <DialogTitle>Move to Another Sample</DialogTitle>
      <DialogContent>
        {!unit || !home ? (
          <Alert severity="info">This micrograph cannot be moved.</Alert>
        ) : (
          <>
            <Typography variant="body2" sx={{ mb: 0.5 }} data-testid="move-unit-text">
              {moveUnitText(unit)}
            </Typography>
            <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1.5 }}>
              From the sample {sourceName}. Spots, tags and groups stay as they are.
            </Typography>
            {targets.length === 0 ? (
              <Alert severity="info">This project has no other sample to move it to.</Alert>
            ) : (
              <List dense sx={{ maxHeight: 320, overflow: 'auto', border: 1, borderColor: 'divider', borderRadius: 1, py: 0 }}>
                {byDataset.map((group) => (
                  <li key={group.datasetId}>
                    <ul style={{ padding: 0 }}>
                      {byDataset.length > 1 && (
                        <ListSubheader sx={{ lineHeight: '32px' }}>{group.datasetName || 'Unnamed Dataset'}</ListSubheader>
                      )}
                      {group.samples.map(({ sample }) => {
                        const count = (sample.micrographs ?? []).length;
                        return (
                          <ListItemButton
                            key={sample.id}
                            selected={targetSampleId === sample.id}
                            onClick={() => setTargetSampleId(sample.id)}
                          >
                            <ListItemText
                              primary={sampleDisplayName(sample)}
                              secondary={count === 1 ? '1 micrograph' : `${count} micrographs`}
                            />
                          </ListItemButton>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </List>
            )}
            {emptiesSample && targets.length > 0 && (
              <FormControlLabel
                sx={{ mt: 1.5, alignItems: 'flex-start' }}
                disabled={!mayDeleteSample}
                control={
                  <Checkbox
                    size="small"
                    sx={{ pt: 0.25 }}
                    checked={deleteEmpty && mayDeleteSample}
                    onChange={(event) => setDeleteEmpty(event.target.checked)}
                  />
                }
                label={
                  <Typography variant="body2">
                    Also delete the empty sample {sourceName}
                    <Typography component="span" variant="caption" sx={{ display: 'block', color: 'text.secondary' }}>
                      The move leaves it with no micrographs. Its sample data is deleted with it.
                    </Typography>
                  </Typography>
                }
              />
            )}
          </>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="contained" onClick={handleMove} disabled={!unit || !targetSampleId}>
          Move
        </Button>
      </DialogActions>
    </Dialog>
  );
}
