/**
 * Small HTML readers for the validators. The spec allows no HTML parser package, so this file
 * holds a small tokenizer written to the HTML standard's tokenizing rules, so that the checks read
 * a page the way a browser does:
 * - a tag starts only at "<" followed by a letter, and ends at the first ">" outside a quoted
 *   value; a quote opens a value only right after "=", so `alt=a"b>` ends at that ">";
 * - comments end at "-->", "--!>", "<!-->" or "<!--->";
 * - script and style bodies are code, and title and textarea bodies are text (a comment or tag
 *   inside a title is shown as written), except inside SVG and MathML; a script body ends where
 *   the tokenizer ends it, past a "</script>" after "<!--" and "<script" (scriptEnd);
 * - inline tags (span, b, a, ...) add no space between the words around them.
 * Where a browser hides something these readers show it anyway (an iframe's fallback, the rest of
 * a page after an unclosed tag), since reading more only finds more.
 */

export interface Tag {
  name: string;
  attrs: Record<string, string>;
  /** Offset of the "<" in the document. */
  start: number;
  /** Offset just after the ">". */
  end: number;
  /** Written with "/>". Browsers ignore that on HTML elements; these readers treat it as closed. */
  selfClosing: boolean;
  /** Inside <svg> or <math>, where tags follow XML-like rules. */
  foreign: boolean;
  /** Each attribute's value as written, before references are decoded, in order (a repeated attribute's too). */
  values: string[];
}

/** One piece of markup: a start or end tag, a comment (or doctype, CDATA marker), or a script or style body. */
export interface Markup {
  kind: 'start' | 'end' | 'comment' | 'code';
  start: number;
  end: number;
  tag?: Tag;
  name?: string;
}

interface Parsed {
  markup: Markup[];
  tags: Tag[];
  /** Where each element ends, by the offset of its start tag. */
  ends: Map<number, number>;
  /** Where each element's end tag starts, by the offset of its start tag (elements closed by one). */
  closers: Map<number, number>;
  /** The offset of a tag left open at the end of the document, or -1. */
  unclosedTag: number;
}

export const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

/**
 * Elements a browser lays out as blocks, lines, list items or table cells: their tags part the text
 * around them. Inline elements and any element a browser does not know join it, as a browser shows
 * it: "Stub<b>Hub</b>", "Tick<x>Pick</x>". Pictures and controls (REPLACED) part it in the main
 * reading, so "Golden 1 Center<img ...>Sacramento" keeps its sourced name; the name, price and
 * placeholder checks also read them joined, since a picture can be drawn with no size
 * ("Tick<img alt="">Pick"), and the number check reads the words around them both ways (markedText).
 */
const BLOCK = new Set([
  'html', 'head', 'body', 'title', 'meta', 'link', 'base', 'address', 'article', 'aside', 'blockquote', 'br', 'caption', 'col',
  'colgroup', 'dd', 'details', 'dialog', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2',
  'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'legend', 'li', 'main', 'menu', 'nav', 'ol', 'optgroup', 'option', 'p',
  'pre', 'search', 'section', 'select', 'summary', 'table', 'tbody', 'td', 'textarea', 'tfoot', 'th', 'thead', 'tr', 'ul',
  'listing', 'plaintext', 'xmp', 'template', 'datalist', 'noscript', 'noembed', 'noframes', 'iframe',
]);

/** Pictures and controls: a box of their own, which can be drawn with no size. */
const REPLACED = new Set(['img', 'svg', 'math', 'picture', 'video', 'audio', 'canvas', 'object', 'embed', 'input', 'button', 'select', 'textarea', 'meter', 'progress', 'image']);

/** Whether an element is laid out as a block, line, list item or table part (BLOCK). */
export function isBlock(name: string): boolean {
  return BLOCK.has(name);
}

/** Whether a tag parts the words around it: a block, or a picture or control unless `joinReplaced`. */
function parts(name: string, joinReplaced: boolean): boolean {
  return BLOCK.has(name) || (!joinReplaced && REPLACED.has(name));
}

/** Table cells: a row's cells sit side by side, and a style sheet can draw them with no gap. */
const CELLS = new Set(['td', 'th']);

/**
 * How a page's style sheet lays out its tags, beyond what their names say (visibleText, markedText):
 * `parted` holds the offsets of tags whose element it lays out as a block or as an item of a flex or
 * grid row (`<span class="join-label">`, each link in a flex row), which part the words around them
 * like a block; with `joinCells`, the cells of a table row join the words around them, as cells drawn
 * with no gap show them ("Se</td><td>ven" shows "Seven"), the spaces at a cell's edges dropped as a
 * browser drops them. `blockSep` is what a block's tag reads as: a space unless given.
 */
export interface Layout {
  parted?: ReadonlySet<number>;
  joinCells?: boolean;
  blockSep?: string;
}

/**
 * What markedText writes for a picture's or control's tag (REPLACED): a NUL, which no page's text
 * holds unflagged (readSite reads no file with one, the markup check flags one, and "&#0;" reads as
 * U+FFFD). Read as a space it parts the words around it; taken out, it joins them.
 */
export const PICTURE_MARK = '\u0000';

/** Elements whose body is code, never shown. */
const CODE_ELEMENTS = new Set(['script', 'style']);
/**
 * Elements whose body is read as text up to the end tag, whatever it holds. Browsers show title,
 * textarea and xmp bodies, and hide the others; these readers read them all.
 */
const TEXT_ELEMENTS = new Set(['title', 'textarea', 'xmp', 'iframe', 'noembed', 'noframes']);

const SPACE = new Set(['\t', '\n', '\f', '\r', ' ']);

function isLetter(c: string | undefined): boolean {
  return c !== undefined && ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z'));
}

/** A tag's name and attributes from just after "<" or "</", as the HTML tokenizer reads them; null at the end of the document. */
function readTag(doc: string, from: number): { name: string; attrs: Record<string, string>; values: string[]; end: number; selfClosing: boolean } | null {
  const n = doc.length;
  let j = from;
  while (j < n && !SPACE.has(doc[j] as string) && doc[j] !== '/' && doc[j] !== '>') j++;
  const name = doc.slice(from, j).toLowerCase();
  const attrs: Record<string, string> = {};
  const values: string[] = [];
  let selfClosing = false;
  for (;;) {
    while (j < n && (SPACE.has(doc[j] as string) || doc[j] === '/')) {
      selfClosing = doc[j] === '/' && doc[j + 1] === '>';
      j++;
    }
    if (j >= n) return null;
    if (doc[j] === '>') return { name, attrs, values, end: j + 1, selfClosing };
    selfClosing = false;
    // An attribute's name: its first character may be anything but space, "/" and ">", even "=".
    const nameStart = j++;
    while (j < n && !SPACE.has(doc[j] as string) && doc[j] !== '/' && doc[j] !== '>' && doc[j] !== '=') j++;
    const attr = doc.slice(nameStart, j).toLowerCase();
    let k = j;
    while (k < n && SPACE.has(doc[k] as string)) k++;
    let value = '';
    if (doc[k] === '=') {
      k++;
      while (k < n && SPACE.has(doc[k] as string)) k++;
      const quote = doc[k];
      if (quote === '"' || quote === "'") {
        const close = doc.indexOf(quote, k + 1);
        if (close < 0) return null;
        value = doc.slice(k + 1, close);
        j = close + 1;
      } else {
        // Unquoted: up to a space or ">"; quotes and "=" in it are part of the value.
        let e = k;
        while (e < n && !SPACE.has(doc[e] as string) && doc[e] !== '>') e++;
        value = doc.slice(k, e);
        j = e;
      }
    } else {
      j = k;
    }
    values.push(value);
    if (!(attr in attrs)) attrs[attr] = decodeEntities(value);
  }
}

/** Where the body of a raw-text element ends: its end tag, or the end of the document. */
function bodyEnd(doc: string, name: string, from: number): number {
  if (name === 'script') return scriptEnd(doc, from);
  const re = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
  re.lastIndex = from;
  const m = re.exec(doc);
  return m ? m.index : doc.length;
}

/** Whether `doc` holds "script", in any case, at `at`, followed by a space, "/" or ">": the whole name of a tag. */
function scriptNameAt(doc: string, at: number): boolean {
  const next = doc[at + 6];
  return doc.slice(at, at + 6).toLowerCase() === 'script' && next !== undefined && (SPACE.has(next) || next === '/' || next === '>');
}

/**
 * Where a script body ends, as the HTML tokenizer finds it (its script data states). A "</script"
 * ends it in plain script data, and after "<!--" (escaped); but after "<!--" and then "<script"
 * (double escaped), a "</script" only goes back to escaped, so `<!--<script></script>x</script>`
 * is one script. "-->" goes back to plain script data from either. One pass over the body.
 */
function scriptEnd(doc: string, from: number): number {
  const n = doc.length;
  let state: 'data' | 'escaped' | 'double' = 'data';
  // Dashes just read, in the escaped states: "--" then ">" goes back to plain script data.
  let dashes = 0;
  for (let i = from; i < n; i++) {
    const c = doc[i];
    if (c === '-') {
      if (state !== 'data') dashes++;
      continue;
    }
    if (c === '>' && state !== 'data' && dashes >= 2) state = 'data';
    dashes = 0;
    if (c !== '<') continue;
    const endTag = doc[i + 1] === '/' && scriptNameAt(doc, i + 2);
    if (state === 'data') {
      if (endTag) return i;
      if (doc.startsWith('<!--', i)) {
        state = 'escaped';
        dashes = 2;
        i += 3;
      }
    } else if (state === 'escaped') {
      if (endTag) return i;
      if (scriptNameAt(doc, i + 1)) {
        // "<script" and the character after its name.
        state = 'double';
        i += 7;
      }
    } else if (endTag) {
      // "</script" and the character after its name.
      state = 'escaped';
      i += 8;
    }
  }
  return n;
}

function tokenize(doc: string): { markup: Markup[]; unclosedTag: number } {
  const markup: Markup[] = [];
  const n = doc.length;
  let foreign = 0;
  let i = 0;
  while (i < n) {
    const lt = doc.indexOf('<', i);
    if (lt < 0) break;
    i = lt + 1;
    const c = doc[lt + 1];
    if (doc.startsWith('<!--', lt)) {
      let end: number;
      if (doc.startsWith('<!-->', lt)) end = lt + 5;
      else if (doc.startsWith('<!--->', lt)) end = lt + 6;
      else {
        const a = doc.indexOf('-->', lt + 4);
        const b = doc.indexOf('--!>', lt + 4);
        end = a < 0 && b < 0 ? n : b < 0 || (a >= 0 && a < b) ? a + 3 : b + 4;
      }
      markup.push({ kind: 'comment', start: lt, end });
      i = end;
      continue;
    }
    if (c === '!' || c === '?') {
      if (doc.startsWith('<![CDATA[', lt)) {
        // Text in SVG and MathML; a comment elsewhere, but its content is read as text either way.
        markup.push({ kind: 'comment', start: lt, end: lt + 9 });
        const close = doc.indexOf(']]>', lt + 9);
        if (close < 0) break;
        markup.push({ kind: 'comment', start: close, end: close + 3 });
        i = close + 3;
        continue;
      }
      const gt = doc.indexOf('>', lt + 2);
      const end = gt < 0 ? n : gt + 1;
      markup.push({ kind: 'comment', start: lt, end });
      i = end;
      continue;
    }
    if (c === '/') {
      const d = doc[lt + 2];
      if (isLetter(d)) {
        const t = readTag(doc, lt + 2);
        if (!t) return { markup, unclosedTag: lt };
        markup.push({ kind: 'end', start: lt, end: t.end, name: t.name });
        if (foreign > 0 && (t.name === 'svg' || t.name === 'math')) foreign--;
        i = t.end;
      } else if (d === '>') {
        markup.push({ kind: 'comment', start: lt, end: lt + 3 });
        i = lt + 3;
      } else if (d !== undefined) {
        const gt = doc.indexOf('>', lt + 2);
        const end = gt < 0 ? n : gt + 1;
        markup.push({ kind: 'comment', start: lt, end });
        i = end;
      }
      continue;
    }
    if (!isLetter(c)) continue;
    const t = readTag(doc, lt + 1);
    if (!t) return { markup, unclosedTag: lt };
    const tag: Tag = { name: t.name, attrs: t.attrs, start: lt, end: t.end, selfClosing: t.selfClosing, foreign: foreign > 0, values: t.values };
    markup.push({ kind: 'start', start: lt, end: t.end, tag });
    i = t.end;
    if (foreign > 0 || t.name === 'svg' || t.name === 'math') {
      if ((t.name === 'svg' || t.name === 'math') && !t.selfClosing) foreign++;
      continue;
    }
    if (t.name === 'plaintext') break;
    if (CODE_ELEMENTS.has(t.name) || TEXT_ELEMENTS.has(t.name)) {
      const close = bodyEnd(doc, t.name, i);
      if (CODE_ELEMENTS.has(t.name) && close > i) markup.push({ kind: 'code', start: i, end: close });
      i = close;
    }
  }
  return { markup, unclosedTag: -1 };
}

const cache = new Map<string, Parsed>();

function parse(doc: string): Parsed {
  const hit = cache.get(doc);
  if (hit) return hit;
  const { markup, unclosedTag } = tokenize(doc);
  const tags: Tag[] = [];
  const ends = new Map<number, number>();
  const closers = new Map<number, number>();
  const open = new Map<string, number[]>();
  for (const m of markup) {
    if (m.kind === 'start' && m.tag) {
      tags.push(m.tag);
      if (VOID.has(m.tag.name) || m.tag.selfClosing) ends.set(m.tag.start, m.tag.end);
      else {
        const starts = open.get(m.tag.name);
        if (starts) starts.push(m.tag.start);
        else open.set(m.tag.name, [m.tag.start]);
      }
    } else if (m.kind === 'end' && m.name) {
      const start = open.get(m.name)?.pop();
      if (start !== undefined) {
        ends.set(start, m.end);
        closers.set(start, m.start);
      }
    }
  }
  for (const starts of open.values()) for (const start of starts) ends.set(start, doc.length);
  const parsed: Parsed = { markup, tags, ends, closers, unclosedTag };
  if (cache.size >= 32) cache.delete(cache.keys().next().value as string);
  cache.set(doc, parsed);
  return parsed;
}

/**
 * The named character references these readers decode, by the exact (case-sensitive) names the
 * HTML standard's table gives them: "&AMP;" is "&", but "&Amp;" is shown as written and "&Lt;" is
 * "≪". A page may write only these, each with its ";" (unreadReferences). Spaces of every width
 * are read as a space.
 */
const NAMED: Record<string, string> = {
  amp: '&', AMP: '&', lt: '<', LT: '<', gt: '>', GT: '>', quot: '"', QUOT: '"', apos: "'", nbsp: ' ', copy: '©', COPY: '©',
  reg: '®', REG: '®', trade: '™', TRADE: '™', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', mdash: '—', ndash: '–',
  hellip: '…', middot: '·', bull: '•', rarr: '→', larr: '←', times: '×', eacute: 'é', ntilde: 'ñ', uuml: 'ü', cent: '¢',
  pound: '£', euro: '€', yen: '¥', dollar: '$', num: '#', percnt: '%', period: '.', comma: ',',
  colon: ':', semi: ';', sol: '/', bsol: '\\', excl: '!', quest: '?', lpar: '(', rpar: ')', lowbar: '_',
  hyphen: '‐', dash: '‐', plus: '+', equals: '=', commat: '@', half: '½', frac12: '½', frac14: '¼', frac34: '¾',
  shy: '\u00ad', ZeroWidthSpace: '\u200b', zwj: '\u200d', zwnj: '\u200c', NoBreak: '\u2060',
  thinsp: ' ', ensp: ' ', emsp: ' ', hairsp: ' ', numsp: ' ', puncsp: ' ', Tab: '\t', NewLine: '\n',
};

/** NAMED in any letter case, and "&zwsp;": decodeEntities' leniency, which only reveals more text. */
const NAMED_ANY_CASE = new Map([...Object.entries(NAMED).map(([name, char]) => [name.toLowerCase(), char] as const), ['zwsp', '\u200b']]);

/** What a browser reads a numeric reference to 0x80-0x9F as (the windows-1252 characters); the rest of that range stays. */
const C1: Record<number, string> = {
  0x80: '€', 0x82: '‚', 0x83: 'ƒ', 0x84: '„', 0x85: '…', 0x86: '†', 0x87: '‡', 0x88: 'ˆ', 0x89: '‰', 0x8a: 'Š', 0x8b: '‹', 0x8c: 'Œ', 0x8e: 'Ž',
  0x91: '‘', 0x92: '’', 0x93: '“', 0x94: '”', 0x95: '•', 0x96: '–', 0x97: '—', 0x98: '˜', 0x99: '™', 0x9a: 'š', 0x9b: '›', 0x9c: 'œ', 0x9e: 'ž', 0x9f: 'Ÿ',
};

/**
 * Character references decoded as a browser would, and a little more leniently: numeric ones with
 * or without the ";" (0x80-0x9F read as windows-1252, as a browser does; zero, surrogates and
 * numbers past Unicode as U+FFFD), named ones (NAMED) in any letter case. Leniency only ever
 * reveals more text; every other named reference is left as written, and on a page is a finding.
 */
export function decodeEntities(text: string): string {
  return text.replace(/&#(?:[xX]([0-9a-fA-F]+)|(\d+));?|&([a-zA-Z][a-zA-Z0-9]*);/g, (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
    if (name !== undefined) return NAMED_ANY_CASE.get(name.toLowerCase()) ?? whole;
    const code = hex !== undefined ? Number.parseInt(hex, 16) : Number.parseInt(dec ?? '', 10);
    if (!(code > 0 && code <= 0x10ffff) || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd';
    return C1[code] ?? String.fromCodePoint(code);
  });
}

/** The names a browser decodes even without their ";" (the HTML standard's legacy names): "&pound9" shows "£9". */
const LEGACY = /^(?:AElig|AMP|Aacute|Acirc|Agrave|Aring|Atilde|Auml|COPY|Ccedil|ETH|Eacute|Ecirc|Egrave|Euml|GT|Iacute|Icirc|Igrave|Iuml|LT|Ntilde|Oacute|Ocirc|Ograve|Oslash|Otilde|Ouml|QUOT|REG|THORN|Uacute|Ucirc|Ugrave|Uuml|Yacute|aacute|acirc|acute|aelig|agrave|amp|aring|atilde|auml|brvbar|ccedil|cedil|cent|copy|curren|deg|divide|eacute|ecirc|egrave|eth|euml|frac12|frac14|frac34|gt|iacute|icirc|iexcl|igrave|iquest|iuml|laquo|lt|macr|micro|middot|nbsp|not|ntilde|oacute|ocirc|ograve|ordf|ordm|oslash|otilde|ouml|para|plusmn|pound|quot|raquo|reg|sect|shy|sup1|sup2|sup3|szlig|thorn|times|uacute|ucirc|ugrave|uml|uuml|yacute|yen|yuml)/;

/**
 * The named character references in `text` that these readers do not decode as a browser does:
 * a name followed by ";" that is not one of NAMED's, exactly, and a name without its ";" that
 * starts with a legacy name. A browser decodes some 2,000 names ("&Ncy;" is a Cyrillic letter,
 * "&lsqb;" a bracket), and the legacy ones without the ";" too, so a page that writes one of
 * these is read other than it shows. Any other "&" ("AT&T", "?a=1&b=2") is shown as written.
 * In an attribute value (`inAttribute`), a browser leaves a legacy name without its ";" as
 * written when "=", a letter or a digit follows it ("?a=1&region=us", "&copy=2"), as these
 * readers do; at the end of the value, or before any other character, it decodes it ("?a=1&copy").
 * No legacy name starts another, so the one a name starts with is the longest a browser matches.
 */
export function unreadReferences(text: string, inAttribute = false): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/&([a-zA-Z][a-zA-Z0-9]*)(;?)/g)) {
    const name = m[1] as string;
    if (m[2] === ';') {
      if (!Object.hasOwn(NAMED, name)) found.push(m[0]);
      continue;
    }
    const legacy = LEGACY.exec(name)?.[0];
    if (legacy === undefined) continue;
    const next = text[(m.index ?? 0) + 1 + legacy.length] ?? '';
    if (!(inAttribute && /^[=A-Za-z0-9]$/.test(next))) found.push(m[0]);
  }
  return found;
}

/**
 * The named references in a page that these readers do not decode as a browser does
 * (unreadReferences): in its text, and in each attribute value as written, by the attribute rule.
 * Comments, scripts and styles are left out (no browser decodes a reference there), and so are
 * tag and attribute names.
 */
export function pageUnreadReferences(doc: string): string[] {
  const { markup } = parse(doc);
  const found = unreadReferences(blank(doc, markup));
  for (const m of markup) for (const value of m.tag?.values ?? []) found.push(...unreadReferences(value, true));
  return found;
}

/**
 * Characters a browser drops (NUL, in a page's text) or draws as nothing (DEL, the interlinear
 * annotation marks U+FFF9 to U+FFFB). normalizeText drops all but NUL, which never reaches the
 * readers: readSite reads no file with one, and a page with one is a finding.
 */
export const UNDRAWN = /[\u0000\u007f\ufff9-\ufffb]/;

/**
 * Text as a reader takes it: compatibility forms folded (fullwidth letters and digits, "½"),
 * invisible characters (zero-width spaces, soft hyphens, DEL, U+FFF9 to U+FFFB) removed,
 * ideographic full stops read as ".", and whitespace collapsed.
 */
export function normalizeText(text: string): string {
  return text
    .normalize('NFKC')
    .replace(/[\p{Default_Ignorable_Code_Point}\u007f\ufff9-\ufffb]/gu, '')
    .replace(/[。｡]/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

function blank(doc: string, ranges: Iterable<{ start: number; end: number }>): string {
  let out = '';
  let at = 0;
  for (const { start, end } of ranges) {
    if (start < at) continue;
    out += doc.slice(at, start) + ' '.repeat(end - start);
    at = end;
  }
  return out + doc.slice(at);
}

/**
 * The document with comments (and doctypes, CDATA markers) and the bodies of scripts and styles
 * blanked out. Same length, so offsets still match; the script and style tags themselves stay.
 */
export function withoutCode(doc: string): string {
  return blank(doc, parse(doc).markup.filter((m) => m.kind === 'comment' || m.kind === 'code'));
}

/** Every start tag, in order, with its attributes decoded. Skips comments, scripts and styles. */
export function startTags(doc: string): Tag[] {
  return parse(doc).tags;
}

/** The comments in the document (not doctypes or CDATA markers), as written. */
export function comments(doc: string): string[] {
  return parse(doc)
    .markup.filter((m) => m.kind === 'comment' && doc.startsWith('<!--', m.start))
    .map((m) => doc.slice(m.start, m.end));
}

/** The offset of a tag the document leaves open at its end (a browser drops it and all after), or -1. */
export function unclosedTag(doc: string): number {
  return parse(doc).unclosedTag;
}

/** Whether the text between tags holds a "<" (as a browser reads it, a "<" that starts no tag). */
export function hasBareLessThan(doc: string): boolean {
  return blank(doc, parse(doc).markup).includes('<');
}

/** Every script element outside SVG and MathML, with its body as raw text. */
export function scripts(doc: string): { tag: Tag; body: string }[] {
  const { markup } = parse(doc);
  const found: { tag: Tag; body: string }[] = [];
  markup.forEach((m, i) => {
    if (m.kind !== 'start' || m.tag?.name !== 'script' || m.tag.foreign) return;
    const next = markup[i + 1];
    found.push({ tag: m.tag, body: next?.kind === 'code' && next.start === m.end ? doc.slice(next.start, next.end) : '' });
  });
  return found;
}

/** The script blocks of one type, e.g. "application/ld+json", as raw text. */
export function scriptBodies(doc: string, type: string): string[] {
  return scripts(doc)
    .filter(({ tag }) => (tag.attrs.type ?? '').trim().toLowerCase() === type)
    .map(({ body }) => body);
}

/** The style sheet in each <style> element, as a browser reads it. */
export function styleBodies(doc: string): string[] {
  const { markup } = parse(doc);
  const bodies: string[] = [];
  markup.forEach((m, i) => {
    if (m.kind !== 'start' || m.tag?.name !== 'style' || m.tag.foreign) return;
    const next = markup[i + 1];
    bodies.push(next?.kind === 'code' && next.start === m.end ? doc.slice(next.start, next.end) : '');
  });
  return bodies;
}

/**
 * Where each element that passes `test` begins and ends (from its start tag to the end of its
 * end tag), matching each end tag to the latest open element of its name. An element whose end
 * is missing runs to the end of the document; one written with "/>" ends there.
 */
export function elementRanges(doc: string, test: (tag: Tag) => boolean): [number, number][] {
  const { tags, ends } = parse(doc);
  return tags.filter(test).map((tag) => [tag.start, ends.get(tag.start) ?? doc.length]);
}

/** The index of the first tag that starts at or after `at` (tags are in document order). */
function firstTagFrom(tags: readonly Tag[], at: number): number {
  let lo = 0;
  let hi = tags.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((tags[mid] as Tag).start < at) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** What an element holds, as written (contentsReader). */
export interface Contents {
  children: Tag[];
  /** One more than the children: the text before the first, between each two, after the last. */
  texts: string[];
}

/**
 * A reader of what each element of a document holds, as written: its child elements in order, and
 * the text around them, as written (references undecoded; comments, script bodies and stray end
 * tags in it). An element's end tag is matched as elementRanges matches it; an element left open
 * holds the rest of the document, and a void element or one written with "/>" holds nothing. The
 * document is parsed once, so any number of elements can be read in time linear in its size.
 */
export function contentsReader(doc: string): (tag: Tag) => Contents {
  const { tags, ends, closers } = parse(doc);
  return (tag) => {
    const inner = closers.get(tag.start) ?? ends.get(tag.start) ?? doc.length;
    const children: Tag[] = [];
    const texts: string[] = [];
    let at = tag.end;
    for (let i = firstTagFrom(tags, at); i < tags.length && (tags[i] as Tag).start < inner; i = firstTagFrom(tags, at)) {
      const child = tags[i] as Tag;
      texts.push(doc.slice(at, child.start));
      children.push(child);
      at = Math.min(Math.max(ends.get(child.start) ?? doc.length, child.end), inner);
    }
    texts.push(doc.slice(at, Math.max(at, inner)));
    return { children, texts };
  };
}

/**
 * Markup removed as a browser renders it: block tags (BLOCK) are a space, or `sep` (a reader that
 * must tell a line or table cell from a space in the text); every other tag and comment vanishes.
 */
export function stripTags(markup: string, sep = ' ', joinReplaced = false): string {
  let out = '';
  let at = 0;
  for (const m of parse(markup).markup) {
    if (m.kind === 'code') continue;
    out += markup.slice(at, m.start);
    if (m.kind === 'start' || m.kind === 'end') out += parts((m.tag?.name ?? m.name) as string, joinReplaced) ? sep : '';
    at = m.end;
  }
  return out + markup.slice(at);
}

/**
 * The text a reader sees: comments, scripts and styles out, tags removed as rendered, entities
 * decoded, and the result normalised (normalizeText). Ranges in `skip` are left out. With
 * `joinReplaced`, pictures and controls join the words around them, as one drawn with no size does.
 * With a `layout`, tags part or join words as the page's style sheet lays them out (Layout).
 */
export function visibleText(doc: string, skip: readonly [number, number][] = [], joinReplaced = false, layout: Layout = {}): string {
  return rendered(doc, skip, joinReplaced ? '' : ' ', layout);
}

/**
 * visibleText with each picture's or control's tag read as PICTURE_MARK, so a reader can take the
 * words around one both apart ("Golden 1 Center<img>Sacramento" keeps its sourced name) and
 * joined ("Se<img>ven" shows "Seven" when the picture has no size).
 */
export function markedText(doc: string, skip: readonly [number, number][] = [], layout: Layout = {}): string {
  return rendered(doc, skip, PICTURE_MARK, layout);
}

/** Table parts that stack a table's rows apart: what a row's joined cells never join across. */
const ROW_PARTS = new Set(['table', 'caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr']);

/** visibleText, with `replaced` written for each picture's or control's tag (REPLACED) and a space (or `layout.blockSep`) for each block's. */
function rendered(doc: string, skip: readonly [number, number][], replaced: string, layout: Layout): string {
  let kept = doc;
  for (const [from, to] of skip) kept = kept.slice(0, from) + ' '.repeat(to - from) + kept.slice(to);
  const sep = layout.blockSep ?? ' ';
  const cells = layout.joinCells === true;
  if (!cells) {
    let out = '';
    let at = 0;
    for (const m of parse(kept).markup) {
      out += kept.slice(at, m.start);
      at = m.end;
      if (m.kind !== 'start' && m.kind !== 'end') continue;
      const name = (m.tag?.name ?? m.name) as string;
      out += layout.parted?.has(m.start) || BLOCK.has(name) ? sep : REPLACED.has(name) ? replaced : '';
    }
    return normalizeText(decodeEntities(out + kept.slice(at)));
  }
  // With a row's cells joined: at each cell's edge, the spaces and the edges of blocks inside the
  // cell draw no gap, so they are dropped; a row's own edges stack rows apart and stay. Each run of
  // text is decoded as it is read, so a space written as a reference at a cell's edge drops too.
  const pieces: string[] = [];
  // For each piece: text (0), a block's edge inside a cell (1), or a row's edge (2).
  const kinds: number[] = [];
  let trimStart = false;
  const push = (text: string, kind: number) => {
    if (trimStart && kind === 1) return;
    if (trimStart && kind === 0) {
      let k = 0;
      while (k < text.length && SPACE.has(text[k] as string)) k++;
      text = text.slice(k);
    }
    if (text === '') return;
    trimStart = false;
    pieces.push(text);
    kinds.push(kind);
  };
  const trimEnd = () => {
    while (pieces.length > 0 && kinds.at(-1) !== 2) {
      const last = pieces.at(-1) as string;
      let e = kinds.at(-1) === 1 ? 0 : last.length;
      while (e > 0 && SPACE.has(last[e - 1] as string)) e--;
      if (e > 0) {
        pieces[pieces.length - 1] = last.slice(0, e);
        return;
      }
      pieces.pop();
      kinds.pop();
    }
  };
  let at = 0;
  for (const m of parse(kept).markup) {
    push(decodeEntities(kept.slice(at, m.start)), 0);
    at = m.end;
    if (m.kind !== 'start' && m.kind !== 'end') continue;
    const name = (m.tag?.name ?? m.name) as string;
    if (layout.parted?.has(m.start) || (BLOCK.has(name) && !CELLS.has(name))) push(sep, ROW_PARTS.has(name) ? 2 : 1);
    else if (CELLS.has(name)) {
      trimEnd();
      trimStart = true;
    } else push(REPLACED.has(name) ? replaced : '', 0);
  }
  push(decodeEntities(kept.slice(at)), 0);
  return normalizeText(pieces.join(''));
}

/** An element of a document as these readers nest it (elementTree). */
export interface Element {
  tag: Tag;
  /** The index of the element it sits in, or -1 at the top of the document. */
  parent: number;
  /** The offset of its end tag's "<", or -1 when it has none (void, written with "/>", or left open). */
  closer: number;
}

/**
 * Every element in document order, each with the element it sits in: an element holds every tag
 * from its start tag to where it ends (elementRanges). The page tree check (treeFindings) holds a
 * page to a tree a browser builds the same way. One pass.
 */
export function elementTree(doc: string): Element[] {
  const { tags, ends, closers } = parse(doc);
  const out: Element[] = [];
  const open: number[] = [];
  tags.forEach((tag, i) => {
    while (open.length > 0 && (ends.get((tags[open.at(-1) as number] as Tag).start) ?? doc.length) <= tag.start) open.pop();
    out.push({ tag, parent: open.at(-1) ?? -1, closer: closers.get(tag.start) ?? -1 });
    open.push(i);
  });
  return out;
}

/** The text of an XML or SVG file: every tag parts the words around it (no element there is inline HTML). */
export function partedText(doc: string): string {
  let out = '';
  let at = 0;
  for (const m of parse(doc).markup) {
    out += doc.slice(at, m.start);
    if (m.kind === 'start' || m.kind === 'end') out += ' ';
    at = m.end;
  }
  return normalizeText(decodeEntities(out + doc.slice(at)));
}

/** A document's markup in order (tags, comments and doctypes, script and style bodies), as these readers find it. */
export function markupOf(doc: string): readonly Markup[] {
  return parse(doc).markup;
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
  'apple-mobile-web-app-status-bar-style', 'og:type', 'og:locale', 'og:image:width', 'og:image:height', 'og:image:type', 'twitter:card',
]);

/** Meta tags whose content search results and shared links show as words. */
const TEXT_META = new Set([
  'description', 'og:title', 'og:description', 'og:site_name', 'og:image:alt', 'twitter:title', 'twitter:description', 'twitter:image:alt',
  'application-name', 'apple-mobile-web-app-title', 'keywords', 'author',
]);

function technicalMeta(key: string): boolean {
  return TECHNICAL_META.has(key) || key.startsWith('msapplication-');
}

/** Whether a value is a single web link (http, https, protocol- or root-relative), not words. */
export function isUrlValue(value: string): boolean {
  return /^(?:https?:\/\/|\/)\S*$/i.test(value.trim());
}

/**
 * Attribute text a reader can see or hear, or that other sites show for the page: alt text,
 * titles, labels, the values of inputs, options, list items and data elements, a list's start,
 * and the content of every meta tag and itemprop element except the technical ones, list
 * positions, and links (links go to the link checks).
 */
export function readableAttributes(doc: string): string[] {
  const out: string[] = [];
  for (const tag of startTags(doc)) {
    for (const name of ['alt', 'title', 'aria-label', 'aria-description', 'aria-roledescription', 'aria-valuetext', 'placeholder', 'label']) {
      const value = tag.attrs[name];
      if (value) out.push(value);
    }
    if (['input', 'data', 'option', 'button', 'param', 'li', 'meter', 'progress'].includes(tag.name) && tag.attrs.value) out.push(tag.attrs.value);
    // A list's first number: <ol start="37"> shows 37, 38, ...
    if (tag.name === 'ol' && tag.attrs.start) out.push(tag.attrs.start);
    const content = tag.attrs.content;
    if (!content) continue;
    const itemprop = (tag.attrs.itemprop ?? '').trim().toLowerCase();
    // A list item's position (1, 2, 3) is a step number, on a tag that says nothing else.
    const position = itemprop === 'position' && !('name' in tag.attrs) && !('property' in tag.attrs) && /^\d{1,3}$/.test(content.trim());
    if (tag.name === 'meta') {
      if ('http-equiv' in tag.attrs || 'charset' in tag.attrs || position) continue;
      const key = (tag.attrs.name ?? tag.attrs.property ?? tag.attrs.itemprop ?? '').trim().toLowerCase();
      // A description or title is shown as words, even one written like a link.
      if (TEXT_META.has(key) || (!isUrlValue(content) && !technicalMeta(key))) out.push(content);
    } else if (('itemprop' in tag.attrs || 'property' in tag.attrs) && !position && !isUrlValue(content)) {
      out.push(content);
    }
  }
  return out;
}
