/**
 * What a review keeps, in one folder per photo:
 *
 *   review.json            the photo, written when a review starts
 *   edit-1/                one folder per edit, never reused
 *     edit.jpg, settings.json, compare.jpg
 *     approved.json        written before Photos is asked to import it
 *
 * Making the folder claims an edit's number, and making `approved.json` claims
 * its import. Both fail when they exist, so commands running at once cannot
 * share a number, and a cut-off import is never tried again by mistake.
 *
 * The log of the owner's words is one file for all photos, only ever added to.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { replaceFile } from '../files.ts';
import type { Edit } from '../photos/edit.ts';

export interface Review {
  uuid: string;
  frame: string;
  bird: string;
  albums: string[];
  /** The unedited original, exported. Every edit starts from this file. */
  original: string;
  /** The photo as Photos showed it when the review began. */
  before: string;
}

/** `copy` is the new photo, or null when Photos never confirmed the import. */
export interface Approval {
  name: string;
  copy: string | null;
}

export type LogEntry = Pick<Review, 'uuid' | 'frame' | 'bird' | 'albums'> &
  ({ kind: 'feedback'; edit: number | null; text: string } | { kind: 'wrong bird'; shouldBe: string } | { kind: 'approved'; edit: number; copy: string });

const reviewsDir = (configDir: string): string => join(configDir, 'work', 'review');
export const reviewDir = (configDir: string, uuid: string): string => join(reviewsDir(configDir), uuid);
export const logPath = (configDir: string): string => join(configDir, 'review-log.jsonl');

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;
const readJson = <T>(path: string): T | null => (existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as T) : null);
const alreadyExists = (error: unknown): boolean => (error as NodeJS.ErrnoException).code === 'EEXIST';

export const loadReview = (configDir: string, uuid: string): Review | null => readJson<Review>(join(reviewDir(configDir, uuid), 'review.json'));

export function saveReview(configDir: string, review: Review): void {
  replaceFile(join(reviewDir(configDir, review.uuid), 'review.json'), json(review));
}

function allReviews(configDir: string): Review[] {
  const dir = reviewsDir(configDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((uuid) => loadReview(configDir, uuid) ?? [])
    .sort((a, b) => a.bird.localeCompare(b.bird) || a.frame.localeCompare(b.frame));
}

export interface EditFiles {
  number: number;
  photo: string;
  settings: string;
  /** Written last, so an edit that has it was finished and could be shown. */
  compare: string;
  approval: string;
}

function editFiles(configDir: string, uuid: string, number: number): EditFiles {
  const dir = join(reviewDir(configDir, uuid), `edit-${number}`);
  const at = (name: string) => join(dir, name);
  return { number, photo: at('edit.jpg'), settings: at('settings.json'), compare: at('compare.jpg'), approval: at('approved.json') };
}

/** Takes the next free edit number for this photo. */
export function claimEdit(configDir: string, uuid: string, settings: Edit): EditFiles {
  for (let number = 1; ; number += 1) {
    try {
      mkdirSync(join(reviewDir(configDir, uuid), `edit-${number}`));
    } catch (error) {
      if (alreadyExists(error)) continue;
      throw error;
    }
    const files = editFiles(configDir, uuid, number);
    writeFileSync(files.settings, json(settings));
    return files;
  }
}

/** Finished edits, oldest first. */
export function finishedEdits(configDir: string, uuid: string): EditFiles[] {
  return readdirSync(reviewDir(configDir, uuid))
    .flatMap((name) => /^edit-(\d+)$/.exec(name)?.[1] ?? [])
    .map((number) => editFiles(configDir, uuid, Number(number)))
    .filter((files) => existsSync(files.compare))
    .sort((a, b) => a.number - b.number);
}

export const approvalOf = (files: EditFiles): Approval | null => readJson<Approval>(files.approval);

/** Records that this edit is about to be imported. Returns false when that was already done. */
export function claimApproval(files: EditFiles, name: string): boolean {
  try {
    writeFileSync(files.approval, json({ name, copy: null } satisfies Approval), { flag: 'wx' });
    return true;
  } catch (error) {
    if (alreadyExists(error)) return false;
    throw error;
  }
}

export function confirmApproval(files: EditFiles, name: string, copy: string): void {
  replaceFile(files.approval, json({ name, copy } satisfies Approval));
}

/** Every edit that is in Photos, with the photo it was made from. */
export function importedEdits(configDir: string): { review: Review; files: EditFiles; copy: string }[] {
  return allReviews(configDir).flatMap((review) =>
    finishedEdits(configDir, review.uuid).flatMap((files) => {
      const copy = approvalOf(files)?.copy;
      return copy ? [{ review, files, copy }] : [];
    }),
  );
}

/** For each copy `review approve` added to Photos, the photo it was made from. */
export const originalsOfCopies = (configDir: string): Map<string, string> =>
  new Map(importedEdits(configDir).map(({ review, copy }) => [copy, review.uuid]));

export function appendLog(configDir: string, entry: LogEntry): void {
  mkdirSync(configDir, { recursive: true });
  appendFileSync(logPath(configDir), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}
