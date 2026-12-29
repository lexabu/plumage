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

/** A photo seen on the checklist's live page after it was uploaded. */
export interface PostedPhoto {
  /** Apple Photos asset UUID. File names repeat across years, and some photos have none. */
  uuid: string;
  /** The checklist row it was added under. */
  species: string;
  /** ISO 8601. A date alone when the time was not kept. */
  readBackAt: string;
}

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
  /** Photos already on this checklist. eBird's API does not report them, so an import cannot restore these. */
  posted?: PostedPhoto[];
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

  /** Stores a checklist. Refreshing one keeps its posted photos. */
  put(checklist: StoredChecklist): void {
    const posted = this.#checklists.get(checklist.subId)?.posted;
    this.#checklists.set(checklist.subId, { ...(posted ? { posted } : {}), ...checklist });
  }

  /** Adds photos to a checklist's record and returns the new ones. A photo already there keeps its first entry. */
  recordPosted(subId: string, photos: PostedPhoto[]): PostedPhoto[] {
    const checklist = this.get(subId);
    if (!checklist) throw new Error(`${subId} is not imported. Run: plumage walk --checklist ${subId}`);
    const posted = new Map(checklist.posted?.map((p) => [p.uuid, p]));
    const added = photos.filter((p) => !posted.has(p.uuid));
    for (const photo of added) posted.set(photo.uuid, photo);
    if (added.length > 0) this.put({ ...checklist, posted: [...posted.values()] });
    return added;
  }

  /** The checklist each posted photo is on, by photo UUID. */
  postedPhotos(): Map<string, string> {
    return new Map(this.all().flatMap((c) => (c.posted ?? []).map((p) => [p.uuid, c.subId] as const)));
  }

  save(): void {
    const file: StoreFile = { version: 1, checklists: this.all() };
    replaceFile(this.#path, `${JSON.stringify(file, null, 2)}\n`);
  }

  get path(): string {
    return this.#path;
  }
}
