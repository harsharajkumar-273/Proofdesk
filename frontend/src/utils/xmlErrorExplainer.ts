/**
 * Turns the XML parser's terse message into something an author can act on, and
 * where the mistake is mechanical, a fix that can be applied in one click.
 *
 * PreTeXt is XML, and most authors arrive from word processors. "mismatched tag:
 * line 5, column 12" says nothing to them; "the <p> opened on line 3 is never
 * closed" does.
 */

export interface XmlErrorFix {
  /** Button text, e.g. "Close <p> before </section>". */
  label: string;
  /** Returns the repaired document. Pure: never mutates its input. */
  apply: (xml: string) => string;
}

export interface XmlErrorExplanation {
  title: string;
  advice: string;
  /** 1-based line the parser blamed, when the message named one. */
  line?: number;
  fix?: XmlErrorFix;
}

interface TagEvent {
  kind: 'open' | 'close';
  name: string;
  /** Offset of the `<` in the source. */
  start: number;
  /** Offset just past the `>`. */
  end: number;
  line: number;
}

const SKIPPED = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>/gi;
const TAG = /<(\/?)([A-Za-z_][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;

const lineAt = (xml: string, offset: number): number => {
  let line = 1;
  for (let i = 0; i < offset; i += 1) if (xml.charCodeAt(i) === 10) line += 1;
  return line;
};

/** Blanks comments, CDATA and processing instructions, keeping offsets stable. */
const maskNonMarkup = (xml: string): string =>
  xml.replace(SKIPPED, (match) => match.replace(/[^\n]/g, ' '));

const scanTags = (xml: string): TagEvent[] => {
  const masked = maskNonMarkup(xml);
  const events: TagEvent[] = [];
  TAG.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = TAG.exec(masked)) !== null) {
    const [whole, slash, name, , selfClose] = match;
    if (selfClose) continue;
    events.push({
      kind: slash ? 'close' : 'open',
      name,
      start: match.index,
      end: match.index + whole.length,
      line: lineAt(xml, match.index),
    });
  }
  return events;
};

interface Mismatch {
  closing: TagEvent;
  /** The element that was open when the wrong closing tag arrived. */
  expected: TagEvent;
  /** True when the closing tag matches an element further out: inner ones were left open. */
  closesOuter: boolean;
}

/** First place the nesting breaks, or the elements still open at the end. */
const analyseNesting = (xml: string): { mismatch?: Mismatch; unclosed: TagEvent[] } => {
  const stack: TagEvent[] = [];
  for (const event of scanTags(xml)) {
    if (event.kind === 'open') {
      stack.push(event);
      continue;
    }
    const top = stack[stack.length - 1];
    if (top && top.name === event.name) {
      stack.pop();
      continue;
    }
    if (!top) return { unclosed: [], mismatch: undefined };
    const closesOuter = stack.some((open) => open.name === event.name);
    return { mismatch: { closing: event, expected: top, closesOuter }, unclosed: stack };
  }
  return { unclosed: stack };
};

const insertAt = (text: string, offset: number, insertion: string): string =>
  text.slice(0, offset) + insertion + text.slice(offset);

const BARE_AMPERSAND = /&(?!(?:[A-Za-z][A-Za-z0-9]*|#\d+|#x[0-9A-Fa-f]+);)/g;

const NAMED_ENTITY_TO_CODEPOINT: Record<string, string> = {
  nbsp: '&#160;',
  copy: '&#169;',
  mdash: '&#8212;',
  ndash: '&#8211;',
  hellip: '&#8230;',
  rsquo: '&#8217;',
  lsquo: '&#8216;',
  rdquo: '&#8221;',
  ldquo: '&#8220;',
  times: '&#215;',
  deg: '&#176;',
};

const PREDEFINED = new Set(['amp', 'lt', 'gt', 'quot', 'apos']);

const undefinedEntities = (xml: string): string[] => {
  const found = new Set<string>();
  for (const match of xml.matchAll(/&([A-Za-z][A-Za-z0-9]*);/g)) {
    if (!PREDEFINED.has(match[1])) found.add(match[1]);
  }
  return [...found];
};

const lineFromMessage = (message: string): number | undefined => {
  const match = message.match(/line (\d+)/i);
  return match ? Number(match[1]) : undefined;
};

/**
 * Explains an XML parse failure. `message` is the error text the compiler threw
 * (with or without its "XML Parse Error:" prefix) and `xml` the document that
 * produced it.
 */
export const explainXmlError = (message: string, xml: string): XmlErrorExplanation => {
  const text = message.replace(/^XML Parse Error:\s*/i, '').trim();
  const line = lineFromMessage(text);
  const nesting = analyseNesting(xml);

  if (/mismatched tag/i.test(text) && nesting.mismatch) {
    const { closing, expected, closesOuter } = nesting.mismatch;
    const where = `line ${closing.line}`;
    if (closesOuter) {
      return {
        title: `<${expected.name}> was never closed`,
        advice: `The <${expected.name}> opened on line ${expected.line} has no closing </${expected.name}> before </${closing.name}> on ${where}.`,
        line: closing.line,
        fix: {
          label: `Add </${expected.name}> before </${closing.name}>`,
          apply: (source) => insertAt(source, closing.start, `</${expected.name}>`),
        },
      };
    }
    return {
      title: `Closing tag does not match`,
      advice: `On ${where} the document closes </${closing.name}>, but the element open at that point is <${expected.name}> (line ${expected.line}). Closing tags must match the most recent opening tag.`,
      line: closing.line,
      fix: {
        label: `Change </${closing.name}> to </${expected.name}>`,
        apply: (source) =>
          source.slice(0, closing.start) + `</${expected.name}>` + source.slice(closing.end),
      },
    };
  }

  if (/no element found|unclosed token|unexpected end/i.test(text) && nesting.unclosed.length > 0) {
    const open = nesting.unclosed;
    const innermost = open[open.length - 1];
    const closers = [...open].reverse().map((tag) => `</${tag.name}>`).join('');
    return {
      title: `The document ends before <${innermost.name}> is closed`,
      advice: `The <${innermost.name}> opened on line ${innermost.line} is never closed${open.length > 1 ? `, and neither are ${open.length - 1} element(s) around it` : ''}.`,
      line: innermost.line,
      fix: {
        label: `Add ${closers} at the end`,
        apply: (source) => `${source.replace(/\s*$/, '')}\n${closers}\n`,
      },
    };
  }

  const entities = undefinedEntities(xml);
  if (/undefined entity/i.test(text) && entities.length > 0) {
    const known = entities.filter((name) => NAMED_ENTITY_TO_CODEPOINT[name]);
    return {
      title: `Unknown character name &${entities[0]};`,
      advice:
        'XML only knows &amp; &lt; &gt; &quot; and &apos;. Other names such as &nbsp; must be written as numbers, like &#160;.',
      line,
      fix: known.length
        ? {
            label: `Replace ${known.map((name) => `&${name};`).join(', ')} with numeric codes`,
            apply: (source) =>
              source.replace(/&([A-Za-z][A-Za-z0-9]*);/g, (whole, name: string) =>
                NAMED_ENTITY_TO_CODEPOINT[name] ?? whole,
              ),
          }
        : undefined,
    };
  }

  if (/not well-formed|invalid token/i.test(text)) {
    if (BARE_AMPERSAND.test(xml)) {
      BARE_AMPERSAND.lastIndex = 0;
      return {
        title: 'A bare "&" in the text',
        advice:
          'In XML an ampersand starts a character name, so a literal "&" must be written &amp;. This is common in math and in titles like "Q&A".',
        line,
        fix: {
          label: 'Replace stray & with &amp;',
          apply: (source) => source.replace(BARE_AMPERSAND, '&amp;'),
        },
      };
    }
    BARE_AMPERSAND.lastIndex = 0;
    return {
      title: 'A character the XML parser cannot read',
      advice:
        'Usually a "<" used as a less-than sign (write &lt;), or an attribute value missing its quotes.',
      line,
    };
  }

  if (/duplicate attribute/i.test(text)) {
    return {
      title: 'An element repeats an attribute',
      advice: 'The same attribute (often xml:id) is written twice on one element. Delete one of them.',
      line,
    };
  }

  return {
    title: 'The XML could not be read',
    advice: text || 'The document is not well-formed XML.',
    line,
  };
};
