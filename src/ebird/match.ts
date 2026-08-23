/**
 * Matches photos to the eBird checklist that covers when they were taken, and
 * turns that checklist into a candidate species list.
 *
 * The candidate list is a *prior*, never ground truth. A checklist records what
 * you logged, not what is in the frame — birds get photographed and never
 * entered, and shared checklists carry another observer's entries. So a match
 * raises confidence and supplies a location, while an identification that falls
 * outside the list is flagged for review rather than overridden.
 */

import type { Checklist } from './client.ts';

/** How far outside a checklist's window a photo can fall and still match. */
export const DEFAULT_TOLERANCE_MINUTES = 60;

export interface ChecklistWindow {
  subId: string;
  locId: string;
  /** Local start, epoch milliseconds. */
  start: number;
  /** Local end, epoch milliseconds. Equals start when duration is unknown. */
  end: number;
  /** Local calendar date, YYYY-MM-DD. */
  date: string;
  speciesCodes: string[];
}

/**
 * Parses a local timestamp with no timezone designator.
 *
 * Both sides of this comparison are local wall-clock: photo EXIF is local to
 * the camera, and eBird's `obsDt` is local to the hotspot. Attaching a zone to
 * either would shift one relative to the other, so both are read as naive local
 * time and compared directly.
 */
export function parseLocalTimestamp(value: string): number {
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value.trim());
  if (!match) return Number.NaN;

  const [, year, month, day, hour, minute, second] = match;
  return new Date(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour ?? 0),
    Number(minute ?? 0),
    Number(second ?? 0),
  ).getTime();
}

export function toWindow(checklist: Checklist): ChecklistWindow {
  const start = parseLocalTimestamp(checklist.obsDt);
  const durationMs = (checklist.durationHrs ?? 0) * 3_600_000;

  return {
    subId: checklist.subId,
    locId: checklist.locId,
    start,
    end: start + durationMs,
    date: checklist.obsDt.slice(0, 10),
    speciesCodes: checklist.obs.map((o) => o.speciesCode),
  };
}

export interface MatchResult {
  window: ChecklistWindow;
  /** True when the photo falls inside the window rather than near it. */
  withinWindow: boolean;
  /** Minutes outside the window; zero when inside. */
  minutesOutside: number;
}

/**
 * Finds the checklist covering a photo's capture time.
 *
 * IMPORTANT: `takenAt` must already have any camera clock correction applied.
 * A camera whose clock is wrong will match nothing, and the failure is silent —
 * it looks exactly like "no checklist that day" rather than like an error.
 *
 * Preference order: a window containing the photo (narrowest wins, so a
 * specific walk beats an all-day list), then the nearest window on the same
 * date within tolerance.
 */
export function matchPhoto(
  takenAt: string,
  windows: ChecklistWindow[],
  toleranceMinutes: number = DEFAULT_TOLERANCE_MINUTES,
): MatchResult | null {
  const timestamp = parseLocalTimestamp(takenAt);
  if (Number.isNaN(timestamp)) return null;

  const date = takenAt.slice(0, 10);
  const sameDate = windows.filter((w) => w.date === date);
  if (sameDate.length === 0) return null;

  const containing = sameDate
    .filter((w) => timestamp >= w.start && timestamp <= w.end)
    .sort((a, b) => a.end - a.start - (b.end - b.start));

  if (containing[0]) {
    return { window: containing[0], withinWindow: true, minutesOutside: 0 };
  }

  let best: MatchResult | null = null;
  for (const window of sameDate) {
    const distanceMs =
      timestamp < window.start ? window.start - timestamp : timestamp - window.end;
    const minutesOutside = Math.max(0, distanceMs) / 60_000;
    if (minutesOutside > toleranceMinutes) continue;
    if (!best || minutesOutside < best.minutesOutside) {
      best = { window, withinWindow: false, minutesOutside };
    }
  }

  return best;
}
