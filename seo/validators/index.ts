/**
 * The validators (spec 4.2): checks every published file before it ships. CI runs them on every
 * pull request (npm run validate), and the deploy runs them again, so a failing page blocks both
 * the merge and the deploy. Only Ayaan merges changes to seo/validators/ (PROTECTED_PATHS).
 *
 * Which files each check covers:
 * - every published file: marketplace names and sites; binary files must be of a known type;
 * - every page: internal links, links to marketplace sites, repeated titles and H1s, structured
 *   data;
 * - generated pages: prices, untraced numbers, placeholders, off-site links, canonical, robots,
 *   markup that hides text from these checks, and the call to action;
 * - other generated text files (sitemaps, robots.txt, llms.txt, Markdown, SVG pictures): prices,
 *   untraced numbers and placeholders, and their links (off-site, missing, or a second call to
 *   action); the site's scripts carry no price; a text file of a kind these checks cannot read is
 *   a finding until a reader exists for it;
 * - the landing page and its files are copied unchanged and keep the demo (agreed Dec 4), so
 *   their prices are pinned to the agreed demo figures (LANDING_DEMO_PRICES) and their numbers are
 *   not checked;
 * - the legal pages (LEGAL_PAGES) are copied unchanged too and checked as legal text: their dollar
 *   figures are pinned (LEGAL_PRICES), their numbers (dates, sections, days, ages) are not traced,
 *   and they get the other page checks (legalFindings lists the differences); other files in their
 *   folders are checked as generated text files.
 */

import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { Cta } from '../gates.ts';
import { LANDING_FILES, SITE } from '../site.ts';
import { type ContentModel, contentModelProblems, layoutParts, PAGE_CONTENT_MODEL } from './content-model.ts';
import { type Contents, comments, contentsReader, decodeEntities, elementRanges, elementTree, firstElementText, hasBareLessThan, isBlock, isUrlValue, type Layout, type Markup, markedText, markupOf, normalizeText, pageUnreadReferences, PICTURE_MARK, partedText, readableAttributes, scriptBodies, scripts, startTags, stripTags, styleBodies, type Tag, unclosedTag, UNDRAWN, visibleText, VOID } from './html.ts';
import { BANNED_DOMAINS, BANNED_HOST_LABELS, BANNED_NAMES, OUTBOUND_HOSTS } from './marketplaces.ts';

export const CHECKS = [
  'marketplace',
  'price',
  'number',
  'placeholder',
  'link',
  'title',
  'canonical',
  'robots',
  'schema',
  'sitemap',
  'event',
  'cta',
  'markup',
  'file',
  'budget',
] as const;
export type CheckId = (typeof CHECKS)[number];

export interface Finding {
  check: CheckId;
  /** The page or file, e.g. "/teams/golden-state-warriors/". */
  where: string;
  message: string;
}

export interface SitePage {
  /** "/" for the landing page, "/teams/golden-state-warriors/" for a hub. */
  path: string;
  /** "landing", "legal", a generated page type (team_hub, guide, event, ...), or "unknown". */
  type: string;
  html: string;
}

export interface Site {
  pages: SitePage[];
  /** Every published text file by its path ("/assets/waitlist.js"), for the name check. */
  textFiles: Map<string, string>;
  /** Every published file's path, text or not, for the link and file checks. */
  files: Set<string>;
  /**
   * The sha256 of each published file's bytes (readSite), for the pinned pictures (PAGE_PICTURES,
   * PREVIEW_PICTURES, SCHEMA_PICTURES): a listed raster picture missing here is a finding.
   */
  fileSha256?: Map<string, string>;
}

export interface ValidationContext {
  cta: Cta;
  /** The build's year: the footer's copyright year is the one number every page may carry. */
  year: number;
  /** Strings from the sourced data (team, venue and city names): numbers inside them are traced. */
  tracedStrings: readonly string[];
  /** Price snapshots a page may cite (data-snapshot). None exist until price data has permission. */
  permittedSnapshots: readonly string[];
  /** The legal pages' pinned text, by path: LEGAL_PAGE_SHA256 unless a test sets its own. */
  legalSha256?: Readonly<Record<string, string>>;
  /** The site's style sheets and scripts, pinned by path: ASSET_SHA256 unless a test sets its own. */
  assetSha256?: Readonly<Record<string, string>>;
  /** The SVG pictures a generated page may draw, by sha256: PAGE_SVG_SHA256 unless a test sets its own. */
  pageSvgSha256?: Readonly<Record<string, string>>;
  /** The listed picture files' sha256, by path: the pins in PAGE_PICTURES, PREVIEW_PICTURES and SCHEMA_PICTURES unless a test sets its own. */
  pictureSha256?: Readonly<Record<string, string>>;
  /** The markup generated pages may hold: PAGE_CONTENT_MODEL (seo/validators/content-model.ts) unless a test sets its own. */
  contentModel?: ContentModel;
}

/**
 * The site's style sheets and scripts (seo/assets/, published under /assets/), by the sha256 of each
 * as Ayaan merged it. A style sheet can hide, move or write text and a script can change a page
 * after these checks read it, so neither changes, and no other is published, without a change to
 * seo/validators/ that he merges. To change one, edit it, run `npm run validate`, and put the
 * sha256 the finding prints here. Line endings do not count.
 */
export const ASSET_SHA256: Readonly<Record<string, string>> = {
  '/assets/site.css': 'f3ecebe32990059d6e82f1df3c3513bb6e05eeca6d87ec18260a90a27a618500',
  '/assets/waitlist.js': '1d6d036eb179a28a997c49696fb3188dd6ab72774a68b5bcbc1e0eeb3d760bea',
};

/** The sha256 a pin holds for a text file: its bytes as UTF-8, with CRLF line endings read as LF. */
export function pinHash(text: string): string {
  return createHash('sha256').update(text.replace(/\r\n?/g, '\n'), 'utf8').digest('hex');
}

/** Billett's text line (spec 7), for the "Text Billett" call to action. */
export const SMS_NUMBER = '+12255448890';

/** The hosts that are Billett itself. */
export const BILLETT_HOSTS: readonly string[] = ['billett.app', 'www.billett.app', 'app.billett.app'];

/**
 * The landing page's demo figures (agreed Dec 4, 2026): the only prices it may show. Any other
 * price on it is a finding. The demo is to be labelled as an example (#16).
 */
export const LANDING_DEMO_PRICES: readonly string[] = ['$109', '$140', '$218'];

/**
 * The legal pages (Terms, Privacy, Refunds; merged Dec 6, 2026): written by hand and copied
 * unchanged, like the landing page. A page is read as one only at these addresses, from a file the
 * build copies (LANDING_FILES) and does not generate.
 */
export const LEGAL_PAGES: readonly string[] = ['/terms/', '/privacy/', '/refunds/'];

/**
 * The dollar figures the legal pages may show, as merged on Dec 6, 2026 (the first-order limit,
 * the larger-order thresholds, the service fee's fixed part, the example teaser and the liability
 * floor). Any other price on them is a finding, so a new figure is added here, in a change Ayaan
 * merges.
 */
export const LEGAL_PRICES: readonly string[] = ['$750', '$2,000', '$4,000', '$0.30', '$113', '$100'];

/**
 * The exact text of each legal page, as Ayaan merged it: the sha256 of its file. A legal page and
 * its markup change only with his merge: a changed page fails until its new sha256 is written here,
 * in a change to seo/validators/ that he merges himself (the loop never merges those). The checks
 * in legalFindings still run on every version, to catch a mistake before he reads it.
 */
export const LEGAL_PAGE_SHA256: Readonly<Record<string, string>> = {
  '/terms/': '1ab64106869907bac6197f3ea8b0205986a1e2858c1ea5c54f901d560ce3c117',
  '/privacy/': 'aca162e5f0f2006beaddc8888508d3a30dac8efb5fef4d49c740a6cc24da085a',
  '/refunds/': 'dcd01b7e0f4e151946d5a6da1a29a9de0530fa2ebef89840e2c127e274628c3f',
};

/** Sites the legal pages may link to: the Google user-data policy the privacy page cites for Google sign-in. */
export const LEGAL_OUTBOUND_HOSTS: readonly string[] = ['developers.google.com'];

/** Binary files the site may publish. Every other file is read as text, or is a finding. */
export const BINARY_TYPES: readonly string[] = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'mp4', 'webm', 'mov', 'm4v', 'mp3', 'woff', 'woff2'];

/**
 * Pages a browser reads as XML (the host serves .xhtml and .xht as application/xhtml+xml): there an
 * element in another namespace has no style, so its <p>s part no words. The checks read HTML only,
 * so only .html and .htm files are pages, and these are a file finding wherever they are.
 */
const XHTML_FILE = /\.xht(?:ml)?$/i;

/** Whether a file is one of the landing page's own, copied unchanged (LANDING_FILES in seo/site.ts). */
export function isLandingFile(file: string): boolean {
  return LANDING_FILES.some((name) => file === `/${name}` || file.startsWith(`/${name}/`));
}

export function validateSite(site: Site, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];
  const pageFiles = new Set(site.pages.map((page) => (page.path.endsWith('/') ? `${page.path}index.html` : page.path)));
  // How each page's style sheet lays it out, beyond its tags' names: a generated page's words part
  // where site.css lays out a block or a row's items (layoutParts); a legal page's table cells are
  // read joined too, since its own style sheet can draw them with no gap.
  const layouts = new Map<string, Layout>();
  for (const page of site.pages) {
    const file = page.path.endsWith('/') ? `${page.path}index.html` : page.path;
    if (page.type === 'legal') layouts.set(file, { joinCells: true });
    else if (page.type !== 'landing') layouts.set(file, { parted: layoutParts(page.html) });
  }
  for (const [file, text] of site.textFiles) {
    findings.push(...marketplaceFindings(file, text, layouts.get(file)));
    if (!pageFiles.has(file)) findings.push(...textFileFindings(file, text, site, ctx));
  }
  for (const file of site.files) {
    if (XHTML_FILE.test(file)) {
      findings.push({ check: 'file', where: file, message: 'is a page a browser reads as XML (.xhtml, .xht), where markup can join or hide words these checks read as HTML: write .html' });
      continue;
    }
    if (site.textFiles.has(file)) continue;
    const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase() ?? '';
    // readSite reads no file with a NUL byte as text: a browser drops a NUL from a page's text, so the words around it join.
    if (/^(?:html?|css|[cm]?js|xml|txt|md|svg|json)$/.test(ext)) findings.push({ check: 'file', where: file, message: 'holds a NUL byte, so the checks do not read it as text (a browser drops a NUL from a page\'s text, joining the words around it)' });
    else if (!BINARY_TYPES.includes(ext)) findings.push({ check: 'file', where: file, message: `a binary file of a type the validators cannot read (allowed: ${BINARY_TYPES.join(', ')})` });
  }
  findings.push(...pictureFileFindings(site, ctx));
  for (const page of site.pages) {
    const ld = structuredData(page);
    findings.push(...ld.findings, ...linkFindings(page, site, ld.urls));
    if (page.type === 'landing') {
      findings.push(...landingCtaFindings(page), ...landingPriceFindings(page.path, page.html), ...canonicalFindings(page, false));
      // Its words are read for marketplace names, so it too writes only references they decode.
      const refs = referenceProblem(page.html);
      if (refs) findings.push({ check: 'markup', where: page.path, message: `has ${refs}` });
      continue;
    }
    findings.push(...schemaPictureFindings(page, ld.pictures));
    if (page.type === 'legal') {
      findings.push(...legalFindings(page, site, ctx, ld));
      continue;
    }
    const layout = layouts.get(page.path.endsWith('/') ? `${page.path}index.html` : page.path) ?? {};
    findings.push(
      ...contentFindings(page, ctx, ld.texts, layout),
      ...contentModelProblems(page.html, ctx.contentModel ?? PAGE_CONTENT_MODEL).map((what) => ({ check: 'markup' as CheckId, where: page.path, message: `has ${what} (generated pages hold only the markup the templates write: PAGE_CONTENT_MODEL in seo/validators/content-model.ts)` })),
      ...canonicalFindings(page, true),
      ...robotsFindings(page),
      ...structureFindings(page),
      ...markupFindings(page, false, ctx.assetSha256 ?? ASSET_SHA256, ctx.pageSvgSha256 ?? PAGE_SVG_SHA256),
      ...ctaFindings(page, ctx.cta, ld),
      ...eventFindings(page, ld.mainTypes, ctx),
    );
  }
  findings.push(...duplicateFindings(site.pages), ...sitemapFindings(site));
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Marketplace names and sites: every published file, all of it (text, attributes, scripts, data)
// ---------------------------------------------------------------------------------------------

/** What may join the words of a banned name: nothing, or spaces, dashes of any kind, dots, underscores, middle dots. */
const JOINER = '[\\s\\p{Pd}_.·]*';
const JOINERS = /[\s\p{Pd}_.·]/gu;
const NAME_RES = BANNED_NAMES.map((name) => ({
  name,
  re: new RegExp(`(?<![\\p{L}\\p{N}])${name.split(/\s+/).map(escapeRe).join(JOINER)}(?![\\p{L}\\p{N}])`, 'iu'),
}));

/**
 * Base64 pictures and fonts are pixels and glyphs, not words: their payloads are dropped, up to
 * the first character base64 cannot hold (a quote, a bracket, a space), so words after one are
 * still read. Every other data: payload is decoded and read. Browsers drop tabs and line breaks
 * inside a link, so those are dropped too before a payload is read.
 */
const RASTER_DATA = /data:(?:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon)|font\/[a-z0-9.+-]+|application\/(?:x-)?font-[a-z0-9.+-]+|application\/vnd\.ms-fontobject);base64,[a-z0-9+/=\t\n\r]+/gi;
/** Where a data: link may start, and its type there: dataPayloads reads the rest. */
const DATA_START = /data:/gi;
const DATA_TYPE = /[a-z]+\/[a-z0-9.+-]+/iy;
/** What a base64 payload holds: it runs to the first character base64 cannot hold. */
const BASE64_CHAR = /[a-z0-9+/=\s]/i;

/**
 * The decoded payloads of the data: links in a text (RASTER_DATA's taken out): each link's type,
 * its parameters (";charset=utf-8", ";base64": any text without a "," or '"', each after a ";") and
 * a ",", then its payload. A base64 one runs to the first character base64 cannot hold; any other
 * runs to the double quote that closes its attribute (it may hold spaces, "<", "'" and line breaks)
 * and is percent-decoded. Each is read once, the base64 ones and the others apart, in order, and a
 * link inside the payload before it is part of that payload. One pass: the "," or '"' that ends a
 * link's parameters is looked for once, however many links start before it.
 */
function dataPayloads(text: string): string[] {
  const base64: string[] = [];
  const plain: string[] = [];
  // The first "," or '"' at or after where one was last looked for: links are found in order.
  let stop = -1;
  // Where the last base64 payload, and the last other one, ends.
  let base64End = 0;
  let plainEnd = 0;
  for (const m of text.matchAll(DATA_START)) {
    // A link can start inside the type of the one before it ("data:a/bdata:a/b,x"), so each "data:" is tried.
    const at = m.index ?? 0;
    DATA_TYPE.lastIndex = at + m[0].length;
    if (!DATA_TYPE.test(text)) continue;
    const params = DATA_TYPE.lastIndex;
    if (text[params] !== ',' && text[params] !== ';') continue;
    if (stop < params) for (stop = params; stop < text.length && text[stop] !== ',' && text[stop] !== '"'; ) stop++;
    if (text[stop] !== ',') continue;
    const isBase64 = stop - params >= 7 && text.slice(stop - 7, stop).toLowerCase() === ';base64';
    if (isBase64 && at >= base64End) {
      let end = stop + 1;
      while (end < text.length && BASE64_CHAR.test(text[end] as string)) end++;
      if (end > stop + 1) {
        base64.push(Buffer.from(text.slice(stop + 1, end).replace(/\s/g, ''), 'base64').toString('utf8'));
        base64End = end;
      }
    }
    if (at >= plainEnd) {
      const quote = text.indexOf('"', stop + 1);
      const end = quote < 0 ? text.length : quote;
      if (end > stop + 1) {
        if (!isBase64) plain.push(percentDecode(text.slice(stop + 1, end).replace(/[\t\n\r]/g, '')));
        plainEnd = end;
      }
    }
  }
  return [...base64, ...plain];
}

const URL_IN_TEXT = /(?:https?:)?\/\/[^\s"'<>()\\`,]+/gi;

/** Cyrillic and Greek letters that look like Latin ones, read as Latin: "SеatGeek" with a Cyrillic "е" is SeatGeek. */
const LOOKALIKES: Record<string, string> = {
  а: 'a', в: 'b', е: 'e', к: 'k', м: 'm', н: 'h', о: 'o', р: 'p', с: 'c', т: 't', у: 'y', х: 'x', і: 'i', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ӏ: 'l', ԛ: 'q', ԝ: 'w', ɡ: 'g',
  А: 'A', В: 'B', Е: 'E', К: 'K', М: 'M', Н: 'H', О: 'O', Р: 'P', С: 'C', Т: 'T', Х: 'X', І: 'I', Ј: 'J', Ѕ: 'S',
  α: 'a', ε: 'e', ι: 'i', κ: 'k', ν: 'v', ο: 'o', ρ: 'p', τ: 't', υ: 'u', χ: 'x',
  Α: 'A', Β: 'B', Ε: 'E', Ζ: 'Z', Η: 'H', Ι: 'I', Κ: 'K', Μ: 'M', Ν: 'N', Ο: 'O', Ρ: 'P', Τ: 'T', Υ: 'Y', Χ: 'X',
};
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKES).join('')}]`, 'g');

/** Percent escapes decoded, as UTF-8 where they form it, byte by byte where they do not. */
function percentDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text.replace(/%([0-9a-f]{2})/gi, (_whole, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
  }
}

/** JavaScript, JSON and CSS escapes decoded, so "StubHub" and "Stub\48 ub" read as words. */
export function decodeEscapes(text: string): string {
  const cp = (hex: string, whole: string) => {
    const code = Number.parseInt(hex, 16);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  };
  return text
    .replace(/\\u\{([0-9a-f]{1,6})\}|\\u([0-9a-f]{4})|\\x([0-9a-f]{2})/gi, (whole, a?: string, b?: string, c?: string) => cp(a ?? b ?? c ?? '', whole))
    .replace(/\\([0-9a-f]{1,6})\s?/gi, (whole, hex: string) => cp(hex, whole));
}

/**
 * The ways a file can be read: as written and as rendered, each decoded and normalised, with the
 * decoded payloads of its data: links (inline pictures, documents) added.
 */
function readings(text: string, sep = ' ', joinReplaced = false): string[] {
  const kept = text.replace(RASTER_DATA, ' ');
  const raw = [kept, ...dataPayloads(kept)].join('\n');
  return [raw, stripTags(raw, sep, joinReplaced)].map((view) => fold(normalizeText(decodeEscapes(decodeEntities(view)))));
}

/** Lookalike letters read as the Latin letters they imitate. */
function fold(text: string): string {
  return text.replace(LOOKALIKE_RE, (c) => LOOKALIKES[c] ?? c);
}

/** The banned domain or host label a link's host carries, or null. */
export function bannedHost(host: string): string | null {
  const h = host.toLowerCase().replace(/\.$/, '');
  for (const domain of BANNED_DOMAINS) if (h === domain || h.endsWith(`.${domain}`)) return domain;
  for (const label of h.split('.').map((l) => l.replace(/-/g, ''))) if (BANNED_HOST_LABELS.includes(label)) return label;
  return null;
}

function hostOf(ref: string, base: string | URL = SITE.origin): string | null {
  try {
    const url = new URL(ref, base);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : null;
  } catch {
    return null;
  }
}

/**
 * The banned domains a run of host characters names: "www.stubhub.com" and "stubhub.com.example"
 * name stubhub.com; "notstubhub.com" and "stubhub.com-x" do not. Read token by token, in one pass.
 */
function domainsIn(view: string): { domain: string; run: string }[] {
  const found: { domain: string; run: string }[] = [];
  for (const m of view.matchAll(/[a-z0-9.-]+/gi)) {
    const run = m[0].toLowerCase();
    for (const domain of BANNED_DOMAINS) {
      for (let at = run.indexOf(domain); at >= 0; at = run.indexOf(domain, at + 1)) {
        const after = run[at + domain.length];
        if ((at === 0 || run[at - 1] === '.') && (after === undefined || after === '.')) {
          found.push({ domain, run: m[0] });
          break;
        }
      }
    }
  }
  return found;
}

export function marketplaceFindings(where: string, text: string, layout?: Layout): Finding[] {
  const findings: Finding[] = [];
  // Also with pictures and controls joined: one drawn with no size shows the words around it as one.
  // And as a browser shows it, scripts and styles out: "Tick<script>...</script>Pick" shows "TickPick".
  // And as the page's style sheet lays it out, where one is known: "TickPick<span class="join-label">"
  // shows "TickPick" apart from the words after it.
  const laidOut = layout ? [visibleText(text, [], false, layout), visibleText(text, [], true, layout)] : [];
  const shown = [visibleText(text), visibleText(text, [], true), ...laidOut].map((view) => fold(normalizeText(decodeEscapes(view))));
  const views = [...readings(text), ...readings(text, ' ', true).slice(1), ...shown, ...rowTexts(text).map((row) => fold(normalizeText(decodeEscapes(row))))];
  const named = new Set<string>();
  for (const { name, re } of NAME_RES) {
    const m = views.map((view) => re.exec(view)).find(Boolean);
    // "StubHub" matches both "StubHub" and "Stub Hub" on the list: report the name once.
    const key = m?.[0].toLowerCase().replace(JOINERS, '');
    if (!m || !key || named.has(key)) continue;
    named.add(key);
    findings.push({ check: 'marketplace', where, message: `names a marketplace: "${m[0]}" (${name})` });
  }
  const reported = new Set<string>();
  for (const { domain, run } of views.flatMap(domainsIn)) {
    if (reported.has(domain)) continue;
    reported.add(domain);
    findings.push({ check: 'marketplace', where, message: `names or links a marketplace site: "${run}" (${domain})` });
  }
  for (const view of views) {
    for (const m of view.matchAll(URL_IN_TEXT)) {
      const host = hostOf(m[0]);
      const banned = host ? bannedHost(host) : null;
      if (!host || !banned || reported.has(banned) || [...reported].some((d) => host === d || host.endsWith(`.${d}`))) continue;
      reported.add(banned);
      findings.push({ check: 'marketplace', where, message: `links a marketplace site: "${m[0]}" (host ${host})` });
    }
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Structured data: parses, has a schema.org type, carries no price; its words and links are read
// ---------------------------------------------------------------------------------------------

const PRICE_KEYS = /^(?:offers|price|lowprice|highprice|pricespecification|pricecurrency|pricerange|minprice|maxprice)$/i;
const ID_KEYS = new Set(['@context', '@type', '@id', '@vocab']);

/** Picture and video sizes in structured data: pixels, not claims. */
const MEDIA_TYPES = /^(?:ImageObject|VideoObject|MediaObject)$/;
const PIXELS = /^\d+(?:\s*px)?$/i;
/** Keys whose values are code for machines (CSS selectors, XPath), not words a reader sees. */
const CODE_KEYS = new Set(['cssSelector', 'xpath']);

interface StructuredData {
  findings: Finding[];
  /** Strings and numbers a search result may show, for the price, number and placeholder checks. */
  texts: string[];
  /** Links, for the link checks. */
  urls: string[];
  /** The pictures it names (PICTURE_KEY, PICTURE_TYPE), as written, for SCHEMA_PICTURES. */
  pictures: string[];
  /** The types of what each block is about (each item, @graph member, mainEntity and about), for the event check. */
  mainTypes: string[];
}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function typesOf(value: unknown): string[] {
  return isObject(value) ? [value['@type']].flat().filter((t): t is string => typeof t === 'string') : [];
}

/** A list position as schema.org writes it: a whole number, or a string of digits. */
function positionOf(value: unknown): number | null {
  if (typeof value === 'number' && Number.isInteger(value)) return value;
  return typeof value === 'string' && /^\d{1,3}$/.test(value.trim()) ? Number(value) : null;
}

/** A picture's size: a whole number, "1024", "1024 px", or a QuantitativeValue in pixels (unit E37, or none). */
function isPixels(value: unknown): boolean {
  if (typeof value === 'number') return Number.isInteger(value) && value >= 0;
  if (typeof value === 'string') return PIXELS.test(value.trim());
  if (!isObject(value) || !typesOf(value).includes('QuantitativeValue')) return false;
  const extra = Object.keys(value).filter((k) => !['@type', 'value', 'unitCode', 'unitText'].includes(k));
  const unit = value.unitCode ?? 'E37';
  return extra.length === 0 && unit === 'E37' && (value.unitText === undefined || value.unitText === 'px') && (typeof value.value === 'number' || typeof value.value === 'string') && isPixels(value.value);
}

function structuredData(page: SitePage): StructuredData {
  const out: StructuredData = { findings: [], texts: [], urls: [], pictures: [], mainTypes: [] };
  const add = (message: string, check: CheckId = 'schema') => out.findings.push({ check, where: page.path, message });
  for (const body of scriptBodies(page.html, 'application/ld+json')) {
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch (err) {
      add(`structured data does not parse: ${err instanceof Error ? err.message : err}`);
      continue;
    }
    for (const item of Array.isArray(data) ? data : [data]) {
      const obj = item as Json | null;
      const context = typeof obj?.['@context'] === 'string' && /^https?:\/\/schema\.org\/?$/.test(obj['@context'] as string);
      const typed = typeof obj?.['@type'] === 'string' || Array.isArray(obj?.['@type']) || Array.isArray(obj?.['@graph']);
      if (!context || !typed) add('structured data needs "@context": "https://schema.org" and an "@type" (or "@graph")');
      const main = [obj, ...(Array.isArray(obj?.['@graph']) ? (obj['@graph'] as unknown[]) : [])];
      for (const node of main) {
        out.mainTypes.push(...typesOf(node));
        for (const entity of [isObject(node) ? [node.mainEntity, node.about] : []].flat(2)) out.mainTypes.push(...typesOf(entity));
      }
    }
    // List positions that run 1, 2, 3 within their list are step numbers, not claims.
    const listed = new Set<Json>();
    const walk = (value: unknown, key: string, at: string): void => {
      if (PRICE_KEYS.test(key)) return void add(`structured data carries price data (${at}), which no permitted snapshot traces`, 'price');
      if (Array.isArray(value)) {
        const items = value.filter(isObject).filter((v) => 'position' in v);
        if (items.length > 0) {
          if (items.length === value.length && items.every((v, i) => positionOf(v.position) === i + 1)) for (const v of items) listed.add(v);
          else add(`structured data list positions (${at}) must run 1, 2, 3, one to an item`, 'number');
        }
        value.forEach((v, i) => walk(v, key, `${at}[${i}]`));
      } else if (isObject(value)) {
        if (positionOf(value.position) === 1 && !listed.has(value)) listed.add(value);
        const media = typesOf(value).some((t) => MEDIA_TYPES.test(t));
        for (const [k, v] of Object.entries(value)) {
          if (k === 'position' && listed.has(value)) continue;
          if (media && (k === 'width' || k === 'height') && isPixels(v)) continue;
          walk(v, k, at ? `${at}.${k}` : k);
        }
      } else if (ID_KEYS.has(key)) {
        return;
      } else if (CODE_KEYS.has(key) && typeof value === 'string' && !/[$€£¥₹₩₽¢]/u.test(value)) {
        // A speakable section's selector ("h1", ".lede") points at the page; it shows nothing.
        return;
      } else if (typeof value === 'string') {
        // schema.org's own terms (https://schema.org/EventScheduled) are vocabulary, not links.
        if (/^https?:\/\/schema\.org\/[A-Za-z]+$/.test(value.trim())) return;
        (isUrlValue(value) ? out.urls : out.texts).push(key === 'copyrightYear' ? `© ${value}` : value);
      } else if (typeof value === 'number') {
        // A copyright year reads as the footer's does: the build's year passes, any other is a finding.
        out.texts.push(key === 'copyrightYear' ? `© ${value}` : String(value));
      }
    };
    walk(data, '', '');
    if (schemaPictures(data, out.pictures)) add('structured data sets its own @context inside an item, which can rename its keys (a picture under another name): only an item\'s "@context": "https://schema.org" is read');
  }
  return out;
}

/**
 * Keys whose value is a picture, or holds one, at any depth: schema.org's image, logo, photo,
 * thumbnail, thumbnailUrl, screenshot, primaryImageOfPage, video, audio, associatedMedia, trailer,
 * hasMap, contentUrl, embedUrl and encoding, under any prefix ("schema:logo") and any other key
 * that names a picture ("heroImage", "iconUrl").
 */
const PICTURE_KEY = /image|logo|photo|thumbnail|screenshot|video|audio|media|icon|trailer|map|^(?:contenturl|embedurl|encodings?)$/i;
/** schema.org's media objects (ImageObject, VideoObject, AudioObject, MediaObject and their kinds): their links are pictures, whatever key holds them. */
const PICTURE_TYPE = /Object(?:Snapshot)?$|^(?:3DModel|Barcode)$/;
/** Keys in a picture's structured data that hold words or facts about it, not a link to it. */
const PICTURE_WORD_KEYS = new Set(['name', 'alternateName', 'caption', 'description', 'headline', 'text', 'abstract', 'creditText', 'copyrightNotice', 'encodingFormat', 'fileFormat', 'inLanguage', 'uploadDate', 'datePublished', 'dateCreated', 'dateModified', 'duration', 'contentSize', 'width', 'height', 'unitCode', 'unitText', '@language', '@direction']);

/**
 * Whether a string in a picture's structured data names a picture: a link (an @id included, so a
 * picture is named by its link, not by a reference to another item) or a data: link anywhere, and
 * any value under a key that does not hold words (PICTURE_WORD_KEYS): "image": "media/x.webp".
 * Vocabulary (@type, @context) names none.
 */
function namesPicture(key: string, value: string): boolean {
  if (key === '@type' || key === '@context' || key === '@vocab') return false;
  return isUrlValue(value) || /^\s*data:/i.test(value) || !PICTURE_WORD_KEYS.has(key);
}

/** schema.org's context, as an item states it. */
function isSchemaContext(value: unknown): boolean {
  return typeof value === 'string' && /^https?:\/\/schema\.org\/?$/.test(value);
}

/**
 * The pictures a block of structured data names, added to `pictures` as written: every string
 * that names one (namesPicture) under a picture key (PICTURE_KEY) or in a media object
 * (PICTURE_TYPE), at any depth. A size (width, height) is not a picture's link, but a picture key
 * inside one still is. Returns whether an item inside the block sets its own @context, which can
 * rename a key (only the block's items may, and only to schema.org's). Each value is read once,
 * without recursion, so a deep block is read in time and stack linear in its size.
 */
function schemaPictures(data: unknown, pictures: string[]): boolean {
  const roots = new Set(Array.isArray(data) ? data : [data]);
  const queue: { value: unknown; key: string; picture: boolean }[] = [{ value: data, key: '', picture: false }];
  let renames = false;
  for (let i = 0; i < queue.length; i++) {
    const { value, key, picture } = queue[i] as (typeof queue)[number];
    const inPicture = PICTURE_KEY.test(key) || (picture && key !== 'width' && key !== 'height');
    if (typeof value === 'string') {
      if (inPicture && namesPicture(key, value)) pictures.push(value);
    } else if (Array.isArray(value)) {
      for (const item of value) queue.push({ value: item, key, picture: inPicture });
    } else if (isObject(value)) {
      if ('@context' in value && !roots.has(value) && !isSchemaContext(value['@context'])) renames = true;
      const pictured = inPicture || typesOf(value).some((t) => PICTURE_TYPE.test(t.trim().replace(/^(?:https?:\/\/schema\.org\/|schema:)/, '')));
      for (const [k, v] of Object.entries(value)) queue.push({ value: v, key: k, picture: pictured });
    }
  }
  return renames;
}

/**
 * The pictures a page's structured data names (structuredData: logo, image, thumbnailUrl and the
 * like, at any depth, and the links of a media object), which a search result can show: only those
 * in SCHEMA_PICTURES, on billett.app. A raster picture can show any words, and no check reads one.
 */
function schemaPictureFindings(page: SitePage, pictures: readonly string[]): Finding[] {
  const other = [...new Set(pictures.filter((ref) => !schemaPictureAllowed(ref, page.path)))];
  if (other.length === 0) return [];
  const shown = other.slice(0, 3).map((ref) => `"${ref.slice(0, 60)}"`).join(', ');
  return [{ check: 'markup', where: page.path, message: `has structured data naming a picture no check reads (${shown}${other.length > 3 ? `, and ${other.length - 3} more` : ''}): structured data names only ${Object.keys(SCHEMA_PICTURES).join(', ')} (SCHEMA_PICTURES), by its link` }];
}

/** Whether structured data may name this picture: a file in SCHEMA_PICTURES on billett.app. */
function schemaPictureAllowed(ref: string, pagePath: string): boolean {
  const url = parsed(ref.replace(/[\t\n\r]/g, '').trim(), pagePath);
  return url !== null && onSite(url) && Object.hasOwn(SCHEMA_PICTURES, url.pathname);
}

// ---------------------------------------------------------------------------------------------
// Prices, numbers and placeholders: what a reader sees on a generated page, or a search result
// shows for it
// ---------------------------------------------------------------------------------------------

const PRICE = /[$€£¥₹₩₽¢]\s?\d|\d\s?(?:USD|dollars?|bucks?|cents?)\b|\bUSD\s?\d|\d\s?(?:[¢€£¥₹₩₽]|(?:EUR|GBP|euros?|pounds?)\b)/iu;
const NUMBER_WORDS = 'zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|half';
const SEP = '[\\s\\p{Pd}]+';
/**
 * A number in words and the space after it: "one hundred and twenty-five ". At most 16 words after
 * the first, so a long run of number words ("seven seven seven ...") is read in time linear in its
 * length; a longer number still matches, from a later word.
 */
const SPELLED = `\\b(?:${NUMBER_WORDS})(?:${SEP}(?:${NUMBER_WORDS}|and)){0,16}${SEP}`;
/** "Half off" is a price; "the second half off the bench" is not. */
const SPELLED_PRICE = new RegExp(`${SPELLED}(?:dollars?|bucks?|cents?|usd)\\b|\\bhalf${SEP}(?:the\\s+)?price\\b|\\bhalf(?<!\\b(?:first|second)[\\s\\p{Pd}]+half)${SEP}off\\b`, 'iu');
const SPELLED_PERCENT = new RegExp(`${SPELLED}(?:percent|per\\s+cent)\\b`, 'iu');
const SPELLED_PERCENTS = new RegExp(SPELLED_PERCENT.source, 'giu');
/**
 * Numbers written as words, from two up ("seven titles", "Forty-one home games", "thousands of
 * fans"), ordinals from "fourth" up ("a fifth title") and "twice". "One", "half", "first",
 * "second" and "third" are left out: "one of the best", "the second half", "third period".
 */
const NUMBER_WORD = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:${[
    'zero|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen',
    'twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|dozens?',
    'fourth|fifth|sixth|seventh|eighth|ninth|tenth|eleventh|twelfth|thirteenth|fourteenth|fifteenth|sixteenth|seventeenth|eighteenth|nineteenth',
    'twentieth|thirtieth|fortieth|fiftieth|sixtieth|seventieth|eightieth|ninetieth|hundredth|thousandth|millionth|billionth|twice|thrice',
  ].join('|')})(?![\\p{L}\\p{N}])`,
  'giu',
);
/**
 * Unfilled template text: template markers, slots a draft leaves ("[Venue Name]", "{team}"), and
 * what code prints for a missing value ("undefined", "Invalid Date", "%s"). Markers are matched in
 * the case code writes them, so "Todo" (a word) and "Nan" (a name) pass.
 */
const PLACEHOLDER = /\{\{|\}\}|\[\[|\]\]|\$\{|\b(?:TODO|TBD|TK|FIXME|XXX|PLACEHOLDER|undefined|null|NaN)\b|\[object \w+\]|lorem ipsum|\[[^\]\n]{1,60}\]|\{[A-Za-z_][\w.-]*\}|\bInvalid Date\b|-?\bInfinity\b|%[sdif]\b|\bX{2,}\b/;

/** PLACEHOLDER on a legal page, which no code fills in: "null" and "undefined" are legal English there. */
const LEGAL_PLACEHOLDER = new RegExp(PLACEHOLDER.source.replace('|undefined|null|', '|'));
const LOREM = /lorem ipsum/i;

/** Billett's own number as pages may write it: "+1 (225) 544-8890", "225-544-8890", ... */
export function billettNumberForms(): string[] {
  const d = SMS_NUMBER.replace(/^\+1/, '');
  const [a, b, c] = [d.slice(0, 3), d.slice(3, 6), d.slice(6)];
  return [`+1 (${a}) ${b}-${c}`, `(${a}) ${b}-${c}`, `+1 ${a} ${b} ${c}`, `+1-${a}-${b}-${c}`, `1-${a}-${b}-${c}`, `${a}-${b}-${c}`, `${a}.${b}.${c}`, `${a} ${b} ${c}`, SMS_NUMBER, d];
}

interface Tracer {
  /** Every sourced string, for the number check: "Philadelphia 76ers", "Seven Oaks". */
  all: RegExp | null;
  /** Sourced strings with a digit or currency sign, for the price check: "50 Cent" is a name, "Fifty Bucks" is not. */
  priced: RegExp | null;
  /** "One" before a sourced name holding a price word, in the name's own letter case: "one Bucks game" is no price. */
  oneBefore: RegExp | null;
}
const tracers = new WeakMap<readonly string[], Tracer>();

/** The sourced strings as whole-word patterns in any letter case, longest first. */
function tracer(ctx: ValidationContext): Tracer {
  const hit = tracers.get(ctx.tracedStrings);
  if (hit) return hit;
  const strings = [...new Set([...ctx.tracedStrings, ...billettNumberForms()].map((s) => fold(normalizeText(s))))].filter(Boolean).sort((a, b) => b.length - a.length);
  const pattern = (list: string[]) => (list.length > 0 ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.map(escapeRe).join('|')})(?![\\p{L}\\p{N}])`, 'giu') : null);
  const moneyNames = strings.filter((s) => /\b(?:bucks?|dollars?|cents?|usd)\b/i.test(s));
  const made = {
    all: pattern(strings),
    priced: pattern(strings.filter((s) => /[\p{Nd}$€£¥₹₩₽¢]/u.test(s))),
    oneBefore: moneyNames.length > 0 ? new RegExp(`(?<![\\p{L}\\p{N}])[Oo]ne(?=${SEP}(?:${moneyNames.map(escapeRe).join('|')})(?![\\p{L}\\p{N}]))`, 'gu') : null,
  };
  tracers.set(ctx.tracedStrings, made);
  return made;
}

function blankOut(text: string, re: RegExp | null): string {
  return re ? text.replace(re, ' ') : text;
}

/**
 * The number words a picture or control drawn with no size makes of the words around it
 * ("Se<img>ven", "tw<svg></svg>ice"): in `text` with each PICTURE_MARK taken out, and sourced
 * strings (`all`) out, the matches that run across where a mark was. A word that touches no mark is
 * read where marks part the words, so a sourced name at a picture's edge keeps its own edges
 * ("Fifth Third Park<svg></svg>Orlando").
 */
function joinedNumberWords(text: string, all: RegExp | null): string[] {
  const pieces = text.split(PICTURE_MARK);
  if (pieces.length === 1) return [];
  // Where each mark was in the joined text; a space on each side of one is read once.
  const marks: number[] = [];
  const kept: string[] = [];
  let length = 0;
  let last = '';
  pieces.forEach((piece, i) => {
    const next = i > 0 && last === ' ' && piece.startsWith(' ') ? piece.slice(1) : piece;
    if (i > 0) marks.push(length);
    kept.push(next);
    length += next.length;
    if (next !== '') last = next.at(-1) as string;
  });
  const joined = kept.join('');
  const traced = all ? joined.replace(all, (name) => ' '.repeat(name.length)) : joined;
  const found: string[] = [];
  for (const re of [NUMBER_WORD, SPELLED_PERCENTS]) {
    let k = 0;
    for (const m of traced.matchAll(re)) {
      const start = m.index ?? 0;
      while (k < marks.length && (marks[k] as number) <= start) k++;
      if (k < marks.length && (marks[k] as number) < start + m[0].length) found.push(m[0]);
    }
  }
  return found;
}

/**
 * The price, placeholder and number checks on text a reader sees. `numberText` is the same text
 * with step numbers left out, and each picture's or control's tag read as PICTURE_MARK; the
 * copyright year and sourced strings are taken out here.
 */
function textFindings(where: string, shown: string, shownNumbers: string, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];
  const add = (check: CheckId, message: string) => findings.push({ check, where, message });
  const { all, priced, oneBefore } = tracer(ctx);
  // "sеven" with a Cyrillic "е" reads as "seven".
  const text = fold(shown);
  const numberText = fold(shownNumbers);

  // Prices: sourced names with digits blanked first ("50 Cent"); spelled prices read as written,
  // but for "one" before a sourced name ("one Bucks game").
  const blanked = blankOut(text, priced);
  const price = PRICE.exec(blanked);
  if (price) add('price', `shows a price or dollar figure not traced to a permitted snapshot: "${around(blanked, price.index)}"`);
  else {
    const spelledText = blankOut(text, oneBefore);
    const spelled = SPELLED_PRICE.exec(spelledText);
    if (spelled) add('price', `shows a price or dollar figure not traced to a permitted snapshot: "${around(spelledText, spelled.index)}"`);
  }
  const placeholder = PLACEHOLDER.exec(text) ?? LOREM.exec(text);
  if (placeholder) add('placeholder', `has an unfilled placeholder: "${around(text, placeholder.index)}"`);

  // Numbers: whatever holds a digit or is a number word, once sourced strings and the year are out.
  // A picture or control parts the words around it ("Golden 1 Center<img>Sacramento" keeps its
  // name); drawn with no size it joins them, so a number word made across one counts too.
  const counted = blankOut(numberText.replaceAll(PICTURE_MARK, ' ').replace(/ {2,}/g, ' '), all).split(`© ${ctx.year}`).join(' ');
  const untraced = new Set(counted.split(/\s+/).filter((token) => /\p{Nd}/u.test(token)));
  for (const m of counted.matchAll(NUMBER_WORD)) untraced.add(m[0]);
  const percent = SPELLED_PERCENT.exec(counted);
  if (percent) untraced.add(percent[0]);
  for (const word of joinedNumberWords(numberText, all)) untraced.add(word);
  if (untraced.size > 0) add('number', `has numbers that trace to no source: ${[...untraced].slice(0, 5).map((n) => `"${n}"`).join(', ')}`);
  return findings;
}

/** Meta tags and itemprops that hold a price (og:price:amount, product:price:currency, price). */
function priceTagFindings(where: string, tags: readonly Tag[]): Finding[] {
  const findings: Finding[] = [];
  for (const tag of tags) {
    const key = (tag.name === 'meta' ? (tag.attrs.name ?? tag.attrs.property ?? tag.attrs.itemprop) : tag.attrs.itemprop) ?? '';
    if (/price|amount|currency/i.test(key) && (tag.attrs.content || tag.name !== 'meta')) findings.push({ check: 'price', where, message: `carries price data in ${tag.name === 'meta' ? 'a meta tag' : 'an itemprop'} "${key}", which no permitted snapshot traces` });
  }
  return findings;
}

function contentFindings(page: SitePage, ctx: ValidationContext, ldTexts: readonly string[], layout: Layout = {}): Finding[] {
  const findings: Finding[] = [];
  const add = (check: CheckId, message: string) => findings.push({ check, where: page.path, message });
  const tags = startTags(page.html);

  // Permitted price snapshots: their text is left out of every check here.
  const snapshotSkip: [number, number][] = [];
  const snapTags = tags.filter((tag) => 'data-snapshot' in tag.attrs);
  const snapRanges = elementRanges(page.html, (tag) => 'data-snapshot' in tag.attrs);
  snapTags.forEach((tag, i) => {
    if (ctx.permittedSnapshots.includes(tag.attrs['data-snapshot'] ?? '')) snapshotSkip.push(snapRanges[i] as [number, number]);
    else add('price', `cites price snapshot "${tag.attrs['data-snapshot']}", which is not permitted`);
  });

  // Step numbers: data-trace="ordinal" on the number of each item of a numbered list (<ol><li>),
  // running 1, 2, 3 in each list. Their digits are left out of the number check only.
  const ordinalSkip: [number, number][] = [];
  const traceTags = tags.filter((tag) => 'data-trace' in tag.attrs);
  const traceRanges = elementRanges(page.html, (tag) => 'data-trace' in tag.attrs);
  const lists = elementRanges(page.html, (tag) => tag.name === 'ol');
  const items = elementRanges(page.html, (tag) => tag.name === 'li');
  const byList = new Map<number, { item: number; value: number }[]>();
  traceTags.forEach((tag, i) => {
    const range = traceRanges[i] as [number, number];
    const inner = visibleText(page.html.slice(range[0], range[1]));
    if (tag.attrs['data-trace'] !== 'ordinal') return add('number', `unknown data-trace "${tag.attrs['data-trace']}"`);
    const list = innermost(lists, tag.start);
    const item = innermost(items, tag.start);
    if (!list || !item || item[0] < list[0]) return add('number', `data-trace="ordinal" marks only the number of an item in a numbered list (<ol><li>), not "${inner}"`);
    if (!/^\d{1,2}$/.test(inner)) return add('number', `data-trace="ordinal" must hold a whole number from 1 to 99, not "${inner}"`);
    byList.set(list[0], [...(byList.get(list[0]) ?? []), { item: item[0], value: Number(inner) }]);
    ordinalSkip.push(range);
  });
  for (const marks of byList.values()) {
    const values = marks.map((m) => m.value);
    const oneEach = new Set(marks.map((m) => m.item)).size === marks.length;
    if (!oneEach || values.some((v, i) => v !== i + 1)) add('number', `step numbers (data-trace="ordinal") must run 1, 2, 3, one to an item; found ${values.join(', ')}`);
  }

  findings.push(...priceTagFindings(page.path, tags));

  // Everything a reader sees but permitted snapshots: the page, its readable attributes and its
  // structured data; for the number check, step numbers out too. The page is read by its tags'
  // names, and as its style sheet lays it out (layoutParts): a block or a row's item parts the
  // words around it whatever its tag, so "Seven<span class="join-label">titles" shows "Seven".
  const extra = [...readableAttributes(page.html), ...svgDataTexts(page.html), ...rowTexts(page.html), ...ldTexts].map(normalizeText);
  const laidOut = layout.parted ? [visibleText(page.html, snapshotSkip, false, layout), visibleText(page.html, snapshotSkip, true, layout)] : [];
  const text = [visibleText(page.html, snapshotSkip), visibleText(page.html, snapshotSkip, true), ...laidOut, ...extra].join(' ¦ ');
  const numberSkip: [number, number][] = [...snapshotSkip, ...ordinalSkip];
  const numberText = [markedText(page.html, numberSkip), ...(layout.parted ? [markedText(page.html, numberSkip, layout)] : []), ...extra].join(' ¦ ');
  findings.push(...textFindings(page.path, text, numberText, ctx));
  return findings;
}

/** Where a data:image/svg+xml link starts, in any letter case (svgPayloads reads the rest). */
const SVG_DATA = /data:image\/svg\+xml/gi;

/**
 * The words inline SVG pictures (data:image/svg+xml links in any attribute) draw or label, read
 * like the page's own text; pictures inside those pictures too.
 */
function svgDataTexts(html: string, depth = 0): string[] {
  if (depth > 2) return [];
  const out: string[] = [];
  for (const tag of startTags(html)) {
    for (const value of Object.values(tag.attrs)) {
      for (const svg of svgPayloads(value)) out.push(visibleText(svg), ...readableAttributes(svg), ...svgDataTexts(svg, depth + 1));
    }
  }
  return out.filter((text) => text.trim() !== '');
}

/**
 * The decoded documents of the data:image/svg+xml links in an attribute value: each link's type,
 * its parameters (";base64", ";charset=utf-8": any text without a "," or '"') and a ",", then the
 * picture. A link inside the picture of the one before it is part of that picture, and read with
 * it (svgDataTexts and dataSvgs read the pictures inside a picture's own attributes), so each
 * character of the value is read once, however many links it holds.
 */
function svgPayloads(value: string): string[] {
  // Browsers drop tabs and line breaks inside a link.
  const clean = value.replace(/[\t\n\r]/g, '').trim();
  const out: string[] = [];
  // The first "," or '"' at or after where one was last looked for: links are found in order.
  let stop = -1;
  // Where the last picture read ends.
  let covered = 0;
  for (const m of clean.matchAll(SVG_DATA)) {
    const at = m.index ?? 0;
    const params = at + m[0].length;
    if (at < covered || (clean[params] !== ',' && clean[params] !== ';')) continue;
    if (stop < params) for (stop = params; stop < clean.length && clean[stop] !== ',' && clean[stop] !== '"'; ) stop++;
    if (clean[stop] !== ',') continue;
    const from = stop + 1;
    // A link that is the whole value runs to its end; one in a CSS url() (an SVG attribute such as
    // mask) to the url()'s close, or a quoted one to its quote; one in a list (srcset) to the next space.
    const quote = /url\(\s*(["']?)$/i.exec(clean.slice(Math.max(0, at - 64), at))?.[1];
    const end = at === 0 ? /^[\s\S]*/ : quote === undefined ? /^\S*/ : quote === '' ? /^[^\s)]*/ : quote === '"' ? /^[^"]*/ : /^[^']*/;
    const raw = end.exec(clean.slice(from))?.[0] ?? '';
    covered = from + raw.length;
    out.push(/;base64$/i.test(clean.slice(params, stop)) ? Buffer.from(percentDecode(raw).replace(/\s/g, ''), 'base64').toString('utf8') : percentDecode(raw));
    if (at === 0) break;
  }
  return out;
}

function innermost(ranges: readonly [number, number][], at: number): [number, number] | null {
  let best: [number, number] | null = null;
  for (const range of ranges) if (range[0] < at && at < range[1] && (!best || range[0] > best[0])) best = range;
  return best;
}

function around(text: string, at: number): string {
  return text.slice(Math.max(0, at - 30), at + 30).trim();
}

const PRICE_AMOUNTS = /([$€£¥₹₩₽])\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:USD|dollars?|bucks?)\b|\bUSD\s?(\d[\d,]*(?:\.\d+)?)|\d\s?(?:cents?\b|¢)|\d[\d,]*(?:\.\d+)?\s?(?:[€£¥₹₩₽]|(?:EUR|GBP|euros?|pounds?)\b)/giu;

/**
 * The prices in a file other than `allowed`. Every reading of it counts: its text, attributes,
 * scripts, styles, structured data and data: links, as written and as rendered.
 */
function otherPrices(text: string, allowed: readonly string[]): string[] {
  const other = new Set<string>();
  for (const view of readings(text)) {
    for (const m of view.matchAll(PRICE_AMOUNTS)) {
      const amount = (m[2] ?? m[3] ?? m[4] ?? '').replace(/[.,]+$/, '');
      const shown = m[1] === '$' || m[3] !== undefined || m[4] !== undefined ? `$${amount}` : m[0];
      if (!allowed.includes(shown)) other.add(m[0].trim());
    }
    const spelled = SPELLED_PRICE.exec(view);
    if (spelled) other.add(spelled[0]);
  }
  return [...other];
}

/** The landing page and its files may show the agreed demo figures and no other price. */
function landingPriceFindings(where: string, text: string): Finding[] {
  const other = otherPrices(text, LANDING_DEMO_PRICES);
  if (other.length === 0) return [];
  return [{ check: 'price', where, message: `shows prices other than the agreed demo figures (${LANDING_DEMO_PRICES.join(', ')}): ${other.slice(0, 5).map((p) => `"${p}"`).join(', ')}` }];
}

/** Text files with no reader yet: a finding until one is written, so nothing ships unread. */
const READABLE_TEXT = /\.(?:css|xml|txt|md|svg)$/i;

/** Markdown links and pictures, [words](target "title"), [words][ref], and reference lines, [ref]: target "title". */
const MD_LINK = /!?\[([^\]\n]*)\]\(\s*<?([^)\s>]*)>?(?:\s+("[^"\n]*"|'[^'\n]*'))?\s*\)/g;
const MD_REF_LINK = /!?\[([^\]\n]*)\]\[[^\]\n]*\]/g;
const MD_REF_DEF = /^ {0,3}\[[^\]\n]+\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+("[^"\n]*"|'[^'\n]*'))?[ \t]*$/gm;
/** sms:, tel: and mailto: links written out in text. */
const OTHER_SCHEMES = /\b(?:sms|tel|mailto):[^\s<>"'()[\]]+/gi;
/** Sitemap values: links (loc, image:loc, video:content_loc), dates and priorities, under any namespace prefix. */
const SITEMAP_VALUE = /(<((?:[\w-]+:)?(?:\w+_)?(?:loc|lastmod|priority))\b[^>]*>)([\s\S]*?)(<\/\2\s*>)/g;
/** A sitemap date as the protocol writes it (W3C Datetime). */
const W3C_DATE = /^\d{4}(?:-\d{2}(?:-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?)?)?$/;
const PRIORITY = /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/;

/**
 * Every published text file that is not a page. The landing page's files keep its price pin; the
 * site's scripts and styles show no price; sitemaps, robots.txt, llms.txt, Markdown and SVG are
 * read for prices, untraced numbers and placeholders, and their links go where a page's may; any
 * other kind is a finding.
 */
function textFileFindings(file: string, text: string, site: Site, ctx: ValidationContext): Finding[] {
  // A page a browser reads as XML: validateSite reports it once.
  if (XHTML_FILE.test(file)) return [];
  // A web app manifest or a browserconfig file names icons, tiles and words no check reads, and a
  // browser can find one with no link to it (/browserconfig.xml), so none is published, anywhere.
  if (/\.webmanifest$|(?:^|\/)browserconfig\.xml$/i.test(file) || (/\.xml$/i.test(file) && /<(?:[\w.-]+:)?browserconfig\b/i.test(text))) {
    return [{ check: 'file', where: file, message: 'is a web app manifest or a browserconfig file, whose icons, tiles and words no check reads: the site publishes none' }];
  }
  const findings: Finding[] = [];
  // Every style sheet and script is one Ayaan merged (ASSET_SHA256), wherever it is published.
  if (/\.(?:css|[cm]?js)$/i.test(file)) {
    const pinned = (ctx.assetSha256 ?? ASSET_SHA256)[file];
    const sha256 = pinHash(text);
    if (pinned === undefined) findings.push({ check: 'file', where: file, message: `is a style sheet or script Ayaan has not merged: each one the site publishes is pinned in ASSET_SHA256 (seo/validators/index.ts), and changes only with his merge: ${sha256}` });
    else if (sha256 !== pinned) findings.push({ check: 'file', where: file, message: `is not the file Ayaan merged: a style sheet or script changes only with his merge, which writes its new sha256 in ASSET_SHA256 (seo/validators/index.ts): ${sha256}` });
  }
  // A picture draws no words: its text could be hidden, shrunk or placed in any order. (The landing
  // page's pictures are its own, but for the ones generated pages show, PAGE_PICTURES.)
  if (/\.svg$/i.test(file) && (!isLandingFile(file) || Object.hasOwn(PAGE_PICTURES, file)) && !shapesOnly(text)) {
    findings.push({ check: 'markup', where: file, message: 'draws text or uses an element other than a shape: a picture can place, hide or reorder each letter, so the site\'s pictures draw shapes only' });
  }
  if (isLandingFile(file) && !LEGAL_PAGES.some((page) => file.startsWith(page))) return [...findings, ...landingPriceFindings(file, text)];
  if (text.trim() === '') return findings;
  const priced = (what: string, body = text) => {
    const other = otherPrices(body, []);
    if (other.length > 0) findings.push({ check: 'price', where: file, message: `${what} carries a price: ${other.slice(0, 5).map((p) => `"${p}"`).join(', ')}` });
  };
  if (/^\/assets\/[^/]+\.js$/i.test(file)) {
    priced('the script');
    return findings;
  }
  if (/\.css$/i.test(file)) {
    priced('the style sheet');
    return [...findings, ...cssFindings(file, text, site), ...cssPictureFindings(file, text, ctx.pageSvgSha256 ?? PAGE_SVG_SHA256)];
  }
  if (file !== '/robots.txt' && !READABLE_TEXT.test(file)) {
    return [{ check: 'file', where: file, message: 'a text file of a kind the validators do not read for prices, numbers and placeholders; add a reader in seo/validators/ before publishing it' }];
  }
  const links: string[] = [];
  let readable = text;
  let numbers: string | null = null;
  if (/\.xml$/i.test(file)) {
    // Sitemaps: links, dates and priorities are not claims, when they are links, dates and
    // priorities; anything else they say is read. Links other than a sitemap's own <loc> (which
    // the sitemap check reads) go where a page's may.
    readable = readable.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(SITEMAP_VALUE, (whole, open: string, name: string, body: string, close: string) => {
      const value = decodeEntities(body).trim();
      const local = name.replace(/^[\w-]+:/, '');
      if (local === 'lastmod') return W3C_DATE.test(value) ? `${open} ${close}` : whole;
      if (local === 'priority') return PRIORITY.test(value) ? `${open} ${close}` : whole;
      if (name !== 'loc') links.push(value);
      return isUrlValue(value) ? `${open} ${close}` : whole;
    });
  } else if (file === '/robots.txt') {
    // Paths, sitemap links and a crawl delay are not claims; bot names and comments are read.
    readable = readable.replace(/^(\s*(?:allow|disallow|sitemap)\s*:).*$/gim, '$1').replace(/^(\s*crawl-delay\s*:)\s*\d{1,3}(?:\.\d+)?\s*$/gim, '$1');
  }
  if (/\.svg$/i.test(file)) {
    // A picture's style rules are CSS, read as the style sheet is; its links go where a page's may.
    readable = readable.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style\s*>)/gi, (_whole, open: string, body: string, close: string) => {
      const css = body.replace(/<!\[CDATA\[|\]\]>/g, ' ');
      priced('the picture\'s style rules', css);
      findings.push(...cssFindings(file, css, site));
      return `${open}${close}`;
    });
    for (const tag of startTags(readable)) {
      for (const attr of ANY_LINK_ATTRS) {
        const value = tag.attrs[attr];
        if (value) links.push(...(attr === 'srcset' ? value.split(',').map((part) => part.trim().split(/\s+/)[0] ?? '') : [value]));
      }
    }
  }
  if (/\.(?:xml|svg)$/i.test(file)) {
    readable = partedText(readable);
  } else {
    // Text and Markdown: a link is read for where it goes, its words as words.
    for (const m of readable.matchAll(MD_LINK)) links.push(m[2] ?? '');
    for (const m of readable.matchAll(MD_REF_DEF)) links.push(m[1] ?? '');
    for (const m of readable.matchAll(URL_IN_TEXT)) links.push(m[0].replace(/[.,;:!?]+$/, ''));
    for (const m of readable.matchAll(OTHER_SCHEMES)) links.push(m[0].replace(/[.,;:!?]+$/, ''));
    readable = readable.replace(MD_REF_DEF, ' ').replace(MD_LINK, '$1 $3').replace(MD_REF_LINK, '$1').replace(URL_IN_TEXT, ' ').replace(OTHER_SCHEMES, ' ');
    numbers = normalizeText(withoutStepNumbers(readable));
    readable = normalizeText(readable);
  }
  const base = new URL(file, SITE.origin);
  const refs = [...new Set(links.map((ref) => ref.trim()))].filter(Boolean);
  for (const ref of refs) {
    const problem = deadLink(ref, base, site) ?? offSite(ref, base);
    if (problem) findings.push({ check: 'link', where: file, message: `${ref}: ${problem}` });
  }
  const located = refs.map((ref) => ({ label: 'link', ref, url: parsed(ref, file) }));
  if (ctx.cta === 'waitlist') findings.push(...waitlistLinkFindings(file, located), ...waitlistTextFindings(file, readable));
  else for (const { ref, url } of located) if (url?.href === SITE.waitlistUrl) findings.push({ check: 'cta', where: file, message: `cta is "text", so nothing links to the waitlist: ${ref}` });
  return [...findings, ...textFindings(file, readable, numbers ?? readable, ctx)];
}

/**
 * Text with the numbers of numbered lists taken out ("1. Pick a team"), where each list, at each
 * depth, runs 1, 2, 3: the rule data-trace="ordinal" sets on pages. Other markers stay, and count.
 */
function withoutStepNumbers(text: string): string {
  const next = new Map<number, number>();
  return text
    .split('\n')
    .map((line) => {
      const m = /^([ \t]*)(\d{1,2})([.)])(?=\s)/.exec(line);
      if (!m) return line;
      const depth = (m[1] ?? '').length;
      for (const key of [...next.keys()]) if (key > depth) next.delete(key);
      const n = Number(m[2]);
      if (n !== 1 && n !== next.get(depth)) return line;
      next.set(depth, n + 1);
      return `${m[1]}${m[3]}${line.slice(m[0].length)}`;
    })
    .join('\n');
}

// ---------------------------------------------------------------------------------------------
// Links: internal ones must exist; generated pages link nowhere but billett.app
// ---------------------------------------------------------------------------------------------

const LINK_ATTRS: Record<string, string[]> = {
  a: ['href', 'ping'], area: ['href', 'ping'], link: ['href', 'imagesrcset'], base: ['href'], script: ['src'],
  img: ['src', 'srcset'], source: ['src', 'srcset'], video: ['src', 'poster'], audio: ['src'], track: ['src'],
  embed: ['src'], object: ['data'], iframe: ['src'], form: ['action', 'data-endpoint'], button: ['formaction'],
  input: ['formaction', 'src'], use: ['href', 'xlink:href'], image: ['href', 'xlink:href'],
};

/**
 * Attributes read as links on every element too: SVG links (href, and xlink:href, which browsers
 * still follow), src on tags browsers rename (<image src> is an <img>), and the old background
 * attribute (<table background>), which browsers still load.
 */
const ANY_LINK_ATTRS = ['href', 'xlink:href', 'src', 'srcset', 'background'];

interface PageLink {
  label: string;
  ref: string;
  /** The tag the link sits on; none for links in structured data. */
  tag?: Tag;
}

/** Every link a page holds, with where it sits. */
function pageLinks(page: SitePage, ldUrls: readonly string[]): PageLink[] {
  const links: PageLink[] = [];
  for (const tag of startTags(page.html)) {
    for (const attr of new Set([...(LINK_ATTRS[tag.name] ?? []), ...ANY_LINK_ATTRS])) {
      const value = tag.attrs[attr];
      if (!value) continue;
      const refs = /srcset$/.test(attr) ? value.split(',').map((part) => part.trim().split(/\s+/)[0] ?? '') : attr === 'ping' ? value.split(/\s+/) : [value];
      for (const ref of refs) if (ref) links.push({ label: `${tag.name} ${attr}`, ref, tag });
    }
    if (tag.name === 'meta') {
      const content = tag.attrs.content ?? '';
      if ((tag.attrs['http-equiv'] ?? '').trim().toLowerCase() === 'refresh') {
        // "5; url=/a/", "0; /a/" and "0, '/a/'" all redirect: "url=" is optional.
        const url = /^\s*[\d.]*\s*[;,]?\s*(?:url\s*=\s*)?(['"]?)(.*?)\1\s*$/is.exec(content)?.[2]?.trim();
        if (url) links.push({ label: 'meta refresh', ref: url, tag });
      } else if (isUrlValue(content)) {
        links.push({ label: `meta ${tag.attrs.property ?? tag.attrs.name ?? tag.attrs.itemprop ?? 'content'}`, ref: content.trim(), tag });
      }
    } else if ('itemprop' in tag.attrs && tag.attrs.content && isUrlValue(tag.attrs.content)) {
      links.push({ label: `${tag.name} itemprop`, ref: tag.attrs.content.trim(), tag });
    }
  }
  for (const ref of ldUrls) links.push({ label: 'structured data', ref });
  return links;
}

function linkFindings(page: SitePage, site: Site, ldUrls: readonly string[]): Finding[] {
  const findings: Finding[] = [];
  const base = new URL(page.path, SITE.origin);
  const generated = page.type !== 'landing';
  for (const { label, ref } of pageLinks(page, ldUrls)) {
    const add = (message: string, check: CheckId = 'link') => findings.push({ check, where: page.path, message: `${label}="${ref}": ${message}` });
    // Read as a browser reads it (tabs and line breaks dropped, "\" as "/"): no page, the landing
    // page included, links to a marketplace site.
    const host = hostOf(ref, base);
    const banned = host ? bannedHost(host) : null;
    if (banned) add(`links a marketplace site (host ${host})`, 'marketplace');
    const problem = deadLink(ref, base, site);
    if (problem) add(problem);
    if (generated) {
      const sites = page.type !== 'legal' ? GENERATED_SITES : label === 'a href' ? LEGAL_ANCHORS : LEGAL_OTHER;
      const away = offSite(ref, base, sites);
      if (away) add(away);
    }
  }
  return findings;
}

/** The sites a page may link to besides billett.app, the pages the rule covers, and the rule its findings state. */
interface OffSiteRule {
  hosts: readonly string[];
  pages: string;
  rule: string;
}

const GENERATED_SITES: OffSiteRule = { hosts: OUTBOUND_HOSTS, pages: 'generated pages', rule: 'generated pages link only to billett.app (OUTBOUND_HOSTS in seo/validators/marketplaces.ts lists any other site allowed)' };
const LEGAL_RULE = 'legal pages link only to billett.app, and from an <a href> to the sites in LEGAL_OUTBOUND_HOSTS (seo/validators/index.ts)';
/** A legal page's <a href>. */
const LEGAL_ANCHORS: OffSiteRule = { hosts: [...OUTBOUND_HOSTS, ...LEGAL_OUTBOUND_HOSTS], pages: 'legal pages', rule: LEGAL_RULE };
/** Every other link on a legal page (scripts, style sheets, frames, refreshes, its CSS): what it loads is never read. */
const LEGAL_OTHER: OffSiteRule = { hosts: OUTBOUND_HOSTS, pages: 'legal pages', rule: LEGAL_RULE };

/** Why a link leaves billett.app, on a generated page (or a legal page), or null if it does not. */
function offSite(ref: string, base: URL, sites: OffSiteRule = GENERATED_SITES): string | null {
  if (ref === '' || ref.startsWith('#')) return null;
  let url: URL;
  try {
    url = new URL(ref, base);
  } catch {
    return null;
  }
  if (['mailto:', 'tel:', 'sms:'].includes(url.protocol)) return null;
  // Inline pictures (the favicon). Their text, if any, is read by the marketplace check.
  if (url.protocol === 'data:' && /^data:image\//i.test(ref.trim())) return null;
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return `${sites.pages} use web links and inline pictures only, not ${url.protocol}`;
  if (BILLETT_HOSTS.includes(url.hostname) || sites.hosts.includes(url.hostname)) return null;
  return `links off-site to ${url.hostname}; ${sites.rule}`;
}

function deadLink(ref: string, base: URL, site: Site): string | null {
  if (ref === '' || ref === '#' || /^\s*(mailto|tel|sms|data|javascript):/i.test(ref)) return null;
  let url: URL;
  try {
    url = new URL(ref, base);
  } catch {
    return 'not a valid link';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.hostname !== 'billett.app' && url.hostname !== 'www.billett.app') return null;
  let file: string;
  let id: string;
  try {
    file = decodeURIComponent(url.pathname);
    id = decodeURIComponent(url.hash.slice(1));
  } catch {
    return 'not a valid link (bad % escape)';
  }
  if (file.endsWith('/')) file += 'index.html';
  else if (!site.files.has(file) && !/\.[a-z0-9]+$/i.test(file)) file += '/index.html';
  if (!site.files.has(file)) return 'no such page or file';
  // "#top" always means the top of the page (HTML spec), with or without such an id.
  if (id && id.toLowerCase() !== 'top') {
    const target = site.textFiles.get(file) ?? '';
    if (!startTags(target).some((tag) => tag.attrs.id === id || (tag.name === 'a' && tag.attrs.name === id))) return `no element with id "${id}"`;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Titles, canonical, robots
// ---------------------------------------------------------------------------------------------

/** Titles of the page itself: an SVG's <title> names the picture, not the page. */
function pageTitleRanges(html: string): [number, number][] {
  const svgs = elementRanges(html, (tag) => tag.name === 'svg');
  return elementRanges(html, (tag) => tag.name === 'title' && !innermost(svgs, tag.start));
}

function pageTitle(html: string): string | null {
  const range = pageTitleRanges(html)[0];
  return range ? visibleText(html.slice(range[0], range[1])) : null;
}

function structureFindings(page: SitePage): Finding[] {
  const findings: Finding[] = [];
  const titles = pageTitleRanges(page.html).length;
  const h1s = startTags(page.html).filter((tag) => tag.name === 'h1').length;
  if (titles !== 1 || !pageTitle(page.html)) findings.push({ check: 'title', where: page.path, message: `needs exactly one non-empty <title>, has ${titles}` });
  if (h1s !== 1 || !firstElementText(page.html, 'h1')) findings.push({ check: 'title', where: page.path, message: `needs exactly one non-empty <h1>, has ${h1s}` });
  return findings;
}

function duplicateFindings(pages: readonly SitePage[]): Finding[] {
  const findings: Finding[] = [];
  for (const name of ['title', 'h1'] as const) {
    const byText = new Map<string, string[]>();
    for (const page of pages) {
      const text = name === 'title' ? pageTitle(page.html) : firstElementText(page.html, 'h1');
      if (text) byText.set(text, [...(byText.get(text) ?? []), page.path]);
    }
    for (const [text, paths] of byText) {
      if (paths.length > 1) for (const where of paths) findings.push({ check: 'title', where, message: `shares its <${name}> "${text}" with ${paths.filter((p) => p !== where).join(', ')}` });
    }
  }
  return findings;
}

function relIncludes(tag: Tag, rel: string): boolean {
  return (tag.attrs.rel ?? '').toLowerCase().split(/\s+/).includes(rel);
}

function canonicalFindings(page: SitePage, required: boolean): Finding[] {
  const links = startTags(page.html).filter((tag) => tag.name === 'link' && relIncludes(tag, 'canonical'));
  const want = `${SITE.origin}${page.path}`;
  if (links.length === 0 && !required) return [];
  if (links.length !== 1) return [{ check: 'canonical', where: page.path, message: `needs exactly one canonical link, has ${links.length}` }];
  const href = links[0]?.attrs.href;
  return href === want ? [] : [{ check: 'canonical', where: page.path, message: `canonical is "${href}", should be "${want}"` }];
}

function robotsOf(page: SitePage): string[] {
  return startTags(page.html)
    .filter((tag) => tag.name === 'meta' && (tag.attrs.name ?? '').toLowerCase() === 'robots')
    .map((tag) => (tag.attrs.content ?? '').replace(/\s+/g, '').toLowerCase());
}

function isNoindex(page: SitePage): boolean {
  return robotsOf(page).some((r) => r.split(',').includes('noindex'));
}

function robotsFindings(page: SitePage): Finding[] {
  const robots = robotsOf(page);
  if (robots.length === 1 && (robots[0] === 'index,follow' || robots[0] === 'noindex,follow')) return [];
  return [{ check: 'robots', where: page.path, message: `needs one robots meta, "index,follow" or "noindex,follow"; has ${JSON.stringify(robots)}` }];
}

// ---------------------------------------------------------------------------------------------
// The page's tree: tags nest the way a browser builds them, so its words sit where these checks read them
// ---------------------------------------------------------------------------------------------

/** The standard doctype, with no public or system id: anything else puts a browser in quirks mode. */
const DOCTYPE = /^<!doctype\s+html\s*>$/i;

/** Elements that belong in <head>, and only there. */
const HEAD_ONLY = new Set(['title', 'meta', 'link', 'base']);

/** Elements that may sit in <head>. */
const IN_HEAD = new Set([...HEAD_ONLY, 'style', 'script']);

/** Start tags that close an open <p> (the parser's "close a p element"; <table> too, in standards mode). */
const CLOSES_P = new Set(
  ('address article aside blockquote center details dialog dir div dl fieldset figcaption figure footer form header hgroup hr li dd dt listing main '
    + 'menu nav ol p plaintext pre search section summary table ul xmp h1 h2 h3 h4 h5 h6').split(' '),
);

/** Where the parser stops looking for an open <p> (button scope). */
const P_SCOPE = new Set(['applet', 'caption', 'html', 'table', 'td', 'th', 'marquee', 'object', 'template', 'button', 'foreignobject', 'desc', 'title', 'mi', 'mo', 'mn', 'ms', 'mtext', 'annotation-xml']);

const HEADINGS = new Set(['h1', 'h2', 'h3', 'h4', 'h5', 'h6']);

/** The parent each table part needs: anywhere else a browser drops its tag. */
const TABLE_PARENTS = new Map<string, readonly string[]>([
  ['caption', ['table']], ['colgroup', ['table']], ['col', ['colgroup', 'table']],
  ['thead', ['table']], ['tbody', ['table']], ['tfoot', ['table']],
  ['tr', ['table', 'thead', 'tbody', 'tfoot']], ['td', ['tr']], ['th', ['tr']],
]);

/** What may sit directly in a table and its rows: a browser moves any other element, and any text, to before the table. */
const TABLE_CHILDREN = new Map<string, readonly string[]>([
  ['table', ['caption', 'colgroup', 'col', 'thead', 'tbody', 'tfoot', 'tr', 'script', 'style', 'template']],
  ['thead', ['tr', 'script', 'style', 'template']],
  ['tbody', ['tr', 'script', 'style', 'template']],
  ['tfoot', ['tr', 'script', 'style', 'template']],
  ['tr', ['td', 'th', 'script', 'style', 'template']],
  ['colgroup', ['col', 'template']],
]);

/** HTML start tags that end SVG and MathML: a browser closes the picture there and shows them as HTML. */
const FOREIGN_BREAKOUT = new Set(
  ('b big blockquote body br center code dd div dl dt em embed h1 h2 h3 h4 h5 h6 head hr i img li listing menu meta nobr ol p pre ruby s small '
    + 'span strong strike sub sup table tt u ul var').split(' '),
);

/**
 * The page's tags against the tree a browser builds from them. These checks read the markup in
 * order, so they hold only while the two agree: the standard doctype first; <html> holding <head>
 * then <body>; head elements in the head and nowhere else; every element closed by its own end tag,
 * in order (a browser drops a stray end tag, or closes elements its own way); table parts in their
 * places, with nothing but table parts directly in a table or row (a browser moves the rest, text
 * too, before the table); no paragraph, list item, link, form, button or heading opened where a
 * browser closes the one before it; no HTML inside SVG that ends the picture. A page that breaks
 * one shows its words in another order, or joined, than they are read here.
 */
function treeFindings(html: string): string[] {
  const found = new Set<string>();
  const markup = markupOf(html);
  const first = markup[0];
  const doctype = first !== undefined && first.kind === 'comment' && DOCTYPE.test(html.slice(first.start, first.end)) && html.slice(0, first.start).trim() === '';
  if (!doctype) found.add('no "<!DOCTYPE html>" first (without it a browser can read the page in quirks mode, where a page or a text file loads as a style sheet)');
  const stack: string[] = [];
  // For each open element, the nearest <p> or scope boundary at or below it (P_SCOPE); for each
  // name, where elements of it are open: each looked up in one step, however deep the page.
  const nearest: string[] = [];
  const places = new Map<string, number[]>();
  const push = (name: string) => {
    const list = places.get(name);
    if (list) list.push(stack.length);
    else places.set(name, [stack.length]);
    stack.push(name);
    nearest.push(name === 'p' || P_SCOPE.has(name) ? name : (nearest.at(-1) ?? ''));
  };
  const popTo = (length: number) => {
    while (stack.length > length) {
      places.get(stack.pop() as string)?.pop();
      nearest.pop();
    }
  };
  const isOpen = (name: string) => (places.get(name)?.length ?? 0) > 0;
  const opened = new Set<string>();
  const textAt = (text: string) => {
    if (/^[\t\n\f\r ]*$/.test(text)) return;
    const top = stack.at(-1);
    if (top === undefined || top === 'html' || top === 'head') found.add('text outside <body> (a browser moves it into the body)');
    else if (TABLE_CHILDREN.has(top)) found.add('text directly in a table or row, outside its cells (a browser moves it before the table)');
  };
  let at = 0;
  markup.forEach((m, i) => {
    if (i === 0 && doctype) {
      at = m.end;
      return;
    }
    textAt(html.slice(at, m.start));
    at = m.end;
    if (m.kind === 'code') return;
    if (m.kind === 'comment') {
      const written = html.slice(m.start, m.end);
      if (!written.startsWith('<!--') && !/^(?:<!\[CDATA\[|\]\]>)$/i.test(written)) found.add(`markup a browser drops ("${written.slice(0, 40)}": a second doctype, or "<!", "<?" or "</" that starts no tag)`);
      return;
    }
    if (m.kind === 'end') {
      const name = m.name as string;
      if (stack.at(-1) === name) {
        popTo(stack.length - 1);
        return;
      }
      found.add(`an end tag with no element of its own to close (</${name}>): a browser drops it, or closes other elements with it`);
      const k = places.get(name)?.at(-1);
      if (k !== undefined) popTo(k);
      return;
    }
    const tag = m.tag as Tag;
    const name = tag.name;
    if (tag.foreign) {
      if (FOREIGN_BREAKOUT.has(name) || (name === 'font' && ['color', 'face', 'size'].some((a) => a in tag.attrs))) found.add(`<${name}> inside SVG or MathML (a browser ends the picture there and shows it as HTML)`);
      if (!tag.selfClosing) push(name);
      return;
    }
    const parent = stack.at(-1);
    if (name === 'html' || name === 'head' || name === 'body') {
      const placed = name === 'html' ? stack.length === 0 : parent === 'html' && stack.length === 1 && (name === 'head' ? !opened.has('body') : opened.has('head'));
      if (!placed || opened.has(name)) found.add(`<${name}> out of place or twice (a browser merges it into the one before, or drops it)`);
      opened.add(name);
    } else if (parent === undefined || parent === 'html') {
      found.add(`<${name}> outside <head> and <body> (a browser moves it)`);
    } else if (stack[1] === 'head') {
      if (!IN_HEAD.has(name)) found.add(`<${name}> in <head> (a browser ends the head there and moves it into the body)`);
    } else if (HEAD_ONLY.has(name)) {
      found.add(`<${name}> in the body (a browser shows nothing for it and joins the words around it)`);
    }
    const parents = TABLE_PARENTS.get(name);
    if (parents && !parents.includes(parent ?? '')) found.add(`<${name}> outside its place in a table (a browser drops the tag and joins the words around it)`);
    const allowed = parent === undefined ? undefined : TABLE_CHILDREN.get(parent);
    if (allowed && !allowed.includes(name)) found.add(`<${name}> directly in a table or row, outside its cells (a browser moves it before the table)`);
    if (name === 'li' && !['ul', 'ol', 'menu'].includes(parent ?? '')) found.add('<li> outside <ul>, <ol> or <menu> (a browser can close the list item before it)');
    if ((name === 'dt' || name === 'dd') && !(parent === 'dl' || (parent === 'div' && stack.at(-2) === 'dl'))) found.add(`<${name}> outside <dl> (a browser can close the item before it)`);
    if (['a', 'form', 'button'].includes(name) && isOpen(name)) found.add(`<${name}> inside another <${name}> (a browser closes the first, or drops the second)`);
    if (HEADINGS.has(name) && [...HEADINGS].some(isOpen)) found.add('a heading inside a heading (a browser closes the first)');
    if (CLOSES_P.has(name) && nearest.at(-1) === 'p') found.add(`<${name}> inside a <p> (a browser closes the paragraph before it)`);
    if (!VOID.has(name) && !((name === 'svg' || name === 'math') && tag.selfClosing)) push(name);
  });
  textAt(html.slice(at));
  if (stack.length > 0) found.add(`an element never closed (<${stack.at(-1)}>): a browser closes it where it chooses`);
  for (const name of ['html', 'head', 'body']) if (!opened.has(name)) found.add(`no <${name}> tag (a browser makes one where it chooses)`);
  return [...found];
}

// ---------------------------------------------------------------------------------------------
// Pictures, rows, style sheets and scripts a page shows or loads
// ---------------------------------------------------------------------------------------------

/** The SVG elements a picture may use: shapes. Text, links, images, scripts, styles, animation and the rest are not. */
const SVG_SHAPES = new Set('svg g path rect circle ellipse line polyline polygon defs lineargradient radialgradient stop'.split(' '));

/**
 * The picture files a generated page shows, by path, with the sha256 of each as Ayaan merged it:
 * the logo in its top bar. Every other picture is an SVG drawn in the page or in a
 * data:image/svg+xml link, read as text, held to SVG_SHAPES and pinned (PAGE_SVG_SHA256): a raster
 * picture, a video or a caption track could show any words and no check reads them. The file is
 * pinned too, read as pageSvgs reads a picture (svgPinHash), since shapes alone can draw words and
 * the build copies brand/ as it is: a changed one is a file finding until a change to
 * seo/validators/ that he merges writes the sha256 it prints here.
 */
export const PAGE_PICTURES: Readonly<Record<string, string>> = {
  '/brand/billett-logo.svg': '7a6471beb09afd2bfe3f9735a2e35482546f04dbed09d092f3e3ec7303849a01',
};

/**
 * The SVG pictures a generated page may draw, inline or in a data:image/svg+xml link, by the
 * sha256 of each as Ayaan merged it, as pageSvgs reads it. Shapes alone can draw words ("$500" in
 * five lines, or a marketplace's logo), and no check of their elements tells an icon from a price,
 * so each picture is pinned, like a style sheet (ASSET_SHA256): any other is a markup finding until
 * a change to seo/validators/ that he merges writes its sha256 here. To add an icon, put it on a
 * page, run `npm run validate`, and put the sha256 the finding prints here, with what it is.
 */
export const PAGE_SVG_SHA256: Readonly<Record<string, string>> = {
  '1d9a07b66f5206871e068c83bc36f557e1de7406aebcbfcfd867556acf59ddeb': 'the send arrow on the waitlist button (templates/cta.ts), drawn in the page',
  '9c8d632ddf66808c6f596a1a9ef7aa15b5743a9e6ad02a68ecd202fdd1fe54ab': 'the tab icon (templates/layout.ts), a data: link',
};

/**
 * The SVG pictures a page draws, each as its pin reads it, with its sha256: every outermost <svg>
 * element, as written, and every data:image/svg+xml link in a tag's attributes, with the link's
 * own encoding decoded (references in the attribute, percent-encoding or base64: svgPayloads).
 * Spaces between a ">" and a "<" are dropped, since they draw nothing. A reference inside the
 * picture is not decoded: one written where a quote or a "<" stands reads otherwise. A picture in
 * a data: link inside another is part of it; one in an attribute of an inline <svg> is read on its
 * own too.
 */
export function pageSvgs(html: string): { svg: string; sha256: string }[] {
  const inline = outermost(elementRanges(html, (tag) => tag.name === 'svg')).map(([from, to]) => html.slice(from, to));
  const linked = startTags(html).flatMap((tag) => Object.values(tag.attrs).flatMap(svgPayloads));
  return [...inline, ...linked].map((written) => {
    const svg = svgAsPinned(written);
    return { svg, sha256: pinHash(svg) };
  });
}

/** An SVG picture as its pin reads it: the spaces between a ">" and a "<" dropped, since they draw nothing. */
function svgAsPinned(written: string): string {
  return written.replace(/>[\t\n\f\r ]+</g, '><');
}

/** The sha256 a pin holds for an SVG picture (PAGE_SVG_SHA256, and an SVG file in PAGE_PICTURES): pinHash of it as svgAsPinned reads it. */
export function svgPinHash(svg: string): string {
  return pinHash(svgAsPinned(svg));
}

/**
 * The picture a link preview shows for a generated page (og:image: in a text message, a chat or a
 * feed): the larger copy of the logo the layout names, by path, with the sha256 of its bytes as
 * Ayaan merged it. A preview picture is held to this list, and a picture on the page to
 * PAGE_PICTURES. A raster picture can show any words, so a changed one is a file finding until a
 * change to seo/validators/ that he merges writes the sha256 it prints here.
 */
export const PREVIEW_PICTURES: Readonly<Record<string, string>> = {
  '/brand/billett-logo-1024.png': '4dcb11f948d318033ae6043e784417c90c171c796abda42faaf04d086f748e2d',
};

/**
 * The pictures a generated page's structured data may name (its logo, image, thumbnailUrl and the
 * like, at any depth: PICTURE_KEY), which a search result can show: the app icon, by path, with
 * the sha256 of its bytes as Ayaan merged it, pinned as PREVIEW_PICTURES is.
 */
export const SCHEMA_PICTURES: Readonly<Record<string, string>> = {
  '/brand/billett-logo-512.png': 'd460399ff60aa4e5b7d9a099d20e11c5797c20cefc17deab07881ff2dc1e6ead',
};

/** The picture lists, each with the pages it serves, for the pin's findings. */
const PICTURE_LISTS: readonly { list: string; pins: Readonly<Record<string, string>>; shows: string }[] = [
  { list: 'PAGE_PICTURES', pins: PAGE_PICTURES, shows: 'a generated page shows' },
  { list: 'PREVIEW_PICTURES', pins: PREVIEW_PICTURES, shows: 'its link preview shows' },
  { list: 'SCHEMA_PICTURES', pins: SCHEMA_PICTURES, shows: 'its structured data names' },
];

/**
 * A listed picture file's sha256 as its pin reads it: an SVG by its text, as pageSvgs reads a
 * picture (svgPinHash); any other by its bytes (Site.fileSha256). Null when it was not read so.
 */
export function pictureSha256Of(file: string, site: Site): string | null {
  if (/\.svg$/i.test(file)) {
    const text = site.textFiles.get(file);
    return text === undefined ? null : svgPinHash(text);
  }
  return site.fileSha256?.get(file) ?? null;
}

/**
 * Each listed picture file the site publishes is the one Ayaan merged (PICTURE_LISTS): the lists
 * allow a picture by its path, and the pin holds what it shows. The finding prints the new sha256.
 */
function pictureFileFindings(site: Site, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];
  for (const { list, pins, shows } of PICTURE_LISTS) {
    for (const [file, merged] of Object.entries(pins)) {
      if (!site.files.has(file)) continue;
      const pinned = ctx.pictureSha256 ? ctx.pictureSha256[file] : merged;
      const sha256 = pictureSha256Of(file, site);
      if (sha256 === null) findings.push({ check: 'file', where: file, message: `is a picture pinned in ${list} (seo/validators/index.ts) whose ${/\.svg$/i.test(file) ? 'text' : 'bytes'} the checks did not read, so it cannot be held to its pin` });
      else if (sha256 !== pinned) findings.push({ check: 'file', where: file, message: `is not the picture Ayaan merged: a picture can show any words, so the one ${shows} changes only with his merge, which writes its new sha256 in ${list} (seo/validators/index.ts): ${sha256}` });
    }
  }
  return findings;
}

/**
 * CSS functions that show a picture other than through url(): image-set(), image(), cross-fade(),
 * element(), src(), paint() and their prefixed forms (-webkit-image-set()). No page uses them.
 */
const CSS_PICTURE_FUNCTION = /(?<![\w-])(?:-[a-z]+-)?(?:image-set|image|cross-fade|element|src|paint|canvas)\(/i;

/** The spaces CSS allows around a url()'s link. */
const CSS_SPACE = new Set([' ', '\t', '\n', '\r', '\f']);

/**
 * The url() at `at` (where its "url(" is) as a browser reads it: a quoted link, or one with no
 * space, quote, bracket or backslash in it, spaces around it, then ")". Its link as written and
 * where it ends, or null if a browser reads it otherwise. Read in one pass, never rescanned.
 */
function cssUrlAt(text: string, at: number): { link: string; end: number } | null {
  let i = at + 'url('.length;
  while (CSS_SPACE.has(text[i] as string)) i++;
  let link: string;
  const quote = text[i];
  if (quote === '"' || quote === "'") {
    const close = text.indexOf(quote, i + 1);
    if (close < 0) return null;
    link = text.slice(i + 1, close);
    i = close + 1;
  } else {
    const from = i;
    while (i < text.length && !CSS_SPACE.has(text[i] as string) && !'"\'()\\'.includes(text[i] as string)) i++;
    link = text.slice(from, i);
  }
  while (CSS_SPACE.has(text[i] as string)) i++;
  return text[i] === ')' ? { link, end: i + 1 } : null;
}

/**
 * The pictures a value read as CSS shows (an SVG attribute such as mask, filter, clip-path, fill,
 * stroke, marker-start or cursor): the link in each url(), as written. Null when it cannot be read
 * exactly, or shows a picture another way: a CSS escape where a url() is, a url() a browser reads
 * otherwise or not at all, or another picture function (CSS_PICTURE_FUNCTION).
 */
function cssPictureRefs(value: string): string[] | null {
  const css = decodeCss(value);
  if (CSS_PICTURE_FUNCTION.test(css) || (value.includes('\\') && /url\(/i.test(css))) return null;
  const refs: string[] = [];
  for (const m of value.matchAll(/url\(/gi)) {
    const url = cssUrlAt(value, m.index ?? 0);
    if (!url) return null;
    refs.push(url.link.trim());
  }
  return refs;
}

/**
 * The pictures a published style sheet shows, held to what a page may show: a url() names a file in
 * PAGE_PICTURES, or a data:image/svg+xml picture of shapes pinned in PAGE_SVG_SHA256, and nothing
 * else (no other picture, font or file: a font can draw any letter as any other). Every url() is
 * read, in a comment too (a comment mark inside a string starts none), and image-set() and the
 * other picture functions, a CSS escape where a url() is and a url() a browser reads otherwise are
 * findings.
 */
function cssPictureFindings(file: string, css: string, svgPins: Readonly<Record<string, string>>): Finding[] {
  const refs = cssPictureRefs(css);
  if (refs === null) return [{ check: 'markup', where: file, message: 'shows a picture in a way these checks do not read (image-set() and the like, a CSS escape where a url() is, or a url() a browser reads otherwise)' }];
  const other = [...new Set(refs.filter((ref) => !cssPictureAllowed(ref, file, svgPins)))];
  if (other.length === 0) return [];
  const shown = other.slice(0, 3).map((ref) => `"${ref.slice(0, 60)}"`).join(', ');
  return [{ check: 'markup', where: file, message: `shows a picture or loads a file no check reads through url() (${shown}${other.length > 3 ? `, and ${other.length - 3} more` : ''}): a style sheet shows only ${Object.keys(PAGE_PICTURES).join(', ')} and the pinned SVG pictures (PAGE_SVG_SHA256)` }];
}

/** Whether a style sheet's url() may name this: a file in PAGE_PICTURES on billett.app, or a data:image/svg+xml picture of shapes pinned in svgPins. */
function cssPictureAllowed(ref: string, file: string, svgPins: Readonly<Record<string, string>>): boolean {
  if (/^data:image\/svg\+xml[;,]/i.test(ref)) {
    const svgs = svgPayloads(ref);
    return svgs.length > 0 && svgs.every((svg) => shapesOnly(svg) && Object.hasOwn(svgPins, svgPinHash(svg)));
  }
  const url = parsed(ref, file);
  return url !== null && onSite(url) && Object.hasOwn(PAGE_PICTURES, url.pathname);
}

/**
 * Classes site.css lays out as a row with no gap (display: flex or inline-flex): their children sit
 * side by side and the spaces between them are not shown, so a block inside one does not part the
 * words around it, and "<span>Stub</span> <span>Hub</span>" shows "StubHub".
 */
export const ROW_CLASSES: readonly string[] = ['pill', 'nav-cta'];

/**
 * The top bar's row: site.css lays out any .wrap inside a .topbar as a row with no gap (at a narrow
 * width its items touch). It holds only what templates/layout.ts puts there (topBarAsWritten): the brand
 * link and the call to action, a row of its own (ROW_CLASSES) whose words sit inside its padding.
 */
export const TOP_BAR_ROW = '.topbar .wrap';

/**
 * Classes site.css lays out inline (display: inline-flex): an element with one joins the words
 * around it, whatever its tag, so on a block ("Tick<div class="brand">Pick</div>") it shows them
 * joined where these checks part them. Pages put them only on links (<a>), which they read inline;
 * brand only on the top bar's brand link, since its items sit apart (a gap) and are read joined.
 */
export const LINK_CLASSES: readonly string[] = ['brand', 'nav-cta'];

/** The ranges no other one holds (ranges in document order): a row inside a row is read with the outer one. */
function outermost(ranges: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  for (const range of ranges) if (out.length === 0 || range[0] >= (out.at(-1) as [number, number])[1]) out.push(range);
  return out;
}

/** The top bar's rows (TOP_BAR_ROW): every element with the class wrap inside one with the class topbar. */
function topBarRows(html: string): Tag[] {
  const bars = outermost(elementRanges(html, (tag) => classes(tag).includes('topbar')));
  const rows: Tag[] = [];
  let b = 0;
  for (const tag of startTags(html)) {
    if (!classes(tag).includes('wrap')) continue;
    while (b < bars.length && (bars[b] as [number, number])[1] <= tag.start) b++;
    if (b < bars.length && (bars[b] as [number, number])[0] < tag.start) rows.push(tag);
  }
  return rows;
}

/** Where the rows (ROW_CLASSES) are, outermost only. */
function rowRanges(html: string): [number, number][] {
  return outermost(elementRanges(html, (tag) => classes(tag).some((name) => ROW_CLASSES.includes(name))));
}

/** Spaces written as a named reference that a browser draws, as the characters they are: decodeEntities reads them as " ". */
const DRAWN_SPACES: Readonly<Record<string, string>> = { nbsp: '\u00a0', ensp: '\u2002', emsp: '\u2003', numsp: '\u2007', puncsp: '\u2008', thinsp: '\u2009', hairsp: '\u200a' };

/** The spaces a browser drops around a row's items: space, tab and line breaks, and the line separators it may draw as nothing. */
const ROW_DROPPED = new Set(['\t', '\n', '\v', '\f', '\r', ' ', '\u2028', '\u2029']);

/**
 * A run of a row's text as a browser shows it: references decoded first, then the spaces a browser
 * drops around a row's items (space, tab and line breaks, written as such or as a reference: "&#32;")
 * taken off its ends, and the line separators a browser may draw as nothing. A no-break space and
 * the other spaces a browser draws stay. The page's own reading keeps every space, so both stand.
 */
function rowRun(raw: string): string {
  const spaces = raw.replace(/&(nbsp|ensp|emsp|numsp|puncsp|thinsp|hairsp);|&nbsp/g, (whole, name?: string) => DRAWN_SPACES[name ?? 'nbsp'] ?? whole);
  const text = decodeEntities(spaces);
  // Trimmed from each end in one pass (a regex for the end would rescan a run of spaces from every place in it).
  let from = 0;
  let to = text.length;
  while (from < to && ROW_DROPPED.has(text[from] as string)) from++;
  while (to > from && ROW_DROPPED.has(text[to - 1] as string)) to--;
  return text.slice(from, to);
}


/** The words of each row (ROW_CLASSES) as a browser shows them: its items side by side, the spaces around them dropped. */
function rowTexts(html: string): string[] {
  const out: string[] = [];
  const markup = markupOf(html);
  let i = 0;
  for (const [from, to] of rowRanges(html)) {
    let text = '';
    let at = from;
    while (i < markup.length && (markup[i] as Markup).start < from) i++;
    for (; i < markup.length && (markup[i] as Markup).start < to; i++) {
      const m = markup[i] as Markup;
      text += rowRun(html.slice(at, Math.max(at, m.start)));
      at = Math.max(at, m.end);
    }
    text = normalizeText(text + rowRun(html.slice(at, Math.max(at, to))));
    if (text !== '') out.push(text);
  }
  return out;
}

/** Text written between elements that a browser drops from a row: spaces, tabs and line breaks, written as such. */
function spacesOnly(text: string | undefined): boolean {
  return text !== undefined && /^[\t\n\f\r ]*$/.test(text);
}

/** Whether an element is the brand link as templates/layout.ts writes it: a link holding the logo, then the site's name. */
function brandAsWritten(tag: Tag, contents: (tag: Tag) => Contents): boolean {
  if (tag.name !== 'a' || tag.foreign || !classes(tag).includes('brand')) return false;
  const { children, texts } = contents(tag);
  return children.length === 1 && children[0]?.name === 'img' && spacesOnly(texts[0]) && normalizeText(decodeEntities(texts[1] ?? '')) === SITE.name;
}

/**
 * Whether a top bar's row (TOP_BAR_ROW) holds what templates/layout.ts puts there and nothing else:
 * the brand link and the call to action, a link. The row shows anything else joined to them, at a
 * narrow width with no space.
 */
function topBarAsWritten(row: Tag, contents: (tag: Tag) => Contents): boolean {
  const { children, texts } = contents(row);
  const [brand, cta] = children;
  return children.length === 2 && !!brand && !!cta && texts.every(spacesOnly) && brandAsWritten(brand, contents) && cta.name === 'a' && classes(cta).includes('nav-cta');
}

/**
 * Whether a .pill holds what templates/cta.ts puts there and nothing else: the phone field, then
 * the send button holding only its picture, and no text. The row shows a field's words (its value
 * or placeholder) joined to the text before it.
 */
function pillAsWritten(pill: Tag, contents: (tag: Tag) => Contents): boolean {
  const { children, texts } = contents(pill);
  const [field, send] = children;
  if (children.length !== 2 || !field || !send || !texts.every(spacesOnly)) return false;
  if (field.name !== 'input' || (field.attrs.type ?? '').trim().toLowerCase() !== 'tel' || send.name !== 'button') return false;
  const picture = contents(send);
  return picture.children.length === 1 && picture.children[0]?.name === 'svg' && picture.texts.every(spacesOnly);
}

/** The decoded documents of every data:image/svg+xml link in the page's attributes, and those inside them. */
function dataSvgs(html: string, depth = 0): string[] {
  if (depth > 2) return [];
  return startTags(html).flatMap((tag) => Object.values(tag.attrs).flatMap(svgPayloads)).flatMap((svg) => [svg, ...dataSvgs(svg, depth + 1)]);
}

/** How deep a data:image/svg+xml picture may sit in another one's url(): one deeper is not read, and fails. */
const SVG_DEPTH = 3;

/**
 * Whether an SVG document draws only shapes: no text, no element outside SVG_SHAPES, and no picture
 * through url() (in any attribute, style included) but a gradient in it (url(#id)) or another
 * document of shapes.
 */
function shapesOnly(svg: string, depth = 0): boolean {
  const pictures = (value: string) => {
    const refs = cssPictureRefs(value);
    return refs !== null && refs.every((ref) => ref.startsWith('#') || (depth < SVG_DEPTH && /^data:image\/svg\+xml[;,]/i.test(ref) && svgPayloads(ref).every((inner) => shapesOnly(inner, depth + 1))));
  };
  return partedText(svg.replace(/<!\[CDATA\[|\]\]>/g, ' ')).trim() === '' && startTags(svg).every((tag) => SVG_SHAPES.has(tag.name) && Object.values(tag.attrs).every(pictures));
}

/** The pictures and media a tag shows: their links, as written. */
function pictureRefs(tag: Tag): string[] {
  const names = ['background'];
  if (['img', 'source', 'video', 'audio', 'track', 'input'].includes(tag.name)) names.push('src', 'poster');
  if (tag.foreign || tag.name === 'svg') names.push('href', 'xlink:href');
  if (tag.name === 'link' && ['icon', 'apple-touch-icon', 'apple-touch-icon-precomposed', 'mask-icon'].some((rel) => relIncludes(tag, rel))) names.push('href');
  return names.filter((name) => name in tag.attrs).map((name) => tag.attrs[name] as string);
}

/** Whether a page may show this picture: a data:image/svg+xml link (held to SVG_SHAPES and PAGE_SVG_SHA256), or a file in PAGE_PICTURES. */
function pictureAllowed(ref: string, pagePath: string): boolean {
  const value = ref.replace(/[\t\n\r]/g, '').trim();
  if (/^data:image\/svg\+xml[;,]/i.test(value)) return true;
  const url = parsed(value, pagePath);
  return url !== null && onSite(url) && Object.hasOwn(PAGE_PICTURES, url.pathname);
}

/**
 * The pictures an SVG element shows through url() in its attributes (mask, filter, clip-path, fill,
 * stroke, marker-*, cursor and the like): a gradient in the same page (url(#id)) is not one. Null
 * when they cannot be read exactly (cssPictureRefs).
 */
function svgAttributePictures(tag: Tag): string[] | null {
  const refs: string[] = [];
  for (const value of Object.values(tag.attrs)) {
    const found = cssPictureRefs(value);
    if (found === null) return null;
    refs.push(...found.filter((ref) => !ref.startsWith('#')));
  }
  return refs;
}

/**
 * The pictures a link preview shows for a page: the content of a meta tag a preview reads a
 * picture, video or player from (og:image, og:image:secure_url, twitter:image, og:video,
 * thumbnail and the like, under any of its keys; not its alt text, size or type), and a link with
 * rel image_src or apple-touch-startup-image.
 */
function previewPictureRefs(tag: Tag): string[] {
  if (tag.name === 'link' && ['image_src', 'apple-touch-startup-image'].some((rel) => relIncludes(tag, rel))) return [tag.attrs.href ?? ''];
  if (tag.name !== 'meta' || !('content' in tag.attrs)) return [];
  const keys = ['property', 'name', 'itemprop'].map((name) => (tag.attrs[name] ?? '').trim().toLowerCase());
  return keys.some((key) => /image|video|audio|player|thumbnail|logo/.test(key) && !/:(?:alt|width|height|type)$/.test(key)) ? [tag.attrs.content ?? ''] : [];
}

/** Whether a link preview may show this picture: a file in PREVIEW_PICTURES on billett.app. */
function previewAllowed(ref: string, pagePath: string): boolean {
  const url = parsed(ref.replace(/[\t\n\r]/g, '').trim(), pagePath);
  return url !== null && onSite(url) && Object.hasOwn(PREVIEW_PICTURES, url.pathname);
}

/** Whether a link is to billett.app itself (or www.billett.app), over https: a query or fragment serves the same file. */
function onSite(url: URL): boolean {
  const host = new URL(SITE.origin).hostname;
  return url.protocol === 'https:' && url.port === '' && url.username === '' && url.password === '' && (url.hostname === host || url.hostname === `www.${host}`);
}

/** Whether a style sheet or script a generated page loads is one pinned in ASSET_SHA256 (or the test's own pins). */
function assetAllowed(ref: string, pagePath: string, assets: Readonly<Record<string, string>>, ext: RegExp): boolean {
  const url = parsed(ref.replace(/[\t\n\r]/g, '').trim(), pagePath);
  return url !== null && onSite(url) && Object.hasOwn(assets, url.pathname) && ext.test(url.pathname);
}

// ---------------------------------------------------------------------------------------------
// Markup that would show text these checks never read
// ---------------------------------------------------------------------------------------------

/** Elements whose content browsers read in their own way, or not at all (with scripts on, a <noscript> body is raw text). */
const ODD_ELEMENTS = new Set(['xmp', 'plaintext', 'listing', 'noembed', 'noframes', 'noscript', 'math']);

/**
 * Right-to-left letters (Hebrew, Arabic and the other right-to-left scripts) and the controls and
 * marks that change the order text is shown in. On an English page either one lets a browser show
 * words or digit groups in another order than they are written.
 */
const BIDI = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefe\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u;

/** An element's class names, in lower case: in quirks mode a browser matches classes in any case. */
function classes(tag: Tag): string[] {
  return (tag.attrs.class ?? '').toLowerCase().split(/\s+/);
}

/**
 * Elements a browser draws smaller than the text around them: small, sub and sup ("smaller"), h5 and
 * h6 (0.83 and 0.67 of their parent's size). One inside another shrinks again, and a dozen deep draw
 * a word a pixel or two wide: "Tick<small><small>...x...</small></small>Pick" shows "TickPick".
 */
const SIZE_REDUCING = new Set(['small', 'sub', 'sup', 'h5', 'h6']);

function sizeReducing(tag: Tag): boolean {
  return !tag.foreign && SIZE_REDUCING.has(tag.name);
}

/** An element that makes its text smaller (`shrinks`) inside another one, named, or null. One pass. */
function shrunkTwice(html: string, shrinks: (tag: Tag) => boolean): string | null {
  const tree = elementTree(html);
  const nearest: number[] = [];
  for (const [i, el] of tree.entries()) {
    const above = el.parent < 0 ? -1 : (nearest[el.parent] as number);
    const own = shrinks(el.tag);
    if (own && above >= 0) return `a <${el.tag.name}> inside a <${(tree[above] as (typeof tree)[number]).tag.name}> that both draw their text smaller (nested, they draw words too small to see, which these checks read)`;
    nearest.push(own ? i : above);
  }
  return null;
}

/** The words the waitlist form's label hides for screen readers (templates/cta.ts). */
const JOIN_LABEL_HIDDEN = ': your phone number';

/**
 * `styleSheets`: <style> elements are allowed, and their CSS is read by cssFindings instead (the
 * legal pages). `assets`: the style sheets and scripts a generated page may load (ASSET_SHA256).
 * `svgPins`: the SVG pictures it may draw (PAGE_SVG_SHA256).
 */
function markupFindings(page: SitePage, styleSheets = false, assets: Readonly<Record<string, string>> = ASSET_SHA256, svgPins: Readonly<Record<string, string>> = PAGE_SVG_SHA256, shrinks: (tag: Tag) => boolean = sizeReducing): Finding[] {
  const found = new Set<string>(treeFindings(page.html));
  const shrunk = shrunkTwice(page.html, shrinks);
  if (shrunk) found.add(shrunk);
  // The one place the visually-hidden class belongs: the end of the waitlist form's label
  // (templates/cta.ts), inside the waitlist form, hiding exactly JOIN_LABEL_HIDDEN. Anywhere else,
  // hidden words between two shown ones are read joined to them, and a browser shows them joined.
  const forms = elementRanges(page.html, (tag) => tag.name === 'form' && 'data-waitlist' in tag.attrs);
  const contents = contentsReader(page.html);
  const labelEnds = new Set<number>();
  for (const label of startTags(page.html)) {
    if (label.name !== 'label' || !classes(label).includes('join-label') || label.attrs.for !== 'join-phone' || !forms.some(([from, to]) => from < label.start && label.start < to)) continue;
    const { children, texts } = contents(label);
    const last = children.at(-1);
    if (last && spacesOnly(texts.at(-1))) labelEnds.add(last.start);
  }
  for (const [from, to] of elementRanges(page.html, (tag) => classes(tag).includes('visually-hidden'))) {
    if (!labelEnds.has(from) || visibleText(page.html.slice(from, to)) !== JOIN_LABEL_HIDDEN) {
      found.add('the visually-hidden class anywhere but at the end of the waitlist form\'s label (hidden text is read joined to the text around it)');
      break;
    }
  }
  // Rows with no gap that hold only what the templates put there: the top bar and the waitlist pill.
  // The brand link sets its items apart (a gap) and is read joined: it shows only the logo and the
  // site's name, first in a top bar.
  const brandLinks = new Set<number>();
  for (const row of topBarRows(page.html)) {
    const first = contents(row).children[0];
    if (first && brandAsWritten(first, contents)) brandLinks.add(first.start);
    if (!topBarAsWritten(row, contents)) found.add(`anything in the top bar (${TOP_BAR_ROW}) but the brand link (the logo and the site's name) and the call to action, which it shows side by side with no space`);
  }
  const isPill = (tag: Tag) => classes(tag).includes('pill');
  const pillEnds = elementRanges(page.html, isPill).map(([, to]) => to);
  let outside = 0;
  for (const [i, pill] of startTags(page.html).filter(isPill).entries()) {
    if (pill.start < outside) continue;
    outside = pillEnds[i] as number;
    if (!pillAsWritten(pill, contents)) {
      found.add('anything in the waitlist pill (.pill) but its phone field and send button, or text in it (a field shows its words joined to the text before it)');
      break;
    }
  }
  for (const [from, to] of outermost(elementRanges(page.html, (tag) => ['audio', 'video', 'canvas'].includes(tag.name)))) {
    if (visibleText(page.html.slice(from, to)).trim() !== '') found.add('fallback text inside <audio>, <video> or <canvas> (not shown where the media plays)');
  }
  // SVG draws its text in any order, size or colour, and a picture's <title> is never shown: pages
  // write their words in HTML, and name a picture with aria-label.
  for (const [from, to] of elementRanges(page.html, (tag) => tag.name === 'svg' && !tag.foreign)) {
    if (visibleText(page.html.slice(from, to)).trim() !== '') found.add('text inside an SVG picture (SVG can place, hide or reorder each letter; write words in HTML, and name a picture with aria-label)');
    if (startTags(page.html.slice(from, to)).some((tag) => !SVG_SHAPES.has(tag.name))) found.add('an SVG element other than a shape (text, a link, a picture, a style, a script or animation)');
  }
  if (!dataSvgs(page.html).every((svg) => shapesOnly(svg))) found.add('text or an element other than a shape in a data:image/svg+xml picture (SVG can place, hide or reorder each letter)');
  // Shapes alone can draw words too, so a generated page draws only the pinned pictures, each by
  // the sha256 the owner merged (a legal page is pinned whole). The finding prints each other
  // picture's sha256, so a new icon can be pinned.
  if (page.type !== 'legal') {
    const unpinned = new Map<string, string>();
    for (const { svg, sha256 } of pageSvgs(page.html)) if (!Object.hasOwn(svgPins, sha256)) unpinned.set(sha256, svg);
    for (const [sha256, svg] of [...unpinned].slice(0, 3)) found.add(`an SVG picture that is not pinned ("${svg.slice(0, 60)}", sha256 ${sha256}): shapes can draw words, so a generated page draws only the pictures in PAGE_SVG_SHA256 (seo/validators/index.ts), and a new one is added there, by its sha256, in a change Ayaan merges`);
    if (unpinned.size > 3) found.add(`${unpinned.size - 3} more SVG pictures that are not pinned (PAGE_SVG_SHA256)`);
  }
  const rows = rowRanges(page.html);
  let r = 0;
  const inRow = startTags(page.html).find((tag) => {
    while (r < rows.length && (rows[r] as [number, number])[1] <= tag.start) r++;
    const row = rows[r];
    return row !== undefined && row[0] < tag.start && isBlock(tag.name);
  });
  if (inRow) found.add(`a <${inRow.name}> inside a row (${ROW_CLASSES.map((name) => `.${name}`).join(', ')}), whose items sit side by side with no space`);
  const decoded = decodeEscapes(decodeEntities(page.html));
  if (BIDI.test(decoded)) found.add('right-to-left letters or bidirectional text controls (a browser shows the text in another order than these checks read it)');
  // A NUL written as a JSON escape in structured data counts too: decodeEscapes leaves \u0000 as written.
  if (UNDRAWN.test(decoded) || decoded.includes('\\u0000')) found.add('a character a browser drops or draws as nothing (NUL, DEL, U+FFF9 to U+FFFB), joining the words around it');
  const refs = referenceProblem(page.html);
  if (refs) found.add(refs);
  for (const tag of startTags(page.html)) {
    if (tag.name === 'style' && !styleSheets) found.add('an inline <style> (put styles in /assets/site.css)');
    else if (tag.name === 'style' && tag.foreign) found.add('a <style> inside SVG or MathML, which styles the whole page and is not read as a style sheet');
    if ('style' in tag.attrs) found.add('a style attribute (put styles in /assets/site.css)');
    if (tag.name === 'script' && !tag.attrs.src && (tag.attrs.type ?? '').trim().toLowerCase() !== 'application/ld+json') found.add('an inline <script> (only structured data may be inline)');
    if ('srcdoc' in tag.attrs) found.add('an iframe srcdoc');
    if (tag.name === 'template' && ('shadowrootmode' in tag.attrs || 'shadowroot' in tag.attrs)) found.add('a declarative shadow root');
    if (ODD_ELEMENTS.has(tag.name)) found.add(`a <${tag.name}> element`);
    if ('hidden' in tag.attrs) found.add('the hidden attribute (hidden text is read joined to the text around it)');
    if (tag.name === 'base') found.add('a <base> element (links are read against the page\'s own address)');
    if (['iframe', 'object', 'embed'].includes(tag.name)) found.add(`an embedded document (<${tag.name}>), whose text and links are never read`);
    if (/^(?:set|animate|animatemotion|animatetransform|animatecolor)$/i.test(tag.name)) found.add('SVG animation (it can change a link or text after the checks read it)');
    if ('popover' in tag.attrs) found.add('the popover attribute (hidden text is read joined to the text around it)');
    if (['template', 'datalist', 'rp', 'dialog', 'details', 'summary'].includes(tag.name)) found.add(`a <${tag.name}> element (its text can be hidden, and is read joined to the text around it)`);
    if (['select', 'option', 'optgroup'].includes(tag.name)) found.add(`a list box (<${tag.name}>), whose options browsers build in two different ways`);
    if ('srcset' in tag.attrs || 'imagesrcset' in tag.attrs) found.add('a srcset (its pictures are files no check reads)');
    const svgPictures = tag.foreign || tag.name === 'svg' ? svgAttributePictures(tag) : [];
    if (svgPictures === null) found.add('a picture an SVG attribute shows in a way these checks do not read (image-set() and the like, a CSS escape, or a url() a browser reads otherwise)');
    for (const ref of [...pictureRefs(tag), ...(svgPictures ?? [])]) if (!pictureAllowed(ref, page.path)) found.add(`a picture or media file no check reads ("${ref.slice(0, 60)}"): a page shows only ${Object.keys(PAGE_PICTURES).join(', ')} and the pinned SVG pictures (PAGE_SVG_SHA256)`);
    for (const ref of previewPictureRefs(tag)) if (!previewAllowed(ref, page.path)) found.add(`a link preview picture no check reads ("${ref.slice(0, 60)}"): a preview shows only ${Object.keys(PREVIEW_PICTURES).join(', ')}`);
    // An installed app's or a pinned tile's icons, names and polled tiles come from files no check reads.
    if (tag.name === 'link' && relIncludes(tag, 'manifest')) found.add('a web app manifest (<link rel="manifest">), whose icons and names no check reads');
    if (tag.name === 'meta' && ['name', 'property'].some((name) => /^msapplication-/i.test((tag.attrs[name] ?? '').trim()))) found.add('Windows tile settings (a msapplication-* meta tag: a browserconfig file, tile pictures, polled tiles or a tooltip), which no check reads');
    if (page.type !== 'legal' && tag.name === 'link' && relIncludes(tag, 'stylesheet') && !assetAllowed(tag.attrs.href ?? '', page.path, assets, /\.css$/i)) found.add('a style sheet other than the pinned ones (ASSET_SHA256)');
    if (page.type !== 'legal' && tag.name === 'script' && 'src' in tag.attrs && !assetAllowed(tag.attrs.src ?? '', page.path, assets, /\.m?js$/i)) found.add('a script other than the pinned ones (ASSET_SHA256)');
    const ltrPage = tag.name === 'html' && (tag.attrs.dir ?? '').trim().toLowerCase() === 'ltr';
    if (tag.name === 'bdo' || tag.name === 'bdi' || ('dir' in tag.attrs && !ltrPage)) found.add('<bdo>, <bdi> or a dir attribute (a browser shows the text in another order than these checks read it)');
    if ((tag.foreign || tag.name === 'svg') && hidesSvg(tag)) found.add('an SVG attribute that hides text (display, visibility, opacity, font-size or fill)');
    // On a legal page an unknown element is a slot written as a tag (legalFindings).
    if (!tag.foreign && !HTML_ELEMENTS.has(tag.name) && page.type !== 'legal') found.add(`an element the HTML standard does not know (<${tag.name}>), which a browser shows with no rules these checks know`);
    if (['ruby', 'rt', 'rb', 'rtc'].includes(tag.name)) found.add(`ruby text (<${tag.name}>), shown above the words, not among them`);
    if (classes(tag).includes('done')) found.add('the "done" class, which hides the send button once the waitlist script sets it; pages never write it');
    const inline = classes(tag).filter((name) => LINK_CLASSES.includes(name));
    if (inline.length > 0 && (tag.name !== 'a' || tag.foreign)) found.add(`a class the style sheet lays out inline (${inline.join(', ')}) on a <${tag.name}>, joining the words around it (it goes only on a link)`);
    if (inline.includes('brand') && !brandLinks.has(tag.start)) found.add('the brand class anywhere but on the brand link first in the top bar, as the layout writes it (the style sheet sets its items apart, and these checks read them joined)');
    if (tag.selfClosing && !tag.foreign && !VOID.has(tag.name)) found.add(`<${tag.name} ... /> (browsers ignore the "/" and leave the element open)`);
    if ('typeof' in tag.attrs || 'vocab' in tag.attrs || ('property' in tag.attrs && tag.name !== 'meta')) found.add('RDFa attributes (structured data goes in JSON-LD)');
    if (['itemscope', 'itemtype', 'itemprop', 'itemid', 'itemref'].some((name) => name in tag.attrs)) found.add('microdata attributes (structured data goes in JSON-LD)');
    if (Object.keys(tag.attrs).some((name) => /^on[a-z]/i.test(name))) found.add('an event handler attribute (onclick, onload, ...), which is an inline script');
  }
  // After "<!--" and "<script", a browser reads past "</script>": a script body can swallow the
  // page's text (html.ts reads it so too). Pages need neither, and a script that loads a file
  // needs no body: it runs the file, never the body.
  for (const { tag, body } of scripts(page.html)) {
    if ('src' in tag.attrs && !/^[\t\n\f\r ]*$/.test(body)) found.add('a <script> that loads a file and has a body (a browser runs the file, and the body can swallow the text after it)');
    if (/<!--|<\/?script/i.test(body)) found.add('"<!--" or "<script" inside a script (a browser can end the script past "</script>", swallowing the text after it)');
  }
  if (comments(page.html).length > 0) found.add('an HTML comment (generated pages carry none)');
  if (/<!\[CDATA\[/i.test(page.html)) found.add('a CDATA section');
  if (unclosedTag(page.html) >= 0) found.add('a tag that never closes');
  if (hasBareLessThan(page.html)) found.add('an unescaped "<" in the text');
  return [...found].map((what) => ({ check: 'markup', where: page.path, message: `has ${what}: text there escapes the price and number checks` }));
}

/**
 * A named character reference in a page's text or attributes that the checks do not decode as a
 * browser does (pageUnreadReferences), or null. Code is left out: no browser decodes a reference there.
 */
function referenceProblem(html: string): string | null {
  const refs = [...new Set(pageUnreadReferences(html))];
  if (refs.length === 0) return null;
  return `a character reference the checks do not decode (${refs.slice(0, 3).map((ref) => `"${ref}"`).join(', ')}), which a browser reads from its full table: write the character itself, or "&" as "&amp;"`;
}

/** An SVG presentation attribute that hides what it applies to. */
function hidesSvg(tag: Tag): boolean {
  const a = (name: string) => (tag.attrs[name] ?? '').trim().toLowerCase();
  if (a('display') === 'none' || ['hidden', 'collapse'].includes(a('visibility'))) return true;
  if (['opacity', 'fill-opacity'].some((name) => name in tag.attrs && !(Number.parseFloat(a(name)) > 0))) return true;
  if ('font-size' in tag.attrs && !(Number.parseFloat(a('font-size')) > 0)) return true;
  return /^(?:text|tspan|textpath)$/i.test(tag.name) && ['none', 'transparent'].includes(a('fill'));
}

/**
 * Where a CSS string that opens at `at` (its quote) ends: at its closing quote, or before a line
 * break (CSS ends a string there), or at the end. A backslash escapes the next character, a line
 * break included.
 */
function cssStringEnd(css: string, at: number): number {
  const quote = css[at];
  for (let i = at + 1; i < css.length; i++) {
    const c = css[i];
    if (c === '\\') i += css[i + 1] === '\r' && css[i + 2] === '\n' ? 2 : 1;
    else if (c === quote) return i;
    else if (c === '\n' || c === '\r' || c === '\f') return i - 1;
  }
  return css.length;
}

/**
 * CSS with its comments out, as CSS reads them: a comment starts at "/*" outside strings and
 * escapes, so a "/*" inside "..." or '...' (or written "\/*") starts none. Each comment becomes a
 * space; one left open runs to the end. One pass.
 */
function stripCssComments(css: string): string {
  let out = '';
  let from = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\\') i += css[i + 1] === '\r' && css[i + 2] === '\n' ? 2 : 1;
    else if (c === '"' || c === "'") i = cssStringEnd(css, i);
    else if (c === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      out += `${css.slice(from, i)} `;
      i = end < 0 ? css.length : end + 1;
      from = i + 1;
    }
  }
  return out + css.slice(from);
}

/**
 * CSS as a browser reads it: "\75 rl(" and "u\rl(" are both "url(". Hex escapes, escaped line
 * breaks (dropped) and identity escapes (a backslash before any other character) in one pass.
 */
export function decodeCss(css: string): string {
  return css.replace(/\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\n\r\f])|([\s\S]))/gi, (whole, hex?: string, _br?: string, other?: string) => {
    if (hex !== undefined) {
      const code = Number.parseInt(hex, 16);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
    }
    return other ?? '';
  });
}

/**
 * CSS that writes words: a content value with digits, a price, attr(), var() or a counter, and
 * counter styles; and the links it loads (url(), @import, image-set() and any written web address).
 */
function cssFindings(file: string, css: string, site: Site, sites: OffSiteRule = GENERATED_SITES): Finding[] {
  const findings: Finding[] = [];
  const clean = decodeCss(decodeEscapes(stripCssComments(css)));
  // A declaration, where one starts: ".content:hover" is a selector, not a "content:".
  // The CSS forms of <bdo> and dir, and the bidi controls written as escapes.
  if (BIDI.test(clean)) findings.push({ check: 'markup', where: file, message: 'writes right-to-left letters or bidirectional text controls: a browser shows the text in another order than the checks read it' });
  for (const m of clean.matchAll(/(?:^|[{;}])\s*(direction|unicode-bidi)\s*:\s*([^;}]*)/gi)) {
    const value = (m[2] ?? '').trim().toLowerCase();
    const ok = (m[1] ?? '').toLowerCase() === 'direction' ? /^(?:ltr|inherit|initial|unset|revert|revert-layer)$/.test(value) : /^(?:normal|isolate|embed|inherit|initial|unset|revert|revert-layer)$/.test(value);
    if (!ok) findings.push({ check: 'markup', where: file, message: `reorders text: ${m[1]}: ${value} (a browser shows the text in another order than the checks read it)` });
  }
  for (const m of clean.matchAll(/(?:^|[{;}])\s*content\s*:\s*([^;}]*)/gi)) {
    const value = normalizeText(m[1] ?? '');
    if (/\p{Nd}|[$€£¥₹₩₽%¢]|attr\s*\(|counters?\s*\(|var\s*\(/iu.test(value)) findings.push({ check: 'markup', where: file, message: `writes text the page checks never read: content: ${value}` });
  }
  if (/@counter-style\b/i.test(clean)) findings.push({ check: 'markup', where: file, message: 'defines a @counter-style, whose symbols the page checks never read' });
  const base = new URL(file, SITE.origin);
  const refs = new Set<string>();
  // Each url() as a browser reads it (cssUrlAt), each read once; an inline picture's text is set aside.
  let outside = '';
  let from = 0;
  for (const m of clean.matchAll(/url\(/gi)) {
    const at = m.index ?? 0;
    if (at < from) continue;
    const url = cssUrlAt(clean, at);
    if (!url) continue;
    const ref = url.link.trim();
    refs.add(ref);
    if (/^data:/i.test(ref)) {
      outside += `${clean.slice(from, at)} `;
      from = url.end;
    }
  }
  outside += clean.slice(from);
  for (const m of clean.matchAll(/@import\s+(['"])([^'"]*)\1/gi)) refs.add((m[2] ?? '').trim());
  for (const m of clean.matchAll(/image-set\(([^()]*)\)/gi)) for (const q of (m[1] ?? '').matchAll(/(['"])([^'"]*)\1/g)) refs.add((q[2] ?? '').trim());
  // Web addresses written anywhere, but for those inside inline pictures (an SVG's xmlns, "//" in base64).
  for (const m of outside.matchAll(URL_IN_TEXT)) refs.add(m[0]);
  for (const ref of refs) {
    if (!ref || /^data:/i.test(ref)) continue;
    const problem = deadLink(ref, base, site) ?? offSite(ref, base, sites);
    if (problem) findings.push({ check: 'link', where: file, message: `${ref}: ${problem}` });
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Sitemaps, event pages
// ---------------------------------------------------------------------------------------------

function sitemapFindings(site: Site): Finding[] {
  const findings: Finding[] = [];
  const byPath = new Map(site.pages.map((page) => [page.path, page]));
  const maps = [...site.textFiles].filter(([file, text]) => /\.xml$/i.test(file) && /<(?:urlset|sitemapindex)\b/.test(text));
  const urlsets = new Set(maps.filter(([, text]) => /<urlset\b/.test(text)).map(([file]) => file));
  const seen = new Set<string>();
  for (const [file, text] of maps) {
    const index = /<sitemapindex\b/.test(text);
    const xml = text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
    for (const m of xml.matchAll(/<loc\b[^>]*>\s*([^<]*?)\s*<\/loc>/g)) {
      const loc = decodeEntities(m[1] ?? '');
      const add = (message: string) => findings.push({ check: 'sitemap', where: file, message: `${loc}: ${message}` });
      if (!loc.startsWith(`${SITE.origin}/`)) {
        add(`must start with ${SITE.origin}/`);
        continue;
      }
      const target = loc.slice(SITE.origin.length);
      if (index) {
        if (!urlsets.has(target)) add('no such sitemap');
        continue;
      }
      if (seen.has(loc)) add('listed twice');
      seen.add(loc);
      const page = byPath.get(target);
      if (!page) add('no such page');
      else if (isNoindex(page)) add('is noindex, so it must not be in a sitemap');
    }
  }
  const robots = site.textFiles.get('/robots.txt') ?? '';
  for (const m of robots.matchAll(/^\s*sitemap\s*:\s*(\S+)/gim)) {
    const loc = m[1] ?? '';
    if (!loc.startsWith(`${SITE.origin}/`) || !maps.some(([file]) => file === loc.slice(SITE.origin.length))) {
      findings.push({ check: 'sitemap', where: '/robots.txt', message: `Sitemap: ${loc} is not a sitemap on ${SITE.origin}` });
    }
  }
  return findings;
}

/** schema.org's Event and its kinds, whether or not their names end in "Event" (Festival, EventSeries, ...). */
const EVENT_TYPE = /(?:Event|^(?:Festival|Hackathon|CourseInstance|EventSeries|UserInteraction|User(?:Blocks|Checkins|Comments|Downloads|Likes|PageVisits|Plays|PlusOnes|Tweets)))$/;

function isEventType(type: string): boolean {
  return EVENT_TYPE.test(type.trim().replace(/^(?:https?:\/\/schema\.org\/|schema:)/, ''));
}

/**
 * An event page is one typed so, under /events/, or whose structured data is about an Event or
 * one of its kinds (a top-level item, @graph member, mainEntity or about). A hub that lists its
 * games as events is not one.
 */
function eventFindings(page: SitePage, mainTypes: readonly string[], ctx: ValidationContext): Finding[] {
  const event = /event/i.test(page.type) || page.path.startsWith('/events/') || mainTypes.some(isEventType);
  if (!event || isNoindex(page)) return [];
  const permitted = startTags(page.html).some((tag) => ctx.permittedSnapshots.includes(tag.attrs['data-snapshot'] ?? '\u0000'));
  return permitted ? [] : [{ check: 'event', where: page.path, message: 'an event page without permitted price data must be noindex' }];
}

// ---------------------------------------------------------------------------------------------
// The call to action
// ---------------------------------------------------------------------------------------------

/**
 * The page's call to action is the one its config names, and no other: while cta is "waitlist",
 * every form is a waitlist form and nothing shows or links to Billett's text line or links to the
 * app; while it is "text", the "Text Billett" link is there and no waitlist is.
 */
function ctaFindings(page: SitePage, cta: Cta, ld: { urls: readonly string[]; texts: readonly string[] }): Finding[] {
  const tags = startTags(page.html);
  const findings: Finding[] = [];
  const add = (message: string) => findings.push({ check: 'cta', where: page.path, message });
  const links = pageLinks(page, ld.urls).map((link) => ({ ...link, url: parsed(link.ref, page.path) }));
  const forms = tags.filter((tag) => tag.name === 'form');
  if (cta === 'text') {
    if (!tags.some((tag) => tag.name === 'a' && (tag.attrs.href ?? '').startsWith(`sms:${SMS_NUMBER}?&body=`))) add(`cta is "text", so the page needs a "Text Billett" link (sms:${SMS_NUMBER}?&body=...)`);
    if (forms.length > 0 || links.some((link) => link.url?.href === SITE.waitlistUrl)) add('cta is "text", so the page has no waitlist form');
    return findings;
  }
  const formRanges = elementRanges(page.html, (tag) => tag.name === 'form');
  const isWaitlist = (tag: Tag) => 'data-waitlist' in tag.attrs && tag.attrs['data-endpoint'] === SITE.waitlistUrl && !('action' in tag.attrs);
  const complete = forms.map((form, i) => {
    const range = formRanges[i] as [number, number];
    const inside = (tag: Tag) => range[0] < tag.start && tag.start < range[1];
    const field = tags.some((tag) => tag.name === 'input' && (tag.attrs.type ?? '').toLowerCase() === 'tel' && inside(tag));
    const send = tags.some((tag) => tag.name === 'button' && (tag.attrs.type ?? '').toLowerCase() === 'submit' && inside(tag));
    return isWaitlist(form) && field && send;
  });
  // The waitlist script, however its address is written ("/assets/waitlist.js?v=2" loads it too).
  const script = tags.some((tag) => {
    const url = tag.name === 'script' && tag.attrs.src ? parsed(tag.attrs.src, page.path) : null;
    return !!url && url.protocol === 'https:' && (url.hostname === 'billett.app' || url.hostname === 'www.billett.app') && url.pathname === '/assets/waitlist.js';
  });
  if (!complete.some(Boolean) || !script) {
    add(`cta is "waitlist", so the page needs the waitlist form (posting to ${SITE.waitlistUrl}, with its phone field and send button) and /assets/waitlist.js`);
  }
  if (complete.some((ok) => !ok) || tags.some((tag) => 'formaction' in tag.attrs)) add('cta is "waitlist", so every form on the page is a waitlist form, with its phone field and send button');
  findings.push(...waitlistLinkFindings(page.path, links));
  const shown = [visibleText(page.html), visibleText(page.html, [], true), ...readableAttributes(page.html), ...svgDataTexts(page.html), ...rowTexts(page.html), ...ld.texts].map(normalizeText).join(' ¦ ');
  findings.push(...waitlistTextFindings(page.path, shown));
  return findings;
}

/** Links that are a second call to action while cta is "waitlist": Billett's text line, and the app other than the waitlist. */
function waitlistLinkFindings(where: string, links: readonly (PageLink & { url: URL | null })[]): Finding[] {
  const findings: Finding[] = [];
  for (const { label, ref, tag, url } of links) {
    let message: string | null = null;
    if (url?.protocol === 'sms:' || (url?.protocol === 'tel:' && isBillettLine(url))) message = `nothing links to Billett's text line yet: ${label}="${ref}"`;
    else if (url?.hostname === 'app.billett.app' && url.href !== SITE.waitlistUrl && !isResourceHint(tag, url)) message = `the only link to the app is the waitlist: ${label}="${ref}"`;
    if (message) findings.push({ check: 'cta', where, message: `cta is "waitlist", so ${message}` });
  }
  return findings;
}

/** Billett's number written out while cta is "waitlist": the text line is not open yet. */
function waitlistTextFindings(where: string, text: string): Finding[] {
  const shown = billettNumberIn(text)[0];
  return shown ? [{ check: 'cta', where, message: `cta is "waitlist", so nothing shows Billett's text line yet: "${shown}"` }] : [];
}

/** A run of digits with at most three other marks (no letters) between each: "+1 (225) 544-8890", "2 2 5 5 4 4 8 8 9 0", "225/544/8890". */
const DIGIT_RUN = /\p{Nd}(?:[^\p{L}\p{Nd}]{0,3}\p{Nd})*/gu;

/**
 * Billett's number wherever a text shows it, by its ten digits, however they are grouped or marked
 * between: each run of digits (DIGIT_RUN) that holds them, as written.
 */
function billettNumberIn(text: string): string[] {
  const digits = SMS_NUMBER.replace(/\D/g, '').slice(-10);
  return [...text.matchAll(DIGIT_RUN)].map((m) => m[0]).filter((run) => run.replace(/\D/g, '').includes(digits));
}

/** A tel: link to Billett's number, however it is written. */
function isBillettLine(url: URL): boolean {
  return percentDecode(url.pathname).replace(/\D/g, '').endsWith(SMS_NUMBER.replace(/\D/g, '').slice(-10));
}

/** A <link rel="preconnect"> or "dns-prefetch" to a site's bare address: it speeds up the waitlist, and is no call to action. */
function isResourceHint(tag: Tag | undefined, url: URL): boolean {
  const rels = (tag?.attrs.rel ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  return tag?.name === 'link' && rels.length > 0 && rels.every((rel) => rel === 'preconnect' || rel === 'dns-prefetch') && url.pathname === '/' && !url.search && !url.hash;
}

function parsed(ref: string, pagePath: string): URL | null {
  try {
    return new URL(ref, new URL(pagePath, SITE.origin));
  } catch {
    return null;
  }
}

/**
 * Unfilled slots on a legal page, beyond PLACEHOLDER: any text in brackets or braces, however long
 * (a drafting note: [ ], { }, « », 【 】, ⟦ ⟧, ⟨ ⟩, ‹ ›, 〈 〉, 〔 〕, 《 》), a slot written out in angle
 * brackets ("&lt;Legal Entity Name&gt;"; an address or link in them is a value), INSERT or FILL IN in
 * capitals, "(insert ...)", "Insert ... Here", three or more underscores, date templates
 * (MM/DD/YYYY, "Month DD, YYYY", YYYY-MM-DD, YYYY) and %NAME%. A slot written as a raw tag is an
 * element the HTML standard does not know (HTML_ELEMENTS).
 */
const LEGAL_SLOTS = new RegExp(
  [
    '\\[[^\\]]+\\]', '\\{[^{}]+\\}', '«[^»]+»', '【[^】]+】', '⟦[^⟧]+⟧', '⟨[^⟩]+⟩', '‹[^›]+›', '〈[^〉]+〉', '〔[^〕]+〕', '《[^》]+》',
    "<[A-Za-z][A-Za-z0-9 _.'-]{2,}>",
    '\\b(?:INSERT|FILL IN)\\b', '\\((?:[Ii]nsert|[Ff]ill in)\\b[^)]*\\)', '\\b(?:Insert|INSERT)(?:\\s+\\S+){1,4}\\s+(?:Here|HERE)\\b',
    '_{3,}', '\\b(?:MM|DD)/(?:MM|DD)/(?:YY)?YY\\b', '\\b(?:Month|MMMM|MM)\\s+DD,?\\s+YYYY\\b', '\\bYYYY\\b', '%[A-Za-z_]{2,}%',
  ].join('|'),
  'u',
);

/**
 * The elements a legal page may use: text, lists, tables and the page's frame, and simple SVG
 * shapes for the logo. Anything else (pictures, forms, ruby, buttons, ...) is not legal text, and
 * a reader could join or hide the words around it in a way these checks do not.
 */
const LEGAL_ELEMENTS = new Set(
  ('html head title meta link style script body main header footer nav section article aside div p h1 h2 h3 h4 h5 h6 ul ol li dl dt dd '
    + 'table caption thead tbody tfoot tr th td colgroup col blockquote address hr br pre figure figcaption '
    + 'a abbr b cite code data dfn em i kbd mark q s samp small span strong sub sup time u var wbr ins del').split(' ').concat([...SVG_SHAPES]),
);

/** The elements of the HTML standard: on a legal page any other name is a slot written as a tag ("<LEGAL ENTITY NAME>"). */
const HTML_ELEMENTS = new Set(
  ('a abbr address area article aside audio b base bdi bdo blockquote body br button canvas caption cite code col colgroup data datalist dd del '
    + 'details dfn dialog div dl dt em embed fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hgroup hr html i iframe img input ins '
    + 'kbd label legend li link main map mark menu meta meter nav noscript object ol optgroup option output p picture pre progress q rp rt ruby s samp '
    + 'script search section select slot small source span strong style sub summary sup table tbody td template textarea tfoot th thead time title tr '
    + 'track u ul var video wbr svg math').split(' '),
);

/**
 * A dollar amount as written, and what follows it that changes its size: "$750", "US$750", "$.99",
 * "$100 000", "$100'000", "$100‚000" (a comma lookalike), "$750k", "$750 grand", "$750 million",
 * "$750 millions", "$2,000s". Group 1 is the amount, group 2 the size. Digit groups count only
 * within a line: legalPrices reads lines, list items and table cells apart (BLOCK_MARK).
 */
const DOLLAR_TOKEN = /(?<![\p{L}\p{N}])(?:US)?\$\s?((?:\d[\d,]*(?:[\s\u00a0\u202f'’ʼ\u201a\u060c\u066b\u066c]\d{3}(?!\d))*(?:\.\d+)?|\.\d+))((?:[\s\p{Pd}]*(?:k|m|b|mm|mn|bn|bil|mil|grands?|thou|lakhs?|crores?|hundreds?|thousands?|millions?|billions?|trillions?)\b|s\b)?)/giu;

/** What legalPrices reads where a line, list item or table cell ends: not a space, so "$100" and the "180 days" in the next cell stay apart. */
const BLOCK_MARK = '\u0000';

/**
 * Money that is not a dollar amount written with "$": any other currency sign ("₱500", "5€") and
 * a currency word after a number ("50 pesos", "five euros"). "750 dollars", "USD 750" and "five
 * dollars" are PRICE_AMOUNTS' and SPELLED_PRICE's; "a dollar" and "five grand" are moneyWords'.
 */
const OTHER_MONEY = new RegExp(
  [
    '[\\p{Sc}\\u{1F4B2}]\\s?\\.?\\d',
    '(?<![\\d.,])\\d[\\d,.]*\\s?\\p{Sc}',
    `(?:(?<![\\d.,])\\d[\\d,.]*|\\b(?:${NUMBER_WORDS}))[\\s\\p{Pd}]*(?:euros?|pounds?|pence|quid|yen|yuan|pesos?|rupees?|francs?|rubles?|shekels?|baht|dirhams?|riyals?|dinars?)\\b`,
  ].join('|'),
  'iu',
);

/** "a dollar", "a grand", "five grand", "5 GRAND": money in words, with the word after it. */
const MONEY_WORDS = new RegExp(
  `(?:\\b(?:a|an)[\\s\\p{Pd}]+(?:dollar|buck|quid|grand|pound|euro)|(?:(?<![\\d.,])\\d[\\d,.]*|\\b(?:${NUMBER_WORDS}))[\\s\\p{Pd}]*grand)\\b([\\s\\p{Pd}]*(\\p{L}+))?`,
  'giu',
);

/** Words after "a dollar" or "a grand" that make it no price: "a dollar amount", "a grand jury", "a quid pro quo". */
const NOT_MONEY_NEXT = new Set([
  'amount', 'amounts', 'figure', 'figures', 'value', 'values', 'sign', 'signs', 'symbol', 'symbols', 'bill', 'bills', 'coin', 'coins',
  'store', 'stores', 'jury', 'juries', 'total', 'totals', 'prix', 'slam', 'piano', 'pianos', 'pro', 'for', 'opening', 'scale',
]);

/** Words after "two grand" that make it no price: "two grand pianos". "5 grand total" is money. */
const NOT_MONEY_AFTER_COUNT = new Set(['piano', 'pianos', 'prix', 'slam', 'slams', 'jury', 'juries']);

/**
 * Money in words (MONEY_WORDS), but for the phrases that are no price: a word in NOT_MONEY_NEXT
 * after "a dollar" or "a grand" (NOT_MONEY_AFTER_COUNT after "two grand"), or a name in capitals
 * ("1200 Grand Ave", "a Grand Central stop").
 */
function moneyWords(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(MONEY_WORDS)) {
    const words = m[0].slice(0, m[0].length - (m[1]?.length ?? 0)).trim();
    const next = m[2] ?? '';
    const word = /(\p{L}+)$/u.exec(words)?.[1] ?? '';
    const notMoney = /^an?[\s\p{Pd}]/iu.test(words) ? NOT_MONEY_NEXT : NOT_MONEY_AFTER_COUNT;
    if (notMoney.has(next.toLowerCase())) continue;
    if (/^\p{Lu}/u.test(word) && /^\p{Lu}/u.test(next)) continue;
    found.push(words);
  }
  return found;
}

/** Currency codes next to a number ("50 CAD", "MXN 900"), in capitals: "try 3 times" is no price. */
const ISO_MONEY = (() => {
  const codes = 'USD|EUR|GBP|CAD|AUD|NZD|MXN|JPY|CNY|RMB|INR|CHF|SEK|NOK|DKK|PLN|BRL|ZAR|HKD|SGD|KRW|ILS|TRY|THB|PHP|AED|SAR';
  return new RegExp(`\\b(?:${codes})\\s?\\.?\\d|\\d\\s?(?:${codes})\\b`, 'u');
})();

/**
 * The money a legal page shows beyond its pinned figures (LEGAL_PRICES), in every reading of the
 * file, quoted as written. A pinned figure counts only whole: "$750" and "US$750" are pinned;
 * "$750k", "$750 million", "$7500", "$750s" and "$100 000" are other prices.
 */
function legalPrices(html: string): string[] {
  const other = new Set<string>();
  // With pictures and controls joined too: one drawn with no size shows "$100<svg></svg>000" as "$100000".
  // And with a table row's cells joined: cells drawn with no gap show "$100</td><td>000" as "$100000".
  const cellsJoined = [false, true].map((joinReplaced) => fold(normalizeText(decodeEscapes(visibleText(html, [], joinReplaced, { joinCells: true, blockSep: BLOCK_MARK })))));
  for (const view of [...readings(html, BLOCK_MARK), ...readings(html, BLOCK_MARK, true).slice(1), ...cellsJoined]) {
    const rest = view
      .replace(DOLLAR_TOKEN, (whole, amount: string, size: string) => {
        const figure = `$${amount.replace(/[.,]+$/, '')}`;
        if (size.trim() !== '' || !LEGAL_PRICES.includes(figure)) other.add(whole.trim().replace(/[.,]+$/, ''));
        return ' '.repeat(whole.length);
      })
      .replaceAll(BLOCK_MARK, ' ');
    for (const m of rest.matchAll(PRICE_AMOUNTS)) other.add(m[0].trim());
    for (const re of [SPELLED_PRICE, OTHER_MONEY, ISO_MONEY]) {
      const m = re.exec(rest);
      if (m) other.add(m[0].trim());
    }
    for (const words of moneyWords(rest)) other.add(words);
  }
  return [...other];
}

/** About how many CSS pixels one of each unit is (the viewport units on a 320-pixel phone). */
const CSS_PX: Record<string, number> = {
  px: 1, pt: 4 / 3, pc: 16, in: 96, cm: 37.8, mm: 3.78, q: 0.945, em: 16, rem: 16, ch: 8, ex: 8, lh: 16, rlh: 16, cap: 11, ic: 16, '%': 0.16,
  vw: 3.2, vh: 3.2, vmin: 3.2, vmax: 3.2, svw: 3.2, svh: 3.2, lvw: 3.2, lvh: 3.2, dvw: 3.2, dvh: 3.2, vi: 3.2, vb: 3.2, cqw: 3.2, cqh: 3.2, cqi: 3.2, cqb: 3.2, cqmin: 3.2, cqmax: 3.2,
};

/** The lengths in a CSS value, in about CSS pixels: a bare 0 counts, other bare numbers (weights, line heights) do not. */
function cssLengths(value: string): number[] {
  const out: number[] = [];
  // The number is written so that a run of digits reads one way only: the check stays linear.
  for (const m of value.replace(/"[^"]*"|'[^']*'/g, ' ').matchAll(/(?<![\w.-])([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)([a-z%]+)?(?![\w.])/gi)) {
    const n = Number.parseFloat(m[1] ?? '');
    const unit = (m[2] ?? '').toLowerCase();
    if (unit === '' && n === 0) out.push(0);
    else if (unit in CSS_PX) out.push(n * (CSS_PX[unit] as number));
  }
  return out;
}

/** Whether a text colour is clear or faint: transparent, or an alpha under one half. */
function faintColour(value: string): boolean {
  if (/\btransparent\b/.test(value)) return true;
  for (const m of value.matchAll(/#([0-9a-f]{4}|[0-9a-f]{8})\b/g)) {
    const hex = m[1] ?? '';
    if (Number.parseInt(hex.length === 4 ? hex.slice(3).repeat(2) : hex.slice(6), 16) < 128) return true;
  }
  for (const m of value.matchAll(/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(([^()]*)\)/g)) {
    const inner = m[1] ?? '';
    const parts = inner.includes('/') ? [inner.slice(inner.lastIndexOf('/') + 1)] : inner.split(',').slice(3);
    const alpha = parts[0]?.trim();
    if (alpha === undefined || alpha === '') continue;
    const n = Number.parseFloat(alpha) / (alpha.endsWith('%') ? 100 : 1);
    if (!(n >= 0.5)) return true;
  }
  return /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix|light-dark)\([^)]*\(/.test(value) || /\bcolor-mix\(/.test(value);
}

/**
 * The only properties a legal page may set: the ones the three legal style sheets Ayaan merged use
 * (custom properties aside, which are read where they are used). Any other, a prefixed alias such
 * as -webkit-transform included, is a finding: CSS can hide, move, reorder or draw over text under
 * more names than a list of banned ones can hold. A property goes in with his merge, and with a value
 * check in legalStyleProblem if it needs one.
 */
export const LEGAL_STYLE_PROPERTIES: readonly string[] = [
  '-webkit-font-smoothing', 'background', 'border-bottom', 'border-collapse', 'border-top', 'box-sizing', 'color', 'display', 'flex-wrap', 'font', 'font-size',
  'font-weight', 'gap', 'letter-spacing', 'line-height', 'margin', 'max-width', 'padding', 'text-align', 'text-decoration', 'vertical-align', 'width',
];
const LEGAL_STYLE_SET = new Set(LEGAL_STYLE_PROPERTIES);

/**
 * The only declarations a legal page's style sheet may write: those the three legal style sheets
 * Ayaan merged write, each with the rule it sits in (its selector, and any at-rule around it), its
 * property and its value, as written (spaces collapsed: collapseCss; a property name in any case).
 * Custom properties are held too, since a value set through one shows wherever it is used. A value
 * of a property they set can still hide, join or cover text on another selector ("display: inline"
 * on a <div> joins its words to the next; a white background behind a large padding, a thick
 * border or text decoration, white text, a picture font), so any other declaration, or one in
 * another rule, is a finding. A declaration goes in with his merge, as the page's pin does.
 */
export const LEGAL_DECLARATIONS: readonly string[] = [
  ':root { --ink: #1d1d1f }', ':root { --muted: #6e6e73 }', ':root { --blue: #0071e3 }', ':root { --line: rgba(0,0,0,.08) }',
  '* { box-sizing: border-box }',
  'body { margin: 0 }', 'body { background: #fff }', 'body { color: var(--ink) }',
  'body { font: 17px/1.55 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif }', 'body { -webkit-font-smoothing: antialiased }',
  '@supports (font: -apple-system-body) and (-webkit-touch-callout: none) { html { font: -apple-system-body } }',
  '.top { border-bottom: 1px solid var(--line) }',
  '.top a { display: inline-block }', '.top a { padding: 14px 22px }', '.top a { font-weight: 600 }', '.top a { color: var(--ink) }', '.top a { text-decoration: none }', '.top a { letter-spacing: -.01em }',
  'main { max-width: 42em }', 'main { margin: 0 auto }', 'main { padding: 2em 1.3em 4em }',
  'h1 { font-size: 2em }', 'h1 { line-height: 1.15 }', 'h1 { letter-spacing: -.02em }', 'h1 { margin: .2em 0 .3em }',
  'h2 { font-size: 1.25em }', 'h2 { letter-spacing: -.01em }', 'h2 { margin: 2em 0 .5em }',
  'h3 { font-size: 1.05em }', 'h3 { margin: 1.6em 0 .4em }',
  'p, li { color: var(--ink) }', 'li { margin: .35em 0 }', 'a { color: var(--blue) }',
  '.updated { color: var(--muted) }', '.updated { font-size: .9em }',
  'table { border-collapse: collapse }', 'table { width: 100% }', 'table { font-size: .92em }',
  'th, td { border-bottom: 1px solid var(--line) }', 'th, td { padding: .5em .4em }', 'th, td { text-align: left }', 'th, td { vertical-align: top }',
  'footer { border-top: 1px solid var(--line) }', 'footer { color: var(--muted) }', 'footer { font-size: .85em }',
  'footer div { max-width: 42em }', 'footer div { margin: 0 auto }', 'footer div { padding: 1.4em 1.3em }', 'footer div { display: flex }', 'footer div { gap: 1.2em }', 'footer div { flex-wrap: wrap }',
  'footer a { color: var(--muted) }',
];
const LEGAL_DECLARATION_SET = new Set(LEGAL_DECLARATIONS);

/**
 * The most a rule the merged legal sheets write sits in (an at-rule around a rule), and the longest
 * selector and at-rule text they write, all told: a declaration in a deeper or longer one is in no
 * rule they write, and is noted by its own rule, cut short (so a long selector costs once, not once
 * for each declaration under it).
 */
const LEGAL_STYLE_DEPTH = 2;
const LEGAL_PRELUDE_LENGTH = 160;

/** Text cut to a length a finding can show. */
function cut(text: string, length = 60): string {
  return text.length > length ? `${text.slice(0, length - 3)}...` : text;
}

/**
 * A style sheet's declarations written as LEGAL_DECLARATIONS lists them ("footer div { display: flex }"),
 * each with whether that list holds it; one that list cannot hold (outside every rule, in a rule
 * deeper or longer than any it lists, or not "property: value") is a short note of where it is.
 * And a problem in its structure (cssDeclarations).
 */
export function cssDeclarationKeys(css: string): { keys: { key: string; listed: boolean }[]; problem: string | null } {
  const { declarations, problem } = cssDeclarations(css);
  const keys = declarations.map(({ text, block }) => {
    if (!block) return { key: `"${cut(text)}" outside every rule`, listed: false };
    const preludes: string[] = [];
    let length = 0;
    for (let b: CssBlock | null = block; b && preludes.length <= LEGAL_STYLE_DEPTH && length <= LEGAL_PRELUDE_LENGTH; b = b.parent) {
      preludes.unshift(b.prelude);
      length += b.prelude.length;
    }
    if (block.depth > LEGAL_STYLE_DEPTH || length > LEGAL_PRELUDE_LENGTH) return { key: `${cut(block.prelude)} { ${cut(text)} }, in a rule the merged sheets do not write`, listed: false };
    const declared = cssProperty(text);
    const inner = declared ? `${declared.prop}: ${declared.value}` : text;
    const key = `${preludes.map((p) => `${p} { `).join('')}${inner}${' }'.repeat(preludes.length)}`;
    return { key, listed: declared !== null && LEGAL_DECLARATION_SET.has(key) };
  });
  return { keys, problem };
}

/** The display values legal text uses; the others hide a box (table-column), lift text out of the line (ruby) or are unknown. */
const LEGAL_DISPLAY = new Set([
  'block', 'inline', 'inline-block', 'flex', 'inline-flex', 'grid', 'inline-grid', 'flow-root', 'list-item', 'contents', 'table', 'inline-table', 'table-row',
  'table-cell', 'table-row-group', 'table-header-group', 'table-footer-group', 'table-caption', 'inherit', 'initial', 'unset', 'revert', 'revert-layer',
]);

/** About how many font sizes one of each unit is in a line height (lh, the parent's line height, as one). */
const FONT_SIZES: Record<string, number> = { '': 1, '%': 0.01, em: 1, lh: 1, ic: 1, ex: 0.5, ch: 0.5, cap: 0.7 };

/**
 * Whether a line height draws lines over each other: under 0.8 of the font size, written as a bare
 * number, a percentage or a unit of the font (50%, 0.5em and 0.5 alike), or an absolute length under
 * about 12.8 px (0.8 of a 16 px font). A value it cannot read is a problem.
 */
function tightLineHeight(value: string): boolean {
  if (/^(?:normal|inherit|initial|unset|revert|revert-layer)$/.test(value)) return false;
  const m = /^([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)([a-z%]*)$/.exec(value);
  if (!m) return true;
  const n = Number(m[1]);
  const unit = m[2] ?? '';
  if (unit in FONT_SIZES) return !(n * (FONT_SIZES[unit] as number) >= 0.8);
  if (unit in CSS_PX) return !(n * (CSS_PX[unit] as number) >= 12.8);
  return true;
}

/** The line heights in a font shorthand: each word after a slash ("17px/1.55"), outside quoted family names. */
function fontLineHeights(value: string): string[] {
  return [...value.replace(/"[^"]*"|'[^']*'/g, ' ').matchAll(/\/\s*([^\s,/]*)/g)].map((m) => m[1] ?? '');
}

/**
 * The font sizes under 1 of the parent's that the merged legal style sheets use, as written: each
 * relative size under 1 (in %, em, ex, ch and the like, or "smaller") multiplies down the page, so
 * any other is a finding, and an element these shrink inside another is too (legalShrinks).
 */
const LEGAL_FONT_SIZES: readonly string[] = ['.9em', '.92em', '.85em'];

/** A number with a unit of the parent's font (FONT_SIZES), in a CSS value outside quoted names. */
const RELATIVE_SIZE = /(?<![\w.-])([-+]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[-+]?\d+)?)(%|em|ex|ch|cap|ic|lh)(?![\w.])/gi;

/** Whether a font size makes text smaller than its parent's: "smaller", or a size relative to the parent's font under 1. */
function shrinksFont(value: string): boolean {
  const words = value.replace(/"[^"]*"|'[^']*'/g, ' ');
  if (/(?<![\w-])smaller(?![\w-])/i.test(words)) return true;
  for (const m of words.matchAll(RELATIVE_SIZE)) if (!(Number.parseFloat(m[1] ?? '') * (FONT_SIZES[(m[2] ?? '').toLowerCase()] ?? 1) >= 1)) return true;
  return false;
}

/** The part of a font shorthand before its line height (after the slash), outside quoted names: where its size is. */
function fontSizePart(value: string): string {
  const words = value.replace(/"[^"]*"|'[^']*'/g, ' ');
  const slash = words.indexOf('/');
  return slash < 0 ? words : words.slice(0, slash);
}

/** CSS text with each run of CSS white space (space, tab, line breaks) outside strings and escapes read as one space, and none at either end. */
function collapseCss(css: string): string {
  const out = css.replace(/"(?:[^"\\\n\r\f]|\\(?:\r\n|[\s\S]))*"?|'(?:[^'\\\n\r\f]|\\(?:\r\n|[\s\S]))*'?|\\(?:\r\n|[\s\S])|[ \t\n\r\f]+/g, (m) => (/^[ \t\n\r\f]/.test(m) ? ' ' : m));
  return out.slice(out.startsWith(' ') ? 1 : 0, out.endsWith(' ') ? -1 : undefined);
}

/** A block of a style sheet: the prelude of its rule or at-rule (a selector, "@media ..."), as written, and the block it sits in. */
interface CssBlock {
  readonly prelude: string;
  readonly parent: CssBlock | null;
  readonly depth: number;
}

/** A declaration of a style sheet as written, and the block it sits in (null: outside every rule). */
interface CssDeclaration {
  readonly text: string;
  readonly block: CssBlock | null;
}

/**
 * A style sheet's declarations, read with the structure CSS gives them, its comments out first
 * (stripCssComments): outside strings, escapes and brackets, a "{" opens a block, whose prelude runs
 * from the end of the item before it (at the top, from the end of the last block: a ";" there is
 * part of the next rule's prelude, as CSS reads it); "}" closes one; ";" ends a declaration in one.
 * A block left open ends with the sheet, as in a browser, and text after the last rule is a
 * declaration outside every rule. A "{", "}" or ";" inside brackets, which CSS reads otherwise, is
 * a problem, and the reading stops there. Text keeps its spaces collapsed (collapseCss). One pass.
 */
function cssDeclarations(css: string): { declarations: CssDeclaration[]; problem: string | null } {
  const text = stripCssComments(css);
  const declarations: CssDeclaration[] = [];
  const closers: string[] = [];
  let block: CssBlock | null = null;
  let start = 0;
  const declaration = (end: number) => {
    const written = collapseCss(text.slice(start, end));
    if (written !== '') declarations.push({ text: written, block });
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\\') i += text[i + 1] === '\r' && text[i + 2] === '\n' ? 2 : 1;
    else if (c === '"' || c === "'") i = cssStringEnd(text, i);
    else if (c === '(' || c === '[') closers.push(c === '(' ? ')' : ']');
    else if (c === closers.at(-1)) closers.pop();
    else if (c === '{' || c === '}' || c === ';') {
      if (closers.length > 0) return { declarations, problem: `a "${c}" inside brackets, which CSS reads otherwise than these checks` };
      if (c === '{') {
        block = { prelude: collapseCss(text.slice(start, i)), parent: block, depth: (block?.depth ?? 0) + 1 };
        start = i + 1;
      } else if (block) {
        declaration(i);
        if (c === '}') block = block.parent;
        start = i + 1;
      }
    }
  }
  declaration(text.length);
  return { declarations, problem: null };
}

/**
 * A declaration's property (in lower case, but for a custom property's name) and value, as written,
 * from its text with spaces collapsed (collapseCss); null if it has no ":". Only CSS white space
 * is trimmed: a no-break space is part of a name in CSS.
 */
function cssProperty(text: string): { prop: string; value: string } | null {
  const colon = text.indexOf(':');
  if (colon < 0) return null;
  const prop = text.slice(0, text[colon - 1] === ' ' ? colon - 1 : colon);
  return { prop: prop.startsWith('--') ? prop : prop.replace(/[A-Z]+/g, (m) => m.toLowerCase()), value: text.slice(text[colon + 1] === ' ' ? colon + 2 : colon + 1) };
}

/**
 * The elements a legal page's style sheets draw smaller than their parent (a font size or font with
 * a relative size under 1, or "smaller", or set through var()), with small, sub, sup, h5 and h6:
 * read by each selector's last part, its tag or any one of its classes, so it marks every element
 * the rule can apply to and more (pseudo-classes, attributes and the elements above are not read).
 * One inside another is a finding (shrunkTwice): ".updated" inside ".updated" draws at 0.81.
 */
function legalShrinks(sheets: readonly string[]): (tag: Tag) => boolean {
  let all = false;
  const names = new Set<string>();
  const classNames = new Set<string>();
  for (const sheet of sheets) {
    for (const { text, block } of cssDeclarations(sheet).declarations) {
      const declared = block && cssProperty(decodeCss(decodeEscapes(text)));
      if (!block || !declared || (declared.prop !== 'font' && declared.prop !== 'font-size')) continue;
      const value = declared.value.toLowerCase();
      if (!/var\(/.test(value) && !shrinksFont(declared.prop === 'font' ? fontSizePart(value) : value)) continue;
      for (const selector of decodeCss(decodeEscapes(block.prelude)).split(',')) {
        const subject = selector.trim().split(/[\s>+~]+/).at(-1) ?? '';
        const found = subject.match(/\.-?[_a-zA-Z\u0080-\uffff][-\w\u0080-\uffff]*/g) ?? [];
        const name = /^[a-zA-Z][\w-]*/.exec(subject)?.[0].toLowerCase();
        if (found.length > 0) for (const c of found) classNames.add(c.slice(1));
        else if (name) names.add(name);
        else all = true;
      }
    }
  }
  return (tag) => sizeReducing(tag) || (!tag.foreign && (all || names.has(tag.name) || (tag.attrs.class ?? '').split(/[\t\n\f\r ]+/).some((c) => classNames.has(c))));
}

/** Whether the value of a property legal text uses can hide, shrink, move or write text. */
function legalStyleProblem(prop: string, value: string): boolean {
  if (prop === 'display') return !value.split(/\s+/).every((word) => LEGAL_DISPLAY.has(word));
  if (prop === 'font-size') return /\(/.test(value) || cssLengths(value).some((px) => px < 8) || (shrinksFont(value) && !LEGAL_FONT_SIZES.includes(value));
  if (prop === 'font') return /\(/.test(value) || cssLengths(value).some((px) => px < 8) || shrinksFont(fontSizePart(value)) || fontLineHeights(value).some(tightLineHeight);
  if (prop === 'line-height') return tightLineHeight(value);
  if (prop === 'color') return faintColour(value);
  if (prop === 'margin') return /\(/.test(value) || cssLengths(value).some((px) => px <= -16);
  if (prop === 'letter-spacing') return /\(/.test(value) || cssLengths(value).some((px) => px < -2);
  if (prop === 'vertical-align') return /\d|\(/.test(value);
  if (prop === 'flex-wrap') return /-reverse\b/.test(value);
  return false;
}

/**
 * CSS on a legal page that can hide, shrink, move or write its text: a declaration the style
 * sheets Ayaan merged do not write in that rule (LEGAL_DECLARATIONS), a property they do not set
 * (LEGAL_STYLE_PROPERTIES), or a value of one they set that can (legalStyleProblem). A value set
 * through a custom property (var()) is read as each value it can stand for. The pin
 * (LEGAL_PAGE_SHA256) is what keeps a legal page as merged; this catches a mistake before he reads it.
 */
function legalStyleFindings(where: string, css: string): Finding[] {
  // Comments out as CSS reads them: a "/*" inside a string starts none (stripCssComments).
  const clean = decodeCss(decodeEscapes(stripCssComments(css)));
  const found = new Set<string>();
  if (/@font-face/i.test(clean)) found.add('@font-face (a font can draw any letter as another, or as nothing)');
  if (/@counter-style|@property/i.test(clean)) found.add('@counter-style or @property (a marker or a typed value can write or hide text)');
  // A picture can show any words, and no check reads it. Read with the comments in: "/*" inside a
  // string starts no comment, so a rule between two such strings applies.
  const loads = decodeCss(decodeEscapes(css));
  if (/url\(|@import/i.test(loads) || CSS_PICTURE_FUNCTION.test(loads)) found.add('url(), image-set(), @import or another picture or file it loads, which can show any words');
  // A declaration: a name and a value that ends at ";" or "}" ("a:hover {" is a selector).
  const declarations = [...clean.matchAll(/(?:^|[{;}])\s*([-\w]+)\s*:\s*([^;{}]*)(?=[;}]|$)/g)].map((m) => ({
    prop: (m[1] ?? '').toLowerCase(),
    value: (m[2] ?? '').replace(/!\s*important\s*$/i, '').trim().toLowerCase(),
  }));
  const custom = new Map<string, Set<string>>();
  for (const { prop, value } of declarations) if (prop.startsWith('--')) custom.set(prop, (custom.get(prop) ?? new Set()).add(value));
  // Every value a declaration can take, its var()s replaced by what they can stand for (a fallback
  // with brackets, or too many to read, is null: read as a problem).
  const VAR = /var\(\s*(--[-\w]+)\s*(?:,([^()]*))?\)/;
  const resolve = (value: string): string[] | null => {
    let values = [value];
    for (let round = 0; round < 16; round++) {
      const next: string[] = [];
      for (const v of values) {
        const m = VAR.exec(v);
        const options = m ? [...(custom.get(m[1] ?? '') ?? []), ...(m[2] === undefined ? [] : [m[2].trim()])] : [];
        if (!m) next.push(v);
        else for (const option of options.length > 0 ? options : ['']) next.push(v.slice(0, m.index) + option + v.slice(m.index + m[0].length));
        if (next.length > 256) return null;
      }
      if (next.every((v) => !/var\(/.test(v))) return next;
      values = next;
    }
    return null;
  };
  const unused = new Set<string>();
  for (const { prop, value } of declarations) {
    if (prop.startsWith('--')) continue;
    if (!LEGAL_STYLE_SET.has(prop)) {
      unused.add(prop);
      continue;
    }
    const values = resolve(value);
    if (values === null || values.some((resolved) => legalStyleProblem(prop, resolved))) found.add(`${prop}: ${value}`);
  }
  // Each declaration, with the rule it sits in, as the merged sheets write it (LEGAL_DECLARATIONS).
  const { keys, problem } = cssDeclarationKeys(css);
  const other = keys.filter((k) => !k.listed).map((k) => cut(k.key, 120));
  const shown = [...new Set(other)].slice(0, 5).map((k) => `"${k}"`).join(', ');
  return [
    ...[...found].map((what) => ({ check: 'markup' as CheckId, where, message: `has style that can hide, shrink, move or write text (${what}); the legal pages Ayaan merged use none` })),
    ...[...unused].map((prop) => ({ check: 'markup' as CheckId, where, message: `sets ${prop}, a property the legal style sheets Ayaan merged do not use: a legal page sets only those (LEGAL_STYLE_PROPERTIES), since CSS can hide, move or draw over text under many names` })),
    ...(other.length > 0 ? [{ check: 'markup' as CheckId, where, message: `writes ${other.length === 1 ? 'a declaration' : `${other.length} declarations`} the legal style sheets Ayaan merged do not (${shown}): a legal page writes only theirs, each in the rule it sits in (LEGAL_DECLARATIONS), since a value on another selector can hide, join, move or cover text too` }] : []),
    ...(problem ? [{ check: 'markup' as CheckId, where, message: `has ${problem}; the legal style sheets Ayaan merged have none` }] : []),
  ];
}

/**
 * A legal page (LEGAL_PAGES). Its text is pinned (LEGAL_PAGE_SHA256), and it gets every check a
 * generated page gets, but for these:
 * - its numbers are not traced: legal text dates itself and numbers its sections, days and ages;
 * - its prices are pinned instead: only the agreed figures (LEGAL_PRICES), whole and as written,
 *   anywhere in the file; no other money in any currency or in words; no price data in meta tags
 *   or itemprops, and no price snapshot cited;
 * - the slot marks drafts use (LEGAL_SLOTS) and elements the HTML standard does not know are
 *   placeholders; "null" and "undefined" are legal English, not unfilled values (LEGAL_PLACEHOLDER);
 * - it uses only the elements of legal text (LEGAL_ELEMENTS);
 * - its <style> is allowed and read as a style sheet (a <style> inside SVG is not), writes only the
 *   declarations the merged sheets write, each in its rule (LEGAL_DECLARATIONS), sets only the
 *   properties they set, and nothing that hides, shrinks or moves text (legalStyleFindings); it
 *   loads no script and no outside style sheet;
 * - a robots meta is optional, but one it has must be "index,follow" or "noindex,follow";
 * - it needs no waitlist form, and carries no form at all;
 * - it may write Billett's number once, in its contact line: one short <p> or <address> in the body,
 *   closed, marked data-contact; nowhere else while cta is "waitlist", and never as a link then;
 * - from an <a href> it may link to the sites in LEGAL_OUTBOUND_HOSTS (linkFindings).
 */
function legalFindings(page: SitePage, site: Site, ctx: ValidationContext, ld: StructuredData): Finding[] {
  const findings: Finding[] = [];
  const add = (check: CheckId, message: string) => findings.push({ check, where: page.path, message });
  const tags = startTags(page.html);

  // Line endings do not count: a checkout that writes CRLF reads the same page.
  const sha256 = pinHash(page.html);
  const pinned = (ctx.legalSha256 ?? LEGAL_PAGE_SHA256)[page.path];
  if (sha256 !== pinned) add('file', `is not the text Ayaan merged: a legal page changes only with his merge, which writes its new sha256 in LEGAL_PAGE_SHA256 (seo/validators/index.ts): ${sha256}`);

  const other = legalPrices(page.html);
  if (other.length > 0) add('price', `shows prices other than the agreed legal figures (${LEGAL_PRICES.join(', ')}): ${other.slice(0, 5).map((p) => `"${p}"`).join(', ')}`);
  findings.push(...priceTagFindings(page.path, tags));
  if (tags.some((tag) => 'data-snapshot' in tag.attrs)) add('price', 'cites a price snapshot (data-snapshot); a legal page cites none');

  const extra = [...readableAttributes(page.html), ...svgDataTexts(page.html), ...ld.texts];
  // With pictures and controls joined too: one drawn with no size shows "TO<svg></svg>DO" as "TODO";
  // and with a table row's cells joined, as cells drawn with no gap show "TO</td><td>DO".
  const cells: Layout = { joinCells: true };
  const shown = fold([visibleText(page.html), visibleText(page.html, [], true), visibleText(page.html, [], false, cells), visibleText(page.html, [], true, cells), ...extra].map(normalizeText).join(' ¦ '));
  const placeholder = LEGAL_PLACEHOLDER.exec(shown) ?? LOREM.exec(shown) ?? LEGAL_SLOTS.exec(shown);
  if (placeholder) add('placeholder', `has an unfilled placeholder: "${around(shown, placeholder.index)}"`);
  const unknown = tags.find((tag) => !tag.foreign && !HTML_ELEMENTS.has(tag.name));
  if (unknown) add('placeholder', `has an element the HTML standard does not know, <${unknown.name}>: an unfilled slot written as a tag?`);
  const unused = [...new Set(tags.filter((tag) => (tag.foreign || HTML_ELEMENTS.has(tag.name)) && !LEGAL_ELEMENTS.has(tag.name)).map((tag) => `<${tag.name}>`))];
  if (unused.length > 0) add('markup', `has elements legal text does not use (${unused.join(', ')}): the words around them may be shown other than these checks read them`);

  findings.push(...canonicalFindings(page, true), ...structureFindings(page), ...markupFindings(page, true, ASSET_SHA256, PAGE_SVG_SHA256, legalShrinks(styleBodies(page.html))), ...eventFindings(page, ld.mainTypes, ctx));
  if (robotsOf(page).length > 0) findings.push(...robotsFindings(page));
  for (const css of styleBodies(page.html)) findings.push(...cssFindings(page.path, css, site, LEGAL_OTHER), ...legalStyleFindings(page.path, css));
  // Nothing loads into a legal page: no script but structured data, no outside style sheet.
  for (const tag of tags) {
    if (tag.name === 'script' && (tag.attrs.type ?? '').trim().toLowerCase() !== 'application/ld+json') add('markup', 'loads a script; a legal page needs none');
    if (tag.name === 'link' && relIncludes(tag, 'stylesheet')) add('markup', 'loads a style sheet; a legal page keeps its own in a <style>');
  }

  if (tags.some((tag) => tag.name === 'form' || 'formaction' in tag.attrs)) add('cta', 'a legal page carries no form');
  // The contact line: one short, closed <p> or <address> in the body, with Billett's number at most once.
  const contactTags = tags.filter((tag) => 'data-contact' in tag.attrs);
  const contact = elementRanges(page.html, (tag) => 'data-contact' in tag.attrs);
  if (contactTags.length > 1) add('cta', `has ${contactTags.length} contact lines (data-contact); a legal page has one`);
  const body = tags.find((tag) => tag.name === 'body');
  // (More than one is reported above: the first few are enough to read.)
  contactTags.slice(0, 5).forEach((tag, i) => {
    const [from, to] = contact[i] as [number, number];
    const closed = new RegExp(`</${tag.name}\\s*>$`, 'i').test(page.html.slice(from, to));
    const text = normalizeText(visibleText(page.html.slice(from, to)));
    const numbers = Math.max(billettNumberIn(text).length, billettNumberIn(visibleText(page.html.slice(from, to), [], true)).length);
    if (!['p', 'address'].includes(tag.name) || !body || tag.start < body.start || !closed || text.length > 200 || numbers > 1) {
      add('cta', `the contact line (data-contact) must be one short <p> or <address> in the body, closed, with Billett's number at most once; this is a <${tag.name}>${closed ? '' : ' that is never closed'} with ${text.length} characters`);
    }
  });
  const links = pageLinks(page, ld.urls).map((link) => ({ ...link, url: parsed(link.ref, page.path) }));
  if (ctx.cta === 'waitlist') {
    findings.push(...waitlistLinkFindings(page.path, links));
    const outside = [visibleText(page.html, outermost(contact)), visibleText(page.html, outermost(contact), true), ...extra].map(normalizeText).join(' ¦ ');
    findings.push(...waitlistTextFindings(page.path, outside).map((f) => ({ ...f, message: `${f.message} (outside the contact line)` })));
  } else if (links.some((link) => link.url?.href === SITE.waitlistUrl)) {
    add('cta', 'cta is "text", so the page has no waitlist link');
  }
  return findings;
}

function landingCtaFindings(page: SitePage): Finding[] {
  const form = startTags(page.html).some((tag) => tag.name === 'form' && tag.attrs.id === 'join');
  if (form && page.html.includes(SITE.waitlistUrl)) return [];
  return [{ check: 'cta', where: page.path, message: `the landing page's waitlist form (#join, posting to ${SITE.waitlistUrl}) is missing` }];
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
