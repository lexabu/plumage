/**
 * How far a review of every bird has come, and the finished photos at its end.
 *
 * The owner's keywords in Photos are the only record, so a review can stop and
 * go on at any time. A bird is done when one photo has the keyword and that
 * photo has one edit. The keyword may stay on the original: its edit is found.
 */

import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import sharp from 'sharp';

import type { Config } from '../config/config.ts';
import type { PhotoRecord } from '../db/types.ts';
import { frameName } from '../identify/ids.ts';
import { speciesOnly } from '../identify/prepare.ts';
import { bySpecies, shotsIn } from '../photos/albums.ts';
import type { PhotoAsset } from '../photos/library.ts';
import { withTaggedPhotos } from '../photos/tagged.ts';
import { exportTo } from './photos.ts';
import { originalsOfCopies } from './store.ts';

/** `several`: more than one photo, or more than one edit of it, so the owner has to say which. */
export type Step = 'choose' | 'several' | 'edit' | 'done';

export interface Choice {
  /** The photo to use: the edit when there is one. */
  photo: PhotoAsset;
  /** The photo it was made from, which has the file name, place and caption. */
  original: PhotoAsset;
}

export interface Standing {
  species: string;
  step: Step;
  choices: Choice[];
}

interface Result {
  keyword: string;
  birds: Standing[];
  /** Chosen photos that are not tagged as any bird. */
  unnamed: PhotoAsset[];
}

export function standings(
  assets: PhotoAsset[],
  tagged: PhotoRecord[],
  marks: { chosen: Set<string>; editedInPhotos: Set<string>; originals: Map<string, string> },
): Omit<Result, 'keyword'> {
  const speciesByUuid = new Map(tagged.map((p) => [p.uuid, speciesOnly(p.commonName)]));
  const { originalOf, shotOf } = shotsIn(assets, marks.originals);

  const found = new Map<string, { choices: Choice[]; edited: boolean }[]>();
  const unnamed: PhotoAsset[] = [];
  for (const copies of Map.groupBy(assets, shotOf).values()) {
    const marked = copies.filter((c) => marks.chosen.has(c.uuid));
    if (marked.length === 0) continue;
    const species = copies.map((c) => speciesByUuid.get(c.uuid)).find((name) => name !== undefined);
    if (!species) {
      unnamed.push(marked[0]!);
      continue;
    }
    const approved = (photo: PhotoAsset) => marks.originals.has(photo.uuid);
    const editedInPhotos = (photo: PhotoAsset) => marks.editedInPhotos.has(photo.uuid);
    // An approved edit replaces the photo it was made from, which may be an approved edit too.
    const latest = (photo: PhotoAsset): PhotoAsset[] => {
      const made = copies.filter((c) => marks.originals.get(c.uuid) === photo.uuid);
      return made.length > 0 ? made.flatMap(latest) : [photo];
    };
    // What the keyword is on comes first, then what was made from it, then any other edit of the shot.
    const edits = [...new Set([
      marked.filter(approved).flatMap(latest),
      marked.flatMap(latest).filter(approved),
      marked.filter(editedInPhotos),
      copies.filter(approved).flatMap(latest),
      copies.filter(editedInPhotos),
    ].find((group) => group.length > 0))];
    const choices = (edits.length > 0 ? edits : marked.slice(0, 1)).map((photo) => ({ photo, original: originalOf(photo) }));
    found.set(species, [...(found.get(species) ?? []), { choices, edited: edits.length > 0 }]);
  }

  const birds = [...bySpecies(tagged).keys()].map((species): Standing => {
    const shots = found.get(species) ?? [];
    const choices = shots.flatMap((s) => s.choices);
    if (choices.length === 0) return { species, step: 'choose', choices };
    if (choices.length > 1) return { species, step: 'several', choices };
    return { species, step: shots[0]!.edited ? 'done' : 'edit', choices };
  });
  return { birds, unnamed };
}

function readStandings(config: Config, keywords: string[]): Result[] {
  const originals = originalsOfCopies(config.configDir);
  return withTaggedPhotos(config, (library, tagged) => {
    const assets = library.select({});
    const editedInPhotos = library.editedInPhotos();
    return keywords.map((keyword) => ({ keyword, ...standings(assets, tagged, { chosen: library.withKeyword(keyword), editedInPhotos, originals }) }));
  });
}

const nameOf = ({ originalFilename, uuid }: PhotoAsset): string => (originalFilename ? frameName(originalFilename) : uuid);

/** What still needs the owner or an edit, one line each. */
function printOpen({ birds, unnamed }: Result): void {
  const at = (step: Step) => birds.filter((b) => b.step === step);
  for (const { species, choices } of at('edit')) console.log(`  To edit         ${species} | ${nameOf(choices[0]!.photo)} | ${choices[0]!.photo.uuid}`);
  for (const { species, choices } of at('several')) {
    console.log(`  Keep only one   ${species} | ${choices.map(({ photo }) => `${nameOf(photo)} ${photo.uuid}`).join(' | ')}`);
  }
  const none = at('choose').map((b) => b.species);
  if (none.length > 0) console.log(`  To choose (${none.length})  ${none.join(', ')}`);
  for (const photo of unnamed) console.log(`  No bird name    ${nameOf(photo)} | ${photo.uuid}`);
}

const KEYWORD = { keyword: { type: 'string', multiple: true } } as const;

function keywordsFrom(config: Config, given: string[] | undefined): string[] {
  const keywords = given ?? (config.pickKeyword ? [config.pickKeyword] : []);
  if (keywords.length === 0) throw new Error('Pass --keyword with the keyword on your chosen photos, or set PLUMAGE_PICK_KEYWORD');
  return keywords;
}

export function progressCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({ args: argv, options: KEYWORD, allowPositionals: false });
  const results = readStandings(config, keywordsFrom(config, values.keyword));

  const left = new Set<string>();
  for (const result of results) {
    const { keyword, birds } = result;
    console.log(`${keyword}: ${birds.filter((b) => b.step === 'done').length} of ${birds.length} birds done`);
    printOpen(result);
    for (const { species, step } of birds) if (step !== 'done') left.add(species);
  }
  const [next] = [...left].sort((a, b) => a.localeCompare(b));
  console.log(next ? `Next: ${next}` : 'Every bird is done.');
}

/** "Anna's Hummingbird" becomes `annas-hummingbird`. */
const fileNameFor = (species: string): string =>
  species.normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/** Saves each finished photo under its bird's name, with no place, caption or camera data in the file. */
export async function exportCommand(config: Config, argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, options: KEYWORD, allowPositionals: true });
  const keywords = keywordsFrom(config, values.keyword);
  if (positionals.length !== 1 || keywords.length !== 1) throw new Error('Usage: plumage review export <folder> --keyword AA');
  const folder = resolve(positionals[0]!);
  mkdirSync(folder, { recursive: true });
  // A photo left from an earlier export could be one the owner no longer wants.
  if (readdirSync(folder).length > 0) throw new Error(`${folder} is not empty. Export to a new folder`);

  const results = readStandings(config, keywords);
  const work = mkdtempSync(join(tmpdir(), 'plumage-export-'));
  try {
    for (const { species, step, choices: [choice] } of results.flatMap((result) => result.birds)) {
      if (step !== 'done' || !choice) continue;
      const file = join(folder, `${fileNameFor(species)}.jpg`);
      await sharp(exportTo(work, choice.photo.uuid, 'edited')).rotate().jpeg({ quality: 95 }).toFile(file);
      console.log(`${species} | ${nameOf(choice.original)} | ${choice.original.uuid} | ${file}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  if (results.some(({ birds, unnamed }) => unnamed.length > 0 || birds.some((b) => b.step !== 'done'))) console.log('Left out, not finished:');
  results.forEach(printOpen);
}
