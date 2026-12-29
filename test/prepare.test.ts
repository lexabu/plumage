import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ChecklistStore } from '../src/ebird/store.ts';
import { emptyDatabase } from '../src/db/types.ts';
import { applyIdentifications } from '../src/identify/apply.ts';
import { parseIdentifications } from '../src/identify/ids.ts';
import { prepareDay } from '../src/identify/prepare.ts';

test('a form on the checklist becomes its species, and every frame is listed', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-test-'));
  try {
    const store = ChecklistStore.load(dir);
    store.put({
      subId: 'S000000000', locId: 'L00000', locationName: 'Example Park', latitude: 1, longitude: 2,
      obsDt: '2020-01-01 09:00', durationHrs: 1, importedAt: '',
      species: [{ speciesCode: 'rocpig1', commonName: 'Rock Pigeon (Feral Pigeon)', scientificName: 'Columba livia (Feral Pigeon)', bandingCode: 'ROPI' }],
    });
    const asset = (uuid: string, time: string) => ({
      uuid, filename: '', directory: null, originalFilename: null, takenAt: `2020-01-01 ${time}`,
      createdAt: 0, latitude: null, longitude: null, description: null, favorite: false,
    });
    const day = prepareDay('2020-01-01', ['09:00:00', '09:00:30', '09:01:00', '09:01:30', '16:00:00'].map((t, i) => asset(String(i), t)), store);
    assert.deepEqual(day.candidates.map((c) => [c.commonName, c.scientificName]), [['Rock Pigeon', 'Columba livia']]);
    assert.deepEqual(day.clusters.map((c) => c.frames.length), [4, 1]);

    // The afternoon photo is outside the checklist, so it gets none of its place.
    const { identifications } = parseIdentifications('#1 | Rock Pigeon | unknown | high | x\n#2 | Rock Pigeon | unknown | high | x', day);
    const { writes } = applyIdentifications(day, identifications, emptyDatabase(), { dryRun: true });
    assert.deepEqual([writes[0]!.latitude, writes[0]!.longitude], [1, 2]);
    assert.match(writes[0]!.description, /Location: Example Park/);
    assert.equal(writes[4]!.latitude, undefined);
    assert.doesNotMatch(writes[4]!.description, /Location:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a burst across two checklists takes each place from its own', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-test-'));
  try {
    const store = ChecklistStore.load(dir);
    const walk = (subId: string, locationName: string, latitude: number, obsDt: string) =>
      store.put({ subId, locId: 'L00000', locationName, latitude, longitude: 0, obsDt, durationHrs: 1, importedAt: '', species: [] });
    walk('S00000000', 'North', 1, '2020-01-01 09:00');
    walk('S000000000', 'South', 2, '2020-01-01 10:00');
    const asset = (uuid: string, time: string) => ({
      uuid, filename: '', directory: null, originalFilename: null, takenAt: `2020-01-01 ${time}`,
      createdAt: 0, latitude: null, longitude: null, description: null, favorite: false,
    });
    const day = prepareDay('2020-01-01', [asset('a', '09:59:40'), asset('b', '10:00:25')], store);
    assert.deepEqual(
      day.clusters.map((c) => [c.index, c.frames.map((f) => f.uuid).join(), c.locationName, c.gps?.latitude]),
      [[1, 'a', 'North', 1], [2, 'b', 'South', 2]],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a photo taken during a group walk goes to the walk, never to a solo or Merlin list inside it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'plumage-test-'));
  try {
    const store = ChecklistStore.load(dir);
    const put = (subId: string, obsDt: string, durationHrs: number, numObservers: number, merlin = false) =>
      store.put({
        subId, locId: 'L00000', locationName: subId, latitude: 1, longitude: 2, obsDt: `2020-01-01 ${obsDt}`,
        durationHrs, numObservers, importedAt: '', species: [], ...(merlin ? { merlin: true as const } : {}),
      });
    put('walk', '08:00', 2, 12);
    put('inside', '08:30', 0.5, 1);
    put('merlin', '08:45', 0, 1, true);
    put('after', '10:05', 1, 1);
    const taken = ['08:45:00', '10:06:00'].map((time, i) => ({
      uuid: String(i), filename: '', directory: null, originalFilename: null, takenAt: `2020-01-01 ${time}`,
      createdAt: 0, latitude: null, longitude: null, description: null, favorite: false,
    }));
    const day = prepareDay('2020-01-01', taken, store);
    assert.deepEqual(day.clusters.map((c) => c.ebirdSubId), ['walk', 'after']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
