/**
 * Applies reviewed identifications: writes each photo's description and GPS
 * back into Apple Photos, and records the result in the sighting database.
 *
 * An identification names a cluster, not a frame, so it fans out to every photo
 * in that cluster. Photos is written first and the database second, so the
 * database never claims a description that Photos does not actually carry.
 */

import type { DayManifest, PreparedCluster } from './prepare.ts';
import { writePhotos, type PhotoWrite } from '../photos/write.ts';
import { renderDescription } from '../photos/parse.ts';
import { upsertLocation, upsertSpecies } from '../db/database.ts';
import { assignSightingIds, deriveProvisionalCode } from '../db/sighting.ts';
import type { Confidence, Database, PhotoRecord, Sex } from '../db/types.ts';

/** One reviewed identification, keyed to a cluster in the manifest. */
export interface Identification {
  cluster: number;
  /**
   * Specific frames this identification covers, when the cluster holds more
   * than one species. Clustering is on capture time alone, so a burst can drift
   * onto a second bird; listing uuids splits the cluster instead of applying
   * one name to all of it. Omit to cover every frame in the cluster.
   */
  uuids?: string[];
  /** Null when the bird could not be identified; the cluster is then skipped. */
  commonName: string | null;
  scientificName: string | null;
  sex: Sex;
  qualifierRaw: string | null;
  confidence: Confidence;
  /** False when the species is not on the covering checklist. */
  onChecklist: boolean | null;
  notes: string[];
  conservationStatus?: string | null;
  /** Free text explaining an uncertain call; appended to the notes. */
  review?: string;
}

export interface ApplyReport {
  clustersApplied: number;
  clustersSkipped: number;
  photosWritten: number;
  failures: { uuid: string; message: string }[];
  /** Identifications not on the covering checklist — worth a second look. */
  offChecklist: string[];
  /** Clusters left unidentified. */
  unidentified: number[];
}

function findCluster(
  manifest: DayManifest,
  index: number,
): PreparedCluster | undefined {
  return manifest.clusters.find((c) => c.index === index);
}

/**
 * Builds the description text for a photo.
 *
 * An uncertainty note is folded into the visible description rather than kept
 * only in the database, so the caveat travels with the photo instead of living
 * somewhere the viewer will not look.
 */
function describe(
  identification: Identification,
  locationName: string | null,
): string {
  const notes = [...identification.notes];
  if (identification.review) notes.push(`Uncertain: ${identification.review}`);

  return renderDescription({
    commonName: identification.commonName!,
    scientificName: identification.scientificName,
    qualifierRaw: identification.qualifierRaw,
    sex: identification.sex,
    locationName,
    notes,
    conservationStatus: identification.conservationStatus ?? null,
  });
}

export function applyIdentifications(
  manifest: DayManifest,
  identifications: Identification[],
  database: Database,
  options: { dryRun?: boolean } = {},
): ApplyReport {
  const report: ApplyReport = {
    clustersApplied: 0,
    clustersSkipped: 0,
    photosWritten: 0,
    failures: [],
    offChecklist: [],
    unidentified: [],
  };

  const writes: PhotoWrite[] = [];
  const pending: PhotoRecord[] = [];

  for (const identification of identifications) {
    const cluster = findCluster(manifest, identification.cluster);
    if (!cluster) {
      report.clustersSkipped += 1;
      continue;
    }

    if (!identification.commonName) {
      report.unidentified.push(identification.cluster);
      report.clustersSkipped += 1;
      continue;
    }

    const locationName = cluster.locationName ?? manifest.locationName;
    const description = describe(identification, locationName);

    if (identification.onChecklist === false) {
      report.offChecklist.push(
        `cluster ${identification.cluster}: ${identification.commonName}`,
      );
    }

    const location = locationName
      ? upsertLocation(database, locationName, {
          ...(manifest.latitude !== null && manifest.longitude !== null
            ? {
                latitude: manifest.latitude,
                longitude: manifest.longitude,
                source: 'ebird-hotspot' as const,
              }
            : {}),
        })
      : null;

    upsertSpecies(database, identification.commonName, {
      scientificName: identification.scientificName,
      conservationStatus: identification.conservationStatus ?? null,
    });

    // The identification covers the whole cluster unless it names frames.
    const targets = identification.uuids ?? cluster.allUuids;
    const unknown = targets.filter((u) => !cluster.allUuids.includes(u));
    if (unknown.length > 0) {
      throw new Error(
        `Identification for cluster ${identification.cluster} names ` +
          `${unknown.length} uuid(s) that are not in it: ${unknown.join(', ')}`,
      );
    }

    for (const uuid of targets) {
      const sample = cluster.samples.find((s) => s.uuid === uuid);

      writes.push({
        uuid,
        description,
        ...(manifest.latitude !== null && manifest.longitude !== null
          ? { latitude: manifest.latitude, longitude: manifest.longitude }
          : {}),
      });

      pending.push({
        uuid,
        originalFilename: sample?.originalFilename ?? null,
        takenAt: sample?.takenAt ?? cluster.startedAt,
        commonName: identification.commonName,
        scientificName: identification.scientificName,
        sex: identification.sex,
        qualifierRaw: identification.qualifierRaw,
        locationId: location?.id ?? null,
        notes: identification.notes,
        conservationStatus: identification.conservationStatus ?? null,
        confidence: identification.confidence,
        sightingId: null,
        ...(cluster.ebirdSubId ? { ebirdSubId: cluster.ebirdSubId } : {}),
        ...(identification.onChecklist === false ? { offChecklist: true } : {}),
        ...(manifest.latitude !== null && manifest.longitude !== null
          ? { gps: { latitude: manifest.latitude, longitude: manifest.longitude } }
          : {}),
      });
    }

    report.clustersApplied += 1;
  }

  if (options.dryRun) {
    report.photosWritten = writes.length;
    return report;
  }

  const writeResult = writePhotos(writes);
  report.photosWritten = writeResult.written;
  report.failures = writeResult.failures;

  // Only record photos Photos actually accepted, so the database never claims a
  // description that is not really there.
  const failed = new Set(writeResult.failures.map((f) => f.uuid));
  for (const record of pending) {
    if (failed.has(record.uuid)) continue;
    const existing = database.photos.findIndex((p) => p.uuid === record.uuid);
    if (existing >= 0) database.photos[existing] = record;
    else database.photos.push(record);
  }

  assignSightingIds(database.photos, (commonName) => {
    const species = database.species.find((s) => s.commonName === commonName);
    return species?.bandingCode ?? deriveProvisionalCode(commonName);
  });

  database.photos.sort((a, b) => a.takenAt.localeCompare(b.takenAt));

  return report;
}
