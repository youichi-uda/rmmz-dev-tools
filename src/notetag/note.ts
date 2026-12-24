/**
 * Finds the tags in a note and changes them in place. Everything that is not
 * changed (plain text, other tags, spaces, order) stays exactly as it is.
 */

export type TagKind = 'simple' | 'keyvalue' | 'block';

export interface NoteTag {
  kind: TagKind;
  name: string;
  value: string;
  /** Range of the whole tag in the note. */
  start: number;
  end: number;
  /** Range of the value in the note. */
  valueStart: number;
  valueEnd: number;
}

/** What the editor sends for one tag: its new value, or `removed`. */
export interface TagChange {
  idx: number;
  value?: string;
  removed?: boolean;
}

export function findTags(note: string): NoteTag[] {
  const tags: NoteTag[] = [];
  // <Name>, <Name: value> on one line. Names can hold spaces and any letters.
  const open = /<([^<>:/\r\n][^<>:\r\n]*)(?::([^>\r\n]*))?>/g;
  let match: RegExpExecArray | null;
  while ((match = open.exec(note)) !== null) {
    const [whole, name, value] = match;
    const start = match.index;
    const after = start + whole.length;
    if (value !== undefined) {
      const valueStart = start + 1 + name.length + 1;
      tags.push({ kind: 'keyvalue', name, value, start, end: after, valueStart, valueEnd: valueStart + value.length });
      continue;
    }
    const closing = `</${name}>`;
    const close = note.indexOf(closing, after);
    const lineBreak = note.slice(after).match(/^[^\S\r\n]*\r?\n/);
    if (close >= 0 && lineBreak) {
      const valueStart = after + lineBreak[0].length;
      let valueEnd = close;
      const lastBreak = note.slice(0, close).match(/\r?\n[^\S\r\n]*$/);
      if (lastBreak) valueEnd = Math.max(valueStart, close - lastBreak[0].length);
      tags.push({ kind: 'block', name, value: note.slice(valueStart, valueEnd), start, end: close + closing.length, valueStart, valueEnd });
      open.lastIndex = close + closing.length;
      continue;
    }
    tags.push({ kind: 'simple', name, value: '', start, end: after, valueStart: after, valueEnd: after });
  }
  return tags;
}

/** Apply changes to the tags of `note`; `idx` is the position in findTags(note). */
export function changeTags(note: string, changes: TagChange[]): string {
  const tags = findTags(note);
  let out = note;
  for (const change of [...changes].sort((a, b) => b.idx - a.idx)) {
    const tag = tags[change.idx];
    if (!tag) continue;
    if (change.removed) {
      let { start, end } = tag;
      // A tag alone on its line takes the line with it.
      const before = out.slice(0, start).match(/(^|\n)[^\S\n]*$/);
      const after = out.slice(end).match(/^[^\S\n]*(\n|$)/);
      if (before && after) {
        start -= before[0].length - before[1].length;
        end += after[0].length;
        if (after[1] === '' && before[1]) start -= before[1].length;
      }
      out = out.slice(0, start) + out.slice(end);
    } else if (change.value !== undefined && tag.kind !== 'simple') {
      const same = change.value.replace(/\r\n/g, '\n') === tag.value.replace(/\r\n/g, '\n');
      if (!same) out = out.slice(0, tag.valueStart) + change.value + out.slice(tag.valueEnd);
    }
  }
  return out;
}

/** Put a new tag at the end of the note. */
export function addTag(note: string, kind: TagKind, name: string): string {
  const tag = kind === 'simple' ? `<${name}>` : kind === 'keyvalue' ? `<${name}:>` : `<${name}>\n\n</${name}>`;
  return note === '' || note.endsWith('\n') ? note + tag : `${note}\n${tag}`;
}
