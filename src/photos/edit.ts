/**
 * The edit for a photo that will be shared: crop, straighten, light, color and
 * light sharpening. It only changes pixels the camera recorded, which is what
 * eBird allows; never add AI enhancement, upscaling or object removal here.
 */

import { statSync } from 'node:fs';
import sharp from 'sharp';

export interface Edit {
  /** Centre of the crop and its width, as fractions of the upright photo. */
  x: number;
  y: number;
  width: number;
  /** Crop shape as width / height. Defaults to 3:2 the way the photo was held. */
  aspect?: number;
  /** Shadow lift: 1 leaves the tones alone, 1.3 is a clear lift. */
  tone: number;
  /** Degrees to turn the photo, clockwise. */
  straighten?: number;
  /** Stops of light, as on a camera. */
  exposure?: number;
  contrast?: number;
  /** How far to pull bright areas down; pure white stays white. */
  highlights?: number;
  /** Above 0 is warmer, below 0 is cooler. */
  warmth?: number;
  /** 1 leaves the color alone, 0 is gray. */
  color?: number;
  /** 1 is the usual light sharpening, 0 is none. */
  sharpness?: number;
}

export type Adjustment = Exclude<keyof Edit, 'x' | 'y' | 'width' | 'aspect'>;

/** Allowed range of each adjustment, and the value that changes nothing (or, for sharpness, the usual one). */
export const ADJUSTMENTS: Record<Adjustment, { min: number; max: number; usual: number }> = {
  tone: { min: 1, max: 2, usual: 1 },
  straighten: { min: -15, max: 15, usual: 0 },
  exposure: { min: -2, max: 2, usual: 0 },
  contrast: { min: -1, max: 1, usual: 0 },
  highlights: { min: 0, max: 1, usual: 0 },
  warmth: { min: -1, max: 1, usual: 0 },
  color: { min: 0, max: 2, usual: 1 },
  sharpness: { min: 0, max: 2, usual: 1 },
};

type Settings = Record<Adjustment, number>;

function settingsOf(edit: Edit): Settings {
  const entries = Object.entries(ADJUSTMENTS).map(([name, { min, max, usual }]) => {
    const value = edit[name as Adjustment] ?? usual;
    if (!(value >= min && value <= max)) throw new Error(`${name} goes from ${min} to ${max}`);
    return [name, value];
  });
  return Object.fromEntries(entries) as Settings;
}

/** Writes the edited photo without its metadata, so no location leaves with it. */
export async function editPhoto(source: string, out: string, edit: Edit): Promise<void> {
  // By file, not by name: the disk may treat A.JPG and a.jpg as one file.
  if (statSync(out, { throwIfNoEntry: false })?.ino === statSync(source).ino) throw new Error('Write the edit to a new file, so the original stays as it was');
  if (!/\.jpe?g$/i.test(out)) throw new Error('The edit is a JPEG; name it .jpg or .jpeg');
  const inFrame = [edit.x, edit.y].every((v) => v >= 0 && v <= 1) && edit.width > 0 && edit.width <= 1;
  if (!inFrame) throw new Error('x, y and width are fractions of the photo, from 0 to 1');
  const settings = settingsOf(edit);

  // Upright first, so the crop is in the coordinates a viewer sees.
  const upright = await sharp(source).rotate().toColourspace('srgb').removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const size = { width: upright.info.width, height: upright.info.height };
  const aspect = edit.aspect ?? (size.width > size.height ? 3 / 2 : 2 / 3);
  const width = Math.round(Math.min(edit.width * size.width, size.height * aspect));
  const height = Math.min(size.height, Math.round(width / aspect));

  const { data, info } = settings.straighten === 0
    ? upright
    : await sharp(upright.data, { raw: { ...size, channels: 3 } }).rotate(settings.straighten).raw().toBuffer({ resolveWithObject: true });
  const centre = turned({ x: (edit.x - 0.5) * size.width, y: (edit.y - 0.5) * size.height }, settings.straighten);
  const start = (offset: number, length: number, limit: number) => Math.round(Math.max(0, Math.min(limit - length, limit / 2 + offset - length / 2)));
  const left = start(centre.x, width, info.width);
  const top = start(centre.y, height, info.height);
  if (settings.straighten !== 0) requireInside({ left, top, width, height }, info, size, settings.straighten);

  const crop = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
    .extract({ left, top, width, height })
    .raw()
    .toBuffer();
  adjust(crop, settings);
  const finished = sharp(crop, { raw: { width, height, channels: 3 } });
  if (settings.sharpness > 0) finished.sharpen({ sigma: 1, m1: 0.4 * settings.sharpness, m2: settings.sharpness });
  await finished.jpeg({ quality: 95 }).toFile(out);
}

/** A point measured from the photo's centre, after turning the photo clockwise. */
function turned(point: { x: number; y: number }, degrees: number): { x: number; y: number } {
  const angle = (degrees * Math.PI) / 180;
  return { x: point.x * Math.cos(angle) - point.y * Math.sin(angle), y: point.x * Math.sin(angle) + point.y * Math.cos(angle) };
}

/** Turning a photo leaves empty corners. A crop may not reach one: filling it would mean inventing picture. */
function requireInside(
  crop: { left: number; top: number; width: number; height: number },
  canvas: { width: number; height: number },
  photo: { width: number; height: number },
  degrees: number,
): void {
  for (const x of [crop.left, crop.left + crop.width]) {
    for (const y of [crop.top, crop.top + crop.height]) {
      const corner = turned({ x: x - canvas.width / 2, y: y - canvas.height / 2 }, -degrees);
      if (Math.abs(corner.x) > photo.width / 2 - 1 || Math.abs(corner.y) > photo.height / 2 - 1) {
        throw new Error('Turned this far, the crop runs past the edge of the photo. Use a smaller width, move it inward, or straighten less');
      }
    }
  }
}

/** Where a brightness from 0 to 1 ends up. Black stays black and tones keep their order; only lower exposure darkens white. */
function toneCurve(brightness: number, { exposure, tone, highlights, contrast }: Settings): number {
  let v = Math.min(1, brightness * 2 ** (exposure / 2.2));
  v **= 1 / tone;
  const bright = Math.max(0, v * 2 - 1);
  v -= highlights * 1.2 * bright ** 2 * (1 - bright);
  return v + contrast * (v * v * (3 - 2 * v) - v);
}

/** Changes light and color in place. Pixels are scaled by brightness, so colors keep their hue. */
function adjust(rgb: Buffer, settings: Settings): void {
  const gains = Array.from({ length: 256 }, (_, level) => (level === 0 ? 1 : (255 * toneCurve(level / 255, settings)) / level));
  const [red, blue] = [1 + 0.15 * settings.warmth, 1 - 0.15 * settings.warmth];
  const luminance = (r: number, g: number, b: number) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  for (let i = 0; i < rgb.length; i += 3) {
    const pixel = [rgb[i]! * red, rgb[i + 1]!, rgb[i + 2]! * blue] as const;
    const level = luminance(...pixel);
    const gain = Math.min(gains[Math.min(255, Math.round(level))]!, 255 / Math.max(...pixel, 1));
    for (let c = 0; c < 3; c++) {
      const gray = level * gain;
      rgb[i + c] = Math.max(0, Math.min(255, Math.round(gray + (pixel[c]! * gain - gray) * settings.color)));
    }
  }
}
