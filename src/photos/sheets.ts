/**
 * Renders contact sheets for identification: every frame of a day, cropped to
 * where the camera focused, a dozen to a sheet.
 *
 * Looking is the slow step, and its cost is per image opened, not per bird. A
 * sheet settles a dozen frames in one look and covers every frame instead of a
 * sample, so a burst that drifts onto a second bird cannot hide it.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

import type { PhotoAsset } from './library.ts';
import { focusPoint } from './focus.ts';

export const LABEL_HEIGHT = 26;

interface Layout {
  columns: number;
  rows: number;
  tileWidth: number;
  tileHeight: number;
}

/** Four across fits 2000 px, the most a vision model takes in without downscaling. */
const FOCUS_LAYOUT: Layout = { columns: 4, rows: 3, tileWidth: 500, tileHeight: 400 };
const LOOK_LAYOUT: Layout = { columns: 3, rows: 3, tileWidth: 666, tileHeight: 444 };
/** Pixels of the original behind one focus tile. */
const FOCUS_CROP_WIDTH = 1000;

/** A region of the frame, as fractions of its size, plus a width in pixels. */
export interface Region {
  x: number;
  y: number;
  width: number;
}

export interface SheetFrame {
  asset: PhotoAsset;
  label: string;
  /** `focus` crops to the focus point; `full` shows the whole frame. */
  view: 'focus' | 'full' | Region;
  /** The image to draw, when it is not the asset's original. */
  path?: string;
}

export interface SheetSource {
  originalsDir: string;
  /** Holds iCloud downloads and converted files, so a rerun does not repeat them. */
  cacheDir: string;
  /** Pull iCloud-only originals down through Photos rather than skipping them. */
  exportMissing: boolean;
}

/**
 * Exports one photo out of Photos to `<dir>/<uuid>.<ext>`, downloading it from
 * iCloud when it is not stored locally. `edited` is the photo as Photos shows
 * it. A RAW+JPEG pair exports both originals; only the JPEG is kept.
 */
export function exportPhoto(uuid: string, dir: string, version: 'original' | 'edited'): string | null {
  const tempDir = mkdtempSync(join(dir, 'export-'));
  try {
    execFileSync(
      '/usr/bin/osascript',
      [
        '-e',
        `on run argv
           tell application "Photos"
             set p to media item id (item 1 of argv)
             with timeout of 175 seconds
               export {p} to (POSIX file (item 2 of argv) as alias)${version === 'original' ? ' with using originals' : ''}
             end timeout
           end tell
         end run`,
        uuid,
        tempDir,
      ],
      // iCloud downloads are slow; a large original can take well over a minute.
      { stdio: ['ignore', 'ignore', 'pipe'], timeout: 180_000 },
    );
    const [image, ...others] = readdirSync(tempDir).filter((f) => /\.(jpe?g|heic|png)$/i.test(f));
    // More than one image (a burst) leaves no way to tell which was asked for.
    if (!image || others.length > 0) return null;
    const kept = join(dir, `${uuid}${image.slice(image.lastIndexOf('.')).toLowerCase()}`);
    renameSync(join(tempDir, image), kept);
    return kept;
  } catch {
    return null;
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

/** A readable image for the asset, or null when its original is not available. */
function locate(asset: PhotoAsset, source: SheetSource): string | null {
  const inLibrary = join(source.originalsDir, asset.directory ?? '', asset.filename);
  const cached = ['.jpg', '.jpeg', '.png'].map((e) => join(source.cacheDir, asset.uuid + e)).find((p) => existsSync(p));
  if (cached) return cached;

  const original = existsSync(inLibrary)
    ? inLibrary
    : source.exportMissing
      ? exportPhoto(asset.uuid, source.cacheDir, 'original')
      : null;
  return original && readable(original, join(source.cacheDir, `${asset.uuid}.jpg`));
}

/** The file itself when sharp can read it. Its prebuilt binary cannot decode HEIC or RAW, so macOS converts those. */
export function readable(image: string, converted: string): string {
  if (/\.(jpe?g|png)$/i.test(image)) return image;
  execFileSync('/usr/bin/sips', ['--setProperty', 'format', 'jpeg', image, '--out', converted], { stdio: 'ignore' });
  return converted;
}

/** Copies an image without the caption Photos embeds in it, which holds private notes. Camera data stays. */
export async function copyWithoutCaption(from: string, to: string): Promise<void> {
  await sharp(from).keepIccProfile().withExifMerge({ IFD0: { ImageDescription: ' ' } }).jpeg({ quality: 95 }).toFile(to);
}

const QUARTER_TURNS: Record<number, number> = { 3: 180, 6: 90, 8: 270 };

async function renderTile(path: string, view: SheetFrame['view'], layout: Layout): Promise<Buffer> {
  const image = readFileSync(path);
  const { width = 0, height = 0, orientation = 1 } = await sharp(image).metadata();
  let pipeline = sharp(image);

  const focus = view === 'focus' ? focusPoint(image) : null;
  const region = typeof view === 'object' ? view : focus && { ...focus, width: FOCUS_CROP_WIDTH };
  if (region) {
    const w = Math.min(Math.round(region.width), width);
    const h = Math.min(Math.round((region.width * layout.tileHeight) / layout.tileWidth), height);
    const clamp = (center: number, size: number, limit: number) =>
      Math.round(Math.max(0, Math.min(limit - size, center - size / 2)));
    pipeline = pipeline.extract({ left: clamp(region.x * width, w, width), top: clamp(region.y * height, h, height), width: w, height: h });
  }
  // The crop is in sensor coordinates, so the frame is turned upright after it.
  const upright = await pipeline.rotate(QUARTER_TURNS[orientation] ?? 0).toBuffer();
  return sharp(upright)
    .resize(layout.tileWidth, layout.tileHeight, { fit: 'contain', background: '#333' })
    .toBuffer();
}

export function labelTile(text: string, width: number): Buffer {
  const safe = text.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return Buffer.from(
    `<svg width="${width}" height="${LABEL_HEIGHT}"><rect width="100%" height="100%" fill="#111"/>` +
      `<text x="6" y="19" font-family="Helvetica" font-size="18" fill="#fff">${safe}</text></svg>`,
  );
}

/**
 * Renders frames onto numbered sheets, `<prefix>-1.jpg` and up. Frames whose
 * original is unavailable are left off and returned as `missing`.
 */
export async function renderSheets(
  frames: SheetFrame[],
  source: SheetSource,
  prefix: string,
): Promise<{ sheets: string[]; missing: PhotoAsset[] }> {
  mkdirSync(source.cacheDir, { recursive: true });
  const layout = frames.every((f) => f.view === 'focus') ? FOCUS_LAYOUT : LOOK_LAYOUT;
  const missing: PhotoAsset[] = [];
  const located = frames.flatMap((frame) => {
    const path = frame.path ?? locate(frame.asset, source);
    if (path) return [{ ...frame, path }];
    missing.push(frame.asset);
    return [];
  });

  const perSheet = layout.columns * layout.rows;
  const sheets: string[] = [];
  // One sheet at a time: its tiles decode in parallel, and memory stays bounded.
  for (let start = 0; start < located.length; start += perSheet) {
    const page = located.slice(start, start + perSheet);
    const tiles = await Promise.all(page.map((f) => renderTile(f.path, f.view, layout)));
    const rowHeight = layout.tileHeight + LABEL_HEIGHT;
    const path = `${prefix}-${sheets.length + 1}.jpg`;
    await sharp({
      create: {
        width: layout.columns * layout.tileWidth,
        height: Math.ceil(page.length / layout.columns) * rowHeight,
        channels: 3,
        background: '#333',
      },
    })
      .composite(
        tiles.flatMap((tile, i) => {
          const left = (i % layout.columns) * layout.tileWidth;
          const top = Math.floor(i / layout.columns) * rowHeight;
          return [
            { input: labelTile(page[i]!.label, layout.tileWidth), left, top },
            { input: tile, left, top: top + LABEL_HEIGHT },
          ];
        }),
      )
      .jpeg({ quality: 88 })
      .toFile(path);
    sheets.push(path);
  }
  return { sheets, missing };
}
