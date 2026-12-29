import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

import { focusPoint } from '../src/photos/focus.ts';
import type { PhotoAsset } from '../src/photos/library.ts';
import { copyWithoutCaption, renderSheets, type SheetFrame } from '../src/photos/sheets.ts';

/** A little-endian TIFF directory with one entry whose value sits at `value`. */
function directory(tag: number, type: number, count: number, value: number): Buffer {
  const b = Buffer.alloc(18);
  b.writeUInt16LE(1, 0);
  b.writeUInt16LE(tag, 2);
  b.writeUInt16LE(type, 4);
  b.writeUInt32LE(count, 6);
  b.writeUInt32LE(value, 10);
  return b;
}

/** Wraps a JPEG with a Sony-style EXIF block that carries a focus point. */
function withFocus(jpeg: Buffer, location: [number, number, number, number]): Buffer {
  const values = Buffer.alloc(8);
  location.forEach((v, i) => values.writeUInt16LE(v, i * 2));
  const tiff = Buffer.concat([
    Buffer.from([0x49, 0x49, 42, 0, 8, 0, 0, 0]),
    directory(0x8769, 4, 1, 26),
    directory(0x927c, 7, 26, 44),
    directory(0x2027, 3, 4, 62),
    values,
  ]);
  const head = Buffer.alloc(4);
  head.writeUInt16BE(0xffe1, 0);
  head.writeUInt16BE(tiff.length + 8, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, Buffer.from('Exif\0\0', 'latin1'), tiff, jpeg.subarray(2)]);
}

/** Blue 4000x2600 frame with a red 300 px square at (3000, 700). */
async function photo(): Promise<Buffer> {
  const bird = await sharp({ create: { width: 300, height: 300, channels: 3, background: '#f00' } }).png().toBuffer();
  return sharp({ create: { width: 4000, height: 2600, channels: 3, background: '#00f' } })
    .composite([{ input: bird, left: 2850, top: 550 }])
    .jpeg()
    .toBuffer();
}

test('focus point is read from maker notes, and absent ones are null', async () => {
  const plain = await photo();
  assert.deepEqual(focusPoint(withFocus(plain, [4000, 2600, 3000, 700])), { x: 3000 / 4000, y: 700 / 2600 });
  // The recorded frame can be larger than the file.
  assert.deepEqual(focusPoint(withFocus(plain, [8000, 5200, 6000, 1400])), { x: 3000 / 4000, y: 700 / 2600 });
  assert.equal(focusPoint(plain), null);
  assert.equal(focusPoint(withFocus(plain, [0, 0, 0, 0])), null);
});

test('a focus tile centers on the bird; missing originals are reported', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-test-'));
  try {
    writeFileSync(join(dir, 'A.jpeg'), withFocus(await photo(), [4000, 2600, 3000, 700]));
    const asset = (uuid: string): PhotoAsset => ({
      uuid,
      filename: `${uuid}.jpeg`,
      directory: null,
      originalFilename: `${uuid}.JPG`,
      takenAt: '2020-01-01 09:00:00',
      createdAt: 0, latitude: null,
      longitude: null,
      description: null,
      favorite: false,
    });
    const frames = ['A', 'B'].map((u): SheetFrame => ({ asset: asset(u), label: u, view: 'focus' }));
    const source = { originalsDir: dir, cacheDir: join(dir, 'cache'), exportMissing: false };
    const { sheets, missing } = await renderSheets(frames, source, join(dir, 'sheet'));

    assert.deepEqual(missing.map((m) => m.uuid), ['B']);
    const given = await renderSheets([{ asset: asset('B'), label: 'B', view: 'full', path: join(dir, 'A.jpeg') }], source, join(dir, 'given'));
    assert.deepEqual([given.sheets.length, given.missing.length], [1, 0]);
    assert.equal(sheets.length, 1);
    // Tile center, below the label strip.
    const { data } = await sharp(sheets[0]!).extract({ left: 245, top: 221, width: 10, height: 10 }).raw().toBuffer({ resolveWithObject: true });
    assert.ok(data[0]! > 200 && data[2]! < 60, `expected red at the center, got ${data[0]},${data[1]},${data[2]}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a copy drops the caption and keeps the camera data', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-test-'));
  try {
    const from = join(dir, 'from.jpeg');
    await sharp(await photo()).withExif({ IFD0: { ImageDescription: 'private note', Make: 'SONY' } }).jpeg().toFile(from);
    await copyWithoutCaption(from, join(dir, 'to.jpeg'));
    const text = readFileSync(join(dir, 'to.jpeg'), 'latin1');
    assert.deepEqual([text.includes('private note'), text.includes('SONY')], [false, true]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
