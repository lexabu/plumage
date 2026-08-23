import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  matchPhoto,
  parseLocalTimestamp,
  toWindow,
  type ChecklistWindow,
} from '../src/ebird/match.ts';
import { normalizeSubId } from '../src/ebird/client.ts';

function window(
  subId: string,
  obsDt: string,
  durationHrs: number,
  codes: string[] = ['norcar'],
): ChecklistWindow {
  return toWindow({
    subId,
    locId: 'L000000',
    obsDt,
    durationHrs,
    obs: codes.map((speciesCode) => ({ speciesCode })),
  });
}

test('matches a photo inside the checklist window', () => {
  const result = matchPhoto('2026-08-23 09:15:00', [
    window('S1', '2026-08-23 08:00', 2.5),
  ]);

  assert.ok(result);
  assert.equal(result.withinWindow, true);
  assert.equal(result.minutesOutside, 0);
});

test('matches a photo just outside the window within tolerance', () => {
  const result = matchPhoto('2026-08-23 11:00:00', [
    window('S1', '2026-08-23 08:00', 2.5),
  ]);

  assert.ok(result);
  assert.equal(result.withinWindow, false);
  assert.equal(result.minutesOutside, 30);
});

test('rejects a photo beyond tolerance', () => {
  assert.equal(
    matchPhoto('2026-08-23 18:00:00', [window('S1', '2026-08-23 08:00', 2.5)]),
    null,
  );
});

test('never matches across dates', () => {
  assert.equal(
    matchPhoto('2026-08-24 09:00:00', [window('S1', '2026-08-23 08:00', 2.5)]),
    null,
  );
});

test('prefers the narrowest containing window', () => {
  const result = matchPhoto('2026-08-23 09:00:00', [
    window('S-allday', '2026-08-23 06:00', 12),
    window('S-walk', '2026-08-23 08:00', 2.5),
  ]);

  assert.equal(result?.window.subId, 'S-walk');
});

test('picks the nearest window when none contains the photo', () => {
  const result = matchPhoto('2026-08-23 12:00:00', [
    window('S-morning', '2026-08-23 08:00', 2),
    window('S-afternoon', '2026-08-23 13:00', 2),
  ]);

  assert.equal(result?.window.subId, 'S-afternoon');
  assert.equal(result?.minutesOutside, 60);
});

// A camera with a wrong clock matches nothing, and the miss is indistinguishable
// from "no checklist that day" — so corrections must be applied upstream.
test('a photo with an uncorrected camera date matches nothing', () => {
  const windows = [window('S1', '2023-05-13 08:00', 3)];

  assert.equal(matchPhoto('2022-05-12 09:00:00', windows), null);
  assert.ok(matchPhoto('2023-05-13 09:00:00', windows));
});

test('handles a checklist with no duration as an instant', () => {
  const incidental = toWindow({
    subId: 'S1',
    locId: 'L000000',
    obsDt: '2026-08-23 08:00',
    obs: [{ speciesCode: 'norcar' }],
  });

  assert.equal(incidental.start, incidental.end);
  assert.ok(matchPhoto('2026-08-23 08:20:00', [incidental]));
});

test('parses local timestamps in both photo and eBird formats', () => {
  const withSeconds = parseLocalTimestamp('2026-08-23 09:15:30');
  const withoutSeconds = parseLocalTimestamp('2026-08-23 09:15');
  assert.equal(withSeconds - withoutSeconds, 30_000);
  assert.ok(!Number.isNaN(parseLocalTimestamp('2026-08-23T09:15:30')));
  assert.ok(Number.isNaN(parseLocalTimestamp('not a date')));
});

test('accepts a checklist id or a full URL', () => {
  assert.equal(normalizeSubId('S000000000'), 'S000000000');
  assert.equal(
    normalizeSubId('https://ebird.org/checklist/S000000000'),
    'S000000000',
  );
  assert.equal(normalizeSubId('  S000000000  '), 'S000000000');
  assert.throws(() => normalizeSubId('not-a-checklist'));
});
