import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { PhotoRecord } from '../src/db/types.ts';
import { packFrames } from '../src/ebird/pack.ts';
import type { StoredChecklist } from '../src/ebird/store.ts';
import { readWalks, recordWalk } from '../src/ebird/walks.ts';

const checklist: StoredChecklist = {
  subId: 'S000000000',
  locId: 'L000000',
  locationName: 'Example Park | North',
  latitude: 1,
  longitude: 2,
  obsDt: '2026-01-02 08:00',
  species: [
    { speciesCode: 'rocpig', commonName: 'Rock Pigeon (Feral Pigeon)', scientificName: 'Columba livia', bandingCode: 'ROPI' },
    { speciesCode: 'norcar', commonName: 'Northern Cardinal', scientificName: 'Cardinalis cardinalis', bandingCode: 'NOCA' },
  ],
  importedAt: '',
};
const NOTES = '# My walks\n\nBefore.\n';

test('recording a walk twice changes nothing, and other text is kept', () => {
  const once = recordWalk(NOTES, { checklist, album: 'Winter | walk' });
  assert.ok(once.startsWith(NOTES));
  assert.equal(recordWalk(once, { checklist, album: 'Winter | walk' }), once);
  assert.equal(recordWalk(once, { checklist }), once);
  assert.equal(recordWalk(once, { album: 'Winter | walk' }), once);
  assert.deepEqual(readWalks(once), [
    { subId: 'S000000000', date: '2026-01-02', start: '08:00', location: 'Example Park | North', species: '2', album: 'Winter | walk' },
  ]);
});

test('either half can come first and ends as one row', () => {
  const both = recordWalk('', { checklist, album: 'Winter' });
  assert.equal(recordWalk(recordWalk('', { album: 'Winter' }), { checklist, album: 'Winter' }), both);
  assert.equal(recordWalk(recordWalk('', { checklist }), { checklist, album: 'Winter' }), both);
});

test('a checklist is not quietly moved to another album', () => {
  const linked = recordWalk('', { checklist, album: 'Winter' });
  assert.throws(() => recordWalk(linked, { checklist, album: 'Spring' }), /already linked/);
  assert.throws(() => recordWalk('', { album: 'Two\nlines' }), /one line/);
});

test('text around the table survives, even other tables and examples of this one', () => {
  const other = '| Checklist | Date | Start | Location | Species | Album |\n|---|---|---|---|---|---|\n| mine | | | | | |\n';
  const text = `${recordWalk(other, { album: 'Winter' })}| not | a walk |\n## After\n`;
  const next = recordWalk(text, { checklist, album: 'Winter' });
  assert.ok(next.startsWith(other));
  assert.ok(next.endsWith('\n| not | a walk |\n## After\n'));
  assert.equal(readWalks(next).length, 1);
});

test('a hand-edited table is read when aligned and refused when unclear', () => {
  const table = recordWalk('', { checklist, album: 'Winter' });
  const aligned = table.replace('| Checklist |', '| Checklist      |').replace('|---|', '| :--- |');
  assert.deepEqual(readWalks(aligned), readWalks(table));
  assert.throws(() => readWalks(table.replace('Winter |', 'Winter')), /Cannot read/);
  assert.throws(() => readWalks(table.replace('| [S', '| see [S')), /Cannot read/);
  assert.throws(() => readWalks(table + table), /exactly one/);
});

const photo = (name: string, commonName: string, extra: Partial<PhotoRecord> = {}): PhotoRecord => ({
  uuid: `uuid-${name}`,
  originalFilename: `${name}.JPG`,
  takenAt: '2026-01-02 08:10:00',
  commonName,
  scientificName: null,
  sex: 'unknown',
  qualifierRaw: null,
  locationId: null,
  notes: [],
  conservationStatus: null,
  confidence: 'high',
  sightingId: null,
  ebirdSubId: 'S000000000',
  ...extra,
});

test('packed frames go under the checklist row for their species', () => {
  const photos = [photo('DSC1', 'Rock Pigeon'), photo('DSC2', 'Northern Cardinal', { confidence: 'medium' })];
  assert.deepEqual(packFrames(checklist, photos, ['dsc1', 'DSC2', 'DSC1.JPG']), [
    { uuid: 'uuid-DSC2', frame: 'DSC2', species: 'Northern Cardinal', checkId: true },
    { uuid: 'uuid-DSC1', frame: 'DSC1', species: 'Rock Pigeon (Feral Pigeon)', checkId: false },
  ]);
});

test('a species listed with its forms goes under the species row', () => {
  const [form, cardinal] = checklist.species as [StoredChecklist['species'][0], StoredChecklist['species'][0]];
  const pack = (...names: string[]) =>
    packFrames({ ...checklist, species: names.map((commonName) => ({ ...form, commonName })).concat(cardinal) }, [photo('DSC1', 'Rock Pigeon')], ['DSC1']);
  assert.equal(pack('Rock Pigeon', 'Rock Pigeon (Feral Pigeon)')[0]!.species, 'Rock Pigeon');
  assert.throws(() => pack('Rock Pigeon (Feral Pigeon)', 'Rock Pigeon (Wild type)'), /add it by hand/);
});

test('a frame that does not belong on the checklist is refused', () => {
  const photos = [photo('DSC1', 'Snowy Owl'), photo('DSC2', 'Northern Cardinal', { ebirdSubId: 'S00000000' })];
  assert.throws(() => packFrames(checklist, photos, ['DSC1']), /not on S000000000/);
  assert.throws(() => packFrames(checklist, photos, ['DSC2']), /No photos named DSC2/);
});
