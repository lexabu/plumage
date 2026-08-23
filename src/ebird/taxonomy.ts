/**
 * Local cache of eBird taxonomy entries.
 *
 * The taxonomy is the authority for common name, scientific name, and the
 * four-letter banding code. Deriving banding codes from a common name is
 * ambiguous — distinct species collide — so codes are looked up here and only
 * fall back to derivation when a species has not been resolved yet.
 *
 * Entries are cached on disk because the taxonomy is large, changes about once
 * a year, and every checklist import needs the same lookups.
 */

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { EbirdClient, TaxonomyEntry } from './client.ts';

interface TaxonomyCacheFile {
  version: 1;
  updatedAt: string;
  entries: Record<string, TaxonomyEntry>;
}

export class TaxonomyCache {
  #path: string;
  #entries: Map<string, TaxonomyEntry>;
  #dirty = false;

  private constructor(path: string, entries: Map<string, TaxonomyEntry>) {
    this.#path = path;
    this.#entries = entries;
  }

  static load(configDir: string): TaxonomyCache {
    const path = join(configDir, 'ebird-taxonomy.json');
    if (!existsSync(path)) return new TaxonomyCache(path, new Map());

    try {
      const file = JSON.parse(readFileSync(path, 'utf8')) as TaxonomyCacheFile;
      return new TaxonomyCache(path, new Map(Object.entries(file.entries)));
    } catch {
      // A corrupt cache is not worth failing over; it is fully rebuildable.
      return new TaxonomyCache(path, new Map());
    }
  }

  get(speciesCode: string): TaxonomyEntry | undefined {
    return this.#entries.get(speciesCode);
  }

  get size(): number {
    return this.#entries.size;
  }

  /**
   * Returns entries for every requested code, fetching any that are missing in
   * a single request.
   */
  async resolve(
    client: EbirdClient,
    speciesCodes: string[],
  ): Promise<Map<string, TaxonomyEntry>> {
    const unique = [...new Set(speciesCodes)];
    const missing = unique.filter((code) => !this.#entries.has(code));

    if (missing.length > 0) {
      for (const entry of await client.taxonomy(missing)) {
        this.#entries.set(entry.speciesCode, entry);
        this.#dirty = true;
      }
    }

    const resolved = new Map<string, TaxonomyEntry>();
    for (const code of unique) {
      const entry = this.#entries.get(code);
      if (entry) resolved.set(code, entry);
    }
    return resolved;
  }

  save(): void {
    if (!this.#dirty) return;
    mkdirSync(dirname(this.#path), { recursive: true });
    const file: TaxonomyCacheFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      entries: Object.fromEntries(this.#entries),
    };
    writeFileSync(this.#path, `${JSON.stringify(file, null, 2)}\n`, 'utf8');
    this.#dirty = false;
  }
}

/** The banding code eBird considers primary for a species, when it has one. */
export function bandingCodeOf(entry: TaxonomyEntry | undefined): string | null {
  return entry?.bandingCodes?.[0] ?? null;
}
