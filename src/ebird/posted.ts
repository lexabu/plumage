/**
 * The record of photos seen on a checklist's live page after an upload.
 *
 * eBird's API does not report photos, so nothing can rebuild this. It is one
 * JSON object per line and only ever appended to: commands running at once
 * cannot overwrite each other, and no other file's rewrite can drop it.
 */

import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const PostedPhoto = z.strictObject({
  subId: z.string().regex(/^S\d+$/),
  /** Apple Photos asset UUID. File names repeat across years, and some photos have none. */
  uuid: z.string().min(1),
  /** The checklist row it was added under. */
  species: z.string().min(1),
  /** ISO 8601. A date alone when the time was not kept. */
  readBackAt: z.union([z.iso.date(), z.iso.datetime({ offset: true })]),
});
export type PostedPhoto = z.infer<typeof PostedPhoto>;

export const postedPath = (configDir: string): string => join(configDir, 'posted-photos.jsonl');

const key = (p: PostedPhoto): string => `${p.subId} ${p.uuid}`;

function parseLine(line: string): PostedPhoto | null {
  try {
    return PostedPhoto.safeParse(JSON.parse(line)).data ?? null;
  } catch {
    return null;
  }
}

/**
 * Every posted photo, once per checklist: the first line wins. A line that
 * cannot be read stops the command, since skipping it could post a photo twice.
 */
export function readPosted(configDir: string): PostedPhoto[] {
  const path = postedPath(configDir);
  if (!existsSync(path)) return [];
  const posted = new Map<string, PostedPhoto>();
  for (const [i, line] of readFileSync(path, 'utf8').split('\n').entries()) {
    if (!line.trim()) continue;
    const photo = parseLine(line);
    if (!photo) throw new Error(`Cannot read line ${i + 1} of ${path}. Delete that line, then record its photo again: ${line}`);
    if (!posted.has(key(photo))) posted.set(key(photo), photo);
  }
  return [...posted.values()];
}

/** The photos not yet on record for their checklist. */
export function newlyPosted(posted: PostedPhoto[], photos: PostedPhoto[]): PostedPhoto[] {
  const known = new Set(posted.map(key));
  return photos.filter((p) => !known.has(key(p)));
}

/** Adds photos in one write. The leading newline keeps them off a line that was cut short. */
export function appendPosted(configDir: string, photos: PostedPhoto[]): void {
  if (photos.length === 0) return;
  appendFileSync(postedPath(configDir), `\n${photos.map((p) => JSON.stringify(PostedPhoto.parse(p))).join('\n')}\n`, 'utf8');
}

/** Checks a `--read-back` value: a real date or time that has already happened. */
export function parseReadBack(text: string, now = new Date()): string {
  if (!PostedPhoto.shape.readBackAt.safeParse(text).success) {
    throw new Error(`--read-back needs a real date or time, like 2026-08-23 or 2026-08-23T14:05:00Z (got "${text}")`);
  }
  // A date alone is a local day, and "sv" writes one as YYYY-MM-DD.
  const future = DATE.test(text) ? text > now.toLocaleDateString('sv') : Date.parse(text) > now.getTime();
  if (future) throw new Error(`--read-back ${text} is in the future`);
  return text;
}
