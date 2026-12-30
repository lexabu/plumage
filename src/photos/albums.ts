/**
 * Keeps one Photos album per species, and reads which photo the owner picked.
 *
 * These are ordinary albums, not smart ones: Photos cannot create a smart album
 * from a script, and smart albums do not sync to iPhone.
 */

import type { PhotoRecord } from '../db/types.ts';
import { speciesOnly } from '../identify/prepare.ts';
import type { PhotoAsset, PhotosLibrary } from './library.ts';
import { osascript } from './osascript.ts';

export const SPECIES_FOLDER = 'Bird Species';
/** The keyword that marks a pick. Photos on iPhone has no keywords, so an album does the same job. */
export const PICK_KEYWORD = 'Website Pick';
export const PICK_ALBUM = 'Website Picks';
/** The keyword on an edited duplicate, so it can be told from the original. */
export const EDITED_KEYWORD = 'Edited Copy';

export interface AlbumChange {
  title: string;
  /** Photos to add; when replacing, every photo the album should hold. None deletes it. */
  uuids: string[];
  /** Photos can add to an album but not remove from it, so one holding a wrong bird is replaced. */
  replace: boolean;
}

export function bySpecies(photos: PhotoRecord[]): Map<string, PhotoRecord[]> {
  const groups = new Map<string, PhotoRecord[]>();
  for (const photo of photos) {
    const name = speciesOnly(photo.commonName);
    const group = groups.get(name);
    if (group) group.push(photo);
    else groups.set(name, [photo]);
  }
  return new Map([...groups].sort(([a], [b]) => a.localeCompare(b)));
}

/**
 * Only albums named for a known species are touched. A photo leaves one when it
 * is tagged as another bird; an untagged photo the owner added stays.
 */
export function planAlbums(photos: PhotoRecord[], knownSpecies: string[], existing: Map<string, Set<string>>): AlbumChange[] {
  const changes: AlbumChange[] = [];
  const species = bySpecies(photos);
  const tagged = new Map(photos.map((p) => [p.uuid, speciesOnly(p.commonName)]));
  for (const title of new Set([...species.keys(), ...knownSpecies.map(speciesOnly)])) {
    const wanted = (species.get(title) ?? []).map((p) => p.uuid);
    const current = existing.get(title) ?? new Set<string>();
    const kept = [...current].filter((uuid) => (tagged.get(uuid) ?? title) === title);
    const replace = kept.length < current.size;
    const uuids = replace ? [...new Set([...kept, ...wanted])] : wanted.filter((uuid) => !current.has(uuid));
    if (replace || uuids.length > 0) changes.push({ title, uuids, replace });
  }
  if (!existing.has(PICK_ALBUM)) changes.push({ title: PICK_ALBUM, uuids: [], replace: false });
  return changes;
}

export interface Pick {
  uuid: string;
  originalFilename: string | null;
}

/**
 * Which photos are the same shot. A copy Plumage made belongs to the photo `originals`
 * names. A duplicate made in Photos keeps its original's file name and exact capture time.
 */
export function shotsIn(assets: PhotoAsset[], originals: Map<string, string>): {
  /** The photo a copy was made from, or the nearest one before it that was not deleted. */
  sourceOf: (photo: PhotoAsset) => PhotoAsset | undefined;
  /** The first photo in that chain. */
  originalOf: (photo: PhotoAsset) => PhotoAsset;
  shotOf: (photo: PhotoAsset) => string;
} {
  const byUuid = new Map(assets.map((a) => [a.uuid, a]));
  const sourceOf = (photo: PhotoAsset): PhotoAsset | undefined => {
    let uuid = originals.get(photo.uuid);
    while (uuid !== undefined && !byUuid.has(uuid)) uuid = originals.get(uuid);
    return uuid === undefined ? undefined : byUuid.get(uuid);
  };
  const originalOf = (photo: PhotoAsset): PhotoAsset => {
    const source = sourceOf(photo);
    return source ? originalOf(source) : photo;
  };
  const shotOf = (photo: PhotoAsset) => {
    const { uuid, originalFilename, createdAt } = originalOf(photo);
    return originalFilename ? `${originalFilename} ${createdAt}` : uuid;
  };
  return { sourceOf, originalOf, shotOf };
}

/**
 * The picks for each species. More than one means the owner still has to choose.
 *
 * A species with a photo in `chosen` ignores its other picks. When a photo and
 * its duplicate are equally picked they count once, and the edited one is listed.
 */
export function picksBySpecies(
  assets: PhotoAsset[],
  tagged: PhotoRecord[],
  marks: { picked: Set<string>; chosen: Set<string>; edited: Set<string>; originals: Map<string, string> },
): { picks: Map<string, Pick[]>; untagged: string[] } {
  const speciesByUuid = new Map(tagged.map((p) => [p.uuid, speciesOnly(p.commonName)]));
  const { originalOf, shotOf } = shotsIn(assets, marks.originals);
  const shots = Map.groupBy(assets.filter((a) => marks.picked.has(a.uuid) || marks.chosen.has(a.uuid)), shotOf);

  const found: { species: string; pick: PhotoAsset; chosen: boolean }[] = [];
  const untagged: string[] = [];
  for (const copies of shots.values()) {
    const chosen = copies.filter((c) => marks.chosen.has(c.uuid));
    const marked = chosen.length > 0 ? chosen : copies;
    const edited = marked.filter((c) => marks.edited.has(c.uuid));
    // Unedited duplicates are the same picture, so one is enough. Two edits are not: the owner has to choose.
    const listed = edited.length > 0 ? edited : [marked.find((c) => speciesByUuid.has(c.uuid)) ?? marked[0]!];
    const species = copies.map((c) => speciesByUuid.get(c.uuid) ?? speciesByUuid.get(originalOf(c).uuid)).find((name) => name !== undefined);
    if (species) found.push(...listed.map((pick) => ({ species, pick, chosen: chosen.length > 0 })));
    else untagged.push(...listed.map((pick) => pick.uuid));
  }

  const picks = new Map<string, Pick[]>();
  for (const [species, group] of [...Map.groupBy(found, (f) => f.species)].sort(([a], [b]) => a.localeCompare(b))) {
    const chosen = group.filter((f) => f.chosen);
    picks.set(species, (chosen.length > 0 ? chosen : group).map(({ pick }) => ({ uuid: pick.uuid, originalFilename: pick.originalFilename })));
  }
  return { picks, untagged };
}

export function pickedUuids(library: PhotosLibrary): Set<string> {
  const album = library.albumsInFolder(SPECIES_FOLDER).get(PICK_ALBUM) ?? [];
  return new Set([...library.withKeyword(PICK_KEYWORD), ...album]);
}

/**
 * argv: folder, album, "replace" or "", then UUIDs. Returns one `uuid<TAB>message`
 * line per failure. A replacement is filled before the old album goes, and is
 * dropped instead if any photo fails, so a failure never costs an album.
 */
const SCRIPT = `
on run argv
  set folderName to item 1 of argv
  set albumName to item 2 of argv
  set replacing to (item 3 of argv) is "replace"
  set failures to ""
  tell application "Photos"
    if not (exists folder folderName) then make new folder named folderName
    set f to folder folderName
    set oldId to ""
    if exists album albumName of f then set oldId to id of album albumName of f
    if replacing and (count of argv) is 3 then
      if oldId is not "" then delete album id oldId of f
      return ""
    end if
    if replacing or oldId is "" then
      set targetId to id of (make new album named albumName at f)
    else
      set targetId to oldId
    end if
    set target to album id targetId of f
    repeat with i from 4 to (count of argv)
      set assetId to item i of argv
      try
        add {media item id assetId} to target
      on error message
        set failures to failures & assetId & tab & message & linefeed
      end try
    end repeat
    if replacing and oldId is not "" then
      if failures is "" then
        delete album id oldId of f
      else
        delete target
      end if
    end if
  end tell
  return failures
end run
`;

/** One message per photo, or for the album itself, that Photos refused. */
export function writeAlbum(change: AlbumChange): string[] {
  try {
    const output = osascript(
      SCRIPT,
      [SPECIES_FOLDER, change.title, change.replace ? 'replace' : '', ...change.uuids],
      60_000 + 2_000 * change.uuids.length,
    );
    return output.split('\n').filter(Boolean).map((line) => line.replace('\t', ': '));
  } catch (error) {
    return [(error as Error).message];
  }
}
