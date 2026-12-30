/**
 * Preloaded into the real command by `review.test.ts`: a Photos app over the
 * test's own small database. Any script it does not know is refused.
 *
 * `FAKE_SELECTION` is what is selected, one id per line. `FAKE_IMPORT` breaks an
 * import: `changes-original` nudges the original's time, `half` leaves the new photo
 * misdated, `no-reply` adds it and then fails, `killed` adds it and ends the command.
 */

import childProcess from 'node:child_process';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import sharp from 'sharp';

import { addPhoto, COPY } from './photos-database.ts';

const library = process.env['PLUMAGE_PHOTOS_LIBRARY']!;
const picture = (background: string) => sharp({ create: { width: 900, height: 600, channels: 3, background } }).jpeg().toBuffer();
const [original, edited] = await Promise.all([picture('#486'), picture('#a62')]);
const mode = process.env['FAKE_IMPORT'];

childProcess.execFileSync = ((program: string, [, script = '', ...argv]: string[]) => {
  if (program !== '/usr/bin/osascript') throw new Error(`Tests may not run ${program}`);
  if (script.includes('get selection')) return process.env['FAKE_SELECTION'] ?? '';
  if (script.includes('export {p}')) {
    const imported = argv[0] === COPY ? readFileSync(join(library, 'imported.jpg')) : null;
    writeFileSync(join(argv[1]!, 'photo.jpeg'), imported ?? (script.includes('using originals') ? original : edited));
    return '';
  }
  if (script.includes('import {edited}')) {
    const [file, source, keyword] = argv as [string, string, string];
    copyFileSync(file, join(library, 'imported.jpg'));
    const db = new DatabaseSync(join(library, 'database', 'Photos.sqlite'));
    const { taken } = db.prepare('SELECT ZDATECREATED AS taken FROM ZASSET WHERE ZUUID = ?').get(source) as { taken: number };
    addPhoto(db, { uuid: COPY, file: 'copy.jpg', taken: mode === 'half' ? taken + 86_400 : taken, keywords: [keyword] });
    if (mode === 'changes-original') db.prepare('UPDATE ZASSET SET ZDATECREATED = ZDATECREATED + 0.25 WHERE ZUUID = ?').run(source);
    db.close();
    if (mode === 'no-reply') throw new Error('AppleEvent timed out');
    if (mode === 'killed') process.exit(9);
    return mode === 'half' ? `${COPY}/L0/001\tCould not set the date` : `${COPY}/L0/001`;
  }
  throw new Error('Tests may not run this script');
}) as typeof childProcess.execFileSync;
syncBuiltinESMExports();
