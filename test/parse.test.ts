import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  parseDescription,
  renderDescription,
  normalizeSex,
} from '../src/photos/parse.ts';

// Fixtures are synthetic. They mirror the structural shapes found in a real
// library (LF and CR separators, optional qualifier, optional conservation
// status, missing scientific name) without carrying real sighting data.

test('parses a canonical LF-separated description', () => {
  const parsed = parseDescription(
    'Blue Grosbeak (Passerina caerulea) — Male\n' +
      'Location: Example Meadow Park, Springfield, Somestate\n' +
      'Low in wildflower meadow, partially obscured by vegetation.',
  );

  assert.ok(parsed);
  assert.equal(parsed.commonName, 'Blue Grosbeak');
  assert.equal(parsed.scientificName, 'Passerina caerulea');
  assert.equal(parsed.sex, 'male');
  assert.equal(parsed.locationName, 'Example Meadow Park, Springfield, Somestate');
  assert.deepEqual(parsed.notes, [
    'Low in wildflower meadow, partially obscured by vegetation.',
  ]);
  assert.equal(parsed.conservationStatus, null);
});

// The regression that matters most: AppleScript's `return` writes CR, and
// splitting on \n alone collapses the whole description into a single line,
// losing location and notes without raising anything.
test('parses a CR-separated description identically', () => {
  const lf =
    'Mallard (Anas platyrhynchos) — Mixed flock\n' +
    'Location: Example Basin Reserve, Springfield, Somestate\n' +
    'Three birds in tight formation banking over riparian woodland.';
  const cr = lf.replace(/\n/g, '\r');

  assert.deepEqual(parseDescription(cr), parseDescription(lf));
  assert.equal(parseDescription(cr)?.notes.length, 1);
});

test('parses CRLF-separated descriptions', () => {
  const parsed = parseDescription(
    'Steller’s Jay (Cyanocitta stelleri) — Unknown\r\n' +
      'Location: Example Ridge, Springfield, Somestate\r\n' +
      'Perched on a low branch.',
  );
  assert.equal(parsed?.locationName, 'Example Ridge, Springfield, Somestate');
  assert.equal(parsed?.sex, 'unknown');
});

test('captures a trailing conservation status as its own field', () => {
  const parsed = parseDescription(
    'Painted Bunting (Passerina ciris) — Male\n' +
      'Location: Example Meadow Park, Springfield, Somestate\n' +
      'Distant, perched in brush.\n' +
      'Near Threatened.',
  );

  assert.equal(parsed?.conservationStatus, 'Near Threatened.');
  assert.deepEqual(parsed?.notes, ['Distant, perched in brush.']);
});

test('treats a status phrase mid-notes as a note, not a status', () => {
  const parsed = parseDescription(
    'Example Bird (Genus species) — Male\n' +
      'Location: Example Park, Springfield, Somestate\n' +
      'Near Threatened. Also foraging low in dense cover.',
  );

  assert.equal(parsed?.conservationStatus, null);
  assert.equal(parsed?.notes.length, 1);
});

test('handles a heading with no scientific name', () => {
  const parsed = parseDescription(
    'Unknown Duck\nLocation: Example Basin Reserve, Springfield, Somestate\nDistant silhouette on open water.',
  );

  assert.ok(parsed);
  assert.equal(parsed.commonName, 'Unknown Duck');
  assert.equal(parsed.scientificName, null);
  assert.equal(parsed.sex, 'unknown');
});

test('handles a heading with no qualifier', () => {
  const parsed = parseDescription(
    'Canada Goose (Branta canadensis)\nLocation: Example Pond, Springfield, Somestate\nSwimming.',
  );

  assert.equal(parsed?.qualifierRaw, null);
  assert.equal(parsed?.sex, 'unknown');
});

test('returns null for text that is not one of our descriptions', () => {
  assert.equal(parseDescription(''), null);
  assert.equal(parseDescription('A photo from the family reunion.'), null);
});

test('normalizes the full observed sex vocabulary', () => {
  assert.equal(normalizeSex('Male'), 'male');
  assert.equal(normalizeSex('Female'), 'female');
  assert.equal(normalizeSex('Unknown'), 'unknown');
  assert.equal(normalizeSex('Unknown sex'), 'unknown');
  assert.equal(normalizeSex('Mixed'), 'mixed');
  assert.equal(normalizeSex('Mixed flock'), 'mixed');
  assert.equal(normalizeSex('Male and Female'), 'mixed');
  assert.equal(normalizeSex(null), 'unknown');
});

test('render round-trips through parse', () => {
  const original =
    'Painted Bunting (Passerina ciris) — Male\n' +
    'Location: Example Meadow Park, Springfield, Somestate\n' +
    'Distant, perched in brush.\n' +
    'Near Threatened.';

  assert.equal(renderDescription(parseDescription(original)!), original);
});

test('render normalizes CR input to LF output', () => {
  const cr =
    'Mallard (Anas platyrhynchos) — Male\rLocation: Example Pond, Springfield, Somestate\rOn open water.';

  const rendered = renderDescription(parseDescription(cr)!);
  assert.ok(!rendered.includes('\r'));
  assert.deepEqual(parseDescription(rendered), parseDescription(cr));
});
