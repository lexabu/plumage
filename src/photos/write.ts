/**
 * Writes descriptions and GPS coordinates back into Apple Photos.
 *
 * Every write targets the asset UUID. Filenames are NOT unique: the camera
 * reuses DSC numbers when its counter rolls over, so the same original
 * filename can name two different birds years apart, and a filename-based
 * lookup silently overwrites the wrong photo.
 *
 * Values reach AppleScript as `argv` rather than being interpolated into the
 * script source. AppleScript string literals have no escape sequences, so a
 * description containing a quote or a newline is a syntax error when
 * interpolated, and interpolating user text into a script is an injection risk
 * regardless.
 */

import { execFileSync } from 'node:child_process';

export interface PhotoWrite {
  /** Apple Photos asset UUID. */
  uuid: string;
  description: string;
  latitude?: number;
  longitude?: number;
}

export interface WriteResult {
  written: number;
  failures: { uuid: string; message: string }[];
}

/**
 * Applies one photo's description and, when supplied, its coordinates.
 *
 * Photos identifies media items by UUID without the file extension.
 */
const SCRIPT = `
on run argv
  set assetId to item 1 of argv
  set newDescription to item 2 of argv
  set latText to item 3 of argv
  set lonText to item 4 of argv

  tell application "Photos"
    set p to media item id assetId
    set description of p to newDescription
    if latText is not "" then
      set location of p to {latText as real, lonText as real}
    end if
  end tell
end run
`;

/**
 * Writes a batch of photos.
 *
 * Each photo is a separate `osascript` invocation so that one failure — a
 * deleted asset, a UUID Photos will not resolve — does not abandon the rest of
 * the batch. Failures are collected and returned rather than thrown, because a
 * partial write still needs to be recorded accurately in the database.
 */
export function writePhotos(writes: PhotoWrite[]): WriteResult {
  const result: WriteResult = { written: 0, failures: [] };

  for (const write of writes) {
    const hasCoordinates =
      write.latitude !== undefined &&
      write.longitude !== undefined &&
      Number.isFinite(write.latitude) &&
      Number.isFinite(write.longitude);

    try {
      execFileSync(
        '/usr/bin/osascript',
        [
          '-e',
          SCRIPT,
          write.uuid,
          write.description,
          hasCoordinates ? String(write.latitude) : '',
          hasCoordinates ? String(write.longitude) : '',
        ],
        { stdio: ['ignore', 'ignore', 'pipe'], timeout: 30_000 },
      );
      result.written += 1;
    } catch (error) {
      const stderr = (error as { stderr?: Buffer }).stderr?.toString().trim();
      result.failures.push({
        uuid: write.uuid,
        message: stderr || (error as Error).message,
      });
    }
  }

  return result;
}
