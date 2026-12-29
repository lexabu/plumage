import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parseIdentifications } from '../src/identify/ids.ts';
import type { DayManifest } from '../src/identify/prepare.ts';

const frame = (uuid: string, name: string) => ({ uuid, originalFilename: `${name}.JPG`, takenAt: '2020-01-01 09:00:00' });
const cluster = (index: number, frames: ReturnType<typeof frame>[]) => ({
  index,
  startedAt: '2020-01-01 09:00:00',
  endedAt: '2020-01-01 09:00:00',
  frames,
  ebirdSubId: null,
  locationName: null,
  gps: null,
});
const manifest: DayManifest = {
  date: '2020-01-01',
  ungrounded: false,
  candidates: [
    { commonName: 'Northern Cardinal', scientificName: 'Cardinalis cardinalis', bandingCode: 'NOCA' },
    { commonName: 'Carolina Wren', scientificName: 'Thryothorus ludovicianus', bandingCode: 'CARW' },
  ],
  clusters: [
    cluster(1, [frame('a', 'DSC00001'), frame('b', 'DSC00002'), frame('c', 'DSC00003')]),
    cluster(2, [frame('d', 'DSC00004'), frame('e', 'DSC00005')]),
  ],
};

test('one encounter splits between species, and unnamed frames are reported', () => {
  const { identifications, untagged } = parseIdentifications(
    `// comment
     DSC00001 | northern cardinal | female | high | Red bill
     dsc00002..DSC00004 | Carolina Wren | unknown | medium | White eyebrow`,
    manifest,
  );
  assert.deepEqual(
    identifications.map((i) => [i.cluster, i.uuids, i.commonName, i.scientificName, i.qualifierRaw, i.onChecklist]),
    [
      [1, ['a'], 'Northern Cardinal', 'Cardinalis cardinalis', 'Female', true],
      [1, ['b', 'c'], 'Carolina Wren', 'Thryothorus ludovicianus', null, true],
      [2, ['d'], 'Carolina Wren', 'Thryothorus ludovicianus', null, true],
    ],
  );
  assert.deepEqual(untagged, ['DSC00005']);
});

test('a species off the checklist is kept and flagged when written in full', () => {
  const { identifications } = parseIdentifications('#2 | Snowy Egret (Egretta thula) | unknown | high | Yellow feet', manifest);
  assert.equal(identifications[0]!.onChecklist, false);
  assert.equal(identifications[0]!.scientificName, 'Egretta thula');
  assert.deepEqual(identifications[0]!.uuids, ['d', 'e']);
});

test('mistakes are refused with the line number', () => {
  const refuses = (text: string, message: RegExp) => assert.throws(() => parseIdentifications(text, manifest), message);
  refuses('#1 | Carolina Ren | unknown | high | x', /line 1: "Carolina Ren" is not on the checklist/);
  refuses('\nDSC09999 | Carolina Wren | unknown | high | x', /line 2: no frame DSC09999/);
  refuses('#1 | Carolina Wren | unknown | high | x\nDSC00002 | Northern Cardinal | male | high | x', /line 2: DSC00002 is already named/);
  refuses('#1 | Carolina Wren | boy | high | x', /sex must be/);
  refuses('DSC00003..DSC00001 | Carolina Wren | unknown | high | x', /runs backwards/);
  refuses('#1 | Carolina Wren | high', /expected: frames/);
  refuses('DSC00001..DSC00002..DSC09999 | Carolina Wren | unknown | high | x', /not one range/);
});

test('a range does not swallow another camera', () => {
  const mixed = { ...manifest, clusters: [cluster(1, [frame('a', 'DSC00001'), frame('p', 'IMG_9'), frame('b', 'DSC00002')])] };
  assert.throws(() => parseIdentifications('DSC00001..DSC00002 | Carolina Wren | unknown | high | x', mixed), /also covers IMG_9/);
});

test('a listed species keeps the checklist name, however it is written, and doubt is shown', () => {
  const { identifications } = parseIdentifications('#1 | Northern Cardinal (Some form) | unknown | low | Red', manifest);
  assert.equal(identifications[0]!.scientificName, 'Cardinalis cardinalis');
  assert.equal(identifications[0]!.onChecklist, true);
  assert.deepEqual(identifications[0]!.notes, ['Red', 'Uncertain identification.']);
});
