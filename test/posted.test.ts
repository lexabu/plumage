import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

import { emptyDatabase, type PhotoRecord } from '../src/db/types.ts';
import { packFrames } from '../src/ebird/pack.ts';
import { appendPosted, parseReadBack, postedPath, readPosted } from '../src/ebird/posted.ts';
import type { StoredChecklist } from '../src/ebird/store.ts';

const CLI = join(import.meta.dirname, '../src/cli.ts');
const FAKE_PHOTOS = join(import.meta.dirname, 'fake-photos.ts');
const UUID_A = 'AAAAAAAA-0000-4000-8000-000000000001';
const UUID_B = 'BBBBBBBB-0000-4000-8000-000000000002';

const photo = (uuid: string, originalFilename: string | null, ebirdSubId = 'S1'): PhotoRecord => ({
  uuid, originalFilename, ebirdSubId, commonName: 'Verdin', takenAt: '2026-08-23 08:10:00', scientificName: null, sex: 'unknown',
  qualifierRaw: null, locationId: null, notes: [], conservationStatus: null, confidence: 'high', sightingId: null,
});
const list = (subId: string): StoredChecklist => ({
  subId, locId: 'L0', locationName: 'Test Park', latitude: 0, longitude: 0, obsDt: '2026-08-23 08:00', numObservers: 12, importedAt: '',
  species: [{ speciesCode: 'verdin', commonName: 'Verdin', scientificName: 'Auriparus flaviceps', bandingCode: 'VERD' }],
});

interface Bench {
  dir: string;
  /** Runs the real command. Photos is set to a missing library, so opening it fails. */
  plumage: (...args: string[]) => Promise<string>;
}

async function withPhotos(photos: PhotoRecord[], run: (bench: Bench) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-test-'));
  try {
    writeFileSync(join(dir, 'checklists.json'), JSON.stringify({ version: 1, checklists: [list('S1'), list('S2')] }));
    writeFileSync(join(dir, 'database.json'), JSON.stringify({ ...emptyDatabase(), photos }));
    const env = {
      ...process.env, PLUMAGE_CONFIG_DIR: dir, PLUMAGE_DB_PATH: join(dir, 'database.json'), PLUMAGE_PHOTOS_LIBRARY: join(dir, 'none.photoslibrary'),
    };
    await run({ dir, plumage: async (...args) => (await promisify(execFile)(process.execPath, [CLI, ...args], { env })).stdout });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const uuids = (dir: string) => readPosted(dir).map((p) => p.uuid).sort();
const OPENS_PHOTOS = /Photos database not found/;

test('a rerun packs nothing already posted, and recording twice changes nothing', () =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG'), photo(UUID_B, 'DSC00002.JPG')], async ({ dir, plumage }) => {
    assert.match(await plumage('posted', 'S1', 'DSC00001', '--read-back', '2026-08-23', '--dry-run'), /1 new, 0 already recorded[^]*nothing written/);
    assert.ok(!existsSync(postedPath(dir)));

    await plumage('posted', 'S1', 'DSC00001', '--read-back', '2026-08-23');
    // One is still to upload, so this run goes on to Photos.
    await assert.rejects(plumage('pack', 'S1', 'DSC00001', 'DSC00002'), OPENS_PHOTOS);

    assert.match(await plumage('posted', 'S1', 'DSC00001', 'DSC00002', '--read-back', '2026-08-24'), /1 new, 1 already recorded/);
    const saved = readFileSync(postedPath(dir), 'utf8');
    assert.match(await plumage('posted', 'S1', 'DSC00001', 'DSC00002'), /0 new, 2 already recorded/);
    assert.equal(readFileSync(postedPath(dir), 'utf8'), saved);
    assert.deepEqual(readPosted(dir), [
      { subId: 'S1', uuid: UUID_A, species: 'Verdin', readBackAt: '2026-08-23' },
      { subId: 'S1', uuid: UUID_B, species: 'Verdin', readBackAt: '2026-08-24' },
    ]);
    assert.match(await plumage('pack', 'S1', 'DSC00001', 'DSC00002'), /Left out 2 already on eBird[^]*Nothing left to pack/);
  }));

test('with nothing left to pack, the last upload folder is set aside whole', () =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG')], async ({ dir, plumage }) => {
    const out = join(dir, 'work', 'S1');
    mkdirSync(join(out, 'upload'), { recursive: true });
    writeFileSync(join(out, 'upload', 'Verdin-DSC00001.jpeg'), 'photo');
    await plumage('posted', 'S1', 'DSC00001');
    for (let run = 0; run < 2; run += 1) await plumage('pack', 'S1', 'DSC00001');
    assert.deepEqual(readdirSync(out), ['old-do-not-upload']);
    assert.deepEqual(readdirSync(join(out, 'old-do-not-upload')), ['Verdin-DSC00001.jpeg']);
  }));

test('an upload folder is set aside next to an earlier one', () =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG')], async ({ dir, plumage }) => {
    const out = join(dir, 'work', 'S1');
    for (const [folder, file] of [['upload', 'new.jpeg'], ['old-do-not-upload', 'old.jpeg']] as const) {
      mkdirSync(join(out, folder), { recursive: true });
      writeFileSync(join(out, folder, file), 'photo');
    }
    await plumage('posted', 'S1', 'DSC00001');
    assert.match(await plumage('pack', 'S1', 'DSC00001'), /Moved the last pack's photos to .*old-do-not-upload-2\n/);
    assert.deepEqual(readdirSync(out).sort(), ['old-do-not-upload', 'old-do-not-upload-2']);
    assert.deepEqual(readdirSync(join(out, 'old-do-not-upload')), ['old.jpeg']);
    assert.deepEqual(readdirSync(join(out, 'old-do-not-upload-2')), ['new.jpeg']);
  }));

test('a pack that fails says the last upload folder may be out of date, and leaves nothing behind', () =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG')], async ({ dir, plumage }) => {
    const work = join(dir, 'work');
    // With no earlier pack there is no folder to warn about.
    await assert.rejects(plumage('pack', 'S1', 'DSC00001'), (e: Error) => OPENS_PHOTOS.test(e.message) && !/out of date/.test(e.message));
    mkdirSync(join(work, 'S1', 'upload'), { recursive: true });
    await assert.rejects(plumage('pack', 'S1', 'DSC00001'), /Photos database not found[^]*may be out of date\. Do not upload from .*S1\/upload/);
    assert.deepEqual(readdirSync(work), ['S1']);
    assert.deepEqual(readdirSync(join(work, 'S1')), ['upload']);
  }));

/** Everything under a folder, by path, with its contents. */
const filesIn = (dir: string) => new Map(
  readdirSync(dir, { recursive: true, withFileTypes: true }).filter((f) => f.isFile())
    .map((f) => [relative(dir, join(f.parentPath, f.name)), readFileSync(join(f.parentPath, f.name), 'base64')]),
);

/** Like `withPhotos`, with a made-up Photos library that `pack` can export UUID_A from. */
const withLibrary = (run: (bench: { work: string; out: string; pack: (failSwap?: number) => Promise<string> }) => Promise<void>) =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG')], async ({ dir }) => {
    const work = join(dir, 'work');
    const out = join(work, 'S1');
    const library = join(dir, 'made-up.photoslibrary');
    mkdirSync(join(library, 'database'), { recursive: true });
    const db = new DatabaseSync(join(library, 'database', 'Photos.sqlite'));
    db.exec(`
      CREATE TABLE ZASSET (Z_PK, ZUUID, ZFILENAME, ZDIRECTORY, ZDATECREATED, ZLATITUDE, ZLONGITUDE, ZFAVORITE, ZTRASHEDSTATE);
      CREATE TABLE ZADDITIONALASSETATTRIBUTES (Z_PK, ZASSET, ZORIGINALFILENAME);
      CREATE TABLE ZASSETDESCRIPTION (ZASSETATTRIBUTES, ZLONGDESCRIPTION);
      CREATE TABLE ZEXTENDEDATTRIBUTES (ZASSET, ZCAMERAMODEL);`);
    const taken = (new Date(2026, 7, 23, 8, 10).getTime() - Date.UTC(2001, 0, 1)) / 1000;
    db.prepare("INSERT INTO ZASSET VALUES (1, ?, 'a.jpeg', 'A', ?, NULL, NULL, 0, 0)").run(UUID_A, taken);
    db.close();
    const env = { ...process.env, PLUMAGE_CONFIG_DIR: dir, PLUMAGE_DB_PATH: join(dir, 'database.json'), PLUMAGE_PHOTOS_LIBRARY: library };
    const pack = async (failSwap = 0) => (await promisify(execFile)(
      process.execPath, ['--import', FAKE_PHOTOS, CLI, 'pack', 'S1', 'DSC00001'], { env: { ...env, FAIL_SWAP: `${out}:${failSwap}` } },
    )).stdout;
    await run({ work, out, pack });
  });

/** Edits a packed photo by hand, and adds files `pack` did not write. */
function workByHand(out: string, note: string): Map<string, string> {
  mkdirSync(join(out, 'old-do-not-upload'), { recursive: true });
  for (const file of ['upload/Verdin-DSC00001.jpeg', 'upload/cropped.jpeg', 'old-do-not-upload/earlier.jpeg', 'notes.txt']) {
    writeFileSync(join(out, file), `${note} ${file}`);
  }
  return filesIn(out);
}

test('a new pack keeps the whole last folder, says where, and never replaces an earlier one', () =>
  withLibrary(async ({ work, out, pack }) => {
    assert.doesNotMatch(await pack(), /Moved the last pack/);
    assert.deepEqual(readdirSync(work), ['S1']);
    const fresh = [...filesIn(out).keys()].sort();
    assert.deepEqual(fresh, ['manifest.json', 'sheet-1.jpg', 'upload/Verdin-DSC00001.jpeg']);

    const kept = new Map<string, Map<string, string>>();
    for (const aside of ['S1-old-do-not-upload', 'S1-old-do-not-upload-2']) {
      kept.set(aside, workByHand(out, aside));
      const said = await pack();
      assert.ok(said.includes(`Moved the last pack to ${join(work, aside)}\n`), said);
      assert.deepEqual([...filesIn(out).keys()].sort(), fresh);
    }
    assert.deepEqual(readdirSync(work).sort(), ['S1', ...kept.keys()]);
    for (const [aside, files] of kept) assert.deepEqual(filesIn(join(work, aside)), files);
  }));

for (const [step, stopped, where] of [[1, 'before the last folder moves', 'S1'], [2, 'before the new folder moves in', 'S1-old-do-not-upload']] as const) {
  test(`a swap that stops ${stopped} loses no old file`, () =>
    withLibrary(async ({ work, out, pack }) => {
      await pack();
      const files = workByHand(out, 'by hand');
      await assert.rejects(pack(step), (e: Error & { stdout: string }) =>
        /Swap stopped/.test(e.message) && `${e.stdout}${e.message}`.includes(join(work, where)));
      assert.deepEqual(readdirSync(work), [where]);
      assert.deepEqual(filesIn(join(work, where)), files);
    }));
}

test('commands recording photos at the same time all keep their record', () => {
  const photos = Array.from({ length: 8 }, (_, i) => photo(`${i}AAAAAAA-0000-4000-8000-000000000001`, `DSC0000${i}.JPG`));
  return withPhotos(photos, async ({ dir, plumage }) => {
    await Promise.all(photos.map((p) => plumage('posted', 'S1', p.originalFilename!)));
    assert.deepEqual(uuids(dir), photos.map((p) => p.uuid));
  });
});

test('posting one photo does not leave out another with the same file name', () =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG', 'S1'), photo(UUID_B, 'DSC00001.JPG', 'S2')], async ({ plumage }) => {
    await plumage('posted', 'S1', 'DSC00001');
    await assert.rejects(plumage('pack', 'S2', 'DSC00001'), OPENS_PHOTOS);
  }));

test('two photos on one checklist with the same file name are told apart by UUID', () =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG'), photo(UUID_B, 'DSC00001.JPG')], async ({ dir, plumage }) => {
    await assert.rejects(plumage('posted', 'S1', 'DSC00001'), new RegExp(`2 photos named DSC00001.*${UUID_A} or ${UUID_B}`));
    await plumage('posted', 'S1', UUID_A);
    assert.deepEqual(uuids(dir), [UUID_A]);
    await assert.rejects(plumage('pack', 'S1', UUID_B), OPENS_PHOTOS);
  }));

test('a photo with no file name is recorded and left out by its UUID', () =>
  withPhotos([photo(UUID_A, null), photo(UUID_B, null)], async ({ dir, plumage }) => {
    await plumage('posted', 'S1', UUID_A);
    assert.deepEqual(uuids(dir), [UUID_A]);
    assert.match(await plumage('pack', 'S1', UUID_A), /Nothing left to pack/);
    await assert.rejects(plumage('pack', 'S1', UUID_B), OPENS_PHOTOS);
  }));

test('a line cut short stops the command, and the next record does not join it', () =>
  withPhotos([photo(UUID_A, 'DSC00001.JPG'), photo(UUID_B, 'DSC00002.JPG')], async ({ dir, plumage }) => {
    await plumage('posted', 'S1', 'DSC00001');
    appendFileSync(postedPath(dir), '\n{"subId":"S1","uu');
    await assert.rejects(plumage('pack', 'S1', 'DSC00001'), /Cannot read line 4 of .*posted-photos\.jsonl/);

    // A command that had already read the file still appends.
    appendPosted(dir, [{ subId: 'S1', uuid: UUID_B, species: 'Verdin', readBackAt: '2026-08-23' }]);
    writeFileSync(postedPath(dir), readFileSync(postedPath(dir), 'utf8').replace('{"subId":"S1","uu\n', ''));
    assert.deepEqual(uuids(dir), [UUID_A, UUID_B]);
  }));

test('the first line for a photo on a checklist wins', () =>
  withPhotos([], async ({ dir }) => {
    const first = { subId: 'S1', uuid: UUID_A, species: 'Verdin', readBackAt: '2026-08-23' };
    const elsewhere = { ...first, subId: 'S2' };
    appendPosted(dir, [first]);
    appendPosted(dir, [{ ...first, readBackAt: '2026-08-24' }, elsewhere]);
    assert.deepEqual(readPosted(dir), [first, elsewhere]);
  }));

test('a photo named twice is packed once', () => {
  assert.equal(packFrames(list('S1'), [photo(UUID_A, 'DSC00001.JPG')], ['DSC00001', UUID_A], []).frames.length, 1);
});

test('a photo posted to one checklist is left out of another', () => {
  const posted = [{ subId: 'S1', uuid: UUID_A, species: 'Verdin', readBackAt: '2026-08-23' }];
  const { frames, alreadyPosted } = packFrames(list('S2'), [photo(UUID_A, 'DSC00001.JPG', 'S2')], ['DSC00001'], posted);
  assert.deepEqual([frames.length, alreadyPosted.map((f) => f.postedTo)], [0, ['S1']]);
});

test("photos already posted count toward eBird's limit for a species", () => {
  const posted = Array.from({ length: 20 }, (_, i) => ({ subId: 'S1', uuid: `P${i}`, species: 'Verdin', readBackAt: '2026-08-23' }));
  assert.throws(() => packFrames(list('S1'), [photo(UUID_A, 'DSC00001.JPG')], ['DSC00001'], posted), /20 already posted; eBird takes 20/);
});

test('a read-back time must be real and already past', () => {
  const now = new Date(2026, 7, 23, 12);
  for (const good of ['2026-08-23', '2024-02-29', '2026-08-22T14:05:00Z', '2026-08-22T14:05:00-05:00']) assert.equal(parseReadBack(good, now), good);
  for (const bad of ['', 'yesterday', '2026-02-30', '2025-02-29', '2026-13-01', '2026-08-22T25:00:00Z', '2026-02-30T10:00:00Z']) {
    assert.throws(() => parseReadBack(bad, now), /needs a real date or time/, bad);
  }
  for (const future of ['2026-08-24', '2026-08-25T00:00:00Z']) assert.throws(() => parseReadBack(future, now), /in the future/, future);
});
