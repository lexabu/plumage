/**
 * The register of walks: which eBird checklist goes with which Photos album.
 *
 * It is one Markdown table inside a file you choose, so the notes around it
 * stay yours and there is no second copy to drift. Either half of a walk can be
 * recorded first and joined to the other later.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import type { StoredChecklist } from './store.ts';

export interface Walk {
  subId: string | null;
  date: string;
  start: string;
  location: string;
  species: string;
  album: string | null;
}

const HEADER = '| Checklist | Date | Start | Location | Species | Album |';
const DIVIDER = '|---|---|---|---|---|---|';

/** Splits on pipes that are not escaped. */
const cells = (row: string): string[] =>
  row
    .trim()
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replaceAll('\\|', '|'));

function parseRow(row: string): Walk {
  const values = cells(row);
  if (values.length !== 6) throw new Error(`Walk register row needs 6 columns: ${row}`);
  const [checklist, date, start, location, species, album] = values as [string, string, string, string, string, string];
  const subId = /\bS\d+\b/.exec(checklist)?.[0] ?? null;
  if (!subId && !album) throw new Error(`Walk register row names no checklist or album: ${row}`);
  return { subId, date, start, location, species, album: album || null };
}

function renderRow(w: Walk): string {
  const link = w.subId ? `[${w.subId}](https://ebird.org/checklist/${w.subId})` : '';
  const row = [link, w.date, w.start, w.location, w.species, w.album ?? ''].map((c) => c.replaceAll('|', '\\|'));
  return `| ${row.join(' | ')} |`;
}

/** The table's rows, and the line range they fill. */
function findTable(lines: string[]): { walks: Walk[]; from: number; to: number } | null {
  const header = lines.findIndex((l) => l.trim() === HEADER);
  if (header < 0) return null;
  const from = header + 2;
  let to = from;
  while (lines[to]?.trim().startsWith('|')) to += 1;
  return { walks: lines.slice(from, to).map(parseRow), from, to };
}

export function readWalks(text: string): Walk[] {
  return findTable(text.split('\n'))?.walks ?? [];
}

/** Adds what is new to the register's text. Recording the same thing twice changes nothing. */
export function recordWalk(text: string, entry: { checklist?: StoredChecklist; album?: string }): string {
  const { checklist } = entry;
  const album = entry.album?.trim();
  if (!checklist && !album) throw new Error('Name a checklist, an album, or both');

  const lines = text.split('\n');
  const table = findTable(lines);
  let walks = table?.walks ?? [];

  if (checklist) {
    const known = walks.find((w) => w.subId === checklist.subId);
    if (known?.album && album && known.album !== album) {
      throw new Error(`${checklist.subId} is already linked to the album "${known.album}"`);
    }
    const [date = '', start = ''] = checklist.obsDt.split(' ');
    const walk: Walk = {
      subId: checklist.subId,
      date,
      start,
      location: checklist.locationName,
      species: String(checklist.species.length),
      album: album ?? known?.album ?? null,
    };
    // An album recorded on its own was waiting for this checklist.
    walks = [...walks.filter((w) => w !== known && !(album && w.subId === null && w.album === album)), walk];
  } else if (!walks.some((w) => w.album === album)) {
    walks = [...walks, { subId: null, date: '', start: '', location: '', species: '', album: album! }];
  }

  // Undated albums sort last, where they are easy to spot.
  const sortKey = (w: Walk) => (w.date ? `${w.date} ${w.start}` : '~');
  const rows = walks.sort((a, b) => sortKey(a).localeCompare(sortKey(b), 'en')).map(renderRow);
  if (table) lines.splice(table.from, table.to - table.from, ...rows);
  else lines.push(...(text.trim() ? [''] : []), HEADER, DIVIDER, ...rows, '');
  return lines.join('\n');
}

export function updateRegister(path: string, entry: { checklist?: StoredChecklist; album?: string }): boolean {
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const after = recordWalk(before, entry);
  if (after === before) return false;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, after, 'utf8');
  return true;
}
