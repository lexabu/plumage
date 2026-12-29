/**
 * The standard edit for a photo that will be shared: crop, lift the shadows,
 * sharpen lightly. It only changes pixels the camera recorded, which is what
 * eBird allows; never add AI enhancement, upscaling or object removal here.
 */

import { statSync } from 'node:fs';
import sharp from 'sharp';

export interface Edit {
  /** Centre of the crop and its width, as fractions of the upright photo. */
  x: number;
  y: number;
  width: number;
  /** Shadow lift: 1 leaves the tones alone, 1.3 is a clear lift. */
  tone: number;
  /** Crop shape as width / height. Defaults to 3:2 the way the photo was held. */
  aspect?: number;
}

/** Writes the edited photo without its metadata, so no location leaves with it. */
export async function editPhoto(source: string, out: string, edit: Edit): Promise<void> {
  // By file, not by name: the disk may treat A.JPG and a.jpg as one file.
  if (statSync(out, { throwIfNoEntry: false })?.ino === statSync(source).ino) throw new Error('Write the edit to a new file, so the original stays as it was');
  if (!/\.jpe?g$/i.test(out)) throw new Error('The edit is a JPEG; name it .jpg or .jpeg');
  const inFrame = [edit.x, edit.y].every((v) => v >= 0 && v <= 1) && edit.width > 0 && edit.width <= 1;
  if (!inFrame) throw new Error('x, y and width are fractions of the photo, from 0 to 1');
  if (!(edit.tone >= 1 && edit.tone <= 2)) throw new Error('tone goes from 1 to 2');

  // Upright first, so the crop is in the coordinates a viewer sees.
  const { data, info } = await sharp(source).rotate().toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const aspect = edit.aspect ?? (info.width > info.height ? 3 / 2 : 2 / 3);
  const width = Math.round(Math.min(edit.width * info.width, info.height * aspect));
  const height = Math.min(info.height, Math.round(width / aspect));
  const start = (centre: number, size: number, limit: number) => Math.round(Math.max(0, Math.min(limit - size, centre * limit - size / 2)));

  const crop = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .extract({ left: start(edit.x, width, info.width), top: start(edit.y, height, info.height), width, height })
    .raw()
    .toBuffer();
  liftShadows(crop, edit.tone);
  await sharp(crop, { raw: { width, height, channels: 3 } }).sharpen({ sigma: 1, m1: 0.4, m2: 1 }).jpeg({ quality: 95 }).toFile(out);
}

/** Scales each pixel by its brightness, so colors keep their hue and whites stay put. */
function liftShadows(rgb: Buffer, tone: number): void {
  for (let i = 0; i < rgb.length; i += 3) {
    const [r, g, b] = [rgb[i]!, rgb[i + 1]!, rgb[i + 2]!];
    const luminance = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    if (luminance === 0) continue;
    const gain = Math.min((255 * (luminance / 255) ** (1 / tone)) / luminance, 255 / Math.max(r, g, b));
    for (let c = 0; c < 3; c++) rgb[i + c] = Math.round(rgb[i + c]! * gain);
  }
}
