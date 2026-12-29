/**
 * Configuration resolution.
 *
 * Everything user-specific lives here, sourced from the environment or from a
 * config directory that defaults to a location outside the repository. No
 * personal path, album name, location, or credential is ever a source-code
 * default — that is what keeps this repo publishable.
 */

import { homedir } from 'node:os';
import { join, isAbsolute } from 'node:path';

export interface Config {
  /** Directory holding local, gitignored config and state. */
  configDir: string;
  /** Path to the sighting database JSON. */
  databasePath: string;
  /** Markdown file holding the register of walks. */
  walksPath: string;
  /** Path to the .photoslibrary bundle. */
  photosLibrary: string;
  /** Path to Photos.sqlite inside the bundle. */
  photosDatabase: string;
  /** Directory holding originals inside the bundle. */
  originalsDir: string;
  /** Default album to scan, when one is configured. */
  defaultAlbum: string | null;
  /** The owner's own keyword for a pick. It outranks the standard one. */
  pickKeyword: string | null;
  ebirdApiKey: string | null;
  /** eBird display name, used to recognize your own checklists. */
  ebirdDisplayName: string | null;
  anthropicApiKey: string | null;
  /** Optional command receiving new species/location names, e.g. a dictation dictionary. */
  dictionaryCmd: string | null;
}

function expandHome(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/')) return join(homedir(), p.slice(2));
  return p;
}

function envPath(name: string): string | null {
  const raw = process.env[name]?.trim();
  if (!raw) return null;
  const expanded = expandHome(raw);
  if (!isAbsolute(expanded)) {
    throw new Error(`${name} must be an absolute path (got "${raw}")`);
  }
  return expanded;
}

function envString(name: string): string | null {
  const raw = process.env[name]?.trim();
  return raw ? raw : null;
}

export function loadConfig(): Config {
  const configDir =
    envPath('PLUMAGE_CONFIG_DIR') ?? join(homedir(), '.config', 'plumage');

  const photosLibrary =
    envPath('PLUMAGE_PHOTOS_LIBRARY') ??
    join(homedir(), 'Pictures', 'Photos Library.photoslibrary');

  return {
    configDir,
    databasePath: envPath('PLUMAGE_DB_PATH') ?? join(configDir, 'database.json'),
    walksPath: envPath('PLUMAGE_WALKS') ?? join(configDir, 'walks.md'),
    photosLibrary,
    photosDatabase: join(photosLibrary, 'database', 'Photos.sqlite'),
    originalsDir: join(photosLibrary, 'originals'),
    defaultAlbum: envString('PLUMAGE_ALBUM'),
    pickKeyword: envString('PLUMAGE_PICK_KEYWORD'),
    ebirdApiKey: envString('EBIRD_API_KEY'),
    ebirdDisplayName: envString('EBIRD_DISPLAY_NAME'),
    anthropicApiKey: envString('ANTHROPIC_API_KEY'),
    dictionaryCmd: envString('PLUMAGE_DICTIONARY_CMD'),
  };
}
