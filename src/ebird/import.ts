/**
 * Imports eBird checklists into the local store and folds what they teach into
 * the sighting database: the hotspot becomes a location with authoritative
 * coordinates, and each species gains its official banding code.
 */

import { EbirdClient, normalizeSubId, type Checklist } from './client.ts';
import { TaxonomyCache, bandingCodeOf } from './taxonomy.ts';
import type { StoredChecklist } from './store.ts';
import { upsertLocation, upsertSpecies } from '../db/database.ts';
import type { Database } from '../db/types.ts';

/** Fetches a checklist. `unresolved` lists species codes the taxonomy does not know. */
export async function fetchChecklist(
  input: string,
  client: EbirdClient,
  taxonomy: TaxonomyCache,
): Promise<{ checklist: StoredChecklist; unresolved: string[] }> {
  const subId = normalizeSubId(input);

  const checklist: Checklist = await client.checklist(subId);
  const codes = checklist.obs.map((o) => o.speciesCode);
  const resolved = await taxonomy.resolve(client, codes);

  // The hotspot is the authority on where this checklist happened. A private
  // location has no hotspot record, so a lookup failure degrades to the raw
  // location id rather than aborting the import.
  let locationName = checklist.locId;
  let latitude = Number.NaN;
  let longitude = Number.NaN;
  try {
    const hotspot = await client.hotspot(checklist.locId);
    locationName = hotspot.name;
    latitude = hotspot.latitude;
    longitude = hotspot.longitude;
  } catch {
    // Leave the coordinates unset; the location registry tolerates that and
    // other sources can still fill them in.
  }

  const unresolved: string[] = [];
  const species = checklist.obs.map((observation) => {
    const entry = resolved.get(observation.speciesCode);
    if (!entry) unresolved.push(observation.speciesCode);
    return {
      speciesCode: observation.speciesCode,
      commonName: entry?.comName ?? observation.speciesCode,
      scientificName: entry?.sciName ?? '',
      bandingCode: bandingCodeOf(entry),
      ...(observation.howManyStr ? { howManyStr: observation.howManyStr } : {}),
    };
  });

  const stored: StoredChecklist = {
    subId,
    locId: checklist.locId,
    locationName,
    latitude,
    longitude,
    obsDt: checklist.obsDt,
    ...(checklist.durationHrs !== undefined
      ? { durationHrs: checklist.durationHrs }
      : {}),
    ...(checklist.numObservers !== undefined
      ? { numObservers: checklist.numObservers }
      : {}),
    ...(checklist.userDisplayName
      ? { userDisplayName: checklist.userDisplayName }
      : {}),
    ...(checklist.projId === 'EBIRD_MERLIN' ? { merlin: true as const } : {}),
    species,
    importedAt: new Date().toISOString(),
  };

  return { checklist: stored, unresolved };
}

/** Folds a fetched checklist's location and species into the sighting database. */
export function recordChecklist(database: Database, checklist: StoredChecklist): void {
  const { locationName, latitude, longitude, locId, species } = checklist;

  // Register the hotspot as a location. `upsertLocation` only fills gaps, so an
  // existing entry keeps whatever coordinates it already had.
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    upsertLocation(database, locationName, {
      latitude,
      longitude,
      source: 'ebird-hotspot',
      ebirdLocId: locId,
    });
  } else {
    upsertLocation(database, locationName, { ebirdLocId: locId });
  }

  // Backfill authoritative codes onto species already in the database, and
  // register any that are new.
  for (const entry of species) {
    upsertSpecies(database, entry.commonName, {
      scientificName: entry.scientificName || null,
      ebirdCode: entry.speciesCode,
      bandingCode: entry.bandingCode,
    });
  }
}
