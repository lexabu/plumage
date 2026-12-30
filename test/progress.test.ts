import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import sharp from 'sharp';

import type { PhotoRecord } from '../src/db/types.ts';
import type { PhotoAsset } from '../src/photos/library.ts';
import { standings } from '../src/review/progress.ts';
import { addPhoto, createTables } from './photos-database.ts';

const photo = (uuid: string, commonName: string): PhotoRecord => ({
  uuid, originalFilename: `${uuid}.JPG`, takenAt: '2026-08-23 08:00:00', commonName, scientificName: null,
  sex: 'unknown', qualifierRaw: null, locationId: null, notes: [], conservationStatus: null,
  confidence: 'high', sightingId: null,
});
const asset = (uuid: string, name = uuid): PhotoAsset => ({
  uuid, filename: `${uuid}.jpeg`, directory: '0', originalFilename: `${name}.JPG`, takenAt: '2026-08-23 08:00:00',
  createdAt: 0, latitude: null, longitude: null, description: null, favorite: false,
});

/** Osprey only: `a` and its Photos duplicate `dup`, another shot `b`, approved edits of `a`, and of its first edit (`again`). */
function osprey(marks: { chosen: string[]; edited?: string[]; approved?: string[]; again?: string[] }): string[] {
  const again = marks.again ?? [];
  const approved = [...(marks.approved ?? []), ...again];
  const assets = [asset('a', 'DSC1'), asset('dup', 'DSC1'), asset('b', 'DSC2'), ...approved.map((u) => asset(u, `Osprey - ${u}`))];
  const { birds } = standings(assets, [photo('a', 'Osprey'), photo('b', 'Osprey')], {
    chosen: new Set(marks.chosen), editedInPhotos: new Set(marks.edited), originals: new Map(approved.map((u) => [u, again.includes(u) ? 'e1' : 'a'])),
  });
  return birds.flatMap(({ step, choices }) => [step, ...choices.map((c) => c.photo.uuid)]);
}

test('a bird goes from choosing, to editing, to done', () => {
  assert.deepEqual(osprey({ chosen: [] }), ['choose']);
  assert.deepEqual(osprey({ chosen: [], edited: ['a'] }), ['choose'], 'an edit alone is not a choice');
  assert.deepEqual(osprey({ chosen: ['a'] }), ['edit', 'a']);
  assert.deepEqual(osprey({ chosen: ['a'], approved: ['e1'] }), ['done', 'e1'], 'the keyword stayed on the original');
  assert.deepEqual(osprey({ chosen: ['e1'], approved: ['e1'] }), ['done', 'e1']);
});

test('an edit made in Photos counts, on the original or its duplicate', () => {
  assert.deepEqual(osprey({ chosen: ['a', 'dup'], edited: ['a'] }), ['done', 'a']);
  assert.deepEqual(osprey({ chosen: ['a'], edited: ['dup'] }), ['done', 'dup']);
  assert.deepEqual(osprey({ chosen: ['a'], edited: ['a'], approved: ['e1'] }), ['done', 'e1'], 'the approved edit is the newer one');
  assert.deepEqual(osprey({ chosen: ['dup'], edited: ['dup'], approved: ['e1'] }), ['done', 'dup'], 'the keyword is on another edit');
});

test('two shots or two edits wait for the owner, and the keyword settles it', () => {
  assert.deepEqual(osprey({ chosen: ['a', 'b'] }), ['several', 'a', 'b']);
  assert.deepEqual(osprey({ chosen: ['a'], approved: ['e1', 'e2'] }), ['several', 'e1', 'e2']);
  assert.deepEqual(osprey({ chosen: ['a', 'e2'], approved: ['e1', 'e2'] }), ['done', 'e2']);
});

test('an edit of an edit still belongs to its bird, and replaces the first', () => {
  for (const chosen of [['a'], ['e1'], ['e2'], ['e1', 'e2']]) assert.deepEqual(osprey({ chosen, approved: ['e1'], again: ['e2'] }), ['done', 'e2']);
});

test('deleting an edit that was itself edited does not settle a choice', () => {
  const marks = { chosen: new Set(['a']), editedInPhotos: new Set<string>(), originals: new Map([['e1', 'a'], ['e2', 'e1'], ['e3', 'a']]) };
  for (const present of [['a', 'e1', 'e2', 'e3'], ['a', 'e2', 'e3']]) {
    const { birds } = standings(present.map((u) => asset(u)), [photo('a', 'Osprey')], marks);
    assert.deepEqual(birds.map((b) => [b.step, b.choices.map((c) => c.photo.uuid)]), [['several', ['e2', 'e3']]]);
  }
});

test('a chosen photo with no bird name is reported', () => {
  const { birds, unnamed } = standings([asset('z')], [], { chosen: new Set(['z']), editedInPhotos: new Set(), originals: new Map() });
  assert.deepEqual([birds, unnamed.map((p) => p.uuid)], [[], ['z']]);
});

test('progress and export follow the keyword from the original to its approved edit', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-progress-'));
  const PHOTO = 'AAAAAAAA-0000-4000-8000-000000000001';
  try {
    mkdirSync(join(dir, 'database'));
    const db = new DatabaseSync(join(dir, 'database', 'Photos.sqlite'));
    createTables(db);
    addPhoto(db, { uuid: PHOTO, file: 'DSC00001.JPG', taken: 800_000_000, caption: "Anna's Hummingbird (Calypte anna)\nTest Park\nPink throat.", keywords: ['AA'] });
    addPhoto(db, { uuid: 'B', file: 'DSC00002.JPG', taken: 800_000_100, caption: 'Verdin (Auriparus flaviceps)\nTest Park\nYellow head.' });
    db.close();
    const env = { ...process.env, PLUMAGE_CONFIG_DIR: dir, PLUMAGE_PHOTOS_LIBRARY: dir, PLUMAGE_PICK_KEYWORD: 'AA' };
    const plumage = async (...args: string[]) =>
      (await promisify(execFile)(process.execPath, ['--import', join(import.meta.dirname, 'fake-library.ts'), join(import.meta.dirname, '../src/cli.ts'), ...args], { env })).stdout;
    const out = join(dir, 'final');

    await plumage('rebuild-db');
    assert.match(await plumage('review', 'progress'), /AA: 0 of 2 birds done\n  To edit +Anna's Hummingbird \| DSC00001 \| A{8}[^]*To choose \(1\)  Verdin\nNext: Anna's Hummingbird\n/);
    assert.match(await plumage('review', 'export', out), /^Left out, not finished:\n  To edit +Anna's Hummingbird[^]*To choose \(1\)  Verdin\n$/);

    await plumage('review', 'start', PHOTO);
    await plumage('review', 'edit', PHOTO, '0.5,0.5,0.4');
    await plumage('review', 'approve', PHOTO, '--edit', '1');
    assert.match(await plumage('review', 'progress', '--keyword', 'AA', '--keyword', 'IG'), /AA: 1 of 2 birds done[^]*IG: 0 of 2 birds done[^]*Next: Anna's Hummingbird/);
    assert.match(await plumage('review', 'progress'), /Next: Verdin\n$/);

    assert.equal(await plumage('review', 'export', out), `Anna's Hummingbird | DSC00001 | ${PHOTO} | ${join(out, 'annas-hummingbird.jpg')}\nLeft out, not finished:\n  To choose (1)  Verdin\n`);
    assert.deepEqual(readdirSync(out), ['annas-hummingbird.jpg']);
    const { exif, icc } = await sharp(join(out, 'annas-hummingbird.jpg')).metadata();
    assert.deepEqual([exif, icc], [undefined, undefined]);
    const { channels } = await sharp(join(out, 'annas-hummingbird.jpg')).stats();
    assert.ok(channels[1]!.mean > channels[0]!.mean, 'the approved copy is green; the photo in Photos is orange');
    await assert.rejects(plumage('review', 'export', out), /is not empty/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
