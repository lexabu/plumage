#!/usr/bin/env node
/** Plumage command line entry point. */

import { parseArgs } from 'node:util';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

import { loadConfig, type Config } from './config/config.ts';
import { PhotosLibrary } from './photos/library.ts';
import { loadDatabase, saveDatabase, summarize, speciesCounts } from './db/database.ts';
import { rebuildFromAssets } from './db/rebuild.ts';
import { EbirdClient } from './ebird/client.ts';
import { TaxonomyCache } from './ebird/taxonomy.ts';
import { ChecklistStore } from './ebird/store.ts';
import { importChecklist } from './ebird/import.ts';
import { prepareDay, type DayManifest } from './identify/prepare.ts';
import { applyIdentifications, type Identification } from './identify/apply.ts';
import { applyCorrection } from './identify/correct.ts';
import { assignSightingIds, deriveProvisionalCode } from './db/sighting.ts';

const USAGE = `plumage — identify birds in Apple Photos and keep a sighting database

Usage
  plumage rebuild-db [--dry-run]   Rebuild the database from Photos descriptions
  plumage ebird import <id|url>    Import an eBird checklist to ground identifications
  plumage ebird list               Show imported checklists
  plumage ebird resolve            Backfill official banding codes from taxonomy
  plumage prepare --date <date>    Group a day into encounters and render frames
  plumage apply --date <date>      Write reviewed identifications back to Photos
                                   (--location/--lat/--lon for ungrounded days)
  plumage correct --to <species>   Fix a misidentification in Photos and the database
  plumage survey [--favorite]      List dates still needing identification
  plumage status                   Show species, photo, and location counts
  plumage albums                   List album titles in the library
  plumage doctor                   Check library access and configured credentials

Configuration (all optional; nothing personal is compiled in)
  PLUMAGE_CONFIG_DIR       Config/state directory     (default ~/.config/plumage)
  PLUMAGE_DB_PATH          Sighting database JSON     (default <configDir>/database.json)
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

  const store = ChecklistStore.load(config.configDir);

  if (subcommand === 'list') {
    const checklists = store.all();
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
    const database = loadDatabase(config.databasePath);
    const unresolved = database.species.filter((s) => s.bandingCode === null);

    if (unresolved.length === 0) {
      console.log('Every species already has an official banding code.');
      return;
    }

    console.log(`Resolving ${unresolved.length} species against eBird taxonomy...`);
    const all = await client.taxonomy();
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
  const database = loadDatabase(config.databasePath);

  for (const input of rest) {
    const { checklist, refreshed, unresolved } = await importChecklist(input, {
      client,
      taxonomy,
      store,
      database,
    });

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
  store.save();
  saveDatabase(config.databasePath, database);
  console.log('');
  console.log(`Wrote ${store.path}`);
}

function prepareCommand(config: Config, argv: string[]): void {
  const { values } = parseArgs({
    args: argv,
    options: {
      date: { type: 'string' },
      prefix: { type: 'string', multiple: true },
      gap: { type: 'string' },
      samples: { type: 'string' },
      out: { type: 'string' },
      favorite: { type: 'boolean', default: false },
      camera: { type: 'string' },
      'export-missing': { type: 'boolean', default: false },
      'undescribed-only': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const date = values.date;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Pass --date YYYY-MM-DD');
  }

  const library = PhotosLibrary.open(config.photosDatabase);
  try {
    const manifest = prepareDay({
      library,
      store: ChecklistStore.load(config.configDir),
      date,
      originalsDir: config.originalsDir,
      workDir: join(config.configDir, 'work'),
      ...(values.prefix ? { filenamePrefixes: values.prefix } : {}),
      ...(values.gap ? { gapSeconds: Number(values.gap) } : {}),
      ...(values.samples ? { samplesPerCluster: Number(values.samples) } : {}),
      ...(values.favorite ? { favorite: true } : {}),
      ...(values.camera ? { cameraModel: values.camera } : {}),
      ...(values['export-missing'] ? { exportMissing: true } : {}),
      ...(values['undescribed-only'] ? { undescribedOnly: true } : {}),
    });

    const outputPath =
      values.out ?? join(config.configDir, 'work', `${date}-manifest.json`);
    mkdirSync(dirname(outputPath), { recursive: true });
    writeFileSync(outputPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

    console.log(`${manifest.date}: ${manifest.photoCount} photos in ${manifest.clusterCount} encounters`);
    if (manifest.locationName) {
      console.log(`  location   ${manifest.locationName}`);
    }
    if (manifest.ungrounded) {
      console.log('  checklist  none for this date — identification is ungrounded,');
      console.log('             and the location must come from GPS or from you');
    } else {
      console.log(`  candidates ${manifest.candidates.length} species from your checklist(s)`);
    }
    if (manifest.missingOriginals.length > 0) {
      console.log(
        `  missing    ${manifest.missingOriginals.length} original(s) not downloaded locally`,
      );
    }
    console.log(`  thumbnails ${manifest.thumbnailDir}`);
    console.log('');
    console.log(`Wrote ${outputPath}`);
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

  const date = values.date;
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('Pass --date YYYY-MM-DD');
  }

  const manifestPath =
    values.manifest ?? join(config.configDir, 'work', `${date}-manifest.json`);
  const idsPath =
    values.ids ?? join(config.configDir, 'work', `${date}-identifications.json`);

  if (!existsSync(manifestPath)) {
    throw new Error(`No manifest at ${manifestPath}. Run: plumage prepare --date ${date}`);
  }
  if (!existsSync(idsPath)) {
    throw new Error(`No identifications at ${idsPath}`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as DayManifest;
  const file = JSON.parse(readFileSync(idsPath, 'utf8')) as {
    identifications: Identification[];
  };

  // A day with no checklist has no location in its manifest. Supplying one here
  // is the third location source: the answer is written into the registry, so
  // the same place is reused by name from then on.
  if (values.location) {
    manifest.locationName = values.location;
    for (const cluster of manifest.clusters) cluster.locationName = values.location;
  }
  // Coordinates can be known when the place name is not: GPS triangulated from
  // same-day phone photos is a measurement, while the name of the park would be
  // a guess. --no-location with --lat/--lon writes the former and omits the
  // latter rather than inventing one.
  if (values.lat && values.lon) {
    manifest.latitude = Number(values.lat);
    manifest.longitude = Number(values.lon);
    if (!Number.isFinite(manifest.latitude) || !Number.isFinite(manifest.longitude)) {
      throw new Error('--lat and --lon must be numbers');
    }
  }
  // Refusing to guess is a valid outcome. Without a checklist, GPS, or an
  // answer, the species is still worth recording; inventing a plausible nearby
  // park would put a false claim into the photo's description permanently.
  if (!manifest.locationName && !values['no-location']) {
    throw new Error(
      `No location for ${date}. This date has no checklist, so pass ` +
        '--location "Name, City, State" (and --lat/--lon if known), ' +
        'or --no-location to record the species without one.',
    );
  }

  const database = loadDatabase(config.databasePath);
  const report = applyIdentifications(manifest, file.identifications, database, {
    dryRun: values['dry-run'],
  });

  console.log(`${date}  ${manifest.locationName ?? 'location unknown'}`);
  console.log(`  clusters applied  ${report.clustersApplied}`);
  console.log(`  photos written    ${report.photosWritten}`);
  if (report.unidentified.length > 0) {
    console.log(`  unidentified      clusters ${report.unidentified.join(', ')} (left untouched)`);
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
    console.log('');
    console.log('Dry run — nothing written to Photos or the database.');
    return;
  }

  saveDatabase(config.databasePath, database);
  console.log('');
  console.log(`Updated ${config.databasePath}`);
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
    case 'prepare':
      prepareCommand(config, rest);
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
