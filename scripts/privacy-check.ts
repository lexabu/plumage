#!/usr/bin/env node
/**
 * Fails if anything personally identifying appears in git-tracked files.
 *
 * The check cannot hardcode the values it looks for — a list of your real
 * location names sitting in a public repo would be the exact leak it exists to
 * prevent. Instead it derives the sensitive terms from your gitignored local
 * data (the sighting database, .env, the config directory) and greps the
 * tracked tree for them. Contributors without that local data still get the
 * static pattern checks.
 *
 * Run: npm run privacy-check
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';

import { loadConfig } from '../src/config/config.ts';
import { readWalks } from '../src/ebird/walks.ts';

interface Finding {
  file: string;
  line: number;
  rule: string;
  excerpt: string;
}

/** Patterns that are identifying regardless of whose machine this runs on. */
/**
 * Usernames that are obviously stand-ins in documentation. A real home path is
 * identifying; `/Users/you/` in an example is the thing we want people writing
 * instead.
 */
const PLACEHOLDER_USERS = 'you|your-?name|username|user|me|example|someone';

const STATIC_RULES: { name: string; pattern: RegExp }[] = [
  {
    name: 'home directory path',
    pattern: new RegExp(`/Users/(?!(?:${PLACEHOLDER_USERS})/)[a-z0-9._-]+/`, 'i'),
  },
  // All-zero ids are the documentation placeholder. Any other digits are
  // treated as a real id, because a real one names where its owner was on a
  // given date.
  { name: 'eBird submission id', pattern: /\bS(?!0+\b)\d{8,}\b/ },
  { name: 'eBird location id', pattern: /\bL(?!0+\b)\d{5,}\b/ },
  { name: 'Anthropic API key', pattern: /sk-ant-[A-Za-z0-9_-]{10,}/ },
  { name: 'GitHub token', pattern: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/ },
  { name: 'bare coordinate pair', pattern: /-?\d{1,3}\.\d{4,},\s*-?\d{1,3}\.\d{4,}/ },
];

/** Files whose whole purpose is to describe these patterns. */
const EXEMPT = new Set(['scripts/privacy-check.ts']);

function trackedFiles(): string[] {
  return execFileSync('git', ['ls-files'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
}

/**
 * Collects terms to search for from local, gitignored sources. Absent sources
 * are skipped silently — a fresh clone has none of them.
 */
function personalTerms(): Map<string, string> {
  const terms = new Map<string, string>();
  const add = (term: string, rule: string): void => {
    const trimmed = term.trim();
    // Short strings produce noise; "Mesa" or "Male" would match everywhere.
    if (trimmed.length >= 8) terms.set(trimmed.toLowerCase(), rule);
  };

  add(userInfo().username, 'local username');
  add(homedir(), 'home directory');

  const { databasePath: dbPath, walksPath } = loadConfig();
  if (existsSync(walksPath)) {
    for (const { album } of readWalks(readFileSync(walksPath, 'utf8'))) {
      if (album) add(album, 'album from your walks');
    }
  }

  if (existsSync(dbPath)) {
    try {
      const db = JSON.parse(readFileSync(dbPath, 'utf8')) as {
        locations?: { name?: string }[];
      };
      for (const location of db.locations ?? []) {
        if (location.name) add(location.name, 'location from your database');
      }
    } catch {
      // A malformed database is not this script's problem to report.
    }
  }

  for (const key of ['EBIRD_DISPLAY_NAME', 'PLUMAGE_ALBUM']) {
    const value = process.env[key];
    if (value) add(value, `${key} value`);
  }

  return terms;
}

function main(): void {
  const findings: Finding[] = [];
  const terms = personalTerms();

  for (const file of trackedFiles()) {
    if (EXEMPT.has(file)) continue;

    let contents: string;
    try {
      contents = readFileSync(file, 'utf8');
    } catch {
      continue; // binary or unreadable
    }

    contents.split('\n').forEach((text, index) => {
      const record = (rule: string): void => {
        findings.push({
          file,
          line: index + 1,
          rule,
          excerpt: text.trim().slice(0, 100),
        });
      };

      for (const { name, pattern } of STATIC_RULES) {
        if (pattern.test(text)) record(name);
      }

      const lowered = text.toLowerCase();
      for (const [term, rule] of terms) {
        if (lowered.includes(term)) record(rule);
      }
    });
  }

  if (findings.length === 0) {
    const scope =
      terms.size > 0
        ? `${STATIC_RULES.length} static rules + ${terms.size} local terms`
        : `${STATIC_RULES.length} static rules (no local data found to check against)`;
    console.log(`privacy-check: clean — ${scope}`);
    return;
  }

  console.error(`privacy-check: ${findings.length} finding(s)\n`);
  for (const finding of findings) {
    console.error(`  ${finding.file}:${finding.line}  [${finding.rule}]`);
    console.error(`    ${finding.excerpt}`);
  }
  console.error('\nMove these values into .env or your config directory.');
  process.exitCode = 1;
}

main();
