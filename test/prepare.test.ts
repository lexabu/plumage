import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { ChecklistStore } from '../src/ebird/store.ts';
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
      latitude: null, longitude: null, description: null, favorite: false,
    });
    const day = prepareDay('2020-01-01', ['09:00:00', '09:00:30', '09:01:00', '09:01:30', '09:10:00'].map((t, i) => asset(String(i), t)), store);
    assert.deepEqual(day.candidates.map((c) => [c.commonName, c.scientificName]), [['Rock Pigeon', 'Columba livia']]);
    assert.deepEqual(day.clusters.map((c) => c.frames.length), [4, 1]);
    assert.equal(day.locationName, 'Example Park');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
