/**
 * Local store of imported checklists.
 *
 * Checklist submission ids and hotspot ids identify where their owner was on a
 * given date, so this file lives in the gitignored config directory and never
 * in the repository.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { replaceFile } from '../files.ts';

/** A checklist reduced to what identification actually needs. */
export interface StoredChecklist {
  subId: string;
  locId: string;
  /** Resolved hotspot display name. */
  locationName: string;
  latitude: number;
  longitude: number;
  /** Local start, "YYYY-MM-DD HH:mm". */
  obsDt: string;
  durationHrs?: number;
  numObservers?: number;
  userDisplayName?: string;
  /** Saved by the Merlin app: one bird, not a walk, and hidden from public eBird. */
  merlin?: true;
  /** Species on the checklist, resolved through taxonomy. */
  species: {
    speciesCode: string;
    commonName: string;
    scientificName: string;
    bandingCode: string | null;
    /** Reported count as written; "X" means present but uncounted. */
    howManyStr?: string;
  }[];
  importedAt: string;
}

/** More than one person: a group walk, whose list everyone on it shares. */
export const isGroup = (c: StoredChecklist): boolean => (c.numObservers ?? 1) > 1;

interface StoreFile {
  version: 1;
  checklists: StoredChecklist[];
}

export class ChecklistStore {
  #path: string;
  #checklists: Map<string, StoredChecklist>;

  private constructor(path: string, checklists: StoredChecklist[]) {
    this.#path = path;
    this.#checklists = new Map(checklists.map((c) => [c.subId, c]));
  }

  static load(configDir: string): ChecklistStore {
    const path = join(configDir, 'checklists.json');
    if (!existsSync(path)) return new ChecklistStore(path, []);

    const file = JSON.parse(readFileSync(path, 'utf8')) as StoreFile;
    return new ChecklistStore(path, file.checklists ?? []);
  }

  all(): StoredChecklist[] {
    return [...this.#checklists.values()].sort((a, b) =>
      a.obsDt.localeCompare(b.obsDt),
    );
  }

  get(subId: string): StoredChecklist | undefined {
    return this.#checklists.get(subId);
  }

  /** Checklists whose local start date matches, for date-scoped work. */
  onDate(date: string): StoredChecklist[] {
    return this.all().filter((c) => c.obsDt.startsWith(date));
  }

  has(subId: string): boolean {
    return this.#checklists.has(subId);
  }

  put(checklist: StoredChecklist): void {
    this.#checklists.set(checklist.subId, checklist);
  }

  save(): void {
    const file: StoreFile = { version: 1, checklists: this.all() };
    replaceFile(this.#path, `${JSON.stringify(file, null, 2)}\n`);
  }

  get path(): string {
    return this.#path;
  }
}
