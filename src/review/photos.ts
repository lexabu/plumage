/**
 * What a review asks of Photos: which photo is selected, to export one, and to
 * import an approved edit as a new photo.
 *
 * Nothing here writes to a photo that was already in the library. The import
 * script reads the original's date and sets properties only on the photo that
 * `import` just returned.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

import { EDITED_KEYWORD } from '../photos/albums.ts';
import { osascript } from '../photos/osascript.ts';
import { exportPhoto, readable } from '../photos/sheets.ts';

/** Photos writes an id as `<uuid>/L0/001`; the database holds the first part. */
const uuidOf = (id: string): string => id.split('/')[0]!;

const SELECTION = `
tell application "Photos"
  set found to ""
  repeat with p in (get selection)
    set found to found & (id of p) & linefeed
  end repeat
end tell
return found
`;

export function selectedUuid(): string {
  const [id, ...others] = osascript(SELECTION, [], 60_000).trim().split('\n').filter(Boolean);
  if (!id) throw new Error('No photo is selected in Photos. Click one and run this again');
  if (others.length > 0) throw new Error(`${others.length + 1} photos are selected in Photos. Select only one`);
  return uuidOf(id);
}

/** argv: the edited file, the original's id, the keyword. */
const IMPORT = `
on run argv
  set edited to POSIX file (item 1 of argv) as alias
  tell application "Photos"
    set takenOn to date of media item id (item 2 of argv)
    with timeout of 175 seconds
      set added to import {edited} skip check duplicates true
    end timeout
    if (count of added) is not 1 then error "imported " & (count of added) & " photos, not 1"
    set copy_ to item 1 of added
    set newId to id of copy_
    try
      set date of copy_ to takenOn
      set keywords of copy_ to {item 3 of argv}
    on error message
      return newId & tab & message
    end try
  end tell
  return newId
end run
`;

/** Adds the edited file to Photos as a new photo. `problem` says what could not be set on it. */
export function importEdit(file: string, originalUuid: string): { uuid: string; problem: string | null } {
  const [id = '', problem] = osascript(IMPORT, [file, originalUuid, EDITED_KEYWORD], 180_000).trim().split('\t');
  if (!id) throw new Error('Photos did not say which photo it added');
  return { uuid: uuidOf(id), problem: problem ?? null };
}

export function exportTo(folder: string, uuid: string, version: 'original' | 'edited'): string {
  mkdirSync(folder, { recursive: true });
  const file = exportPhoto(uuid, folder, version);
  if (!file) throw new Error('Photos did not export the photo. Check that this app may control Photos (System Settings > Privacy & Security > Automation) and, if the photo is in iCloud, the connection');
  return readable(file, join(folder, `${uuid}.jpg`));
}
