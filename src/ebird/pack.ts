/**
 * Checks the frames chosen for one checklist before anyone uploads them.
 *
 * A frame goes on the checklist only when it was tagged against that checklist
 * and its species is on it. Nothing here uploads: photos on eBird are public.
 */

import type { PhotoRecord } from '../db/types.ts';
import { frameName } from '../identify/ids.ts';
import { speciesOnly } from '../identify/prepare.ts';
import type { PostedPhoto } from './posted.ts';
import { isGroup, type StoredChecklist } from './store.ts';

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

/**
 * Photos belong on the list for the walk they were taken on. Throws for a list
 * saved by Merlin, and for a solo list on a day that has a group walk.
 */
export function requireWalkList(checklist: StoredChecklist, sameDay: StoredChecklist[], ownOuting: boolean): void {
  if (checklist.merlin) throw new Error(`${checklist.subId} is a bird saved in Merlin, not a walk. Use the walk's checklist`);
  if (ownOuting || isGroup(checklist)) return;
  const walks = sameDay.filter(isGroup);
  if (walks.length > 0) {
    const list = walks.map((w) => `${w.subId} (${w.locationName}, ${w.obsDt.slice(11)}, ${w.numObservers} people)`).join(', ');
    throw new Error(`${checklist.subId} is a solo list, and that day has a group walk: ${list}. Use that one, or pass --own-outing if these photos are from a separate trip`);
  }
}

/** The tagged photo behind each name, and the checklist row it belongs under. A name is a frame or a Photos UUID. */
export function findFrames(checklist: StoredChecklist, photos: PhotoRecord[], names: string[]): PackedFrame[] {
  const rows = Map.groupBy(checklist.species.map((s) => s.commonName), speciesOnly);
  const tagged = photos.filter((p) => p.ebirdSubId === checklist.subId);

  const found = new Map<string, PackedFrame>();
  for (const name of names.map(frameName)) {
    const matches = tagged.filter((p) => p.uuid === name || (p.originalFilename && frameName(p.originalFilename) === name));
    if (matches.length > 1) throw new Error(`${matches.length} photos named ${name} are tagged for ${checklist.subId}; use the UUID: ${matches.map((p) => p.uuid).join(' or ')}`);
    const photo = matches[0];
    if (!photo) throw new Error(`No photos named ${name} are tagged for ${checklist.subId}`);
    const candidates = rows.get(photo.commonName);
    if (!candidates) throw new Error(`${name} is a ${photo.commonName}, which is not on ${checklist.subId}`);
    // A list can hold a species and its named forms; the caption only says the species.
    const species = candidates.length === 1 ? candidates[0]! : candidates.find((c) => c === photo.commonName);
    if (!species) throw new Error(`${name} could go under ${candidates.join(' or ')}; add it by hand`);
    if (!found.has(photo.uuid)) found.set(photo.uuid, { uuid: photo.uuid, frame: name, species, checkId: photo.confidence !== 'high' });
  }
  return [...found.values()].sort((a, b) => a.species.localeCompare(b.species) || a.frame.localeCompare(b.frame));
}

/** Splits the named photos into those to upload and those already on eBird, on any checklist. */
export function packFrames(
  checklist: StoredChecklist,
  photos: PhotoRecord[],
  names: string[],
  posted: PostedPhoto[],
): { frames: PackedFrame[]; alreadyPosted: (PackedFrame & { postedTo: string })[] } {
  const frames: PackedFrame[] = [];
  const alreadyPosted: (PackedFrame & { postedTo: string })[] = [];
  for (const frame of findFrames(checklist, photos, names)) {
    const there = posted.find((p) => p.uuid === frame.uuid);
    if (there) alreadyPosted.push({ ...frame, postedTo: there.subId });
    else frames.push(frame);
  }
  for (const [species, added] of Map.groupBy(frames, (f) => f.species)) {
    const there = posted.filter((p) => p.subId === checklist.subId && p.species === species).length;
    if (there + added.length > MAX_PER_SPECIES) {
      throw new Error(`${added.length} photos of ${species}, with ${there} already posted; eBird takes ${MAX_PER_SPECIES}`);
    }
  }
  return { frames, alreadyPosted };
}
