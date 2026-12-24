/**
 * Small edits to the JSON files of VS Code (settings.json, launch.json).
 * These files may hold comments and trailing commas. An edit changes only the
 * value asked for and keeps everything else, comments included.
 */

interface Node {
  start: number;
  end: number;
  value: unknown;
  /** Members of an object. */
  members?: Map<string, Node>;
  /** Items of an array. */
  items?: Node[];
}

class JsoncReader {
  private pos = 0;
  constructor(private readonly text: string) {}

  read(): Node {
    if (this.text.charCodeAt(0) === 0xfeff) this.pos = 1;
    const node = this.value();
    this.skip();
    if (this.pos < this.text.length) this.fail();
    return node;
  }

  private fail(): never {
    throw new Error(`Not valid JSON at line ${this.text.slice(0, this.pos).split('\n').length}`);
  }

  private skip(): void {
    const re = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)+/y;
    re.lastIndex = this.pos;
    if (re.test(this.text)) this.pos = re.lastIndex;
  }

  private value(): Node {
    this.skip();
    const start = this.pos;
    const open = this.text[start];
    if (open === '{' || open === '[') {
      this.pos++;
      const members = new Map<string, Node>();
      const items: Node[] = [];
      const close = open === '{' ? '}' : ']';
      for (;;) {
        this.skip();
        if (this.text[this.pos] === close) break;
        if (open === '{') {
          const key = this.value().value;
          this.skip();
          if (typeof key !== 'string' || this.text[this.pos++] !== ':') this.fail();
          members.set(key as string, this.value());
        } else {
          items.push(this.value());
        }
        this.skip();
        if (this.text[this.pos] === ',') this.pos++;
        else if (this.text[this.pos] !== close) this.fail();
      }
      this.pos++;
      return open === '{'
        ? { start, end: this.pos, value: Object.fromEntries([...members].map(([k, n]) => [k, n.value])), members }
        : { start, end: this.pos, value: items.map(n => n.value), items };
    }
    const re = /"(?:[^"\\\n]|\\.)*"|-?\d[\d.eE+-]*|true|false|null/y;
    re.lastIndex = start;
    const m = re.exec(this.text);
    if (!m) this.fail();
    this.pos = re.lastIndex;
    try {
      return { start, end: this.pos, value: JSON.parse(m![0]) };
    } catch {
      return this.fail();
    }
  }
}

/** Parse JSON with comments and trailing commas. Throws when it is not valid. */
export function parseJsonc(text: string): unknown {
  return new JsoncReader(text).read().value;
}

function format(text: string, at: number, value: unknown): string {
  const indent = text.slice(text.lastIndexOf('\n', at - 1) + 1, at).match(/^[ \t]*/)![0];
  const unit = /^\t/m.test(text) ? '\t' : text.match(/\n( +)\S/)?.[1] ?? '  ';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  return JSON.stringify(value, null, unit).replace(/\n/g, eol + indent);
}

/** Put values at the end of an object (`"key": value`) or an array. */
function append(text: string, container: Node, last: Node | undefined, entries: [string | undefined, unknown][]): string {
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lineIndent = (at: number) => text.slice(text.lastIndexOf('\n', at - 1) + 1, at).match(/^[ \t]*/)![0];
  const unit = /^\t/m.test(text) ? '\t' : text.match(/\n( +)\S/)?.[1] ?? '  ';
  const outer = lineIndent(container.start);
  const inner = outer + unit;
  const added = entries.map(([key, value]) =>
    inner + (key === undefined ? '' : `${JSON.stringify(key)}: `) + JSON.stringify(value, null, unit).replace(/\n/g, eol + inner)).join(`,${eol}`);
  if (!last) {
    const inside = text.slice(container.start + 1, container.end - 1).trimEnd();
    return `${text.slice(0, container.start + 1)}${inside}${eol}${added}${eol}${outer}${text.slice(container.end - 1)}`;
  }
  // Keep a comment that stands after the last entry where it is.
  let tail = text.slice(last.end, container.end - 1).trimEnd();
  const hasComma = tail.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, '').includes(',');
  if (!hasComma) tail = `,${tail}`;
  return `${text.slice(0, last.end)}${tail}${eol}${added}${eol}${outer}${text.slice(container.end - 1)}`;
}

/** Set a value of an object, at a path of keys and array positions. The parent has to exist. */
export function setJsonc(text: string, path: (string | number)[], value: unknown): string {
  const source = text.trim() === '' ? '{}' : text;
  let node = new JsoncReader(source).read();
  for (const [i, step] of path.entries()) {
    const next = typeof step === 'number' ? node.items?.[step] : node.members?.get(step);
    if (next) { node = next; continue; }
    if (i !== path.length - 1 || typeof step !== 'string' || !node.members) throw new Error(`Cannot set ${path.join('.')}`);
    return append(source, node, [...node.members.values()].pop(), [[step, value]]);
  }
  return source.slice(0, node.start) + format(source, node.start, value) + source.slice(node.end);
}

/** Add items to an array of the root object; the array is made when it is missing. */
export function addJsoncItems(text: string, key: string, items: unknown[]): string {
  const source = text.trim() === '' ? '{}' : text;
  const array = new JsoncReader(source).read().members?.get(key);
  if (!array) return setJsonc(source, [key], items);
  if (!array.items) throw new Error(`"${key}" is not a list`);
  return append(source, array, array.items[array.items.length - 1], items.map(v => [undefined, v]));
}
