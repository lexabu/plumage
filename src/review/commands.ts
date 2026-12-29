/**
 * `plumage review`: edit the photo the owner picked, and add the edit to Photos
 * once they approve it.
 *
 * Every edit is made on an exported duplicate. The original in Photos is only
 * read, and `approve` checks afterwards that it did not change.
 */

import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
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
import {
  appendLog, approvalOf, claimApproval, claimEdit, confirmApproval, finishedEdits, importedEdits, loadReview, logPath, reviewDir, saveReview,
  type EditFiles, type Review,
} from './store.ts';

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
  if (!file) throw new Error('Photos did not export the photo. Check that this app may control Photos (System Settings > Privacy & Security > Automation) and, if the photo is in iCloud, the connection');
  return readable(file, join(folder, `${uuid}.jpg`));
}

const birdIn = (photo: PhotoDetails): string => (photo.description && parseDescription(photo.description)?.commonName) || 'Unnamed bird';

async function start(config: Config, given: string | undefined): Promise<void> {
  const uuid = given ?? selectedUuid();
  const photo = requireDetails(config, uuid);
  const dir = reviewDir(config.configDir, uuid);

  const original = exportTo(join(dir, 'original'), uuid, 'original');
  const review: Review = {
    uuid,
    frame: photo.originalFilename ? frameName(photo.originalFilename) : uuid,
    bird: birdIn(photo),
    albums: photo.albums,
    original,
    before: photo.editedAt === null ? original : exportTo(join(dir, 'before'), uuid, 'edited'),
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

  const files = claimEdit(config.configDir, review.uuid, settings);
  await editPhoto(review.original, files.photo, settings);
  await compare([{ file: review.before, label: `${review.bird}: before` }, { file: files.photo, label: `Edit ${files.number}` }], files.compare);
  console.log(`Edit ${files.number}: ${files.compare}`);
}

function requireEdit(config: Config, review: Review, value: string | undefined): EditFiles {
  const finished = finishedEdits(config.configDir, review.uuid);
  const files = finished.find((f) => f.number === Number(value));
  if (!files) throw new Error(`Pass --edit with one of the finished edits: ${finished.map((f) => f.number).join(', ') || 'none yet'}`);
  return files;
}

function note(config: Config, uuid: string | undefined, argv: string[]): void {
  const { values, positionals } = parseArgs({ args: argv, options: { edit: { type: 'string' } }, allowPositionals: true });
  const review = requireReview(config, uuid);
  const text = positionals.join(' ').trim();
  if (!text) throw new Error(USAGE);
  appendLog(config.configDir, { ...about(review), kind: 'feedback', edit: values.edit === undefined ? null : requireEdit(config, review, values.edit).number, text });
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
  const started = requireReview(config, uuid);
  const files = requireEdit(config, started, values.edit);
  const before = requireDetails(config, started.uuid);
  // The name may have been corrected since the review began.
  const review = { ...started, bird: birdIn(before) };

  // Photos keeps the file name, so give the copy one that says what it is.
  const name = `${review.bird} - ${review.frame} - edit ${files.number}.jpg`.replace(/[/:\\]/g, '-');
  if (!claimApproval(files, name)) {
    const earlier = approvalOf(files);
    if (earlier?.copy) throw new Error(`Edit ${files.number} is already in Photos, as ${earlier.copy}`);
    throw new Error(unconfirmed(earlier?.name ?? name));
  }
  const older = importedEdits(config.configDir).filter((i) => i.review.uuid === review.uuid);
  const named = join(dirname(files.photo), name);
  copyFileSync(files.photo, named);
  let copy;
  try {
    copy = importEdit(named, review.uuid);
  } catch (error) {
    throw new Error(`${(error as Error).message}\n${unconfirmed(name)}`, { cause: error });
  }
  confirmApproval(files, name, copy.uuid);
  appendLog(config.configDir, { ...about(review), kind: 'approved', edit: files.number, copy: copy.uuid });

  const added = await waitForPhoto(config, copy.uuid);
  const problems = [
    copy.problem,
    !added && 'the new photo is not in the Photos database yet, so the original could not be checked',
    added && !added.keywords.includes(EDITED_KEYWORD) && `the new photo has no "${EDITED_KEYWORD}" keyword`,
    added && added.takenAt !== before.takenAt && `the new photo is dated ${added.takenAt}, not ${before.takenAt}`,
    !isDeepStrictEqual(readDetails(config, review.uuid), before) && 'THE ORIGINAL CHANGED. Stop and look at it in Photos',
  ].filter((p) => typeof p === 'string');

  console.log(`Added "${name}" to Photos as ${copy.uuid}`);
  if (problems.length === 0) {
    console.log(`Checked: the copy has the right date and keyword. The original ${review.frame} has the same last edit, date, place, title, caption, keywords and albums.`);
  }
  for (const problem of problems) console.error(`Problem: ${problem}`);
  if (problems.length > 0) process.exitCode = 1;
  for (const { files: { number }, copy: other } of older) console.log(`Edit ${number} is still in Photos too, as ${other}. Remove it yourself if you no longer want it.`);
}

const unconfirmed = (name: string): string =>
  `Photos may already have this edit. Look for "${name}" in Imports. If it is not there, make the edit again and approve the new number`;

function list(config: Config): void {
  for (const { review, files } of importedEdits(config.configDir)) console.log(`${review.bird} | ${review.frame} | ${files.photo}`);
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
