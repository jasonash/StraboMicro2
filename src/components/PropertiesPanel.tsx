/**
 * Properties Panel Component
 *
 * Displays metadata for the currently selected micrograph or spot.
 * Provides a dropdown menu to add/edit various types of geological data.
 *
 * Tab layout:
 * - Micrograph/Spot tab: Shows metadata for the selected micrograph or spot
 * - Sketches tab: Sketch layer management (only shown when micrograph is selected)
 * - Project tab: Shows project-level metadata
 */

import { useState, useEffect } from 'react';
import {
  Box,
  Typography,
  Snackbar,
  Alert,
  Tabs,
  Tab,
  Button,
  Menu,
  MenuItem,
  ListItemIcon,
  ListItemText,
  Divider,
} from '@mui/material';
import AutoFixHighIcon from '@mui/icons-material/AutoFixHigh';
import CircleIcon from '@mui/icons-material/Circle';
import { useAppStore } from '@/store';
import { findSpotById } from '@/store/helpers';
import { BreadcrumbsBar } from './BreadcrumbsBar';
import { EditingScope, PresenceMarks } from './Presence';
import { panelDialogTarget } from '@/utils/presence';
import { ReadOnlyScope, ReadOnlyNotice } from './ReadOnlyScope';
import { useReadOnlyReason, currentPermissions } from '@/hooks/usePermissions';
import { othersBeneath, othersBeneathMessage } from '@/utils/permissions';
import { ExportImagesDialog } from './dialogs/ExportImagesDialog';
import { CombinedDataTypeSelector } from './CombinedDataTypeSelector';
import { ConfirmDialog } from './dialogs/ConfirmDialog';
import { NotesDialog } from './dialogs/metadata/NotesDialog';
import { EditSampleDialog } from './dialogs/EditSampleDialog';
import { EditMicrographDialog } from './dialogs/metadata/EditMicrographDialog';
import { EditSpotDialog } from './dialogs/metadata/EditSpotDialog';
import { EditDatasetDialog } from './dialogs/EditDatasetDialog';
import { EditProjectDialog } from './dialogs/EditProjectDialog';
import { MineralogyDialog } from './dialogs/metadata/MineralogyDialog';
import { GrainInfoDialog } from './dialogs/metadata/graininfo/GrainInfoDialog';
import { FabricsDialog } from './dialogs/metadata/fabrics/FabricsDialog';
import { FracturesDialog } from './dialogs/metadata/fractures/FracturesDialog';
import { VeinsDialog } from './dialogs/metadata/veins/VeinsDialog';
import { FoldsDialog } from './dialogs/metadata/folds/FoldsDialog';
import { GrainBoundaryInfoDialog } from './dialogs/metadata/grainboundary/GrainBoundaryInfoDialog';
import { IntraGrainInfoDialog } from './dialogs/metadata/intragrain/IntraGrainInfoDialog';
import { ClasticDeformationBandInfoDialog } from './dialogs/metadata/clasticdeformationband/ClasticDeformationBandInfoDialog';
import { PseudotachylyteInfoDialog } from './dialogs/metadata/pseudotachylyte/PseudotachylyteInfoDialog';
import { FaultsShearZonesInfoDialog } from './dialogs/metadata/faultsshearzon es/FaultsShearZonesInfoDialog';
import { ExtinctionMicrostructureInfoDialog } from './dialogs/metadata/extinctionmicrostructure/ExtinctionMicrostructureInfoDialog';
import { AssociatedFilesInfoDialog } from './dialogs/metadata/associatedfiles/AssociatedFilesInfoDialog';
import { LinksInfoDialog } from './dialogs/metadata/links/LinksInfoDialog';
import { SpotTagsDialog } from './dialogs/SpotTagsDialog';
import { QuickApplyPresetEditorDialog } from './dialogs/QuickApplyPresetEditorDialog';
import { AddMicrographToGroupsDialog } from './dialogs/AddMicrographToGroupsDialog';
import { MetadataSummary } from './MetadataSummary';
import { CustomUserDataSummary } from './CustomUserDataSummary';
import { GrainSizeSummary, SavedGrainAnalysesSummary } from './GrainSizeSummary';
import { PointCountSummary } from './PointCountSummary';
import { StraboToolsSummary } from './StraboToolsSummary';
import { ProjectMetadataSection } from './ProjectMetadataSection';
import { SketchLayersPanel } from './SketchLayersPanel';
import { getPresetSummary } from '@/types/preset-types';
import type { PresetWithScope, QuickApplyPreset } from '@/types/preset-types';
import AddIcon from '@mui/icons-material/Add';

interface TabPanelProps {
  children?: React.ReactNode;
  index: number;
  value: number;
}

function TabPanel(props: TabPanelProps) {
  const { children, value, index, ...other } = props;

  return (
    <div
      role="tabpanel"
      hidden={value !== index}
      id={`properties-tabpanel-${index}`}
      aria-labelledby={`properties-tab-${index}`}
      style={{ height: '100%', overflow: 'auto' }}
      {...other}
    >
      {value === index && <Box sx={{ height: '100%' }}>{children}</Box>}
    </div>
  );
}

export function PropertiesPanel() {
  const project = useAppStore((state) => state.project);
  const activeMicrographId = useAppStore((state) => state.activeMicrographId);
  const activeMicrographName = useAppStore((state) =>
    state.activeMicrographId ? state.micrographIndex.get(state.activeMicrographId)?.name ?? '' : '');
  const activeSpotId = useAppStore((state) => state.activeSpotId);
  const deleteMicrograph = useAppStore((state) => state.deleteMicrograph);
  const deleteSpot = useAppStore((state) => state.deleteSpot);
  const selectMicrograph = useAppStore((state) => state.selectMicrograph);
  const selectActiveSpot = useAppStore((state) => state.selectActiveSpot);

  // Quick Spot Presets
  const getAllPresetsWithScope = useAppStore((state) => state.getAllPresetsWithScope);
  const applyPresetToSpot = useAppStore((state) => state.applyPresetToSpot);
  // Subscribed so the menu follows global preset edits; read through getAllPresetsWithScope
  useAppStore((state) => state.globalPresets);

  // Point count sessions
  const loadPointCountSessions = useAppStore((state) => state.loadPointCountSessions);

  // Sketch mode state
  const sketchModeActive = useAppStore((state) => state.sketchModeActive);

  const [openDialog, setOpenDialog] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<'micrograph' | 'spot' | null>(null);
  const [activeTab, setActiveTab] = useState(0);

  // Apply Preset menu state
  const [presetMenuAnchor, setPresetMenuAnchor] = useState<HTMLElement | null>(null);
  // "New Preset..." at the end of the menu: the spot the new preset is for (null = editor closed)
  const [newPresetForSpotId, setNewPresetForSpotId] = useState<string | null>(null);

  // Auto-switch to Micrograph/Spot tab when selection changes
  useEffect(() => {
    if (activeMicrographId || activeSpotId) {
      setActiveTab(0);
    }
  }, [activeMicrographId, activeSpotId]);

  // Auto-switch to Sketches tab when entering sketch mode
  useEffect(() => {
    if (sketchModeActive && activeMicrographId && !activeSpotId) {
      setActiveTab(1); // Sketches tab
    }
  }, [sketchModeActive, activeMicrographId, activeSpotId]);

  // Load point count sessions when viewing a micrograph (not a spot)
  useEffect(() => {
    if (activeMicrographId && !activeSpotId) {
      loadPointCountSessions(activeMicrographId);
    }
  }, [activeMicrographId, activeSpotId, loadPointCountSessions]);

  const handleTabChange = (_event: React.SyntheticEvent, newValue: number) => {
    setActiveTab(newValue);
  };

  // Image export dialog (single-micrograph mode)
  const [exportDialogOpen, setExportDialogOpen] = useState(false);

  // Feedback snackbar (preset application)
  const [snackbar, setSnackbar] = useState<{
    open: boolean;
    message: string;
    severity: 'success' | 'error' | 'info';
  }>({ open: false, message: '', severity: 'info' });

  const handleCloseSnackbar = () => {
    setSnackbar((prev) => ({ ...prev, open: false }));
  };

  // Find the sample for the active micrograph
  const findSampleForMicrograph = () => {
    if (!activeMicrographId || !project) return undefined;
    for (const dataset of project.datasets || []) {
      for (const sample of dataset.samples || []) {
        if (sample.micrographs?.some((m) => m.id === activeMicrographId)) {
          return sample;
        }
      }
    }
    return undefined;
  };

  // Find the dataset ID for the active micrograph
  const findDatasetIdForMicrograph = (): string | undefined => {
    if (!activeMicrographId || !project) return undefined;
    for (const dataset of project.datasets || []) {
      for (const sample of dataset.samples || []) {
        if (sample.micrographs?.some((m) => m.id === activeMicrographId)) {
          return dataset.id;
        }
      }
    }
    return undefined;
  };

  const sample = findSampleForMicrograph();
  const datasetId = findDatasetIdForMicrograph();

  // Determine what type of entity is selected (check spot first since it's more specific)
  const selectionType = activeSpotId ? 'spot' : activeMicrographId ? 'micrograph' : null;

  // Role checks of a shared project (17h, 17i): why each part is view only (null = editable)
  const entityReason = useReadOnlyReason(selectionType, activeSpotId ?? activeMicrographId);
  const micrographReason = useReadOnlyReason('micrograph', activeMicrographId);
  const spotReason = useReadOnlyReason('spot', activeSpotId);
  const projectReason = useReadOnlyReason('project', project?.id);
  const datasetReason = useReadOnlyReason('dataset', datasetId);
  const sampleReason = useReadOnlyReason('sample', sample?.id);
  const dialogReason = openDialog === 'project' ? projectReason
    : openDialog === 'dataset' ? datasetReason
      : openDialog === 'sample' ? sampleReason
        : entityReason;

  /** Delete asked for: a Contributor's delete must not take other people's items along (17i) */
  const askDelete = (kind: 'micrograph' | 'spot') => {
    const id = kind === 'micrograph' ? activeMicrographId : activeSpotId;
    const others = id ? othersBeneath(currentPermissions(), project, kind, id) : 0;
    if (others > 0) {
      setSnackbar({ open: true, message: othersBeneathMessage(kind, others), severity: 'error' });
      return;
    }
    setConfirmDelete(kind);
  };

  // Handle delete confirmation
  const handleConfirmDelete = () => {
    if (confirmDelete === 'micrograph' && activeMicrographId) {
      deleteMicrograph(activeMicrographId);
      selectMicrograph(null);
    } else if (confirmDelete === 'spot' && activeSpotId) {
      deleteSpot(activeSpotId);
      selectActiveSpot(null);
    }
    setConfirmDelete(null);
  };

  // Handle Apply Preset menu
  const handleOpenPresetMenu = (event: React.MouseEvent<HTMLButtonElement>) => {
    setPresetMenuAnchor(event.currentTarget);
  };

  const handleClosePresetMenu = () => {
    setPresetMenuAnchor(null);
  };

  const handleApplyPreset = (preset: PresetWithScope) => {
    if (activeSpotId) {
      applyPresetToSpot(preset.id, activeSpotId);
      setSnackbar({
        open: true,
        message: `Applied preset "${preset.name}"`,
        severity: 'success',
      });
    }
    handleClosePresetMenu();
  };

  // "New Preset..." opens the preset editor; the saved preset is applied to the spot the menu was opened on
  const handleNewPreset = () => {
    setNewPresetForSpotId(activeSpotId);
    handleClosePresetMenu();
  };

  const handleNewPresetSaved = (preset: QuickApplyPreset) => {
    if (!newPresetForSpotId) return;
    applyPresetToSpot(preset.id, newPresetForSpotId);
    setSnackbar({
      open: true,
      message: `Created and applied preset "${preset.name}"`,
      severity: 'success',
    });
  };

  // Get available presets for the menu
  const availablePresets = getAllPresetsWithScope();
  const globalPresets = availablePresets.filter((p) => p.scope === 'global');
  const projectPresets = availablePresets.filter((p) => p.scope === 'project');

  // Presets already applied to the active spot (application is an additive
  // merge and can't be undone, so re-applying is blocked)
  const activeSpot = activeSpotId && project ? findSpotById(project, activeSpotId) : null;
  const appliedPresetIds = new Set(activeSpot?.appliedPresetIds || []);

  // Determine the first tab label based on selection
  const firstTabLabel = activeSpotId ? 'Spot' : 'Micrograph';

  // Determine if we should show the Sketches tab (only for micrographs, not spots)
  const showSketchesTab = !activeSpotId && activeMicrographId;

  // Calculate tab indices based on whether Sketches tab is shown
  const projectTabIndex = showSketchesTab ? 2 : 1;

  return (
    <Box sx={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      {/* Tab Bar */}
      <Tabs
        value={activeTab}
        onChange={handleTabChange}
        variant="fullWidth"
        sx={{
          borderBottom: 1,
          borderColor: 'divider',
          '& .MuiTab-root': {
            color: 'text.primary',
            '&.Mui-selected': {
              color: 'text.primary',
            },
          },
          '& .MuiTabs-indicator': {
            backgroundColor: 'primary.main',
          },
        }}
      >
        <Tab label={firstTabLabel} disableRipple />
        {showSketchesTab && <Tab label="Sketches" disableRipple />}
        <Tab label="Project" disableRipple />
      </Tabs>

      {/* Micrograph/Spot Tab */}
      <TabPanel value={activeTab} index={0}>
        {!selectionType ? (
          <Box sx={{ p: 2, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Typography
              variant="body2"
              sx={{
                color: 'text.secondary',
                textAlign: 'center'
              }}>
              Select a micrograph or spot to view and edit metadata
            </Typography>
          </Box>
        ) : (
          <ReadOnlyScope readOnly={entityReason !== null} reason={entityReason}>
          <Box sx={{ p: 2, display: 'flex', flexDirection: 'column', height: '100%' }}>
            {/* Panel Title */}
            <Box sx={{ display: 'flex', alignItems: 'center', mb: 1 }}>
              <Typography variant="h6" sx={{ fontWeight: 600 }}>
                {selectionType === 'spot' ? 'Spot Details' : 'Micrograph Details'}
              </Typography>
              {/* Who else is editing it right now (17am) */}
              {selectionType === 'spot' && activeSpotId && <PresenceMarks type="spot" id={activeSpotId} />}
              {selectionType !== 'spot' && activeMicrographId && <PresenceMarks type="micrograph" id={activeMicrographId} />}
            </Box>

            {/* Breadcrumbs Navigation Bar */}
            <BreadcrumbsBar
              onExport={() => setExportDialogOpen(true)}
              onDeleteMicrograph={micrographReason === null ? () => askDelete('micrograph') : undefined}
              onDeleteSpot={spotReason === null ? () => askDelete('spot') : undefined}
            />

            <ReadOnlyNotice />

            {/* Combined Data Type Selector (adding data changes this micrograph or spot) */}
            {entityReason === null && (
              <>
                <Typography variant="subtitle1" sx={{ mb: 1, fontWeight: 600 }}>
                  Add Data:
                </Typography>
                <Box sx={{ mb: 3 }}>
                  <CombinedDataTypeSelector
                    context={selectionType}
                    onSelectModal={(modal) => setOpenDialog(modal)}
                  />
                </Box>
              </>
            )}

            {/* Apply Preset Button (spots only) */}
            {selectionType === 'spot' && entityReason === null && (
              <Box sx={{ mb: 2 }}>
                <Button
                  variant="outlined"
                  size="small"
                  startIcon={<AutoFixHighIcon />}
                  onClick={handleOpenPresetMenu}
                  sx={{ textTransform: 'none' }}
                >
                  Apply Preset
                </Button>
                <Menu
                  anchorEl={presetMenuAnchor}
                  open={Boolean(presetMenuAnchor)}
                  onClose={handleClosePresetMenu}
                  anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                  transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                >
                  {globalPresets.length > 0 && (
                    <MenuItem disabled sx={{ opacity: 0.7, fontSize: '0.75rem' }}>
                      Global Presets
                    </MenuItem>
                  )}
                  {globalPresets.map((preset) => (
                    <MenuItem
                      key={preset.id}
                      onClick={() => handleApplyPreset(preset)}
                      disabled={appliedPresetIds.has(preset.id)}
                    >
                      <ListItemIcon>
                        <CircleIcon sx={{ color: preset.color, fontSize: 16 }} />
                      </ListItemIcon>
                      <ListItemText
                        primary={preset.name}
                        secondary={
                          appliedPresetIds.has(preset.id)
                            ? 'Already applied'
                            : getPresetSummary(preset).join(', ') || 'No data'
                        }
                        slotProps={{
                          primary: { variant: 'body2' },
                          secondary: { variant: 'caption' }
                        }} />
                    </MenuItem>
                  ))}
                  {globalPresets.length > 0 && projectPresets.length > 0 && <Divider />}
                  {projectPresets.length > 0 && (
                    <MenuItem disabled sx={{ opacity: 0.7, fontSize: '0.75rem' }}>
                      Project Presets
                    </MenuItem>
                  )}
                  {projectPresets.map((preset) => (
                    <MenuItem
                      key={preset.id}
                      onClick={() => handleApplyPreset(preset)}
                      disabled={appliedPresetIds.has(preset.id)}
                    >
                      <ListItemIcon>
                        <CircleIcon sx={{ color: preset.color, fontSize: 16 }} />
                      </ListItemIcon>
                      <ListItemText
                        primary={preset.name}
                        secondary={
                          appliedPresetIds.has(preset.id)
                            ? 'Already applied'
                            : getPresetSummary(preset).join(', ') || 'No data'
                        }
                        slotProps={{
                          primary: { variant: 'body2' },
                          secondary: { variant: 'caption' }
                        }} />
                    </MenuItem>
                  ))}
                  {availablePresets.length > 0 && <Divider />}
                  <MenuItem onClick={handleNewPreset} data-testid="apply-preset-new" sx={{ color: 'primary.main', gap: 1 }}>
                    <AddIcon fontSize="small" />
                    New Preset...
                  </MenuItem>
                </Menu>
                <QuickApplyPresetEditorDialog
                  open={newPresetForSpotId !== null}
                  onClose={() => setNewPresetForSpotId(null)}
                  defaultScope="project"
                  onSaved={handleNewPresetSaved}
                />
              </Box>
            )}

            {/* Metadata Summary Section */}
            <Box sx={{ flex: 1, overflow: 'auto' }}>
              <Typography variant="subtitle1" sx={{ mb: 1, fontWeight: 600 }}>
                Collected Data:
              </Typography>

              <MetadataSummary
                micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
                spotId={activeSpotId || undefined}
                onEditSection={(sectionId) => setOpenDialog(sectionId)}
              />

              {/* The user's own spreadsheet columns (Tools > Custom User Data...) */}
              <CustomUserDataSummary
                micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
                spotId={activeSpotId || undefined}
              />

              {/* Inline analytical summaries (micrograph only) */}
              {!activeSpotId && activeMicrographId && (
                <>
                  <GrainSizeSummary micrographId={activeMicrographId} />
                  <SavedGrainAnalysesSummary micrographId={activeMicrographId} />
                  <PointCountSummary micrographId={activeMicrographId} />
                  <StraboToolsSummary micrographId={activeMicrographId} />
                </>
              )}
            </Box>
          </Box>
          </ReadOnlyScope>
        )}
      </TabPanel>

      {/* Sketches Tab (only shown for micrographs) */}
      {showSketchesTab && (
        <TabPanel value={activeTab} index={1}>
          <Box sx={{ p: 2, height: '100%', display: 'flex', flexDirection: 'column' }}>
            <Typography variant="h6" sx={{ mb: 2, fontWeight: 600 }}>
              Sketch Layers
            </Typography>
            <Box sx={{ flex: 1, display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
              <ReadOnlyScope readOnly={micrographReason !== null} reason={micrographReason}>
                <ReadOnlyNotice />
                <SketchLayersPanel />
              </ReadOnlyScope>
            </Box>
          </Box>
        </TabPanel>
      )}

      {/* Project Tab */}
      <TabPanel value={activeTab} index={projectTabIndex}>
        {!project ? (
          <Box sx={{ p: 2, height: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Typography
              variant="body2"
              sx={{
                color: 'text.secondary',
                textAlign: 'center'
              }}>
              No project open
            </Typography>
          </Box>
        ) : (
          <Box sx={{ p: 2 }}>
            <ProjectMetadataSection
              onEditProject={() => setOpenDialog('project')}
            />
            {/* Every spot's Custom User Data in one table (only when there is some) */}
            <Box sx={{ mt: 2 }}>
              <CustomUserDataSummary wholeProject />
            </Box>
            {/* Saved All-micrograph Grain Size analyses (Claire #64) */}
            <Box sx={{ mt: 2 }}>
              <SavedGrainAnalysesSummary />
            </Box>
          </Box>
        )}
      </TabPanel>

      {/* Dialogs: view only when what they edit cannot be changed here (17h, 17i) */}
      <ReadOnlyScope readOnly={dialogReason !== null} reason={dialogReason}>
      <EditingScope target={panelDialogTarget(openDialog, {
        projectId: project?.id ?? null, datasetId: datasetId ?? null, sampleId: sample?.id ?? null,
        micrographId: activeMicrographId, spotId: activeSpotId,
      })}>
      {openDialog === 'notes' && (
        <NotesDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'project' && project && (
        <EditProjectDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
        />
      )}

      {openDialog === 'dataset' && datasetId && (
        <EditDatasetDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          datasetId={datasetId}
        />
      )}

      {openDialog === 'sample' && sample && (
        <EditSampleDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          sample={sample}
        />
      )}

      {openDialog === 'micrograph' && activeMicrographId && (
        <EditMicrographDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeMicrographId}
        />
      )}

      {openDialog === 'spot' && activeSpotId && (
        <EditSpotDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          spotId={activeSpotId}
        />
      )}

      {openDialog === 'mineralogy' && (
        <MineralogyDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'grain' && (
        <GrainInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'fabric' && (
        <FabricsDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'fracture' && (
        <FracturesDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'vein' && (
        <VeinsDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'fold' && (
        <FoldsDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'grainBoundary' && (
        <GrainBoundaryInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'intraGrain' && (
        <IntraGrainInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'clastic' && (
        <ClasticDeformationBandInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'pseudotachylyte' && (
        <PseudotachylyteInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'faultsShearZones' && (
        <FaultsShearZonesInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'extinctionMicrostructures' && (
        <ExtinctionMicrostructureInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {openDialog === 'files' && (
        <AssociatedFilesInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      {/* Tags of the spot / groups of the micrograph (Claire's issue #61) */}
      {openDialog === 'tags' && activeSpotId && (
        <SpotTagsDialog open onClose={() => setOpenDialog(null)} spotId={activeSpotId} />
      )}
      {openDialog === 'groups' && activeMicrographId && !activeSpotId && (
        <AddMicrographToGroupsDialog
          open
          onClose={() => setOpenDialog(null)}
          micrographId={activeMicrographId}
          micrographName={activeMicrographName}
        />
      )}

      {openDialog === 'links' && (
        <LinksInfoDialog
          isOpen={true}
          onClose={() => setOpenDialog(null)}
          micrographId={activeSpotId ? undefined : (activeMicrographId || undefined)}
          spotId={activeSpotId || undefined}
        />
      )}

      </EditingScope>
      {/* Delete Confirmation Dialog */}
      </ReadOnlyScope>

      <ConfirmDialog
        open={confirmDelete !== null}
        onCancel={() => setConfirmDelete(null)}
        onConfirm={handleConfirmDelete}
        title={confirmDelete === 'micrograph' ? 'Delete Micrograph' : 'Delete Spot'}
        message={
          confirmDelete === 'micrograph'
            ? 'Are you sure you want to delete this micrograph?'
            : 'Are you sure you want to delete this spot?'
        }
        confirmLabel="Delete"
        confirmColor="error"
      />

      {/* Feedback Snackbar */}
      <Snackbar
        open={snackbar.open}
        autoHideDuration={snackbar.severity === 'info' ? null : 4000}
        onClose={handleCloseSnackbar}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
      >
        <Alert
          onClose={handleCloseSnackbar}
          severity={snackbar.severity}
          variant="filled"
          sx={{
            width: '100%',
            color: '#fff', // White text for all messages
            // Use app's primary pinkish-red for info messages
            ...(snackbar.severity === 'info' && {
              backgroundColor: '#e44c65',
            }),
          }}
        >
          {snackbar.message}
        </Alert>
      </Snackbar>

      {/* Image export dialog for the active micrograph */}
      {activeMicrographId && (
        <ExportImagesDialog
          open={exportDialogOpen}
          onClose={() => setExportDialogOpen(false)}
          mode={{ kind: 'single', micrographId: activeMicrographId }}
        />
      )}
    </Box>
  );
}
