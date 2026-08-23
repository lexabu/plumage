/**
 * Produces downscaled copies of originals for visual identification.
 *
 * Camera originals are ~4.5 MB at 3936x2624. Vision models gain nothing from
 * that resolution and pay for every pixel, so frames are resized to a long edge
 * that preserves field marks while cutting the payload by roughly an order of
 * magnitude.
 *
 * Uses `sips`, which ships with macOS — the same platform requirement the
 * Photos library already imposes, so this adds no dependency.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import type { PhotoAsset } from './library.ts';

/**
 * Long edge for identification frames. Large enough for plumage detail on a
 * reasonably framed bird, small enough to keep batches cheap.
 */
export const DEFAULT_LONG_EDGE = 1568;

export interface Thumbnail {
  asset: PhotoAsset;
  /** Absolute path to the resized copy. */
  path: string;
  bytes: number;
}

export function originalPath(originalsDir: string, asset: PhotoAsset): string {
  return asset.directory
    ? join(originalsDir, asset.directory, asset.filename)
    : join(originalsDir, asset.filename);
}

/**
 * Resizes assets into `outputDir`, skipping any whose original is not on disk
 * (iCloud-only assets are not downloaded on demand here) and any already
 * rendered, so re-running is cheap.
 */
export function renderThumbnails(
  assets: PhotoAsset[],
  options: { originalsDir: string; outputDir: string; longEdge?: number },
): { thumbnails: Thumbnail[]; missing: PhotoAsset[] } {
  const { originalsDir, outputDir, longEdge = DEFAULT_LONG_EDGE } = options;
  mkdirSync(outputDir, { recursive: true });

  const thumbnails: Thumbnail[] = [];
  const missing: PhotoAsset[] = [];

  for (const asset of assets) {
    const source = originalPath(originalsDir, asset);
    if (!existsSync(source)) {
      missing.push(asset);
      continue;
    }

    const destination = join(outputDir, `${asset.uuid}.jpg`);
    if (!existsSync(destination)) {
      execFileSync(
        '/usr/bin/sips',
        [
          '--resampleHeightWidthMax',
          String(longEdge),
          '--setProperty',
          'format',
          'jpeg',
          source,
          '--out',
          destination,
        ],
        { stdio: 'ignore' },
      );
    }

    thumbnails.push({
      asset,
      path: destination,
      bytes: statSync(destination).size,
    });
  }

  return { thumbnails, missing };
}
