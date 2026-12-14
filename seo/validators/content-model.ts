/**
 * The content model of generated pages, and how their style sheet lays them out.
 *
 * Generated pages are written only by seo/templates/ (layout.ts, cta.ts, how-it-works.ts,
 * team-hub.ts, teams-index.ts), so a page holds only the elements those templates write, each with
 * its exact class set, the attributes they give it, in the places they put it, with text directly
 * in it only where they write text (PAGE_CONTENT_MODEL). The checks read words by tag name, and
 * site.css lays some elements out as blocks, rows or grids whatever their tag (PAGE_LAYOUT): held to
 * the templates' markup, a page has no element laid out other than the checks know, and the
 * layout reading (layoutParts) parts words exactly where the style sheet does. A template that
 * writes new markup needs a change here too, which only Ayaan merges, like a pinned style sheet.
 */

import { type Contents, contentsReader, type Element, elementTree, type Tag } from './html.ts';

/** What one element of the content model may carry and where it may sit. */
export interface ElementRule {
  /** The attributes it may carry besides class: a name takes any value, "name=value" only that value. */
  attrs: readonly string[];
  /** The elements it may sit directly in, by key (contentKey); "" for the top of the document. */
  parents: readonly string[];
  /** Whether text may sit directly in it (spaces, tabs and line breaks between elements are not text). */
  text: boolean;
}

/** A content model: rules by key (contentKey), such as "li.card.step". */
export type ContentModel = Readonly<Record<string, ElementRule>>;

const rule = (parents: string, attrs = '', text = false): ElementRule => ({
  attrs: attrs === '' ? [] : attrs.split(' '),
  parents: parents === '-' ? [''] : parents.split(' '),
  text,
});

/**
 * The elements generated pages hold, as the templates write them: every element, by its tag and
 * exact class set (contentKey), with the attributes it may carry, the elements it may sit in, and
 * whether text may sit directly in it. Anything else on a generated page is a markup finding. The
 * <script type="application/ld+json"> is the structured data the layout writes in the head.
 */
export const PAGE_CONTENT_MODEL: ContentModel = {
  // layout.ts: the head
  html: rule('-', 'lang'),
  head: rule('html'),
  meta: rule('head', 'charset name property content'),
  title: rule('head', '', true),
  link: rule('head', 'rel href'),
  script: rule('head', 'src defer type=application/ld+json', true),
  body: rule('html'),
  // layout.ts: the top bar, breadcrumbs, main and footer
  'header.topbar': rule('body'),
  'div.wrap': rule('header.topbar main footer.footer'),
  'a.brand': rule('div.wrap', 'href', true),
  'img.brand-mark': rule('a.brand', 'src alt width height'),
  'a.nav-cta': rule('div.wrap', 'href', true),
  main: rule('body'),
  'nav.crumbs.wrap': rule('main', 'aria-label'),
  ol: rule('nav.crumbs.wrap'),
  li: rule('ol ul.link-grid ul.league-nav'),
  a: rule('li p.more-links nav', 'href', true),
  span: rule('li div.footer-row', 'aria-current', true),
  'footer.footer': rule('body'),
  'div.footer-row': rule('div.wrap'),
  nav: rule('div.footer-row', 'aria-label'),
  'p.footer-note': rule('div.wrap', '', true),
  // team-hub.ts, teams-index.ts: the page head
  'section.hero': rule('div.wrap'),
  h1: rule('section.hero', '', true),
  'p.lede': rule('section.hero', '', true),
  'ul.league-nav': rule('section.hero', 'aria-label'),
  // cta.ts: the waitlist form
  'form.join': rule('section.hero', 'id data-waitlist data-endpoint novalidate'),
  'label.join-label': rule('form.join', 'for', true),
  'span.visually-hidden': rule('label.join-label', '', true),
  'p.join-status': rule('form.join', '', true),
  'div.pill': rule('form.join'),
  input: rule('div.pill', 'id name type=tel inputmode autocomplete placeholder aria-describedby'),
  'button.send': rule('div.pill', 'type=submit aria-label disabled'),
  svg: rule('button.send', 'viewbox fill stroke stroke-width stroke-linecap stroke-linejoin aria-hidden'),
  path: rule('svg', 'd'),
  'p.join-note': rule('form.join', 'id aria-live'),
  // team-hub.ts: home games
  'section.narrow.section': rule('div.wrap', 'aria-labelledby'),
  'div.card': rule('section.narrow.section'),
  h2: rule('div.card section.section section.league.section', 'id', true),
  p: rule('div.card li.card.step', '', true),
  'dl.facts': rule('div.card'),
  dt: rule('dl.facts', '', true),
  dd: rule('dl.facts', '', true),
  // how-it-works.ts, team-hub.ts, teams-index.ts: sections
  'section.section': rule('div.wrap', 'aria-labelledby'),
  'ol.steps': rule('section.section'),
  'li.card.step': rule('ol.steps'),
  'span.step-num': rule('li.card.step', 'aria-hidden data-trace', true),
  h3: rule('li.card.step', '', true),
  'ul.link-grid': rule('section.section section.league.section'),
  'p.more-links': rule('section.section', '', true),
  'section.league.section': rule('div.wrap', 'id aria-labelledby'),
};

/** An element's classes as a browser matches them in standards mode: case-sensitive, split at spaces. */
function classList(tag: Tag): string[] {
  return (tag.attrs.class ?? '').split(/[\t\n\f\r ]+/).filter(Boolean);
}

/** The content model's key of an element: its tag and its classes, sorted, once each ("li.card.step"). */
export function contentKey(tag: Tag): string {
  return [tag.name, ...[...new Set(classList(tag))].sort()].join('.');
}

/** An element as a finding names it: its tag and its classes as the content model keys them. */
function named(key: string): string {
  const [name, ...classes] = key.split('.');
  return classes.length === 0 ? `<${name}>` : `<${name} class="${classes.join(' ')}">`;
}

/** Text written between elements that a browser drops: spaces, tabs and line breaks, written as such. */
function spacesOnly(text: string): boolean {
  return /^[\t\n\f\r ]*$/.test(text);
}

/** Whether text sits directly in an element: anything but spaces between its children, as written (comments and stray end tags count too). */
function holdsText(contents: (tag: Tag) => Contents, tag: Tag): boolean {
  return !contents(tag).texts.every(spacesOnly);
}

/**
 * Where an element of a document differs from the content model: the element (by its tag and class
 * set) and its place, an attribute it may not carry, or text directly in it. Linear in the size of
 * the document; at most a few of each are named.
 */
export function contentModelProblems(doc: string, model: ContentModel): string[] {
  const tree = elementTree(doc);
  const keys = tree.map((el) => contentKey(el.tag));
  const contents = contentsReader(doc);
  const found = new Set<string>();
  let more = 0;
  const add = (what: string) => {
    if (found.has(what)) return;
    if (found.size < 5) found.add(what);
    else more++;
  };
  tree.forEach((el, i) => {
    const key = keys[i] as string;
    const parentKey = el.parent < 0 ? '' : (keys[el.parent] as string);
    const place = parentKey === '' ? 'at the top of the document' : `in ${named(parentKey)}`;
    const allowed = Object.hasOwn(model, key) ? model[key] : undefined;
    if (!allowed) {
      add(`${named(key)} ${place}, an element the templates do not write`);
      return;
    }
    if (!allowed.parents.includes(parentKey)) add(`${named(key)} ${place}, where the templates do not put it`);
    for (const [attr, value] of Object.entries(el.tag.attrs)) {
      if (attr === 'class' || allowed.attrs.includes(attr) || allowed.attrs.includes(`${attr}=${value}`)) continue;
      add(`${named(key)} with the attribute ${attr}${value === '' ? '' : `="${value.slice(0, 40)}"`}, which the templates do not write on it`);
    }
    if (!allowed.text && holdsText(contents, el.tag)) add(`text directly in ${named(key)}, where the templates write none`);
  });
  if (more > 0) found.add(`${more} more elements, attributes or texts outside the templates' content model`);
  return [...found];
}

/**
 * The content model a set of pages uses, as given: for tests, which pin their own pages' markup as
 * the real checks pin the templates' (PAGE_CONTENT_MODEL).
 */
export function contentModelOf(docs: readonly string[]): ContentModel {
  const model: Record<string, { attrs: Set<string>; parents: Set<string>; text: boolean }> = {};
  for (const doc of docs) {
    const tree = elementTree(doc);
    const keys = tree.map((el) => contentKey(el.tag));
    const contents = contentsReader(doc);
    tree.forEach((el, i) => {
      const key = keys[i] as string;
      const entry = model[key] ?? (model[key] = { attrs: new Set(), parents: new Set(), text: false });
      for (const attr of Object.keys(el.tag.attrs)) if (attr !== 'class') entry.attrs.add(attr);
      entry.parents.add(el.parent < 0 ? '' : (keys[el.parent] as string));
      if (holdsText(contents, el.tag)) entry.text = true;
    });
  }
  return Object.fromEntries(Object.entries(model).map(([key, entry]) => [key, { attrs: [...entry.attrs], parents: [...entry.parents], text: entry.text }]));
}

/**
 * Every rule in site.css that sets display, as it writes them: a test reads the style sheet and
 * holds the two to each other. An element whose display is a block, a row or a grid parts the words
 * around it, whatever its tag; so does each item of a flex or grid row (layoutParts).
 */
export const PAGE_LAYOUT: readonly { selector: string; display: string }[] = [
  { selector: '.topbar .wrap', display: 'flex' },
  { selector: '.brand', display: 'inline-flex' },
  { selector: '.brand-mark', display: 'block' },
  { selector: '.nav-cta', display: 'inline-flex' },
  { selector: '.crumbs ol', display: 'flex' },
  { selector: '.facts', display: 'grid' },
  { selector: '.steps', display: 'grid' },
  { selector: '.step', display: 'flex' },
  { selector: '.link-grid', display: 'grid' },
  { selector: '.league-nav', display: 'flex' },
  { selector: '.league-nav a', display: 'inline-block' },
  { selector: '.join-label', display: 'block' },
  { selector: '.pill', display: 'flex' },
  { selector: '.send', display: 'grid' },
  { selector: '.pill.done .send', display: 'none' },
  { selector: '.footer-row', display: 'flex' },
  { selector: '.footer nav', display: 'flex' },
];

/** Displays that lay an element out as a box of its own, apart from the words around it. */
const BLOCK_LEVEL = new Set(['block', 'flex', 'grid', 'list-item', 'table', 'flow-root']);
/** Displays whose children are each a box of their own (flex and grid items). */
const ROWS = new Set(['flex', 'grid', 'inline-flex', 'inline-grid']);

interface Compound {
  name: string | null;
  classes: string[];
}

/** A selector of PAGE_LAYOUT as compounds (a tag and classes, or classes), outermost first. */
function compounds(selector: string): Compound[] {
  return selector.trim().split(/\s+/).map((part) => {
    const m = /^([a-z][a-z0-9]*)?((?:\.[-\w]+)*)$/.exec(part);
    if (!m) throw new Error(`PAGE_LAYOUT: a selector these checks do not read: "${selector}"`);
    return { name: m[1] ?? null, classes: (m[2] ?? '').split('.').filter(Boolean) };
  });
}

const LAYOUT_RULES = PAGE_LAYOUT.map((r, order) => {
  const parts = compounds(r.selector);
  const specificity = parts.reduce((sum, c) => sum + c.classes.length * 1000 + (c.name ? 1 : 0), 0);
  return { parts, specificity, order, display: r.display };
});

function matches(c: Compound, tag: Tag, classes: readonly string[]): boolean {
  return (c.name === null || c.name === tag.name) && c.classes.every((name) => classes.includes(name));
}

/**
 * The display site.css gives each element of a document (PAGE_LAYOUT, by specificity and order),
 * or undefined where it sets none. One pass: whether an ancestor matches each part of a selector is
 * carried down from parent to child.
 */
function layoutDisplays(tree: readonly Element[]): (string | undefined)[] {
  const classes = tree.map((el) => classList(el.tag));
  // For each rule, for each element: a bit for each leading part of the selector matched by the
  // element or an ancestor, in order.
  const carried = LAYOUT_RULES.map(() => new Uint32Array(tree.length));
  return tree.map((el, i) => {
    let best: (typeof LAYOUT_RULES)[number] | undefined;
    LAYOUT_RULES.forEach((r, k) => {
      const bits = carried[k] as Uint32Array;
      const above = el.parent < 0 ? 0 : (bits[el.parent] as number);
      let own = above;
      r.parts.forEach((c, j) => {
        if (j < r.parts.length - 1 && matches(c, el.tag, classes[i] as string[]) && (j === 0 || (above & (1 << (j - 1))) !== 0)) own |= 1 << j;
      });
      bits[i] = own;
      const last = r.parts.length - 1;
      const subject = matches(r.parts[last] as Compound, el.tag, classes[i] as string[]) && (last === 0 || (above & (1 << (last - 1))) !== 0);
      if (subject && (!best || r.specificity > best.specificity || (r.specificity === best.specificity && r.order > best.order))) best = r;
    });
    return best?.display;
  });
}

/**
 * The tags of a generated page that part the words around them as site.css lays the page out,
 * whatever their names: an element it lays out as a block, row or grid (`<span class="join-label">`),
 * and each item of a flex or grid row (each link in the footer's row), at its start and end tags. The
 * page's text is read so too (Layout), as well as by tag name.
 */
export function layoutParts(doc: string): Set<number> {
  const tree = elementTree(doc);
  const displays = layoutDisplays(tree);
  const parted = new Set<number>();
  tree.forEach((el, i) => {
    const display = displays[i];
    const row = el.parent >= 0 && ROWS.has(displays[el.parent] ?? '');
    if (!row && !BLOCK_LEVEL.has(display ?? '')) return;
    parted.add(el.tag.start);
    if (el.closer >= 0) parted.add(el.closer);
  });
  return parted;
}
