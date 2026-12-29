import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

import { editPhoto, type Edit } from '../src/photos/edit.ts';

test('an edit crops to shape, lifts shadows, keeps white and drops metadata', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-edit-'));
  try {
    const source = join(dir, 'in.jpg');
    const out = join(dir, 'out.jpg');
    const white = await sharp({ create: { width: 300, height: 400, channels: 3, background: '#fff' } }).png().toBuffer();
    await sharp({ create: { width: 600, height: 400, channels: 3, background: '#404040' } })
      .composite([{ input: white, left: 300, top: 0 }]).withExif({ IFD0: { Copyright: 'private' } }).jpeg({ quality: 100 }).toFile(source);

    await editPhoto(source, out, { x: 0.5, y: 0.5, width: 0.4, tone: 1.3, aspect: 4 / 5 });
    const meta = await sharp(out).metadata();
    assert.deepEqual([meta.width, meta.height, meta.exif], [240, 300, undefined]);
    const { data } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number) => data[(150 * 240 + x) * 3]!;
    assert.ok(at(20) > 75, `dark side lifted, got ${at(20)}`);
    assert.ok(at(220) >= 254, `white kept, got ${at(220)}`);

    const edit = { x: 0.5, y: 0.5, width: 0.4, tone: 1 };
    await assert.rejects(editPhoto(source, source, edit), /new file/);
    linkSync(source, join(dir, 'same.jpg'));
    await assert.rejects(editPhoto(source, join(dir, 'same.jpg'), edit), /new file/);
    await assert.rejects(editPhoto(source, join(dir, 'out.png'), edit), /JPEG/);
    await assert.rejects(editPhoto(source, out, { x: 2, y: 0.5, width: 0.4, tone: 1 }), /fractions/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** The average color of a flat photo after an edit of its middle. */
async function flat(color: string, changes: Partial<Edit>): Promise<number[]> {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-edit-'));
  try {
    await sharp({ create: { width: 300, height: 200, channels: 3, background: color } }).png().toFile(join(dir, 'in.png'));
    await editPhoto(join(dir, 'in.png'), join(dir, 'out.jpg'), { x: 0.5, y: 0.5, width: 0.4, tone: 1, ...changes });
    const { channels } = await sharp(join(dir, 'out.jpg')).stats();
    return channels.map((c) => Math.round(c.mean));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const near = (actual: number[], expected: number[]) =>
  assert.ok(actual.every((v, i) => Math.abs(v - expected[i]!) <= 2), `${actual} is not ${expected}`);

test('each adjustment moves light and color the way it says', async () => {
  near(await flat('#506070', {}), [80, 96, 112]);
  assert.ok((await flat('#808080', { exposure: 0.5 }))[0]! > 140);
  assert.ok((await flat('#808080', { exposure: -0.5 }))[0]! < 115);
  assert.ok((await flat('#404040', { contrast: 0.5 }))[0]! < 60);
  assert.ok((await flat('#c8c8c8', { contrast: 0.5 }))[0]! > 204);
  assert.ok((await flat('#d8d8d8', { highlights: 1 }))[0]! < 200);
  near(await flat('#404040', { highlights: 1 }), [64, 64, 64]);
  const [r, , b] = await flat('#808080', { warmth: 0.5 });
  assert.ok(r! > 132 && b! < 124);
  const [gr, gg, gb] = await flat('#506070', { color: 0 });
  assert.ok(gr === gg && gg === gb);
});

test('white stays white and black stays black at every strength', async () => {
  for (const changes of [{ highlights: 1 }, { contrast: 1 }, { contrast: -1 }, { tone: 2 }, { exposure: 2 }]) {
    near(await flat('#ffffff', changes), [255, 255, 255]);
    near(await flat('#000000', changes), [0, 0, 0]);
  }
});

test('straightening keeps the crop on its subject and never shows an empty corner', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-edit-'));
  try {
    const source = join(dir, 'in.png');
    const out = join(dir, 'out.jpg');
    const bird = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#f00' } }).png().toBuffer();
    // Off centre at 0.75, 0.3 of a 900 x 600 photo.
    await sharp({ create: { width: 900, height: 600, channels: 3, background: '#fff' } }).composite([{ input: bird, left: 655, top: 160 }]).toFile(source);
    await editPhoto(source, out, { x: 0.75, y: 0.3, width: 0.2, tone: 1, straighten: 10 });
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)];
    near(at(info.width / 2, info.height / 2), [254, 0, 0]);
    near(at(2, 2), [255, 255, 255]);
    await assert.rejects(editPhoto(source, out, { x: 0.5, y: 0.5, width: 1, tone: 1, straighten: 5 }), /past the edge/);
    await assert.rejects(editPhoto(source, out, { x: 0.5, y: 0.5, width: 0.4, tone: 1, exposure: 9 }), /exposure goes from -2 to 2/);
    await assert.rejects(editPhoto(source, out, { x: 0.5, y: 0.5, width: 0.4, tone: 1, color: NaN }), /color goes from/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
