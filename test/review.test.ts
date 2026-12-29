import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import sharp from 'sharp';

import { PhotosLibrary } from '../src/photos/library.ts';
import { addPhoto, COPY, createTables } from './photos-database.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const FAKE = join(import.meta.dirname, 'fake-library.ts');
const PHOTO = 'AAAAAAAA-0000-4000-8000-000000000001';

interface Bench {
  dir: string;
  database: string;
  review: (args: string[], env?: Record<string, string>) => Promise<string>;
}

async function withLibrary(photo: { editedAt?: number }, run: (bench: Bench) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-review-'));
  try {
    mkdirSync(join(dir, 'database'));
    const database = join(dir, 'database', 'Photos.sqlite');
    const db = new DatabaseSync(database);
    createTables(db);
    addPhoto(db, {
      uuid: PHOTO, file: 'DSC00001.JPG', taken: 800_000_000, caption: 'Verdin (Auriparus flaviceps)\nTest Park\nYellow head.',
      keywords: ['My Pick'], albums: ['Verdin', 'Trip'], ...photo,
    });
    db.close();
    const base = { ...process.env, PLUMAGE_CONFIG_DIR: dir, PLUMAGE_PHOTOS_LIBRARY: dir, FAKE_SELECTION: `${PHOTO}/L0/001\n` };
    await run({
      dir, database,
      review: async (args, env) => (await promisify(execFile)(process.execPath, ['--import', FAKE, CLI, 'review', ...args], { env: { ...base, ...env } })).stdout,
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const details = (database: string, uuid: string) => {
  const library = PhotosLibrary.open(database);
  try {
    return library.details(uuid);
  } finally {
    library.close();
  }
};
const log = (dir: string) => readFileSync(join(dir, 'review-log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);

test('a review edits a duplicate, imports only the approved edit, and leaves the original alone', () =>
  withLibrary({ editedAt: 1 }, async ({ dir, database, review }) => {
    const before = details(database, PHOTO);
    assert.match(await review(['start']), /Verdin\n[^]*DSC00001[^]*Trip, Verdin[^]*My Pick[^]*already has an edit/);
    const folder = join(dir, 'work', 'review', PHOTO);
    const exported = readFileSync(join(folder, 'original', `${PHOTO}.jpeg`));

    await review(['edit', PHOTO, '0.5,0.5,0.4', '--exposure', '0.3']);
    assert.match(await review(['edit', PHOTO, '0.5,0.5,0.3', '--warmth=-0.2']), /Edit 2: .*compare-2\.jpg/);
    // Both start from the camera original, which is green; Photos shows an edit that is orange.
    for (const n of [1, 2]) {
      const { channels } = await sharp(join(folder, `edit-${n}.jpg`)).stats();
      assert.ok(channels[1]!.mean > channels[0]!.mean, `edit ${n} started from the original`);
    }
    const left = await sharp(join(folder, 'compare-2.jpg')).extract({ left: 400, top: 200, width: 50, height: 50 }).toBuffer();
    assert.ok((await sharp(left).stats()).channels[0]!.mean > 140, 'the left side is what Photos shows now');
    assert.deepEqual(readFileSync(join(folder, 'original', `${PHOTO}.jpeg`)), exported);
    assert.equal(details(database, COPY), null, 'nothing is imported before approval');

    assert.match(await review(['approve', PHOTO, '--edit', '2']), /Verdin - DSC00001 - edit 2\.jpg[^]*did not change/);
    assert.deepEqual(details(database, PHOTO), before);
    const copy = details(database, COPY)!;
    assert.deepEqual([copy.takenAt, copy.keywords, copy.description, copy.albums], [before!.takenAt, ['Edited Copy'], null, []]);
    assert.deepEqual(readFileSync(join(dir, 'imported.jpg')), readFileSync(join(folder, 'edit-2.jpg')));

    await assert.rejects(review(['approve', PHOTO, '--edit', '2']), /already in Photos/);
    assert.match(await review(['list']), /^Verdin \| DSC00001 \| .*edit-2\.jpg\n$/);
    // Starting again keeps the earlier edits, so an approved one is not lost or renumbered.
    await review(['start', PHOTO]);
    assert.match(await review(['edit', PHOTO, '0.5,0.5,0.5']), /Edit 3/);
  }));

test("the owner's words are kept with the album and file name, and Photos is not touched", () =>
  withLibrary({}, async ({ dir, database, review }) => {
    const before = details(database, PHOTO);
    await review(['start']);
    await review(['edit', PHOTO, '0.5,0.5,0.4']);
    await review(['note', PHOTO, 'too', 'tight', '--edit', '1']);
    assert.match(await review(['wrong-bird', PHOTO, 'Bushtit']), /is Bushtit, not Verdin/);
    const about = { uuid: PHOTO, frame: 'DSC00001', bird: 'Verdin', albums: ['Trip', 'Verdin'] };
    assert.deepEqual(log(dir).map(({ at, ...entry }) => entry), [
      { ...about, kind: 'feedback', edit: 1, text: 'too tight' },
      { ...about, kind: 'wrong bird', shouldBe: 'Bushtit' },
    ]);
    assert.deepEqual(details(database, PHOTO), before);
  }));

test('it stops when the photo is unclear, or the edit was never shown', () =>
  withLibrary({}, async ({ dir, review }) => {
    await assert.rejects(review(['start'], { FAKE_SELECTION: '' }), /No photo is selected/);
    await assert.rejects(review(['start'], { FAKE_SELECTION: `${PHOTO}/L0/001\nB/L0/001\n` }), /2 photos are selected/);
    await assert.rejects(review(['edit', PHOTO, '0.5,0.5,0.4']), /review start/);
    await review(['start']);
    for (const edit of [[], ['--edit', '1'], ['--edit', '0']]) await assert.rejects(review(['approve', PHOTO, ...edit]), /Pass --edit/);
    assert.ok(!existsSync(join(dir, 'imported.jpg')));
  }));

test('a changed original or a wrong date is reported, and is never imported twice', async () => {
  for (const [mode, message] of [['changes-original', /THE ORIGINAL CHANGED/], ['half', /Could not set the date[^]*the new photo is dated/]] as const) {
    await withLibrary({}, async ({ review }) => {
      await review(['start']);
      await review(['edit', PHOTO, '0.5,0.5,0.4']);
      await assert.rejects(review(['approve', PHOTO, '--edit', '1'], { FAKE_IMPORT: mode }), message);
      await assert.rejects(review(['approve', PHOTO, '--edit', '1']), /already in Photos/);
    });
  }
});
