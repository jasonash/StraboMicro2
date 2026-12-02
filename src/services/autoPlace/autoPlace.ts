/**
 * "Place automatically on parent" from the renderer: runs the matcher in placeWorker.ts and
 * answers its image reads through window.api.readGrayRegion. The result's matrix is converted
 * to the app's stored pixel sizes (imageWidth/imageHeight), which can differ from the files.
 *
 * Design: docs/drop-to-place-design.md
 */

import type { AffineMatrix } from '@/utils/affineTransform';
import type { ProjectMetadata } from '@/types/project-types';
import { getMicrographAncestorChain } from '@/store/helpers';
import type { GrayImage, PlacementResult, Rect } from './placementMatch';
import type { FromWorker, ToWorker } from './placeWorker';
import { affineFields, toAppPixels, type AutoPlacementOutcome } from './placementFields';
import { placeOnHalves, type HalfMatch, type PlacementHalf } from './pairPlacement';

export interface AutoPlaceImage {
  /** Full path of the image file */
  path: string;
  /** The app's stored size (imageWidth/imageHeight or the wizard's micrographWidth/Height) */
  width: number;
  height: number;
}

export interface AutoPlaceResult extends PlacementResult {
  /** Detail px -> parent px in the app's stored sizes; null when status is none */
  appMatrix: AffineMatrix | null;
}

export interface Placer {
  /** One placement at a time; the worker (and OpenCV) stays loaded between them */
  place: (detail: AutoPlaceImage, parent: AutoPlaceImage, onProgress?: (step: string, percent: number) => void) => Promise<AutoPlaceResult>;
  /** Stops the worker; a placement in progress rejects with 'cancelled' */
  close: () => void;
}

/**
 * A worker for several placements, e.g. every unplaced child of one parent. Reads of the parent
 * are kept, so its overview is read from disk once for all children.
 */
export function createPlacer(): Placer {
  let worker: Worker | null = null;
  let closed = false;
  let rejectRun: ((error: Error) => void) | null = null;
  let opencvScript: Promise<string | null> | null = null;
  const parentReads = new Map<string, Promise<GrayImage>>();

  const close = () => {
    closed = true;
    worker?.terminate();
    worker = null;
    rejectRun?.(new Error('cancelled'));
    rejectRun = null;
  };

  const place: Placer['place'] = async (detail, parent, onProgress) => {
    const api = window.api;
    if (!api) throw new Error('Not available outside the app');
    if (closed) throw new Error('cancelled');
    const [detailFile, parentFile] = await Promise.all([
      api.getImageDimensions(detail.path),
      api.getImageDimensions(parent.path),
    ]);
    opencvScript ??= api.loadOpencvScript().then(
      (script) => script || null,
      (error: unknown) => {
        console.warn('[AutoPlace] OpenCV script not loaded through IPC; the worker will fetch it', error);
        return null;
      },
    );
    const script = await opencvScript;
    if (closed) throw new Error('cancelled');

    const readParent = (rect: Rect, maxSide: number) => {
      const key = `${parent.path}|${rect.x},${rect.y},${rect.width},${rect.height}|${maxSide}`;
      let read = parentReads.get(key);
      if (!read) {
        read = api.readGrayRegion(parent.path, rect, maxSide);
        read.catch(() => parentReads.delete(key));
        parentReads.set(key, read);
      }
      return read;
    };

    const result = await new Promise<PlacementResult>((resolve, reject) => {
      rejectRun = reject;
      worker ??= new Worker(new URL('./placeWorker.ts', import.meta.url), { type: 'module' });
      const w = worker;
      const send = (message: ToWorker) => w.postMessage(message);
      w.onmessage = async (event: MessageEvent<FromWorker>) => {
        const message = event.data;
        if (message.type === 'read') {
          try {
            const image = message.which === 'detail'
              ? await api.readGrayRegion(detail.path, message.rect, message.maxSide)
              : await readParent(message.rect, message.maxSide);
            send({ type: 'image', id: message.id, image });
          } catch (error) {
            send({ type: 'read-error', id: message.id, message: error instanceof Error ? error.message : String(error) });
          }
        } else if (message.type === 'progress') {
          onProgress?.(message.step, message.percent);
        } else if (message.type === 'result') {
          resolve(message.result);
        } else {
          reject(new Error(message.message));
        }
      };
      w.onerror = (event) => reject(new Error(event.message || 'Worker failed'));
      send({
        type: 'place',
        opencvScript: script,
        detail: { width: detailFile.width, height: detailFile.height },
        parent: { width: parentFile.width, height: parentFile.height },
      });
    }).finally(() => {
      rejectRun = null;
    });

    console.log('[AutoPlace]', result.status, result.kind, `inliers ${result.inliers}`, `runner-up ${result.runnerUp}`, `${result.ms} ms`, result.reason);
    return {
      ...result,
      appMatrix: result.matrix ? toAppPixels(result.matrix, detailFile, detail, parentFile, parent) : null,
    };
  };

  return { place, close };
}

/** A placement found on the parent or, for a PPL/XPL pair, on the other half (same pixel space) */
export interface PairPlaceResult extends AutoPlaceResult {
  /** The half it was found on (for no match: the first one tried) */
  half: PlacementHalf;
  /** Every half that was looked at, in order */
  tried: PlacementHalf[];
  /** The parent is half of a PPL/XPL pair (both could be looked at) */
  isPair: boolean;
}

/**
 * Places `detail` on a parent given as its halves (pairPlacement.ts `placementHalves`: the parent
 * alone, or both images of its PPL/XPL pair). The other half is read from its own file and taken
 * as stretched over the parent's frame, so the matrix is always in the parent's stored pixels.
 */
export async function placeOnPair(
  placer: Placer,
  detail: AutoPlaceImage,
  halves: PlacementHalf[],
  imagesFolder: string,
  parentSize: { width: number; height: number },
  onProgress?: (step: string, percent: number) => void,
): Promise<PairPlaceResult> {
  const match: HalfMatch<AutoPlaceResult> = await placeOnHalves(halves, (half, index, count) =>
    placer.place(
      detail,
      { path: `${imagesFolder}/${half.micrograph.imagePath || half.micrograph.id}`, ...parentSize },
      (step, percent) => onProgress?.(count > 1 ? `On the ${half.label} image: ${step}` : step, (index * 100 + percent) / count),
    ));
  if (halves.length > 1) console.log('[AutoPlace] pair:', match.result.status, 'on the', match.half.label, `(tried ${match.tried.map((h) => h.label).join(', ')})`);
  return { ...match.result, half: match.half, tried: match.tried, isPair: halves.length > 1 };
}

/**
 * Under an affine-placed ancestor the result is saved as affine too (docs/drop-to-place-design.md
 * D6). D6 was needed while affine placements stored a stand-in scale; since they store the real
 * one (src/utils/affineScale.ts) a rectangle would be right as well, but D6 is kept as tested.
 */
export function mustPlaceAffine(project: ProjectMetadata | null, parentMicrographId: string): boolean {
  return getMicrographAncestorChain(project, parentMicrographId).some((m) => m.parentID && m.placementType === 'affine');
}

/** Bakes the overlay tiles the way the 3-Point Registration modal does; throws when they cannot be made */
export async function bakeAffineOutcome(
  appMatrix: AffineMatrix,
  detail: AutoPlaceImage,
): Promise<Extract<AutoPlacementOutcome, { kind: 'affine' }>> {
  const api = window.api;
  if (!api) throw new Error('Not available outside the app');
  const fields = affineFields(appMatrix, detail.width, detail.height);
  const tiles = await api.loadImageWithTiles(detail.path);
  const baked = await api.generateAffineTiles(detail.path, tiles.hash, fields.matrix);
  if (!baked?.success) throw new Error(`The overlay tiles could not be made: ${baked?.error ?? 'unknown error'}`);
  return { kind: 'affine', ...fields, tileHash: tiles.hash };
}
