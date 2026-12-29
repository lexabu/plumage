import { test } from 'node:test';
import assert from 'node:assert/strict';

import { requireWalkList } from '../src/ebird/pack.ts';
import type { StoredChecklist } from '../src/ebird/store.ts';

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
