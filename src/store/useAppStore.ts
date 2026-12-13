/**
 * StraboMicro Application Store
 *
 * Zustand store for managing application state including:
 * - Project data (ProjectMetadata hierarchy)
 * - Navigation state (active selections)
 * - Viewer state (zoom, pan, tool)
 * - UI preferences (persisted to file via Electron IPC)
 */

import { create } from 'zustand';
import { devtools, persist, createJSONStorage, type PersistStorage } from 'zustand/middleware';
import { createSessionSaver } from './sessionSaver';
import { installUndoHistory, resetUndoHistory } from './undoHistory';
import { DEFAULT_IMAGE_EXPORT_PREFERENCES, type ImageExportPreferences } from '@/types/image-export-types';
import { DEFAULT_QUICK_CLASSIFY_SHORTCUTS } from '@/utils/quickClassifyDefaults';

let flushSessionFile: (() => Promise<void>) | null = null;

/** Writes a session change that is still waiting (before the window closes). */
export function flushSessionSave(): Promise<void> {
  return flushSessionFile ? flushSessionFile() : Promise.resolve();
}

/**
 * Where the saved session goes: one file written by the main process (in
 * packaged builds localStorage is not reliable), through `sessionSaver`, which
 * writes only when saved state changed and at most once a second. Outside
 * Electron (browser, Node tests) it is localStorage.
 */
function sessionStorageFor<S>(): PersistStorage<S> {
  const inBrowser = createJSONStorage<S>(() => localStorage);
  const inFile = createSessionSaver<S>({
    read: async () => (window.api?.session ? window.api.session.getItem() : null),
    write: async (json) => {
      await window.api?.session?.setItem(json);
    },
  });
  flushSessionFile = inFile.flush;
  const pick = (): PersistStorage<S> | undefined => (window.api?.session ? inFile : inBrowser);
  return {
    getItem: (name) => pick()?.getItem(name) ?? null,
    setItem: (name, value) => pick()?.setItem(name, value),
    removeItem: (name) => pick()?.removeItem(name),
  };
}
import {
  ProjectMetadata,
  DatasetMetadata,
  SampleMetadata,
  MicrographMetadata,
  Spot,
  GroupMetadata,
  Tag,
  SimpleCoord,
  SketchLayer,
  SketchStroke,
  SketchText,
  SavedGrainAnalysis,
} from '@/types/project-types';
import * as turf from '@turf/turf';
import polygonClipping from 'polygon-clipping';
import {
  PointCountSession,
  PointCountSessionSummary,
  calculateSessionSummary,
} from '@/types/point-count-types';
import type {
  QuickApplyPreset,
  PresetWithScope,
  PresetScope,
  PresetData,
  PresetKeyBindings,
} from '@/types/preset-types';
import type { MineralColorEntry, SpotColorMode, SpotLabelMode } from '@/types/mineral-color-types';
import { DEFAULT_MINERAL_COLORS } from '@/constants/mineralColorDefaults';
import { v4 as uuidv4 } from 'uuid';
import { PRESET_FEATURE_FIELDS } from '@/types/preset-types';
import {
  bindPresetKey,
  keysAfterCopy,
  keysForOpenedProject,
  keysOfPresets,
  planPresetCopy,
  withoutPresetKey,
} from '@/utils/presetLibrary';
import type { PresetConflictChoice, PresetCopyPlan } from '@/utils/presetLibrary';
import {
  updateMicrograph,
  updateSpot,
  buildMicrographIndex,
  buildSpotIndex,
  projectIndexes,
  findSpotParentMicrograph,
  findMicrographById,
  mergePresetIntoSpot,
  dropDeadMemberIds,
} from './helpers';
import type { TiledViewerRef } from '@/components/TiledViewer';
import { applySiblingLink, repairSiblingPlacements } from '@/utils/siblingPlacement';
import { affineRealScale, repairAffineScales, setScaleWithCascade } from '@/utils/affineScale';
import { repairSpotGeometryTypes } from '@/utils/spotGeometryType';
import { NO_SPOT_FILTER, type SpotFilter } from '@/utils/spotDataSections';
import type { AnalysisHome } from '@/utils/savedGrainAnalyses';
import { moveMicrographToSample as moveMicrographInProject } from '@/utils/moveMicrograph';

/**
 * Repairs for projects saved by earlier versions, when a project is opened or the session
 * restores it: PPL/XPL pairs saved before every pairing path placed the XPL where its PPL is,
 * affine placements saved with a stand-in scale before 2026-10-19 (src/utils/affineScale.ts),
 * and spot shape types saved as 'Polygon' by Split and Merge (src/utils/spotGeometryType.ts).
 * Returns the project itself when nothing needed repairing.
 */
/** Keys of global presets; before they were kept apart, the global ones among the live keys */
function globalKeysOf(state: Pick<AppState, 'globalPresetKeys' | 'presetKeyBindings' | 'globalPresets'>): PresetKeyBindings {
  return state.globalPresetKeys ?? keysOfPresets(state.presetKeyBindings, state.globalPresets);
}

/** A change of keys: the live ones, the global ones, and what is remembered for the open project */
function presetKeyState(
  state: Pick<AppState, 'project' | 'presetKeysByProject'>,
  presetKeyBindings: PresetKeyBindings,
  globalPresetKeys: PresetKeyBindings
) {
  return {
    presetKeyBindings,
    globalPresetKeys,
    presetKeysByProject: state.project
      ? { ...state.presetKeysByProject, [state.project.id]: presetKeyBindings }
      : state.presetKeysByProject,
  };
}

function repairOnOpen(loaded: ProjectMetadata): { project: ProjectMetadata; repairs: number } {
  const copy = structuredClone(loaded);
  const siblings = repairSiblingPlacements(copy);
  if (siblings.length > 0) {
    console.log(`[Store] Placed ${siblings.length} XPL sibling(s) with their PPL: ${siblings.join(', ')}`);
  }
  const scales = repairAffineScales(copy);
  if (scales.length > 0) {
    console.log(`[Store] Real scale for ${scales.length} affine-placed micrograph(s): ${scales.join(', ')}`);
  }
  const shapes = repairSpotGeometryTypes(copy);
  if (shapes.length > 0) {
    console.log(`[Store] Shape type spelled 'polygon' for ${shapes.length} spot(s): ${shapes.join(', ')}`);
  }
  const repairs = siblings.length + scales.length + shapes.length;
  return { project: repairs > 0 ? copy : loaded, repairs };
}

// ============================================================================
// TYPE DEFINITIONS
// ============================================================================

export type DrawingTool = 'select' | 'point' | 'line' | 'polygon' | 'grain' | 'measure' | 'sketch-pen' | 'sketch-marker' | 'sketch-eraser' | 'sketch-text' | null;

/** Tools that make spots: auto spot mode, its strip and Esc apply to them, and a drag pans ('grain' = Grain Spot) */
export function isSpotTool(tool: DrawingTool): boolean {
  return tool === 'point' || tool === 'line' || tool === 'polygon' || tool === 'grain';
}
export type SidebarTab = 'samples' | 'groups' | 'spots' | 'tags';
export type ThemeMode = 'dark' | 'light' | 'system';

interface AppState {
  // ========== PROJECT STATE ==========
  project: ProjectMetadata | null;
  projectFilePath: string | null;
  isDirty: boolean;
  // Transient (not persisted): false until the startup validation of the
  // rehydrated project has settled. Gates the Viewer's initial image load so it
  // doesn't race the validation that clears a stale session for a deleted project.
  startupValidationComplete: boolean;

  // ========== NAVIGATION STATE ==========
  activeDatasetId: string | null;
  activeSampleId: string | null;
  activeMicrographId: string | null;
  activeSpotId: string | null; // Single active spot for properties panel
  /** goToSpot asks the viewer to frame this spot once its micrograph's image is on screen (TiledViewer clears it) */
  spotFocusRequest: { spotId: string; micrographId: string } | null;
  micrographNavigationStack: string[]; // Stack of micrograph IDs for back navigation (drill-down)

  // ========== SELECTION STATE ==========
  selectedSpotIds: string[]; // Multi-selection for batch operations
  spotLassoToolActive: boolean; // Whether toolbar lasso tool is active for spot selection

  // ========== SPLIT MODE STATE ==========
  splitModeSpotId: string | null; // When set, user is drawing a split line on this spot

  // ========== VIEWER STATE ==========
  activeTool: DrawingTool;
  editingSpotId: string | null; // Spot currently being edited
  editingGeometry: Array<{ X: number; Y: number }> | null; // Draft geometry during editing (not saved)
  originalGeometry: Array<{ X: number; Y: number }> | null; // Backup of original geometry for cancel
  zoom: number;
  pan: { x: number; y: number };
  spotLabelMode: SpotLabelMode;
  showMicrographOutlines: boolean;
  showRecursiveSpots: boolean;
  /** View > Show Parent Spots: the spots of the micrographs above the one in the viewer (Peter, 2026-10-29) */
  showParentSpots: boolean;
  showArchivedSpots: boolean;
  /** View > Filter Spots...: dims or hides spots by their data; this computer only, cleared with the project */
  spotFilter: SpotFilter;
  spotFilterPanelOpen: boolean;
  /** View > Micrograph Visibility... panel open (closed with the project) */
  micrographVisibilityPanelOpen: boolean;
  showRulers: boolean;
  spotOverlayOpacity: number;
  /** Last-used image export settings (File > Export Images / micrograph export button) */
  imageExportOptions: ImageExportPreferences;
  viewerRef: React.RefObject<TiledViewerRef | null> | null;

  // ========== UI STATE (persisted) ==========
  sidebarTab: SidebarTab;
  detailsPanelOpen: boolean;
  theme: ThemeMode;

  // ========== SIDEBAR EXPANSION STATE (persisted) ==========
  expandedDatasets: string[];
  expandedSamples: string[];
  expandedMicrographs: string[];

  // ========== NAVIGATION GUARD (for unsaved changes warnings) ==========
  // Callback that returns true if navigation should proceed, false to block
  // Used by DetailedNotesPanel to intercept navigation when there are unsaved notes
  navigationGuard: (() => Promise<boolean>) | null;

  // ========== QUICK CLASSIFY STATE ==========
  /** Whether Quick Classify toolbar is visible */
  quickClassifyVisible: boolean;
  /** User-configured keyboard shortcuts for classification (key -> mineral name) */
  quickClassifyShortcuts: Record<string, string>;
  /** Whether Statistics Panel is visible */
  statisticsPanelVisible: boolean;
  /** Whether Batch Edit Spots dialog is visible */
  batchEditDialogOpen: boolean;

  // ========== QUICK APPLY PRESETS STATE (global - persisted) ==========
  /** Global presets stored app-wide (not project-specific) */
  globalPresets: QuickApplyPreset[];
  /** Key bindings for presets (keys "1"-"9" -> preset ID) */
  presetKeyBindings: PresetKeyBindings;
  /** Keys of global presets, the start of a project with no remembered keys (null: not worked out yet, older settings) */
  globalPresetKeys: PresetKeyBindings | null;
  /** Keys per project id, on this computer only (presetKeyBindings = those of the open project) */
  presetKeysByProject: Record<string, PresetKeyBindings>;

  // ========== AUTO SPOT MODE (personal, persisted; docs/auto-spot-mode-design.md) ==========
  /** Spot tools place and name spots without the New Spot dialog */
  autoSpotMode: boolean;
  /** Preset for auto spots (name pattern, color, data); null = the project's default name */
  autoSpotPresetId: string | null;

  // ========== POINT COUNT MODE STATE ==========
  /** Whether Point Count mode is active (separate from spots) */
  pointCountMode: boolean;
  /** Currently active Point Count session */
  activePointCountSession: PointCountSession | null;
  /** List of sessions for the current micrograph (summaries only, not full data) */
  pointCountSessionList: PointCountSessionSummary[];
  /** Index of the currently selected point in the session (-1 = none) */
  currentPointIndex: number;
  /** Whether lasso selection tool is active */
  lassoToolActive: boolean;
  /** Indices of points selected via lasso (for batch operations) */
  selectedPointIndices: number[];

  // ========== QUICK EDIT MODE STATE ==========
  /** Whether Quick Edit mode is active */
  quickEditMode: boolean;
  /** IDs of spots included in this Quick Edit session (in sorted order) */
  quickEditSpotIds: string[];
  /** Current index in quickEditSpotIds array */
  quickEditCurrentIndex: number;
  /** Set of spot IDs that have been reviewed (classified, skipped, or deleted) */
  quickEditReviewedIds: string[];
  /** Number of spots deleted during this session (for stats) */
  quickEditDeletedCount: number;
  /** Sort order for Quick Edit navigation */
  quickEditSortOrder: 'spatial' | 'size' | 'creation' | 'random';
  /** Filter applied when entering Quick Edit */
  quickEditFilter: 'all' | 'unclassified';

  // ========== XPL/PPL SIBLING VIEW STATE ==========
  /** Whether currently viewing the sibling (XPL) instead of primary (PPL) */
  siblingViewActive: boolean;
  /** Flag indicating a sibling toggle is in progress (for TiledViewer to preserve view state) */
  siblingToggleInProgress: boolean;
  /** Cached zoom level before toggling to sibling */
  siblingCachedZoom: number | null;
  /** Cached pan position before toggling to sibling */
  siblingCachedPosition: { x: number; y: number } | null;

  // ========== SKETCH OVERLAY STATE ==========
  /** ID of the currently active sketch layer (for drawing/editing) */
  activeSketchLayerId: string | null;
  /** Whether sketch mode is active (shows sketch toolbar, enables sketch tools) */
  sketchModeActive: boolean;
  /** Current stroke color for sketch tools (hex string) */
  sketchStrokeColor: string;
  /** Current stroke width for sketch tools (in image pixels) */
  sketchStrokeWidth: number;
  /** Current font size for sketch text tool (in image pixels) */
  sketchFontSize: number;
  /** Whether the sketch text input overlay is currently active (open for editing) */
  sketchTextInputActive: boolean;

  // ========== GENERATION SETTINGS (persisted) ==========
  /** Last used point counting settings */
  lastPointCountSettings: {
    gridType: 'regular' | 'random' | 'stratified';
    pointCount: number;
    offsetByHalfSpacing: boolean;
    pointSize: number;
    color: string;
    opacity: number;
    namingPattern: string;
  } | null;
  /** Last used grain detection settings */
  lastGrainDetectionSettings: {
    sensitivity: number;
    minGrainSize: number;
    edgeContrast: number;
    simplifyOutlines: boolean;
    outputType: 'polygons' | 'points';
    presetName: string;
    color: string;
    opacity: number;
    namingPattern: string;
  } | null;

  // ========== MINERAL COLOR STATE ==========
  /** Current spot color mode: 'spot-color' (default) or 'mineral-color' */
  spotColorMode: SpotColorMode;
  /** Global mineral color assignments (persisted to app prefs) */
  globalMineralColors: MineralColorEntry[];

  // ========== COMPUTED INDEXES (for performance) ==========
  micrographIndex: Map<string, MicrographMetadata>;
  spotIndex: Map<string, Spot>;

  // ========== PROJECT ACTIONS ==========
  loadProject: (project: ProjectMetadata, filePath: string | null) => void;
  closeProject: () => void;
  saveProject: () => void;
  markDirty: () => void;
  markClean: () => void;

  // ========== NAVIGATION ACTIONS ==========
  selectDataset: (id: string | null) => void;
  selectSample: (id: string | null) => void;
  selectMicrograph: (id: string | null) => Promise<boolean>; // Returns true if navigation succeeded
  selectActiveSpot: (id: string | null) => Promise<boolean>; // Returns true if navigation succeeded
  /** Show a spot wherever it is: switch to its micrograph, select it, zoom to it (chat links, Activity) */
  goToSpot: (spotId: string) => Promise<boolean>;
  clearSpotFocusRequest: () => void;
  drillDownToMicrograph: (id: string) => Promise<boolean>; // Navigate to child micrograph (pushes current to stack)
  navigateBack: () => Promise<boolean>; // Go back to previous micrograph in stack
  clearNavigationStack: () => void; // Clear the navigation stack

  // ========== SELECTION ACTIONS ==========
  selectSpot: (id: string, multiSelect?: boolean) => void;
  deselectSpot: (id: string) => void;
  clearSpotSelection: () => void;
  setSpotLassoToolActive: (active: boolean) => void;

  // ========== SPLIT MODE ACTIONS ==========
  setSplitModeSpotId: (spotId: string | null) => void;

  // ========== XPL/PPL SIBLING ACTIONS ==========
  /** Toggle between PPL (primary) and XPL (sibling) view */
  toggleSiblingView: () => void;
  /** Clear the sibling toggle in progress flag (called by TiledViewer after image loads) */
  clearSiblingToggleInProgress: () => void;
  /** Link two micrographs as PPL/XPL siblings (bidirectional) */
  linkSiblingImages: (primaryId: string, secondaryId: string) => void;
  /** Remove sibling link from both micrographs */
  unlinkSiblingImages: (micrographId: string) => void;
  /** Get the sibling ID for a micrograph (if any) */
  getSiblingId: (micrographId: string | null) => string | null;

  // ========== SKETCH OVERLAY ACTIONS ==========
  /** Add a new sketch layer to a micrograph */
  addSketchLayer: (micrographId: string, layer?: Partial<SketchLayer>) => string;
  /** Remove a sketch layer from a micrograph */
  removeSketchLayer: (micrographId: string, layerId: string) => void;
  /** Rename a sketch layer */
  renameSketchLayer: (micrographId: string, layerId: string, name: string) => void;
  /** Set visibility of a sketch layer */
  setSketchLayerVisible: (micrographId: string, layerId: string, visible: boolean) => void;
  /** Add a stroke to a sketch layer */
  addSketchStroke: (micrographId: string, layerId: string, stroke: SketchStroke) => void;
  /** Remove a stroke from a sketch layer */
  removeSketchStroke: (micrographId: string, layerId: string, strokeId: string) => void;
  /** Add a text annotation to a sketch layer */
  addSketchText: (micrographId: string, layerId: string, text: SketchText) => void;
  /** Remove a text annotation from a sketch layer */
  removeSketchText: (micrographId: string, layerId: string, textId: string) => void;
  /** Update a text annotation in a sketch layer */
  updateSketchText: (micrographId: string, layerId: string, textId: string, updates: Partial<SketchText>) => void;
  /** Set the active sketch layer for editing */
  setActiveSketchLayerId: (layerId: string | null) => void;
  /** Get sketch layers for a micrograph */
  getSketchLayers: (micrographId: string | null) => SketchLayer[];
  /** Enable/disable sketch mode (shows sketch toolbar) */
  setSketchModeActive: (active: boolean) => void;
  /** Set the stroke color for sketch tools */
  setSketchStrokeColor: (color: string) => void;
  /** Set the stroke width for sketch tools */
  setSketchStrokeWidth: (width: number) => void;
  /** Set the font size for sketch text tool */
  setSketchFontSize: (size: number) => void;
  /** Set whether the sketch text input overlay is active */
  setSketchTextInputActive: (active: boolean) => void;

  // ========== CRUD: DATASET ==========
  addDataset: (dataset: DatasetMetadata) => void;
  updateDataset: (id: string, updates: Partial<DatasetMetadata>) => void;
  deleteDataset: (id: string) => void;
  reorderDatasets: (orderedIds: string[]) => void;

  // ========== CRUD: SAMPLE ==========
  addSample: (datasetId: string, sample: SampleMetadata) => void;
  updateSample: (id: string, updates: Partial<SampleMetadata>) => void;
  deleteSample: (id: string) => void;
  reorderSamples: (datasetId: string, orderedIds: string[]) => void;

  // ========== CRUD: MICROGRAPH ==========
  /**
   * Add a micrograph to the sample with the given id. Returns false (and leaves the
   * store untouched) when no such sample exists in the current project — callers MUST
   * check this and surface a failure instead of assuming the add succeeded.
   */
  addMicrograph: (sampleId: string, micrograph: MicrographMetadata) => boolean;
  updateMicrographMetadata: (id: string, updates: Partial<MicrographMetadata>) => void;
  /**
   * Update several micrographs, each with its own changes, in ONE store write
   * (each updateMicrographMetadata call copies the whole project)
   */
  updateMicrographsMetadata: (updatesByMicrographId: Record<string, Partial<MicrographMetadata>>) => void;
  /**
   * Set scalePixelsPerCentimeter on a micrograph; the micrographs placed on it keep their size
   * and place (src/utils/affineScale.ts cascadeScale: rectangles change by the same ratio,
   * affine ones get their real scale, point-placed ones keep their measured scale).
   */
  updateMicrographScaleWithCascade: (id: string, newScale: number) => void;
  /**
   * Save a micrograph's placement (Edit Micrograph Location, Place children automatically):
   * an affine placement gets its real scale from its parent's, and when the stored scale
   * changes, the micrographs placed on it keep their size and place (as above).
   */
  placeMicrograph: (id: string, updates: Partial<MicrographMetadata>) => void;
  deleteMicrograph: (id: string) => void;
  /** Delete several micrographs (with their descendants and PPL/XPL siblings) at once - single undo step */
  deleteMicrographs: (ids: string[]) => void;
  reorderMicrographs: (sampleId: string, parentId: string | null, orderedIds: string[]) => void;
  /**
   * Move a micrograph to another sample, with its PPL/XPL sibling and everything placed on them
   * (src/utils/moveMicrograph.ts). deleteEmptySource also removes the sample the move leaves
   * with no micrographs. One undo step. Returns false when nothing could move.
   */
  moveMicrographToSample: (micrographId: string, targetSampleId: string, deleteEmptySource: boolean) => boolean;

  // ========== CRUD: SPOT ==========
  addSpot: (micrographId: string, spot: Spot) => void;
  /** Add multiple spots at once (for generation results) - more efficient than calling addSpot N times */
  addSpots: (micrographId: string, spots: Spot[]) => void;
  updateSpotData: (id: string, updates: Partial<Spot>) => void;
  /**
   * Update several spots, each with its own changes, in ONE store write
   * (Edit n Spots). Never call updateSpotData once per spot for this: each
   * call copies the whole project, so a few hundred spots of a large project
   * froze the window for many seconds.
   */
  updateSpotsData: (updatesBySpotId: Record<string, Partial<Spot>>) => void;
  /** Update multiple spots with the same changes (batch edit) */
  batchUpdateSpots: (spotIds: string[], updates: Partial<Spot>) => void;
  deleteSpot: (id: string) => void;
  /** Delete multiple spots at once (for batch delete) - single undo step */
  batchDeleteSpots: (spotIds: string[]) => void;
  /** Clear all spots from a specific micrograph */
  clearAllSpots: (micrographId: string) => void;
  /** Merge multiple polygon spots into a single spot */
  mergeSpots: (spotIds: string[]) => string | null;
  /** Split a polygon spot with a line, creating multiple spots */
  splitSpot: (spotId: string, splitLine: SimpleCoord[]) => string[] | null;

  /** Mark startup project validation as settled, unblocking the Viewer's initial load */
  setStartupValidationComplete: (value: boolean) => void;

  // ========== QUICK CLASSIFY ACTIONS ==========
  /** Toggle Quick Classify toolbar visibility */
  setQuickClassifyVisible: (visible: boolean) => void;
  /** Update keyboard shortcut configuration */
  setQuickClassifyShortcuts: (shortcuts: Record<string, string>) => void;
  /** Toggle Statistics Panel visibility */
  setStatisticsPanelVisible: (visible: boolean) => void;
  /** Toggle Batch Edit dialog visibility */
  setBatchEditDialogOpen: (open: boolean) => void;

  // ========== GRAIN ANALYSIS SELECTION STATE ==========
  /** Grain analysis spot filter mode */
  grainAnalysisSpotFilter: 'all' | 'selected';
  /** Grain analysis selected spot IDs (when filter is 'selected') */
  grainAnalysisSelectedSpotIds: string[];

  // ========== GRAIN ANALYSIS SELECTION ACTIONS ==========
  /** Set grain analysis spot filter mode */
  setGrainAnalysisSpotFilter: (filter: 'all' | 'selected') => void;
  /** Set grain analysis selected spot IDs */
  setGrainAnalysisSelectedSpotIds: (ids: string[]) => void;
  /** Add a saved Grain Size analysis, or replace the one with its id (Claire #64; undoable) */
  saveGrainAnalysis: (home: AnalysisHome, analysis: SavedGrainAnalysis) => void;
  /** Remove a saved Grain Size analysis (undoable) */
  deleteGrainAnalysis: (home: AnalysisHome, id: string) => void;

  // ========== MINERAL COLOR ACTIONS ==========
  /** Set the spot color mode */
  setSpotColorMode: (mode: SpotColorMode) => void;
  /** Replace all global mineral color entries */
  setGlobalMineralColors: (entries: MineralColorEntry[]) => void;
  /** Update a single global mineral color */
  updateGlobalMineralColor: (mineral: string, color: string) => void;
  /** Add a new global mineral color entry */
  addGlobalMineralColor: (entry: MineralColorEntry) => void;
  /** Remove a global mineral color entry by mineral name */
  removeGlobalMineralColor: (mineral: string) => void;
  /** Reset global mineral colors to defaults */
  resetGlobalMineralColors: () => void;
  /** Set or clear project-level mineral color overrides */
  setProjectMineralColors: (entries: MineralColorEntry[] | null) => void;
  /** Change Custom User Data (import, remove column, remove all) through a src/utils/customUserData.ts function */
  changeCustomUserData: (change: (project: ProjectMetadata) => ProjectMetadata) => void;

  // ========== QUICK APPLY PRESETS ACTIONS ==========
  /** Create a new preset */
  createPreset: (preset: QuickApplyPreset, scope: PresetScope) => void;
  /** Update an existing preset */
  updatePreset: (id: string, updates: Partial<QuickApplyPreset>, scope: PresetScope) => void;
  /** Delete a preset */
  deletePreset: (id: string, scope: PresetScope) => void;
  /** Copies presets into a scope (new ids; same names per choice); from Global, each key moves to its copy */
  copyPresets: (sources: QuickApplyPreset[], to: PresetScope, choice: PresetConflictChoice) => PresetCopyPlan;
  /** Reorder presets within a scope */
  reorderPresets: (orderedIds: string[], scope: PresetScope) => void;
  /** Apply a preset to a single spot (additive merge) */
  applyPresetToSpot: (presetId: string, spotId: string) => void;
  /** Apply a preset to multiple spots (batch) */
  applyPresetToSpots: (presetId: string, spotIds: string[]) => void;
  /** Set or clear a key binding for a preset */
  setPresetKeyBinding: (key: string, presetId: string | null) => void;
  setAutoSpotMode: (on: boolean) => void;
  setAutoSpotPresetId: (presetId: string | null) => void;
  /** Get all presets with their scope information */
  getAllPresetsWithScope: () => PresetWithScope[];
  /** Get a preset by ID (searches both global and project) */
  getPresetById: (id: string) => PresetWithScope | null;
  /** Check if any presets are bound to keys 1-9 */
  hasPresetsConfigured: () => boolean;
  /** Create a preset from an existing spot's data */
  createPresetFromSpot: (spotId: string, name: string, color: string, scope: PresetScope) => QuickApplyPreset | null;

  // ========== POINT COUNT MODE ACTIONS ==========
  /** Enter Point Count mode with a session */
  enterPointCountMode: (session: PointCountSession) => void;
  /** Exit Point Count mode (auto-saves) */
  exitPointCountMode: () => Promise<void>;
  /** Classify a point with a mineral */
  classifyPoint: (pointId: string, mineral: string) => void;
  /** Clear classification from a point */
  clearPointClassification: (pointId: string) => void;
  /** Save the current point count session to disk */
  savePointCountSession: () => Promise<void>;
  /** Load session list for a micrograph */
  loadPointCountSessions: (micrographId: string) => Promise<void>;
  /** Set the current point index */
  setCurrentPointIndex: (index: number) => void;
  /** Navigate to next unclassified point */
  goToNextUnclassifiedPoint: () => void;
  /** Navigate to previous point */
  goToPreviousPoint: () => void;
  /** Update session name */
  updatePointCountSessionName: (name: string) => void;
  /** Toggle lasso tool mode */
  setLassoToolActive: (active: boolean) => void;
  /** Set selected point indices (from lasso selection) */
  setSelectedPointIndices: (indices: number[]) => void;
  /** Clear all selected points */
  clearSelectedPoints: () => void;
  /** Classify all selected points with a mineral (batch operation) */
  classifySelectedPoints: (mineral: string) => void;

  // ========== QUICK EDIT MODE ACTIONS ==========
  /** Enter Quick Edit mode with spots from current micrograph */
  enterQuickEditMode: (
    filter: 'all' | 'unclassified',
    sortOrder: 'spatial' | 'size' | 'creation' | 'random'
  ) => void;
  /** Exit Quick Edit mode */
  exitQuickEditMode: () => void;
  /** Navigate to next spot in Quick Edit */
  quickEditNext: () => void;
  /** Navigate to next unclassified spot in Quick Edit (skips already-classified spots) */
  quickEditNextUnclassified: () => void;
  /** Navigate to previous spot in Quick Edit */
  quickEditPrev: () => void;
  /** Navigate to specific index in Quick Edit */
  quickEditGoToIndex: (index: number) => void;
  /** Mark current spot as reviewed (for skip action) */
  quickEditMarkReviewed: () => void;
  /** Delete current spot and advance to next */
  quickEditDeleteCurrent: () => void;

  // ========== GENERATION SETTINGS ACTIONS ==========
  /** Update last used point counting settings */
  setLastPointCountSettings: (settings: AppState['lastPointCountSettings']) => void;
  /** Update last used grain detection settings */
  setLastGrainDetectionSettings: (settings: AppState['lastGrainDetectionSettings']) => void;

  // ========== CRUD: GROUP ==========
  createGroup: (group: GroupMetadata) => void;
  updateGroup: (id: string, updates: Partial<GroupMetadata>) => void;
  deleteGroup: (id: string) => void;
  addMicrographToGroup: (groupId: string, micrographId: string) => void;
  removeMicrographFromGroup: (groupId: string, micrographId: string) => void;
  setGroupExpanded: (groupId: string, expanded: boolean) => void;

  // ========== CRUD: TAG ==========
  createTag: (tag: Tag) => void;
  updateTag: (id: string, updates: Partial<Tag>) => void;
  deleteTag: (id: string) => void;
  addTagToSpot: (tagId: string, spotId: string) => void;
  /**
   * Put a tag on some spots and take it off others in ONE store write (the
   * tag's spot checklist; one write per spot copies the whole project each time)
   */
  changeTagOnSpots: (tagId: string, addSpotIds: string[], removeSpotIds: string[]) => void;
  removeTagFromSpot: (tagId: string, spotId: string) => void;
  setTagExpanded: (tagId: string, expanded: boolean) => void;

  // ========== VIEWER ACTIONS ==========
  setActiveTool: (tool: DrawingTool) => void;
  setZoom: (zoom: number) => void;
  setPan: (pan: { x: number; y: number }) => void;
  setSpotLabelMode: (mode: SpotLabelMode) => void;
  setShowMicrographOutlines: (show: boolean) => void;
  setShowRecursiveSpots: (show: boolean) => void;
  setShowParentSpots: (show: boolean) => void;
  setShowArchivedSpots: (show: boolean) => void;
  setSpotFilter: (filter: SpotFilter) => void;
  clearSpotFilter: () => void;
  setSpotFilterPanelOpen: (open: boolean) => void;
  setMicrographVisibilityPanelOpen: (open: boolean) => void;
  /** Show or hide several micrographs at once (micrograph id => visible); one change */
  setMicrographsVisible: (updates: Map<string, boolean>) => void;
  setShowRulers: (show: boolean) => void;
  setSpotOverlayOpacity: (opacity: number) => void;
  setImageExportOptions: (options: ImageExportPreferences) => void;
  setViewerRef: (ref: React.RefObject<TiledViewerRef | null> | null) => void;

  // ========== GEOMETRY EDITING ACTIONS ==========
  startEditingSpot: (spotId: string, geometry: Array<{ X: number; Y: number }>) => void;
  updateEditingGeometry: (geometry: Array<{ X: number; Y: number }>) => void;
  saveEditingGeometry: () => void;
  cancelEditingGeometry: () => void;

  // ========== UI ACTIONS ==========
  setSidebarTab: (tab: SidebarTab) => void;
  setDetailsPanelOpen: (open: boolean) => void;
  setTheme: (theme: ThemeMode) => void;

  // ========== SIDEBAR EXPANSION ACTIONS ==========
  setExpandedDatasets: (ids: string[]) => void;
  setExpandedSamples: (ids: string[]) => void;
  setExpandedMicrographs: (ids: string[]) => void;
  toggleDatasetExpanded: (id: string) => void;
  toggleSampleExpanded: (id: string) => void;
  toggleMicrographExpanded: (id: string) => void;

  // ========== NAVIGATION GUARD ACTIONS ==========
  setNavigationGuard: (guard: (() => Promise<boolean>) | null) => void;
}

// ============================================================================
// STORE IMPLEMENTATION
// ============================================================================

export const useAppStore = create<AppState>()(
  devtools(
    persist(
        (set, get) => ({
          // ========== INITIAL STATE ==========
          project: null,
          projectFilePath: null,
          isDirty: false,

          activeDatasetId: null,
          activeSampleId: null,
          activeMicrographId: null,
          activeSpotId: null,
          spotFocusRequest: null,
          micrographNavigationStack: [],

          selectedSpotIds: [],
          spotLassoToolActive: false,

          splitModeSpotId: null,

          activeTool: 'select',
          editingSpotId: null,
          editingGeometry: null,
          originalGeometry: null,
          zoom: 1,
          pan: { x: 0, y: 0 },
          spotLabelMode: 'original' as SpotLabelMode,
          showMicrographOutlines: true,
          showRecursiveSpots: false,
          showParentSpots: false,
          showArchivedSpots: false,
          spotFilter: NO_SPOT_FILTER,
          spotFilterPanelOpen: false,
          micrographVisibilityPanelOpen: false,
          showRulers: true,
          spotOverlayOpacity: 0.7,
          imageExportOptions: DEFAULT_IMAGE_EXPORT_PREFERENCES,
          viewerRef: null,

          sidebarTab: 'samples',
          detailsPanelOpen: true,
          theme: 'dark',

          expandedDatasets: [],
          expandedSamples: [],
          expandedMicrographs: [],

          navigationGuard: null,

          startupValidationComplete: false,

          // Quick Classify state
          quickClassifyVisible: false,
          // Default mineral keys (src/utils/quickClassifyDefaults.ts)
          quickClassifyShortcuts: { ...DEFAULT_QUICK_CLASSIFY_SHORTCUTS },
          statisticsPanelVisible: false,
          batchEditDialogOpen: false,

          // Quick Spot Presets state (global - persisted)
          globalPresets: [],
          presetKeyBindings: {},
          globalPresetKeys: null,
          presetKeysByProject: {},

          // Auto spot mode (personal)
          autoSpotMode: false,
          autoSpotPresetId: null,

          // Point Count mode state
          pointCountMode: false,
          activePointCountSession: null,
          pointCountSessionList: [],
          currentPointIndex: -1,
          lassoToolActive: false,
          selectedPointIndices: [],

          // Quick Edit mode state
          quickEditMode: false,
          quickEditSpotIds: [],
          quickEditCurrentIndex: -1,
          quickEditReviewedIds: [],
          quickEditDeletedCount: 0,
          quickEditSortOrder: 'spatial' as const,
          quickEditFilter: 'all' as const,

          // XPL/PPL sibling view state
          siblingViewActive: false,
          siblingToggleInProgress: false,
          siblingCachedZoom: null,
          siblingCachedPosition: null,

          // Sketch overlay state
          activeSketchLayerId: null,
          sketchModeActive: false,
          sketchStrokeColor: localStorage.getItem('sketchStrokeColor') || '#ff0000', // Default: red
          sketchStrokeWidth: parseInt(localStorage.getItem('sketchStrokeWidth') || '3', 10), // Default: 3px
          sketchFontSize: parseInt(localStorage.getItem('sketchFontSize') || '24', 10), // Default: 24px
          sketchTextInputActive: false,

          // Generation settings (persisted defaults)
          lastPointCountSettings: null,
          lastGrainDetectionSettings: null,

          // Grain analysis selection state (synced to project on save)
          grainAnalysisSpotFilter: 'all' as const,
          grainAnalysisSelectedSpotIds: [] as string[],

          // Mineral color state
          spotColorMode: 'spot-color' as const,
          globalMineralColors: [...DEFAULT_MINERAL_COLORS],

          micrographIndex: new Map(),
          spotIndex: new Map(),

          // ========== PROJECT ACTIONS ==========

          loadProject: (loaded, filePath) => {
            const { project, repairs } = repairOnOpen(loaded);
            const micrographIndex = buildMicrographIndex(project);
            const spotIndex = buildSpotIndex(project);
            const keysBefore = get();
            const globalKeys = globalKeysOf(keysBefore);
            const openedKeys = keysForOpenedProject(
              keysBefore.presetKeysByProject[project.id],
              globalKeys,
              keysBefore.presetKeyBindings,
              project.presets ?? [],
              keysBefore.globalPresets
            );

            set({
              project,
              presetKeyBindings: openedKeys,
              globalPresetKeys: globalKeys,
              presetKeysByProject: { ...keysBefore.presetKeysByProject, [project.id]: openedKeys },
              projectFilePath: filePath,
              // A repair is a change to save
              isDirty: repairs > 0,
              activeDatasetId: project.datasets?.[0]?.id || null,
              activeSampleId: null,
              activeMicrographId: null,
              activeSpotId: null,
              micrographNavigationStack: [],
              selectedSpotIds: [],
              spotLassoToolActive: false,
              spotFilter: NO_SPOT_FILTER,
              spotFilterPanelOpen: false,
              micrographVisibilityPanelOpen: false,
              siblingViewActive: false,
              siblingCachedZoom: null,
              siblingCachedPosition: null,
              // Restore grain analysis selection from project
              grainAnalysisSpotFilter: project.grainAnalysisSpotFilter || 'all',
              grainAnalysisSelectedSpotIds: project.grainAnalysisSelectedSpotIds || [],
              micrographIndex,
              spotIndex,
            });
            // A freshly loaded project starts with no undo history (even the same project reloaded)
            resetUndoHistory();

            // Fire-and-forget: clean up orphaned associated files on disk
            window.api?.cleanupOrphanedAssociatedFiles(project.id, project).catch((error) => {
              console.error('[Store] Failed to clean up orphaned associated files:', error);
            });
          },

          closeProject: () => {
            resetUndoHistory();
            const globalKeys = globalKeysOf(get());
            set({
              presetKeyBindings: globalKeys,
              globalPresetKeys: globalKeys,
              project: null,
              projectFilePath: null,
              isDirty: false,
              activeDatasetId: null,
              activeSampleId: null,
              activeMicrographId: null,
              activeSpotId: null,
              micrographNavigationStack: [],
              selectedSpotIds: [],
              spotLassoToolActive: false,
              spotFilter: NO_SPOT_FILTER,
              spotFilterPanelOpen: false,
              micrographVisibilityPanelOpen: false,
              siblingViewActive: false,
              siblingCachedZoom: null,
              siblingCachedPosition: null,
              micrographIndex: new Map(),
              spotIndex: new Map(),
            });
          },

          saveProject: async () => {
            const { project, isDirty } = get();

            if (!project) {
              console.warn('[Store] No project to save');
              return;
            }

            if (!isDirty) {
              console.log('[Store] Project is already clean, skipping save');
              return;
            }

            try {
              // Save project.json to disk (legacy format)
              if (window.api) {
                console.log(`[Store] Saving project.json for: ${project.id}`);
                await window.api.saveProjectJson(project, project.id);
                console.log('[Store] Successfully saved project.json');
                set({ isDirty: false });
              } else {
                console.warn('[Store] window.api not available, cannot save project');
              }
            } catch (error) {
              console.error('[Store] Error saving project:', error);
              throw error;
            }
          },

          markDirty: () => set({ isDirty: true }),

          markClean: () => set({ isDirty: false }),

          // ========== NAVIGATION ACTIONS ==========

          selectDataset: (id) => set({ activeDatasetId: id }),

          selectSample: (id) => set({ activeSampleId: id }),

          selectMicrograph: async (id) => {
            const { navigationGuard, activeMicrographId } = get();

            // Skip guard if selecting the same micrograph
            if (id === activeMicrographId) return true;

            // Check navigation guard if one is set
            if (navigationGuard) {
              const canProceed = await navigationGuard();
              if (!canProceed) return false;
            }

            set({
              activeMicrographId: id,
              activeSpotId: null,
              micrographNavigationStack: [], // Clear stack when selecting from sidebar
              siblingViewActive: false, // Reset sibling view when changing micrograph
              siblingCachedZoom: null,
              siblingCachedPosition: null,
              sketchModeActive: false, // Exit sketch mode when switching micrographs
              activeTool: null,
            });
            return true;
          },

          selectActiveSpot: async (id) => {
            const { navigationGuard, activeSpotId, quickEditMode, quickEditSpotIds } = get();

            // Skip guard if selecting the same spot
            if (id === activeSpotId) return true;

            // Check navigation guard if one is set
            if (navigationGuard) {
              const canProceed = await navigationGuard();
              if (!canProceed) return false;
            }

            // If in Quick Edit mode, sync the index to match the clicked spot
            if (quickEditMode && id) {
              const newIndex = quickEditSpotIds.indexOf(id);
              if (newIndex !== -1) {
                set({ activeSpotId: id, quickEditCurrentIndex: newIndex });
                return true;
              }
            }

            set({ activeSpotId: id });
            return true;
          },

          goToSpot: async (spotId) => {
            const micrograph = findSpotParentMicrograph(get().project, spotId);
            if (!micrograph) return false;
            if (!(await get().selectMicrograph(micrograph.id))) return false;
            if (!(await get().selectActiveSpot(spotId))) return false;
            set({ spotFocusRequest: { spotId, micrographId: micrograph.id } });
            return true;
          },

          clearSpotFocusRequest: () => set({ spotFocusRequest: null }),

          drillDownToMicrograph: async (id) => {
            const { activeMicrographId, micrographNavigationStack, navigationGuard } = get();
            if (!activeMicrographId || activeMicrographId === id) return true;

            // Check navigation guard if one is set
            if (navigationGuard) {
              const canProceed = await navigationGuard();
              if (!canProceed) return false;
            }

            // Push current micrograph onto stack and navigate to child
            set({
              activeMicrographId: id,
              activeSpotId: null,
              micrographNavigationStack: [...micrographNavigationStack, activeMicrographId],
              sketchModeActive: false, // Exit sketch mode when drilling down
              activeTool: null,
              siblingViewActive: false, // Reset sibling view when drilling down
              siblingCachedZoom: null,
              siblingCachedPosition: null,
            });
            return true;
          },

          navigateBack: async () => {
            const { micrographNavigationStack, navigationGuard } = get();
            if (micrographNavigationStack.length === 0) return true;

            // Check navigation guard if one is set
            if (navigationGuard) {
              const canProceed = await navigationGuard();
              if (!canProceed) return false;
            }

            // Pop the last micrograph from stack and navigate to it
            const newStack = [...micrographNavigationStack];
            const previousMicrographId = newStack.pop()!;

            set({
              activeMicrographId: previousMicrographId,
              activeSpotId: null,
              micrographNavigationStack: newStack,
              sketchModeActive: false, // Exit sketch mode when navigating back
              activeTool: null,
              siblingViewActive: false, // Reset sibling view when navigating back
              siblingCachedZoom: null,
              siblingCachedPosition: null,
            });
            return true;
          },

          clearNavigationStack: () => set({ micrographNavigationStack: [] }),

          // ========== SELECTION ACTIONS ==========

          selectSpot: (id, multiSelect = false) => {
            const { selectedSpotIds } = get();

            if (multiSelect) {
              // Toggle in multi-select mode
              const newSelection = selectedSpotIds.includes(id)
                ? selectedSpotIds.filter(sid => sid !== id)
                : [...selectedSpotIds, id];
              set({ selectedSpotIds: newSelection });
            } else {
              // Single selection
              set({ selectedSpotIds: [id] });
            }
          },

          deselectSpot: (id) => {
            const { selectedSpotIds } = get();
            set({ selectedSpotIds: selectedSpotIds.filter(sid => sid !== id) });
          },

          clearSpotSelection: () => set({ selectedSpotIds: [] }),

          setSpotLassoToolActive: (active) => set({
            spotLassoToolActive: active,
            // When activating lasso tool, ensure we're in select mode
            activeTool: active ? 'select' : get().activeTool,
          }),

          // ========== SPLIT MODE ACTIONS ==========
          setSplitModeSpotId: (spotId) => set({ splitModeSpotId: spotId }),

          // ========== XPL/PPL SIBLING ACTIONS ==========

          toggleSiblingView: () => {
            const { activeMicrographId, siblingViewActive, zoom, pan, micrographIndex } = get();
            if (!activeMicrographId) return;

            const currentMicro = micrographIndex.get(activeMicrographId);
            if (!currentMicro?.siblingImageId) return;

            const siblingMicro = micrographIndex.get(currentMicro.siblingImageId);
            if (!siblingMicro) return;

            // Toggle the view and cache/restore zoom/pan
            if (!siblingViewActive) {
              // Switching to sibling view - cache current state
              set({
                siblingViewActive: true,
                siblingToggleInProgress: true, // Signal TiledViewer to preserve view state
                siblingCachedZoom: zoom,
                siblingCachedPosition: pan,
                activeMicrographId: currentMicro.siblingImageId,
              });
            } else {
              // Switching back to primary - restore cached state
              const { siblingCachedZoom, siblingCachedPosition } = get();
              set({
                siblingViewActive: false,
                siblingToggleInProgress: true, // Signal TiledViewer to preserve view state
                activeMicrographId: currentMicro.siblingImageId,
                zoom: siblingCachedZoom ?? zoom,
                pan: siblingCachedPosition ?? pan,
                siblingCachedZoom: null,
                siblingCachedPosition: null,
              });
            }
          },

          clearSiblingToggleInProgress: () => set({ siblingToggleInProgress: false }),

          linkSiblingImages: (primaryId, secondaryId) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            let primary: MicrographMetadata | null = null;
            let secondary: MicrographMetadata | null = null;
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micro of sample.micrographs || []) {
                  if (micro.id === primaryId) primary = micro;
                  else if (micro.id === secondaryId) secondary = micro;
                }
              }
            }
            if (!primary || !secondary) return state;

            // The XPL takes the PPL's parent and placement (src/utils/siblingPlacement.ts)
            applySiblingLink(primary, secondary);

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          unlinkSiblingImages: (micrographId) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            // Find the micrograph and its sibling
            let siblingId: string | null = null;
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micro of sample.micrographs || []) {
                  if (micro.id === micrographId && micro.siblingImageId) {
                    siblingId = micro.siblingImageId;
                    micro.siblingImageId = null;
                    micro.isPrimarySibling = null;
                    micro.siblingScaleFactor = null;
                  }
                }
              }
            }

            // Also clear the sibling's link
            if (siblingId) {
              for (const dataset of newProject.datasets || []) {
                for (const sample of dataset.samples || []) {
                  for (const micro of sample.micrographs || []) {
                    if (micro.id === siblingId) {
                      micro.siblingImageId = null;
                      micro.isPrimarySibling = null;
                      micro.siblingScaleFactor = null;
                    }
                  }
                }
              }
            }

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
              siblingViewActive: false,
              siblingCachedZoom: null,
              siblingCachedPosition: null,
            };
          }),

          getSiblingId: (micrographId) => {
            if (!micrographId) return null;
            const { micrographIndex } = get();
            const micro = micrographIndex.get(micrographId);
            return micro?.siblingImageId ?? null;
          },

          // ========== SKETCH OVERLAY ACTIONS ==========

          addSketchLayer: (micrographId, layerOptions = {}) => {
            const layerId = `sketch-layer-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
            const newLayer: SketchLayer = {
              id: layerId,
              name: layerOptions.name || 'New Sketch Layer',
              visible: layerOptions.visible ?? true,
              createdAt: new Date().toISOString(),
              strokes: layerOptions.strokes || [],
              textItems: layerOptions.textItems || [],
            };

            set((state) => {
              if (!state.project) return state;

              const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
                if (!m.sketchLayers) {
                  m.sketchLayers = [];
                }
                m.sketchLayers.push(newLayer);
              });

              if (!updatedProject) return state;

              return {
                project: updatedProject,
                isDirty: true,
                ...projectIndexes(updatedProject),
                activeSketchLayerId: layerId,
              };
            });

            return layerId;
          },

          removeSketchLayer: (micrographId, layerId) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              if (m.sketchLayers) {
                m.sketchLayers = m.sketchLayers.filter((l) => l.id !== layerId);
              }
            });

            if (!updatedProject) return state;

            // If the deleted layer was active, clear the active layer
            const newActiveLayerId = state.activeSketchLayerId === layerId ? null : state.activeSketchLayerId;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
              activeSketchLayerId: newActiveLayerId,
            };
          }),

          renameSketchLayer: (micrographId, layerId, name) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              const layer = m.sketchLayers?.find((l) => l.id === layerId);
              if (layer) {
                layer.name = name;
              }
            });

            if (!updatedProject) return state;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
            };
          }),

          setSketchLayerVisible: (micrographId, layerId, visible) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              const layer = m.sketchLayers?.find((l) => l.id === layerId);
              if (layer) {
                layer.visible = visible;
              }
            });

            if (!updatedProject) return state;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
            };
          }),

          addSketchStroke: (micrographId, layerId, stroke) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              const layer = m.sketchLayers?.find((l) => l.id === layerId);
              if (layer) {
                layer.strokes.push(stroke);
              }
            });

            if (!updatedProject) return state;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
            };
          }),

          removeSketchStroke: (micrographId, layerId, strokeId) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              const layer = m.sketchLayers?.find((l) => l.id === layerId);
              if (layer) {
                layer.strokes = layer.strokes.filter((s) => s.id !== strokeId);
              }
            });

            if (!updatedProject) return state;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
            };
          }),

          addSketchText: (micrographId, layerId, text) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              const layer = m.sketchLayers?.find((l) => l.id === layerId);
              if (layer) {
                layer.textItems.push(text);
              }
            });

            if (!updatedProject) return state;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
            };
          }),

          removeSketchText: (micrographId, layerId, textId) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              const layer = m.sketchLayers?.find((l) => l.id === layerId);
              if (layer) {
                layer.textItems = layer.textItems.filter((t) => t.id !== textId);
              }
            });

            if (!updatedProject) return state;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
            };
          }),

          updateSketchText: (micrographId, layerId, textId, updates) => set((state) => {
            if (!state.project) return state;

            const updatedProject = updateMicrograph(state.project, micrographId, (m) => {
              const layer = m.sketchLayers?.find((l) => l.id === layerId);
              if (layer) {
                const textItem = layer.textItems.find((t) => t.id === textId);
                if (textItem) {
                  Object.assign(textItem, updates);
                }
              }
            });

            if (!updatedProject) return state;

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
            };
          }),

          setActiveSketchLayerId: (layerId) => set({ activeSketchLayerId: layerId }),

          getSketchLayers: (micrographId) => {
            if (!micrographId) return [];
            const { micrographIndex } = get();
            const micro = micrographIndex.get(micrographId);
            return micro?.sketchLayers || [];
          },

          setSketchModeActive: (active) => set((state) => {
            // When exiting sketch mode, clear the sketch tool
            if (!active) {
              return {
                sketchModeActive: false,
                activeTool: null,
              };
            }

            // Entering sketch mode - ensure we have a valid active layer
            if (!state.activeMicrographId || !state.project) {
              return {
                sketchModeActive: true,
                activeTool: 'sketch-pen' as const,
              };
            }

            const micro = state.micrographIndex.get(state.activeMicrographId);
            const existingLayers = micro?.sketchLayers || [];

            // Check if current activeSketchLayerId is valid for this micrograph
            const currentLayer = state.activeSketchLayerId
              ? existingLayers.find(l => l.id === state.activeSketchLayerId)
              : null;

            if (currentLayer) {
              // Current layer is valid - ensure it's visible
              if (!currentLayer.visible) {
                const updatedProject = updateMicrograph(state.project, state.activeMicrographId, (m) => {
                  const layer = m.sketchLayers?.find(l => l.id === state.activeSketchLayerId);
                  if (layer) layer.visible = true;
                });
                if (updatedProject) {
                  return {
                    project: updatedProject,
                    isDirty: true,
                    ...projectIndexes(updatedProject),
                    sketchModeActive: true,
                    activeTool: 'sketch-pen' as const,
                  };
                }
              }
              return {
                sketchModeActive: true,
                activeTool: 'sketch-pen' as const,
              };
            }

            // Need to select or create a layer
            if (existingLayers.length > 0) {
              // Select the first existing layer and ensure it's visible
              const firstLayer = existingLayers[0];
              if (!firstLayer.visible) {
                const updatedProject = updateMicrograph(state.project, state.activeMicrographId, (m) => {
                  const layer = m.sketchLayers?.find(l => l.id === firstLayer.id);
                  if (layer) layer.visible = true;
                });
                if (updatedProject) {
                  return {
                    project: updatedProject,
                    isDirty: true,
                    ...projectIndexes(updatedProject),
                    sketchModeActive: true,
                    activeSketchLayerId: firstLayer.id,
                    activeTool: 'sketch-pen' as const,
                  };
                }
              }
              return {
                sketchModeActive: true,
                activeSketchLayerId: firstLayer.id,
                activeTool: 'sketch-pen' as const,
              };
            }

            // No layers exist - create one automatically
            const layerId = `sketch-layer-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
            const newLayer = {
              id: layerId,
              name: 'Sketch Layer 1',
              visible: true,
              createdAt: new Date().toISOString(),
              strokes: [],
              textItems: [],
            };

            const updatedProject = updateMicrograph(state.project, state.activeMicrographId, (m) => {
              if (!m.sketchLayers) {
                m.sketchLayers = [];
              }
              m.sketchLayers.push(newLayer);
            });

            if (!updatedProject) {
              return {
                sketchModeActive: true,
                activeTool: 'sketch-pen' as const,
              };
            }

            return {
              project: updatedProject,
              isDirty: true,
              ...projectIndexes(updatedProject),
              sketchModeActive: true,
              activeSketchLayerId: layerId,
              activeTool: 'sketch-pen' as const,
            };
          }),

          setSketchStrokeColor: (color) => {
            localStorage.setItem('sketchStrokeColor', color);
            set({ sketchStrokeColor: color });
          },

          setSketchStrokeWidth: (width) => {
            localStorage.setItem('sketchStrokeWidth', width.toString());
            set({ sketchStrokeWidth: width });
          },

          setSketchFontSize: (size) => {
            localStorage.setItem('sketchFontSize', size.toString());
            set({ sketchFontSize: size });
          },

          setSketchTextInputActive: (active) => {
            set({ sketchTextInputActive: active });
          },

          // ========== CRUD: DATASET ==========

          addDataset: (dataset) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            newProject.datasets = [...(newProject.datasets || []), dataset];

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateDataset: (id, updates) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const dataset = newProject.datasets?.find(d => d.id === id);

            if (dataset) {
              Object.assign(dataset, updates);
            }

            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          deleteDataset: (id) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            newProject.datasets = newProject.datasets?.filter(d => d.id !== id) || [];
            dropDeadMemberIds(newProject);

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          reorderDatasets: (orderedIds) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            if (newProject.datasets) {
              // Create a map of datasets by ID for quick lookup
              const datasetMap = new Map(newProject.datasets.map(d => [d.id, d]));
              // Reorder datasets based on orderedIds
              const reorderedDatasets: typeof newProject.datasets = [];
              for (const id of orderedIds) {
                const dataset = datasetMap.get(id);
                if (dataset) {
                  reorderedDatasets.push(dataset);
                  datasetMap.delete(id);
                }
              }
              // Add any remaining datasets that weren't in orderedIds (shouldn't happen, but be safe)
              for (const dataset of datasetMap.values()) {
                reorderedDatasets.push(dataset);
              }
              newProject.datasets = reorderedDatasets;
            }

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          // ========== CRUD: SAMPLE ==========

          addSample: (datasetId, sample) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const dataset = newProject.datasets?.find(d => d.id === datasetId);

            if (dataset) {
              dataset.samples = [...(dataset.samples || []), sample];
            }

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateSample: (id, updates) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            for (const dataset of newProject.datasets || []) {
              const sample = dataset.samples?.find(s => s.id === id);
              if (sample) {
                Object.assign(sample, updates);
                break;
              }
            }

            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          deleteSample: (id) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            for (const dataset of newProject.datasets || []) {
              dataset.samples = dataset.samples?.filter(s => s.id !== id) || [];
            }
            dropDeadMemberIds(newProject);

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          reorderSamples: (datasetId, orderedIds) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            const dataset = newProject.datasets?.find(d => d.id === datasetId);
            if (dataset && dataset.samples) {
              // Create a map of samples by ID for quick lookup
              const sampleMap = new Map(dataset.samples.map(s => [s.id, s]));
              // Reorder samples based on orderedIds
              const reorderedSamples: typeof dataset.samples = [];
              for (const id of orderedIds) {
                const sample = sampleMap.get(id);
                if (sample) {
                  reorderedSamples.push(sample);
                  sampleMap.delete(id);
                }
              }
              // Add any remaining samples that weren't in orderedIds (shouldn't happen, but be safe)
              for (const sample of sampleMap.values()) {
                reorderedSamples.push(sample);
              }
              dataset.samples = reorderedSamples;
            }

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          // ========== CRUD: MICROGRAPH ==========

          addMicrograph: (sampleId, micrograph) => {
            // Tracks whether the target sample was actually found. A stale/unknown
            // sampleId used to drop the micrograph silently while still marking the
            // project dirty — the import looked successful but saved nothing
            // (Sentry 2026-07-15, 38-file batch import lost).
            let added = false;

            set((state) => {
              if (!state.project) return state;

              const newProject = structuredClone(state.project);

              // Auto-expand everything above the new micrograph so it is visible
              // in the tree immediately — a collapsed parent made freshly added
              // associated micrographs appear to vanish.
              const expandedDatasets = new Set(state.expandedDatasets);
              const expandedSamples = new Set(state.expandedSamples);
              const expandedMicrographs = new Set(state.expandedMicrographs);

              for (const dataset of newProject.datasets || []) {
                const sample = dataset.samples?.find(s => s.id === sampleId);
                if (sample) {
                  sample.micrographs = [...(sample.micrographs || []), micrograph];
                  added = true;

                  expandedDatasets.add(dataset.id);
                  expandedSamples.add(sample.id);
                  // Walk the parent chain (associated micrographs can nest);
                  // visited guards against a malformed parentID cycle.
                  const visited = new Set<string>();
                  let parentId = micrograph.parentID;
                  while (parentId && !visited.has(parentId)) {
                    visited.add(parentId);
                    expandedMicrographs.add(parentId);
                    parentId = sample.micrographs.find(m => m.id === parentId)?.parentID;
                  }
                  break;
                }
              }

              // Sample not found: leave the store untouched (no dirty flag, no
              // project clone) so the failure is observable and side-effect free.
              if (!added) return state;

              return {
                project: newProject,
                isDirty: true,
                ...projectIndexes(newProject),
                expandedDatasets: Array.from(expandedDatasets),
                expandedSamples: Array.from(expandedSamples),
                expandedMicrographs: Array.from(expandedMicrographs),
              };
            });

            if (!added) {
              const currentProject = get().project;
              const availableSamples = (currentProject?.datasets || []).flatMap(
                (d) => (d.samples || []).map((s) => s.id)
              );
              console.error(
                `[Store] addMicrograph: sample ${sampleId} not found in project ` +
                `${currentProject?.id ?? '(none loaded)'} — micrograph ${micrograph.id} ` +
                `(${micrograph.name ?? 'unnamed'}) was NOT added. ` +
                `Available sample ids: [${availableSamples.join(', ')}]`
              );
            }

            return added;
          },

          updateMicrographMetadata: (id, updates) => set((state) => {
            if (!state.project) return state;

            console.log('[Store] updateMicrographMetadata called:', { id, updates });

            const newProject = updateMicrograph(state.project, id, (micrograph) => {
              console.log('[Store] Before update:', {
                scaleX: micrograph.scaleX,
                scaleY: micrograph.scaleY,
                offsetInParent: micrograph.offsetInParent,
              });
              Object.assign(micrograph, updates);
              console.log('[Store] After update:', {
                scaleX: micrograph.scaleX,
                scaleY: micrograph.scaleY,
                offsetInParent: micrograph.offsetInParent,
              });
            });

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateMicrographsMetadata: (updatesByMicrographId) => set((state) => {
            if (!state.project) return state;
            const byId = new Map(Object.entries(updatesByMicrographId));
            if (byId.size === 0) return state;

            const newProject = structuredClone(state.project);
            let changed = false;
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  const updates = byId.get(micrograph.id);
                  if (updates) {
                    Object.assign(micrograph, updates);
                    changed = true;
                  }
                }
              }
            }
            if (!changed) return state;

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateMicrographScaleWithCascade: (id, newScale) => set((state) => {
            if (!state.project || !findMicrographById(state.project, id)) return state;
            const newProject = structuredClone(state.project);
            setScaleWithCascade(newProject, id, newScale);
            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          placeMicrograph: (id, updates) => set((state) => {
            if (!state.project || !findMicrographById(state.project, id)) return state;
            const newProject = structuredClone(state.project);
            const target = findMicrographById(newProject, id);
            if (!target) return state;
            const { scalePixelsPerCentimeter, ...placement } = updates;
            Object.assign(target, placement);
            const parent = target.parentID ? findMicrographById(newProject, target.parentID) : null;
            const scale = target.placementType === 'affine'
              ? affineRealScale(parent?.scalePixelsPerCentimeter, target.affineMatrix) ?? scalePixelsPerCentimeter
              : scalePixelsPerCentimeter;
            if (scale) setScaleWithCascade(newProject, id, scale);
            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          deleteMicrograph: (id) => get().deleteMicrographs([id]),

          deleteMicrographs: (ids) => set((state) => {
            if (!state.project || ids.length === 0) return state;

            const newProject = structuredClone(state.project);

            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                if (!sample.micrographs) continue;

                // Build set of IDs to delete: the targets + all descendants + siblings
                const idsToDelete = new Set<string>(ids);

                // Also delete the sibling of a target that has one (PPL/XPL pair)
                for (const targetMicro of sample.micrographs) {
                  if (ids.includes(targetMicro.id) && targetMicro.siblingImageId) {
                    idsToDelete.add(targetMicro.siblingImageId);
                  }
                }

                // Recursively find all descendants (of both target and sibling)
                let foundMore = true;
                while (foundMore) {
                  foundMore = false;
                  for (const m of sample.micrographs) {
                    if (m.parentID && idsToDelete.has(m.parentID) && !idsToDelete.has(m.id)) {
                      idsToDelete.add(m.id);
                      // Also add sibling of any descendant
                      if (m.siblingImageId && !idsToDelete.has(m.siblingImageId)) {
                        idsToDelete.add(m.siblingImageId);
                      }
                      foundMore = true;
                    }
                  }
                }

                // Filter out all micrographs that are in the delete set
                sample.micrographs = sample.micrographs.filter(m => !idsToDelete.has(m.id));
              }
            }
            dropDeadMemberIds(newProject);

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          moveMicrographToSample: (micrographId, targetSampleId, deleteEmptySource) => {
            let done = false;
            set((state) => {
              if (!state.project) return state;

              const newProject = structuredClone(state.project);
              const outcome = moveMicrographInProject(newProject, micrographId, targetSampleId, deleteEmptySource);
              if (!outcome) return state;
              done = true;
              if (outcome.sourceDeleted) dropDeadMemberIds(newProject);

              // Show where it went: the target sample is opened in the tree
              const expandedSamples = new Set(state.expandedSamples);
              expandedSamples.add(outcome.toSampleId);
              if (outcome.sourceDeleted) expandedSamples.delete(outcome.fromSampleId);

              return {
                project: newProject,
                isDirty: true,
                expandedSamples: Array.from(expandedSamples),
                activeSampleId: state.activeSampleId === outcome.fromSampleId && outcome.sourceDeleted
                  ? outcome.toSampleId
                  : state.activeSampleId,
                ...projectIndexes(newProject),
              };
            });
            return done;
          },

          reorderMicrographs: (sampleId, parentId, orderedIds) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            // Find the sample
            for (const dataset of newProject.datasets || []) {
              const sample = dataset.samples?.find(s => s.id === sampleId);
              if (sample && sample.micrographs) {
                // Get all micrographs at this level (same parentId)
                const micrographsAtLevel = sample.micrographs.filter(m =>
                  parentId === null ? !m.parentID : m.parentID === parentId
                );

                // Create a map for quick lookup
                const micrographMap = new Map(micrographsAtLevel.map(m => [m.id, m]));

                // Reorder based on orderedIds
                const reorderedAtLevel: typeof micrographsAtLevel = [];
                for (const id of orderedIds) {
                  const micrograph = micrographMap.get(id);
                  if (micrograph) {
                    reorderedAtLevel.push(micrograph);
                    micrographMap.delete(id);
                  }
                }
                // Add any remaining (shouldn't happen, but be safe)
                for (const micrograph of micrographMap.values()) {
                  reorderedAtLevel.push(micrograph);
                }

                // Merge back: reordered level items + other level items
                // We need to maintain relative positions, so insert reordered items
                // where the first item of this level was originally
                const result: typeof sample.micrographs = [];
                let insertedReordered = false;

                for (const m of sample.micrographs) {
                  const isAtLevel = parentId === null ? !m.parentID : m.parentID === parentId;
                  if (isAtLevel) {
                    if (!insertedReordered) {
                      result.push(...reorderedAtLevel);
                      insertedReordered = true;
                    }
                    // Skip - already added in reorderedAtLevel
                  } else {
                    result.push(m);
                  }
                }
                // If no items at level were found (edge case), append at end
                if (!insertedReordered) {
                  result.push(...reorderedAtLevel);
                }

                sample.micrographs = result;
                break;
              }
            }

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          // ========== CRUD: SPOT ==========

          addSpot: (micrographId, spot) => set((state) => {
            if (!state.project) return state;

            // If this is a secondary sibling (XPL), redirect spots to the primary (PPL)
            const micrograph = state.micrographIndex.get(micrographId);
            const targetId = micrograph?.isPrimarySibling === false && micrograph?.siblingImageId
              ? micrograph.siblingImageId
              : micrographId;

            const newProject = updateMicrograph(state.project, targetId, (micro) => {
              micro.spots = [...(micro.spots || []), spot];
            });

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          addSpots: (micrographId, spots) => set((state) => {
            if (!state.project || spots.length === 0) return state;

            // If this is a secondary sibling (XPL), redirect spots to the primary (PPL)
            const micrograph = state.micrographIndex.get(micrographId);
            const targetId = micrograph?.isPrimarySibling === false && micrograph?.siblingImageId
              ? micrograph.siblingImageId
              : micrographId;

            const newProject = updateMicrograph(state.project, targetId, (micro) => {
              micro.spots = [...(micro.spots || []), ...spots];
            });

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateSpotData: (id, updates) => set((state) => {
            if (!state.project) return state;

            const newProject = updateSpot(state.project, id, (spot) => {
              Object.assign(spot, updates);
            });

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateSpotsData: (updatesBySpotId) => set((state) => {
            if (!state.project || Object.keys(updatesBySpotId).length === 0) return state;

            const byId = new Map(Object.entries(updatesBySpotId));
            const newProject = structuredClone(state.project);
            let changed = false;
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  for (const spot of micrograph.spots || []) {
                    const updates = byId.get(spot.id);
                    if (updates) {
                      Object.assign(spot, updates);
                      changed = true;
                    }
                  }
                }
              }
            }
            if (!changed) return state;

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          batchUpdateSpots: (spotIds, updates) => set((state) => {
            if (!state.project || spotIds.length === 0) return state;

            const spotIdSet = new Set(spotIds);
            const newProject = structuredClone(state.project);

            // Update all matching spots in all micrographs
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  if (micrograph.spots) {
                    for (const spot of micrograph.spots) {
                      if (spotIdSet.has(spot.id)) {
                        Object.assign(spot, updates);
                      }
                    }
                  }
                }
              }
            }

            // Handle Quick Edit mode - mark updated spots as reviewed
            let quickEditUpdates: Partial<AppState> = {};
            if (state.quickEditMode) {
              // Add all batch-updated spots to reviewed list (if not already there)
              const currentReviewed = new Set(state.quickEditReviewedIds);
              const spotsInSession = new Set(state.quickEditSpotIds);

              // Only mark spots that are part of the current Quick Edit session
              const newlyReviewed = spotIds.filter(
                id => spotsInSession.has(id) && !currentReviewed.has(id)
              );

              if (newlyReviewed.length > 0) {
                quickEditUpdates = {
                  quickEditReviewedIds: [...state.quickEditReviewedIds, ...newlyReviewed],
                };
              }
            }

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
              ...quickEditUpdates,
            };
          }),

          deleteSpot: (id) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  micrograph.spots = micrograph.spots?.filter(s => s.id !== id) || [];
                }
              }
            }
            dropDeadMemberIds(newProject);

            return {
              project: newProject,
              isDirty: true,
              selectedSpotIds: state.selectedSpotIds.filter(sid => sid !== id),
              ...projectIndexes(newProject),
            };
          }),

          batchDeleteSpots: (spotIds) => set((state) => {
            if (!state.project || spotIds.length === 0) return state;

            const spotIdSet = new Set(spotIds);
            const newProject = structuredClone(state.project);

            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  micrograph.spots = micrograph.spots?.filter(s => !spotIdSet.has(s.id)) || [];
                }
              }
            }
            dropDeadMemberIds(newProject);

            // Handle Quick Edit mode state updates
            let quickEditUpdates: Partial<AppState> = {};
            if (state.quickEditMode) {
              // Filter out deleted spots from the quick edit list
              const newQuickEditSpotIds = state.quickEditSpotIds.filter(id => !spotIdSet.has(id));
              const newQuickEditReviewedIds = state.quickEditReviewedIds.filter(id => !spotIdSet.has(id));

              // Count how many deleted spots were in the quick edit list
              const deletedFromQuickEdit = state.quickEditSpotIds.filter(id => spotIdSet.has(id)).length;

              // Calculate new index - need to account for spots removed before current position
              let newIndex = state.quickEditCurrentIndex;
              if (newQuickEditSpotIds.length === 0) {
                newIndex = -1;
              } else {
                // Count how many spots before the current index were deleted
                const spotsDeletedBeforeIndex = state.quickEditSpotIds
                  .slice(0, state.quickEditCurrentIndex)
                  .filter(id => spotIdSet.has(id)).length;
                newIndex = Math.max(0, state.quickEditCurrentIndex - spotsDeletedBeforeIndex);

                // Clamp to valid range
                if (newIndex >= newQuickEditSpotIds.length) {
                  newIndex = newQuickEditSpotIds.length - 1;
                }
              }

              quickEditUpdates = {
                quickEditSpotIds: newQuickEditSpotIds,
                quickEditReviewedIds: newQuickEditReviewedIds,
                quickEditDeletedCount: state.quickEditDeletedCount + deletedFromQuickEdit,
                quickEditCurrentIndex: newIndex,
                // Update activeSpotId if it was deleted or if we need to select the new current spot
                activeSpotId: spotIdSet.has(state.activeSpotId || '')
                  ? (newIndex >= 0 ? newQuickEditSpotIds[newIndex] : null)
                  : state.activeSpotId,
              };
            }

            return {
              project: newProject,
              isDirty: true,
              selectedSpotIds: state.selectedSpotIds.filter(sid => !spotIdSet.has(sid)),
              ...projectIndexes(newProject),
              ...quickEditUpdates,
            };
          }),

          clearAllSpots: (micrographId) => set((state) => {
            if (!state.project) return state;

            const newProject = updateMicrograph(state.project, micrographId, (micrograph) => {
              // Get spot IDs being deleted to clean up selection
              const deletedSpotIds = new Set((micrograph.spots || []).map(s => s.id));
              micrograph.spots = [];
              return deletedSpotIds;
            });
            dropDeadMemberIds(newProject);

            // Get the deleted spot IDs from the old project
            const oldMicrograph = state.micrographIndex.get(micrographId);
            const deletedSpotIds = new Set((oldMicrograph?.spots || []).map(s => s.id));

            return {
              project: newProject,
              isDirty: true,
              selectedSpotIds: state.selectedSpotIds.filter(sid => !deletedSpotIds.has(sid)),
              ...projectIndexes(newProject),
            };
          }),

          mergeSpots: (spotIds) => {
            const state = get();
            if (!state.project || spotIds.length < 2) return null;

            // Get all spots to merge
            const spots: Spot[] = [];
            let micrographId: string | null = null;

            for (const spotId of spotIds) {
              const spot = state.spotIndex.get(spotId);
              if (!spot) {
                console.warn(`[Store] Spot ${spotId} not found for merge`);
                return null;
              }
              spots.push(spot);

              // Find which micrograph this spot belongs to
              // Use the project data directly (not the index) to avoid stale references
              if (!micrographId) {
                const parentMicrograph = findSpotParentMicrograph(state.project, spotId);
                if (parentMicrograph) {
                  micrographId = parentMicrograph.id;
                }
              }
            }

            if (!micrographId) {
              console.warn('[Store] Could not find micrograph for spots');
              return null;
            }

            // Filter to only polygon spots
            const polygonSpots = spots.filter(s => {
              const points = s.points || [];
              return points.length >= 3; // Polygons need at least 3 points
            });

            if (polygonSpots.length < 2) {
              console.warn('[Store] Need at least 2 polygon spots to merge');
              return null;
            }

            try {
              // Convert spots to Turf polygons
              const turfPolygons = polygonSpots.map(spot => {
                const points = spot.points || [];
                const coords = points.map(p => [p.X ?? p.x ?? 0, p.Y ?? p.y ?? 0] as [number, number]);
                // Close the ring if not already closed
                if (coords.length > 0) {
                  const first = coords[0];
                  const last = coords[coords.length - 1];
                  if (first[0] !== last[0] || first[1] !== last[1]) {
                    coords.push([first[0], first[1]]);
                  }
                }
                return turf.polygon([coords]);
              });

              // Try union first - works well for overlapping polygons
              let merged = turfPolygons[0];
              let useConvexHull = false;

              for (let i = 1; i < turfPolygons.length; i++) {
                const result = turf.union(turf.featureCollection([merged, turfPolygons[i]]));
                if (result && result.geometry.type === 'Polygon') {
                  merged = result as ReturnType<typeof turf.polygon>;
                } else if (result && result.geometry.type === 'MultiPolygon') {
                  // Non-overlapping polygons produce MultiPolygon - use convex hull instead
                  useConvexHull = true;
                  break;
                }
              }

              // If polygons don't overlap, use convex hull to create enclosing polygon
              if (useConvexHull) {
                // Collect all points from all polygons
                const allPoints: [number, number][] = [];
                for (const poly of turfPolygons) {
                  const coords = poly.geometry.coordinates[0];
                  for (const coord of coords) {
                    allPoints.push([coord[0], coord[1]]);
                  }
                }

                // Create convex hull from all points
                const points = turf.featureCollection(
                  allPoints.map(p => turf.point(p))
                );
                const hull = turf.convex(points);

                if (hull && hull.geometry.type === 'Polygon') {
                  merged = hull as ReturnType<typeof turf.polygon>;
                } else {
                  console.warn('[Store] Could not create convex hull');
                  return null;
                }
              }

              // Extract coordinates from merged polygon
              const mergedCoords = merged.geometry.coordinates[0];
              // Remove closing point (last == first)
              const newPoints: SimpleCoord[] = mergedCoords.slice(0, -1).map(coord => ({
                X: coord[0],
                Y: coord[1],
              }));

              // Create merged spot with properties from first spot
              const firstSpot = polygonSpots[0];
              const newSpotId = crypto.randomUUID();
              const newSpot: Spot = {
                id: newSpotId,
                name: `Merged (${polygonSpots.length} spots)`,
                color: firstSpot.color,
                opacity: firstSpot.opacity,
                points: newPoints,
                geometryType: 'polygon',
                modifiedTimestamp: Date.now(),
                mergedFrom: spotIds,
                generationMethod: 'manual' as const,
                // Copy mineralogy from first spot if present
                mineralogy: firstSpot.mineralogy,
              };

              // Update project: remove old spots, add merged spot
              const newProject = structuredClone(state.project);

              for (const dataset of newProject.datasets || []) {
                for (const sample of dataset.samples || []) {
                  for (const micrograph of sample.micrographs || []) {
                    if (micrograph.id === micrographId && micrograph.spots) {
                      // Remove merged spots
                      micrograph.spots = micrograph.spots.filter(s => !spotIds.includes(s.id));
                      // Add new merged spot
                      micrograph.spots.push(newSpot);
                    }
                  }
                }
              }
              dropDeadMemberIds(newProject);

              set({
                project: newProject,
                isDirty: true,
                selectedSpotIds: [newSpotId],
                activeSpotId: newSpotId,
                ...projectIndexes(newProject),
              });

              console.log(`[Store] Merged ${polygonSpots.length} spots into ${newSpotId}`);
              return newSpotId;
            } catch (error) {
              console.error('[Store] Error merging spots:', error);
              return null;
            }
          },

          splitSpot: (spotId, splitLine) => {
            const state = get();
            if (!state.project || splitLine.length < 2) return null;

            // Find the spot
            const spot = state.spotIndex.get(spotId);
            if (!spot) {
              console.warn(`[Store] Spot ${spotId} not found for split`);
              return null;
            }

            // Must be a polygon
            const points = spot.points || [];
            if (points.length < 3) {
              console.warn('[Store] Can only split polygon spots');
              return null;
            }

            // Find which micrograph this spot belongs to
            // Use the project data directly (not the index) to avoid stale references
            const parentMicrograph = findSpotParentMicrograph(state.project, spotId);
            if (!parentMicrograph) {
              console.warn('[Store] Could not find micrograph for spot');
              return null;
            }
            const micrographId = parentMicrograph.id;

            try {
              // Convert spot to Turf polygon
              const coords = points.map(p => [p.X ?? p.x ?? 0, p.Y ?? p.y ?? 0] as [number, number]);
              // Close the ring
              if (coords.length > 0) {
                const first = coords[0];
                const last = coords[coords.length - 1];
                if (first[0] !== last[0] || first[1] !== last[1]) {
                  coords.push([first[0], first[1]]);
                }
              }
              const polygon = turf.polygon([coords]);

              // Convert split line coordinates
              const lineCoords = splitLine.map(p => [p.X ?? p.x ?? 0, p.Y ?? p.y ?? 0] as [number, number]);

              console.log('[Store] Split line coords:', lineCoords);
              console.log('[Store] Polygon coords:', coords);

              // Strategy: Use polygon-clipping library to cut the polygon with a buffer
              // around the ENTIRE polyline (not just start-to-end)
              // This works with pixel coordinates (no geographic assumptions)

              // Buffer width in pixels
              const bufferWidth = 2;

              // Extend the line beyond the polygon bounds
              const bbox = turf.bbox(polygon);
              const diagonal = Math.sqrt(
                Math.pow(bbox[2] - bbox[0], 2) + Math.pow(bbox[3] - bbox[1], 2)
              ) * 2;

              // Helper to get perpendicular unit vector for a segment
              const getPerp = (p1: [number, number], p2: [number, number]): [number, number] => {
                const dx = p2[0] - p1[0];
                const dy = p2[1] - p1[1];
                const len = Math.sqrt(dx * dx + dy * dy);
                if (len === 0) return [0, 1];
                return [-dy / len, dx / len]; // perpendicular
              };

              // Helper to get unit direction vector
              const getDir = (p1: [number, number], p2: [number, number]): [number, number] => {
                const dx = p2[0] - p1[0];
                const dy = p2[1] - p1[1];
                const len = Math.sqrt(dx * dx + dy * dy);
                if (len === 0) return [1, 0];
                return [dx / len, dy / len];
              };

              // Extend the first and last points of the line beyond the polygon
              const extendedLineCoords = [...lineCoords];

              // Extend start
              if (extendedLineCoords.length >= 2) {
                const dir = getDir(extendedLineCoords[1], extendedLineCoords[0]);
                extendedLineCoords[0] = [
                  extendedLineCoords[0][0] + dir[0] * diagonal,
                  extendedLineCoords[0][1] + dir[1] * diagonal,
                ];
              }

              // Extend end
              if (extendedLineCoords.length >= 2) {
                const lastIdx = extendedLineCoords.length - 1;
                const dir = getDir(extendedLineCoords[lastIdx - 1], extendedLineCoords[lastIdx]);
                extendedLineCoords[lastIdx] = [
                  extendedLineCoords[lastIdx][0] + dir[0] * diagonal,
                  extendedLineCoords[lastIdx][1] + dir[1] * diagonal,
                ];
              }

              // Build cutting polygon by walking along both sides of the polyline
              // Left side (positive perpendicular offset)
              const leftSide: [number, number][] = [];
              // Right side (negative perpendicular offset) - will be reversed
              const rightSide: [number, number][] = [];

              for (let i = 0; i < extendedLineCoords.length; i++) {
                const curr = extendedLineCoords[i];
                let perp: [number, number];

                if (i === 0) {
                  // First point: use direction to next point
                  perp = getPerp(curr, extendedLineCoords[i + 1]);
                } else if (i === extendedLineCoords.length - 1) {
                  // Last point: use direction from previous point
                  perp = getPerp(extendedLineCoords[i - 1], curr);
                } else {
                  // Middle point: average of adjacent segment perpendiculars
                  const perp1 = getPerp(extendedLineCoords[i - 1], curr);
                  const perp2 = getPerp(curr, extendedLineCoords[i + 1]);
                  const avgX = (perp1[0] + perp2[0]) / 2;
                  const avgY = (perp1[1] + perp2[1]) / 2;
                  const avgLen = Math.sqrt(avgX * avgX + avgY * avgY);
                  perp = avgLen > 0 ? [avgX / avgLen, avgY / avgLen] : perp1;
                }

                leftSide.push([curr[0] + perp[0] * bufferWidth, curr[1] + perp[1] * bufferWidth]);
                rightSide.push([curr[0] - perp[0] * bufferWidth, curr[1] - perp[1] * bufferWidth]);
              }

              // Combine into cutting polygon: left side forward, then right side backward
              const cuttingPolygon: [number, number][] = [
                ...leftSide,
                ...rightSide.reverse(),
                leftSide[0], // Close the ring
              ];

              console.log('[Store] Cutting polygon points:', cuttingPolygon.length);

              // Use polygon-clipping to subtract the cutting polygon from the original
              // This works with raw pixel coordinates (no geographic assumptions)
              // polygon-clipping expects: Polygon = Ring[], Ring = [number, number][]
              const result = polygonClipping.difference(
                [coords],          // subject polygon (array of rings, first is exterior)
                [cuttingPolygon]   // clip polygon (the cutting line buffer)
              );

              console.log('[Store] polygon-clipping result:', result);
              console.log('[Store] Result polygon count:', result.length);

              // polygon-clipping returns MultiPolygon format: Array of polygons
              // Each polygon is an array of rings (first is exterior, rest are holes)
              if (result.length < 2) {
                console.warn('[Store] Split did not create multiple polygons - line may not fully cross the polygon');
                console.warn('[Store] Result length:', result.length);
                return null;
              }

              // Extract resulting polygons
              const newSpots: Spot[] = [];
              const newSpotIds: string[] = [];

              for (const poly of result) {
                // poly is an array of rings, first ring is the exterior
                const exteriorRing = poly[0];
                if (!exteriorRing || exteriorRing.length < 4) continue; // Need at least 3 points + closing

                // Remove closing point and convert to SimpleCoord
                const newPoints: SimpleCoord[] = exteriorRing.slice(0, -1).map(coord => ({
                  X: coord[0],
                  Y: coord[1],
                }));

                if (newPoints.length >= 3) {
                  const newId = crypto.randomUUID();
                  newSpotIds.push(newId);
                  newSpots.push({
                    id: newId,
                    name: `${spot.name} (split)`,
                    color: spot.color,
                    opacity: spot.opacity,
                    points: newPoints,
                    geometryType: 'polygon',
                    modifiedTimestamp: Date.now(),
                    splitFrom: spotId,
                    generationMethod: 'manual' as const,
                    mineralogy: spot.mineralogy,
                  });
                }
              }

              if (newSpots.length < 2) {
                console.warn('[Store] Split produced less than 2 valid polygons');
                return null;
              }

              // Update project: remove old spot, add new spots
              const newProject = structuredClone(state.project);

              for (const dataset of newProject.datasets || []) {
                for (const sample of dataset.samples || []) {
                  for (const micrograph of sample.micrographs || []) {
                    if (micrograph.id === micrographId && micrograph.spots) {
                      // Remove original spot
                      micrograph.spots = micrograph.spots.filter(s => s.id !== spotId);
                      // Add new split spots
                      micrograph.spots.push(...newSpots);
                    }
                  }
                }
              }
              dropDeadMemberIds(newProject);

              set({
                project: newProject,
                isDirty: true,
                selectedSpotIds: newSpotIds,
                activeSpotId: newSpotIds[0],
                ...projectIndexes(newProject),
              });

              console.log(`[Store] Split spot ${spotId} into ${newSpots.length} spots`);
              return newSpotIds;
            } catch (error) {
              console.error('[Store] Error splitting spot:', error);
              return null;
            }
          },

          // ========== CRUD: GROUP ==========

          createGroup: (group) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            newProject.groups = [...(newProject.groups || []), group];

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateGroup: (id, updates) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const group = newProject.groups?.find(g => g.id === id);

            if (group) {
              Object.assign(group, updates);
            }

            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          deleteGroup: (id) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            newProject.groups = newProject.groups?.filter(g => g.id !== id) || [];

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          addMicrographToGroup: (groupId, micrographId) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const group = newProject.groups?.find(g => g.id === groupId);

            if (group) {
              // Initialize micrographs array if it doesn't exist
              if (!group.micrographs) {
                group.micrographs = [];
              }
              // Only add if not already present
              if (!group.micrographs.includes(micrographId)) {
                group.micrographs.push(micrographId);
              }
            }

            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          removeMicrographFromGroup: (groupId, micrographId) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const group = newProject.groups?.find(g => g.id === groupId);

            if (group && group.micrographs) {
              group.micrographs = group.micrographs.filter(id => id !== micrographId);
            }

            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          setGroupExpanded: (groupId, expanded) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const group = newProject.groups?.find(g => g.id === groupId);

            if (group) {
              group.isExpanded = expanded;
            }

            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          // ========== CRUD: TAG ==========

          createTag: (tag) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            newProject.tags = [...(newProject.tags || []), tag];

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          updateTag: (id, updates) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const tag = newProject.tags?.find(t => t.id === id);

            if (tag) {
              Object.assign(tag, updates);
            }

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          deleteTag: (id) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            // Remove tag from project.tags array
            newProject.tags = (newProject.tags || []).filter(t => t.id !== id);

            // Also drop the tag id from micrographs and spots
            dropDeadMemberIds(newProject);

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          addTagToSpot: (tagId, spotId) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            // Find the spot and add tag ID to its tags array
            const datasets = newProject.datasets || [];
            for (const dataset of datasets) {
              const samples = dataset.samples || [];
              for (const sample of samples) {
                const micrographs = sample.micrographs || [];
                for (const micrograph of micrographs) {
                  const spots = micrograph.spots || [];
                  for (const spot of spots) {
                    if (spot.id === spotId) {
                      spot.tags = [...(spot.tags || []), tagId];
                      // Also rebuild spot index
                      return {
                        project: newProject,
                        ...projectIndexes(newProject),
                        isDirty: true,
                      };
                    }
                  }
                }
              }
            }

            return state;
          }),

          changeTagOnSpots: (tagId, addSpotIds, removeSpotIds) => set((state) => {
            if (!state.project || (addSpotIds.length === 0 && removeSpotIds.length === 0)) return state;
            const add = new Set(addSpotIds);
            const remove = new Set(removeSpotIds);

            const newProject = structuredClone(state.project);
            let changed = false;
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  for (const spot of micrograph.spots || []) {
                    // Same result as addTagToSpot / removeTagFromSpot, spot by spot
                    if (add.has(spot.id)) {
                      spot.tags = [...(spot.tags || []), tagId];
                      changed = true;
                    } else if (remove.has(spot.id)) {
                      spot.tags = (spot.tags || []).filter((id) => id !== tagId);
                      changed = true;
                    }
                  }
                }
              }
            }
            if (!changed) return state;

            return {
              project: newProject,
              ...projectIndexes(newProject),
              isDirty: true,
            };
          }),

          removeTagFromSpot: (tagId, spotId) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);

            // Find the spot and remove tag ID from its tags array
            const datasets = newProject.datasets || [];
            for (const dataset of datasets) {
              const samples = dataset.samples || [];
              for (const sample of samples) {
                const micrographs = sample.micrographs || [];
                for (const micrograph of micrographs) {
                  const spots = micrograph.spots || [];
                  for (const spot of spots) {
                    if (spot.id === spotId) {
                      spot.tags = (spot.tags || []).filter(id => id !== tagId);
                      // Also rebuild spot index
                      return {
                        project: newProject,
                        ...projectIndexes(newProject),
                        isDirty: true,
                      };
                    }
                  }
                }
              }
            }

            return state;
          }),

          setTagExpanded: (tagId, expanded) => set((state) => {
            if (!state.project) return state;

            const newProject = structuredClone(state.project);
            const tag = newProject.tags?.find(t => t.id === tagId);

            if (tag) {
              tag.isExpanded = expanded;
            }

            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          // ========== VIEWER ACTIONS ==========

          setActiveTool: (tool) => set({ activeTool: tool }),

          setZoom: (zoom) => set({ zoom }),

          setPan: (pan) => set({ pan }),

          setSpotLabelMode: (mode) => set({ spotLabelMode: mode }),

          setShowMicrographOutlines: (show) => set({ showMicrographOutlines: show }),

          setShowRecursiveSpots: (show) => set({ showRecursiveSpots: show }),
          setShowParentSpots: (show) => set({ showParentSpots: show }),

          setShowArchivedSpots: (show) => set({ showArchivedSpots: show }),
          setSpotFilter: (filter) => set({ spotFilter: filter }),
          clearSpotFilter: () => set((state) => ({ spotFilter: { ...NO_SPOT_FILTER, others: state.spotFilter.others } })),
          setSpotFilterPanelOpen: (open) => set({ spotFilterPanelOpen: open }),
          setMicrographVisibilityPanelOpen: (open) => set({ micrographVisibilityPanelOpen: open }),

          setMicrographsVisible: (updates) => set((state) => {
            if (!state.project || updates.size === 0) return state;
            // One copy of the project for all of them (was one copy per micrograph)
            const newProject = structuredClone(state.project);
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  const visible = updates.get(micrograph.id);
                  if (visible !== undefined) micrograph.isMicroVisible = visible;
                }
              }
            }
            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          setShowRulers: (show) => set({ showRulers: show }),

          setSpotOverlayOpacity: (opacity) => set({ spotOverlayOpacity: opacity }),

          setImageExportOptions: (options) => set({ imageExportOptions: options }),

          setViewerRef: (ref) => set({ viewerRef: ref }),

          // ========== GEOMETRY EDITING ACTIONS ==========

          startEditingSpot: (spotId, geometry) =>
            set({
              editingSpotId: spotId,
              editingGeometry: [...geometry], // Create copy of geometry
              originalGeometry: [...geometry], // Save backup for cancel
            }),

          updateEditingGeometry: (geometry) =>
            set({
              editingGeometry: [...geometry],
            }),

          saveEditingGeometry: () =>
            set((state) => {
              if (!state.project || !state.editingSpotId || !state.editingGeometry) {
                return state;
              }

              // Use structuredClone to create deep copy - ensures all nested arrays
              // get new references so React's useMemo detects changes
              const newProject = structuredClone(state.project);
              const spotId = state.editingSpotId;
              const points = state.editingGeometry;

              // Find the spot in the project and update it
              let spotFound = false;
              if (newProject.datasets) {
                for (const dataset of newProject.datasets) {
                  if (dataset.samples) {
                    for (const sample of dataset.samples) {
                      if (sample.micrographs) {
                        for (const micrograph of sample.micrographs) {
                          if (micrograph.spots) {
                            const spotIndex = micrograph.spots.findIndex((s) => s.id === spotId);
                            if (spotIndex !== -1) {
                              // Update the spot's points
                              micrograph.spots[spotIndex] = {
                                ...micrograph.spots[spotIndex],
                                points,
                                modifiedTimestamp: Date.now(),
                              };
                              spotFound = true;
                              break;
                            }
                          }
                        }
                        if (spotFound) break;
                      }
                    }
                    if (spotFound) break;
                  }
                }
              }

              return {
                project: newProject,
                isDirty: true,
                ...projectIndexes(newProject),
                // Clear editing state
                editingSpotId: null,
                editingGeometry: null,
                originalGeometry: null,
              };
            }),

          cancelEditingGeometry: () =>
            set({
              editingSpotId: null,
              editingGeometry: null,
              originalGeometry: null,
            }),

          // ========== UI ACTIONS ==========

          setSidebarTab: (tab) => set({ sidebarTab: tab }),

          setDetailsPanelOpen: (open) => set({ detailsPanelOpen: open }),

          setTheme: (theme) => set({ theme }),

          // ========== SIDEBAR EXPANSION ACTIONS ==========

          setExpandedDatasets: (ids) => set({ expandedDatasets: ids }),

          setExpandedSamples: (ids) => set({ expandedSamples: ids }),

          setExpandedMicrographs: (ids) => set({ expandedMicrographs: ids }),

          toggleDatasetExpanded: (id) => set((state) => {
            const expanded = new Set(state.expandedDatasets);
            if (expanded.has(id)) {
              expanded.delete(id);
            } else {
              expanded.add(id);
            }
            return { expandedDatasets: Array.from(expanded) };
          }),

          toggleSampleExpanded: (id) => set((state) => {
            const expanded = new Set(state.expandedSamples);
            if (expanded.has(id)) {
              expanded.delete(id);
            } else {
              expanded.add(id);
            }
            return { expandedSamples: Array.from(expanded) };
          }),

          toggleMicrographExpanded: (id) => set((state) => {
            const expanded = new Set(state.expandedMicrographs);
            if (expanded.has(id)) {
              expanded.delete(id);
            } else {
              expanded.add(id);
            }
            return { expandedMicrographs: Array.from(expanded) };
          }),

          // ========== NAVIGATION GUARD ACTIONS ==========

          setNavigationGuard: (guard) => set({ navigationGuard: guard }),

          setStartupValidationComplete: (value) => set({ startupValidationComplete: value }),

          // ========== QUICK CLASSIFY ACTIONS ==========

          setQuickClassifyVisible: (visible) => {
            // When showing Quick Classify, also show the Statistics Panel
            if (visible) {
              set({ quickClassifyVisible: true, statisticsPanelVisible: true });
            } else {
              set({ quickClassifyVisible: false });
            }
          },

          setQuickClassifyShortcuts: (shortcuts) => set({ quickClassifyShortcuts: shortcuts }),

          setStatisticsPanelVisible: (visible) => set({ statisticsPanelVisible: visible }),

          setBatchEditDialogOpen: (open) => set({ batchEditDialogOpen: open }),

          // ========== GRAIN ANALYSIS SELECTION ACTIONS ==========

          setGrainAnalysisSpotFilter: (filter) => {
            // Sync to project in-place so all save paths (autosave, save-before-close) pick it up
            const project = get().project;
            if (project) project.grainAnalysisSpotFilter = filter;
            set({ grainAnalysisSpotFilter: filter, isDirty: true });
          },

          setGrainAnalysisSelectedSpotIds: (ids) => {
            const project = get().project;
            if (project) project.grainAnalysisSelectedSpotIds = ids;
            set({ grainAnalysisSelectedSpotIds: ids, isDirty: true });
          },

          saveGrainAnalysis: (home, analysis) => set((state) => {
            if (!state.project) return state;
            const upsert = (list: SavedGrainAnalysis[] | null | undefined): SavedGrainAnalysis[] => {
              const current = list ?? [];
              return current.some((a) => a.id === analysis.id)
                ? current.map((a) => (a.id === analysis.id ? analysis : a))
                : [...current, analysis];
            };
            const newProject = home.kind === 'project'
              ? { ...state.project, grainAnalyses: upsert(state.project.grainAnalyses) }
              : updateMicrograph(state.project, home.micrographId, (m) => { m.grainAnalyses = upsert(m.grainAnalyses); });
            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          deleteGrainAnalysis: (home, id) => set((state) => {
            if (!state.project) return state;
            const without = (list: SavedGrainAnalysis[] | null | undefined) => (list ?? []).filter((a) => a.id !== id);
            const newProject = home.kind === 'project'
              ? { ...state.project, grainAnalyses: without(state.project.grainAnalyses) }
              : updateMicrograph(state.project, home.micrographId, (m) => { m.grainAnalyses = without(m.grainAnalyses); });
            return { project: newProject, isDirty: true, ...projectIndexes(newProject) };
          }),

          // ========== MINERAL COLOR ACTIONS ==========

          setSpotColorMode: (mode) => set({ spotColorMode: mode }),

          setGlobalMineralColors: (entries) => set({ globalMineralColors: entries }),

          updateGlobalMineralColor: (mineral, color) => set((state) => ({
            globalMineralColors: state.globalMineralColors.map((e) =>
              e.mineral === mineral ? { ...e, color } : e
            ),
          })),

          addGlobalMineralColor: (entry) => set((state) => {
            if (state.globalMineralColors.some((e) => e.mineral === entry.mineral)) {
              return state; // Already exists, no-op
            }
            return { globalMineralColors: [...state.globalMineralColors, entry] };
          }),

          removeGlobalMineralColor: (mineral) => set((state) => ({
            globalMineralColors: state.globalMineralColors.filter((e) => e.mineral !== mineral),
          })),

          resetGlobalMineralColors: () => set({ globalMineralColors: [...DEFAULT_MINERAL_COLORS] }),

          setProjectMineralColors: (entries) => set((state) => {
            if (!state.project) return state;
            return {
              project: { ...state.project, mineralColors: entries },
              isDirty: true,
            };
          }),

          changeCustomUserData: (change) => set((state) => {
            if (!state.project) return state;
            const newProject = change(state.project);
            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          // ========== QUICK APPLY PRESETS ACTIONS ==========

          createPreset: (preset, scope) => set((state) => {
            if (scope === 'global') {
              return {
                globalPresets: [...state.globalPresets, preset],
              };
            } else {
              // Project scope
              if (!state.project) return state;
              const existingPresets = state.project.presets || [];
              return {
                project: {
                  ...state.project,
                  presets: [...existingPresets, preset],
                },
                isDirty: true,
              };
            }
          }),

          updatePreset: (id, updates, scope) => set((state) => {
            const now = new Date().toISOString();
            if (scope === 'global') {
              return {
                globalPresets: state.globalPresets.map((p) =>
                  p.id === id ? { ...p, ...updates, modifiedAt: now } : p
                ),
              };
            } else {
              if (!state.project) return state;
              const existingPresets = state.project.presets || [];
              return {
                project: {
                  ...state.project,
                  presets: existingPresets.map((p) =>
                    p.id === id ? { ...p, ...updates, modifiedAt: now } : p
                  ),
                },
                isDirty: true,
              };
            }
          }),

          deletePreset: (id, scope) => set((state) => {
            // Also unbind the key if this preset was bound
            const newKeys = presetKeyState(
              state,
              withoutPresetKey(state.presetKeyBindings, id),
              withoutPresetKey(globalKeysOf(state), id)
            );

            if (scope === 'global') {
              return {
                globalPresets: state.globalPresets.filter((p) => p.id !== id),
                ...newKeys,
                // A deleted global preset must not keep a key in any project
                presetKeysByProject: Object.fromEntries(
                  Object.entries(newKeys.presetKeysByProject).map(([projectId, keys]) => [projectId, withoutPresetKey(keys, id)])
                ),
              };
            } else {
              if (!state.project) return state;
              const existingPresets = state.project.presets || [];
              // Also remove from project key bindings if present
              const projectKeyBindings = { ...state.project.presetKeyBindings };
              if (projectKeyBindings) {
                for (const [key, presetId] of Object.entries(projectKeyBindings)) {
                  if (presetId === id) {
                    delete projectKeyBindings[key];
                  }
                }
              }
              return {
                project: {
                  ...state.project,
                  presets: existingPresets.filter((p) => p.id !== id),
                  presetKeyBindings: Object.keys(projectKeyBindings || {}).length > 0 ? projectKeyBindings : null,
                },
                ...newKeys,
                isDirty: true,
              };
            }
          }),

          copyPresets: (sources, to, choice) => {
            const state = get();
            const existing = to === 'global' ? state.globalPresets : state.project?.presets ?? [];
            const plan = planPresetCopy(sources, existing, to, choice, new Date().toISOString(), uuidv4);
            const replaced = new Map(plan.replace.map((p) => [p.id, p]));
            const merged = [...existing.map((p) => replaced.get(p.id) ?? p), ...plan.add];

            if (to === 'global') {
              set({ globalPresets: merged });
            } else if (state.project) {
              set({
                project: { ...state.project, presets: merged },
                ...presetKeyState(state, keysAfterCopy(state.presetKeyBindings, plan.targetIds), globalKeysOf(state)),
                isDirty: true,
              });
            }
            return plan;
          },

          reorderPresets: (orderedIds, scope) => set((state) => {
            if (scope === 'global') {
              const presetMap = new Map(state.globalPresets.map((p) => [p.id, p]));
              const reordered = orderedIds
                .map((id) => presetMap.get(id))
                .filter((p): p is QuickApplyPreset => p !== undefined);
              return { globalPresets: reordered };
            } else {
              if (!state.project) return state;
              const existingPresets = state.project.presets || [];
              const presetMap = new Map(existingPresets.map((p) => [p.id, p]));
              const reordered = orderedIds
                .map((id) => presetMap.get(id))
                .filter((p): p is QuickApplyPreset => p !== undefined);
              return {
                project: {
                  ...state.project,
                  presets: reordered,
                },
                isDirty: true,
              };
            }
          }),

          applyPresetToSpot: (presetId, spotId) => set((state) => {
            if (!state.project) return state;

            // Find the preset (check global first, then project)
            let preset: QuickApplyPreset | undefined = state.globalPresets.find((p) => p.id === presetId);
            if (!preset) {
              preset = state.project.presets?.find((p) => p.id === presetId);
            }
            if (!preset) {
              console.warn(`[Store] Preset ${presetId} not found`);
              return state;
            }

            // Check if preset was already applied to this spot
            const existingSpot = state.spotIndex.get(spotId);
            if (existingSpot?.appliedPresetIds?.includes(presetId)) {
              // Preset already applied - do nothing
              return state;
            }

            // Apply preset to spot using additive merge
            const projectTagIds = new Set((state.project.tags ?? []).map((t) => t.id));
            const newProject = updateSpot(state.project, spotId, (spot) => {
              mergePresetIntoSpot(spot, preset!.data, projectTagIds);

              // Track applied preset ID
              if (!spot.appliedPresetIds) {
                spot.appliedPresetIds = [];
              }
              spot.appliedPresetIds.push(presetId);

              spot.modifiedTimestamp = Date.now();
            });

            return {
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          applyPresetToSpots: (presetId, spotIds) => set((state) => {
            if (!state.project || spotIds.length === 0) return state;

            // Find the preset
            let preset: QuickApplyPreset | undefined = state.globalPresets.find((p) => p.id === presetId);
            if (!preset) {
              preset = state.project.presets?.find((p) => p.id === presetId);
            }
            if (!preset) {
              console.warn(`[Store] Preset ${presetId} not found`);
              return state;
            }

            const spotIdSet = new Set(spotIds);
            const newProject = structuredClone(state.project);
            const projectTagIds = new Set((newProject.tags ?? []).map((t) => t.id));
            const now = Date.now();
            let anyApplied = false;

            // Apply preset to all matching spots (skip if already applied)
            for (const dataset of newProject.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  if (micrograph.spots) {
                    for (const spot of micrograph.spots) {
                      if (spotIdSet.has(spot.id)) {
                        // Skip if preset already applied to this spot
                        if (spot.appliedPresetIds?.includes(presetId)) {
                          continue;
                        }

                        mergePresetIntoSpot(spot, preset!.data, projectTagIds);

                        if (!spot.appliedPresetIds) {
                          spot.appliedPresetIds = [];
                        }
                        spot.appliedPresetIds.push(presetId);

                        spot.modifiedTimestamp = now;
                        anyApplied = true;
                      }
                    }
                  }
                }
              }
            }

            // If no spots were modified, return unchanged state
            if (!anyApplied) {
              return state;
            }

            // Handle Quick Edit mode - mark updated spots as reviewed
            let quickEditUpdates: Partial<AppState> = {};
            if (state.quickEditMode) {
              const currentReviewed = new Set(state.quickEditReviewedIds);
              const spotsInSession = new Set(state.quickEditSpotIds);
              const newlyReviewed = spotIds.filter(
                (id) => spotsInSession.has(id) && !currentReviewed.has(id)
              );
              if (newlyReviewed.length > 0) {
                quickEditUpdates = {
                  quickEditReviewedIds: [...state.quickEditReviewedIds, ...newlyReviewed],
                };
              }
            }

            return {
              ...quickEditUpdates,
              project: newProject,
              isDirty: true,
              ...projectIndexes(newProject),
            };
          }),

          setAutoSpotMode: (on) => set({ autoSpotMode: on }),
          setAutoSpotPresetId: (presetId) => set({ autoSpotPresetId: presetId }),

          setPresetKeyBinding: (key, presetId) => set((state) => {
            // Validate key is 1-9
            if (!/^[1-9]$/.test(key)) {
              console.warn(`[Store] Invalid preset key binding: ${key}`);
              return state;
            }

            const isGlobal = (id: string | undefined) => state.globalPresets.some((p) => p.id === id);
            let globalKeys = globalKeysOf(state);
            if (presetId === null) {
              if (isGlobal(state.presetKeyBindings[key])) globalKeys = bindPresetKey(globalKeys, key, null);
            } else if (isGlobal(presetId)) {
              globalKeys = bindPresetKey(globalKeys, key, presetId);
            }

            return presetKeyState(state, bindPresetKey(state.presetKeyBindings, key, presetId), globalKeys);
          }),

          getAllPresetsWithScope: () => {
            const state = get();
            const result: PresetWithScope[] = [];

            // Add global presets
            for (const preset of state.globalPresets) {
              result.push({ ...preset, scope: 'global' });
            }

            // Add project presets
            if (state.project?.presets) {
              for (const preset of state.project.presets) {
                result.push({ ...preset, scope: 'project' });
              }
            }

            return result;
          },

          getPresetById: (id) => {
            const state = get();

            // Check global presets first
            const globalPreset = state.globalPresets.find((p) => p.id === id);
            if (globalPreset) {
              return { ...globalPreset, scope: 'global' as const };
            }

            // Check project presets
            const projectPreset = state.project?.presets?.find((p) => p.id === id);
            if (projectPreset) {
              return { ...projectPreset, scope: 'project' as const };
            }

            return null;
          },

          hasPresetsConfigured: () => {
            const state = get();
            return Object.keys(state.presetKeyBindings).length > 0;
          },

          createPresetFromSpot: (spotId, name, color, scope) => {
            const state = get();
            if (!state.project) return null;

            // Find the spot
            const spot = state.spotIndex.get(spotId);
            if (!spot) {
              console.warn(`[Store] Spot ${spotId} not found`);
              return null;
            }

            // Extract preset data from spot
            const data: PresetData = {};

            // Copy appearance properties
            if (spot.color) data.color = spot.color;
            if (spot.labelColor) data.labelColor = spot.labelColor;
            if (spot.opacity != null) data.opacity = spot.opacity;

            // Copy feature info fields
            for (const field of PRESET_FEATURE_FIELDS) {
              const value = spot[field];
              if (value != null) {
                (data as Record<string, unknown>)[field] = structuredClone(value);
              }
            }

            const now = new Date().toISOString();
            const preset: QuickApplyPreset = {
              id: crypto.randomUUID(),
              name,
              color,
              createdAt: now,
              modifiedAt: now,
              data,
            };

            // Create the preset
            get().createPreset(preset, scope);

            return preset;
          },

          // ========== POINT COUNT MODE ACTIONS ==========

          enterPointCountMode: (session) => {
            // Find first unclassified point index
            const firstUnclassifiedIndex = session.points.findIndex(p => !p.mineral);
            const initialIndex = firstUnclassifiedIndex >= 0 ? firstUnclassifiedIndex : 0;

            // Set navigation guard to prevent accidental navigation during point counting
            const pointCountNavigationGuard = async (): Promise<boolean> => {
              // Show confirmation dialog
              const shouldExit = window.confirm(
                'You are in Point Count mode. Navigating away will exit Point Count mode.\n\n' +
                'Your progress will be saved automatically.\n\n' +
                'Do you want to exit Point Count mode?'
              );

              if (shouldExit) {
                // Exit point count mode (this will save the session)
                await get().exitPointCountMode();
                return true; // Allow navigation
              }

              return false; // Block navigation
            };

            set({
              pointCountMode: true,
              activePointCountSession: session,
              currentPointIndex: session.points.length > 0 ? initialIndex : -1,
              // Show Quick Classify toolbar and Statistics Panel
              quickClassifyVisible: true,
              statisticsPanelVisible: true,
              // Set navigation guard
              navigationGuard: pointCountNavigationGuard,
            });
          },

          exitPointCountMode: async () => {
            const { activePointCountSession, project } = get();

            // Auto-save session before exiting
            if (activePointCountSession && project && window.api?.pointCount) {
              try {
                // Update summary before saving
                const updatedSession = {
                  ...activePointCountSession,
                  summary: calculateSessionSummary(activePointCountSession.points),
                };
                await window.api.pointCount.saveSession(project.id, updatedSession);
                console.log('[Store] Point count session saved on exit');
              } catch (error) {
                console.error('[Store] Error saving point count session:', error);
              }
            }

            set({
              pointCountMode: false,
              activePointCountSession: null,
              currentPointIndex: -1,
              quickClassifyVisible: false,
              statisticsPanelVisible: false,
              lassoToolActive: false,
              selectedPointIndices: [],
              // Clear navigation guard
              navigationGuard: null,
            });
          },

          classifyPoint: (pointId, mineral) => {
            const { activePointCountSession } = get();
            if (!activePointCountSession) return;

            const now = new Date().toISOString();
            const updatedPoints = activePointCountSession.points.map(p =>
              p.id === pointId
                ? { ...p, mineral, classifiedAt: now }
                : p
            );

            const updatedSession = {
              ...activePointCountSession,
              points: updatedPoints,
              updatedAt: now,
              summary: calculateSessionSummary(updatedPoints),
            };

            set({ activePointCountSession: updatedSession });
          },

          clearPointClassification: (pointId) => {
            const { activePointCountSession } = get();
            if (!activePointCountSession) return;

            const updatedPoints = activePointCountSession.points.map(p =>
              p.id === pointId
                ? { ...p, mineral: undefined, classifiedAt: undefined }
                : p
            );

            const updatedSession = {
              ...activePointCountSession,
              points: updatedPoints,
              updatedAt: new Date().toISOString(),
              summary: calculateSessionSummary(updatedPoints),
            };

            set({ activePointCountSession: updatedSession });
          },

          savePointCountSession: async () => {
            const { activePointCountSession, project } = get();
            if (!activePointCountSession || !project) {
              console.warn('[Store] No active point count session to save');
              return;
            }

            if (!window.api?.pointCount) {
              console.warn('[Store] Point count API not available');
              return;
            }

            try {
              const result = await window.api.pointCount.saveSession(
                project.id,
                activePointCountSession
              );
              if (result.success && result.session) {
                set({ activePointCountSession: result.session });
                console.log('[Store] Point count session saved');
              } else {
                console.error('[Store] Error saving point count session:', result.error);
              }
            } catch (error) {
              console.error('[Store] Error saving point count session:', error);
            }
          },

          loadPointCountSessions: async (micrographId) => {
            const { project } = get();
            if (!project) {
              console.warn('[Store] No project loaded');
              return;
            }

            if (!window.api?.pointCount) {
              console.warn('[Store] Point count API not available');
              return;
            }

            try {
              const result = await window.api.pointCount.listSessions(
                project.id,
                micrographId
              );
              if (result.success) {
                set({ pointCountSessionList: result.sessions });
                console.log(`[Store] Loaded ${result.sessions.length} point count sessions`);
              } else {
                console.error('[Store] Error loading point count sessions:', result.error);
                set({ pointCountSessionList: [] });
              }
            } catch (error) {
              console.error('[Store] Error loading point count sessions:', error);
              set({ pointCountSessionList: [] });
            }
          },

          setCurrentPointIndex: (index) => set({ currentPointIndex: index }),

          goToNextUnclassifiedPoint: () => {
            const { activePointCountSession, currentPointIndex } = get();
            if (!activePointCountSession) return;

            const points = activePointCountSession.points;
            const startIndex = currentPointIndex + 1;

            // Search from current position to end
            for (let i = startIndex; i < points.length; i++) {
              if (!points[i].mineral) {
                set({ currentPointIndex: i });
                return;
              }
            }

            // Wrap around and search from start
            for (let i = 0; i < startIndex && i < points.length; i++) {
              if (!points[i].mineral) {
                set({ currentPointIndex: i });
                return;
              }
            }

            // No unclassified points found, stay at current or go to first
            if (currentPointIndex < 0 && points.length > 0) {
              set({ currentPointIndex: 0 });
            }
          },

          goToPreviousPoint: () => {
            const { activePointCountSession, currentPointIndex } = get();
            if (!activePointCountSession || currentPointIndex <= 0) return;

            set({ currentPointIndex: currentPointIndex - 1 });
          },

          updatePointCountSessionName: (name) => {
            const { activePointCountSession } = get();
            if (!activePointCountSession) return;

            set({
              activePointCountSession: {
                ...activePointCountSession,
                name,
                updatedAt: new Date().toISOString(),
              },
            });
          },

          setLassoToolActive: (active) => {
            set({
              lassoToolActive: active,
              // Clear selection when deactivating lasso tool
              selectedPointIndices: active ? get().selectedPointIndices : [],
            });
          },

          setSelectedPointIndices: (indices) => set({ selectedPointIndices: indices }),

          clearSelectedPoints: () => set({ selectedPointIndices: [] }),

          classifySelectedPoints: (mineral) => {
            const { activePointCountSession, selectedPointIndices, goToNextUnclassifiedPoint } = get();
            if (!activePointCountSession || selectedPointIndices.length === 0) return;

            const now = new Date().toISOString();
            const updatedPoints = activePointCountSession.points.map((p, index) =>
              selectedPointIndices.includes(index)
                ? { ...p, mineral, classifiedAt: now }
                : p
            );

            const updatedSession = {
              ...activePointCountSession,
              points: updatedPoints,
              updatedAt: now,
              summary: calculateSessionSummary(updatedPoints),
            };

            set({
              activePointCountSession: updatedSession,
              selectedPointIndices: [], // Clear selection after classification
              lassoToolActive: false, // Deactivate lasso tool
            });

            // Navigate to next unclassified point
            // Use setTimeout to ensure state is updated first
            setTimeout(() => {
              goToNextUnclassifiedPoint();
            }, 10);
          },

          // ========== QUICK EDIT MODE ACTIONS ==========

          enterQuickEditMode: (filter, sortOrder) => {
            const { project, activeMicrographId } = get();
            if (!project || !activeMicrographId) return;

            const micrograph = findMicrographById(project, activeMicrographId);
            if (!micrograph?.spots || micrograph.spots.length === 0) return;

            // Filter spots based on filter option
            let spots = [...micrograph.spots];
            if (filter === 'unclassified') {
              spots = spots.filter((s) => {
                const minerals = s.mineralogy?.minerals;
                return !minerals || minerals.length === 0 || !minerals[0]?.name;
              });
            }

            if (spots.length === 0) return;

            // Sort spots based on sort order
            switch (sortOrder) {
              case 'spatial': {
                // Sort by position: left-to-right, then top-to-bottom
                const getSpotCentroid = (spot: Spot): { x: number; y: number } => {
                  const geoType = spot.geometryType || spot.geometry?.type;
                  if (geoType === 'point' || geoType === 'Point') {
                    if (Array.isArray(spot.geometry?.coordinates)) {
                      const coords = spot.geometry.coordinates as number[];
                      return { x: coords[0], y: coords[1] };
                    }
                    return { x: spot.points?.[0]?.X ?? 0, y: spot.points?.[0]?.Y ?? 0 };
                  }
                  // For lines and polygons, calculate centroid from points
                  const coords: number[][] = Array.isArray(spot.geometry?.coordinates)
                    ? (geoType === 'polygon' || geoType === 'Polygon'
                        ? (spot.geometry.coordinates as number[][][])[0] || []
                        : (spot.geometry.coordinates as number[][]))
                    : spot.points?.map((p) => [p.X ?? 0, p.Y ?? 0]) || [];
                  if (coords.length === 0) return { x: 0, y: 0 };
                  const xs = coords.map((c) => c[0]);
                  const ys = coords.map((c) => c[1]);
                  return {
                    x: (Math.min(...xs) + Math.max(...xs)) / 2,
                    y: (Math.min(...ys) + Math.max(...ys)) / 2,
                  };
                };

                // Calculate centroids for all spots first
                const centroids = spots.map((spot) => ({
                  spot,
                  centroid: getSpotCentroid(spot),
                }));

                // Find the vertical extent of all spots
                const ys = centroids.map((c) => c.centroid.y);
                const minY = Math.min(...ys);
                const maxY = Math.max(...ys);
                const verticalExtent = maxY - minY;

                // Create ~8 rows for natural reading order
                // Minimum row height of 50px to avoid too many rows for small images
                const numRows = 8;
                const rowHeight = Math.max(50, verticalExtent / numRows);

                spots.sort((a, b) => {
                  const centroidA = getSpotCentroid(a);
                  const centroidB = getSpotCentroid(b);
                  const rowA = Math.floor((centroidA.y - minY) / rowHeight);
                  const rowB = Math.floor((centroidB.y - minY) / rowHeight);
                  if (rowA !== rowB) return rowA - rowB;
                  return centroidA.x - centroidB.x;
                });
                break;
              }
              case 'size': {
                // Sort by polygon area (largest first)
                const getSpotArea = (spot: Spot): number => {
                  const geoType = spot.geometryType || spot.geometry?.type;
                  if (geoType !== 'polygon' && geoType !== 'Polygon') return 0;
                  const coords: number[][] = Array.isArray(spot.geometry?.coordinates)
                    ? (spot.geometry.coordinates as number[][][])[0] || []
                    : spot.points?.map((p) => [p.X ?? 0, p.Y ?? 0]) || [];
                  if (coords.length < 3) return 0;
                  // Shoelace formula for polygon area
                  let area = 0;
                  for (let i = 0; i < coords.length; i++) {
                    const j = (i + 1) % coords.length;
                    area += coords[i][0] * coords[j][1];
                    area -= coords[j][0] * coords[i][1];
                  }
                  return Math.abs(area / 2);
                };
                spots.sort((a, b) => getSpotArea(b) - getSpotArea(a));
                break;
              }
              case 'creation': {
                // Sort by creation timestamp (oldest first)
                spots.sort((a, b) => {
                  const timeA = a.date ? new Date(a.date).getTime() : 0;
                  const timeB = b.date ? new Date(b.date).getTime() : 0;
                  return timeA - timeB;
                });
                break;
              }
              case 'random': {
                // Fisher-Yates shuffle
                for (let i = spots.length - 1; i > 0; i--) {
                  const j = Math.floor(Math.random() * (i + 1));
                  [spots[i], spots[j]] = [spots[j], spots[i]];
                }
                break;
              }
            }

            const spotIds = spots.map((s) => s.id);

            // Pre-mark already-classified spots as "reviewed" so they don't count as remaining
            const alreadyClassifiedIds = spots
              .filter((s) => {
                const minerals = s.mineralogy?.minerals;
                return minerals && minerals.length > 0 && minerals[0]?.name;
              })
              .map((s) => s.id);

            set({
              quickEditMode: true,
              quickEditSpotIds: spotIds,
              quickEditCurrentIndex: 0,
              quickEditReviewedIds: alreadyClassifiedIds,
              quickEditDeletedCount: 0,
              quickEditSortOrder: sortOrder,
              quickEditFilter: filter,
              activeSpotId: spotIds[0],
              selectedSpotIds: [], // Clear multi-selection
              quickClassifyVisible: true, // Show the toolbar
              statisticsPanelVisible: true, // Show statistics
            });
          },

          exitQuickEditMode: () => {
            set({
              quickEditMode: false,
              quickEditSpotIds: [],
              quickEditCurrentIndex: -1,
              quickEditReviewedIds: [],
              quickEditDeletedCount: 0,
              quickClassifyVisible: false,
              statisticsPanelVisible: false,
            });
          },

          quickEditNext: () => {
            const { quickEditSpotIds, quickEditCurrentIndex } = get();
            if (quickEditSpotIds.length === 0) return;

            const nextIndex = quickEditCurrentIndex >= quickEditSpotIds.length - 1
              ? 0  // Wrap around
              : quickEditCurrentIndex + 1;

            set({
              quickEditCurrentIndex: nextIndex,
              activeSpotId: quickEditSpotIds[nextIndex],
            });
          },

          quickEditNextUnclassified: () => {
            const { quickEditSpotIds, quickEditCurrentIndex, spotIndex } = get();
            if (quickEditSpotIds.length === 0) return;

            // Helper to check if a spot is unclassified (no mineralogy)
            const isUnclassified = (spotId: string): boolean => {
              const spot = spotIndex.get(spotId);
              if (!spot) return false;
              const minerals = spot.mineralogy?.minerals;
              return !minerals || minerals.length === 0;
            };

            // Search forward from current position (wrapping around)
            const totalSpots = quickEditSpotIds.length;
            for (let i = 1; i <= totalSpots; i++) {
              const checkIndex = (quickEditCurrentIndex + i) % totalSpots;
              const spotId = quickEditSpotIds[checkIndex];
              if (isUnclassified(spotId)) {
                set({
                  quickEditCurrentIndex: checkIndex,
                  activeSpotId: spotId,
                });
                return;
              }
            }

            // All spots are classified - just advance to next (wrap behavior)
            const nextIndex = quickEditCurrentIndex >= totalSpots - 1
              ? 0
              : quickEditCurrentIndex + 1;

            set({
              quickEditCurrentIndex: nextIndex,
              activeSpotId: quickEditSpotIds[nextIndex],
            });
          },

          quickEditPrev: () => {
            const { quickEditSpotIds, quickEditCurrentIndex } = get();
            if (quickEditSpotIds.length === 0) return;

            const prevIndex = quickEditCurrentIndex <= 0
              ? quickEditSpotIds.length - 1  // Wrap around
              : quickEditCurrentIndex - 1;

            set({
              quickEditCurrentIndex: prevIndex,
              activeSpotId: quickEditSpotIds[prevIndex],
            });
          },

          quickEditGoToIndex: (index) => {
            const { quickEditSpotIds } = get();
            if (index < 0 || index >= quickEditSpotIds.length) return;

            set({
              quickEditCurrentIndex: index,
              activeSpotId: quickEditSpotIds[index],
            });
          },

          quickEditMarkReviewed: () => {
            const { quickEditSpotIds, quickEditCurrentIndex, quickEditReviewedIds, quickEditNextUnclassified } = get();
            if (quickEditCurrentIndex < 0 || quickEditCurrentIndex >= quickEditSpotIds.length) return;

            const currentSpotId = quickEditSpotIds[quickEditCurrentIndex];
            if (!quickEditReviewedIds.includes(currentSpotId)) {
              set({
                quickEditReviewedIds: [...quickEditReviewedIds, currentSpotId],
              });
            }

            // Advance to next unclassified spot (skips already-classified spots)
            quickEditNextUnclassified();
          },

          quickEditDeleteCurrent: () => {
            const {
              quickEditSpotIds,
              quickEditCurrentIndex,
              quickEditDeletedCount,
              quickEditReviewedIds,
              deleteSpot,
            } = get();

            if (quickEditCurrentIndex < 0 || quickEditCurrentIndex >= quickEditSpotIds.length) return;

            const currentSpotId = quickEditSpotIds[quickEditCurrentIndex];

            // Remove from quick edit list
            const newSpotIds = quickEditSpotIds.filter((id) => id !== currentSpotId);
            const newReviewedIds = quickEditReviewedIds.filter((id) => id !== currentSpotId);

            // Calculate new index
            let newIndex = quickEditCurrentIndex;
            if (newSpotIds.length === 0) {
              newIndex = -1;
            } else if (newIndex >= newSpotIds.length) {
              newIndex = newSpotIds.length - 1;
            }

            // Delete the actual spot
            deleteSpot(currentSpotId);

            // Update quick edit state
            set({
              quickEditSpotIds: newSpotIds,
              quickEditCurrentIndex: newIndex,
              quickEditDeletedCount: quickEditDeletedCount + 1,
              quickEditReviewedIds: newReviewedIds,
              activeSpotId: newIndex >= 0 ? newSpotIds[newIndex] : null,
            });

            // Exit if no spots remaining
            if (newSpotIds.length === 0) {
              get().exitQuickEditMode();
            }
          },

          // ========== GENERATION SETTINGS ACTIONS ==========

          setLastPointCountSettings: (settings) => set({ lastPointCountSettings: settings }),

          setLastGrainDetectionSettings: (settings) => set({ lastGrainDetectionSettings: settings }),
        }),
      {
        // Persistence configuration
        name: 'strabomicro-storage',
        // Use custom Electron storage instead of localStorage for reliable persistence
        storage: sessionStorageFor(),
        partialize: (state) => ({
          // Project data (metadata only, not large binary data)
          project: state.project,
          projectFilePath: state.projectFilePath,
          isDirty: state.isDirty,

          // Navigation state
          activeDatasetId: state.activeDatasetId,
          activeSampleId: state.activeSampleId,
          activeMicrographId: state.activeMicrographId,

          // UI preferences
          sidebarTab: state.sidebarTab,
          detailsPanelOpen: state.detailsPanelOpen,
          showRulers: state.showRulers,
          spotLabelMode: state.spotLabelMode,
          imageExportOptions: state.imageExportOptions,
          showMicrographOutlines: state.showMicrographOutlines,
          showRecursiveSpots: state.showRecursiveSpots,
          showParentSpots: state.showParentSpots,
          showArchivedSpots: state.showArchivedSpots,
          spotOverlayOpacity: state.spotOverlayOpacity,
          theme: state.theme,

          // Sidebar expansion state
          expandedDatasets: state.expandedDatasets,
          expandedSamples: state.expandedSamples,
          expandedMicrographs: state.expandedMicrographs,

          // Quick Classify settings
          quickClassifyShortcuts: state.quickClassifyShortcuts,

          // Quick Spot Presets settings (global presets and key bindings)
          globalPresets: state.globalPresets,
          presetKeyBindings: state.presetKeyBindings,
          globalPresetKeys: state.globalPresetKeys,
          presetKeysByProject: state.presetKeysByProject,

          // Auto spot mode (personal)
          autoSpotMode: state.autoSpotMode,
          autoSpotPresetId: state.autoSpotPresetId,

          // Generation settings
          lastPointCountSettings: state.lastPointCountSettings,
          lastGrainDetectionSettings: state.lastGrainDetectionSettings,

          // Mineral color settings
          spotColorMode: state.spotColorMode,
          globalMineralColors: state.globalMineralColors,
        }),
        // Rebuild indexes after rehydrating from file storage
        onRehydrateStorage: () => (state) => {
          if (state?.project) {
            // imagePath is runtime-only (set on load as the micrograph id); a
            // stored session missing it would show "No micrograph loaded"
            for (const dataset of state.project.datasets || []) {
              for (const sample of dataset.samples || []) {
                for (const micrograph of sample.micrographs || []) {
                  if (!micrograph.imagePath) micrograph.imagePath = micrograph.id;
                }
              }
            }
            // The same repairs as opening a project (the session restores it without loadProject)
            const { project: repaired, repairs } = repairOnOpen(state.project);
            if (repairs > 0) {
              state.project = repaired;
              state.isDirty = true;
            }
            // Rebuild the micrograph and spot indexes from the project data
            state.micrographIndex = buildMicrographIndex(state.project);
            state.spotIndex = buildSpotIndex(state.project);
            console.log('[Store] Rehydrated indexes - micrographs:', state.micrographIndex.size, 'spots:', state.spotIndex.size);
            // Restore grain analysis selection from project data
            state.grainAnalysisSpotFilter = state.project.grainAnalysisSpotFilter || 'all';
            state.grainAnalysisSelectedSpotIds = state.project.grainAnalysisSelectedSpotIds || [];
          }
          // Migrate legacy showSpotLabels boolean to spotLabelMode
          if (state && !state.spotLabelMode) {
            const legacy = (state as any).showSpotLabels;
            state.spotLabelMode = legacy === false ? 'none' : 'original';
          }
          // Ensure globalMineralColors has defaults after rehydration
          // (covers upgrade from older stored state that didn't have this field)
          if (state && (!state.globalMineralColors || state.globalMineralColors.length === 0)) {
            state.globalMineralColors = [...DEFAULT_MINERAL_COLORS];
          }
          // Fill in any export options added since the state was persisted
          if (state) {
            state.imageExportOptions = { ...DEFAULT_IMAGE_EXPORT_PREFERENCES, ...(state.imageExportOptions || {}) };
          }
          // Sync theme with main process menu after rehydration
          if (state?.theme && window.api?.notifyThemeChanged) {
            window.api.notifyThemeChanged(state.theme);
          }
          // Sync view preferences with main process menu after rehydration
          if (state && window.api?.notifyViewPrefsChanged) {
            window.api.notifyViewPrefsChanged({
              showRulers: state.showRulers ?? true,
              spotLabelMode: state.spotLabelMode ?? 'original',
              showOverlayOutlines: state.showMicrographOutlines ?? true,
              showRecursiveSpots: state.showRecursiveSpots ?? false,
              showParentSpots: state.showParentSpots ?? false,
              spotColorMode: state.spotColorMode ?? 'spot-color',
            });
          }
        },
      }
    ),
    {
      // DevTools configuration
      name: 'StraboMicro',
    }
  )
);

// ============================================================================
// UNDO/REDO (patch-based, see undoHistory.ts)
// ============================================================================

installUndoHistory(useAppStore);

// ============================================================================
// DEBUG HELPERS (development only)
// ============================================================================

if (import.meta.env.DEV) {
  // Expose store to window for debugging in DevTools console
  (window as any).__STRABO_STORE__ = useAppStore;

  // Helper function to inspect current project
  (window as any).inspectProject = () => {
    const state = useAppStore.getState();
    console.log('=== PROJECT STATE ===');
    console.log('Project:', state.project);
    console.log('File Path:', state.projectFilePath);
    console.log('Is Dirty:', state.isDirty);
    console.log('Active Dataset ID:', state.activeDatasetId);
    console.log('Active Sample ID:', state.activeSampleId);
    console.log('Active Micrograph ID:', state.activeMicrographId);
    console.log('Active Spot ID:', state.activeSpotId);
    console.log('Selected Spot IDs:', state.selectedSpotIds);
    console.log('Micrograph Index Size:', state.micrographIndex.size);
    console.log('Spot Index Size:', state.spotIndex.size);
    return state.project;
  };

  // Helper to get full state
  (window as any).getStoreState = () => useAppStore.getState();

  console.log('🔍 Debug helpers available:');
  console.log('  - inspectProject() - View current project data');
  console.log('  - getStoreState() - Get full store state');
  console.log('  - __STRABO_STORE__ - Direct store access');
}
