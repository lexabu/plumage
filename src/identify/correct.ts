/**
 * Corrects identifications that were already written.
 *
 * Misidentifications are found later — a field mark gets reconsidered, or
 * someone who knows the species better looks at the photo. Fixing one has to
 * update Photos and the database together, or the two drift apart and the
 * description in the library stops matching the record.
 *
 * Notes are replaced along with the name, not kept. A note written for the
 * wrong species usually contains the reasoning that produced the error, and
 * leaving it attached to the corrected name preserves a false justification.
 */

import { writePhotos, type PhotoWrite } from '../photos/write.ts';
import { renderDescription } from '../photos/parse.ts';
import { upsertSpecies } from '../db/database.ts';
import { assignSightingIds, deriveProvisionalCode } from '../db/sighting.ts';
import type { Confidence, Database, PhotoRecord, Sex } from '../db/types.ts';

export interface CorrectionTarget {
  /** Correct only these photos. Takes precedence over the filters below. */
  uuids?: string[];
  /** Correct photos currently carrying this common name. */
  fromCommonName?: string;
  /** Restrict to a single local date. */
  date?: string;
}

export interface Correction {
  commonName: string;
  scientificName: string | null;
  /** Replaces the existing notes. Omit only when the notes remain accurate. */
  notes?: string[];
  sex?: Sex;
  qualifierRaw?: string | null;
  confidence?: Confidence;
  conservationStatus?: string | null;
}

export interface CorrectionReport {
  matched: PhotoRecord[];
  /**
   * The name each matched photo carried before the correction. Captured up
   * front because `matched` holds live records that this function mutates, so
   * reading `commonName` afterwards reports the new name, not the old one.
   */
  previousNames: Map<string, string>;
  written: number;
  failures: { uuid: string; message: string }[];
}

export function selectForCorrection(
  database: Database,
  target: CorrectionTarget,
): PhotoRecord[] {
  if (target.uuids && target.uuids.length > 0) {
    const wanted = new Set(target.uuids);
    return database.photos.filter((p) => wanted.has(p.uuid));
  }

  return database.photos.filter((photo) => {
    if (target.fromCommonName && photo.commonName !== target.fromCommonName) {
      return false;
    }
    if (target.date && !photo.takenAt.startsWith(target.date)) return false;
    return target.fromCommonName !== undefined || target.date !== undefined;
  });
}

export function applyCorrection(
  database: Database,
  target: CorrectionTarget,
  correction: Correction,
  options: { dryRun?: boolean } = {},
): CorrectionReport {
  const matched = selectForCorrection(database, target);
  const report: CorrectionReport = {
    matched,
    previousNames: new Map(matched.map((p) => [p.uuid, p.commonName])),
    written: 0,
    failures: [],
  };
  if (matched.length === 0) return report;

  upsertSpecies(database, correction.commonName, {
    scientificName: correction.scientificName,
    conservationStatus: correction.conservationStatus ?? null,
  });

  const writes: PhotoWrite[] = [];

  for (const photo of matched) {
    const notes = correction.notes ?? photo.notes;
    const location = photo.locationId
      ? database.locations.find((l) => l.id === photo.locationId)
      : undefined;

    const description = renderDescription({
      commonName: correction.commonName,
      scientificName: correction.scientificName,
      qualifierRaw:
        correction.qualifierRaw !== undefined
          ? correction.qualifierRaw
          : photo.qualifierRaw,
      sex: correction.sex ?? photo.sex,
      locationName: location?.name ?? null,
      notes,
      conservationStatus: correction.conservationStatus ?? null,
    });

    writes.push({
      uuid: photo.uuid,
      description,
      ...(photo.gps
        ? { latitude: photo.gps.latitude, longitude: photo.gps.longitude }
        : {}),
    });
  }

  if (options.dryRun) {
    report.written = writes.length;
    return report;
  }

  const result = writePhotos(writes);
  report.written = result.written;
  report.failures = result.failures;

  // Only update records Photos accepted, so the database never claims a
  // correction the library did not receive.
  const failed = new Set(result.failures.map((f) => f.uuid));
  for (const photo of matched) {
    if (failed.has(photo.uuid)) continue;
    photo.commonName = correction.commonName;
    photo.scientificName = correction.scientificName;
    if (correction.notes) photo.notes = correction.notes;
    if (correction.sex) photo.sex = correction.sex;
    if (correction.qualifierRaw !== undefined) {
      photo.qualifierRaw = correction.qualifierRaw;
    }
    if (correction.confidence) photo.confidence = correction.confidence;
    photo.conservationStatus = correction.conservationStatus ?? null;
    // The identification changed, so any checklist agreement recorded against
    // the old name no longer applies.
    delete photo.offChecklist;
  }

  // Sighting ids embed the species code, so they must be regenerated.
  assignSightingIds(database.photos, (commonName) => {
    const species = database.species.find((s) => s.commonName === commonName);
    return species?.bandingCode ?? deriveProvisionalCode(commonName);
  });

  return report;
}
