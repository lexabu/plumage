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
 * Applies a run of photos in one process: starting `osascript` costs far more
 * than the write itself. Each photo has its own `try`, so a deleted asset does
 * not abandon the rest. Returns one `uuid<TAB>message` line per failure.
 *
 * Photos identifies media items by UUID without the file extension.
 */
const SCRIPT = `
on run argv
  set failures to ""
  repeat with i from 1 to (count of argv) by 4
    set assetId to item i of argv
    set latText to item (i + 2) of argv
    try
      tell application "Photos"
        set p to media item id assetId
        set description of p to item (i + 1) of argv
        if latText is not "" then
          set location of p to {latText as real, (item (i + 3) of argv) as real}
        end if
      end tell
    on error message
      set failures to failures & assetId & tab & message & linefeed
    end try
  end repeat
  return failures
end run
`;

const PHOTOS_PER_PROCESS = 50;

/**
 * Writes a batch of photos.
 *
 * Failures are collected and returned rather than thrown, because a partial
 * write still needs to be recorded accurately in the database. When a whole
 * process dies, every photo it held counts as failed: some may have been
 * written, and writing them again is harmless.
 */
export function writePhotos(writes: PhotoWrite[]): WriteResult {
  const failures: WriteResult['failures'] = [];

  for (let start = 0; start < writes.length; start += PHOTOS_PER_PROCESS) {
    const batch = writes.slice(start, start + PHOTOS_PER_PROCESS);
    const args = batch.flatMap((w) => {
      const located = Number.isFinite(w.latitude) && Number.isFinite(w.longitude);
      return [w.uuid, w.description, located ? String(w.latitude) : '', located ? String(w.longitude) : ''];
    });
    try {
      const output = execFileSync('/usr/bin/osascript', ['-e', SCRIPT, ...args], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 30_000 + 5_000 * batch.length,
      });
      for (const line of output.split('\n').filter(Boolean)) {
        const [uuid = '', message = ''] = line.split('\t');
        failures.push({ uuid, message });
      }
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim();
      const message = stderr || (error as Error).message;
      failures.push(...batch.map((w) => ({ uuid: w.uuid, message })));
    }
  }

  return { written: writes.length - failures.length, failures };
}
