/**
 * Prepares a day's photos for identification.
 *
 * Splits the day into encounters, resolves where the day happened, gathers the
 * candidate species from any covering checklist, and renders sample frames to
 * look at. The output is a manifest: everything needed to identify the day,
 * with no identification performed yet.
 *
 * Separating this from the vision step keeps the expensive, deterministic work
 * (SQLite, clustering, resizing, checklist matching) testable and re-runnable,
 * and lets the identification itself come from either the API or an interactive
 * session without changing anything upstream.
 */

import { join } from 'node:path';

import type { PhotosLibrary, PhotoAsset } from '../photos/library.ts';
import { clusterByTime, sampleFrames, type Cluster } from '../photos/cluster.ts';
import { renderThumbnails } from '../photos/thumbs.ts';
import { matchPhoto, toWindow, type ChecklistWindow } from '../ebird/match.ts';
import type { ChecklistStore, StoredChecklist } from '../ebird/store.ts';

export interface CandidateSpecies {
  commonName: string;
  scientificName: string;
  bandingCode: string | null;
  /** Count as reported on the checklist; "X" means present but uncounted. */
  howManyStr?: string;
}

export interface PreparedFrame {
  uuid: string;
  originalFilename: string | null;
  takenAt: string;
  /** Path to the downscaled copy to look at. */
  thumbnailPath: string;
}

export interface PreparedCluster {
  index: number;
  startedAt: string;
  endedAt: string;
  frameCount: number;
  /** Frames selected for viewing — first, middle, last. */
  samples: PreparedFrame[];
  /** Every uuid in the cluster, so an identification can apply to all of them. */
  allUuids: string[];
  /** Checklist covering this cluster, when one does. */
  ebirdSubId: string | null;
  locationName: string | null;
}

export interface DayManifest {
  date: string;
  photoCount: number;
  clusterCount: number;
  /** Where the day happened, when a single location could be established. */
  locationName: string | null;
  latitude: number | null;
  longitude: number | null;
  /**
   * Species recorded on covering checklists. A prior for identification, never
   * ground truth — birds get photographed without being logged.
   */
  candidates: CandidateSpecies[];
  /** True when no checklist covered the day, so candidates are unavailable. */
  ungrounded: boolean;
  clusters: PreparedCluster[];
  missingOriginals: string[];
  thumbnailDir: string;
}

export interface PrepareOptions {
  library: PhotosLibrary;
  store: ChecklistStore;
  date: string;
  originalsDir: string;
  workDir: string;
  filenamePrefixes?: string[];
  /** Restrict to favorites, reproducing a Photos smart album condition. */
  favorite?: boolean;
  /** Restrict to a camera model, matched as a substring like Photos does. */
  cameraModel?: string;
  gapSeconds?: number;
  samplesPerCluster?: number;
  /** Pull iCloud-only originals down through Photos rather than skipping them. */
  exportMissing?: boolean;
  /** Restrict to photos with no description yet, leaving reviewed work alone. */
  undescribedOnly?: boolean;
}

function candidatesFrom(checklists: StoredChecklist[]): CandidateSpecies[] {
  const byName = new Map<string, CandidateSpecies>();
  for (const checklist of checklists) {
    for (const species of checklist.species) {
      if (byName.has(species.commonName)) continue;
      byName.set(species.commonName, {
        commonName: species.commonName,
        scientificName: species.scientificName,
        bandingCode: species.bandingCode,
        ...(species.howManyStr ? { howManyStr: species.howManyStr } : {}),
      });
    }
  }
  return [...byName.values()].sort((a, b) =>
    a.commonName.localeCompare(b.commonName),
  );
}

export function prepareDay(options: PrepareOptions): DayManifest {
  const {
    library,
    store,
    date,
    originalsDir,
    workDir,
    filenamePrefixes,
    gapSeconds,
    samplesPerCluster = 3,
  } = options;

  const assets = library.select({
    date,
    ...(filenamePrefixes ? { filenamePrefixes } : {}),
    ...(options.favorite ? { favorite: true } : {}),
    ...(options.cameraModel ? { cameraModel: options.cameraModel } : {}),
    ...(options.undescribedOnly ? { undescribedOnly: true } : {}),
  });
  const clusters = clusterByTime(assets, gapSeconds);

  const dayChecklists = store.onDate(date);
  const windows: ChecklistWindow[] = dayChecklists.map((checklist) =>
    toWindow({
      subId: checklist.subId,
      locId: checklist.locId,
      obsDt: checklist.obsDt,
      ...(checklist.durationHrs !== undefined
        ? { durationHrs: checklist.durationHrs }
        : {}),
      obs: checklist.species.map((s) => ({ speciesCode: s.speciesCode })),
    }),
  );

  const thumbnailDir = join(workDir, date);
  const missingOriginals: string[] = [];

  const prepared: PreparedCluster[] = clusters.map((cluster: Cluster) => {
    const samples = sampleFrames(cluster, samplesPerCluster);
    const { thumbnails, missing } = renderThumbnails(samples, {
      originalsDir,
      outputDir: thumbnailDir,
      ...(options.exportMissing ? { exportMissing: true } : {}),
    });
    for (const asset of missing) {
      missingOriginals.push(asset.originalFilename ?? asset.uuid);
    }

    // Match on the cluster's start; a cluster is short enough that any frame in
    // it lands in the same window.
    const match = matchPhoto(cluster.startedAt, windows);
    const checklist = match ? store.get(match.window.subId) : undefined;

    return {
      index: cluster.index,
      startedAt: cluster.startedAt,
      endedAt: cluster.endedAt,
      frameCount: cluster.assets.length,
      samples: thumbnails.map((t) => ({
        uuid: t.asset.uuid,
        originalFilename: t.asset.originalFilename,
        takenAt: t.asset.takenAt,
        thumbnailPath: t.path,
      })),
      allUuids: cluster.assets.map((a: PhotoAsset) => a.uuid),
      ebirdSubId: checklist?.subId ?? null,
      locationName: checklist?.locationName ?? null,
    };
  });

  // A day is treated as single-location only when every grounded cluster agrees;
  // otherwise the location belongs to each cluster, not to the day.
  const locationNames = new Set(
    prepared.map((c) => c.locationName).filter((n): n is string => n !== null),
  );
  const singleLocation = locationNames.size === 1 ? [...locationNames][0]! : null;
  const locatingChecklist = singleLocation
    ? dayChecklists.find((c) => c.locationName === singleLocation)
    : undefined;

  return {
    date,
    photoCount: assets.length,
    clusterCount: clusters.length,
    locationName: singleLocation,
    latitude: locatingChecklist?.latitude ?? null,
    longitude: locatingChecklist?.longitude ?? null,
    candidates: candidatesFrom(dayChecklists),
    ungrounded: dayChecklists.length === 0,
    clusters: prepared,
    missingOriginals,
    thumbnailDir,
  };
}
