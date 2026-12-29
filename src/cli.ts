#!/usr/bin/env node
/** Plumage command line entry point. */

import { parseArgs } from 'node:util';
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { loadConfig, type Config } from './config/config.ts';
import { PhotosLibrary } from './photos/library.ts';
import { copyWithoutCaption, exportPhoto, renderSheets, type Region, type SheetFrame, type SheetSource } from './photos/sheets.ts';
import { loadDatabase, saveDatabase, summarize, speciesCounts } from './db/database.ts';
import { rebuildFromAssets } from './db/rebuild.ts';
import { EbirdClient, normalizeSubId } from './ebird/client.ts';
import { TaxonomyCache } from './ebird/taxonomy.ts';
import { ChecklistStore, isGroup } from './ebird/store.ts';
import { fetchChecklist, recordChecklist } from './ebird/import.ts';
import { editPhoto } from './photos/edit.ts';
import { findFrames, packFrames, requireWalkList } from './ebird/pack.ts';
import { updateRegister } from './ebird/walks.ts';
import type { PhotoRecord } from './db/types.ts';
import {
  bySpecies, pickedUuids, picksBySpecies, planAlbums, writeAlbum,
  PICK_ALBUM, PICK_KEYWORD, SPECIES_FOLDER,
} from './photos/albums.ts';
import { prepareDay, type DayManifest } from './identify/prepare.ts';
import { applyIdentifications } from './identify/apply.ts';
import { frameName, parseIdentifications } from './identify/ids.ts';
import { applyCorrection } from './identify/correct.ts';
import { assignSightingIds, deriveProvisionalCode } from './db/sighting.ts';

const USAGE = `plumage — identify birds in Apple Photos and keep a sighting database

Usage
  plumage rebuild-db [--dry-run]   Rebuild the database from Photos descriptions
  plumage ebird import <id|url>    Import an eBird checklist to ground identifications
  plumage ebird list               Show imported checklists
  plumage ebird resolve            Backfill official banding codes from taxonomy
  plumage walk [--checklist <id|url>] [--album <title>]
                                   Record a walk; name both to join its halves
  plumage prepare --date <date> | --album <title>
                                   Group each day into encounters and render sheets
  plumage look --date <date> <frame>[@x,y,width]...
                                   Render whole frames, or a closer crop of one
  plumage apply --date <date>      Write reviewed identifications back to Photos
                                   (--location/--lat/--lon for ungrounded days)
  plumage pack <id|url> <frame>... Gather tagged photos to add to the walk's checklist
  plumage posted <id|url> <frame>... [--read-back <date|time>] [--dry-run]
                                   Record photos seen on the checklist's live page,
                                   so pack leaves them out
  plumage edit <in> <out> <x,y,width> [--tone 1.2] [--aspect 4:5]
                                   Crop, lift shadows and sharpen one photo to share
  plumage correct --to <species>   Fix a misidentification in Photos and the database
  plumage survey [--favorite]      List dates still needing identification
  plumage status                   Show species, photo, and location counts
  plumage species-albums [--dry-run]
                                   Keep one Photos album per species, in one folder
  plumage picks                    List the photo picked for each species
  plumage albums                   List album titles in the library
  plumage doctor                   Check library access and configured credentials

Configuration (all optional; nothing personal is compiled in)
  PLUMAGE_CONFIG_DIR       Config/state directory     (default ~/.config/plumage)
  PLUMAGE_DB_PATH          Sighting database JSON     (default <configDir>/database.json)
  PLUMAGE_WALKS            Register of walks, Markdown (default <configDir>/walks.md)
  PLUMAGE_PHOTOS_LIBRARY   .photoslibrary bundle      (default ~/Pictures/Photos Library.photoslibrary)
  PLUMAGE_ALBUM            Default album to scan
  EBIRD_API_KEY            eBird API key              (optional; grounding is additive)
  EBIRD_DISPLAY_NAME       Your eBird display name
  ANTHROPIC_API_KEY        Required for identification
`;

function rebuildCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: { 'dry-run': { type: 'boolean', default: false } },
    allowPositionals: false,
  });

  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    const assets = library.described();
    console.log(`Found ${assets.length} described photos in the library.`);

    const { database, report } = rebuildFromAssets(assets);
    const summary = summarize(database);

    console.log('');
    console.log(`  imported   ${report.imported}`);
    console.log(`  skipped    ${report.skipped}  (descriptions that are not ours)`);
    console.log(`  species    ${summary.species}`);
    console.log(
      `  locations  ${summary.locations}  (${summary.locationsWithGps} with GPS)`,
    );
    console.log(`  sightings  ${summary.sightings}`);
    if (summary.dateRange) {
      console.log(`  dates      ${summary.dateRange.first} to ${summary.dateRange.last}`);
    }

    if (report.locationsWithoutGps.length > 0) {
      console.log('');
      console.log('Locations with no recoverable GPS:');
      for (const name of report.locationsWithoutGps) console.log(`  - ${name}`);
    }

    // Surfaced loudly: these look like our descriptions but did not parse, so
    // they represent data that would otherwise be lost without anyone noticing.
    if (report.failed.length > 0) {
      console.log('');
      console.log(`${report.failed.length} description(s) failed to parse:`);
      for (const failure of report.failed) {
        console.log(`  ${failure.uuid}: ${JSON.stringify(failure.description)}`);
      }
    }

    if (values['dry-run']) {
      console.log('');
      console.log('Dry run — nothing written.');
      return;
    }

    saveDatabase(config.databasePath, database);
    console.log('');
    console.log(`Wrote ${config.databasePath}`);
  } finally {
    library.close();
  }
}

async function ebirdCommand(config: Config, argv: string[]): Promise<void> {
  const [subcommand, ...rest] = argv;

  if (subcommand !== 'import' && subcommand !== 'list' && subcommand !== 'resolve') {
    console.error('Usage: plumage ebird import <checklist-id-or-url>...');
    console.error('       plumage ebird list');
    console.error('       plumage ebird resolve   (backfill official banding codes)');
    process.exitCode = 1;
    return;
  }

  if (subcommand === 'list') {
    const checklists = ChecklistStore.load(config.configDir).all();
    if (checklists.length === 0) {
      console.log('No checklists imported yet.');
      console.log('Import one with: plumage ebird import <checklist-id-or-url>');
      return;
    }
    for (const checklist of checklists) {
      console.log(
        `${checklist.obsDt}  ${checklist.subId}  ` +
          `${String(checklist.species.length).padStart(3)} species  ${checklist.locationName}`,
      );
    }
    return;
  }

  // Species identified outside a checklist never pass through the taxonomy, so
  // their sighting ids fall back to a code derived from the common name. That
  // derivation is ambiguous — distinct species can produce the same four
  // letters — so codes are resolved against eBird once they are known.
  if (subcommand === 'resolve') {
    if (!config.ebirdApiKey) {
      throw new Error(
        'EBIRD_API_KEY is not set. Get a free key at https://ebird.org/api/keygen',
      );
    }
    const client = new EbirdClient(config.ebirdApiKey);
    const all = await client.taxonomy();
    const database = loadDatabase(config.databasePath);
    const unresolved = database.species.filter((s) => s.bandingCode === null);

    if (unresolved.length === 0) {
      console.log('Every species already has an official banding code.');
      return;
    }

    console.log(`Resolving ${unresolved.length} species against eBird taxonomy...`);
    const byCommonName = new Map(all.map((e) => [e.comName.toLowerCase(), e]));

    let resolved = 0;
    const missed: string[] = [];
    for (const species of unresolved) {
      const entry = byCommonName.get(species.commonName.toLowerCase());
      const code = entry?.bandingCodes?.[0];
      if (entry && code) {
        species.ebirdCode = entry.speciesCode;
        species.scientificName ??= entry.sciName;
        species.bandingCode = code;
        resolved += 1;
      } else {
        missed.push(species.commonName);
      }
    }

    assignSightingIds(database.photos, (commonName) => {
      const species = database.species.find((s) => s.commonName === commonName);
      return species?.bandingCode ?? deriveProvisionalCode(commonName);
    });

    saveDatabase(config.databasePath, database);
    console.log(`  resolved   ${resolved}`);
    if (missed.length > 0) {
      console.log(`  unmatched  ${missed.length}: ${missed.slice(0, 12).join(', ')}`);
    }
    console.log('');
    console.log(`Updated ${config.databasePath}`);
    return;
  }

  if (rest.length === 0) {
    console.error('Give at least one checklist id or URL.');
    process.exitCode = 1;
    return;
  }

  if (!config.ebirdApiKey) {
    throw new Error(
      'EBIRD_API_KEY is not set. Get a free key at https://ebird.org/api/keygen',
    );
  }

  const client = new EbirdClient(config.ebirdApiKey);
  const taxonomy = TaxonomyCache.load(config.configDir);

  for (const input of rest) {
    const { checklist, unresolved } = await fetchChecklist(input, client, taxonomy);

    // Loaded after the fetch and saved at once, so a command that ran while
    // eBird was answering keeps what it saved.
    const store = ChecklistStore.load(config.configDir);
    const refreshed = store.has(checklist.subId);
    store.put(checklist);
    store.save();
    const database = loadDatabase(config.databasePath);
    recordChecklist(database, checklist);
    saveDatabase(config.databasePath, database);

    const window = checklist.durationHrs
      ? `${checklist.obsDt} for ${checklist.durationHrs}h`
      : checklist.obsDt;

    console.log(`${refreshed ? 'Refreshed' : 'Imported'} ${checklist.subId}`);
    console.log(`  location   ${checklist.locationName}`);
    if (Number.isFinite(checklist.latitude)) {
      console.log(`  gps        ${checklist.latitude}, ${checklist.longitude}`);
    }
    console.log(`  window     ${window}`);
    console.log(`  species    ${checklist.species.length}`);
    if (checklist.numObservers !== undefined) {
      console.log(`  observers  ${checklist.numObservers}`);
    }
    if (unresolved.length > 0) {
      console.log(`  unresolved ${unresolved.join(', ')}`);
    }
  }

  taxonomy.save();
}

async function walkCommand(config: Config, argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: { checklist: { type: 'string' }, album: { type: 'string' } },
    allowPositionals: false,
  });
  const subId = values.checklist ? normalizeSubId(values.checklist) : null;
  if (subId && !ChecklistStore.load(config.configDir).has(subId)) await ebirdCommand(config, ['import', subId]);
  const checklist = subId ? ChecklistStore.load(config.configDir).get(subId) : undefined;

  const changed = updateRegister(config.walksPath, {
    ...(checklist ? { checklist } : {}),
    ...(values.album ? { album: values.album } : {}),
  });
  console.log(`${changed ? 'Recorded in' : 'Already in'} ${config.walksPath}`);
}

/** Writes work/<checklist>/: `upload/` with full-size files, `manifest.json`, and sheets to approve. */
async function packCommand(config: Config, argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({ args: argv, options: { 'own-outing': { type: 'boolean', default: false } }, allowPositionals: true });
  const [input, ...names] = positionals;
  if (!input || names.length === 0) throw new Error('Usage: plumage pack <checklist-id-or-url> <frame>... [--own-outing]');
  const subId = normalizeSubId(input);
  const store = ChecklistStore.load(config.configDir);
  const checklist = store.get(subId);
  if (!checklist) throw new Error(`${subId} is not imported. Run: plumage walk --checklist ${subId}`);
  requireWalkList(checklist, store.onDate(checklist.obsDt.slice(0, 10)), values['own-outing']);
  if (!isGroup(checklist)) console.log(`Note: ${subId} is a solo list. Were you on a group walk that day? Its list may not be imported.`);
  const posted = store.postedPhotos();
  const { frames, alreadyPosted } = packFrames(checklist, loadDatabase(config.databasePath).photos, names, posted);

  const date = checklist.obsDt.slice(0, 10);
  const out = join(config.configDir, 'work', subId);
  if (alreadyPosted.length > 0) {
    console.log(`Left out ${alreadyPosted.length} already on eBird:`);
    for (const f of alreadyPosted) console.log(`  ${f.species}  ${f.frame}  on ${posted.get(f.uuid)}`);
  }
  if (frames.length === 0) {
    console.log('Nothing left to pack.');
    if (existsSync(out)) console.log(`Do not upload from ${out}: it is from an earlier run.`);
    return;
  }
  mkdirSync(join(config.configDir, 'work'), { recursive: true });
  // Built aside and swapped in whole, so a failed run never mixes with the last one.
  const staging = mkdtempSync(join(config.configDir, 'work', '.pack-'));
  const library = PhotosLibrary.open(config.photosDatabase);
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
      if (!exported) throw new Error(`Photos could not export ${f.frame}; the last pack is unchanged and may be out of date`);
      const file = join('upload', `${f.species.replace(/[^A-Za-z]+/g, '-').replace(/-$/, '')}-${f.frame}.jpeg`);
      await copyWithoutCaption(exported, join(staging, file));
      photos.push({ ...f, file: join(out, file) });
      tiles.push({ asset, label: `${f.species}  ${f.frame}${f.checkId ? '  CHECK ID' : ''}`, view: 'full', path: join(staging, file) });
    }
    rmSync(raw, { recursive: true });
    writeFileSync(join(staging, 'manifest.json'), `${JSON.stringify({ subId, photos }, null, 2)}\n`, 'utf8');
    const { sheets } = await renderSheets(tiles, sheetSource(config, date, false), join(staging, 'sheet'));

    rmSync(out, { recursive: true, force: true });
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
function postedCommand(config: Config, argv: string[]): void {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { 'read-back': { type: 'string' }, 'dry-run': { type: 'boolean', default: false } },
    allowPositionals: true,
  });
  const [input, ...names] = positionals;
  if (!input || names.length === 0) throw new Error('Usage: plumage posted <checklist-id-or-url> <frame>... [--read-back <date|time>] [--dry-run]');
  const readBackAt = values['read-back'] ?? new Date().toISOString();
  if (!/^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2}))?$/.test(readBackAt) || Number.isNaN(Date.parse(readBackAt))) {
    throw new Error(`--read-back looks like 2026-08-23 or 2026-08-23T14:05:00Z (got "${readBackAt}")`);
  }

  const subId = normalizeSubId(input);
  const store = ChecklistStore.load(config.configDir);
  const checklist = store.get(subId);
  if (!checklist) throw new Error(`${subId} is not imported. Run: plumage walk --checklist ${subId}`);
  const frames = findFrames(checklist, loadDatabase(config.databasePath).photos, names);
  const added = new Set(store.recordPosted(subId, frames.map(({ uuid, species }) => ({ uuid, species, readBackAt }))).map((p) => p.uuid));

  for (const f of frames) console.log(`  ${added.has(f.uuid) ? 'new      ' : 'recorded '}  ${f.species}  ${f.frame}`);
  console.log(`${added.size} new, ${frames.length - added.size} already recorded, for ${subId}`);
  if (values['dry-run']) console.log('Dry run — nothing written.');
  else if (added.size > 0) store.save();
}

async function editCommand(argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { tone: { type: 'string', default: '1' }, aspect: { type: 'string' } },
    allowPositionals: true,
  });
  const [source, out, crop] = positionals;
  const [x, y, width] = (crop ?? '').split(',').map(Number);
  if (!source || !out || x === undefined || y === undefined || width === undefined) {
    throw new Error('Usage: plumage edit <in> <out> <x,y,width> [--tone 1.2] [--aspect 4:5]');
  }
  const [w, h] = (values.aspect ?? '').split(':').map(Number);
  if (values.aspect && !(w! > 0 && h! > 0)) throw new Error('--aspect looks like 4:5');
  await editPhoto(source, out, { x, y, width, tone: Number(values.tone), ...(values.aspect ? { aspect: w! / h! } : {}) });
  console.log(out);
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function requireDate(date: string | undefined): string {
  if (!date || !DATE.test(date)) throw new Error('Pass --date YYYY-MM-DD');
  return date;
}

const manifestFile = (config: Config, date: string): string =>
  join(config.configDir, 'work', `${date}-manifest.json`);

function loadManifest(path: string, date: string): DayManifest {
  if (!existsSync(path)) {
    throw new Error(`No manifest at ${path}. Run: plumage prepare --date ${date}`);
  }
  return JSON.parse(readFileSync(path, 'utf8')) as DayManifest;
}

function sheetSource(config: Config, date: string, exportMissing: boolean): SheetSource {
  return {
    originalsDir: config.originalsDir,
    cacheDir: join(config.configDir, 'work', date, 'originals'),
    exportMissing,
  };
}

async function prepareCommand(config: Config, argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      date: { type: 'string' },
      album: { type: 'string' },
      prefix: { type: 'string', multiple: true },
      gap: { type: 'string' },
      favorite: { type: 'boolean', default: false },
      camera: { type: 'string' },
      'export-missing': { type: 'boolean', default: false },
      'undescribed-only': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });
  if (values.album && (values.prefix || values.favorite || values.camera)) {
    throw new Error('--album already picks the photos; drop --prefix, --favorite and --camera');
  }

  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    let assets = values.album
      ? library.album(values.album)
      : library.select({
          date: requireDate(values.date),
          favorite: values.favorite,
          ...(values.prefix ? { filenamePrefixes: values.prefix } : {}),
          ...(values.camera ? { cameraModel: values.camera } : {}),
        });
    if (values.date) assets = assets.filter((a) => a.takenAt.startsWith(requireDate(values.date)));
    if (values['undescribed-only']) assets = assets.filter((a) => !a.description?.trim());
    if (assets.length === 0) throw new Error('No photos match.');

    // An album can span outings, and each day has its own place and checklist.
    const days = Map.groupBy(assets, (a) => a.takenAt.slice(0, 10));
    const store = ChecklistStore.load(config.configDir);
    for (const [date, dayAssets] of days) {
      const manifest = prepareDay(date, dayAssets, store, values.gap ? Number(values.gap) : undefined);
      mkdirSync(join(config.configDir, 'work', date), { recursive: true });
      // Gone until the new sheets are done, so new sheets never sit beside an old manifest.
      rmSync(manifestFile(config, date), { force: true });

      const byUuid = new Map(dayAssets.map((a) => [a.uuid, a]));
      const { sheets, missing } = await renderSheets(
        manifest.clusters.flatMap((cluster) =>
          cluster.frames.map((f): SheetFrame => ({
            asset: byUuid.get(f.uuid)!,
            label: `#${cluster.index}  ${frameName(f.originalFilename ?? f.uuid)}  ${f.takenAt.slice(11)}`,
            view: 'focus',
          })),
        ),
        sheetSource(config, date, values['export-missing']),
        join(config.configDir, 'work', date, 'sheet'),
      );

      // Nobody can look at a frame that is on no sheet, so it cannot be tagged.
      const unseen = new Set(missing.map((a) => a.uuid));
      for (const cluster of manifest.clusters) cluster.frames = cluster.frames.filter((f) => !unseen.has(f.uuid));
      writeFileSync(manifestFile(config, date), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

      console.log(`${date}: ${dayAssets.length} photos in ${manifest.clusters.length} encounters`);
      const places = new Set(manifest.clusters.map((c) => c.locationName ?? 'unknown (outside any checklist)'));
      console.log(`  location   ${[...places].join('; ')}`);
      if (manifest.ungrounded) {
        console.log('  checklist  none for this date — identification is ungrounded,');
        console.log('             and the location must come from GPS or from you');
      } else {
        console.log(`  checklist  ${manifest.candidates.map((c) => c.commonName).join(', ')}`);
      }
      if (missing.length > 0) {
        console.log(`  missing    ${missing.length} original(s) not downloaded, so they cannot be tagged; use --export-missing`);
      }
      for (const sheet of sheets) console.log(`  sheet      ${sheet}`);
      console.log(`  write      ${join(config.configDir, 'work', `${date}-ids.txt`)}`);
    }
    console.log('');
    console.log('One line per bird: frames | species | sex | confidence | note');
  } finally {
    library.close();
  }
}

/** `NAME` is the whole frame; `NAME@0.4,0.6,500` is 500 px around that point. */
function parseLook(spec: string): { name: string; view: 'full' | Region } {
  const [name, region] = spec.split('@') as [string, string?];
  if (region === undefined) return { name, view: 'full' };
  const [x, y, width] = region.split(',').map(Number) as [number, number?, number?];
  if (!(x >= 0 && x <= 1) || !(y! >= 0 && y! <= 1) || !(width! > 0)) {
    throw new Error(`Write a closer look as NAME@x,y,width with x and y from 0 to 1 (got "${spec}")`);
  }
  return { name, view: { x, y: y!, width: width! } };
}

async function lookCommand(config: Config, argv: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: { date: { type: 'string' } },
    allowPositionals: true,
  });
  const date = requireDate(values.date);
  if (positionals.length === 0) throw new Error('Name at least one frame');

  const manifest = loadManifest(manifestFile(config, date), date);
  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    const byUuid = new Map(library.select({ date }).map((a) => [a.uuid, a]));
    const inManifest = manifest.clusters.flatMap((c) => c.frames);
    const frames = positionals.map((spec): SheetFrame => {
      const { name, view } = parseLook(spec);
      const frame = inManifest.find((f) => frameName(f.originalFilename ?? f.uuid) === frameName(name));
      const asset = frame && byUuid.get(frame.uuid);
      if (!asset) throw new Error(`No frame ${name} on ${date}`);
      return { asset, label: spec, view };
    });
    const { sheets } = await renderSheets(
      frames,
      sheetSource(config, date, false),
      join(config.configDir, 'work', date, 'look'),
    );
    for (const sheet of sheets) console.log(sheet);
  } finally {
    library.close();
  }
}

function applyCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      date: { type: 'string' },
      ids: { type: 'string' },
      manifest: { type: 'string' },
      location: { type: 'string' },
      'no-location': { type: 'boolean', default: false },
      lat: { type: 'string' },
      lon: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const date = requireDate(values.date);
  const manifestPath = values.manifest ?? manifestFile(config, date);
  const manifest = loadManifest(manifestPath, date);
  const idsPath = values.ids ?? join(config.configDir, 'work', `${date}-ids.txt`);
  if (!existsSync(idsPath)) throw new Error(`No identifications at ${idsPath}`);
  // Preparing again can renumber encounters and add frames nobody looked at.
  if (statSync(idsPath).mtimeMs <= statSync(manifestPath).mtimeMs) {
    throw new Error(`${idsPath} is older than the sheets. Check it against the new sheets, then save it again.`);
  }
  const { identifications, untagged } = parseIdentifications(readFileSync(idsPath, 'utf8'), manifest);

  // Encounters inside a checklist already have its place. These flags fill in the
  // rest. Coordinates can be known when the name is not: GPS from same-day phone
  // photos is a measurement, while the name of the park would be a guess, so
  // --no-location with --lat/--lon writes the one and omits the other.
  if ((values.lat === undefined) !== (values.lon === undefined)) throw new Error('Pass --lat and --lon together');
  const degrees = (text: string | undefined) => (text?.trim() ? Number(text) : Number.NaN);
  const gps = values.lat === undefined ? null : { latitude: degrees(values.lat), longitude: degrees(values.lon) };
  if (gps && !(Math.abs(gps.latitude) <= 90 && Math.abs(gps.longitude) <= 180)) {
    throw new Error('--lat and --lon must be coordinates in degrees');
  }
  const named = new Set(identifications.map((i) => i.cluster));
  const outside = manifest.clusters.filter((c) => c.ebirdSubId === null);
  if ((values.location || gps) && !outside.some((c) => named.has(c.index))) {
    throw new Error('Every encounter named here has its place from a checklist; drop --location, --lat and --lon');
  }
  for (const cluster of outside) {
    cluster.locationName = values.location ?? null;
    cluster.gps = gps;
    // Refusing to guess is a valid outcome: inventing a plausible nearby park
    // would put a false claim into the photo's description permanently.
    if (named.has(cluster.index) && !values.location && !values['no-location']) {
      throw new Error(
        `Encounter #${cluster.index} at ${cluster.startedAt} is outside any checklist, so pass ` +
          '--location "Name, City, State" (and --lat/--lon if known), ' +
          'or --no-location to record the species without one.',
      );
    }
  }

  const database = loadDatabase(config.databasePath);
  const report = applyIdentifications(manifest, identifications, database, {
    dryRun: values['dry-run'],
  });

  console.log(date);
  console.log(`  clusters applied  ${report.clustersApplied}`);
  console.log(`  photos written    ${report.photosWritten}`);
  if (untagged.length > 0) {
    console.log(`  not named         ${untagged.join(', ')} (left untouched)`);
  }
  if (report.offChecklist.length > 0) {
    console.log('  off checklist:');
    for (const entry of report.offChecklist) console.log(`    ${entry}`);
  }
  if (report.failures.length > 0) {
    console.log(`  failures          ${report.failures.length}`);
    for (const failure of report.failures.slice(0, 10)) {
      console.log(`    ${failure.uuid}: ${failure.message}`);
    }
  }

  if (values['dry-run']) {
    const names = new Map(manifest.clusters.flatMap((c) => c.frames).map((f) => [f.uuid, f.originalFilename ?? f.uuid]));
    for (const w of report.writes) {
      const at = w.latitude === undefined ? 'no GPS' : `${w.latitude}, ${w.longitude}`;
      console.log(`\n${names.get(w.uuid)}  (${at})\n  ${w.description.replaceAll('\n', '\n  ')}`);
    }
    console.log('');
    console.log('Dry run — nothing written to Photos or the database.');
    return;
  }

  saveDatabase(config.databasePath, database);
  console.log('');
  console.log(`Updated ${config.databasePath}`);
  refreshSpeciesAlbums(config);
}

function correctCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      uuid: { type: 'string', multiple: true },
      from: { type: 'string' },
      date: { type: 'string' },
      to: { type: 'string' },
      scientific: { type: 'string' },
      notes: { type: 'string', multiple: true },
      sex: { type: 'string' },
      qualifier: { type: 'string' },
      confidence: { type: 'string' },
      status: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  if (!values.to) throw new Error('Pass --to "Correct Species Name"');
  if (!values.uuid && !values.from && !values.date) {
    throw new Error('Pass --uuid, --from, or --date to choose what to correct');
  }

  const database = loadDatabase(config.databasePath);
  const report = applyCorrection(
    database,
    {
      ...(values.uuid ? { uuids: values.uuid } : {}),
      ...(values.from ? { fromCommonName: values.from } : {}),
      ...(values.date ? { date: values.date } : {}),
    },
    {
      commonName: values.to,
      scientificName: values.scientific ?? null,
      ...(values.notes ? { notes: values.notes } : {}),
      ...(values.sex ? { sex: values.sex as never } : {}),
      ...(values.qualifier !== undefined ? { qualifierRaw: values.qualifier } : {}),
      ...(values.confidence ? { confidence: values.confidence as never } : {}),
      ...(values.status ? { conservationStatus: values.status } : {}),
    },
    { dryRun: values['dry-run'] },
  );

  if (report.matched.length === 0) {
    console.log('No photos matched.');
    return;
  }

  console.log(`Correcting ${report.matched.length} photo(s) to ${values.to}:`);
  for (const photo of report.matched) {
    console.log(
      `  ${photo.takenAt}  ${(photo.originalFilename ?? photo.uuid).padEnd(14)} was ` +
        `${report.previousNames.get(photo.uuid) ?? '(unknown)'}`,
    );
  }
  if (report.failures.length > 0) {
    console.log(`  failures  ${report.failures.length}`);
    for (const f of report.failures) console.log(`    ${f.uuid}: ${f.message}`);
  }

  if (values['dry-run']) {
    console.log('');
    console.log('Dry run — nothing written.');
    return;
  }

  saveDatabase(config.databasePath, database);
  console.log('');
  console.log(`Wrote ${report.written} photo(s); updated ${config.databasePath}`);
  refreshSpeciesAlbums(config);
}

function surveyCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      favorite: { type: 'boolean', default: false },
      camera: { type: 'string' },
      all: { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const criteria = {
    ...(values.favorite ? { favorite: true } : {}),
    ...(values.camera ? { cameraModel: values.camera } : {}),
  };

  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    const total = library.select(criteria).length;
    const remaining = library.datesMatching({ ...criteria, undescribedOnly: true });
    const outstanding = remaining.reduce((sum, d) => sum + d.count, 0);
    const store = ChecklistStore.load(config.configDir);

    console.log(`${total} photo(s) match; ${outstanding} still need identification`);
    if (remaining.length === 0) {
      console.log('Nothing outstanding.');
      return;
    }

    console.log('');
    console.log('date          need  checklist');
    for (const { date, count } of remaining) {
      const checklists = store.onDate(date);
      const grounding =
        checklists.length > 0
          ? checklists.map((c) => c.locationName).join(', ')
          : '—';
      console.log(`${date}  ${String(count).padStart(5)}  ${grounding}`);
    }

    if (!values.all) {
      console.log('');
      console.log('Dates showing "—" have no checklist; location comes from GPS or from you.');
    }
  } finally {
    library.close();
  }
}

function statusCommand(config: Config): void {
  if (!existsSync(config.databasePath)) {
    console.log(`No database at ${config.databasePath}`);
    console.log('Run `plumage rebuild-db` to build one from your Photos library.');
    return;
  }

  const database = loadDatabase(config.databasePath);
  const summary = summarize(database);

  console.log(`Database  ${config.databasePath}`);
  console.log(`Updated   ${database.updatedAt}`);
  console.log('');
  console.log(`  photos     ${summary.photos}`);
  console.log(
    `  species    ${summary.species}  (${summary.speciesKnown} known incl. checklist-only)`,
  );
  console.log(
    `  locations  ${summary.locations}  (${summary.locationsWithGps} with GPS)`,
  );
  console.log(`  sightings  ${summary.sightings}`);
  console.log(`  to review  ${summary.needsReview}`);
  if (summary.dateRange) {
    console.log(`  dates      ${summary.dateRange.first} to ${summary.dateRange.last}`);
  }

  const counts = speciesCounts(database);
  if (counts.length > 0) {
    console.log('');
    console.log('Most photographed:');
    for (const { name, photos } of counts.slice(0, 10)) {
      console.log(`  ${String(photos).padStart(4)}  ${name}`);
    }
  }
}

/** Tagged photos still in the library, with the library open to read albums and keywords. */
function withTaggedPhotos<T>(config: Config, use: (library: PhotosLibrary, photos: PhotoRecord[], species: string[]) => T): T {
  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    const present = new Set(library.select({}).map((a) => a.uuid));
    const { photos, species } = loadDatabase(config.databasePath);
    return use(library, photos.filter((p) => present.has(p.uuid)), species.map((s) => s.commonName));
  } finally {
    library.close();
  }
}

function speciesAlbumsCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: { 'dry-run': { type: 'boolean', default: false } },
    allowPositionals: false,
  });
  const changes = withTaggedPhotos(config, (library, photos, species) =>
    planAlbums(photos, species, library.albumsInFolder(SPECIES_FOLDER)));

  for (const change of changes) {
    const failures = values['dry-run'] ? [] : writeAlbum(change);
    const verb = !change.replace ? 'add' : change.uuids.length > 0 ? 'replace' : 'delete';
    console.log(`${verb.padEnd(7)} ${String(change.uuids.length).padStart(4)}  ${change.title}`);
    for (const failure of failures) console.error(`  ${failure}`);
    if (failures.length > 0) process.exitCode = 1;
  }
  if (process.exitCode) console.error('Some albums were not updated. Run `plumage species-albums` to try again.');
  if (changes.length === 0) console.log(`Every album in "${SPECIES_FOLDER}" is current.`);
  if (values['dry-run']) console.log('Dry run — nothing written.');
}

/** Brings the albums up to date after tags change, once the owner has made them. */
function refreshSpeciesAlbums(config: Config): void {
  const inUse = withTaggedPhotos(config, (library) => library.albumsInFolder(SPECIES_FOLDER).size > 0);
  if (inUse) speciesAlbumsCommand(config, []);
}

function picksCommand(config: Config): void {
  withTaggedPhotos(config, (library, photos) => {
    const picked = pickedUuids(library);
    const picks = picksBySpecies(photos, picked);
    for (const [name, group] of picks) {
      for (const { originalFilename, uuid } of group) console.log(`${name} | ${originalFilename} | ${uuid}`);
    }

    console.log('');
    console.log(`${picks.size} of ${bySpecies(photos).size} species have a pick.`);
    const several = [...picks].filter(([, group]) => group.length > 1).map(([name]) => name);
    if (several.length > 0) console.log(`More than one pick: ${several.join(', ')}`);
    const tagged = new Set(photos.map((p) => p.uuid));
    const untagged = [...picked].filter((uuid) => !tagged.has(uuid));
    if (untagged.length > 0) console.log(`Picked but not tagged with a species: ${untagged.join(', ')}`);
    if (picked.size === 0) console.log(`Add the keyword "${PICK_KEYWORD}", or add photos to the album "${PICK_ALBUM}".`);
  });
}

function albumsCommand(config: Config): void {
  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    for (const title of library.albumTitles()) console.log(title);
  } finally {
    library.close();
  }
}

function doctorCommand(config: Config): void {
  const check = (label: string, ok: boolean, detail: string): void => {
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${label.padEnd(22)} ${detail}`);
  };

  console.log('Paths');
  check('photos library', existsSync(config.photosDatabase), config.photosLibrary);
  check('database', existsSync(config.databasePath), config.databasePath);

  console.log('');
  console.log('Library access');
  try {
    const library = PhotosLibrary.open(config.photosDatabase);
    try {
      check('read library', true, `${library.described().length} described photos`);
    } finally {
      library.close();
    }
  } catch (error) {
    check('read library', false, (error as Error).message.split('\n')[0] ?? '');
  }

  console.log('');
  console.log('Credentials');
  check(
    'ANTHROPIC_API_KEY',
    config.anthropicApiKey !== null,
    config.anthropicApiKey ? 'set' : 'required to identify new photos',
  );
  // Deliberately not a failure: checklist grounding is additive, and every
  // location path works without it.
  console.log(
    `${config.ebirdApiKey ? 'ok  ' : '--  '}  ${'EBIRD_API_KEY'.padEnd(22)} ` +
      `${config.ebirdApiKey ? 'set' : 'unset (checklist grounding disabled; everything else works)'}`,
  );
  console.log(
    `${config.ebirdDisplayName ? 'ok  ' : '--  '}  ${'EBIRD_DISPLAY_NAME'.padEnd(22)} ` +
      `${config.ebirdDisplayName ? 'set' : 'unset (needed only for checklist discovery)'}`,
  );
}

async function main(): Promise<void> {
  const [command, ...rest] = process.argv.slice(2);

  if (!command || command === 'help' || command === '--help' || command === '-h') {
    console.log(USAGE);
    return;
  }

  const config = loadConfig();

  switch (command) {
    case 'rebuild-db':
      rebuildCommand(config, rest);
      break;
    case 'ebird':
      await ebirdCommand(config, rest);
      break;
    case 'walk':
      await walkCommand(config, rest);
      break;
    case 'pack':
      await packCommand(config, rest);
      break;
    case 'posted':
      postedCommand(config, rest);
      break;
    case 'edit':
      await editCommand(rest);
      break;
    case 'prepare':
      await prepareCommand(config, rest);
      break;
    case 'look':
      await lookCommand(config, rest);
      break;
    case 'apply':
      applyCommand(config, rest);
      break;
    case 'correct':
      correctCommand(config, rest);
      break;
    case 'survey':
      surveyCommand(config, rest);
      break;
    case 'status':
      statusCommand(config);
      break;
    case 'species-albums':
      speciesAlbumsCommand(config, rest);
      break;
    case 'picks':
      picksCommand(config);
      break;
    case 'albums':
      albumsCommand(config);
      break;
    case 'doctor':
      doctorCommand(config);
      break;
    default:
      console.error(`Unknown command "${command}"\n`);
      console.error(USAGE);
      process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(`\n${(error as Error).message}`);
  process.exitCode = 1;
});
