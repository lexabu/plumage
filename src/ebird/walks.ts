/**
 * The register of walks: which eBird checklist goes with which Photos album.
 *
 * It is one Markdown table between two markers in a file you choose, so the
 * notes around it stay yours and there is no second copy to drift. Either half
 * of a walk can be recorded first and joined to the other later.
 */

import { existsSync, readFileSync } from 'node:fs';

import { replaceFile } from '../files.ts';
import type { StoredChecklist } from './store.ts';

export interface Walk {
  subId: string | null;
  date: string;
  start: string;
  location: string;
  species: string;
  album: string | null;
}

const BEGIN = '<!-- plumage:walks -->';
const END = '<!-- /plumage:walks -->';
const COLUMNS = ['Checklist', 'Date', 'Start', 'Location', 'Species', 'Album'];
const CHECKLIST_CELL = /^(?:(S\d+)|\[(S\d+)\]\(https:\/\/ebird\.org\/checklist\/\2\))?$/;

/** The cells of one table row, or null when the line is not a complete row. */
function cells(line: string): string[] | null {
  const row = /^\|(.*)(?<!\\)\|$/.exec(line.trim())?.[1];
  const values = row?.split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
  return values?.length === COLUMNS.length ? values : null;
}

/** Anything not understood is refused: the next write would drop it. */
function parseTable(table: string): Walk[] {
  const [header, divider, ...rows] = table.split('\n').filter((l) => l.trim());
  if (header === undefined) return [];
  if (cells(header)?.join() !== COLUMNS.join() || !cells(divider ?? '')?.every((c) => /^:?-+:?$/.test(c))) {
    throw new Error(`The walk register needs the columns ${COLUMNS.join(', ')}`);
  }
  return rows.map((row) => {
    const values = cells(row);
    const checklist = values && CHECKLIST_CELL.exec(values[0]!);
    const subId = checklist?.[1] ?? checklist?.[2] ?? null;
    if (!checklist || (!subId && !values[5])) throw new Error(`Cannot read this walk register row: ${row}`);
    const [, date, start, location, species, album] = values as [string, string, string, string, string, string];
    return { subId, date, start, location, species, album: album || null };
  });
}

function renderRow(cellsOfRow: string[]): string {
  return `| ${cellsOfRow.map((c) => c.replaceAll('|', '\\|')).join(' | ')} |`;
}

function renderTable(walks: Walk[]): string {
  const rows = walks.map((w) =>
    renderRow([
      w.subId ? `[${w.subId}](https://ebird.org/checklist/${w.subId})` : '',
      w.date, w.start, w.location, w.species, w.album ?? '',
    ]),
  );
  return [renderRow(COLUMNS), `|${'---|'.repeat(COLUMNS.length)}`, ...rows].join('\n');
}

/** Splits the file around the table. A file with no markers gets one at its end. */
function split(text: string): { before: string; table: string; after: string } {
  const parts = text.split(BEGIN);
  if (parts.length === 1 && !text.includes(END)) {
    const gap = text.trim() ? (text.endsWith('\n') ? '\n' : '\n\n') : '';
    return { before: text + gap, table: '', after: '\n' };
  }
  const [table, after, extra] = (parts[1] ?? '').split(END);
  if (parts.length !== 2 || after === undefined || extra !== undefined) {
    throw new Error(`The walk register needs exactly one ${BEGIN} followed by one ${END}`);
  }
  return { before: parts[0]!, table: table!, after };
}

export function readWalks(text: string): Walk[] {
  return parseTable(split(text).table);
}

/** Adds what is new to the register's text. Recording the same thing twice changes nothing. */
export function recordWalk(text: string, entry: { checklist?: StoredChecklist; album?: string }): string {
  const { checklist } = entry;
  const album = entry.album?.trim();
  if (!checklist && !album) throw new Error('Name a checklist, an album, or both');
  if (album?.includes('\n')) throw new Error('An album name is one line');

  const { before, table, after } = split(text);
  let walks = parseTable(table);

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
  const sortKey = (w: Walk) => (w.date ? `0 ${w.date} ${w.start}` : '1');
  walks.sort((a, b) => sortKey(a).localeCompare(sortKey(b), 'en'));
  return `${before}${BEGIN}\n${renderTable(walks)}\n${END}${after}`;
}

export function updateRegister(path: string, entry: { checklist?: StoredChecklist; album?: string }): boolean {
  const before = existsSync(path) ? readFileSync(path, 'utf8') : '';
  const after = recordWalk(before, entry);
  if (after === before) return false;
  replaceFile(path, after);
  return true;
}
