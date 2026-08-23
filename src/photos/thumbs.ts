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
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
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
 * Exports one asset's original out of Photos, which forces an iCloud download
 * for assets whose original is not stored locally. Returns a path to the
 * exported JPEG, or null if the export produced nothing usable.
 *
 * The caller owns the returned file's directory and must remove it. A Sony
 * export yields both a raw `.arw` and a `.jpg`; only the JPEG is wanted, since
 * the raw cannot be read for display and is many times larger.
 */
function exportOriginal(uuid: string): { path: string; tempDir: string } | null {
  const tempDir = mkdtempSync(join(tmpdir(), 'plumage-export-'));

  try {
    execFileSync(
      '/usr/bin/osascript',
      [
        '-e',
        `on run argv
           tell application "Photos"
             set p to media item id (item 1 of argv)
             export {p} to (POSIX file (item 2 of argv) as alias) with using originals
           end tell
         end run`,
        uuid,
        tempDir,
      ],
      // iCloud downloads are slow; a large original can take well over a minute.
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180_000 },
    );
  } catch {
    rmSync(tempDir, { recursive: true, force: true });
    return null;
  }

  const jpeg = readdirSync(tempDir).find((f) => /\.(jpe?g|heic|png)$/i.test(f));
  if (!jpeg) {
    rmSync(tempDir, { recursive: true, force: true });
    return null;
  }

  return { path: join(tempDir, jpeg), tempDir };
}

/**
 * Resizes assets into `outputDir`, skipping any already rendered so re-running
 * is cheap.
 *
 * When an original is not on disk the asset is iCloud-only. With
 * `exportMissing`, it is pulled down through Photos and then resized; without
 * it, the asset is reported as missing and skipped.
 */
export function renderThumbnails(
  assets: PhotoAsset[],
  options: {
    originalsDir: string;
    outputDir: string;
    longEdge?: number;
    exportMissing?: boolean;
  },
): { thumbnails: Thumbnail[]; missing: PhotoAsset[]; downloaded: number } {
  const { originalsDir, outputDir, longEdge = DEFAULT_LONG_EDGE } = options;
  mkdirSync(outputDir, { recursive: true });

  const thumbnails: Thumbnail[] = [];
  const missing: PhotoAsset[] = [];
  let downloaded = 0;

  for (const asset of assets) {
    const destination = join(outputDir, `${asset.uuid}.jpg`);

    if (existsSync(destination)) {
      thumbnails.push({ asset, path: destination, bytes: statSync(destination).size });
      continue;
    }

    let source = originalPath(originalsDir, asset);
    let exported: { path: string; tempDir: string } | null = null;

    if (!existsSync(source)) {
      if (!options.exportMissing) {
        missing.push(asset);
        continue;
      }
      exported = exportOriginal(asset.uuid);
      if (!exported) {
        missing.push(asset);
        continue;
      }
      source = exported.path;
      downloaded += 1;
    }

    try {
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
    } catch {
      missing.push(asset);
      continue;
    } finally {
      // The export is large; drop it as soon as the thumbnail exists.
      if (exported) rmSync(exported.tempDir, { recursive: true, force: true });
    }

    thumbnails.push({
      asset,
      path: destination,
      bytes: statSync(destination).size,
    });
  }

  return { thumbnails, missing, downloaded };
}
