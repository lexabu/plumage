/**
 * Rebuilds the sighting database from the descriptions already written into
 * Apple Photos.
 *
 * Photos is the durable record: descriptions survive when a database file is
 * lost or a machine is replaced. This makes the JSON database a derived
 * artifact rather than a single point of failure, and it is the recovery path
 * when that file goes missing.
 *
 * Location coordinates are recovered here too, by averaging the GPS of the
 * photos already tagged to each location — so the location registry rebuilds
 * itself without eBird and without asking.
 */

import type { PhotoAsset } from '../photos/library.ts';
import { parseDescription } from '../photos/parse.ts';
import { assignSightingIds, deriveProvisionalCode } from './sighting.ts';
import { upsertLocation, upsertSpecies } from './database.ts';
import { type Database, type PhotoRecord, emptyDatabase } from './types.ts';

export interface RebuildReport {
  scanned: number;
  imported: number;
  /** Assets whose description is not one of ours — expected, not an error. */
  skipped: number;
  /** Assets that look like ours but failed to parse — investigate these. */
  failed: { uuid: string; description: string }[];
  locationsWithoutGps: string[];
}

interface GpsAccumulator {
  latitude: number;
  longitude: number;
  count: number;
}

export function rebuildFromAssets(assets: PhotoAsset[]): {
  database: Database;
  report: RebuildReport;
} {
  const database = emptyDatabase();
  const report: RebuildReport = {
    scanned: assets.length,
    imported: 0,
    skipped: 0,
    failed: [],
    locationsWithoutGps: [],
  };

  const gpsByLocation = new Map<string, GpsAccumulator>();

  for (const asset of assets) {
    if (!asset.description) {
      report.skipped += 1;
      continue;
    }

    const parsed = parseDescription(asset.description);
    if (!parsed) {
      report.skipped += 1;
      continue;
    }

    // A description carrying a location line is unambiguously ours; if it also
    // failed to yield a species name, that is a real defect worth surfacing
    // rather than a foreign description to skip.
    if (!parsed.commonName) {
      report.failed.push({ uuid: asset.uuid, description: asset.description });
      continue;
    }

    upsertSpecies(database, parsed.commonName, {
      scientificName: parsed.scientificName,
      conservationStatus: parsed.conservationStatus,
    });

    let locationId: string | null = null;
    if (parsed.locationName) {
      locationId = upsertLocation(database, parsed.locationName).id;

      if (asset.latitude !== null && asset.longitude !== null) {
        const accumulator = gpsByLocation.get(parsed.locationName) ?? {
          latitude: 0,
          longitude: 0,
          count: 0,
        };
        accumulator.latitude += asset.latitude;
        accumulator.longitude += asset.longitude;
        accumulator.count += 1;
        gpsByLocation.set(parsed.locationName, accumulator);
      }
    }

    const record: PhotoRecord = {
      uuid: asset.uuid,
      originalFilename: asset.originalFilename,
      takenAt: asset.takenAt,
      commonName: parsed.commonName,
      scientificName: parsed.scientificName,
      sex: parsed.sex,
      qualifierRaw: parsed.qualifierRaw,
      locationId,
      notes: parsed.notes,
      conservationStatus: parsed.conservationStatus,
      // These identifications were already reviewed when first written.
      confidence: 'high',
      sightingId: null,
      ...(asset.latitude !== null && asset.longitude !== null
        ? { gps: { latitude: asset.latitude, longitude: asset.longitude } }
        : {}),
    };

    database.photos.push(record);
    report.imported += 1;
  }

  // Recover each location's coordinates from the photos assigned to it.
  for (const location of database.locations) {
    const accumulator = gpsByLocation.get(location.name);
    if (accumulator && accumulator.count > 0) {
      location.latitude = round(accumulator.latitude / accumulator.count, 5);
      location.longitude = round(accumulator.longitude / accumulator.count, 5);
      location.source = 'photo-gps';
    } else {
      report.locationsWithoutGps.push(location.name);
    }
  }

  assignSightingIds(database.photos, (commonName) => {
    const species = database.species.find((s) => s.commonName === commonName);
    return species?.bandingCode ?? deriveProvisionalCode(commonName);
  });

  database.photos.sort((a, b) => a.takenAt.localeCompare(b.takenAt));
  database.species.sort((a, b) => a.commonName.localeCompare(b.commonName));
  database.locations.sort((a, b) => a.name.localeCompare(b.name));

  return { database, report };
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
