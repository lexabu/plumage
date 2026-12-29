/**
 * `plumage review`: edit the photo the owner picked, and add the edit to Photos
 * once they approve it.
 *
 * Every edit is made on an exported duplicate. The original in Photos is only
 * read, and `approve` checks afterwards that it did not change.
 */

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import sharp from 'sharp';

import type { Config } from '../config/config.ts';
import { frameName } from '../identify/ids.ts';
import { EDITED_KEYWORD } from '../photos/albums.ts';
import { EDIT_OPTIONS, parseEdit } from '../photos/edit-options.ts';
import { editPhoto } from '../photos/edit.ts';
import { focusPoint } from '../photos/focus.ts';
import { PhotosLibrary, type PhotoDetails } from '../photos/library.ts';
import { parseDescription } from '../photos/parse.ts';
import { exportPhoto, readable } from '../photos/sheets.ts';
import { compare } from './compare.ts';
import { importEdit, selectedUuid } from './photos.ts';
import { allReviews, appendLog, loadReview, logPath, reviewDir, saveReview, type Review } from './store.ts';

const USAGE = `Usage
  plumage review start [uuid]              Begin with the photo selected in Photos
  plumage review edit <uuid> <x,y,width> [adjustments]
                                           Edit its duplicate and draw before and after
  plumage review note <uuid> <words> [--edit 2]
  plumage review wrong-bird <uuid> <right name>
  plumage review approve <uuid> --edit 2   Add that edit to Photos as a new photo
  plumage review list                      Approved edits and their files

Adjustments: --straighten --exposure --contrast --tone --highlights --warmth --color --sharpness --aspect.
Write a negative one with an equals sign: --warmth=-0.2`;

function readDetails(config: Config, uuid: string): PhotoDetails | null {
  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    return library.details(uuid);
  } finally {
    library.close();
  }
}

function requireDetails(config: Config, uuid: string): PhotoDetails {
  const photo = readDetails(config, uuid);
  if (!photo) throw new Error(`No photo ${uuid} in the library`);
  return photo;
}

function requireReview(config: Config, uuid: string | undefined): Review {
  if (!uuid) throw new Error(USAGE);
  const review = loadReview(config.configDir, uuid);
  if (!review) throw new Error(`No review of ${uuid}. Run: plumage review start ${uuid}`);
  return review;
}

function exportTo(folder: string, uuid: string, version: 'original' | 'edited'): string {
  mkdirSync(folder, { recursive: true });
  const file = exportPhoto(uuid, folder, version);
  if (!file) throw new Error('Photos did not export the photo. If it is in iCloud, check the connection and try again');
  return readable(file, join(folder, `${uuid}.jpg`));
}

async function start(config: Config, given: string | undefined): Promise<void> {
  const uuid = given ?? selectedUuid();
  const photo = requireDetails(config, uuid);
  const dir = reviewDir(config.configDir, uuid);
  const earlier = loadReview(config.configDir, uuid);

  const original = exportTo(join(dir, 'original'), uuid, 'original');
  const review: Review = {
    uuid,
    frame: photo.originalFilename ? frameName(photo.originalFilename) : uuid,
    bird: (photo.description && parseDescription(photo.description)?.commonName) || 'Unnamed bird',
    albums: photo.albums,
    original,
    before: photo.editedAt === null ? original : exportTo(join(dir, 'before'), uuid, 'edited'),
    edits: earlier?.edits ?? [],
    imports: earlier?.imports ?? [],
  };
  saveReview(config.configDir, review);

  // Small enough to look at whole when choosing the crop.
  const preview = join(dir, 'preview.jpg');
  await sharp(original).rotate().resize({ width: 1800, height: 1800, fit: 'inside' }).jpeg({ quality: 88 }).toFile(preview);

  console.log(`Bird      ${review.bird}`);
  console.log(`File      ${review.frame}  (${photo.takenAt})`);
  console.log(`Albums    ${photo.albums.join(', ') || 'none'}`);
  console.log(`Keywords  ${photo.keywords.join(', ') || 'none'}`);
  console.log(`Photo     ${uuid}`);
  if (photo.editedAt !== null) console.log('Note      It already has an edit in Photos. New edits start from the camera original.');
  if (photo.keywords.includes(EDITED_KEYWORD)) console.log(`Note      It is marked "${EDITED_KEYWORD}". Is this the photo you meant?`);
  const image = readFileSync(original);
  const { orientation = 1 } = await sharp(image).metadata();
  const focus = orientation === 1 ? focusPoint(image) : null;
  if (focus) console.log(`Focus     ${focus.x.toFixed(2)},${focus.y.toFixed(2)}`);
  console.log(`Preview   ${preview}`);
}

async function edit(config: Config, uuid: string | undefined, argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, options: EDIT_OPTIONS, allowPositionals: true });
  const review = requireReview(config, uuid);
  if (positionals.length !== 1) throw new Error(USAGE);
  const settings = parseEdit(positionals[0], values);

  const number = review.edits.length + 1;
  const dir = reviewDir(config.configDir, review.uuid);
  const file = join(dir, `edit-${number}.jpg`);
  await editPhoto(review.original, file, settings);
  const sheet = join(dir, `compare-${number}.jpg`);
  await compare([{ file: review.before, label: `${review.bird}: in Photos now` }, { file, label: `Edit ${number}` }], sheet);
  saveReview(config.configDir, { ...review, edits: [...review.edits, { file, settings }] });
  console.log(`Edit ${number}: ${sheet}`);
}

function editNumber(review: Review, value: string | undefined): number {
  const number = Number(value);
  if (!review.edits[number - 1]) throw new Error(`Pass --edit with a number from 1 to ${review.edits.length}`);
  return number;
}

function note(config: Config, uuid: string | undefined, argv: string[]): void {
  const { values, positionals } = parseArgs({ args: argv, options: { edit: { type: 'string' } }, allowPositionals: true });
  const review = requireReview(config, uuid);
  const text = positionals.join(' ').trim();
  if (!text) throw new Error(USAGE);
  appendLog(config.configDir, { ...about(review), kind: 'feedback', edit: values.edit === undefined ? null : editNumber(review, values.edit), text });
  console.log(`Saved to ${logPath(config.configDir)}`);
}

function wrongBird(config: Config, uuid: string | undefined, words: string[]): void {
  const review = requireReview(config, uuid);
  const shouldBe = words.join(' ').trim();
  if (!shouldBe) throw new Error(USAGE);
  appendLog(config.configDir, { ...about(review), kind: 'wrong bird', shouldBe });
  console.log(`Saved: ${review.frame} in ${review.albums.join(', ') || 'no album'} is ${shouldBe}, not ${review.bird}.`);
  console.log(`Nothing changed in Photos. To fix the name: plumage correct --uuid ${review.uuid} --to "${shouldBe}"`);
}

const about = ({ uuid, frame, bird, albums }: Review): Pick<Review, 'uuid' | 'frame' | 'bird' | 'albums'> => ({ uuid, frame, bird, albums });

/** Photos saves to its database a moment after it answers, so wait until the new photo is there. */
async function waitForPhoto(config: Config, uuid: string): Promise<PhotoDetails | null> {
  for (let tries = 0; tries < 15; tries += 1) {
    const photo = readDetails(config, uuid);
    if (photo?.keywords.includes(EDITED_KEYWORD)) return photo;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  return readDetails(config, uuid);
}

async function approve(config: Config, uuid: string | undefined, argv: string[]): Promise<void> {
  const { values } = parseArgs({ args: argv, options: { edit: { type: 'string' } }, allowPositionals: false });
  const review = requireReview(config, uuid);
  const number = editNumber(review, values.edit);
  const done = review.imports.find((i) => i.edit === number);
  if (done) throw new Error(`Edit ${number} is already in Photos, as ${done.uuid}`);

  const before = requireDetails(config, review.uuid);
  // Photos keeps the file name, so give the copy one that says what it is.
  const file = join(dirname(review.edits[number - 1]!.file), 'approved', `${`${review.bird} - ${review.frame} - edit ${number}`.replace(/[/:\\]/g, '-')}.jpg`);
  mkdirSync(dirname(file), { recursive: true });
  copyFileSync(review.edits[number - 1]!.file, file);
  const copy = importEdit(file, review.uuid);
  // Saved before the checks, so a failed check cannot lead to a second import.
  saveReview(config.configDir, { ...review, imports: [...review.imports, { edit: number, uuid: copy.uuid }] });
  appendLog(config.configDir, { ...about(review), kind: 'approved', edit: number, copy: copy.uuid });

  const added = await waitForPhoto(config, copy.uuid);
  const problems = [
    copy.problem,
    !added && 'the new photo is not in the Photos database yet',
    added && !added.keywords.includes(EDITED_KEYWORD) && `the new photo has no "${EDITED_KEYWORD}" keyword`,
    added && added.takenAt !== before.takenAt && `the new photo is dated ${added.takenAt}, not ${before.takenAt}`,
    !isDeepStrictEqual(readDetails(config, review.uuid), before) && 'THE ORIGINAL CHANGED. Stop and look at it in Photos',
  ].filter((p) => typeof p === 'string');

  console.log(`Added "${basename(file)}" to Photos as ${copy.uuid}`);
  if (problems.length === 0) console.log(`Checked: date and keyword are right, and the original ${review.frame} did not change.`);
  for (const problem of problems) console.error(`Problem: ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  for (const older of review.imports) console.log(`Edit ${older.edit} is still in Photos too, as ${older.uuid}. Remove it yourself if you no longer want it.`);
}

function list(config: Config): void {
  for (const review of allReviews(config.configDir)) {
    const latest = review.imports.at(-1);
    if (latest) console.log(`${review.bird} | ${review.frame} | ${review.edits[latest.edit - 1]!.file}`);
  }
}

export async function reviewCommand(config: Config, argv: string[]): Promise<void> {
  const [action, uuid, ...rest] = argv;
  switch (action) {
    case 'start':
      return start(config, uuid);
    case 'edit':
      return edit(config, uuid, rest);
    case 'note':
      return note(config, uuid, rest);
    case 'wrong-bird':
      return wrongBird(config, uuid, rest);
    case 'approve':
      return approve(config, uuid, rest);
    case 'list':
      return list(config);
    default:
      throw new Error(USAGE);
  }
}
