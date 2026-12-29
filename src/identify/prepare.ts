/**
 * Prepares a day's photos for identification.
 *
 * Splits the day into encounters, resolves where the day happened, and gathers
 * the candidate species from any covering checklist. The output is a manifest:
 * everything needed to identify the day, with no identification performed yet.
 */

import type { PhotoAsset } from '../photos/library.ts';
import { clusterByTime } from '../photos/cluster.ts';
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
}

export interface PreparedCluster {
  index: number;
  startedAt: string;
  endedAt: string;
  frames: PreparedFrame[];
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
}

/** eBird names some forms, as in "Rock Pigeon (Feral Pigeon)"; captions name the species. */
export const speciesOnly = (name: string): string => name.replace(/\s*\(.*\)$/, '');

function candidatesFrom(checklists: StoredChecklist[]): CandidateSpecies[] {
  const byName = new Map<string, CandidateSpecies>();
  for (const species of checklists.flatMap((c) => c.species)) {
    const commonName = speciesOnly(species.commonName);
    if (byName.has(commonName)) continue;
    byName.set(commonName, {
      commonName,
      scientificName: speciesOnly(species.scientificName),
      bandingCode: species.bandingCode,
      ...(species.howManyStr ? { howManyStr: species.howManyStr } : {}),
    });
  }
  return [...byName.values()].sort((a, b) => a.commonName.localeCompare(b.commonName));
}

export function prepareDay(
  date: string,
  assets: PhotoAsset[],
  store: ChecklistStore,
  gapSeconds?: number,
): DayManifest {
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

  const prepared = clusters.map((cluster): PreparedCluster => {
    // Match on the cluster's start; a cluster is short enough that any frame in
    // it lands in the same window.
    const match = matchPhoto(cluster.startedAt, windows);
    const checklist = match ? store.get(match.window.subId) : undefined;

    return {
      index: cluster.index,
      startedAt: cluster.startedAt,
      endedAt: cluster.endedAt,
      frames: cluster.assets.map(({ uuid, originalFilename, takenAt }) => ({
        uuid,
        originalFilename,
        takenAt,
      })),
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
  };
}
