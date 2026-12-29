import { test } from 'node:test';
import assert from 'node:assert/strict';

import { picksBySpecies, planAlbums, PICK_ALBUM } from '../src/photos/albums.ts';
import type { PhotoRecord } from '../src/db/types.ts';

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

test('picks are grouped by species, so two for one bird stand out', () => {
  const picked = picksBySpecies([photo('a', 'Osprey'), photo('b', 'Osprey'), photo('k', 'Killdeer')], new Set(['a', 'b']));
  assert.deepEqual([...picked].map(([name, group]) => [name, group.length]), [['Osprey', 2]]);
});
