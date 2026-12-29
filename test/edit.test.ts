import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';

import { editPhoto } from '../src/photos/edit.ts';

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
