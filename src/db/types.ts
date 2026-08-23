/** Core domain types for the sighting database. */

/**
 * Normalized sex/composition of the birds in a single photo.
 *
 * `mixed` covers any photo showing more than one bird of differing sex — the
 * source descriptions express this several ways ("Mixed flock", "Male and
 * Female", "Mixed"), all of which collapse here. The verbatim wording is kept
 * on `qualifierRaw` so normalization is never lossy.
 */
export type Sex = 'male' | 'female' | 'unknown' | 'mixed';

export type Confidence = 'high' | 'medium' | 'low';

/** The result of parsing one Apple Photos description field. */
export interface ParsedDescription {
  commonName: string;
  /** Null when the description carries no scientific name, e.g. "Unknown Duck". */
  scientificName: string | null;
  /** The qualifier exactly as written after the em dash, or null if absent. */
  qualifierRaw: string | null;
  sex: Sex;
  /** Full location string as written, e.g. "Example Park, Springfield, Somestate". */
  locationName: string | null;
  /** Observational notes, one entry per line. */
  notes: string[];
  /** e.g. "Near Threatened." — only present for non-Least-Concern species. */
  conservationStatus: string | null;
}

export interface GpsCoordinates {
  latitude: number;
  longitude: number;
}

/**
 * A birding location. Populated from any of three sources — an eBird hotspot,
 * iPhone GPS triangulation, or the user — and reused by name thereafter.
 */
export interface Location extends Partial<GpsCoordinates> {
  /** Kebab-case slug derived from the name. Stable primary key. */
  id: string;
  /** Full display name as it appears in photo descriptions. */
  name: string;
  /** How this location's coordinates were established. */
  source: 'ebird-hotspot' | 'photo-gps' | 'user' | 'unknown';
  /** eBird location id, the "L"-prefixed hotspot identifier, when known. */
  ebirdLocId?: string;
}

export interface Species {
  /** Preferred key: the eBird species code, e.g. "norcar". Null until resolved. */
  ebirdCode: string | null;
  commonName: string;
  scientificName: string | null;
  /** Four-letter banding code, e.g. "NOCA". From eBird taxonomy, never guessed. */
  bandingCode: string | null;
  conservationStatus: string | null;
}

/** One photo of one bird. `uuid` is the primary key — never the filename. */
export interface PhotoRecord {
  /** Apple Photos asset UUID. Filenames collide when the camera rolls over. */
  uuid: string;
  originalFilename: string | null;
  /** Local capture time, ISO 8601, after any camera clock correction. */
  takenAt: string;
  /** Raw EXIF local time before correction, when a correction was applied. */
  takenAtRaw?: string;
  commonName: string;
  scientificName: string | null;
  sex: Sex;
  qualifierRaw: string | null;
  locationId: string | null;
  notes: string[];
  conservationStatus: string | null;
  confidence: Confidence;
  /** Groups photos of the same individual bird. */
  sightingId: string | null;
  gps?: GpsCoordinates;
  /** eBird checklist that grounded this identification, when one applied. */
  ebirdSubId?: string;
  /** True when the ID was not on the covering checklist — needs human review. */
  offChecklist?: boolean;
}

export interface Database {
  version: 1;
  /** ISO 8601. Set when the file is written. */
  updatedAt: string;
  locations: Location[];
  species: Species[];
  photos: PhotoRecord[];
}

export function emptyDatabase(): Database {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    locations: [],
    species: [],
    photos: [],
  };
}

/** Kebab-case slug for a location name; the leading segment before the comma. */
export function locationSlug(name: string): string {
  const head = name.split(',')[0] ?? name;
  return head
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
