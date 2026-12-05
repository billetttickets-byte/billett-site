/**
 * Small HTML readers for the validators. The spec allows no HTML parser package, and the pages
 * checked are the build's own well-formed output plus the hand-written landing page, so these
 * read tags with patterns. Where a pattern could be fooled, the checks lean towards a finding.
 */

export interface Tag {
  name: string;
  attrs: Record<string, string>;
  /** Offset of the "<" in the document. */
  start: number;
  /** Offset just after the ">". */
  end: number;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…', middot: '·',
  bull: '•', rarr: '→', larr: '←', times: '×', eacute: 'é', ntilde: 'ñ', uuml: 'ü', cent: '¢',
  pound: '£', euro: '€', yen: '¥', dollar: '$', num: '#', percnt: '%',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref: string) => {
    if (ref[0] === '#') {
      const code = ref[1] === 'x' || ref[1] === 'X' ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
      return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[ref.toLowerCase()] ?? whole;
  });
}

/**
 * The document with comments, and the contents of scripts, styles and templates, blanked out.
 * Same length, so offsets still match; the script and style tags themselves stay.
 */
export function withoutCode(doc: string): string {
  return doc
    .replace(/<!--[\s\S]*?-->/g, (m) => ' '.repeat(m.length))
    .replace(/(<(script|style|template)\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/gi, (_m, open: string, _name, body: string, close: string) => open + ' '.repeat(body.length) + close);
}

/** Every start tag, in order, with its attributes decoded. Skips comments, scripts and styles. */
export function startTags(doc: string): Tag[] {
  const clean = withoutCode(doc);
  const tags: Tag[] = [];
  const re = /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s=/>]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const attrs: Record<string, string> = {};
    const attrRe = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (let a = attrRe.exec(m[2] ?? ''); a; a = attrRe.exec(m[2] ?? '')) {
      const name = (a[1] ?? '').toLowerCase();
      if (!(name in attrs)) attrs[name] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
    }
    tags.push({ name: (m[1] ?? '').toLowerCase(), attrs, start: m.index, end: m.index + m[0].length });
  }
  return tags;
}

/** The script blocks of one type, e.g. "application/ld+json", as raw text. */
export function scriptBodies(doc: string, type: string): string[] {
  const bodies: string[] = [];
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi;
  for (let m = re.exec(doc); m; m = re.exec(doc)) {
    const t = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(m[1] ?? '')?.[1];
    if (t?.toLowerCase() === type) bodies.push(m[2] ?? '');
  }
  return bodies;
}

/**
 * Where each element that passes `test` begins and ends (from its start tag to the end of its
 * end tag), found by counting nested tags of the same name. An element whose end is missing runs
 * to the end of the document.
 */
export function elementRanges(doc: string, test: (tag: Tag) => boolean): [number, number][] {
  const clean = withoutCode(doc);
  const ranges: [number, number][] = [];
  for (const tag of startTags(doc)) {
    if (!test(tag)) continue;
    if (VOID.has(tag.name)) {
      ranges.push([tag.start, tag.end]);
      continue;
    }
    const re = new RegExp(`<(/?)${tag.name}\\b[^>]*>`, 'gi');
    re.lastIndex = tag.end;
    let depth = 1;
    let end = clean.length;
    for (let m = re.exec(clean); m; m = re.exec(clean)) {
      if (m[0].endsWith('/>')) continue;
      depth += m[1] ? -1 : 1;
      if (depth === 0) {
        end = m.index + m[0].length;
        break;
      }
    }
    ranges.push([tag.start, end]);
  }
  return ranges;
}

/** The text a reader sees: tags become spaces, entities are decoded, and whitespace collapses. */
export function visibleText(doc: string, skip: [number, number][] = []): string {
  let clean = withoutCode(doc);
  for (const [from, to] of skip) clean = clean.slice(0, from) + ' '.repeat(to - from) + clean.slice(to);
  return decodeEntities(clean.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** The text of the first element with this tag name, or null. */
export function firstElementText(doc: string, name: string): string | null {
  const ranges = elementRanges(doc, (tag) => tag.name === name);
  const range = ranges[0];
  return range ? visibleText(doc.slice(range[0], range[1])) : null;
}

/** Attribute text a reader can see or hear: alt text, titles, labels and page descriptions. */
export function readableAttributes(doc: string): string[] {
  const out: string[] = [];
  const metaNames = /^(description|og:title|og:description|twitter:title|twitter:description|keywords)$/;
  for (const tag of startTags(doc)) {
    for (const name of ['alt', 'title', 'aria-label', 'placeholder']) {
      const value = tag.attrs[name];
      if (value) out.push(value);
    }
    if (tag.name === 'meta' && metaNames.test(tag.attrs.name ?? tag.attrs.property ?? '') && tag.attrs.content) out.push(tag.attrs.content);
  }
  return out;
}
