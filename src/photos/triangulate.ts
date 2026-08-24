/**
 * Infers where a GPS-less camera was, from other photos taken the same day.
 *
 * Most cameras have no GPS receiver, but a phone carried on the same walk does.
 * Grouping that day's phone coordinates into clusters gives a strong hint about
 * where the camera was — a hint to confirm, never an answer to apply silently.
 *
 * The hazard is photos saved from messages: they carry the *sender's* location,
 * not yours, and land in the library with the same day's timestamp. A single
 * saved screenshot from another state will otherwise anchor a whole day to the
 * wrong place. Clusters are therefore reported separately with their spread and
 * time range, so an outlier group is visible rather than averaged in.
 */

import type { PhotoAsset } from './library.ts';

/** Coordinates further apart than this are treated as different places. */
export const DEFAULT_CLUSTER_RADIUS_KM = 5;

export interface GpsCluster {
  latitude: number;
  longitude: number;
  /** Photos contributing to this cluster. */
  count: number;
  /** Greatest distance from the cluster centre, in kilometres. */
  spreadKm: number;
  earliestAt: string;
  latestAt: string;
  /** Distinct camera models contributing, useful for spotting foreign photos. */
  sources: string[];
}

/** Great-circle distance in kilometres. */
export function distanceKm(
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const EARTH_RADIUS_KM = 6371;
  const toRadians = (d: number) => (d * Math.PI) / 180;

  const dLat = toRadians(bLat - aLat);
  const dLon = toRadians(bLon - aLon);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRadians(aLat)) * Math.cos(toRadians(bLat)) * Math.sin(dLon / 2) ** 2;

  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Groups GPS-bearing assets into place clusters, largest first.
 *
 * A day at one park yields a single cluster. A day that also includes a photo
 * saved from someone else's message yields a second, tiny, far-away cluster —
 * which is exactly the signal that it should not be trusted.
 */
export function clusterByLocation(
  assets: PhotoAsset[],
  radiusKm: number = DEFAULT_CLUSTER_RADIUS_KM,
): GpsCluster[] {
  const located = assets.filter(
    (a): a is PhotoAsset & { latitude: number; longitude: number } =>
      a.latitude !== null && a.longitude !== null,
  );

  const groups: (PhotoAsset & { latitude: number; longitude: number })[][] = [];

  for (const asset of located) {
    const group = groups.find((g) =>
      g.some((m) => distanceKm(m.latitude, m.longitude, asset.latitude, asset.longitude) <= radiusKm),
    );
    if (group) group.push(asset);
    else groups.push([asset]);
  }

  return groups
    .map((group) => {
      const latitude = group.reduce((s, a) => s + a.latitude, 0) / group.length;
      const longitude = group.reduce((s, a) => s + a.longitude, 0) / group.length;
      const times = group.map((a) => a.takenAt).sort();

      return {
        latitude: round(latitude, 5),
        longitude: round(longitude, 5),
        count: group.length,
        spreadKm: round(
          Math.max(...group.map((a) => distanceKm(latitude, longitude, a.latitude, a.longitude))),
          2,
        ),
        earliestAt: times[0]!,
        latestAt: times[times.length - 1]!,
        sources: [
          ...new Set(group.map((a) => a.originalFilename?.slice(0, 3) ?? 'unknown')),
        ].sort(),
      };
    })
    .sort((a, b) => b.count - a.count);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
