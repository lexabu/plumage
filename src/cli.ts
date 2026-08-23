#!/usr/bin/env node
/** Plumage command line entry point. */

import { parseArgs } from 'node:util';
import { existsSync } from 'node:fs';

import { loadConfig, type Config } from './config/config.ts';
import { PhotosLibrary } from './photos/library.ts';
import { loadDatabase, saveDatabase, summarize, speciesCounts } from './db/database.ts';
import { rebuildFromAssets } from './db/rebuild.ts';

const USAGE = `plumage — identify birds in Apple Photos and keep a sighting database

Usage
  plumage rebuild-db [--dry-run]   Rebuild the database from Photos descriptions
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
  console.log(`  species    ${summary.species}`);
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

function main(): void {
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

try {
  main();
} catch (error) {
  console.error(`\n${(error as Error).message}`);
  process.exitCode = 1;
}
