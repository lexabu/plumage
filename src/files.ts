import { existsSync, mkdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

/** Replaces a file in one step, so a crash or full disk leaves the old one whole. */
export function replaceFile(path: string, contents: string): void {
  mkdirSync(dirname(path), { recursive: true });
  // Follow a symlink, so the link survives and its target is what changes.
  const target = existsSync(path) ? realpathSync(path) : path;
  const mode = existsSync(target) ? statSync(target).mode : 0o644;
  const temporary = `${target}.${process.pid}.tmp`;
  writeFileSync(temporary, contents, { encoding: 'utf8', mode });
  renameSync(temporary, target);
}
