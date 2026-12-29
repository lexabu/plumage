/**
 * Prepares a day's photos for identification.
 *
 * Splits the day into encounters, resolves where the day happened, and gathers
 * the candidate species from any covering checklist. The output is a manifest:
 * everything needed to identify the day, with no identification performed yet.
 */

import type { GpsCoordinates } from '../db/types.ts';
import type { PhotoAsset } from '../photos/library.ts';
import { clusterByTime } from '../photos/cluster.ts';
import { matchPhoto, toWindow, type ChecklistWindow } from '../ebird/match.ts';
import { isGroup, type ChecklistStore, type StoredChecklist } from '../ebird/store.ts';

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
  gps: GpsCoordinates | null;
}

export interface DayManifest {
  date: string;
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
  const dayChecklists = store.onDate(date);
  const windowOf = (checklist: StoredChecklist): ChecklistWindow =>
    toWindow({
      subId: checklist.subId,
      locId: checklist.locId,
      obsDt: checklist.obsDt,
      ...(checklist.durationHrs !== undefined
        ? { durationHrs: checklist.durationHrs }
        : {}),
      obs: checklist.species.map((s) => ({ speciesCode: s.speciesCode })),
    });
  // A photo taken during a group walk belongs to it, even when a shorter solo list also covers
  // it. A bird saved in Merlin is not an outing, so it never takes a photo.
  const outings = dayChecklists.filter((c) => !c.merlin);
  const walks = outings.filter(isGroup).map(windowOf);
  const windows = outings.map(windowOf);
  const matchOf = (a: PhotoAsset) => {
    const walk = matchPhoto(a.takenAt, walks);
    return walk?.withinWindow ? walk : matchPhoto(a.takenAt, windows);
  };

  // Split by checklist first: a burst can run across the line between two walks,
  // and each photo takes its place from its own.
  const byChecklist = Map.groupBy(assets, (a) => matchOf(a)?.window.subId);
  const encounters = [...byChecklist]
    .flatMap(([subId, group]) => clusterByTime(group, gapSeconds).map((cluster) => ({ subId, cluster })))
    .sort((a, b) => a.cluster.startedAt.localeCompare(b.cluster.startedAt));

  const prepared = encounters.map(({ subId, cluster }, i): PreparedCluster => {
    const checklist = subId ? store.get(subId) : undefined;

    return {
      index: i + 1,
      startedAt: cluster.startedAt,
      endedAt: cluster.endedAt,
      frames: cluster.assets.map(({ uuid, originalFilename, takenAt }) => ({
        uuid,
        originalFilename,
        takenAt,
      })),
      ebirdSubId: checklist?.subId ?? null,
      locationName: checklist?.locationName ?? null,
      gps:
        checklist && Number.isFinite(checklist.latitude) && Number.isFinite(checklist.longitude)
          ? { latitude: checklist.latitude, longitude: checklist.longitude }
          : null,
    };
  });

  return {
    date,
    candidates: candidatesFrom(dayChecklists),
    ungrounded: dayChecklists.length === 0,
    clusters: prepared,
  };
}
