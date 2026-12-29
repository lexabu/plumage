import { test } from 'node:test';
import assert from 'node:assert/strict';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { PhotoRecord } from '../src/db/types.ts';
import { findFrames, packFrames, requireWalkList } from '../src/ebird/pack.ts';
import { ChecklistStore, type StoredChecklist } from '../src/ebird/store.ts';

const list = (subId: string, numObservers: number, merlin = false): StoredChecklist => ({
  subId, locId: 'L0', locationName: 'Test Park', latitude: 0, longitude: 0, obsDt: '2026-08-23 08:00',
  numObservers, species: [], importedAt: '', ...(merlin ? { merlin: true as const } : {}),
});
const walk = list('S1', 12);
const solo = list('S2', 1);

test('photos go on the group walk, not a solo list from the same day', () => {
  assert.doesNotThrow(() => requireWalkList(walk, [walk, solo], false));
  assert.throws(() => requireWalkList(solo, [walk, solo], false), /S2 is a solo list.*S1 \(Test Park, 08:00, 12 people\)/);
});

test('a solo list is fine with no walk that day, or for a separate trip', () => {
  assert.doesNotThrow(() => requireWalkList(solo, [solo], false));
  assert.doesNotThrow(() => requireWalkList(solo, [walk, solo], true));
});

test('a bird saved in Merlin never takes photos', () => {
  const merlin = list('S3', 1, true);
  assert.throws(() => requireWalkList(merlin, [merlin], true), /saved in Merlin/);
});

const UUID_A = 'AAAAAAAA-0000-4000-8000-000000000001';
const UUID_B = 'BBBBBBBB-0000-4000-8000-000000000002';
const photo = (uuid: string, originalFilename: string | null, ebirdSubId: string, commonName = 'Verdin'): PhotoRecord => ({
  uuid, originalFilename, ebirdSubId, commonName, takenAt: '2026-08-23 08:10:00', scientificName: null, sex: 'unknown',
  qualifierRaw: null, locationId: null, notes: [], conservationStatus: null, confidence: 'high', sightingId: null,
});
const withVerdin = (subId: string): StoredChecklist => ({
  ...list(subId, 12),
  species: [{ speciesCode: 'verdin', commonName: 'Verdin', scientificName: 'Auriparus flaviceps', bandingCode: 'VERD' }],
});

/** A saved store holding S1 and S2, reloaded from disk by each `open()`. */
function withStore(run: (open: () => ChecklistStore) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-test-'));
  try {
    const store = ChecklistStore.load(dir);
    store.put(withVerdin('S1'));
    store.put(withVerdin('S2'));
    store.save();
    run(() => ChecklistStore.load(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** What `plumage posted` does. */
function post(open: () => ChecklistStore, subId: string, photos: PhotoRecord[], names: string[], readBackAt = '2026-08-23'): number {
  const store = open();
  const frames = findFrames(store.get(subId)!, photos, names);
  const added = store.recordPosted(subId, frames.map(({ uuid, species }) => ({ uuid, species, readBackAt })));
  store.save();
  return added.length;
}
const pack = (open: () => ChecklistStore, subId: string, photos: PhotoRecord[], names: string[]) => {
  const store = open();
  const { frames, alreadyPosted } = packFrames(store.get(subId)!, photos, names, store.postedPhotos());
  return { frames: frames.map((f) => f.uuid), alreadyPosted: alreadyPosted.map((f) => f.uuid) };
};

test('a rerun packs nothing already posted, and recording twice changes nothing', () => withStore((open) => {
  const photos = [photo(UUID_A, 'DSC00001.JPG', 'S1'), photo(UUID_B, 'DSC00002.JPG', 'S1')];
  const names = ['DSC00001', 'DSC00002'];
  assert.deepEqual(pack(open, 'S1', photos, names), { frames: [UUID_A, UUID_B], alreadyPosted: [] });

  assert.equal(post(open, 'S1', photos, ['DSC00001']), 1);
  assert.deepEqual(pack(open, 'S1', photos, names), { frames: [UUID_B], alreadyPosted: [UUID_A] });

  assert.equal(post(open, 'S1', photos, names, '2026-08-24'), 1);
  assert.deepEqual(pack(open, 'S1', photos, names), { frames: [], alreadyPosted: [UUID_A, UUID_B] });
  assert.equal(post(open, 'S1', photos, names, '2026-08-25'), 0);
  assert.deepEqual(open().get('S1')!.posted, [
    { uuid: UUID_A, species: 'Verdin', readBackAt: '2026-08-23' },
    { uuid: UUID_B, species: 'Verdin', readBackAt: '2026-08-24' },
  ]);
}));

test('posting one photo does not leave out another with the same file name', () => withStore((open) => {
  const photos = [photo(UUID_A, 'DSC00001.JPG', 'S1'), photo(UUID_B, 'DSC00001.JPG', 'S2')];
  post(open, 'S1', photos, ['DSC00001']);
  assert.deepEqual(pack(open, 'S2', photos, ['DSC00001']), { frames: [UUID_B], alreadyPosted: [] });
}));

test('two photos on one checklist with the same file name are told apart by UUID', () => withStore((open) => {
  const photos = [photo(UUID_A, 'DSC00001.JPG', 'S1'), photo(UUID_B, 'DSC00001.JPG', 'S1')];
  assert.throws(() => pack(open, 'S1', photos, ['DSC00001']), new RegExp(`2 photos named DSC00001.*${UUID_A} or ${UUID_B}`));
  post(open, 'S1', photos, [UUID_A]);
  assert.deepEqual(pack(open, 'S1', photos, [UUID_A, UUID_B]), { frames: [UUID_B], alreadyPosted: [UUID_A] });
}));

test('a photo with no file name is recorded and left out by its UUID', () => withStore((open) => {
  const photos = [photo(UUID_A, null, 'S1'), photo(UUID_B, null, 'S1')];
  post(open, 'S1', photos, [UUID_A]);
  assert.deepEqual(pack(open, 'S1', photos, [UUID_A, UUID_B]), { frames: [UUID_B], alreadyPosted: [UUID_A] });
}));

test('a photo named twice is packed once', () => withStore((open) => {
  const photos = [photo(UUID_A, 'DSC00001.JPG', 'S1')];
  assert.deepEqual(pack(open, 'S1', photos, ['DSC00001', UUID_A]).frames, [UUID_A]);
}));

test('a photo posted to one checklist is left out of another', () => withStore((open) => {
  post(open, 'S1', [photo(UUID_A, 'DSC00001.JPG', 'S1')], ['DSC00001']);
  assert.deepEqual(pack(open, 'S2', [photo(UUID_A, 'DSC00001.JPG', 'S2')], ['DSC00001']).alreadyPosted, [UUID_A]);
}));

test('importing a checklist again keeps its posted photos', () => withStore((open) => {
  post(open, 'S1', [photo(UUID_A, 'DSC00001.JPG', 'S1')], ['DSC00001']);
  const store = open();
  store.put({ ...withVerdin('S1'), importedAt: 'later' });
  store.save();
  assert.equal(open().get('S1')!.importedAt, 'later');
  assert.equal(open().get('S1')!.posted?.length, 1);
}));

test("photos already posted count toward eBird's limit for a species", () => {
  const posted = Array.from({ length: 20 }, (_, i) => ({ uuid: `P${i}`, species: 'Verdin', readBackAt: '2026-08-23' }));
  const full = { ...withVerdin('S1'), posted };
  assert.throws(() => packFrames(full, [photo(UUID_A, 'DSC00001.JPG', 'S1')], ['DSC00001'], new Map()), /20 already posted; eBird takes 20/);
});
