import { describe, it, expect } from 'vitest';
import { sectionAtLine, describeFollow, type IndexedSectionInfo } from './sectionFocus';

const s = (over: Partial<IndexedSectionInfo>): IndexedSectionInfo => ({
  id: null, kind: 'section', number: '', title: '', file: 'a.ptx', line: 1, parentId: null, state: 'stale', ...over,
});

const sections = [
  s({ id: 'ch', kind: 'chapter', number: '1', title: 'One', line: 1 }),
  s({ id: 'sec-a', number: '1.1', title: 'A', line: 10, parentId: 'ch' }),
  s({ id: null, number: '1.1.1', title: 'No id', line: 20, parentId: 'sec-a', kind: 'subsection' }),
  s({ id: 'sec-b', number: '1.2', title: 'B', line: 40, parentId: 'ch' }),
  s({ id: 'other', file: 'b.ptx', line: 1 }),
];

describe('sectionAtLine', () => {
  it('picks the innermost section above the cursor', () => {
    expect(sectionAtLine(sections, 'a.ptx', 12)?.id).toBe('sec-a');
    expect(sectionAtLine(sections, 'a.ptx', 45)?.id).toBe('sec-b');
  });

  it('uses the enclosing section when the innermost has no id', () => {
    expect(sectionAtLine(sections, 'a.ptx', 25)?.id).toBe('sec-a');
  });

  it('only considers the file being edited', () => {
    expect(sectionAtLine(sections, 'b.ptx', 5)?.id).toBe('other');
    expect(sectionAtLine(sections, 'c.ptx', 5)).toBeNull();
  });

  it('is null above the first section', () => {
    expect(sectionAtLine([s({ id: 'x', line: 10 })], 'a.ptx', 3)).toBeNull();
  });

  it('tolerates a leading slash on the path', () => {
    expect(sectionAtLine(sections, '/a.ptx', 12)?.id).toBe('sec-a');
  });
});

describe('describeFollow', () => {
  it('describes each state in plain words', () => {
    expect(describeFollow(false, 'idle', null, false)).toBe('Off');
    expect(describeFollow(true, 'section', sections[1], false)).toBe('Building 1.1 A…');
    expect(describeFollow(true, 'book', null, false)).toBe('Building the whole book…');
    expect(describeFollow(true, 'idle', null, true)).toBe('Book up to date');
  });
});
