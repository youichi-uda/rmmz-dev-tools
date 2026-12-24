import { describe, it, expect } from 'vitest';
import { addJsoncItems, parseJsonc, setJsonc } from '../util/jsonc';

const SETTINGS = '{\n    // my font\n    "editor.fontSize": 14, // big\n    /* "off": 1, */\n    "a": ["http://x//y", "z,"],\n}\n';

describe('jsonc', () => {
  it('reads comments and trailing commas', () => {
    expect(parseJsonc(SETTINGS)).toEqual({ 'editor.fontSize': 14, a: ['http://x//y', 'z,'] });
    expect(() => parseJsonc('{ "a": }')).toThrow();
    expect(() => parseJsonc('{ "a": 1 } x')).toThrow();
    expect(() => parseJsonc('{ "a": 1 "b": 2 }')).toThrow();
  });

  it('adds a value and keeps every other character', () => {
    expect(setJsonc(SETTINGS, ['b'], [1])).toBe(SETTINGS.replace('"z,"],\n}', '"z,"],\n    "b": [\n        1\n    ]\n}'));
    expect(setJsonc('{"a": 1}', ['b'], 2)).toBe('{"a": 1,\n  "b": 2\n}');
    expect(setJsonc('{\n  "a": 1 // one\n}', ['b'], 2)).toBe('{\n  "a": 1, // one\n  "b": 2\n}');
    expect(setJsonc('{\r\n\t"a": 1\r\n}\r\n', ['b'], [2])).toBe('{\r\n\t"a": 1,\r\n\t"b": [\r\n\t\t2\r\n\t]\r\n}\r\n');
    expect(setJsonc('{\n  // nothing yet\n}', ['b'], 2)).toBe('{\n  // nothing yet\n  "b": 2\n}');
    expect(setJsonc('', ['b'], 2)).toBe('{\n  "b": 2\n}');
  });

  it('replaces only the value at a path', () => {
    const launch = '{\n  // mine\n  "configurations": [\n    { "name": "A", "exe": "old" }, // keep\n    { "name": "B" }\n  ]\n}';
    expect(setJsonc(launch, ['configurations', 0, 'exe'], 'new')).toBe(launch.replace('old', 'new'));
  });

  it('adds items to a list', () => {
    const launch = '{\n  // mine\n  "configurations": [\n    { "name": "A" } // keep\n  ]\n}';
    const out = addJsoncItems(launch, 'configurations', [{ name: 'B' }]);
    expect(out).toBe('{\n  // mine\n  "configurations": [\n    { "name": "A" }, // keep\n    {\n      "name": "B"\n    }\n  ]\n}');
    expect(parseJsonc(addJsoncItems('{ "version": "0.2.0", }', 'configurations', [{ name: 'B' }]))).toEqual({ version: '0.2.0', configurations: [{ name: 'B' }] });
    expect(parseJsonc(addJsoncItems('{"configurations":[]}', 'configurations', [1, 2]))).toEqual({ configurations: [1, 2] });
  });
});
