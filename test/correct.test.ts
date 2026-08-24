import { test } from 'node:test';
import assert from 'node:assert/strict';

import { selectForCorrection, type CorrectionTarget } from '../src/identify/correct.ts';
import { emptyDatabase, type Database, type PhotoRecord } from '../src/db/types.ts';
import { assignSightingIds, deriveProvisionalCode } from '../src/db/sighting.ts';

function photo(uuid: string, commonName: string, takenAt: string): PhotoRecord {
  return {
    uuid,
    originalFilename: `${uuid}.JPG`,
    takenAt,
    commonName,
    scientificName: null,
    sex: 'male',
    qualifierRaw: 'Male',
    locationId: null,
    notes: ['a note written for the original identification'],
    conservationStatus: null,
    confidence: 'high',
    sightingId: null,
  };
}

function fixture(): Database {
  const database = emptyDatabase();
  database.photos = [
    photo('a', 'Example Tanager', '2024-04-07 09:34:49'),
    photo('b', 'Example Tanager', '2024-04-13 10:15:51'),
    photo('c', 'Example Tanager', '2024-04-13 10:15:52'),
    photo('d', 'Other Bird', '2024-04-13 11:00:00'),
  ];
  return database;
}

test('selects by date and current name together', () => {
  const selected = selectForCorrection(fixture(), {
    fromCommonName: 'Example Tanager',
    date: '2024-04-13',
  });

  assert.deepEqual(selected.map((p) => p.uuid), ['b', 'c']);
});

// The bug this guards: correcting one day's misidentification must not touch
// the same species correctly identified on a different day.
test('leaves the same species on other dates alone', () => {
  const selected = selectForCorrection(fixture(), {
    fromCommonName: 'Example Tanager',
    date: '2024-04-13',
  });

  assert.ok(!selected.some((p) => p.uuid === 'a'));
});

test('explicit uuids take precedence over the filters', () => {
  const selected = selectForCorrection(fixture(), {
    uuids: ['a'],
    fromCommonName: 'Other Bird',
    date: '2099-01-01',
  } as CorrectionTarget);

  assert.deepEqual(selected.map((p) => p.uuid), ['a']);
});

test('an empty target matches nothing rather than everything', () => {
  assert.equal(selectForCorrection(fixture(), {}).length, 0);
  assert.equal(selectForCorrection(fixture(), { uuids: [] }).length, 0);
});

// Sighting ids embed the species code, so a corrected photo must not keep an id
// naming the wrong species.
test('sighting ids follow the corrected species name', () => {
  const database = fixture();
  const codeFor = (name: string) => deriveProvisionalCode(name);

  assignSightingIds(database.photos, codeFor);
  const before = database.photos.find((p) => p.uuid === 'b')!.sightingId;
  assert.ok(before?.startsWith(deriveProvisionalCode('Example Tanager')));

  for (const uuid of ['b', 'c']) {
    database.photos.find((p) => p.uuid === uuid)!.commonName = 'Corrected Tanager';
  }
  assignSightingIds(database.photos, codeFor);

  const after = database.photos.find((p) => p.uuid === 'b')!.sightingId;
  assert.ok(after?.startsWith(deriveProvisionalCode('Corrected Tanager')));
  assert.notEqual(before, after);

  // The untouched photo on the other date keeps its original id.
  assert.equal(
    database.photos.find((p) => p.uuid === 'a')!.sightingId,
    `${deriveProvisionalCode('Example Tanager')}-2024-04-07-1`,
  );
});

test('derives standard AOU codes from common names', () => {
  assert.equal(deriveProvisionalCode('Dunlin'), 'DUNL');
  assert.equal(deriveProvisionalCode('Scarlet Tanager'), 'SCTA');
  assert.equal(deriveProvisionalCode('Summer Tanager'), 'SUTA');
  assert.equal(deriveProvisionalCode('Great Blue Heron'), 'GBHE');
  assert.equal(deriveProvisionalCode('Black-crowned Night Heron'), 'BCNH');
});
