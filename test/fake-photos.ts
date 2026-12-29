/**
 * Preloaded into the real command by `posted.test.ts`, so a whole pack can run without Photos.
 * An export writes a plain JPEG. Any other program is refused.
 *
 * `FAIL_SWAP=<folder>:<n>` makes the nth rename of or onto that folder fail.
 */

import childProcess from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import sharp from 'sharp';

const jpeg = await sharp({ create: { width: 60, height: 40, channels: 3, background: '#486' } }).jpeg().toBuffer();
childProcess.execFileSync = ((program: string, args: string[]) => {
  if (program !== '/usr/bin/osascript' || !args.some((a) => a.includes('export {p}'))) throw new Error(`Tests may not run ${program}`);
  fs.writeFileSync(join(args.at(-1)!, 'photo.jpeg'), jpeg);
  return '';
}) as typeof childProcess.execFileSync;

const [folder, nth] = (process.env['FAIL_SWAP'] ?? '').split(':');
const { renameSync } = fs;
let renames = 0;
fs.renameSync = (from, to) => {
  if (from === folder || to === folder) {
    renames += 1;
    if (renames === Number(nth)) throw new Error('Swap stopped');
  }
  renameSync(from, to);
};
syncBuiltinESMExports();
