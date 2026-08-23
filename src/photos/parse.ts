/**
 * Converts between the Apple Photos description field and structured sighting
 * data. This is the recovery path: the description written into each photo is
 * the only durable record of an identification, so parsing must be lossless
 * enough to rebuild the database from Photos alone.
 *
 * Canonical description shape:
 *
 *   Blue Grosbeak (Passerina caerulea) — Male
 *   Location: Example Meadow Park, Springfield, Somestate
 *   Low in wildflower meadow, partially obscured by vegetation.
 *   Near Threatened.
 *
 * Line 1 and the `Location:` line are structural; everything else is notes,
 * except a trailing conservation status drawn from a closed vocabulary.
 */

import type { ParsedDescription, Sex } from '../db/types.ts';

/**
 * Photos descriptions use three different line terminators depending on how
 * they were written: AppleScript's `return` emits CR, so descriptions written
 * through that path are CR-separated while others are LF-separated. Splitting
 * on `\n` alone silently collapses a CR-separated description into one line
 * and loses the location and notes entirely.
 */
const LINE_BREAK = /\r\n|\r|\n/;

const LOCATION_PREFIX = 'Location:';

/**
 * Closed vocabulary of IUCN/ESA statuses the pipeline records. Least Concern is
 * deliberately absent — it is the default and is never written.
 */
const CONSERVATION_STATUSES = [
  'Critically Endangered',
  'Federally Endangered',
  'Federally Threatened',
  'Near Threatened',
  'Endangered',
  'Threatened',
  'Vulnerable',
];

const CONSERVATION_RE = new RegExp(
  `^(${CONSERVATION_STATUSES.join('|')})\\.?$`,
  'i',
);

/** `Common Name (Scientific name) — Qualifier`, where the qualifier is optional. */
const HEAD_RE = /^(.+?)\s*\(([^)]+)\)\s*(?:[—–-]\s*(.*))?$/;

/**
 * Maps the free-text qualifier onto a normalized sex. The corpus contains
 * "Male", "Female", "Unknown", "Unknown sex", "Mixed", "Mixed flock", and
 * "Male and Female"; anything unrecognized degrades to `unknown` rather than
 * guessing.
 */
export function normalizeSex(qualifier: string | null): Sex {
  if (!qualifier) return 'unknown';
  const q = qualifier.trim().toLowerCase();
  if (q === 'male') return 'male';
  if (q === 'female') return 'female';
  // Checked before the bare male/female tests below so "Male and Female" and
  // "Mixed flock" both land on `mixed` rather than matching a substring.
  if (q.includes('mixed') || (q.includes('male') && q.includes('female'))) {
    return 'mixed';
  }
  if (q.startsWith('male')) return 'male';
  if (q.startsWith('female')) return 'female';
  return 'unknown';
}

/**
 * Parses one description field.
 *
 * Returns null only when the text carries no `Location:` line and no
 * parenthesized scientific name — i.e. it is not one of our descriptions at
 * all. Callers should treat null as "skip, not a bird record", and should
 * report the count rather than dropping silently.
 */
export function parseDescription(raw: string): ParsedDescription | null {
  const lines = raw
    .split(LINE_BREAK)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  if (lines.length === 0) return null;

  const head = lines[0]!;
  const rest = lines.slice(1);

  const locationLine = rest.find((l) => l.startsWith(LOCATION_PREFIX));
  const headMatch = HEAD_RE.exec(head);

  // Neither structural marker present — not one of ours.
  if (!locationLine && !headMatch) return null;

  let commonName: string;
  let scientificName: string | null;
  let qualifierRaw: string | null;

  if (headMatch) {
    commonName = headMatch[1]!.trim();
    scientificName = headMatch[2]!.trim();
    const qualifier = headMatch[3]?.trim();
    qualifierRaw = qualifier ? qualifier : null;
  } else {
    // No scientific name, e.g. a bare "Unknown Duck" heading.
    commonName = head;
    scientificName = null;
    qualifierRaw = null;
  }

  const body = rest.filter((l) => l !== locationLine);

  // A conservation status is only recognized as the final line; the same words
  // appearing mid-notes stay notes.
  let conservationStatus: string | null = null;
  const tail = body[body.length - 1];
  if (tail && CONSERVATION_RE.test(tail)) {
    conservationStatus = tail;
    body.pop();
  }

  return {
    commonName,
    scientificName,
    qualifierRaw,
    sex: normalizeSex(qualifierRaw),
    locationName: locationLine
      ? locationLine.slice(LOCATION_PREFIX.length).trim()
      : null,
    notes: body,
    conservationStatus,
  };
}

/**
 * Renders a description for writing back to Photos. Inverse of
 * `parseDescription` for any value that round-trips.
 *
 * Emits LF separators. AppleScript's `return` produces CR, which is why part of
 * the existing corpus is CR-separated; the writer passes this string through as
 * data rather than concatenating with `return`, so new writes stay LF.
 *
 * The date is deliberately omitted — it already lives in EXIF.
 */
export function renderDescription(parsed: ParsedDescription): string {
  const head = parsed.scientificName
    ? `${parsed.commonName} (${parsed.scientificName})`
    : parsed.commonName;

  const lines = [parsed.qualifierRaw ? `${head} — ${parsed.qualifierRaw}` : head];

  if (parsed.locationName) {
    lines.push(`${LOCATION_PREFIX} ${parsed.locationName}`);
  }
  lines.push(...parsed.notes);
  if (parsed.conservationStatus) {
    lines.push(parsed.conservationStatus);
  }

  return lines.join('\n');
}
