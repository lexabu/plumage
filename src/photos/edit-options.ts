/** The command-line form of an edit, shared by `edit` and `review edit`. */

import { ADJUSTMENTS, type Adjustment, type Edit } from './edit.ts';

const names = Object.keys(ADJUSTMENTS) as Adjustment[];

export const EDIT_OPTIONS = {
  ...(Object.fromEntries(names.map((name) => [name, { type: 'string' }])) as Record<Adjustment, { type: 'string' }>),
  aspect: { type: 'string' },
} as const;

/** A blank is not a zero. */
const number = (text: string): number => (text.trim() === '' ? NaN : Number(text));

/** Reads `x,y,width` and the adjustment flags. */
export function parseEdit(crop: string | undefined, values: Partial<Record<Adjustment | 'aspect', string>>): Edit {
  const [x, y, width, ...rest] = (crop ?? '').split(',').map(number);
  if (x === undefined || y === undefined || width === undefined || rest.length > 0) throw new Error('The crop looks like 0.5,0.4,0.3: its centre, then its width');
  const edit: Edit = { x, y, width, tone: ADJUSTMENTS.tone.usual };
  for (const name of names) {
    const value = values[name];
    if (value !== undefined) edit[name] = number(value);
  }
  if (values.aspect !== undefined) {
    const [w, h] = values.aspect.split(':').map(Number);
    if (!(w! > 0 && h! > 0)) throw new Error('--aspect looks like 4:5');
    edit.aspect = w! / h!;
  }
  return edit;
}
