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
import { comments, decodeEntities, elementRanges, firstElementText, hasBareLessThan, isUrlValue, normalizeText, readableAttributes, scriptBodies, startTags, stripTags, styleBodies, type Tag, unclosedTag, visibleText, VOID } from './html.ts';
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

/** Whether a file is one of the landing page's own, copied unchanged (LANDING_FILES in seo/site.ts). */
export function isLandingFile(file: string): boolean {
  return LANDING_FILES.some((name) => file === `/${name}` || file.startsWith(`/${name}/`));
}

export function validateSite(site: Site, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];
  const pageFiles = new Set(site.pages.map((page) => (page.path.endsWith('/') ? `${page.path}index.html` : page.path)));
  for (const [file, text] of site.textFiles) {
    findings.push(...marketplaceFindings(file, text));
    if (!pageFiles.has(file)) findings.push(...textFileFindings(file, text, site, ctx));
  }
  for (const file of site.files) {
    if (site.textFiles.has(file)) continue;
    const ext = /\.([a-z0-9]+)$/i.exec(file)?.[1]?.toLowerCase() ?? '';
    if (!BINARY_TYPES.includes(ext)) findings.push({ check: 'file', where: file, message: `a binary file of a type the validators cannot read (allowed: ${BINARY_TYPES.join(', ')})` });
  }
  for (const page of site.pages) {
    const ld = structuredData(page);
    findings.push(...ld.findings, ...linkFindings(page, site, ld.urls));
    if (page.type === 'landing') {
      findings.push(...landingCtaFindings(page), ...landingPriceFindings(page.path, page.html), ...canonicalFindings(page, false));
      continue;
    }
    if (page.type === 'legal') {
      findings.push(...legalFindings(page, site, ctx, ld));
      continue;
    }
    findings.push(
      ...contentFindings(page, ctx, ld.texts),
      ...canonicalFindings(page, true),
      ...robotsFindings(page),
      ...structureFindings(page),
      ...markupFindings(page),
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
const OTHER_BASE64 = /data:[a-z]+\/[a-z0-9.+-]+(?:;[^,;"]*)*;base64,([a-z0-9+/=\s]+)/gi;
/** A data: link's payload runs to the double quote that closes its attribute (it may hold spaces, "<", "'" and line breaks). */
const DATA_TEXT = /data:[a-z]+\/[a-z0-9.+-]+((?:;[^,;"]*)*),([^"]+)/gi;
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
function readings(text: string, sep = ' '): string[] {
  const kept = text.replace(RASTER_DATA, ' ');
  const payloads = [
    ...[...kept.matchAll(OTHER_BASE64)].map((m) => Buffer.from((m[1] ?? '').replace(/\s/g, ''), 'base64').toString('utf8')),
    ...[...kept.matchAll(DATA_TEXT)].filter((m) => !/;base64$/i.test(m[1] ?? '')).map((m) => percentDecode((m[2] ?? '').replace(/[\t\n\r]/g, ''))),
  ];
  const raw = [kept, ...payloads].join('\n');
  return [raw, stripTags(raw, sep)].map((view) => fold(normalizeText(decodeEscapes(decodeEntities(view)))));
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

export function marketplaceFindings(where: string, text: string): Finding[] {
  const findings: Finding[] = [];
  // Also with every tag joined: a style sheet can show two blocks in a row with no space between.
  const views = [...readings(text), ...readings(text, '').slice(1)];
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
  const out: StructuredData = { findings: [], texts: [], urls: [], mainTypes: [] };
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
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Prices, numbers and placeholders: what a reader sees on a generated page, or a search result
// shows for it
// ---------------------------------------------------------------------------------------------

const PRICE = /[$€£¥₹₩₽¢]\s?\d|\d\s?(?:USD|dollars?|bucks?|cents?)\b|\bUSD\s?\d|\d\s?(?:[¢€£¥₹₩₽]|(?:EUR|GBP|euros?|pounds?)\b)/iu;
const NUMBER_WORDS = 'zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|billion|half';
const SEP = '[\\s\\p{Pd}]+';
const SPELLED = `\\b(?:${NUMBER_WORDS})(?:${SEP}(?:${NUMBER_WORDS}|and))*${SEP}`;
/** "Half off" is a price; "the second half off the bench" is not. */
const SPELLED_PRICE = new RegExp(`${SPELLED}(?:dollars?|bucks?|cents?|usd)\\b|\\bhalf${SEP}(?:the\\s+)?price\\b|\\bhalf(?<!\\b(?:first|second)[\\s\\p{Pd}]+half)${SEP}off\\b`, 'iu');
const SPELLED_PERCENT = new RegExp(`${SPELLED}(?:percent|per\\s+cent)\\b`, 'iu');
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
 * The price, placeholder and number checks on text a reader sees. `numberText` is the same text
 * with step numbers left out; the copyright year and sourced strings are taken out here.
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
  const counted = blankOut(numberText, all).split(`© ${ctx.year}`).join(' ');
  const untraced = new Set(counted.split(/\s+/).filter((token) => /\p{Nd}/u.test(token)));
  for (const m of counted.matchAll(NUMBER_WORD)) untraced.add(m[0]);
  const percent = SPELLED_PERCENT.exec(counted);
  if (percent) untraced.add(percent[0]);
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

function contentFindings(page: SitePage, ctx: ValidationContext, ldTexts: readonly string[]): Finding[] {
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
  // structured data; for the number check, step numbers out too.
  const extra = [...readableAttributes(page.html), ...svgDataTexts(page.html), ...ldTexts].map(normalizeText);
  const text = [visibleText(page.html, snapshotSkip), ...extra].join(' ¦ ');
  const numberText = [visibleText(page.html, [...snapshotSkip, ...ordinalSkip]), ...extra].join(' ¦ ');
  findings.push(...textFindings(page.path, text, numberText, ctx));
  return findings;
}

const SVG_DATA = /data:image\/svg\+xml((?:;[^,;"]*)*),/gi;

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

/** The decoded documents of the data:image/svg+xml links in an attribute value. */
function svgPayloads(value: string): string[] {
  // Browsers drop tabs and line breaks inside a link.
  const clean = value.replace(/[\t\n\r]/g, '').trim();
  const out: string[] = [];
  for (const m of clean.matchAll(SVG_DATA)) {
    const from = (m.index ?? 0) + m[0].length;
    // A link that is the whole value runs to its end; one in a list (srcset) to the next space.
    const raw = m.index === 0 ? clean.slice(from) : (/^\S*/.exec(clean.slice(from))?.[0] ?? '');
    out.push(/;base64$/i.test(m[1] ?? '') ? Buffer.from(percentDecode(raw).replace(/\s/g, ''), 'base64').toString('utf8') : percentDecode(raw));
    if (m.index === 0) break;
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
  if (isLandingFile(file) && !LEGAL_PAGES.some((page) => file.startsWith(page))) return landingPriceFindings(file, text);
  if (text.trim() === '') return [];
  const findings: Finding[] = [];
  const priced = (what: string, body = text) => {
    const other = otherPrices(body, []);
    if (other.length > 0) findings.push({ check: 'price', where: file, message: `${what} carries a price: ${other.slice(0, 5).map((p) => `"${p}"`).join(', ')}` });
  };
  // Every style sheet and script is one Ayaan merged (ASSET_SHA256).
  if (/\.(?:css|m?js)$/i.test(file)) {
    const pinned = (ctx.assetSha256 ?? ASSET_SHA256)[file];
    const sha256 = pinHash(text);
    if (pinned === undefined) findings.push({ check: 'file', where: file, message: `is a style sheet or script Ayaan has not merged: each one the site publishes is pinned in ASSET_SHA256 (seo/validators/index.ts), and changes only with his merge: ${sha256}` });
    else if (sha256 !== pinned) findings.push({ check: 'file', where: file, message: `is not the file Ayaan merged: a style sheet or script changes only with his merge, which writes its new sha256 in ASSET_SHA256 (seo/validators/index.ts): ${sha256}` });
  }
  if (/^\/assets\/[^/]+\.js$/i.test(file)) {
    priced('the script');
    return findings;
  }
  if (/\.css$/i.test(file)) {
    priced('the style sheet');
    return [...findings, ...cssFindings(file, text, site)];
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
    readable = visibleText(readable);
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

/** The words the waitlist form's label hides for screen readers (templates/cta.ts). */
const JOIN_LABEL_HIDDEN = ': your phone number';

/** `styleSheets`: <style> elements are allowed, and their CSS is read by cssFindings instead (the legal pages). */
function markupFindings(page: SitePage, styleSheets = false): Finding[] {
  const found = new Set<string>();
  // The one place the visually-hidden class belongs: the waitlist form's label (templates/cta.ts),
  // inside the waitlist form, hiding exactly JOIN_LABEL_HIDDEN.
  const forms = elementRanges(page.html, (tag) => tag.name === 'form' && 'data-waitlist' in tag.attrs);
  const joinLabels = elementRanges(page.html, (tag) => tag.name === 'label' && classes(tag).includes('join-label') && tag.attrs.for === 'join-phone' && forms.some(([from, to]) => from < tag.start && tag.start < to));
  for (const [from, to] of elementRanges(page.html, (tag) => classes(tag).includes('visually-hidden'))) {
    const inLabel = joinLabels.some(([start, end]) => start < from && to <= end);
    if (!inLabel || visibleText(page.html.slice(from, to)) !== JOIN_LABEL_HIDDEN) {
      found.add('the visually-hidden class outside the waitlist form\'s label (hidden text is read joined to the text around it)');
    }
  }
  for (const [from, to] of elementRanges(page.html, (tag) => ['audio', 'video', 'canvas'].includes(tag.name))) {
    if (visibleText(page.html.slice(from, to)).trim() !== '') found.add('fallback text inside <audio>, <video> or <canvas> (not shown where the media plays)');
  }
  // SVG draws its text in any order, size or colour, and a picture's <title> is never shown: pages
  // write their words in HTML, and name a picture with aria-label.
  for (const [from, to] of elementRanges(page.html, (tag) => tag.name === 'svg' && !tag.foreign)) {
    if (visibleText(page.html.slice(from, to)).trim() !== '') found.add('text inside an SVG picture (SVG can place, hide or reorder each letter; write words in HTML, and name a picture with aria-label)');
  }
  if (BIDI.test(decodeEscapes(decodeEntities(page.html)))) found.add('right-to-left letters or bidirectional text controls (a browser shows the text in another order than these checks read it)');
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
    if (['template', 'datalist', 'rp', 'dialog'].includes(tag.name)) found.add(`a <${tag.name}> element (its text is not shown, and is read joined to the text around it)`);
    const ltrPage = tag.name === 'html' && (tag.attrs.dir ?? '').trim().toLowerCase() === 'ltr';
    if (tag.name === 'bdo' || tag.name === 'bdi' || ('dir' in tag.attrs && !ltrPage)) found.add('<bdo>, <bdi> or a dir attribute (a browser shows the text in another order than these checks read it)');
    if ((tag.foreign || tag.name === 'svg') && hidesSvg(tag)) found.add('an SVG attribute that hides text (display, visibility, opacity, font-size or fill)');
    // On a legal page an unknown element is a slot written as a tag (legalFindings).
    if (!tag.foreign && !HTML_ELEMENTS.has(tag.name) && page.type !== 'legal') found.add(`an element the HTML standard does not know (<${tag.name}>), which a browser shows with no rules these checks know`);
    if (['ruby', 'rt', 'rb', 'rtc'].includes(tag.name)) found.add(`ruby text (<${tag.name}>), shown above the words, not among them`);
    if (classes(tag).includes('done')) found.add('the "done" class, which hides the send button once the waitlist script sets it; pages never write it');
    if (tag.selfClosing && !tag.foreign && !VOID.has(tag.name)) found.add(`<${tag.name} ... /> (browsers ignore the "/" and leave the element open)`);
    if ('typeof' in tag.attrs || 'vocab' in tag.attrs || ('property' in tag.attrs && tag.name !== 'meta')) found.add('RDFa attributes (structured data goes in JSON-LD)');
    if (['itemscope', 'itemtype', 'itemprop', 'itemid', 'itemref'].some((name) => name in tag.attrs)) found.add('microdata attributes (structured data goes in JSON-LD)');
    if (Object.keys(tag.attrs).some((name) => /^on[a-z]/i.test(name))) found.add('an event handler attribute (onclick, onload, ...), which is an inline script');
  }
  for (const body of scriptBodies(page.html, 'application/ld+json')) if (/<!--|<\/?script/i.test(body)) found.add('"<!--" or "<script" inside structured data');
  if (comments(page.html).length > 0) found.add('an HTML comment (generated pages carry none)');
  if (/<!\[CDATA\[/i.test(page.html)) found.add('a CDATA section');
  if (unclosedTag(page.html) >= 0) found.add('a tag that never closes');
  if (hasBareLessThan(page.html)) found.add('an unescaped "<" in the text');
  return [...found].map((what) => ({ check: 'markup', where: page.path, message: `has ${what}: text there escapes the price and number checks` }));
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
  const clean = decodeCss(decodeEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ' ')));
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
  for (const m of clean.matchAll(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi)) refs.add((m[2] ?? '').trim());
  for (const m of clean.matchAll(/@import\s+(['"])([^'"]*)\1/gi)) refs.add((m[2] ?? '').trim());
  for (const m of clean.matchAll(/image-set\(([^)]*)\)/gi)) for (const q of (m[1] ?? '').matchAll(/(['"])([^'"]*)\1/g)) refs.add((q[2] ?? '').trim());
  // Web addresses written anywhere, but for those inside inline pictures (an SVG's xmlns, "//" in base64).
  for (const m of clean.replace(/url\(\s*(["']?)data:[\s\S]*?\1\s*\)/gi, ' ').matchAll(URL_IN_TEXT)) refs.add(m[0]);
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
  const shown = [visibleText(page.html), visibleText(page.html, [], ''), ...readableAttributes(page.html), ...svgDataTexts(page.html), ...ld.texts].map(normalizeText).join(' ¦ ');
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
  const shown = billettNumber().exec(text);
  return shown ? [{ check: 'cta', where, message: `cta is "waitlist", so nothing shows Billett's text line yet: "${shown[0]}"` }] : [];
}

let billettNumberRe: RegExp | null = null;

/**
 * Billett's number as a whole word, by its ten digits, with or without the country code, and with
 * any spaces, dashes, dots or brackets between the groups: "+1 (225) 544-8890", "(225)544-8890",
 * "225 544-8890", "2255448890".
 */
function billettNumber(): RegExp {
  if (!billettNumberRe) {
    const d = SMS_NUMBER.replace(/^\+1/, '');
    const sep = '[\\s\\p{Pd}.]*';
    const body = `\\(?\\s*${d.slice(0, 3)}\\s*\\)?${sep}${d.slice(3, 6)}${sep}${d.slice(6)}`;
    billettNumberRe = new RegExp(`(?<![\\p{L}\\p{N}])(?:\\+?\\s*1${sep})?${body}(?![\\p{L}\\p{N}])`, 'u');
  }
  return billettNumberRe;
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
    + 'a abbr b cite code data dfn em i kbd mark q s samp small span strong sub sup time u var wbr ins del '
    + 'svg g path rect circle ellipse line polyline polygon defs lineargradient radialgradient stop').split(' '),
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
  for (const view of readings(html, BLOCK_MARK)) {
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

/**
 * CSS on a legal page that can hide, shrink or move its text: none of it is in the style sheets
 * Ayaan merged. The pin (LEGAL_PAGE_SHA256) is what keeps a legal page as merged; this catches a
 * mistake before he reads it.
 */
function legalStyleFindings(where: string, css: string): Finding[] {
  const clean = decodeCss(decodeEscapes(css.replace(/\/\*[\s\S]*?\*\//g, ' ')));
  const found = new Set<string>();
  if (/@font-face/i.test(clean)) found.add('@font-face (a font can draw any letter as another, or as nothing)');
  for (const m of clean.matchAll(/(?:^|[{;}])\s*([-\w]+)\s*:\s*([^;}]*)/g)) {
    const prop = (m[1] ?? '').toLowerCase();
    const value = (m[2] ?? '').trim().toLowerCase();
    const size = /(?:^|[\s/])(-?\d*\.?\d+)(px|pt|em|rem|%|ch|ex|vw|vh)?\b/.exec(value);
    const tiny = size !== null && (() => {
      const n = Number.parseFloat(size[1] ?? '');
      const unit = size[2] ?? '';
      return n <= 0 || (['em', 'rem', 'ch', 'ex'].includes(unit) && n < 0.5) || (unit === 'px' && n < 8) || (unit === 'pt' && n < 6) || (unit === '%' && n < 50);
    })();
    const hides =
      (prop === 'display' && value === 'none')
      || (prop === 'visibility' && /hidden|collapse/.test(value))
      || (prop === 'font-size' && tiny)
      || (prop === 'font' && size !== null && tiny)
      || (/^(?:color|-webkit-text-fill-color)$/.test(prop) && /transparent|(?:rgba|hsla)\([^)]*[,/]\s*0?\.?0+\s*\)|#[0-9a-f]{3}0\b|#[0-9a-f]{6}00\b/.test(value))
      || (prop === 'content' && /\p{L}|\p{N}/u.test(value.replace(/^(?:none|normal)$/, '')))
      || (/-reverse\b/.test(value) && /^(?:flex-direction|flex-flow)$/.test(prop))
      || ['opacity', 'filter', 'clip', 'clip-path', 'mask', 'mask-image', '-webkit-mask', '-webkit-mask-image', 'transform', 'translate', 'scale', 'rotate',
        'text-indent', 'position', 'top', 'left', 'right', 'bottom', 'inset', 'float', 'order', 'overflow', 'overflow-x', 'overflow-y', 'text-overflow',
        'height', 'max-height', 'direction', 'unicode-bidi', 'writing-mode'].includes(prop);
    if (hides) found.add(`${prop}: ${value}`);
  }
  return [...found].map((what) => ({ check: 'markup' as CheckId, where, message: `has style that can hide, shrink or move text (${what}); the legal pages Ayaan merged use none` }));
}

/**
 * A legal page (LEGAL_PAGES). Its text is pinned (LEGAL_PAGE_SHA256), and it gets every check a
 * generated page gets, but for these:
 * - its numbers are not traced: legal text dates itself and numbers its sections, days and ages;
 * - its prices are pinned instead: only the agreed figures (LEGAL_PRICES), whole and as written,
 *   anywhere in the file; no other money in any currency or in words; no price data in meta tags
 *   or itemprops, and no price snapshot cited;
 * - the slot marks drafts use (LEGAL_SLOTS) and elements the HTML standard does not know are
 *   placeholders; "null and void" is legal English, not an unfilled value;
 * - it uses only the elements of legal text (LEGAL_ELEMENTS);
 * - its <style> is allowed and read as a style sheet (a <style> inside SVG is not), and sets
 *   nothing that hides, shrinks or moves text (legalStyleFindings); it loads no script and no
 *   outside style sheet;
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
  const shown = fold([visibleText(page.html), ...extra].map(normalizeText).join(' ¦ ')).replace(/\bnull and void\b/gi, (m) => ' '.repeat(m.length));
  const placeholder = PLACEHOLDER.exec(shown) ?? LOREM.exec(shown) ?? LEGAL_SLOTS.exec(shown);
  if (placeholder) add('placeholder', `has an unfilled placeholder: "${around(shown, placeholder.index)}"`);
  const unknown = tags.find((tag) => !tag.foreign && !HTML_ELEMENTS.has(tag.name));
  if (unknown) add('placeholder', `has an element the HTML standard does not know, <${unknown.name}>: an unfilled slot written as a tag?`);
  const unused = [...new Set(tags.filter((tag) => (tag.foreign || HTML_ELEMENTS.has(tag.name)) && !LEGAL_ELEMENTS.has(tag.name)).map((tag) => `<${tag.name}>`))];
  if (unused.length > 0) add('markup', `has elements legal text does not use (${unused.join(', ')}): the words around them may be shown other than these checks read them`);

  findings.push(...canonicalFindings(page, true), ...structureFindings(page), ...markupFindings(page, true), ...eventFindings(page, ld.mainTypes, ctx));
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
  contactTags.forEach((tag, i) => {
    const [from, to] = contact[i] as [number, number];
    const closed = new RegExp(`</${tag.name}\\s*>$`, 'i').test(page.html.slice(from, to));
    const text = normalizeText(visibleText(page.html.slice(from, to)));
    const numbers = text.match(new RegExp(billettNumber().source, 'gu'))?.length ?? 0;
    if (!['p', 'address'].includes(tag.name) || !body || tag.start < body.start || !closed || text.length > 200 || numbers > 1) {
      add('cta', `the contact line (data-contact) must be one short <p> or <address> in the body, closed, with Billett's number at most once; this is a <${tag.name}>${closed ? '' : ' that is never closed'} with ${text.length} characters`);
    }
  });
  const links = pageLinks(page, ld.urls).map((link) => ({ ...link, url: parsed(link.ref, page.path) }));
  if (ctx.cta === 'waitlist') {
    findings.push(...waitlistLinkFindings(page.path, links));
    const outside = [visibleText(page.html, contact), ...extra].map(normalizeText).join(' ¦ ');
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
