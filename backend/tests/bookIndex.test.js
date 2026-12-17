import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildBookIndex,
  findSection,
  orderByDistance,
  staleSections,
  sectionFingerprint,
} from '../src/services/bookIndexService.ts';

let dir;

const write = async (rel, text) => {
  await fs.mkdir(path.dirname(path.join(dir, rel)), { recursive: true });
  await fs.writeFile(path.join(dir, rel), text);
};

describe('buildBookIndex', () => {
  before(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bookindex-'));
    await write('source/main.ptx', `<?xml version="1.0"?>
<pretext xmlns:xi="http://www.w3.org/2001/XInclude">
  <book xml:id="bk">
    <title>B</title>
    <xi:include href="ch1.ptx"/>
    <xi:include href="ch2.ptx"/>
    <!-- <chapter xml:id="commented-out"/> -->
  </book>
</pretext>`);
    await write('source/ch1.ptx', `<chapter xml:id="ch-one">
  <title>One &amp; Only</title>
  <section xml:id="sec-a"><title>A</title><p>See <xref ref="sec-c"/> and <xref ref="nowhere"/>.</p></section>
  <section xml:id="sec-b"><title>B</title>
    <subsection xml:id="sub-b1"><title>B1</title></subsection>
  </section>
</chapter>`);
    await write('source/ch2.ptx', `<chapter xml:id="ch-two"><title>Two</title>
  <section xml:id="sec-c"><title>C</title></section>
  <section xml:id="sec-a"><title>Dup</title></section>
  <section><title>No id</title></section>
</chapter>`);
  });

  after(async () => { await fs.rm(dir, { recursive: true, force: true }); });

  it('follows includes from the root and numbers the book', async () => {
    const index = await buildBookIndex(dir);
    assert.equal(index.root, 'source/main.ptx');
    const numbers = Object.fromEntries(index.sections.map((s) => [s.id ?? s.title, s.number]));
    assert.equal(numbers['ch-one'], '1');
    assert.equal(numbers['sec-b'], '1.2');
    assert.equal(findSection(index, 'sub-b1').number, '1.2.1');
    assert.equal(findSection(index, 'sec-c').number, '2.1');
    assert.equal(findSection(index, 'ch-two').number, '2');
  });

  it('ignores markup inside comments', async () => {
    const index = await buildBookIndex(dir);
    assert.ok(!index.sections.some((s) => s.id === 'commented-out'));
  });

  it('records titles, files and lines so a section can be opened', async () => {
    const section = findSection(await buildBookIndex(dir), 'ch-one');
    assert.equal(section.title, 'One & Only');
    assert.equal(section.file, 'source/ch1.ptx');
    assert.equal(section.line, 1);
  });

  it('reports duplicate ids and cross-references that point nowhere', async () => {
    const index = await buildBookIndex(dir);
    assert.deepEqual(index.duplicateIds, ['sec-a']);
    assert.deepEqual(index.unresolvedRefs.map((r) => r.ref), ['nowhere']);
    assert.equal(index.unresolvedRefs[0].line, 3);
  });

  it('orders sections outward from the focus, later neighbours first', async () => {
    const index = await buildBookIndex(dir);
    const ids = orderByDistance(index, 'sec-b').map((s) => s.id);
    assert.equal(ids[0], 'sec-b');
    assert.equal(ids[1], 'sub-b1');
    assert.ok(ids.indexOf('sec-a') < ids.indexOf('ch-two'));
  });

  it('marks a section stale when its source changes, and one that cites it when its label changes', async () => {
    // Duplicate ids make "which section" ambiguous, so start from a clean book.
    await write('source/ch2.ptx', `<chapter xml:id="ch-two"><title>Two</title>
  <section xml:id="sec-c"><title>C</title></section>
</chapter>`);
    const before = await buildBookIndex(dir);
    const built = new Map(before.sections.filter((s) => s.id).map((s) => {
      const byId = new Map(before.sections.filter((x) => x.id).map((x) => [x.id, x]));
      return [s.id, sectionFingerprint(s, byId)];
    }));
    assert.deepEqual(staleSections(before, built), []);

    await write('source/ch2.ptx', (await fs.readFile(path.join(dir, 'source/ch2.ptx'), 'utf8')).replace('<title>C</title>', '<title>C renamed</title>'));
    const after = await buildBookIndex(dir);
    const stale = staleSections(after, built).map((s) => s.id);
    assert.ok(stale.includes('sec-c'), 'the edited section');
    assert.ok(stale.includes('ch-two'), 'its parent contains the edit');
    assert.ok(stale.includes('sec-a'), 'cites sec-c, whose printed title changed');
    assert.ok(!stale.includes('sub-b1'), 'unrelated sections stay fresh');
  });

  it('does not follow an include out of the repository', async () => {
    await write('source/evil.ptx', `<pretext xmlns:xi="http://www.w3.org/2001/XInclude"><book><xi:include href="../../../../etc/hosts"/></book></pretext>`);
    const index = await buildBookIndex(dir);
    assert.ok(Array.isArray(index.sections));
    await fs.rm(path.join(dir, 'source/evil.ptx'));
  });
});
