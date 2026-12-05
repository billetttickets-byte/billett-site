/**
 * Small HTML readers for the validators. The spec allows no HTML parser package, so these read
 * tags with patterns written to follow the HTML rules that matter here: a tag starts only at "<"
 * followed by a letter, a quoted attribute may hold ">", comments end at "-->", "--!>" or "<!-->",
 * and inline tags (span, b, a, ...) add no space between the words around them. The checks are
 * written to lean towards a finding wherever a pattern could still be fooled.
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

/** Elements a browser renders inline: their tags add no space between the text around them. */
const INLINE = new Set([
  'a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'code', 'data', 'dfn', 'em', 'font', 'i', 'kbd', 'mark', 'q', 's', 'samp',
  'small', 'span', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr', 'ins', 'del', 'label', 'output',
]);

/** A start tag: "<", a letter, then anything but ">" outside quotes. */
const ATTRS = `(?:[^>"']|"[^"]*"|'[^']*')*`;
const START_TAG = new RegExp(`<([a-zA-Z][a-zA-Z0-9-]*)(${ATTRS})>`, 'g');
/** Every bit of markup that is not text: start and end tags, doctype, processing instructions. */
const ANY_TAG = new RegExp(`<(/?)([a-zA-Z][a-zA-Z0-9-]*)${ATTRS}>|<[!?][^>]*>`, 'g');
/** Comments as HTML ends them, and the bodies of scripts and styles, in one pass: whichever starts first wins. */
const CODE = new RegExp(`<!--(?:-?>|[\\s\\S]*?(?:--!?>|$))|(<(script|style)\\b${ATTRS}>)([\\s\\S]*?)(</\\2(?=[\\s/>])[^>]*>|$)`, 'gi');

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', trade: '™',
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–', hellip: '…', middot: '·',
  bull: '•', rarr: '→', larr: '←', times: '×', eacute: 'é', ntilde: 'ñ', uuml: 'ü', cent: '¢',
  pound: '£', euro: '€', yen: '¥', dollar: '$', num: '#', percnt: '%', period: '.', comma: ',',
  colon: ':', semi: ';', sol: '/', bsol: '\\', excl: '!', quest: '?', lpar: '(', rpar: ')', lowbar: '_',
  hyphen: '‐', dash: '‐', plus: '+', equals: '=', commat: '@', half: '½', frac12: '½', frac14: '¼', frac34: '¾',
  shy: '­', zerowidthspace: '​', zwsp: '​', zwj: '‍', zwnj: '‌', nobreak: '⁠',
  thinsp: ' ', ensp: ' ', emsp: ' ', hairsp: ' ', numsp: ' ', puncsp: ' ',
};

/**
 * Character references decoded as a browser would, and a little more leniently: numeric ones with
 * or without the ";", named ones in any letter case. Leniency only ever reveals more text.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&#(?:[xX]([0-9a-fA-F]+)|(\d+));?|&([a-zA-Z][a-zA-Z0-9]*);/g, (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? whole;
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/**
 * Text as a reader takes it: compatibility forms folded (fullwidth letters and digits, "½"),
 * invisible characters (zero-width spaces, soft hyphens) removed, ideographic full stops read as
 * ".", and whitespace collapsed.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/\p{Default_Ignorable_Code_Point}/gu, '')
    .replace(/[。｡]/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * The document with comments and the bodies of scripts and styles blanked out. Same length, so
 * offsets still match; the script and style tags themselves stay.
 */
export function withoutCode(doc: string): string {
  return doc.replace(CODE, (whole, open: string | undefined, _name, body: string | undefined, close: string | undefined) =>
    open === undefined ? ' '.repeat(whole.length) : open + ' '.repeat((body ?? '').length) + (close ?? ''),
  );
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let a = re.exec(source); a; a = re.exec(source)) {
    const name = (a[1] ?? '').toLowerCase();
    if (!(name in attrs)) attrs[name] = decodeEntities(a[2] ?? a[3] ?? a[4] ?? '');
  }
  return attrs;
}

/** Every start tag, in order, with its attributes decoded. Skips comments, scripts and styles. */
export function startTags(doc: string): Tag[] {
  const clean = withoutCode(doc);
  const tags: Tag[] = [];
  START_TAG.lastIndex = 0;
  for (let m = START_TAG.exec(clean); m; m = START_TAG.exec(clean)) {
    tags.push({ name: (m[1] ?? '').toLowerCase(), attrs: parseAttrs(m[2] ?? ''), start: m.index, end: m.index + m[0].length });
  }
  return tags;
}

/** The script blocks of one type, e.g. "application/ld+json", as raw text. */
export function scriptBodies(doc: string, type: string): string[] {
  const bodies: string[] = [];
  const re = new RegExp(`<script\\b(${ATTRS})>([\\s\\S]*?)(?:</script(?=[\\s/>])[^>]*>|$)`, 'gi');
  const withoutComments = doc.replace(CODE, (whole, open: string | undefined) => (open === undefined ? ' '.repeat(whole.length) : whole));
  for (let m = re.exec(withoutComments); m; m = re.exec(withoutComments)) {
    const t = parseAttrs(m[1] ?? '').type;
    if ((t ?? '').trim().toLowerCase() === type) bodies.push(m[2] ?? '');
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
    if (VOID.has(tag.name) || clean.slice(tag.start, tag.end).endsWith('/>')) {
      ranges.push([tag.start, tag.end]);
      continue;
    }
    const re = new RegExp(`<(/?)${tag.name}(?=[\\s/>])${ATTRS}>`, 'gi');
    re.lastIndex = tag.end;
    let depth = 1;
    let end = clean.length;
    for (let m = re.exec(clean); m; m = re.exec(clean)) {
      if (!m[1] && m[0].endsWith('/>')) continue;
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

/** Markup removed as a browser renders it: inline tags vanish, every other tag is a space. */
export function stripTags(markup: string): string {
  ANY_TAG.lastIndex = 0;
  return markup.replace(ANY_TAG, (_whole, _slash, name: string | undefined) => (name !== undefined && INLINE.has(name.toLowerCase()) ? '' : ' '));
}

/**
 * The text a reader sees: comments, scripts and styles out, tags removed as rendered, entities
 * decoded, and the result normalised (normalizeText). Ranges in `skip` are left out.
 */
export function visibleText(doc: string, skip: readonly [number, number][] = []): string {
  let clean = withoutCode(doc);
  for (const [from, to] of skip) clean = clean.slice(0, from) + ' '.repeat(to - from) + clean.slice(to);
  return normalizeText(decodeEntities(stripTags(clean)));
}

/** The text of the first element with this tag name that passes `test`, or null. */
export function firstElementText(doc: string, name: string, test: (tag: Tag) => boolean = () => true): string | null {
  const ranges = elementRanges(doc, (tag) => tag.name === name && test(tag));
  const range = ranges[0];
  return range ? visibleText(doc.slice(range[0], range[1])) : null;
}

/** Meta tags whose content is for machines alone: never shown or read out. */
const TECHNICAL_META = new Set([
  'viewport', 'robots', 'googlebot', 'bingbot', 'theme-color', 'color-scheme', 'referrer', 'format-detection', 'generator',
  'google-site-verification', 'msvalidate.01', 'yandex-verification', 'apple-mobile-web-app-capable', 'mobile-web-app-capable',
  'og:type', 'og:locale', 'og:image:width', 'og:image:height', 'og:image:type', 'twitter:card',
]);

/** Whether a value is a single web link (http, https, protocol- or root-relative), not words. */
export function isUrlValue(value: string): boolean {
  return /^(?:https?:\/\/|\/)\S*$/i.test(value.trim());
}

/**
 * Attribute text a reader can see or hear, or that other sites show for the page: alt text,
 * titles, labels, button values, and the content of every meta tag and itemprop element except
 * the technical ones and links (links go to the link checks).
 */
export function readableAttributes(doc: string): string[] {
  const out: string[] = [];
  for (const tag of startTags(doc)) {
    for (const name of ['alt', 'title', 'aria-label', 'aria-description', 'aria-roledescription', 'placeholder', 'label']) {
      const value = tag.attrs[name];
      if (value) out.push(value);
    }
    const type = (tag.attrs.type ?? '').toLowerCase();
    if ((tag.name === 'input' && ['submit', 'button', 'reset'].includes(type)) || tag.name === 'data' || tag.name === 'option') {
      if (tag.attrs.value) out.push(tag.attrs.value);
    }
    const content = tag.attrs.content;
    if (!content || isUrlValue(content)) continue;
    if (tag.name === 'meta') {
      if ('http-equiv' in tag.attrs || 'charset' in tag.attrs) continue;
      const key = (tag.attrs.name ?? tag.attrs.property ?? tag.attrs.itemprop ?? '').trim().toLowerCase();
      if (!TECHNICAL_META.has(key)) out.push(content);
    } else if ('itemprop' in tag.attrs) {
      out.push(content);
    }
  }
  return out;
}
