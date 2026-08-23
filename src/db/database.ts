/** Load and save the sighting database, and derive its rollups. */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';

import {
  type Database,
  type Location,
  type PhotoRecord,
  type Species,
  emptyDatabase,
  locationSlug,
} from './types.ts';

export function loadDatabase(path: string): Database {
  if (!existsSync(path)) return emptyDatabase();

  const parsed = JSON.parse(readFileSync(path, 'utf8')) as Database;
  if (parsed.version !== 1) {
    throw new Error(`Unsupported database version ${parsed.version} at ${path}`);
  }
  return parsed;
}

export function saveDatabase(path: string, db: Database): void {
  mkdirSync(dirname(path), { recursive: true });
  db.updatedAt = new Date().toISOString();
  writeFileSync(path, `${JSON.stringify(db, null, 2)}\n`, 'utf8');
}

/**
 * Finds a location by display name, or creates it.
 *
 * Location identity is the full name string as written in descriptions, which
 * is what makes the registry stable across the three sources that populate it
 * (eBird hotspot, photo GPS, user input).
 */
export function upsertLocation(
  db: Database,
  name: string,
  fields: Partial<Omit<Location, 'id' | 'name'>> = {},
): Location {
  const existing = db.locations.find((l) => l.name === name);
  if (existing) {
    // Only fill gaps — an established coordinate is not overwritten by a
    // lower-confidence source later. Latitude and longitude are written
    // together or not at all; half a coordinate is worse than none.
    const hasCoordinates =
      existing.latitude !== undefined && existing.longitude !== undefined;
    if (!hasCoordinates && fields.latitude !== undefined && fields.longitude !== undefined) {
      existing.latitude = fields.latitude;
      existing.longitude = fields.longitude;
      if (fields.source) existing.source = fields.source;
    }
    if (existing.ebirdLocId === undefined && fields.ebirdLocId !== undefined) {
      existing.ebirdLocId = fields.ebirdLocId;
    }
    return existing;
  }

  const created: Location = {
    id: locationSlug(name),
    name,
    source: fields.source ?? 'unknown',
    ...(fields.latitude !== undefined ? { latitude: fields.latitude } : {}),
    ...(fields.longitude !== undefined ? { longitude: fields.longitude } : {}),
    ...(fields.ebirdLocId !== undefined ? { ebirdLocId: fields.ebirdLocId } : {}),
  };
  db.locations.push(created);
  return created;
}

/** Finds a species by common name, or creates it. */
export function upsertSpecies(
  db: Database,
  commonName: string,
  fields: Partial<Omit<Species, 'commonName'>> = {},
): Species {
  const existing = db.species.find((s) => s.commonName === commonName);
  if (existing) {
    existing.scientificName ??= fields.scientificName ?? null;
    existing.ebirdCode ??= fields.ebirdCode ?? null;
    existing.bandingCode ??= fields.bandingCode ?? null;
    existing.conservationStatus ??= fields.conservationStatus ?? null;
    return existing;
  }

  const created: Species = {
    commonName,
    scientificName: fields.scientificName ?? null,
    ebirdCode: fields.ebirdCode ?? null,
    bandingCode: fields.bandingCode ?? null,
    conservationStatus: fields.conservationStatus ?? null,
  };
  db.species.push(created);
  return created;
}

export interface Summary {
  photos: number;
  /** Species you have photographed. */
  species: number;
  /**
   * Species known to the database, including those imported from checklists but
   * never photographed. Always at least `species`.
   */
  speciesKnown: number;
  locations: number;
  sightings: number;
  locationsWithGps: number;
  needsReview: number;
  dateRange: { first: string; last: string } | null;
}

export function summarize(db: Database): Summary {
  const dates = db.photos.map((p) => p.takenAt).filter(Boolean).sort();
  const sightings = new Set(
    db.photos.map((p) => p.sightingId).filter((s): s is string => s !== null),
  );

  // Importing a checklist registers every taxon on it, most of which were never
  // photographed. The headline count is what you have photos of; the full
  // registry is reported separately rather than inflating it.
  const photographed = new Set(db.photos.map((p) => p.commonName));

  return {
    photos: db.photos.length,
    species: photographed.size,
    speciesKnown: db.species.length,
    locations: db.locations.length,
    sightings: sightings.size,
    locationsWithGps: db.locations.filter((l) => l.latitude !== undefined).length,
    needsReview: db.photos.filter(
      (p) => p.confidence === 'low' || p.offChecklist === true,
    ).length,
    dateRange:
      dates.length > 0 ? { first: dates[0]!, last: dates[dates.length - 1]! } : null,
  };
}

/** Photo counts per species, most photographed first. */
export function speciesCounts(db: Database): { name: string; photos: number }[] {
  const counts = new Map<string, number>();
  for (const photo of db.photos) {
    counts.set(photo.commonName, (counts.get(photo.commonName) ?? 0) + 1);
  }
  return [...counts]
    .map(([name, photos]) => ({ name, photos }))
    .sort((a, b) => b.photos - a.photos || a.name.localeCompare(b.name));
}

export function photoByUuid(db: Database, uuid: string): PhotoRecord | undefined {
  return db.photos.find((p) => p.uuid === uuid);
}
