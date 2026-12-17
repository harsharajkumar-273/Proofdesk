import { describe, it, expect } from 'vitest';
import { explainXmlError } from './xmlErrorExplainer';

describe('explainXmlError', () => {
  it('names the element that was left open and fixes it by closing it', () => {
    const xml = '<section>\n<p>Hello\n</section>';
    const result = explainXmlError('XML Parse Error: mismatched tag: line 3, column 2', xml);
    expect(result.title).toContain('<p> was never closed');
    expect(result.advice).toContain('line 2');
    expect(result.fix?.apply(xml)).toBe('<section>\n<p>Hello\n</p></section>');
  });

  it('fixes a wrongly named closing tag', () => {
    const xml = '<section><p>Hi</q></section>';
    const result = explainXmlError('mismatched tag: line 1, column 18', xml);
    expect(result.fix?.apply(xml)).toBe('<section><p>Hi</p></section>');
  });

  it('closes every element still open when the document ends early', () => {
    const xml = '<pretext>\n<article>\n<p>Hi</p>\n';
    const result = explainXmlError('no element found: line 4, column 0', xml);
    expect(result.fix?.apply(xml)).toContain('</article></pretext>');
    expect(result.advice).toContain('line 2');
  });

  it('escapes bare ampersands but leaves valid entities alone', () => {
    const xml = '<p>Q&A and &lt;b&gt; and &#160; and AT&T</p>';
    const result = explainXmlError('not well-formed (invalid token): line 1, column 5', xml);
    expect(result.title).toMatch(/bare "&"/);
    expect(result.fix?.apply(xml)).toBe('<p>Q&amp;A and &lt;b&gt; and &#160; and AT&amp;T</p>');
  });

  it('rewrites HTML character names XML does not define', () => {
    const xml = '<p>a&nbsp;b &mdash; c</p>';
    const result = explainXmlError('undefined entity: line 1, column 5', xml);
    expect(result.fix?.apply(xml)).toBe('<p>a&#160;b &#8212; c</p>');
  });

  it('ignores tags inside comments and CDATA when finding the mismatch', () => {
    const xml = '<a><!-- <b> --><c></a>';
    const result = explainXmlError('mismatched tag: line 1, column 20', xml);
    expect(result.fix?.apply(xml)).toBe('<a><!-- <b> --><c></c></a>');
  });

  it('falls back to the parser text with the line number when it cannot do better', () => {
    const result = explainXmlError('something odd: line 7, column 1', '<a/>');
    expect(result.line).toBe(7);
    expect(result.fix).toBeUndefined();
  });
});
