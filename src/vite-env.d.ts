/// <reference types="vite/client" />

// App version injected by Vite at build time
declare const __APP_VERSION__: string;

declare module '*.csv?raw' {
  const value: string;
  export default value;
}

declare module '*.png' {
  const value: string;
  export default value;
}

declare module '*.jpg' {
  const value: string;
  export default value;
}

declare module '*.jpeg' {
  const value: string;
  export default value;
}

declare module '*.svg' {
  const value: string;
  export default value;
}

declare module '*.gif' {
  const value: string;
  export default value;
}

// Tile metadata interface
interface TileMetadata {
  cacheVersion: string;
  originalPath: string;
  width: number;
  height: number;
  tileSize: number;
  /** Halo pixels each tile carries on edges with neighbors. Absent on legacy caches (cacheVersion < 1.1). */
  tilePadding?: number;
  tilesX: number;
  tilesY: number;
  totalTiles: number;
  thumbnailSize: number;
  mediumSize: number;
  createdAt: string;
}

// Tile coordinate interface
interface TileCoordinate {
  x: number;
  y: number;
}

// Tile data interface
interface TileData extends TileCoordinate {
  dataUrl: string;
}

// Affine tile metadata interface
interface AffineTileMetadata {
  originalWidth: number;
  originalHeight: number;
  /** Output-buffer dimensions (= parentSpace × oversample). Tiles wrap this. */
  transformedWidth: number;
  transformedHeight: number;
  /** Parent-coord AABB dimensions of the placed parallelogram. Absent on legacy caches. */
  parentSpaceWidth?: number;
  parentSpaceHeight?: number;
  /** Ratio of output-buffer size to parent-coord size; renderer scales by 1/oversample. Absent (=1) on legacy caches. */
  oversample?: number;
  affineMatrix: [number, number, number, number, number, number];
  boundsOffset: { x: number; y: number };
  tileSize: number;
  /** Halo pixels each affine tile carries on edges with neighbors. Absent on legacy caches. */
  tilePadding?: number;
  tilesX: number;
  tilesY: number;
  totalTiles: number;
  createdAt: string;
}

// Affine tile generation result
interface AffineTileGenerationResult {
  success: boolean;
  metadata?: AffineTileMetadata;
  progressChannel?: string;
  error?: string;
}

// Affine progress subscription result
interface AffineProgressSubscription {
  channel: string;
  unsubscribe: () => void;
}

// Cache statistics interface
interface CacheStats {
  imageCount: number;
  totalSizeBytes: number;
  totalSizeMB: string;
  cacheDirectory: string;
  error?: string;
}

// Debug helpers (development only)
interface Window {
  __STRABO_STORE__?: any;
  inspectProject?: () => any;
  getStoreState?: () => any;
}

// Unsubscribe function type for IPC event listeners
type Unsubscribe = () => void;

type SyncMode = 'automatic' | 'manual';

/** A project of mine on the server (any format) */
interface SyncServerProject {
  pid: number;
  straboId: string;
  name: string;
  role: string;
  syncFormat: 'entity' | 'legacy' | string;
  syncState: string;
  updatedAt: string | null;
  owner: { pkey: number; name?: string } | null;
  /** Active members, me included (missing from an older server) */
  members?: number;
}

type SyncPreflightResult =
  | {
    ok: true;
    /** Originals and other files (tiles not counted) */
    bytes: number;
    /** Micrographs without an image file in the folder (the dialog warns) */
    missingImages: Array<{ id: string; name: string }>;
    loggedIn: boolean;
    /** Why the server cannot take it now (offline, disabled, ...) */
    problem: { kind: SyncFailureKind; message: string } | null;
    /** The server already has a project with this id (linking, step 8 stage 4) */
    onServer: { pid: number; syncFormat: string; syncState: string; updatedAt: string | null } | null;
  }
  | { ok: false; kind: SyncFailureKind; message: string };

type SyncDebugAction = 'clone'
  | 'test-conflict' | 'test-their-delete' | 'test-my-delete' | 'test-refused' | 'test-notice' | 'test-compare';

/** Why a sync call did not run or failed (electron/sync/syncService.js) */
type SyncFailureKind =
  | 'offline' | 'server' | 'auth' | 'disabled' | 'old_server'
  | 'account' | 'wrong_server' | 'exists' | 'not_synced' | 'access_removed' | 'error';

/**
 * I was removed from a synced project or left it (17k; failures of kind
 * access_removed carry it): who removed me (null when I left or it is not
 * known), and whether my last push was sent to the owner for review.
 */
interface SyncRemoval {
  left: boolean;
  removedBy: { pkey: number; name: string } | null;
  parked: boolean;
  projectName: string | null;
  /**
   * Set when the owner deleted the project from StraboSpot (410
   * project_deleted, 17ac) instead: byMe = I did, on another computer;
   * restorableUntil = null once it can no longer be restored
   */
  deleted?: { byMe: boolean; deletedBy: { pkey: number; name: string } | null; restorableUntil: string | null } | null;
}

type SyncCallResult = { ok: true } | { ok: false; kind: SyncFailureKind; message: string };

/** Someone following a project on the live channel (17al-17an; R3 shows them) */
interface SyncLivePerson {
  conn: string;
  user: number;
  state: 'here' | 'away';
  viewing: { type: string; id: string } | null;
  editing: { type: string; id: string } | null;
  since: string;
}

/** An event of the live channel (electron/sync/live.js) */
type SyncLiveEvent = { projectId: string } & (
  | { kind: 'status'; live: boolean }
  | { kind: 'changed'; seq: number; mine: boolean }
  | { kind: 'access'; role?: SyncRole; removed?: true }
  | { kind: 'parked' }
  | { kind: 'presence'; people: SyncLivePerson[] }
  | { kind: 'chat'; rev: number }
  | { kind: 'chatread'; id: number }
);

/** A chat message as the server keeps it (MsChat; 17bd-17bi) */
interface ChatMessage {
  id: number;
  rev: number;
  clientMsgId: string;
  author: SyncUser;
  /** '' when deleted */
  text: string;
  refs: ChatRef[];
  createdAt: string;
  deletedAt: string | null;
  deletedBy: SyncUser | null;
}

/** A link from a message to a spot or micrograph of the project (17bf e) */
interface ChatRef {
  type: 'spot' | 'micrograph';
  id: string;
}

/** My message not on the server yet: sending, waiting ("Not sent yet") or failed (refused) */
interface ChatOutgoing {
  clientMsgId: string;
  text: string;
  refs: ChatRef[];
  createdAt: string;
  status: 'sending' | 'waiting' | 'failed';
  error: string | null;
  retryAt: number | null;
}

/** The chat of the open synced project, as the main process keeps it (electron/sync/chat.js) */
interface ChatState {
  pid: number;
  me: number;
  status: 'loading' | 'ready' | 'offline' | 'removed' | 'error';
  error: string | null;
  live: boolean;
  /** Other active members; null until known (no chip at 0, 17be g) */
  others: number | null;
  /** My role; the owner may delete anyone's message (17bf g) */
  role: SyncRole | null;
  /** Oldest first; deleted ones stay with deletedAt set */
  messages: ChatMessage[];
  outbox: ChatOutgoing[];
  rev: number;
  lastRead: number;
  unread: number;
  hasOlder: boolean;
}

/** The project the chat window is for (the main window's open synced project) */
interface ChatWindowContext {
  projectId: string;
  name: string;
  restServer: string;
}

/** A linked item as the main window's copy has it; name null = not in this copy */
interface ResolvedChatRef {
  type: 'spot' | 'micrograph';
  id: string;
  name: string | null;
}

type ChatEvent =
  | { projectId: string; type: 'state'; state: ChatState }
  | { projectId: string; type: 'incoming'; messages: ChatMessage[] }
  | { projectId: string; type: 'closed' };

/** A person as the sync API names them */
interface SyncUser {
  pkey: number;
  name: string;
  email?: string;
}

type SyncRole = 'owner' | 'editor' | 'contributor' | 'viewer';

/** One row of a project's member list (Phase 2) */
interface SyncMember {
  user: SyncUser;
  role: SyncRole;
  state: 'active' | 'invited' | 'declined';
  invitedBy: SyncUser | null;
  invitedAt: string | null;
  respondedAt: string | null;
}

/** modifiedTimestamp of the project and of each dataset as a save wrote them */
interface SavedStamps {
  project: string | null;
  datasets: Record<string, string>;
}

/** One row of the activity panel's list (server brief history, 17v) */
interface SyncHistoryRow {
  seq: number;
  pushId: string | null;
  type: string;
  id: string;
  op: 'create' | 'update' | 'delete' | 'restore' | 'import' | 'replace_project';
  /** The entity's name from its body (null: none) */
  name: string | null;
  parentType: string | null;
  parentId: string | null;
  /** A move: the old parent's id */
  movedFrom: string | null;
  /** Fields an update changed (bookkeeping left out); null for other ops */
  changedPaths: string[] | null;
  user: SyncUser;
  /** An accepted parked change: whose change it was (17y) */
  onBehalfOf: SyncUser | null;
  at: string;
  /** My own change from this computer */
  here: boolean;
  /** Not in this copy yet */
  pending: boolean;
}

/** One change in a parked push, as the member's app sent it */
interface SyncParkedChange {
  op: 'create' | 'update' | 'delete' | 'restore';
  type: string;
  id: string;
  parentType?: string | null;
  parentId?: string | null;
  body?: Record<string, unknown>;
  childOrder?: Record<string, string[]>;
  /** Changed fields by dotted path (null removes) */
  fields?: Record<string, unknown>;
  baseVersion?: number;
}

/** Changes waiting for the owner's review (17o): a removed member's push, or what a new role refused */
interface SyncParkedPush {
  id: number;
  user: SyncUser;
  parkedAt: string;
  reason: 'removed' | 'role_changed';
  role: SyncRole | null;
  changes: SyncParkedChange[];
  /** Items decided so far ('type:id' => decision) */
  decided: Record<string, 'accepted' | 'discarded'>;
}

/** An invitation waiting for me (17f) */
interface SyncInvitation {
  pid: number;
  straboId: string;
  name: string;
  role: SyncRole;
  invitedBy: SyncUser | null;
  owner: SyncUser | null;
  invitedAt: string | null;
}

/**
 * A refused member change: kind is the server's reason (no_account,
 * already_member, invitee_has_copy, not_ready, forbidden, ...) or a
 * connection kind; message is ready to show.
 */
type SyncMemberFailure = { ok: false; kind: SyncFailureKind | string; message: string };

type SyncPushResult =
  | {
    ok: true; pushed: number; filesUploaded: number; notAccepted: number; conflicts: number; restored: number; ready: boolean;
    /** Images or thumbnails the server has but this folder lost: queued for download (never unref'd) */
    refetch?: number;
  }
  | { ok: false; kind: SyncFailureKind; message: string; removal?: SyncRemoval };

type SyncStatusResult =
  | { synced: false; error?: string }
  | {
    synced: true;
    mode: SyncMode;
    /** uploading until the first upload finished */
    phase: 'uploading' | 'ready';
    server: string;
    email: string;
    pkey: string;
    pid: number;
    /** Entity changes not yet on the server; null if they could not be counted */
    pending: number | null;
    /** Changes the server refused */
    refused: number;
    /** Entities with unresolved field conflicts */
    conflicts: number;
    /** Delete-vs-edit questions waiting */
    questions: number;
    /** Files a pull brought that are not downloaded yet */
    downloads: number;
  };

type SyncPullResult =
  | {
    ok: true;
    pullId: string;
    /** Entity changes in the app's form (electron/shared/entityModel.mjs EntityChange) */
    changes: import('../electron/shared/entityModel.mjs').EntityChange[];
    summary: { received: number; applied: number; conflicts: number; questions: number; pointCounts: number };
  }
  | { ok: false; kind: SyncFailureKind; message: string; removal?: SyncRemoval };

/** How the decisions dialog names an entity (electron/sync/decisions.js describe) */
interface SyncItemRef {
  key: string;
  type: string;
  name: string;
  /** Containing entity (null for top-level ones) */
  parentType: string | null;
  parentName: string;
}

/** A spot's shape as stored (legacy body fields) */
interface SyncShapeSide {
  geometryType?: string | null;
  points?: Array<{ X?: number | null; Y?: number | null }> | null;
  geometry?: { type?: string; coordinates?: unknown } | null;
}

/** A micrograph's placement on its parent as stored (legacy body fields) */
interface SyncPlacementSide {
  placementType?: string | null;
  offsetInParent?: { X?: number | null; Y?: number | null } | null;
  pointInParent?: { X?: number | null; Y?: number | null } | null;
  xOffset?: number | null;
  yOffset?: number | null;
  rotation?: number | null;
  affineMatrix?: number[] | null;
  width?: number | null;
  height?: number | null;
  scalePixelsPerCentimeter?: number | null;
}

/**
 * Fields of a conflict shown as one picture with one pick (electron/sync/
 * decisions.js geometryPreview): a spot's shape over its micrograph, or a
 * micrograph's placement over its parent. Yours = the local copy, theirs =
 * the server's.
 */
type SyncGeometryPreview =
  | { group: 'shape'; fieldIds: string[]; micrographId: string; mine: SyncShapeSide; theirs: SyncShapeSide }
  | {
    group: 'placement';
    fieldIds: string[];
    /** The parent micrograph the placement is drawn on, and its px/cm */
    micrographId: string;
    parentScalePixelsPerCentimeter: number | null;
    mine: SyncPlacementSide;
    theirs: SyncPlacementSide;
  };

/** Who made a change on the server (electron/sync/changeAuthors.js) */
interface SyncAuthor {
  /** Full name from the account; '' when the server has none */
  name: string;
  /** This account: the change came from another computer of mine, unless here */
  me: boolean;
  /** This account AND this very copy pushed it (its record of the server was behind) */
  here?: boolean;
  /** When the server took it (ISO) */
  at: string | null;
}

interface SyncConflictItem extends SyncItemRef {
  preview?: SyncGeometryPreview;
  fields: Array<{
    /** JSON of path; the key of a choice */
    id: string;
    /** Body path; '[<id>]' items of id-keyed lists; ['@parent'] the parent */
    path: string[];
    /** Values now (theirs = the server's); a parent is { parentType, parentId, name } */
    mine: unknown;
    theirs: unknown;
    /** Who changed theirs last; absent for conflicts stored before 2.0.55 */
    by?: SyncAuthor;
  }>;
}

interface SyncQuestionItem extends SyncItemRef {
  kind: 'theirs_deleted' | 'mine_deleted';
  /** What is beneath it, by entity type */
  contains: Record<string, number>;
  localChanges: number;
  theirChanges: number;
  /** theirs_deleted: who deleted it; mine_deleted: who changed things in it, newest first */
  by: SyncAuthor[];
}

interface SyncRefusedItem extends SyncItemRef {
  op: string;
  status: string;
  reason: string;
  message: string;
  /** My role changed: the server sent it to the project owner for review (17k) */
  parked?: boolean;
}

type SyncDecisionsResult =
  | { ok: true; conflicts: SyncConflictItem[]; questions: SyncQuestionItem[]; refused: SyncRefusedItem[] }
  | { ok: false; kind: SyncFailureKind; message: string };

type SyncDecision =
  | { kind: 'conflict'; key: string; choices: Record<string, 'mine' | 'theirs'> }
  | { kind: 'question'; key: string; answer: 'restore' | 'delete' | 'keep_deleted' | 'bring_back' }
  | { kind: 'refused'; key: string; answer: 'discard' };

type SyncDecideResult =
  | {
    ok: true;
    decisionId: string;
    changes: import('../electron/shared/entityModel.mjs').EntityChange[];
    /** Taking theirs in a conflict is an ordinary edit (undo); other answers are not */
    undoable: boolean;
  }
  | { ok: false; kind: SyncFailureKind; message: string };

interface SyncProgress {
  projectId: string;
  phase: 'images' | 'push' | 'tiles' | 'files' | 'pull' | 'download' | 'compare';
  item?: string;
  count?: number;
  /** download phase: the file being downloaded (1-based) out of total */
  done?: number;
  total?: number;
  /** images phase: bytes of originals uploaded so far, out of bytesTotal (this push) */
  bytesDone?: number;
  bytesTotal?: number;
}

// Electron API declarations
interface Window {
  api?: {
    version: string;
    /** An end-to-end test run (development only; src/services/e2eMode.ts) */
    e2e: { server: string; pollMs?: number; timers?: 'real' | 'legacy'; grainCpu?: boolean; grainBadGpu?: boolean } | null;

    // Session state persistence (replaces localStorage for packaged builds)
    session: {
      getItem: () => Promise<string | null>;
      setItem: (value: string) => Promise<void>;
      clear: () => Promise<void>;
    };

    // Project validation
    validateProjectExists: (projectId: string) => Promise<{ exists: boolean; reason?: string }>;

    onNewProject: (callback: () => void) => Unsubscribe;
    onOpenProject: (callback: () => void) => Unsubscribe;
    onEditProject: (callback: () => void) => Unsubscribe;
    onClearAllSpots: (callback: () => void) => Unsubscribe;
    onQuickEditSpots: (callback: () => void) => Unsubscribe;
    onBatchEditSpots: (callback: () => void) => Unsubscribe;
    onQuickApplyPresets: (callback: () => void) => Unsubscribe;
    onMergeSpots: (callback: () => void) => Unsubscribe;
    onSplitSpot: (callback: () => void) => Unsubscribe;
    onShowProjectDebug: (callback: () => void) => Unsubscribe;
    onShowSerializedJson: (callback: () => void) => Unsubscribe;
    getSerializedProjectJson: (projectData: unknown) => Promise<string>;
    onPreferences: (callback: () => void) => Unsubscribe;
    onTestOrientationStep: (callback: () => void) => Unsubscribe;
    onTestScaleBarStep: (callback: () => void) => Unsubscribe;
    onClearProject: (callback: () => void) => Unsubscribe;
    onQuickLoadImage: (callback: () => void) => Unsubscribe;
    onLoadSampleProject: (callback: () => void) => Unsubscribe;
    onResetEverything: (callback: () => void) => Unsubscribe;
    onRebuildAllThumbnails: (callback: () => void) => Unsubscribe;
    onUndo: (callback: () => void) => Unsubscribe;
    onRedo: (callback: () => void) => Unsubscribe;
    openTiffDialog: () => Promise<string | null>;
    openMultipleTiffDialog: () => Promise<string[]>;
    openFileDialog: () => Promise<string | null>;
    openFilesDialog: () => Promise<string[]>;
    saveTextFile: (content: string, defaultName: string, extension: string) => Promise<{ success: boolean; canceled?: boolean; filePath?: string }>;
    openTextFile: (title: string, extension: string) => Promise<{ success: boolean; canceled?: boolean; filePath?: string; content?: string; error?: string }>;
    /** Custom User Data files (electron/customUserDataFiles.js) */
    customUserData: {
      save: (
        table: { headers: string[]; rows: string[][]; lockedCount: number; instructions: string[] },
        defaultName: string,
        format: 'xlsx' | 'csv'
      ) => Promise<{ success: boolean; canceled?: boolean; filePath?: string; error?: string }>;
      open: () => Promise<{
        success: boolean;
        canceled?: boolean;
        filePath?: string;
        fileName?: string;
        headers?: string[];
        rows?: string[][];
        error?: string;
      }>;
    };
    openExternalLink: (url: string) => Promise<{ success: boolean }>;
    openFilePath: (filePath: string) => Promise<{ success: boolean; error?: string }>;
    loadTiffImage: (filePath: string) => Promise<{
      width: number;
      height: number;
      data: string;
      filePath: string;
      filename: string;
    }>;
    loadImagePreview: (filePath: string, size?: 'thumbnail' | 'medium' | 'full') => Promise<string>;
    setWindowTitle: (title: string) => void;
    notifyProjectChanged: (projectId: string | null) => void;
    onThemeChange: (callback: (theme: 'dark' | 'light' | 'system') => void) => Unsubscribe;
    notifyThemeChanged: (theme: 'dark' | 'light' | 'system') => void;
    notifyViewPrefsChanged: (prefs: Partial<{
      showRulers: boolean;
      spotLabelMode: 'original' | 'mineralogy' | 'none';
      showOverlayOutlines: boolean;
      showRecursiveSpots: boolean;
      showParentSpots: boolean;
      spotColorMode: 'spot-color' | 'mineral-color';
    }>) => void;
    onToggleRulers: (callback: (checked: boolean) => void) => Unsubscribe;
    onSpotLabelMode: (callback: (mode: 'original' | 'mineralogy' | 'none') => void) => Unsubscribe;
    onToggleOverlayOutlines: (callback: (checked: boolean) => void) => Unsubscribe;
    onToggleRecursiveSpots: (callback: (checked: boolean) => void) => Unsubscribe;
    onToggleParentSpots: (callback: (checked: boolean) => void) => Unsubscribe;
    onToggleArchivedSpots: (callback: (checked: boolean) => void) => Unsubscribe;
    onMicrographVisibility: (callback: () => void) => Unsubscribe;
    onFilterSpots: (callback: () => void) => Unsubscribe;
    onShowPointCountStatistics: (callback: () => void) => Unsubscribe;
    onToggleQuickClassify: (callback: () => void) => Unsubscribe;

    // Tile-based image loading
    loadImageWithTiles: (imagePath: string) => Promise<{
      hash: string;
      metadata: TileMetadata;
      fromCache: boolean;
    }>;
    loadThumbnail: (imageHash: string) => Promise<string>;
    loadMedium: (imageHash: string) => Promise<string>;
    loadOpencvScript: () => Promise<string>;
    loadTile: (imageHash: string, tileX: number, tileY: number) => Promise<string>;
    loadTilesBatch: (imageHash: string, tiles: TileCoordinate[]) => Promise<TileData[]>;
    getCacheStats: () => Promise<CacheStats>;
    clearImageCache: (imageHash: string) => Promise<{ success: boolean }>;
    clearAllCaches: () => Promise<{ success: boolean }>;
    releaseMemory: () => Promise<{ success: boolean; error?: string }>;
    checkImageCache: (imagePath: string) => Promise<{
      cached: boolean;
      hash: string | null;
      metadata: TileMetadata | null;
    }>;

    // Tile queue and project preparation
    prepareProjectImages: (images: Array<{ imagePath: string; imageName: string }>) => Promise<{
      prepared: number;
      cached: number;
      total: number;
    }>;
    getTileQueueStatus: () => Promise<{
      queueLength: number;
      isProcessing: boolean;
      currentRequest: { type: string; imageName?: string } | null;
      stats: {
        totalImages: number;
        completedImages: number;
        currentImageName: string;
        isPreparationPhase: boolean;
      };
    }>;
    boostTileQueuePriority: (imageHash: string) => Promise<{ success: boolean }>;
    cancelTileQueueForImage: (imageHash: string) => Promise<{ success: boolean }>;
    onTileQueueProgress: (callback: (progress: {
      totalImages: number;
      completedImages: number;
      currentImageName: string;
      isPreparationPhase: boolean;
    }) => void) => Unsubscribe;
    onTileQueuePreparationStart: (callback: (data: { total: number }) => void) => Unsubscribe;
    onTileQueuePreparationComplete: (callback: (data: {
      prepared: number;
      cached: number;
      total: number;
    }) => void) => Unsubscribe;
    onTileQueueTileProgress: (callback: (data: {
      imageName: string;
      currentTile: number;
      totalTiles: number;
    }) => void) => Unsubscribe;

    // Affine tile operations (3-point registration placement)
    generateAffineTiles: (
      imagePath: string,
      imageHash: string,
      affineMatrix: [number, number, number, number, number, number]
    ) => Promise<AffineTileGenerationResult>;
    ensureAffineTiles: (
      imagePath: string,
      imageHash: string,
      affineMatrix: [number, number, number, number, number, number]
    ) => Promise<{ success: boolean; regenerated?: boolean; error?: string }>;
    loadAffineTile: (imageHash: string, tileX: number, tileY: number) => Promise<string | null>;
    loadAffineTilesBatch: (imageHash: string, tiles: TileCoordinate[]) => Promise<TileData[]>;
    loadAffineThumbnail: (imageHash: string) => Promise<string>;
    loadAffineMedium: (imageHash: string) => Promise<string>;
    loadAffineMetadata: (imageHash: string) => Promise<AffineTileMetadata | null>;
    hasAffineTiles: (imageHash: string) => Promise<boolean>;
    deleteAffineTiles: (imageHash: string) => Promise<{ success: boolean; error?: string }>;
    onAffineProgress: (callback: (progress: number) => void) => AffineProgressSubscription;

    // Project folder structure
    getProjectDataPath: () => Promise<string>;
    ensureProjectDataDir: () => Promise<string>;
    createProjectFolders: (projectId: string) => Promise<{
      projectPath: string;
      associatedFiles: string;
      compositeImages: string;
      compositeThumbnails: string;
      images: string;
      uiImages: string;
      webImages: string;
      webThumbnails: string;
    }>;
    projectFolderExists: (projectId: string) => Promise<boolean>;
    getProjectFolderPaths: (projectId: string) => Promise<{
      projectPath: string;
      associatedFiles: string;
      compositeImages: string;
      compositeThumbnails: string;
      images: string;
      uiImages: string;
      webImages: string;
      webThumbnails: string;
      projectJson: string;
    }>;
    listProjectFolders: () => Promise<string[]>;
    deleteProjectFolder: (projectId: string) => Promise<{ success: boolean }>;
    copyToAssociatedFiles: (sourcePath: string, projectId: string, fileName: string) => Promise<{
      destinationPath: string;
      fileName: string;
      renamed: boolean;
      reused: boolean;
      success: boolean;
    }>;
    cleanupOrphanedAssociatedFiles: (projectId: string, projectData: unknown) => Promise<{
      success: boolean;
      deletedCount: number;
    }>;

    // Image validation and conversion
    validateImageFiles: (filePaths: string[]) => Promise<Array<{ valid: boolean; format?: string; error?: string }>>;
    convertToScratchJPEG: (sourcePath: string) => Promise<{
      identifier: string;
      scratchPath: string;
      originalWidth: number;
      originalHeight: number;
      originalFormat: string;
      jpegWidth: number;
      jpegHeight: number;
      jpegSize: number;
    }>;
    moveFromScratch: (identifier: string, projectId: string, micrographId: string) => Promise<{
      success: boolean;
      destination: string;
    }>;
    deleteScratchImage: (identifier: string) => Promise<{ success: boolean }>;
    resizeScratchImage: (identifier: string, targetWidth: number, targetHeight: number) => Promise<{
      success: boolean;
      width: number;
      height: number;
    }>;
    onConversionProgress: (callback: (progress: { stage: string; percent: number }) => void) => void;
    convertAndSaveMicrographImage: (sourcePath: string, projectId: string, micrographId: string) => Promise<{
      success: boolean;
      originalWidth: number;
      originalHeight: number;
      originalFormat: string;
      outputWidth: number;
      outputHeight: number;
      outputSize: number;
      outputPath: string;
    }>;
    generateImageVariants: (sourcePath: string, projectId: string, micrographId: string) => Promise<{
      success: boolean;
      variants: Record<string, {
        path: string;
        width: number;
        height: number;
        size: number;
      }>;
    }>;
    getImageDimensions: (imagePath: string) => Promise<{
      width: number;
      height: number;
      format: string;
    }>;
    readGrayRegion: (
      imagePath: string,
      rect: { x: number; y: number; width: number; height: number },
      maxSide: number,
    ) => Promise<{ data: Uint8Array; width: number; height: number }>;
    isValidImage: (filePath: string) => Promise<boolean>;
    rotateImage: (imagePath: string, degrees: number, flip?: boolean) => Promise<{
      success: boolean;
      hash: string;
      width: number;
      height: number;
    }>;

    // Composite thumbnail generation
    // waitingFor: a synced copy's micrographs whose image has not arrived yet (nothing written)
    generateCompositeThumbnail: (projectId: string, micrographId: string, projectData: any) => Promise<
      | { success: true; changed: boolean; thumbnailPath: string; width: number; height: number }
      | { success: false; waitingFor: string[] }
    >;
    getCompositeThumbnailPath: (projectId: string, micrographId: string) => Promise<string>;
    loadCompositeThumbnail: (projectId: string, micrographId: string) => Promise<string | null>;
    rebuildAllThumbnails: (projectId: string, projectData: any) => Promise<{
      success: boolean;
      results: {
        total: number;
        succeeded: number;
        failed: number;
        errors: Array<{ micrographId: string; error: string }>;
      };
    }>;

    // Project serialization
    saveProjectJson: (project: any, projectId: string) => Promise<{
      success: boolean;
      path: string;
      /** The times the save gave the project and its datasets */
      stamps?: SavedStamps;
    }>;
    /** After each save: the stamped times, for the store to take back */
    onProjectStamped: (callback: (projectId: string, stamps: SavedStamps) => void) => Unsubscribe;
    loadProjectJson: (projectId: string) => Promise<any>;

    // Debug utilities
    resetEverything: () => Promise<{
      success: boolean;
      project: any;
      message: string;
    }>;
    getMemoryInfo: () => Promise<{
      main: {
        heapUsed: number;
        heapTotal: number;
        external: number;
        rss: number;
      };
      timestamp: number;
    }>;

    // Grain Size chart download (PNG data URL or SVG text; shows a save dialog)
    saveGrainChart: (data: string, format: 'png' | 'svg', defaultName: string) => Promise<{
      success: boolean;
      canceled?: boolean;
      filePath?: string;
    }>;

    // Grain Size Analysis PDF (one analysis; shows a save dialog), electron/grainAnalysisPdf.js
    exportGrainAnalysisPdf: (content: import('./services/grainAnalysisPdf').GrainAnalysisPdfContent, defaultName: string) => Promise<{
      success: boolean;
      canceled?: boolean;
      filePath?: string;
    }>;

    // PDF export
    exportDetailedNotesToPDF: (projectData: any, micrographId?: string, spotId?: string) => Promise<{
      success: boolean;
      canceled?: boolean;
      filePath?: string;
    }>;

    // Export one micrograph as an image file (JPEG / PNG / SVG); shows a save dialog
    exportMicrographImage: (
      projectId: string,
      micrographId: string,
      projectData: any,
      options: import('./types/image-export-types').ImageExportOptions
    ) => Promise<import('./types/image-export-types').ImageExportResult>;

    // Export micrographs (all, or options.micrographIds) to a ZIP of images
    exportImages: (
      projectId: string,
      projectData: any,
      options: import('./types/image-export-types').BatchImageExportRequest
    ) => Promise<import('./types/image-export-types').ImageExportResult>;
    onExportImagesProgress: (
      callback: (progress: import('./types/image-export-types').ImageExportProgress) => void
    ) => void;
    removeExportImagesProgressListener: () => void;

    // Menu event: File > Export Images...
    onExportImages: (callback: () => void) => Unsubscribe;

    // Debug menu: snap viewer to exact zoom (tile-seam diagnostics)
    onSetExactZoom: (callback: (value: number) => void) => Unsubscribe;

    // Rebuild the tile cache for every micrograph in the project
    rebuildProjectTiles: (projectId: string, projectData: any) => Promise<{
      success: boolean;
      total?: number;
      skipped?: number;
      succeeded?: number;
      errors?: Array<{ micrographName: string; error: string }>;
      error?: string;
    }>;
    onRebuildTilesProgress: (callback: (progress: {
      current: number;
      total: number;
      micrographName: string;
      phase: 'regular' | 'affine';
      tilesGenerated: number;
      totalTiles: number;
      status: 'processing' | 'error';
      error?: string;
    }) => void) => void;
    removeRebuildTilesProgressListener: () => void;
    onRebuildTileCache: (callback: () => void) => Unsubscribe;

    // Export project as JSON
    exportProjectJson: (projectData: any) => Promise<{
      success: boolean;
      canceled?: boolean;
      filePath?: string;
    }>;
    onExportProjectJson: (callback: () => void) => Unsubscribe;

    // Export project as PDF
    exportProjectPdf: (projectId: string, projectData: any) => Promise<{
      success: boolean;
      canceled?: boolean;
      filePath?: string;
    }>;
    onExportProjectPdf: (callback: () => void) => Unsubscribe;
    onExportPdfProgress: (callback: (progress: {
      phase: string;
      current: number;
      total: number;
      itemName: string;
      percentage: number;
      error?: string;
    }) => void) => void;
    removeExportPdfProgressListener: () => void;

    // Authentication
    auth: {
      login: (email: string, password: string, restServer: string) => Promise<{
        success: boolean;
        user?: { pkey: string; email: string; name: string };
        error?: string;
      }>;
      logout: (restServer: string) => Promise<{ success: boolean }>;
      refresh: (restServer: string) => Promise<{
        success: boolean;
        /** The server rejected the refresh token (401); tokens were cleared */
        sessionExpired?: boolean;
        /** Network error or 5xx after retries; tokens were kept */
        unreachable?: boolean;
        /** With unreachable: the last attempt had no connection (not a server error) */
        offline?: boolean;
        error?: string;
      }>;
      check: (restServer: string) => Promise<{
        isLoggedIn: boolean;
        user?: { pkey: string; email: string; name: string } | null;
        needsRefresh?: boolean;
      }>;
      getToken: () => Promise<{
        token: string | null;
        user?: { pkey: string; email: string; name: string };
        expired?: boolean;
      }>;
      checkStorage: () => Promise<{
        available: boolean;
        backend: string;
      }>;
      /** restServer: the configured server, so main knows whose copies to list (16d) */
      notifyStateChanged: (isLoggedIn: boolean, restServer: string) => void;
      /** The server refused the refresh token and main cleared the login (no logout by the user) */
      onSessionEnded: (callback: (info: { email: string | null }) => void) => Unsubscribe;
    };

    // Auth menu events
    onLoginRequest: (callback: () => void) => Unsubscribe;
    onLogoutRequest: (callback: () => void) => Unsubscribe;

    // Help menu events
    onShowAbout: (callback: () => void) => Unsubscribe;
    onShowLogs: (callback: () => void) => Unsubscribe;
    onSendErrorReport: (callback: () => void) => Unsubscribe;
    onCheckForUpdates: (callback: () => void) => Unsubscribe;

    // Log service (persistent logging to file)
    logs: {
      read: () => Promise<string>;
      getPath: () => Promise<string>;
      write: (level: string, message: string, source?: string) => Promise<{ success: boolean }>;
    };

    // Send error report to server (email is optional; a logged-in account email is used when blank)
    sendErrorReport: (notes: string, email?: string) => Promise<{ success: boolean; error?: string; sessionExpired?: boolean }>;

    // Auto-updater
    autoUpdater: {
      checkForUpdates: () => Promise<any>;
      downloadUpdate: () => Promise<void>;
      installUpdate: () => void;
      getState: () => Promise<{
        updateAvailable: {
          version: string;
          releaseDate?: string;
          releaseNotes?: string;
        } | null;
        downloadProgress: {
          percent: number;
          bytesPerSecond: number;
          transferred: number;
          total: number;
        } | null;
        updateDownloaded: boolean;
      }>;
      onUpdateStatus: (callback: (data: {
        status: 'checking' | 'available' | 'not-available' | 'unsupported-os' | 'downloading' | 'downloaded' | 'error';
        version?: string;
        releaseDate?: string;
        releaseNotes?: string;
        /** For 'unsupported-os': the OS the newer version needs, e.g. "macOS 13 (Ventura)" */
        requiredOs?: string;
        percent?: number;
        bytesPerSecond?: number;
        transferred?: number;
        total?: number;
        message?: string;
      }) => void) => Unsubscribe;
    };

    // Save/Export menu events
    onSaveProject: (callback: () => void) => Unsubscribe;
    onExportSmz: (callback: () => void) => Unsubscribe;

    // Export as .smz
    /** Micrographs without an image file in the project folder (Export as .smz warns first) */
    missingImages: (projectId: string, micrographs: Array<{ id: string; name: string }>) => Promise<Array<{ id: string; name: string }>>;
    exportSmz: (projectId: string, projectData: any) => Promise<{
      success: boolean;
      canceled?: boolean;
      filePath?: string;
      error?: string;
    }>;
    onExportSmzProgress: (callback: (progress: {
      phase: string;
      current: number;
      total: number;
      itemName: string;
      percentage: number;
      error?: string;
    }) => void) => void;
    removeExportSmzProgressListener: () => void;

    // Push to Server
    onPushToServer: (callback: () => void) => Unsubscribe;
    onCollaborate: (callback: () => void) => Unsubscribe;
    /** View > Activity (synced projects) */
    onActivity: (callback: () => void) => Unsubscribe;
    // Open Remote Project
    onOpenRemoteProject: (callback: () => void) => Unsubscribe;
    server: {
      cleanupDownload: (zipPath: string) => Promise<{
        success: boolean;
      }>;
      onDownloadProgress: (callback: (progress: {
        phase: string;
        percentage: number;
        message: string;
        bytesDownloaded?: number;
        bytesTotal?: number;
      }) => void) => Unsubscribe;
      // Shared project download (Open Shared Project)
      downloadSharedProject: (shareCode: string) => Promise<{
        success: boolean;
        zipPath?: string;
        error?: string;
        sessionExpired?: boolean;
      }>;
    };

    // Open Shared Project
    onOpenSharedProject: (callback: () => void) => Unsubscribe;

    // App lifecycle
    onBeforeClose: (callback: () => void) => Unsubscribe;
    signalCloseReady: () => void;

    // Recent Projects
    onSwitchProject: (callback: (event: any, projectId: string) => void) => Unsubscribe;
    projects: {
      // Rebuild the index from disk (called on app startup)
      rebuildIndex: () => Promise<{ projects: ProjectIndexEntry[] }>;
      // Get recent projects (default limit 10)
      getRecent: (limit?: number) => Promise<ProjectIndexEntry[]>;
      // Get all projects
      getAll: () => Promise<ProjectIndexEntry[]>;
      // Update lastOpened timestamp (called on open/save)
      updateOpened: (projectId: string, projectName: string) => Promise<void>;
      // Remove project from index (called on delete)
      remove: (projectId: string) => Promise<void>;
      // Load a project by ID
      load: (projectId: string) => Promise<{
        success: boolean;
        project?: any;
        error?: string;
        /** The copy belongs to another account and was not opened (16at) */
        belongsTo?: CopyOwner;
      }>;
      /**
       * Whose copy the open project is (16ax), or with forOpen the copy opening it
       * would use (16at): owner null when this login may use it
       */
      copyOwner: (projectId: string, forOpen?: boolean) => Promise<{ owner: CopyOwner | null; ownCopy: boolean }>;
      /** Main recorded a login state change */
      onAccountsChanged: (callback: () => void) => Unsubscribe;
      // Refresh the Recent Projects menu
      refreshMenu: () => Promise<void>;
      // Close (delete) a project completely - removes from disk, index, and version history
      close: (projectId: string) => Promise<{
        success: boolean;
        error?: string;
      }>;
    };

    // Close Project menu event
    onCloseProject: (callback: () => void) => Unsubscribe;

    // Version History
    onViewVersionHistory: (callback: () => void) => Unsubscribe;

    // SMZ Import (Open .smz files)
    smzImport: {
      // Open file selection dialog for .smz files
      selectFile: () => Promise<{
        cancelled: boolean;
        filePath?: string;
      }>;
      // Inspect an .smz file (get project info without importing)
      /** shareCode: Open Shared Project (projectId = the copy that code would replace) */
      inspect: (smzPath: string, options?: { shareCode?: string }) => Promise<SmzInspectResult>;
      // Import an .smz file (DESTRUCTIVE - replaces a local-only project with the same id;
      // asCopy: under a new id, next to my synced copy)
      import: (smzPath: string, options?: { asCopy?: boolean; shareCode?: string }) => Promise<{
        success: boolean;
        projectId?: string;
        projectData?: any;
        /** Images of this computer's copy kept because the file had none for them */
        keptImages?: number;
        error?: string;
      }>;
      // Progress updates during import
      onImportProgress: (callback: (progress: {
        phase: string;
        percentage: number;
        detail: string;
      }) => void) => Unsubscribe;
    };

    // File association - open .smz from double-click or command line
    onOpenSmzFile: (callback: (filePath: string) => void) => Unsubscribe;

    // Deep link (strabomicro:// protocol) - "Open in StraboMicro" web links
    deepLink: {
      // Resolve project name and download size for a pkey (HEAD request)
      inspect: (pkey: string) => Promise<{
        success: boolean;
        found?: boolean;
        name?: string;
        bytes?: number;
        bytesFormatted?: string;
        error?: string;
      }>;
      // Download the project .smz to a temp file
      download: (pkey: string) => Promise<{
        success: boolean;
        zipPath?: string;
        error?: string;
      }>;
      // Progress updates during the deep link download
      onDownloadProgress: (callback: (progress: {
        phase: string;
        percentage: number;
        message: string;
        bytesDownloaded?: number;
        bytesTotal?: number;
      }) => void) => Unsubscribe;
      // A validated strabomicro://open?p=<pkey> link arrived from the OS
      onOpenProject: (callback: (pkey: string) => void) => Unsubscribe;
    };

    // Debug menu events (only used in development)
    onDebugTriggerTestError: (callback: () => void) => Unsubscribe;
    onDebugImportSmzCopy: (callback: () => void) => Unsubscribe;
    onDebugGenerateTestSpots: (callback: () => void) => Unsubscribe;
    onDebugClearAllSpots: (callback: () => void) => Unsubscribe;
    onDebugToggleMemoryMonitor: (callback: () => void) => Unsubscribe;
    /** Temporary sync triggers in the Debug menu (until the sync UI exists) */
    onDebugSync: (callback: (action: SyncDebugAction, arg?: string) => void) => Unsubscribe;

    // Sync of synced projects (electron/sync/syncService.js)
    sync: {
      /** Pass the current project to count changes not saved yet */
      status: (projectId: string, project?: unknown) => Promise<SyncStatusResult>;
      /** Moves the project folder: the project must not be loaded */
      turnOn: (projectId: string, restServer: string, mode: SyncMode) => Promise<SyncCallResult & { folder?: string; pid?: number }>;
      /** Pushes the saved project.json (save first) */
      push: (projectId: string, restServer: string) => Promise<SyncPushResult>;
      setMode: (projectId: string, mode: SyncMode) => Promise<SyncCallResult>;
      /** Turn-on dialog: upload size; logged in: can the server sync, is the project on it already */
      preflight: (projectId: string, restServer: string) => Promise<SyncPreflightResult>;
      /** Changes waiting on the server for this copy (others: per person other than me) */
      activity: (projectId: string, restServer: string, presence?: 'active' | 'away') => Promise<
        | { ok: true; incoming: number; others: Array<{ name: string; count: number }>; role: SyncRole | null; parkedCount: number }
        | { ok: false; kind: SyncFailureKind; message: string; removal?: SyncRemoval }>;
      /** The server project with this local-only project's id (row null if none) and the one-time prompt's answer */
      serverProject: (projectId: string, restServer: string) => Promise<
        | { ok: true; row: SyncServerProject | null; answer: 'automatic' | 'manual' | 'local' | null }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** My server projects for Open Remote Project, each with what this computer has */
      serverProjects: (restServer: string) => Promise<
        | { ok: true; projects: Array<SyncServerProject & { here: 'synced' | 'local' | null }> }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** The intro (16aq): shown yet, and the background uploads (16ay) */
      introStatus: () => Promise<SyncIntroStatus>;
      /** Local-only projects not on the server, with upload sizes (fails: wait, do not mark shown) */
      introCandidates: (restServer: string) => Promise<
        | { ok: true; projects: Array<{ id: string; name: string; bytes: number | null }> }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      introShown: () => Promise<void>;
      /** Queue the first uploads of these closed projects */
      introEnqueue: (projectIds: string[], mode: SyncMode, restServer: string) => Promise<SyncCallResult>;
      onIntroStatus: (callback: (status: SyncIntroStatus) => void) => Unsubscribe;
      promptAnswer: (projectId: string, answer: 'automatic' | 'manual' | 'local') => Promise<SyncCallResult>;
      /** The local-only copy vs the converted server project (progress: phase 'compare', bytes) */
      compare: (projectId: string, restServer: string, pid: number) => Promise<
        | { ok: true; identical: boolean; total: number; byType: Record<string, number>; localChanged: string | null; serverChanged: string | null }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** Link the local-only copy (not loaded; the folder moves) */
      link: (projectId: string, restServer: string, pid: number, mode: SyncMode, use: 'mine' | 'theirs') => Promise<
        | { ok: true; folder: string; adopted: boolean }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** Open Remote Project for a project this computer has no copy of (progress projectId: remote:<pid>) */
      openRemote: (pid: number, restServer: string, mode: SyncMode) => Promise<
        | { ok: true; projectId: string; adopted: boolean; existing?: boolean; interrupted?: boolean; remaining?: number }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** Fetch and merge; apply result.changes to the store, save, then pullCommit */
      pull: (projectId: string, restServer: string) => Promise<SyncPullResult>;
      pullCommit: (projectId: string, pullId: string) => Promise<SyncCallResult & { downloads?: number }>;
      pullDiscard: (projectId: string, pullId: string) => Promise<{ ok: true }>;
      /** Make a synced copy of server project pid on this computer (then open it with projects.load) */
      clone: (pid: number, restServer: string, mode: SyncMode) => Promise<
        | { ok: true; projectId: string; downloaded: number }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** Fetch files a pull brought; ids of micrographs whose image or thumbnail arrived */
      download: (projectId: string, restServer: string) => Promise<
        | { ok: true; downloaded: number; images: string[]; thumbnails: string[] }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** My pkey, last known role (null if not known yet) and who created what ('type:id' => pkey; missing = created here) */
      permissions: (projectId: string) => Promise<
        | { ok: true; me: number; role: SyncRole | null; authors: Record<string, number> }
        | SyncMemberFailure>;
      /** Collaborators of the open synced project (Phase 2) */
      members: (projectId: string, restServer: string) => Promise<
        | { ok: true; pid: number; myRole: SyncRole; members: SyncMember[]; transferTo: SyncUser | null }
        | SyncMemberFailure>;
      /** Invite by email, change a role, or remove someone (owner) */
      changeMembers: (projectId: string, restServer: string, change:
        | { action: 'invite'; email: string; role: SyncRole }
        | { action: 'role'; pkey: number; role: SyncRole }
        | { action: 'remove'; pkey: number }) => Promise<
        | { ok: true; status?: string; emailed?: boolean; member?: { user: SyncUser; role: SyncRole; state: string } }
        | SyncMemberFailure>;
      /** Invitations waiting for the logged-in account */
      invites: (restServer: string) => Promise<
        | { ok: true; invitations: SyncInvitation[]; transfers: Array<{ pid: number; straboId: string; name: string; from: SyncUser | null }> }
        | SyncMemberFailure>;
      /** Accept (then download it with openRemote) or decline an invitation */
      answerInvite: (restServer: string, pid: number, accept: boolean) => Promise<
        | { ok: true; pid?: number; straboId?: string; name?: string; role?: SyncRole; status?: string }
        | SyncMemberFailure>;
      /** Leave the open synced project (17j): push first; afterwards keep a separate copy (separate) or delete it */
      leave: (projectId: string, restServer: string) => Promise<{ ok: true; status?: string } | SyncMemberFailure>;
      /** The owner deletes the open synced project from StraboSpot (17ac): kept 30 days, restorable on the website */
      deleteProject: (projectId: string, restServer: string) => Promise<{ ok: true; restorableUntil: string | null } | SyncMemberFailure>;
      /** The activity panel's list: newest first; before = seq of the last row shown (0 = newest) */
      history: (projectId: string, restServer: string, before?: number) => Promise<
        | { ok: true; changes: SyncHistoryRow[]; more: boolean; me: number }
        | { ok: false; kind: SyncFailureKind; message: string; removal?: SyncRemoval }>;
      /** Restore deleted items with what was deleted with them (17n); a pull brings them into this copy */
      restoreDeleted: (projectId: string, restServer: string, items: Array<{ type: string; id: string }>) => Promise<
        | { ok: true; results: Array<{ type: string; id: string; ok: boolean; status: string; reason: string }> }
        | { ok: false; kind: SyncFailureKind; message: string; removal?: SyncRemoval }>;
      /** Parked changes waiting for my review (owner, 17o) */
      parked: (projectId: string, restServer: string) => Promise<
        | { ok: true; parked: SyncParkedPush[] }
        | { ok: false; kind: SyncFailureKind | string; message: string; removal?: SyncRemoval }>;
      /** Record decisions on a parked push; accepted keys go up on behalf of memberPkey (17y) */
      reviewParked: (projectId: string, restServer: string, parkedId: number,
        decisions: Record<string, 'accepted' | 'discarded'>, memberPkey: number) => Promise<
        | { ok: true; status: string; left: number }
        | { ok: false; kind: SyncFailureKind | string; message: string; removal?: SyncRemoval }>;
      /** A synced copy that is not loaded becomes a separate local-only copy with a new id (open it with projects.load) */
      separate: (projectId: string) => Promise<
        | { ok: true; projectId: string; name: string }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** What waits for the user's decision */
      decisions: (projectId: string) => Promise<SyncDecisionsResult>;
      /** Work out one answer (save first); apply result.changes, save, then decideCommit */
      decide: (projectId: string, decision: SyncDecision) => Promise<SyncDecideResult>;
      decideCommit: (projectId: string, decisionId: string) => Promise<SyncCallResult & { downloads?: number }>;
      decideDiscard: (projectId: string, decisionId: string) => Promise<{ ok: true }>;
      /** Dev test tool (Debug > Sync Test): push changes as another computer; versions come from the server */
      testOther: (projectId: string, restServer: string, changes: Array<Record<string, unknown>>) => Promise<
        | { ok: true; results: Array<{ status: string; reason?: string }> }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      /** Dev test tool: the saved project vs the server */
      testCompare: (projectId: string, restServer: string) => Promise<
        | { ok: true; same: number; differences: string[]; held: number }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      onProgress: (callback: (progress: SyncProgress) => void) => Unsubscribe;
      /** A synced project changed on disk without a store change (point counts, thumbnails) */
      onLocalChange: (callback: (projectId: string) => void) => Unsubscribe;
      /** Tells main whether the open project is synced (File menu wording, spec v3 14t) */
      notifyMenuState: (synced: boolean) => void;
      /** Follow the open synced project on the live channel (again after a login change or reconnect) */
      liveFollow: (projectId: string, restServer: string) => Promise<
        | { ok: true; live: boolean }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      liveUnfollow: (projectId: string) => Promise<{ ok: true }>;
      /** My presence in the followed project (sent whenever it is followed) */
      livePresence: (projectId: string, presence: {
        state: 'here' | 'away';
        viewing: { type: string; id: string } | null;
        editing: { type: string; id: string } | null;
      }) => Promise<{ ok: true }>;
      onLive: (callback: (event: SyncLiveEvent) => void) => Unsubscribe;
    };

    /** The chat window (17bd, 17be; electron/chatWindow.js) */
    chatWindow: {
      /** Open it, or bring it to the front (the header chip) */
      open: () => Promise<{ ok: boolean; created?: boolean; message?: string }>;
      /** The main window's open synced project; null closes the chat window */
      setContext: (context: ChatWindowContext | null) => Promise<{ ok: true }>;
      context: () => Promise<ChatWindowContext | null>;
      onContext: (callback: (context: ChatWindowContext) => void) => Unsubscribe;
      pin: (on: boolean) => Promise<{ pinned: boolean }>;
      pinned: () => Promise<boolean>;
      hide: () => Promise<{ ok: true }>;
      /** Chat window: what is selected in the main window (link to selection), null if nothing */
      selection: () => Promise<ResolvedChatRef | null>;
      /** Chat window: names of linked items in the main window's copy */
      resolve: (refs: ChatRef[]) => Promise<ResolvedChatRef[] | null>;
      /** Chat window: select a linked item in the main window and bring it forward */
      selectRef: (ref: ChatRef) => Promise<{ ok: boolean }>;
      /** Main window: answer the chat window's questions */
      onRequest: (callback: (kind: 'selection' | 'resolve', payload: unknown) => unknown) => Unsubscribe;
      /** Main window: a link was clicked in the chat window */
      onSelectRef: (callback: (ref: ChatRef) => void) => Unsubscribe;
    };

    /** Chat of the open synced project (17bd-17bi); the main process keeps the state */
    chat: {
      open: (projectId: string, restServer: string) => Promise<
        | { ok: true; state: ChatState }
        | { ok: false; kind: SyncFailureKind; message: string }>;
      close: (projectId: string) => Promise<{ ok: true }>;
      state: (projectId: string) => Promise<ChatState | null>;
      send: (projectId: string, text: string, refs?: ChatRef[]) => Promise<
        { ok: true; clientMsgId: string } | { ok: false; message: string }>;
      retry: (projectId: string, clientMsgId: string) => Promise<{ ok: boolean }>;
      discard: (projectId: string, clientMsgId: string) => Promise<{ ok: boolean }>;
      deleteMessage: (projectId: string, id: number) => Promise<{ ok: true } | { ok: false; message: string }>;
      loadOlder: (projectId: string) => Promise<{ ok: true; more: boolean } | { ok: false; message: string }>;
      markRead: (projectId: string, id: number) => Promise<{ ok: true }>;
      onEvent: (callback: (event: ChatEvent) => void) => Unsubscribe;
      /** The "Chat notifications" switch in Preferences (17bh b) */
      notifications: () => Promise<boolean>;
      setNotifications: (on: boolean) => Promise<boolean>;
    };

    // Point Count storage (separate from Spot system)
    pointCount: {
      // Save a point count session to disk
      saveSession: (projectId: string, session: PointCountSessionData) => Promise<{
        success: boolean;
        session?: PointCountSessionData;
        error?: string;
      }>;
      // Load a point count session from disk
      loadSession: (projectId: string, sessionId: string) => Promise<{
        success: boolean;
        session?: PointCountSessionData;
        error?: string;
      }>;
      // Delete a point count session
      deleteSession: (projectId: string, sessionId: string) => Promise<{
        success: boolean;
        message?: string;
        error?: string;
      }>;
      // List all sessions for a micrograph
      listSessions: (projectId: string, micrographId: string) => Promise<{
        success: boolean;
        sessions: PointCountSessionSummaryData[];
        error?: string;
      }>;
      // List all sessions in a project
      listAllSessions: (projectId: string) => Promise<{
        success: boolean;
        sessions: PointCountSessionSummaryData[];
        error?: string;
      }>;
      // Rename a session
      renameSession: (projectId: string, sessionId: string, newName: string) => Promise<{
        success: boolean;
        session?: PointCountSessionData;
        error?: string;
      }>;
    };

    // Tools menu events
    onPointCount: (callback: () => void) => Unsubscribe;
    onGrainDetection: (callback: () => void) => Unsubscribe;
    onImageStitcher: (callback: () => void) => Unsubscribe;
    onImageComparator: (callback: () => void) => Unsubscribe;
    onCustomUserData: (callback: () => void) => Unsubscribe;
    onGrainSizeAnalysis: (callback: () => void) => Unsubscribe;
    onStraboTools: (callback: () => void) => Unsubscribe;
    straboTools: {
      processFullResolution: (params: {
        imagePath: string;
        tool: 'edge-fabric' | 'color-index' | 'edge-detect' | 'mode';
        toolParams: Record<string, unknown>;
        // Dimensions of the medium-resolution preview the tool sliders were tuned
        // against; lets resolution-sensitive tools reproduce the previewed result.
        previewWidth?: number;
        previewHeight?: number;
      }) => Promise<{
        success: boolean;
        identifier?: string;
        width?: number;
        height?: number;
        analyticalResults?: Record<string, unknown>;
        error?: string;
      }>;
      overwriteImage: (params: {
        identifier: string;
        targetPath: string;
      }) => Promise<{ success: boolean; error?: string }>;
      onProgress: (callback: (progress: { stage: string; percent: number }) => void) => Unsubscribe;
    };
    onConfigureMineralColors: (callback: () => void) => Unsubscribe;
    onSpotColorMode: (callback: (mode: 'spot-color' | 'mineral-color') => void) => Unsubscribe;

    // Image stitcher (electron/stitchService.js). A session is one run of the wizard.
    stitch: {
      machine: () => Promise<{ processors: number; memoryGb: number }>;
      /** Checks one chosen image and makes its small preview copy (long side at most 2048 px) */
      prepare: (session: string, index: number, imagePath: string) => Promise<
        | { ok: true; width: number; height: number; previewPath: string; previewWidth: number; previewHeight: number; thumbnail: string }
        | { ok: false; error: string }
      >;
      build: (session: string, job: {
        tiles: Array<{
          path: string;
          width: number;
          height: number;
          /** Tile pixel -> mosaic pixel */
          matrix: [number, number, number, number, number, number];
          /** Areas (tile pixels) used only where no other tile covers */
          masks?: Array<{ x: number; y: number; width: number; height: number }>;
        }>;
        width: number;
        height: number;
        crop?: { left: number; top: number; width: number; height: number };
        fill?: [number, number, number];
      }) => Promise<{ success: boolean; cancelled?: boolean; error?: string; path?: string; width?: number; height?: number }>;
      cancelBuild: (session: string) => Promise<void>;
      /** done and total are rows of the mosaic */
      onBuildProgress: (callback: (progress: { session: string; done: number; total: number }) => void) => Unsubscribe;
      saveAs: (session: string, outputPath: string, format: 'jpeg' | 'png' | 'tiff' | 'tiff-plain') => Promise<{ success: boolean; error?: string; path?: string }>;
      /** A prepared image's preview copy as JPEG bytes, long side at most maxSide */
      preview: (session: string, index: number, maxSide: number) => Promise<Uint8Array>;
      /** Folder picker; every supported image directly in the chosen folder */
      chooseFolder: () => Promise<{ canceled: boolean; folder?: string; paths: string[] }>;
      /** Save dialog, then the built mosaic as JPEG, PNG or TIFF by the name chosen */
      saveWithDialog: (session: string, defaultName: string) => Promise<{ success: boolean; canceled?: boolean; error?: string; path?: string }>;
      /**
       * The built mosaic leaves the session as a lossless "<name>.tif" for the import to take.
       * importFactor: imported width / mosaic width (the import enlarges narrow images).
       */
      handOver: (session: string, name: string) => Promise<{ success: boolean; error?: string; path?: string; fileName?: string; width?: number; height?: number; importFactor?: number }>;
      /** Save dialog for a handed-over mosaic */
      saveHandedWithDialog: (filePath: string, defaultName: string) => Promise<{ success: boolean; canceled?: boolean; error?: string; path?: string }>;
      discardHanded: (filePath: string) => Promise<void>;
      cleanup: (session: string) => Promise<void>;
    };

    // Grain Spot model (SAM 2.1 tiny, fp32 encoder + int8 decoder; electron/grainSpotModel.js)
    grainSpot: {
      status: () => Promise<{ available: boolean; totalBytes: number }>;
      download: () => Promise<{ success: boolean; error?: string }>;
      onDownloadProgress: (callback: (progress: { percent: number; downloadedBytes: number; totalBytes: number }) => void) => Unsubscribe;
      load: () => Promise<{
        success: boolean;
        error?: string;
        encoder?: Uint8Array;
        encoderData?: Uint8Array;
        decoder?: Uint8Array;
        decoderData?: Uint8Array;
        /** File names the .onnx files expect for their weights */
        names?: { encoderData: string; decoderData: string };
      }>;
    };

    // FastSAM Grain Detection (model management only - inference runs in renderer via onnxruntime-web)
    fastsam: {
      // Check if FastSAM model file is available
      isAvailable: () => Promise<{
        available: boolean;
        modelPath?: string;
        error?: string;
      }>;
      // Get path where model should be downloaded
      getDownloadPath: () => Promise<string>;
      // Get model status (available, path, download info)
      getModelStatus: () => Promise<{
        available: boolean;
        path?: string;
        sizeBytes?: number;
        downloadPath?: string;
        downloadUrl?: string;
        expectedSizeBytes?: number;
        error?: string;
      }>;
      // Download model from Hugging Face
      downloadModel: () => Promise<{
        success: boolean;
        modelPath?: string;
        error?: string;
      }>;
      // Listen for download progress updates
      onDownloadProgress: (
        callback: (progress: {
          percent: number;
          downloadedBytes: number;
          totalBytes: number;
          status: string;
        }) => void
      ) => Unsubscribe;
      // Read model file bytes (renderer passes to onnxruntime-web directly)
      loadModelBytes: () => Promise<{
        success: boolean;
        buffer?: Uint8Array;
        error?: string;
      }>;
    };

    versionHistory: {
      // Create a new version (auto-save)
      create: (
        projectId: string,
        projectState: any,
        name?: string | null,
        description?: string | null
      ) => Promise<{
        success: boolean;
        version?: number;
        error?: string;
      }>;
      // Create a named version (checkpoint)
      createNamed: (
        projectId: string,
        projectState: any,
        name: string,
        description?: string | null
      ) => Promise<{
        success: boolean;
        version?: number;
        error?: string;
      }>;
      // List all versions for a project
      list: (projectId: string) => Promise<VersionEntry[]>;
      // Get a specific version (includes full project snapshot)
      get: (projectId: string, versionNumber: number) => Promise<{
        version: number;
        timestamp: string;
        checksum: string;
        project: any;
      } | null>;
      // Get version metadata only (without project snapshot)
      getInfo: (projectId: string, versionNumber: number) => Promise<VersionEntry | null>;
      // Restore a specific version (returns project state)
      restore: (projectId: string, versionNumber: number) => Promise<{
        success: boolean;
        project?: any;
        error?: string;
      }>;
      // Delete a specific version
      delete: (projectId: string, versionNumber: number) => Promise<{
        success: boolean;
        error?: string;
      }>;
      // Clear all version history for a project
      clear: (projectId: string) => Promise<{
        success: boolean;
        error?: string;
      }>;
      // Compute diff between two versions
      diff: (projectId: string, versionA: number, versionB: number) => Promise<{
        success: boolean;
        diff?: VersionDiff;
        error?: string;
      }>;
      // Get storage statistics
      stats: (projectId: string) => Promise<VersionStats | null>;
      // Manually trigger pruning
      prune: (projectId: string) => Promise<{
        success: boolean;
        prunedCount: number;
        error?: string;
      }>;
    };
  };
}

// Projects Index Types
interface ProjectIndexEntry {
  id: string;
  name: string;
  lastOpened: string;
  /** The account of a synced copy (server folder name, pkey); null for local-only */
  account?: { server: string; pkey: string } | null;
  /** Logged out, the last account's copies: "Jason's copy" (16d) */
  ownerLabel?: string | null;
}

/** The intro (16aq) and its background first uploads (16ay) */
interface SyncIntroStatus {
  shown: boolean;
  /** Projects still waiting (including the one uploading) */
  queued: number;
  total: number;
  done: number;
  /** The projects still waiting, in upload order */
  items: Array<{ projectId: string; name: string }>;
  current: { projectId: string; name: string } | null;
  /** Why the queue is not moving */
  waiting: 'login' | 'offline' | 'server' | 'open' | null;
}

/** The account a synced copy belongs to (name '' when it never logged in here) */
interface CopyOwner {
  name: string;
  email: string;
  /** Server folder name, e.g. strabospot.org */
  server: string;
  pkey: string;
  /** The copy syncs with a server other than the one the app is set to */
  otherServer: boolean;
}

// Version History Types
interface VersionEntry {
  version: number;
  timestamp: string;
  name: string | null;
  description: string | null;
  isAutoSave: boolean;
  sizeBytes: number;
  changeStats: {
    datasetsAdded: number;
    datasetsRemoved: number;
    samplesAdded: number;
    samplesRemoved: number;
    micrographsAdded: number;
    micrographsRemoved: number;
    spotsAdded: number;
    spotsRemoved: number;
  };
}

interface VersionDiff {
  versionA: number | null;
  versionB: number | null;
  changes: DiffEntry[];
  summary: {
    added: number;
    removed: number;
    modified: number;
  };
}

interface DiffEntry {
  type: 'added' | 'removed' | 'modified';
  entityType: 'dataset' | 'sample' | 'micrograph' | 'spot' | 'group' | 'tag';
  entityId: string;
  entityName: string;
  parentPath: string | null;
}

/** What an .smz file holds and what this computer has of that project */
interface SmzInspectResult {
  success: boolean;
  projectId?: string;
  projectName?: string;
  /** A local-only copy with this id exists (an import replaces it) */
  projectExists?: boolean;
  /** The logged-in (else last) account has a synced copy (never replaced) */
  syncedCopy?: boolean;
  /** Micrographs in the file */
  micrographCount?: number;
  /** Micrographs the file has no image for */
  missingImages?: number;
  /** Of those, how many have an image in the local-only copy a replace keeps */
  keptImages?: number;
  error?: string;
}

interface VersionStats {
  totalVersions: number;
  totalSizeBytes: number;
  oldestTimestamp: string | null;
  newestTimestamp: string | null;
}

// Point Count Types
interface PointCountPointData {
  id: string;
  x: number;
  y: number;
  row: number;
  col: number;
  mineral?: string;
  classifiedAt?: string;
}

interface PointCountGridSettingsData {
  rows: number;
  cols: number;
  totalPoints: number;
  offset?: { x: number; y: number };
}

interface PointCountSummaryData {
  totalPoints: number;
  classifiedCount: number;
  modalComposition: Record<string, number>;
}

interface PointCountSessionData {
  id: string;
  micrographId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  gridType: 'regular' | 'random' | 'stratified';
  gridSettings: PointCountGridSettingsData;
  points: PointCountPointData[];
  summary: PointCountSummaryData;
}

interface PointCountSessionSummaryData {
  id: string;
  micrographId: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  gridType: 'regular' | 'random' | 'stratified';
  totalPoints: number;
  classifiedCount: number;
}

// FastSAM types are now defined in src/services/fastsamInference.ts
// The renderer-side inference service handles all detection via onnxruntime-web
