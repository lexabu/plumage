/**
 * Reads the identifications a person or model writes after looking at the
 * sheets. One line names one bird:
 *
 *   frames | species | sex | confidence | note
 *
 *   #5 | Ruby-crowned Kinglet | unknown | high | Broken white eye ring
 *   DSC00010..DSC00014, DSC00020 | Northern Cardinal | female | high | Red bill
 *   DSC00031 | Red-vented Bulbul (Pycnonotus cafer) | unknown | high | Red vent
 *
 * `#5` is a whole encounter and `A..B` every frame from A to B. A species on
 * the day's checklist needs only its common name. Any other needs its
 * scientific name too, so a typo cannot pass as a new species. A frame no line
 * names is left untagged.
 */

import type { Confidence, Sex } from '../db/types.ts';
import type { Identification } from './apply.ts';
import type { DayManifest } from './prepare.ts';

const SEXES: readonly Sex[] = ['male', 'female', 'mixed', 'unknown'];
const CONFIDENCES: readonly Confidence[] = ['high', 'medium', 'low'];
const WITH_SCIENTIFIC = /^(.+?)\s*\(([^)]+)\)$/;

/** `DSC00010.JPG` and `dsc00010` name the same frame. */
export function frameName(filename: string): string {
  return filename.replace(/\.[^.]+$/, '').toUpperCase();
}

function oneOf<T extends string>(allowed: readonly T[], value: string, what: string): T {
  const match = allowed.find((a) => a === value.toLowerCase());
  if (!match) throw new Error(`${what} must be ${allowed.join(', ')} (got "${value}")`);
  return match;
}

export function parseIdentifications(
  text: string,
  manifest: DayManifest,
): { identifications: Identification[]; untagged: string[] } {
  const frames = manifest.clusters.flatMap((c) =>
    c.frames.map((f) => ({ cluster: c.index, uuid: f.uuid, name: frameName(f.originalFilename ?? f.uuid) })),
  );
  const position = (name: string): number => {
    const wanted = frameName(name);
    const at = frames.findIndex((f) => f.name === wanted);
    if (at < 0) throw new Error(`no frame ${name} on ${manifest.date}`);
    if (frames.findLastIndex((f) => f.name === wanted) !== at) {
      throw new Error(`two frames are named ${name}; use the encounter number`);
    }
    return at;
  };
  const select = (token: string) => {
    if (token.startsWith('#')) {
      const found = frames.filter((f) => f.cluster === Number(token.slice(1)));
      if (found.length === 0) throw new Error(`no encounter ${token}`);
      return found;
    }
    const [from, to = from] = token.split('..').map((s) => s.trim()) as [string, string?];
    const [first, last] = [position(from), position(to)];
    if (last < first) throw new Error(`${token} runs backwards`);
    return frames.slice(first, last + 1);
  };

  const tagged = new Set<string>();
  const identifications: Identification[] = [];
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('//')) continue;
    try {
      const fields = line.split('|').map((s) => s.trim());
      if (fields.length !== 5) throw new Error('expected: frames | species | sex | confidence | note');
      const [frameList, species, sexText, confidenceText, note] = fields as [string, string, string, string, string];

      const candidate = manifest.candidates.find((c) => c.commonName.toLowerCase() === species.toLowerCase());
      const named = candidate ? null : WITH_SCIENTIFIC.exec(species);
      if (!candidate && !named) {
        throw new Error(`"${species}" is not on the checklist; write it as "Name (Scientific name)" if it is right`);
      }
      const sex = oneOf(SEXES, sexText, 'sex');
      const confidence = oneOf(CONFIDENCES, confidenceText, 'confidence');

      const selected = frameList.split(',').flatMap((t) => select(t.trim()));
      for (const frame of selected) {
        if (tagged.has(frame.uuid)) throw new Error(`${frame.name} is already named by an earlier line`);
        tagged.add(frame.uuid);
      }
      for (const cluster of new Set(selected.map((f) => f.cluster))) {
        identifications.push({
          cluster,
          uuids: selected.filter((f) => f.cluster === cluster).map((f) => f.uuid),
          commonName: candidate?.commonName ?? named![1]!,
          scientificName: candidate?.scientificName ?? named![2]!,
          sex,
          qualifierRaw: sex === 'unknown' ? null : sex[0]!.toUpperCase() + sex.slice(1),
          confidence,
          onChecklist: manifest.ungrounded ? null : candidate !== undefined,
          notes: note ? [note] : [],
        });
      }
    } catch (error) {
      throw new Error(`line ${i + 1}: ${(error as Error).message}`);
    }
  }
  return { identifications, untagged: frames.filter((f) => !tagged.has(f.uuid)).map((f) => f.name) };
}
