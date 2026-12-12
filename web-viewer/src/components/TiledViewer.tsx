/**
 * TiledViewer — Read-only tiled image viewer
 *
 * Adapted from the desktop app's TiledViewer.tsx, stripped down to:
 * - Tile loading via HTTP (not IPC)
 * - Pan/zoom interaction
 * - Spot rendering
 * - No editing, drawing, or sketch tools
 */

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Stage, Layer, Group, Image as KonvaImage, Circle } from 'react-konva';
import Konva from 'konva';
import { SpotRenderer } from './SpotRenderer';
import { SketchLayerRenderer } from './SketchLayerRenderer';
import { AssociatedImageRenderer } from './AssociatedImageRenderer';
import { ScaleBar } from './ScaleBar';
import { CursorLocation } from './CursorLocation';
import { HttpTileLoader, TileMetadata } from '../services/tileLoader';
import type { Spot, SketchLayer, MicrographMetadata } from '../types/project-types';
import { hasLocation } from '../utils/placement';

// Constants matching desktop app
const TILE_SIZE = 256;
const MIN_ZOOM = 0.05;
const MAX_ZOOM = 20;
const ZOOM_STEP = 1.1;

interface TileInfo {
  x: number;
  y: number;
  image: HTMLImageElement;
}

interface TiledViewerProps {
  micrographId: string | null;
  spots: Spot[];
  sketchLayers?: SketchLayer[] | null;
  scalePixelsPerCentimeter?: number | null;
  /** Child micrographs to render as overlays */
  childMicrographs?: MicrographMetadata[];
  /** Parent image dimensions (needed for overlay positioning) */
  imageWidth?: number | null;
  imageHeight?: number | null;
  /** StraboMicro v1 isFlipped: the image is shown mirrored left to right (spots and children are not) */
  isFlipped?: boolean;
  /** Currently selected spot ID (controlled from parent) */
  selectedSpotId?: string | null;
  tileLoader: HttpTileLoader;
  onSpotClick?: (spot: Spot) => void;
  /** Called when user clicks empty canvas (deselect) */
  onCanvasClick?: () => void;
  onOverlayClick?: (micrographId: string) => void;
}

export function TiledViewer({ micrographId, spots, sketchLayers, scalePixelsPerCentimeter, childMicrographs, imageWidth, imageHeight, isFlipped, selectedSpotId, tileLoader, onSpotClick, onCanvasClick, onOverlayClick }: TiledViewerProps) {
  // Container sizing
  const containerRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const [stageSize, setStageSize] = useState({ width: 800, height: 600 });

  // Image state
  const [metadata, setMetadata] = useState<TileMetadata | null>(null);
  const [thumbnail, setThumbnail] = useState<HTMLImageElement | null>(null);
  const [mediumImage, setMediumImage] = useState<HTMLImageElement | null>(null);
  const [tiles, setTiles] = useState<Map<string, TileInfo>>(new Map());
  const [tilesLoaded, setTilesLoaded] = useState(false);
  const [renderMode, setRenderMode] = useState<'loading' | 'thumbnail' | 'medium' | 'tiled'>('loading');
  const [visibleTiles, setVisibleTiles] = useState<string[]>([]);

  // Viewport state
  const [zoom, setZoom] = useState(1);
  const [position, setPosition] = useState({ x: 0, y: 0 });

  // Pan state
  const [isPanning, setIsPanning] = useState(false);
  const [lastPointerPos, setLastPointerPos] = useState<{ x: number; y: number } | null>(null);
  const hasDraggedRef = useRef(false);
  const [cursorImagePos, setCursorImagePos] = useState<{ x: number; y: number } | null>(null);
  const cursorThrottleRef = useRef<number>(0);

  // Loading state
  const [isLoading, setIsLoading] = useState(false);
  const [loadingMessage, setLoadingMessage] = useState('');
  const sessionRef = useRef(0);

  // The micrograph's declared size: a single image (v1 uiImages, no tile
  // pyramid) is drawn at it, since every coordinate of the project refers to
  // it. Read through a ref so a new size alone does not reload the image.
  const declaredSizeRef = useRef({ width: imageWidth, height: imageHeight });
  declaredSizeRef.current = { width: imageWidth, height: imageHeight };

  // ============================================================================
  // CONTAINER RESIZE
  // ============================================================================

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const observer = new ResizeObserver((entries) => {
      const { width, height } = entries[0].contentRect;
      setStageSize({ width, height });
    });

    observer.observe(container);
    setStageSize({ width: container.clientWidth, height: container.clientHeight });

    return () => observer.disconnect();
  }, []);

  // ============================================================================
  // FIT TO SCREEN
  // ============================================================================

  // The stage size through a ref, so fitToScreen keeps one identity: a
  // resize must not restart the image load (it is a dependency of it)
  const stageSizeRef = useRef(stageSize);
  stageSizeRef.current = stageSize;
  // Until the viewer pans or zooms, the image stays fitted when the stage
  // changes size (window or iframe resized, details panel opened or closed)
  const viewMovedRef = useRef(false);

  const fitToScreen = useCallback((imageWidth: number, imageHeight: number) => {
    const size = stageSizeRef.current;
    const scaleX = size.width / imageWidth;
    const scaleY = size.height / imageHeight;
    const newZoom = Math.min(scaleX, scaleY) * 0.95; // 5% padding

    const newX = (size.width - imageWidth * newZoom) / 2;
    const newY = (size.height - imageHeight * newZoom) / 2;

    setZoom(newZoom);
    setPosition({ x: newX, y: newY });
  }, []);

  useEffect(() => {
    if (!metadata || viewMovedRef.current) return;
    fitToScreen(metadata.width, metadata.height);
  }, [stageSize, metadata, fitToScreen]);

  // ============================================================================
  // IMAGE LOADING
  // ============================================================================

  useEffect(() => {
    if (!micrographId) {
      setMetadata(null);
      setThumbnail(null);
      setTiles(new Map());
      setRenderMode('loading');
      return;
    }

    const currentSession = ++sessionRef.current;
    viewMovedRef.current = false;

    const loadImage = async () => {
      setIsLoading(true);
      setLoadingMessage('Loading metadata...');
      setRenderMode('loading');
      setTiles(new Map());
      setTilesLoaded(false);
      setThumbnail(null);
      setMediumImage(null);

      try {
        // Step 1: Load metadata
        const loaded = await tileLoader.loadMetadata(micrographId);
        if (currentSession !== sessionRef.current) return;
        const declared = declaredSizeRef.current;
        const meta = loaded.singleImage && declared.width && declared.height
          ? { ...loaded, width: declared.width, height: declared.height }
          : loaded;

        setMetadata(meta);

        // Step 2: Load thumbnail for quick display
        setLoadingMessage('Loading preview...');
        let fitted = false;
        try {
          const thumbImg = await tileLoader.loadThumbnail(micrographId);
          if (currentSession !== sessionRef.current) return;
          setThumbnail(thumbImg);
          setRenderMode('thumbnail');
          fitToScreen(meta.width, meta.height);
          fitted = true;
        } catch {
          // Thumbnail might not exist, skip
        }

        // Step 3: Load medium image (2048px — seamless, good for most zoom levels)
        try {
          const medImg = await tileLoader.loadMedium(micrographId);
          if (currentSession !== sessionRef.current) return;
          setMediumImage(medImg);
          setRenderMode('medium');
          if (!fitted) fitToScreen(meta.width, meta.height);
          fitted = true;
        } catch {
          // Medium might not exist, skip
        }
        // A small micrograph has neither preview: it is still fitted, and its tiles are drawn
        if (!fitted) fitToScreen(meta.width, meta.height);

        setIsLoading(false);

        // Step 4: Load all tiles in background (for high-zoom detail)
        setLoadingMessage('Loading tiles...');
        const allCoords: Array<{ x: number; y: number }> = [];
        for (let y = 0; y < meta.tilesY; y++) {
          for (let x = 0; x < meta.tilesX; x++) {
            allCoords.push({ x, y });
          }
        }

        const results = await tileLoader.loadTilesBatch(micrographId, allCoords);
        if (currentSession !== sessionRef.current) return;

        const newTiles = new Map<string, TileInfo>();
        for (const { x, y, image } of results) {
          newTiles.set(`${x}_${y}`, { x, y, image });
        }

        setTiles(newTiles);
        setTilesLoaded(true);
        setLoadingMessage('');
        // Don't switch to 'tiled' here — let the zoom-based LOD effect handle it
      } catch (err) {
        if (currentSession !== sessionRef.current) return;
        console.error('Failed to load image:', err);
        setLoadingMessage('Failed to load image');
        setIsLoading(false);
      }
    };

    loadImage();
  }, [micrographId, tileLoader, fitToScreen]);

  // ============================================================================
  // VISIBLE TILE CALCULATION
  // ============================================================================

  useEffect(() => {
    if (!metadata || renderMode !== 'tiled') return;

    const viewportX = -position.x / zoom;
    const viewportY = -position.y / zoom;
    const viewportWidth = stageSize.width / zoom;
    const viewportHeight = stageSize.height / zoom;

    const padding = 1;
    const startTileX = Math.max(0, Math.floor(viewportX / TILE_SIZE) - padding);
    const endTileX = Math.min(metadata.tilesX - 1, Math.ceil((viewportX + viewportWidth) / TILE_SIZE) + padding);
    const startTileY = Math.max(0, Math.floor(viewportY / TILE_SIZE) - padding);
    const endTileY = Math.min(metadata.tilesY - 1, Math.ceil((viewportY + viewportHeight) / TILE_SIZE) + padding);

    const visible: string[] = [];
    for (let y = startTileY; y <= endTileY; y++) {
      for (let x = startTileX; x <= endTileX; x++) {
        visible.push(`${x}_${y}`);
      }
    }

    setVisibleTiles(visible);
  }, [metadata, position, zoom, stageSize, renderMode]);

  // ============================================================================
  // ZOOM-BASED LOD: Switch between medium and tiled based on zoom level
  // Debounced to prevent thrashing during rapid zoom
  // ============================================================================

  const lodTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!metadata) return;
    if (!mediumImage && !tilesLoaded) return;

    const TILE_ZOOM_THRESHOLD = 0.5;

    // Determine target mode
    // A micrograph without a tile pyramid (v1) stays on its single image
    // A small micrograph has no medium image: its tiles are drawn at every zoom
    const targetMode = (tilesLoaded && !metadata.singleImage && (zoom >= TILE_ZOOM_THRESHOLD || !mediumImage)) ? 'tiled' : 'medium';

    if (targetMode === renderMode) return;

    // Switching TO tiled is expensive (many nodes) — debounce it
    // Switching FROM tiled to medium is cheap — do it immediately to stop rendering tiles
    if (targetMode === 'medium') {
      if (lodTimerRef.current) clearTimeout(lodTimerRef.current);
      lodTimerRef.current = null;
      setRenderMode('medium');
    } else {
      // Debounce switching to tiled — wait for zoom to settle
      if (lodTimerRef.current) clearTimeout(lodTimerRef.current);
      lodTimerRef.current = setTimeout(() => {
        setRenderMode('tiled');
        lodTimerRef.current = null;
      }, 200);
    }

    return () => {
      if (lodTimerRef.current) clearTimeout(lodTimerRef.current);
    };
  }, [zoom, tilesLoaded, mediumImage, metadata, renderMode]);

  // ============================================================================
  // WHEEL ZOOM
  // ============================================================================

  const handleWheel = useCallback((e: Konva.KonvaEventObject<WheelEvent>) => {
    e.evt.preventDefault();

    const stage = stageRef.current;
    if (!stage) return;

    const pointer = stage.getPointerPosition();
    if (!pointer) return;

    const oldZoom = zoom;
    const direction = e.evt.deltaY > 0 ? -1 : 1;
    const newZoom = Math.max(
      MIN_ZOOM,
      Math.min(MAX_ZOOM, oldZoom * (direction > 0 ? ZOOM_STEP : 1 / ZOOM_STEP))
    );

    // Zoom toward mouse position
    const mousePointTo = {
      x: (pointer.x - position.x) / oldZoom,
      y: (pointer.y - position.y) / oldZoom,
    };

    viewMovedRef.current = true;
    setZoom(newZoom);
    setPosition({
      x: pointer.x - mousePointTo.x * newZoom,
      y: pointer.y - mousePointTo.y * newZoom,
    });
  }, [zoom, position]);

  // ============================================================================
  // PAN HANDLERS
  // ============================================================================

  const handleMouseDown = useCallback((e: Konva.KonvaEventObject<MouseEvent>) => {
    if (e.evt.button !== 0) return;
    hasDraggedRef.current = false;

    const stage = stageRef.current;
    if (!stage) return;

    const pos = stage.getPointerPosition();
    if (!pos) return;

    setIsPanning(true);
    setLastPointerPos(pos);
  }, []);

  const handleMouseMove = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;

    const pos = stage.getPointerPosition();
    if (!pos) return;

    // Track cursor position in image coordinates (throttled to avoid excess re-renders)
    const now = Date.now();
    if (now - cursorThrottleRef.current > 50) {
      cursorThrottleRef.current = now;
      const imageX = (pos.x - position.x) / zoom;
      const imageY = (pos.y - position.y) / zoom;
      setCursorImagePos({ x: imageX, y: imageY });
    }

    if (isPanning && lastPointerPos) {
      const dx = pos.x - lastPointerPos.x;
      const dy = pos.y - lastPointerPos.y;

      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
        hasDraggedRef.current = true;
        viewMovedRef.current = true;
      }

      setPosition({
        x: position.x + dx,
        y: position.y + dy,
      });
      setLastPointerPos(pos);
    }
  }, [isPanning, lastPointerPos, position, zoom]);

  const handleMouseUp = useCallback(() => {
    setIsPanning(false);
    setLastPointerPos(null);
  }, []);

  // ============================================================================
  // TOUCH: one finger pans, two fingers zoom about the point between them.
  // Listeners on the container (not Konva's), with the view read through a
  // ref: several moves can arrive before React draws again.
  // ============================================================================

  const viewRef = useRef({ zoom, position });
  viewRef.current = { zoom, position };

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    type Gesture =
      | { mode: 'pan'; startX: number; startY: number; x: number; y: number; moving: boolean }
      | { mode: 'pinch'; x: number; y: number; distance: number };
    let gesture: Gesture | null = null;

    const at = (t: Touch) => {
      const r = el.getBoundingClientRect();
      return { x: t.clientX - r.left, y: t.clientY - r.top };
    };
    const pinchOf = (e: TouchEvent): Gesture => {
      const a = at(e.touches[0]);
      const b = at(e.touches[1]);
      return { mode: 'pinch', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, distance: Math.hypot(a.x - b.x, a.y - b.y) };
    };
    const show = (zoom: number, position: { x: number; y: number }) => {
      viewRef.current = { zoom, position };
      viewMovedRef.current = true;
      setZoom(zoom);
      setPosition(position);
    };

    const onStart = (e: TouchEvent) => {
      if (e.touches.length >= 2) {
        hasDraggedRef.current = true;
        gesture = pinchOf(e);
      } else if (e.touches.length === 1) {
        const p = at(e.touches[0]);
        hasDraggedRef.current = false;
        gesture = { mode: 'pan', startX: p.x, startY: p.y, x: p.x, y: p.y, moving: false };
      }
    };

    const onMove = (e: TouchEvent) => {
      if (!gesture) return;
      // The page must not scroll or zoom under the image
      if (e.cancelable) e.preventDefault();
      const { zoom, position } = viewRef.current;

      if (e.touches.length >= 2) {
        const next = pinchOf(e);
        if (gesture.mode === 'pinch' && gesture.distance > 0 && next.mode === 'pinch') {
          const newZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom * (next.distance / gesture.distance)));
          // The image point under the fingers' middle stays under it
          const imageX = (gesture.x - position.x) / zoom;
          const imageY = (gesture.y - position.y) / zoom;
          show(newZoom, { x: next.x - imageX * newZoom, y: next.y - imageY * newZoom });
        }
        gesture = next;
        return;
      }

      if (e.touches.length === 1 && gesture.mode === 'pan') {
        const p = at(e.touches[0]);
        // A finger that barely moves is a tap (a spot, a child micrograph), not a pan
        if (!gesture.moving && Math.hypot(p.x - gesture.startX, p.y - gesture.startY) < 8) return;
        hasDraggedRef.current = true;
        show(zoom, { x: position.x + (p.x - gesture.x), y: position.y + (p.y - gesture.y) });
        gesture = { ...gesture, x: p.x, y: p.y, moving: true };
      }
    };

    const onEnd = (e: TouchEvent) => {
      if (e.touches.length === 0) {
        gesture = null;
      } else if (e.touches.length === 1) {
        // One finger of a pinch stays down: it goes on as a pan
        const p = at(e.touches[0]);
        gesture = { mode: 'pan', startX: p.x, startY: p.y, x: p.x, y: p.y, moving: true };
      }
    };

    el.addEventListener('touchstart', onStart, { passive: true });
    el.addEventListener('touchmove', onMove, { passive: false });
    el.addEventListener('touchend', onEnd);
    el.addEventListener('touchcancel', onEnd);
    return () => {
      el.removeEventListener('touchstart', onStart);
      el.removeEventListener('touchmove', onMove);
      el.removeEventListener('touchend', onEnd);
      el.removeEventListener('touchcancel', onEnd);
    };
  }, []);

  // Deselect on click — Konva 'click' only fires for genuine clicks (not drags)
  const handleStageClick = useCallback((e: Konva.KonvaEventObject<Event>) => {
    if (hasDraggedRef.current) return;
    if (spotClickedRef.current) {
      spotClickedRef.current = false;
      return;
    }
    // Only deselect if clicking on the stage background or image tiles (not a spot)
    const target = e.target;
    const stage = stageRef.current;
    if (target === stage || target.getClassName() === 'Image' || target.getClassName() === 'Rect') {
      onCanvasClick?.();
    }
  }, [onCanvasClick]);

  // ============================================================================
  // SPOT CLICK
  // ============================================================================

  const spotClickedRef = useRef(false);

  const handleSpotClickInternal = useCallback((spot: Spot) => {
    if (hasDraggedRef.current) return;
    spotClickedRef.current = true;
    onSpotClick?.(spot);
  }, [onSpotClick]);

  // ============================================================================
  // SPLIT CHILDREN: rectangle/affine overlays vs point-located markers.
  // Matches the desktop's filter — pointInParent renders as a Circle, not an image.
  // Children not placed yet are left out (utils/placement.ts).
  // ============================================================================

  const { overlayChildren, pointChildren } = useMemo(() => {
    const overlays: MicrographMetadata[] = [];
    const points: Array<{ child: MicrographMetadata; x: number; y: number }> = [];
    for (const child of childMicrographs ?? []) {
      if (!hasLocation(child)) continue;
      const p = child.pointInParent;
      if (p) {
        const px = p.X ?? p.x ?? 0;
        const py = p.Y ?? p.y ?? 0;
        points.push({ child, x: px, y: py });
      } else {
        overlays.push(child);
      }
    }
    return { overlayChildren: overlays, pointChildren: points };
  }, [childMicrographs]);

  // ============================================================================
  // CURSOR STYLE
  // ============================================================================

  const cursorStyle = isPanning ? 'grabbing' : 'grab';

  // ============================================================================
  // RENDER
  // ============================================================================

  return (
    <div
      ref={containerRef}
      // Absolute in its (position: relative) parent: sized by the page, never
      // by the stage inside it. With width/height 100% the 600 px stage held
      // a shorter area open, so a short window or iframe never fit the image.
      style={{
        position: 'absolute',
        inset: 0,
        overflow: 'hidden',
        backgroundColor: '#1a1a1a',
        cursor: cursorStyle,
        // Fingers on the image pan and zoom the image, never the page
        touchAction: 'none',
      }}
    >
      {/* Loading overlay */}
      {isLoading && (
        <div style={{
          position: 'absolute',
          top: '50%',
          left: '50%',
          transform: 'translate(-50%, -50%)',
          color: '#fff',
          fontSize: '18px',
          zIndex: 10,
          backgroundColor: 'rgba(0,0,0,0.7)',
          padding: '16px 24px',
          borderRadius: '8px',
        }}>
          {loadingMessage}
        </div>
      )}

      <Stage
        ref={stageRef}
        width={stageSize.width}
        height={stageSize.height}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={() => { setIsPanning(false); setLastPointerPos(null); }}
        onClick={handleStageClick}
        onTap={handleStageClick}
      >
        {/* Image layer — no interaction needed, disable hit detection */}
        <Layer
          x={position.x}
          y={position.y}
          scaleX={zoom}
          scaleY={zoom}
          listening={false}
        >
          {/* Mirror for v1 isFlipped: the image only, never the spots or children */}
          <Group
            x={isFlipped && metadata ? metadata.width : 0}
            scaleX={isFlipped ? -1 : 1}
          >
          {/* Thumbnail (lowest res, shown first while loading) */}
          {renderMode === 'thumbnail' && thumbnail && metadata && (
            <KonvaImage
              image={thumbnail}
              x={0}
              y={0}
              width={metadata.width}
              height={metadata.height}
            />
          )}

          {/* Medium image (2048px — seamless, used when zoomed out) */}
          {renderMode === 'medium' && mediumImage && metadata && (
            <KonvaImage
              image={mediumImage}
              x={0}
              y={0}
              width={metadata.width}
              height={metadata.height}
            />
          )}

          {/* Tiled rendering (full resolution, used when zoomed in). Halo-padded tiles render
              at their natural size offset by padLeft/padTop; legacy tiles fall back to the +1 stretch. */}
          {renderMode === 'tiled' &&
            visibleTiles.map((tileKey) => {
              const tile = tiles.get(tileKey);
              if (!tile) return null;

              const padding = metadata?.tilePadding ?? 0;
              if (padding > 0) {
                const padLeft = tile.x > 0 ? padding : 0;
                const padTop = tile.y > 0 ? padding : 0;
                return (
                  <KonvaImage
                    key={tileKey}
                    image={tile.image}
                    x={tile.x * TILE_SIZE - padLeft}
                    y={tile.y * TILE_SIZE - padTop}
                    width={tile.image.naturalWidth}
                    height={tile.image.naturalHeight}
                    perfectDrawEnabled={false}
                  />
                );
              }

              return (
                <KonvaImage
                  key={tileKey}
                  image={tile.image}
                  x={tile.x * TILE_SIZE}
                  y={tile.y * TILE_SIZE}
                  width={TILE_SIZE + 1}
                  height={TILE_SIZE + 1}
                  perfectDrawEnabled={false}
                />
              );
            })}
          </Group>
        </Layer>

        {/* Associated image overlays — rectangle/affine placements only.
            Point-located children render as Circle markers below to match the desktop app. */}
        {overlayChildren.length > 0 && (
          <Layer
            x={position.x}
            y={position.y}
            scaleX={zoom}
            scaleY={zoom}
          >
            {overlayChildren.map(child => (
              <AssociatedImageRenderer
                key={child.id}
                micrograph={child}
                parentScalePixelsPerCm={scalePixelsPerCentimeter || 100}
                parentWidth={imageWidth || metadata?.width || 0}
                parentHeight={imageHeight || metadata?.height || 0}
                viewport={{
                  x: position.x,
                  y: position.y,
                  width: stageSize.width,
                  height: stageSize.height,
                }}
                stageScale={zoom}
                tileLoader={tileLoader}
                onClick={onOverlayClick}
                hasDragged={hasDraggedRef.current}
              />
            ))}
          </Layer>
        )}

        {/* Point-located associated micrographs render as clickable Circle markers */}
        {pointChildren.length > 0 && (
          <Layer
            x={position.x}
            y={position.y}
            scaleX={zoom}
            scaleY={zoom}
          >
            {pointChildren.map(({ child, x, y }) => (
              <Circle
                key={`point-${child.id}`}
                x={x}
                y={y}
                radius={9 / zoom}
                fill="#e44c65"
                stroke="#ffffff"
                strokeWidth={1.5 / zoom}
                onClick={() => {
                  if (hasDraggedRef.current) return;
                  spotClickedRef.current = true;
                  onOverlayClick?.(child.id);
                }}
                onTap={() => {
                  if (hasDraggedRef.current) return;
                  spotClickedRef.current = true;
                  onOverlayClick?.(child.id);
                }}
              />
            ))}
          </Layer>
        )}

        {/* Spots layer — click enabled, hover removed from SpotRenderer */}
        <Layer
          x={position.x}
          y={position.y}
          scaleX={zoom}
          scaleY={zoom}
        >
          {renderMode !== 'loading' &&
            spots.map((spot) => (
              <SpotRenderer
                key={spot.id}
                spot={spot}
                scale={zoom}
                isSelected={spot.id === selectedSpotId}
                onClick={handleSpotClickInternal}
              />
            ))}
        </Layer>

        {/* Sketch layers — read-only, no interaction */}
        {sketchLayers && sketchLayers.length > 0 && (
          <Layer
            x={position.x}
            y={position.y}
            scaleX={zoom}
            scaleY={zoom}
            listening={false}
          >
            <SketchLayerRenderer layers={sketchLayers} />
          </Layer>
        )}
      </Stage>

      {/* Scale bar overlay */}
      <ScaleBar scalePixelsPerCentimeter={scalePixelsPerCentimeter} zoom={zoom} />

      {/* Cursor location overlay */}
      <CursorLocation
        x={cursorImagePos?.x ?? null}
        y={cursorImagePos?.y ?? null}
        scalePixelsPerCentimeter={scalePixelsPerCentimeter}
      />
    </div>
  );
}
