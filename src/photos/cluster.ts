/**
 * Groups photos into encounters.
 *
 * A burst of frames of one bird is one encounter, not N identifications. On a
 * typical walk a few hundred frames collapse to a couple dozen encounters, so
 * clustering first turns identification from a per-frame cost into a
 * per-encounter one — and an encounter is exactly the unit a sighting id names.
 *
 * Clustering is on capture time alone. That deliberately does not assume one
 * species per cluster: the camera swings between subjects, and ponds hold mixed
 * flocks. Callers must confirm a cluster is single-species by sampling more
 * than one frame before applying an identification to the whole group.
 */

import type { PhotoAsset } from './library.ts';
import { parseLocalTimestamp } from '../ebird/match.ts';

/** Frames further apart than this belong to different encounters. */
export const DEFAULT_CLUSTER_GAP_SECONDS = 60;

export interface Cluster {
  /** 1-based index in capture order. */
  index: number;
  assets: PhotoAsset[];
  startedAt: string;
  endedAt: string;
}

export function clusterByTime(
  assets: PhotoAsset[],
  gapSeconds: number = DEFAULT_CLUSTER_GAP_SECONDS,
): Cluster[] {
  const ordered = [...assets]
    .filter((a) => a.takenAt)
    .sort((a, b) => a.takenAt.localeCompare(b.takenAt));

  if (ordered.length === 0) return [];

  const clusters: PhotoAsset[][] = [];
  let current: PhotoAsset[] = [ordered[0]!];

  for (let i = 1; i < ordered.length; i += 1) {
    const previous = ordered[i - 1]!;
    const asset = ordered[i]!;
    const gap =
      (parseLocalTimestamp(asset.takenAt) - parseLocalTimestamp(previous.takenAt)) /
      1000;

    if (gap > gapSeconds) {
      clusters.push(current);
      current = [asset];
    } else {
      current.push(asset);
    }
  }
  clusters.push(current);

  return clusters.map((group, index) => ({
    index: index + 1,
    assets: group,
    startedAt: group[0]!.takenAt,
    endedAt: group[group.length - 1]!.takenAt,
  }));
}

/**
 * Picks frames to look at from a cluster: first, middle, and last, so a cluster
 * that drifts onto a second bird shows it rather than hiding behind one frame.
 * Returns every frame when the cluster is smaller than the sample size.
 */
export function sampleFrames(cluster: Cluster, count = 3): PhotoAsset[] {
  const { assets } = cluster;
  if (assets.length <= count) return [...assets];

  const picks = new Set<number>();
  for (let i = 0; i < count; i += 1) {
    picks.add(Math.round((i * (assets.length - 1)) / (count - 1)));
  }
  return [...picks].sort((a, b) => a - b).map((i) => assets[i]!);
}
