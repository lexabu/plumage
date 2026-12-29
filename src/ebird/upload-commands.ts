/** `plumage pack` and `plumage posted`: before and after photos are added to a checklist by hand. */

import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

import type { Config } from '../config/config.ts';
import { loadDatabase } from '../db/database.ts';
import { PhotosLibrary } from '../photos/library.ts';
import { copyWithoutCaption, exportPhoto, renderSheets, type SheetFrame } from '../photos/sheets.ts';
import { normalizeSubId } from './client.ts';
import { findFrames, packFrames, requireWalkList, type PackedFrame } from './pack.ts';
import { appendPosted, newlyPosted, parseReadBack, readPosted } from './posted.ts';
import { ChecklistStore, isGroup, type StoredChecklist } from './store.ts';

/** The path, or the first of `path-2`, `path-3` and so on that nothing uses yet. */
function freeName(path: string): string {
  let free = path;
  for (let n = 2; existsSync(free); n += 1) free = `${path}-${n}`;
  return free;
}

export async function packCommand(config: Config, argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, options: { 'own-outing': { type: 'boolean', default: false } }, allowPositionals: true });
  const [input, ...names] = positionals;
  if (!input || names.length === 0) throw new Error('Usage: plumage pack <checklist-id-or-url> <frame>... [--own-outing]');
  const subId = normalizeSubId(input);
  const store = ChecklistStore.load(config.configDir);
  const checklist = store.get(subId);
  if (!checklist) throw new Error(`${subId} is not imported. Run: plumage walk --checklist ${subId}`);
  requireWalkList(checklist, store.onDate(checklist.obsDt.slice(0, 10)), values['own-outing']);
  if (!isGroup(checklist)) console.log(`Note: ${subId} is a solo list. Were you on a group walk that day? Its list may not be imported.`);
  const { frames, alreadyPosted } = packFrames(checklist, loadDatabase(config.databasePath).photos, names, readPosted(config.configDir));

  const out = join(config.configDir, 'work', subId);
  if (alreadyPosted.length > 0) {
    console.log(`Left out ${alreadyPosted.length} already on eBird:`);
    for (const f of alreadyPosted) console.log(`  ${f.species}  ${f.frame}  on ${f.postedTo}`);
  }
  if (frames.length === 0) {
    console.log('Nothing left to pack.');
    const stale = join(out, 'upload');
    if (existsSync(stale)) {
      const aside = freeName(join(out, 'old-do-not-upload'));
      renameSync(stale, aside);
      console.log(`Moved the last pack's photos to ${aside}`);
    }
    return;
  }

  try {
    await writePack(config, checklist, frames, out);
  } catch (error) {
    if (!existsSync(join(out, 'upload'))) throw error;
    throw new Error(`${(error as Error).message}\nThe last pack may be out of date. Do not upload from ${join(out, 'upload')}`, { cause: error });
  }
}

/**
 * Writes work/<checklist>/: `upload/` with full-size files, `manifest.json`, and sheets to approve.
 * The last pack's folder is kept beside it.
 */
async function writePack(config: Config, checklist: StoredChecklist, frames: PackedFrame[], out: string): Promise<void> {
  const { subId } = checklist;
  const date = checklist.obsDt.slice(0, 10);
  const library = PhotosLibrary.open(config.photosDatabase);
  mkdirSync(join(config.configDir, 'work'), { recursive: true });
  // Built aside and swapped in whole, so a failed run never mixes with the last one.
  const staging = mkdtempSync(join(config.configDir, 'work', '.pack-'));
  try {
    const byUuid = new Map(library.select({ date }).map((a) => [a.uuid, a]));
    const raw = join(staging, 'raw');
    mkdirSync(raw);
    mkdirSync(join(staging, 'upload'));
    const photos = [];
    const tiles: SheetFrame[] = [];
    for (const f of frames) {
      const asset = byUuid.get(f.uuid);
      if (!asset) throw new Error(`${f.frame} is no longer in Photos`);
      const exported = exportPhoto(f.uuid, raw, 'edited');
      if (!exported) throw new Error(`Photos could not export ${f.frame}`);
      const file = join('upload', `${f.species.replace(/[^A-Za-z]+/g, '-').replace(/-$/, '')}-${f.frame}.jpeg`);
      await copyWithoutCaption(exported, join(staging, file));
      photos.push({ ...f, file: join(out, file) });
      tiles.push({ asset, label: `${f.species}  ${f.frame}${f.checkId ? '  CHECK ID' : ''}`, view: 'full', path: join(staging, file) });
    }
    rmSync(raw, { recursive: true });
    writeFileSync(join(staging, 'manifest.json'), `${JSON.stringify({ subId, photos }, null, 2)}\n`, 'utf8');
    // Every tile has its own file, so nothing is looked up or cached here.
    const source = { originalsDir: config.originalsDir, cacheDir: staging, exportMissing: false };
    const { sheets } = await renderSheets(tiles, source, join(staging, 'sheet'));

    // Moved, never deleted: the last pack may hold photos edited by hand that exist nowhere else.
    // Said before the swap ends, so a run that stops here still tells where they are.
    if (existsSync(out)) {
      const aside = freeName(`${out}-old-do-not-upload`);
      renameSync(out, aside);
      console.log(`Moved the last pack to ${aside}`);
    }
    renameSync(staging, out);
    console.log(`${photos.length} photos of ${new Set(frames.map((f) => f.species)).size} species for ${subId}`);
    for (const sheet of sheets) console.log(`  sheet      ${join(out, basename(sheet))}`);
    console.log(`  upload     ${join(out, 'upload')}`);
  } finally {
    library.close();
    rmSync(staging, { recursive: true, force: true });
  }
}

/** Run after reading the checklist's live page back, never before: `pack` trusts this record. */
export function postedCommand(config: Config, argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { 'read-back': { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  const [input, ...names] = positionals;
  if (!input || names.length === 0) throw new Error('Usage: plumage posted <checklist-id-or-url> <frame>... [--read-back <date|time>] [--dry-run]');
  const readBackAt = values['read-back'] === undefined ? new Date().toISOString() : parseReadBack(values['read-back']);

  const subId = normalizeSubId(input);
  const checklist = ChecklistStore.load(config.configDir).get(subId);
  if (!checklist) throw new Error(`${subId} is not imported. Run: plumage walk --checklist ${subId}`);
  const frames = findFrames(checklist, loadDatabase(config.databasePath).photos, names);
  const photos = frames.map(({ uuid, species }) => ({ subId, uuid, species, readBackAt }));
  const added = newlyPosted(readPosted(config.configDir), photos);
  if (!values['dry-run']) appendPosted(config.configDir, added);

  const isNew = new Set(added.map((p) => p.uuid));
  for (const f of frames) console.log(`  ${isNew.has(f.uuid) ? 'new      ' : 'recorded '}  ${f.species}  ${f.frame}`);
  console.log(`${added.length} new, ${frames.length - added.length} already recorded, for ${subId}`);
  if (values['dry-run']) console.log('Dry run — nothing written.');
}
