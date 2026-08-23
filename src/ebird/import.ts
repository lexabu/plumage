/**
 * Imports eBird checklists into the local store and folds what they teach into
 * the sighting database: the hotspot becomes a location with authoritative
 * coordinates, and each species gains its official banding code.
 */

import { EbirdClient, normalizeSubId, type Checklist } from './client.ts';
import { TaxonomyCache, bandingCodeOf } from './taxonomy.ts';
import { ChecklistStore, type StoredChecklist } from './store.ts';
import { upsertLocation, upsertSpecies } from '../db/database.ts';
import type { Database } from '../db/types.ts';

export interface ImportResult {
  checklist: StoredChecklist;
  /** True when this checklist was already in the store and got refreshed. */
  refreshed: boolean;
  /** Species codes the taxonomy could not resolve. */
  unresolved: string[];
}

export async function importChecklist(
  input: string,
  options: {
    client: EbirdClient;
    taxonomy: TaxonomyCache;
    store: ChecklistStore;
    database: Database;
  },
): Promise<ImportResult> {
  const { client, taxonomy, store, database } = options;
  const subId = normalizeSubId(input);
  const refreshed = store.has(subId);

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
    species,
    importedAt: new Date().toISOString(),
  };

  store.put(stored);

  // Register the hotspot as a location. `upsertLocation` only fills gaps, so an
  // existing entry keeps whatever coordinates it already had.
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) {
    upsertLocation(database, locationName, {
      latitude,
      longitude,
      source: 'ebird-hotspot',
      ebirdLocId: checklist.locId,
    });
  } else {
    upsertLocation(database, locationName, { ebirdLocId: checklist.locId });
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

  return { checklist: stored, refreshed, unresolved };
}
