/**
 * How far a review of every bird has come, and the finished photos at its end.
 *
 * The owner's keywords in Photos are the only record, so a review can stop and
 * go on at any time. A bird is done when one photo has the keyword and that
 * photo has one edit. The keyword may stay on the original: its edit is found.
 */

import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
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

export function standings(
  assets: PhotoAsset[],
  tagged: PhotoRecord[],
  marks: { chosen: Set<string>; editedInPhotos: Set<string>; originals: Map<string, string> },
): { birds: Standing[]; unnamed: PhotoAsset[] } {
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
    // An edit approved in a review is newer than one made in Photos, even when only the original has the keyword.
    const approved = (photo: PhotoAsset) => marks.originals.has(photo.uuid);
    const editedInPhotos = (photo: PhotoAsset) => marks.editedInPhotos.has(photo.uuid);
    const edits = [marked.filter(approved), copies.filter(approved), marked.filter(editedInPhotos), copies.filter(editedInPhotos)]
      .find((group) => group.length > 0) ?? [];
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

function readStandings(config: Config, keywords: string[]): { keyword: string; birds: Standing[]; unnamed: PhotoAsset[] }[] {
  const originals = originalsOfCopies(config.configDir);
  return withTaggedPhotos(config, (library, tagged) => {
    const assets = library.select({});
    const editedInPhotos = library.editedInPhotos();
    return keywords.map((keyword) => ({ keyword, ...standings(assets, tagged, { chosen: library.withKeyword(keyword), editedInPhotos, originals }) }));
  });
}

const KEYWORD = { keyword: { type: 'string', multiple: true } } as const;

function keywordsFrom(config: Config, given: string[] | undefined): string[] {
  const keywords = given ?? (config.pickKeyword ? [config.pickKeyword] : []);
  if (keywords.length === 0) throw new Error('Pass --keyword with the keyword on your chosen photos, or set PLUMAGE_PICK_KEYWORD');
  return keywords;
}

const nameOf = ({ originalFilename, uuid }: PhotoAsset): string => (originalFilename ? frameName(originalFilename) : uuid);

export function progressCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({ args: argv, options: KEYWORD, allowPositionals: false });
  const results = readStandings(config, keywordsFrom(config, values.keyword));

  const left = new Set<string>();
  for (const { keyword, birds, unnamed } of results) {
    const at = (step: Step) => birds.filter((b) => b.step === step);
    console.log(`${keyword}: ${at('done').length} of ${birds.length} birds done`);
    for (const { species, choices } of at('edit')) console.log(`  To edit         ${species} | ${nameOf(choices[0]!.photo)} | ${choices[0]!.photo.uuid}`);
    for (const { species, choices } of at('several')) {
      console.log(`  Keep only one   ${species} | ${choices.map(({ photo }) => `${nameOf(photo)} ${photo.uuid}`).join(' | ')}`);
    }
    const none = at('choose').map((b) => b.species);
    if (none.length > 0) console.log(`  To choose (${none.length})  ${none.join(', ')}`);
    for (const photo of unnamed) console.log(`  No bird name    ${nameOf(photo)} | ${photo.uuid}`);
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
  const birds = readStandings(config, keywords).flatMap((result) => result.birds);

  mkdirSync(folder, { recursive: true });
  const work = mkdtempSync(join(tmpdir(), 'plumage-export-'));
  try {
    for (const { species, step, choices: [choice] } of birds) {
      if (step !== 'done' || !choice) continue;
      const file = join(folder, `${fileNameFor(species)}.jpg`);
      await sharp(exportTo(work, choice.photo.uuid, 'edited')).rotate().keepIccProfile().jpeg({ quality: 95 }).toFile(file);
      console.log(`${species} | ${nameOf(choice.original)} | ${choice.original.uuid} | ${file}`);
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  const waiting = birds.filter((b) => b.step === 'edit' || b.step === 'several').map((b) => b.species);
  if (waiting.length > 0) console.log(`Left out, not finished: ${waiting.join(', ')}`);
}
