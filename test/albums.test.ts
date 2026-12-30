import { test } from 'node:test';
import assert from 'node:assert/strict';

import { picksBySpecies, planAlbums, PICK_ALBUM, type Pick } from '../src/photos/albums.ts';
import type { PhotoRecord } from '../src/db/types.ts';
import type { PhotoAsset } from '../src/photos/library.ts';

const photo = (uuid: string, commonName: string): PhotoRecord => ({
  uuid, originalFilename: `${uuid}.JPG`, takenAt: '2026-08-23 08:00:00', commonName, scientificName: null,
  sex: 'unknown', qualifierRaw: null, locationId: null, notes: [], conservationStatus: null,
  confidence: 'high', sightingId: null,
});
const picks: [string, Set<string>] = [PICK_ALBUM, new Set()];

test('each species gets one album, whatever the qualifier in its name', () => {
  const photos = [photo('a', 'Osprey'), photo('b', 'Dark-eyed Junco (Oregon)'), photo('c', 'Dark-eyed Junco')];
  assert.deepEqual(planAlbums(photos, ['Osprey', 'Veery'], new Map()), [
    { title: 'Dark-eyed Junco', uuids: ['b', 'c'], replace: false },
    { title: 'Osprey', uuids: ['a'], replace: false },
    { title: PICK_ALBUM, uuids: [], replace: false },
  ]);
});

test('only new photos are added, and other albums are left alone', () => {
  const existing = new Map([picks, ['Osprey', new Set(['a', 'by-hand'])], ['Trip', new Set(['a'])]]);
  assert.deepEqual(planAlbums([photo('a', 'Osprey'), photo('b', 'Osprey')], ['Osprey'], existing), [
    { title: 'Osprey', uuids: ['b'], replace: false },
  ]);
});

test('a corrected photo leaves its old album, and photos added by hand stay', () => {
  const existing = new Map([picks, ['Osprey', new Set(['a', 'b', 'by-hand'])], ['Veery', new Set(['v'])]]);
  const photos = [photo('a', 'Osprey'), photo('b', 'Killdeer'), photo('v', 'Osprey')];
  assert.deepEqual(planAlbums(photos, ['Osprey', 'Killdeer', 'Veery'], existing), [
    { title: 'Killdeer', uuids: ['b'], replace: false },
    { title: 'Osprey', uuids: ['a', 'by-hand', 'v'], replace: true },
    { title: 'Veery', uuids: [], replace: true },
  ]);
});

const asset = (uuid: string, name = uuid): PhotoAsset => ({
  uuid, filename: `${uuid}.jpeg`, directory: '0', originalFilename: `${name}.JPG`, takenAt: '2026-08-23 08:00:00',
  createdAt: 0, latitude: null, longitude: null, description: null, favorite: false,
});
const listed = (picks: Map<string, Pick[]>) => [...picks].map(([name, group]) => [name, group.map((p) => p.uuid)]);
const none = new Set<string>();

test('picks are grouped by species, so two for one bird stand out', () => {
  const tagged = [photo('a', 'Osprey'), photo('b', 'Osprey'), photo('k', 'Killdeer')];
  const { picks, untagged } = picksBySpecies([...'abkz'].map((u) => asset(u)), tagged, { picked: new Set(['a', 'b', 'z']), chosen: none, edited: none, originals: new Map() });
  assert.deepEqual(listed(picks), [['Osprey', ['a', 'b']]]);
  assert.deepEqual(untagged, ['z']);
});

test("the owner's own keyword outranks the standard one, bird by bird", () => {
  const tagged = [photo('a', 'Osprey'), photo('b', 'Osprey'), photo('k', 'Killdeer')];
  const { picks } = picksBySpecies([...'abk'].map((u) => asset(u)), tagged, { picked: new Set(['a', 'k']), chosen: new Set(['b']), edited: none, originals: new Map() });
  assert.deepEqual(listed(picks), [['Killdeer', ['k']], ['Osprey', ['b']]]);
});

test('a photo and its duplicate are one pick, and the edited one is listed', () => {
  const assets = [asset('a', 'DSC1'), asset('a-copy', 'DSC1'), asset('k', 'DSC2'), asset('k-copy', 'DSC2')];
  const both = new Set(assets.map((p) => p.uuid));
  const { picks, untagged } = picksBySpecies(assets, [photo('a', 'Osprey'), photo('k', 'Killdeer')], { picked: none, chosen: both, edited: new Set(['a', 'k-copy']), originals: new Map() });
  assert.deepEqual(listed(picks), [['Killdeer', ['k-copy']], ['Osprey', ['a']]]);
  assert.deepEqual(untagged, []);
});

test('a copy Plumage made has its own name and time, and still counts with its original', () => {
  const assets = [asset('a', 'DSC1'), { ...asset('copy', 'Osprey - DSC1 - edit 1'), createdAt: 7 }, asset('old', 'DSC9')];
  const marks = { picked: new Set(['old']), edited: new Set(['copy']), originals: new Map([['copy', 'a']]) };
  for (const chosen of [['a', 'copy'], ['copy']]) {
    const { picks, untagged } = picksBySpecies(assets, [photo('a', 'Osprey'), photo('old', 'Osprey')], { ...marks, chosen: new Set(chosen) });
    assert.deepEqual([listed(picks), untagged], [[['Osprey', ['copy']]], []]);
  }
});

test('two photos with one file name in the same second are still two', () => {
  const assets = [asset('a', 'DSC1'), { ...asset('k', 'DSC1'), createdAt: 0.25 }];
  const { picks } = picksBySpecies(assets, [photo('a', 'Osprey'), photo('k', 'Killdeer')], { picked: new Set(['a', 'k']), chosen: none, edited: none, originals: new Map() });
  assert.deepEqual(listed(picks), [['Killdeer', ['k']], ['Osprey', ['a']]]);
});

test("between two edits of one photo the owner's keyword decides, and a tie lists both", () => {
  const assets = [asset('a', 'DSC1'), asset('edit1', 'Osprey - edit 1'), asset('edit2', 'Osprey - edit 2')];
  const marks = { edited: new Set(['edit1', 'edit2']), originals: new Map([['edit1', 'a'], ['edit2', 'a']]) };
  const list = (picked: string[], chosen: string[]) =>
    listed(picksBySpecies(assets, [photo('a', 'Osprey')], { ...marks, picked: new Set(picked), chosen: new Set(chosen) }).picks);
  assert.deepEqual(list(['edit1'], ['edit2']), [['Osprey', ['edit2']]]);
  assert.deepEqual(list([], ['edit1', 'edit2']), [['Osprey', ['edit1', 'edit2']]]);
  assert.deepEqual(list(['edit1'], ['a']), [['Osprey', ['a']]]);
});

test('when the original is gone, an edit counts with the nearest copy still there', () => {
  const marks = { picked: none, chosen: new Set(['e2']), edited: new Set(['e1', 'e2']), originals: new Map([['e1', 'gone'], ['e2', 'e1']]) };
  const { picks, untagged } = picksBySpecies([asset('e1'), asset('e2')], [photo('e1', 'Osprey')], marks);
  assert.deepEqual([listed(picks), untagged], [[['Osprey', ['e2']]], []]);
});
