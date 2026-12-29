/**
 * Checks the frames chosen for one checklist before anyone uploads them.
 *
 * A frame goes on the checklist only when it was tagged against that checklist
 * and its species is on it. Nothing here uploads: photos on eBird are public.
 */

import type { PhotoRecord } from '../db/types.ts';
import { frameName } from '../identify/ids.ts';
import { speciesOnly } from '../identify/prepare.ts';
import type { StoredChecklist } from './store.ts';

/** eBird's limit for one species on one checklist. */
const MAX_PER_SPECIES = 20;

export interface PackedFrame {
  uuid: string;
  frame: string;
  /** The checklist's own name for the species: the row the photo goes under. */
  species: string;
  /** The identification was not certain, so look again before approving. */
  checkId: boolean;
}

export function packFrames(checklist: StoredChecklist, photos: PhotoRecord[], names: string[]): PackedFrame[] {
  const rows = new Map(checklist.species.map((s) => [speciesOnly(s.commonName), s.commonName]));
  const tagged = photos.filter((p) => p.ebirdSubId === checklist.subId);

  const packed = [...new Set(names.map(frameName))].map((name): PackedFrame => {
    const matches = tagged.filter((p) => frameName(p.originalFilename ?? p.uuid) === name);
    if (matches.length !== 1) throw new Error(`${matches.length || 'No'} photos named ${name} are tagged for ${checklist.subId}`);
    const photo = matches[0]!;
    const species = rows.get(photo.commonName);
    if (!species) throw new Error(`${name} is a ${photo.commonName}, which is not on ${checklist.subId}`);
    return { uuid: photo.uuid, frame: name, species, checkId: photo.confidence !== 'high' };
  });

  for (const [species, frames] of Map.groupBy(packed, (p) => p.species)) {
    if (frames.length > MAX_PER_SPECIES) throw new Error(`${frames.length} photos of ${species}; eBird takes ${MAX_PER_SPECIES}`);
  }
  return packed.sort((a, b) => a.species.localeCompare(b.species) || a.frame.localeCompare(b.frame));
}
