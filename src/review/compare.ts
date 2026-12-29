/** Draws the photo before and after an edit, side by side, for the owner to judge. */

import { renameSync } from 'node:fs';
import sharp from 'sharp';

import { LABEL_HEIGHT, labelTile } from '../photos/sheets.ts';

const PANEL = { width: 1000, height: 1000 };

export async function compare(panels: { file: string; label: string }[], out: string): Promise<void> {
  const tiles = await Promise.all(
    panels.map(({ file }) => sharp(file).rotate().resize({ ...PANEL, fit: 'inside' }).toBuffer({ resolveWithObject: true })),
  );
  const height = Math.max(...tiles.map((t) => t.info.height));
  // Under its own name only once it is whole: an edit counts as finished when this file exists.
  const partial = `${out}.partial`;
  await sharp({ create: { width: PANEL.width * panels.length, height: height + LABEL_HEIGHT, channels: 3, background: '#333' } })
    .composite(
      tiles.flatMap(({ data, info }, i) => [
        { input: labelTile(panels[i]!.label, PANEL.width), left: i * PANEL.width, top: 0 },
        { input: data, left: i * PANEL.width + Math.floor((PANEL.width - info.width) / 2), top: LABEL_HEIGHT + Math.floor((height - info.height) / 2) },
      ]),
    )
    .jpeg({ quality: 90 })
    .toFile(partial);
  renameSync(partial, out);
}
