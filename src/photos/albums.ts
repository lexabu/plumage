/**
 * Keeps one Photos album per species, and reads which photo the owner picked.
 *
 * These are ordinary albums, not smart ones: Photos cannot create a smart album
 * from a script, and smart albums do not sync to iPhone.
 */

import { execFileSync } from 'node:child_process';

import type { PhotoRecord } from '../db/types.ts';
import { speciesOnly } from '../identify/prepare.ts';
import type { PhotosLibrary } from './library.ts';
import type { WriteResult } from './write.ts';

export const SPECIES_FOLDER = 'Bird Species';
/** The keyword that marks a pick. Photos on iPhone has no keywords, so an album does the same job. */
export const PICK_KEYWORD = 'Website Pick';
export const PICK_ALBUM = 'Website Picks';

export interface AlbumChange {
  title: string;
  /** Photos to add; when rebuilding, every photo the album should hold. */
  uuids: string[];
  /** Photos can add to an album but not remove from it, so a stale album is made again. */
  rebuild: boolean;
}

export interface AlbumPlan {
  changes: AlbumChange[];
  /** Albums in the folder that match no tagged species. Left for the owner to delete. */
  unmatched: string[];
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

export function planAlbums(photos: PhotoRecord[], existing: Map<string, Set<string>>): AlbumPlan {
  const changes: AlbumChange[] = [];
  const species = bySpecies(photos);
  for (const [title, group] of species) {
    const wanted = group.map((p) => p.uuid);
    const current = existing.get(title) ?? new Set<string>();
    const rebuild = [...current].some((uuid) => !wanted.includes(uuid));
    const uuids = rebuild ? wanted : wanted.filter((uuid) => !current.has(uuid));
    if (uuids.length > 0) changes.push({ title, uuids, rebuild });
  }
  if (!existing.has(PICK_ALBUM)) changes.push({ title: PICK_ALBUM, uuids: [], rebuild: false });
  return {
    changes,
    unmatched: [...existing.keys()].filter((title) => title !== PICK_ALBUM && !species.has(title)),
  };
}

/** Species with at least one picked photo. More than one means the owner still has to choose. */
export function picksBySpecies(photos: PhotoRecord[], picked: Set<string>): Map<string, PhotoRecord[]> {
  return bySpecies(photos.filter((p) => picked.has(p.uuid)));
}

export function pickedUuids(library: PhotosLibrary): Set<string> {
  const album = library.albumsInFolder(SPECIES_FOLDER).get(PICK_ALBUM) ?? [];
  return new Set([...library.withKeyword(PICK_KEYWORD), ...album]);
}

/** argv: folder, album, "rebuild" or "", then UUIDs. Returns one `uuid<TAB>message` line per failure. */
const SCRIPT = `
on run argv
  set folderName to item 1 of argv
  set albumName to item 2 of argv
  set failures to ""
  tell application "Photos"
    if not (exists folder folderName) then make new folder named folderName
    set f to folder folderName
    if (item 3 of argv) is "rebuild" and (exists album albumName of f) then delete album albumName of f
    if not (exists album albumName of f) then make new album named albumName at f
    set target to album albumName of f
    repeat with i from 4 to (count of argv)
      set assetId to item i of argv
      try
        add {media item id assetId} to target
      on error message
        set failures to failures & assetId & tab & message & linefeed
      end try
    end repeat
  end tell
  return failures
end run
`;

export function writeAlbum(change: AlbumChange): WriteResult['failures'] {
  const output = execFileSync(
    '/usr/bin/osascript',
    ['-e', SCRIPT, SPECIES_FOLDER, change.title, change.rebuild ? 'rebuild' : '', ...change.uuids],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 60_000 + 2_000 * change.uuids.length },
  );
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [uuid = '', message = ''] = line.split('\t');
      return { uuid, message };
    });
}
