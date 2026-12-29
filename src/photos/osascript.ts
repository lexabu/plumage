import { execFileSync } from 'node:child_process';

/** Runs an AppleScript and returns what it printed. A failure carries the script's own message. */
export function osascript(script: string, args: string[], timeout: number): string {
  try {
    return execFileSync('/usr/bin/osascript', ['-e', script, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout });
  } catch (error) {
    throw new Error((error as { stderr?: string }).stderr?.trim() || (error as Error).message, { cause: error });
  }
}
