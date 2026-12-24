import { describe, it, expect } from 'vitest';
import { addTag, changeTags, findTags } from '../notetag/note';

const NOTE = 'Bought in the first town.\n<Fire>\n<Passive State: 5>\n<Custom Slip Damage>\n  const a = b > 0 && c < 2;\n    value = a;\n</Custom Slip Damage>\n<属性:火>  <Cost:3>\nTODO: price < 100?\n';

describe('note tags', () => {
  it('finds tags with spaces, other letters and blocks', () => {
    expect(findTags(NOTE).map(t => [t.kind, t.name, t.value])).toEqual([
      ['simple', 'Fire', ''],
      ['keyvalue', 'Passive State', ' 5'],
      ['block', 'Custom Slip Damage', '  const a = b > 0 && c < 2;\n    value = a;'],
      ['keyvalue', '属性', '火'],
      ['keyvalue', 'Cost', '3'],
    ]);
  });

  it('gives the same note when every value is sent back unchanged', () => {
    const back = findTags(NOTE).map((t, idx) => ({ idx, value: t.value }));
    expect(changeTags(NOTE, back)).toBe(NOTE);
    const crlf = NOTE.replace(/\n/g, '\r\n');
    // The text box of the editor gives \n
    expect(changeTags(crlf, findTags(crlf).map((t, idx) => ({ idx, value: t.value.replace(/\r\n/g, '\n') })))).toBe(crlf);
  });

  it('changes and removes only what is asked', () => {
    expect(changeTags(NOTE, [{ idx: 4, value: '10' }, { idx: 0, removed: true }]))
      .toBe(NOTE.replace('<Cost:3>', '<Cost:10>').replace('<Fire>\n', ''));
    expect(changeTags(NOTE, [{ idx: 3, removed: true }])).toBe(NOTE.replace('<属性:火>', ''));
    expect(changeTags('a\n<x>', [{ idx: 0, removed: true }])).toBe('a');
    expect(changeTags('<x>', [{ idx: 0, removed: true }])).toBe('');
  });

  it('adds a tag at the end', () => {
    expect(addTag('text', 'keyvalue', 'a')).toBe('text\n<a:>');
    expect(findTags(addTag('', 'block', 'a'))).toMatchObject([{ kind: 'block', name: 'a', value: '' }]);
    const block = addTag('', 'block', 'a');
    expect(changeTags(block, [{ idx: 0, value: 'x\ny' }])).toBe('<a>\nx\ny\n</a>');
  });
});
