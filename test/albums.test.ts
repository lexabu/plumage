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
  latitude: null, longitude: null, description: null, favorite: false,
});
const listed = (picks: Map<string, Pick[]>) => [...picks].map(([name, group]) => [name, group.map((p) => p.uuid)]);
const none = new Set<string>();

test('picks are grouped by species, so two for one bird stand out', () => {
  const tagged = [photo('a', 'Osprey'), photo('b', 'Osprey'), photo('k', 'Killdeer')];
  const { picks, untagged } = picksBySpecies([...'abkz'].map((u) => asset(u)), tagged, { picked: new Set(['a', 'b', 'z']), chosen: none, edited: none });
  assert.deepEqual(listed(picks), [['Osprey', ['a', 'b']]]);
  assert.deepEqual(untagged, ['z']);
});

test("the owner's own keyword outranks the standard one, bird by bird", () => {
  const tagged = [photo('a', 'Osprey'), photo('b', 'Osprey'), photo('k', 'Killdeer')];
  const { picks } = picksBySpecies([...'abk'].map((u) => asset(u)), tagged, { picked: new Set(['a', 'k']), chosen: new Set(['b']), edited: none });
  assert.deepEqual(listed(picks), [['Killdeer', ['k']], ['Osprey', ['b']]]);
});

test('a photo and its duplicate are one pick, and the edited one is listed', () => {
  const assets = [asset('a', 'DSC1'), asset('a-copy', 'DSC1'), asset('k', 'DSC2'), asset('k-copy', 'DSC2')];
  const both = new Set(assets.map((p) => p.uuid));
  const { picks, untagged } = picksBySpecies(assets, [photo('a', 'Osprey'), photo('k', 'Killdeer')], { picked: none, chosen: both, edited: new Set(['a', 'k-copy']) });
  assert.deepEqual(listed(picks), [['Killdeer', ['k-copy']], ['Osprey', ['a']]]);
  assert.deepEqual(untagged, []);
});
