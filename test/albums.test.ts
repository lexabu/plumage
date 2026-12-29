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
  const plan = planAlbums([photo('a', 'Osprey'), photo('b', 'Dark-eyed Junco (Oregon)'), photo('c', 'Dark-eyed Junco')], new Map());
  assert.deepEqual(plan.changes, [
    { title: 'Dark-eyed Junco', uuids: ['b', 'c'], rebuild: false },
    { title: 'Osprey', uuids: ['a'], rebuild: false },
    { title: PICK_ALBUM, uuids: [], rebuild: false },
  ]);
});

test('only new photos are added, and a current album is left alone', () => {
  const existing = new Map([picks, ['Osprey', new Set(['a'])], ['Killdeer', new Set(['k'])]]);
  const plan = planAlbums([photo('a', 'Osprey'), photo('b', 'Osprey'), photo('k', 'Killdeer')], existing);
  assert.deepEqual(plan.changes, [{ title: 'Osprey', uuids: ['b'], rebuild: false }]);
});

test('a corrected photo leaves its old album', () => {
  const existing = new Map([picks, ['Osprey', new Set(['a', 'b'])], ['Veery', new Set(['v'])]]);
  const plan = planAlbums([photo('a', 'Osprey'), photo('b', 'Killdeer'), photo('v', 'Osprey')], existing);
  assert.deepEqual(plan.changes, [
    { title: 'Killdeer', uuids: ['b'], rebuild: false },
    { title: 'Osprey', uuids: ['a', 'v'], rebuild: true },
  ]);
  assert.deepEqual(plan.unmatched, ['Veery']);
});

test('picks are grouped by species, so two for one bird stand out', () => {
  const picked = picksBySpecies([photo('a', 'Osprey'), photo('b', 'Osprey'), photo('k', 'Killdeer')], new Set(['a', 'b']));
  assert.deepEqual([...picked].map(([name, group]) => [name, group.length]), [['Osprey', 2]]);
});
