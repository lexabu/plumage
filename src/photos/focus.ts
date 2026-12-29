/**
 * Reads where the camera focused.
 *
 * Sony bodies record the focus point in their maker notes. On a bird photo that
 * is almost always the bird, so a crop around it shows field marks that vanish
 * when the whole frame is scaled down.
 */

/** Fractions of the frame, so a resized copy keeps the same point. */
export interface FocusPoint {
  x: number;
  y: number;
}

const EXIF_IFD = 0x8769;
const MAKER_NOTE = 0x927c;
/** Sony FocusLocation: image width, image height, x, y. */
const SONY_FOCUS_LOCATION = 0x2027;

/** The TIFF block inside a JPEG's EXIF segment. */
function exifBlock(jpeg: Buffer): Buffer | null {
  let at = 2;
  while (at + 4 <= jpeg.length) {
    const marker = jpeg.readUInt16BE(at);
    const length = jpeg.readUInt16BE(at + 2);
    if (marker === 0xffe1 && jpeg.toString('latin1', at + 4, at + 8) === 'Exif') {
      return jpeg.subarray(at + 10, at + 2 + length);
    }
    // Image data follows; no EXIF segment can come after it.
    if (marker === 0xffda || marker >> 8 !== 0xff) return null;
    at += 2 + length;
  }
  return null;
}

/**
 * The focus point on the unrotated image, or null when the photo
 * carries none (another brand, a stripped file, manual focus).
 */
export function focusPoint(jpeg: Buffer): FocusPoint | null {
  const tiff = exifBlock(jpeg);
  if (!tiff) return null;
  const little = tiff.toString('latin1', 0, 2) === 'II';
  const u16 = (o: number) => (little ? tiff.readUInt16LE(o) : tiff.readUInt16BE(o));
  const u32 = (o: number) => (little ? tiff.readUInt32LE(o) : tiff.readUInt32BE(o));
  /** Value (or offset to it) of one directory entry. */
  const entry = (directory: number, tag: number): number | null => {
    const count = u16(directory);
    for (let i = 0; i < count; i += 1) {
      const at = directory + 2 + i * 12;
      if (u16(at) === tag) return u32(at + 8);
    }
    return null;
  };

  try {
    const exif = entry(u32(4), EXIF_IFD);
    if (exif === null) return null;
    let notes = entry(exif, MAKER_NOTE);
    if (notes === null) return null;
    // Some bodies put a 12-byte "SONY DSC" header before the directory.
    if (tiff.toString('latin1', notes, notes + 4) === 'SONY') notes += 12;
    const location = entry(notes, SONY_FOCUS_LOCATION);
    if (location === null) return null;
    const [width, height, x, y] = [0, 2, 4, 6].map((o) => u16(location + o)) as [number, number, number, number];
    return x > 0 && y > 0 && x < width && y < height ? { x: x / width, y: y / height } : null;
  } catch (error) {
    // Another brand's maker notes are not a directory, so offsets run off the end.
    if (error instanceof RangeError) return null;
    throw error;
  }
}
