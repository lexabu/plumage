/**
 * What a review keeps: one folder per photo with its files and settings, and
 * one log of the owner's words, which is only ever added to.
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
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
  /** Oldest first. An edit's number is its place here, from 1. */
  edits: { file: string; settings: Edit }[];
  imports: { edit: number; uuid: string }[];
}

export type LogEntry = Pick<Review, 'uuid' | 'frame' | 'bird' | 'albums'> &
  ({ kind: 'feedback'; edit: number | null; text: string } | { kind: 'wrong bird'; shouldBe: string } | { kind: 'approved'; edit: number; copy: string });

const reviewsDir = (configDir: string): string => join(configDir, 'work', 'review');
export const reviewDir = (configDir: string, uuid: string): string => join(reviewsDir(configDir), uuid);
export const logPath = (configDir: string): string => join(configDir, 'review-log.jsonl');

export function loadReview(configDir: string, uuid: string): Review | null {
  const path = join(reviewDir(configDir, uuid), 'review.json');
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Review) : null;
}

export function saveReview(configDir: string, review: Review): void {
  replaceFile(join(reviewDir(configDir, review.uuid), 'review.json'), `${JSON.stringify(review, null, 2)}\n`);
}

export function allReviews(configDir: string): Review[] {
  const dir = reviewsDir(configDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .flatMap((uuid) => loadReview(configDir, uuid) ?? [])
    .sort((a, b) => a.bird.localeCompare(b.bird) || a.frame.localeCompare(b.frame));
}

export function appendLog(configDir: string, entry: LogEntry): void {
  mkdirSync(configDir, { recursive: true });
  appendFileSync(logPath(configDir), `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}
