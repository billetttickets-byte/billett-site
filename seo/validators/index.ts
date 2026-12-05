/**
 * The validators (spec 4.2): checks every published file before it ships. CI runs them on every
 * pull request (npm run validate), and the deploy runs them again, so a failing page blocks both
 * the merge and the deploy. Only Ayaan merges changes to seo/validators/ (PROTECTED_PATHS).
 *
 * Which pages each check covers:
 * - every published file: marketplace names and sites; binary files must be of a known type;
 * - every page: internal links, repeated titles and H1s, structured data;
 * - generated pages: prices, untraced numbers, placeholders, off-site links, canonical, robots,
 *   markup that hides text from these checks, and the call to action;
 * - the landing page is copied unchanged and keeps its demo (agreed Dec 4), so its prices are
 *   pinned to the agreed demo figures (LANDING_DEMO_PRICES) and its numbers are not checked.
 */

import { Buffer } from 'node:buffer';
import type { Cta } from '../gates.ts';
import { SITE } from '../site.ts';
import { decodeEntities, elementRanges, firstElementText, isUrlValue, normalizeText, readableAttributes, scriptBodies, startTags, stripTags, type Tag, visibleText, withoutCode } from './html.ts';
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
  /** "landing", a generated page type (team_hub, guide, event, ...), or "unknown". */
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

/** Binary files the site may publish. Every other file is read as text, or is a finding. */
export const BINARY_TYPES: readonly string[] = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'ico', 'mp4', 'webm', 'mov', 'm4v', 'mp3', 'woff', 'woff2'];

export function validateSite(site: Site, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];
  for (const [file, text] of site.textFiles) {
    findings.push(...marketplaceFindings(file, text));
    if (/\.css$/i.test(file)) findings.push(...cssFindings(file, text, site));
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
      findings.push(...landingCtaFindings(page), ...landingPriceFindings(page), ...canonicalFindings(page, false));
      continue;
    }
    findings.push(
      ...contentFindings(page, ctx, ld.texts),
      ...canonicalFindings(page, true),
      ...robotsFindings(page),
      ...structureFindings(page),
      ...markupFindings(page),
      ...ctaFindings(page, ctx.cta),
      ...eventFindings(page, ld.types, ctx),
    );
  }
  findings.push(...duplicateFindings(site.pages), ...sitemapFindings(site));
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Marketplace names and sites: every published file, all of it (text, attributes, scripts, data)
// ---------------------------------------------------------------------------------------------

const NAME_RES = BANNED_NAMES.map((name) => ({
  name,
  re: new RegExp(`(?<![\\p{L}\\p{N}])${name.split(/\s+/).map(escapeRe).join('[\\s\\-_.]*')}(?![\\p{L}\\p{N}])`, 'iu'),
}));
const DOMAIN_RES = BANNED_DOMAINS.map((domain) => ({
  domain,
  re: new RegExp(`(?<![a-z0-9-])(?:[a-z0-9-]+\\.)*${escapeRe(domain)}(?![a-z0-9-])`, 'i'),
}));

/** Base64 pictures are pixels, not words; every other data: payload is decoded and read. */
const RASTER_DATA = /data:image\/(?:png|jpe?g|gif|webp|avif|bmp|x-icon|vnd\.microsoft\.icon);base64,[a-z0-9+/=\s]+/gi;
const OTHER_BASE64 = /data:[a-z]+\/[a-z0-9.+-]+(?:;[a-z0-9.=-]+)*;base64,([a-z0-9+/=]+)/gi;
const URL_IN_TEXT = /(?:https?:)?\/\/[^\s"'<>()\\`,]+/gi;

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

/** The ways a file can be read: as written and as rendered, each decoded and normalised. */
function readings(text: string): string[] {
  const kept = text.replace(RASTER_DATA, ' ');
  const payloads = [...kept.matchAll(OTHER_BASE64)].map((m) => Buffer.from(m[1] ?? '', 'base64').toString('utf8'));
  const raw = [kept, ...payloads].join('\n');
  return [raw, stripTags(raw)].map((view) => normalizeText(decodeEscapes(decodeEntities(view))));
}

/** The banned domain or host label a link's host carries, or null. */
export function bannedHost(host: string): string | null {
  const h = host.toLowerCase().replace(/\.$/, '');
  for (const domain of BANNED_DOMAINS) if (h === domain || h.endsWith(`.${domain}`)) return domain;
  for (const label of h.split('.').map((l) => l.replace(/-/g, ''))) if (BANNED_HOST_LABELS.includes(label)) return label;
  return null;
}

function hostOf(ref: string): string | null {
  try {
    const url = new URL(ref, SITE.origin);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.hostname : null;
  } catch {
    return null;
  }
}

export function marketplaceFindings(where: string, text: string): Finding[] {
  const findings: Finding[] = [];
  const views = readings(text);
  const named = new Set<string>();
  for (const { name, re } of NAME_RES) {
    const m = views.map((view) => re.exec(view)).find(Boolean);
    // "StubHub" matches both "StubHub" and "Stub Hub" on the list: report the name once.
    const key = m?.[0].toLowerCase().replace(/[\s\-_.]/g, '');
    if (!m || !key || named.has(key)) continue;
    named.add(key);
    findings.push({ check: 'marketplace', where, message: `names a marketplace: "${m[0]}" (${name})` });
  }
  const reported = new Set<string>();
  for (const { domain, re } of DOMAIN_RES) {
    const m = views.map((view) => re.exec(view)).find(Boolean);
    if (m) {
      reported.add(domain);
      findings.push({ check: 'marketplace', where, message: `names or links a marketplace site: "${m[0]}" (${domain})` });
    }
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

interface StructuredData {
  findings: Finding[];
  /** Strings and numbers a search result may show, for the price, number and placeholder checks. */
  texts: string[];
  /** Links, for the link checks. */
  urls: string[];
  /** Every @type, for the event check. */
  types: string[];
}

function structuredData(page: SitePage): StructuredData {
  const out: StructuredData = { findings: [], texts: [], urls: [], types: [] };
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
      const obj = item as Record<string, unknown> | null;
      const context = typeof obj?.['@context'] === 'string' && /^https?:\/\/schema\.org\/?$/.test(obj['@context'] as string);
      const typed = typeof obj?.['@type'] === 'string' || Array.isArray(obj?.['@type']) || Array.isArray(obj?.['@graph']);
      if (!context || !typed) add('structured data needs "@context": "https://schema.org" and an "@type" (or "@graph")');
    }
    const walk = (value: unknown, key: string, at: string): void => {
      if (PRICE_KEYS.test(key)) return void add(`structured data carries price data (${at}), which no permitted snapshot traces`, 'price');
      if (key === '@type') for (const t of [value].flat()) if (typeof t === 'string') out.types.push(t);
      if (Array.isArray(value)) value.forEach((v, i) => walk(v, key, `${at}[${i}]`));
      else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) walk(v, k, at ? `${at}.${k}` : k);
      else if (ID_KEYS.has(key)) return;
      else if (typeof value === 'string') (isUrlValue(value) ? out.urls : out.texts).push(value);
      else if (typeof value === 'number') out.texts.push(String(value));
    };
    walk(data, '', '');
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Prices, numbers and placeholders: what a reader sees on a generated page, or a search result
// shows for it
// ---------------------------------------------------------------------------------------------

const PRICE = /[$€£¥₹₩₽¢]\s?\d|\d\s?(?:USD|dollars?|bucks|cents?)\b|\bUSD\s?\d|\d\s?¢/iu;
const NUMBER_WORDS = 'zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|half';
const SPELLED = `\\b(?:${NUMBER_WORDS})(?:[\\s-]+(?:${NUMBER_WORDS}|and))*[\\s-]+`;
const SPELLED_PRICE = new RegExp(`${SPELLED}(?:dollars?|bucks|cents?)\\b|\\bhalf[\\s-]+(?:the\\s+)?price\\b|\\bhalf[\\s-]+off\\b`, 'i');
const SPELLED_PERCENT = new RegExp(`${SPELLED}(?:percent|per\\s+cent)\\b`, 'i');
/** Markers are matched in the case code writes them, so "Todo" (a word) and "Nan" (a name) pass. */
const PLACEHOLDER = /\{\{|\}\}|\[\[|\]\]|\$\{|\b(?:TODO|TBD|FIXME|XXX|PLACEHOLDER|undefined|null|NaN)\b|\[object \w+\]|lorem ipsum/;
const LOREM = /lorem ipsum/i;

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

  // Meta tags and itemprops that hold a price (og:price:amount, product:price:currency, price).
  for (const tag of tags) {
    const key = (tag.name === 'meta' ? (tag.attrs.name ?? tag.attrs.property ?? tag.attrs.itemprop) : tag.attrs.itemprop) ?? '';
    if (/price|amount|currency/i.test(key) && (tag.attrs.content || tag.name !== 'meta')) add('price', `carries price data in ${tag.name === 'meta' ? 'a meta tag' : 'an itemprop'} "${key}", which no permitted snapshot traces`);
  }

  const attrs = readableAttributes(page.html).map(normalizeText);
  const json = ldTexts.map(normalizeText);
  const traced = [...new Set(ctx.tracedStrings.map(normalizeText))].filter(Boolean).sort((a, b) => b.length - a.length);
  const blank = (text: string) => traced.reduce((t, s) => t.split(s).join(' '), text);

  // Prices: everything but permitted snapshots, sourced names blanked ("50 Cent" is a name).
  const text = [visibleText(page.html, snapshotSkip), ...attrs, ...json].join(' ¦ ');
  const priced = blank(text);
  const price = PRICE.exec(priced) ?? SPELLED_PRICE.exec(priced);
  if (price) add('price', `shows a price or dollar figure not traced to a permitted snapshot: "${around(priced, price.index)}"`);
  const placeholder = PLACEHOLDER.exec(text) ?? LOREM.exec(text);
  if (placeholder) add('placeholder', `has an unfilled placeholder: "${around(text, placeholder.index)}"`);

  // Numbers: what is left once step numbers, the copyright year and sourced names are out.
  const counted = blank([visibleText(page.html, [...snapshotSkip, ...ordinalSkip]), ...attrs, ...json].join(' ¦ ')).split(`© ${ctx.year}`).join(' ');
  const untraced = [...new Set(counted.match(/\S*\p{Nd}\S*/gu) ?? [])];
  const spelled = SPELLED_PERCENT.exec(counted);
  if (spelled) untraced.push(spelled[0]);
  if (untraced.length > 0) add('number', `has numbers that trace to no source: ${untraced.slice(0, 5).map((n) => `"${n}"`).join(', ')}`);
  return findings;
}

function innermost(ranges: readonly [number, number][], at: number): [number, number] | null {
  let best: [number, number] | null = null;
  for (const range of ranges) if (range[0] < at && at < range[1] && (!best || range[0] > best[0])) best = range;
  return best;
}

function around(text: string, at: number): string {
  return text.slice(Math.max(0, at - 30), at + 30).trim();
}

const PRICE_AMOUNTS = /([$€£¥₹₩₽])\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s?(?:USD|dollars?|bucks)\b|\bUSD\s?(\d[\d,]*(?:\.\d+)?)|\d\s?(?:cents?\b|¢)/giu;

/** The landing page may show its agreed demo figures and no other price. */
function landingPriceFindings(page: SitePage): Finding[] {
  const text = [visibleText(page.html), ...readableAttributes(page.html).map(normalizeText)].join(' ¦ ');
  const other = new Set<string>();
  for (const m of text.matchAll(PRICE_AMOUNTS)) {
    const amount = (m[2] ?? m[3] ?? m[4] ?? '').replace(/\.$/, '');
    const shown = m[1] === '$' || m[3] !== undefined || m[4] !== undefined ? `$${amount}` : m[0];
    if (!LANDING_DEMO_PRICES.includes(shown)) other.add(m[0].trim());
  }
  const spelled = SPELLED_PRICE.exec(text);
  if (spelled) other.add(spelled[0]);
  if (other.size === 0) return [];
  return [{ check: 'price', where: page.path, message: `shows prices other than the agreed demo figures (${LANDING_DEMO_PRICES.join(', ')}): ${[...other].slice(0, 5).map((p) => `"${p}"`).join(', ')}` }];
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

/** Every link a page holds, with where it sits. */
function pageLinks(page: SitePage, ldUrls: readonly string[]): { label: string; ref: string }[] {
  const links: { label: string; ref: string }[] = [];
  for (const tag of startTags(page.html)) {
    for (const attr of LINK_ATTRS[tag.name] ?? []) {
      const value = tag.attrs[attr];
      if (!value) continue;
      const refs = /srcset$/.test(attr) ? value.split(',').map((part) => part.trim().split(/\s+/)[0] ?? '') : attr === 'ping' ? value.split(/\s+/) : [value];
      for (const ref of refs) if (ref) links.push({ label: `${tag.name} ${attr}`, ref });
    }
    if (tag.name === 'meta') {
      const content = tag.attrs.content ?? '';
      if ((tag.attrs['http-equiv'] ?? '').toLowerCase() === 'refresh') {
        const url = /url\s*=\s*['"]?([^'"]+)/i.exec(content)?.[1]?.trim();
        if (url) links.push({ label: 'meta refresh', ref: url });
      } else if (isUrlValue(content)) {
        links.push({ label: `meta ${tag.attrs.property ?? tag.attrs.name ?? tag.attrs.itemprop ?? 'content'}`, ref: content.trim() });
      }
    } else if ('itemprop' in tag.attrs && tag.attrs.content && isUrlValue(tag.attrs.content)) {
      links.push({ label: `${tag.name} itemprop`, ref: tag.attrs.content.trim() });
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
    const add = (message: string) => findings.push({ check: 'link', where: page.path, message: `${label}="${ref}": ${message}` });
    const problem = deadLink(ref, base, site);
    if (problem) add(problem);
    if (generated) {
      const away = offSite(ref, base);
      if (away) add(away);
    }
  }
  return findings;
}

/** Why a link leaves billett.app, on a generated page, or null if it does not. */
function offSite(ref: string, base: URL): string | null {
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
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return `generated pages use web links and inline pictures only, not ${url.protocol}`;
  if (BILLETT_HOSTS.includes(url.hostname) || OUTBOUND_HOSTS.includes(url.hostname)) return null;
  return `links off-site to ${url.hostname}; generated pages link only to billett.app (OUTBOUND_HOSTS in seo/validators/marketplaces.ts lists any other site allowed)`;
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

function markupFindings(page: SitePage): Finding[] {
  const found = new Set<string>();
  for (const tag of startTags(page.html)) {
    if (tag.name === 'style') found.add('an inline <style> (put styles in /assets/site.css)');
    if (tag.name === 'script' && !tag.attrs.src && (tag.attrs.type ?? '').trim().toLowerCase() !== 'application/ld+json') found.add('an inline <script> (only structured data may be inline)');
    if ('srcdoc' in tag.attrs) found.add('an iframe srcdoc');
    if (tag.name === 'template' && ('shadowrootmode' in tag.attrs || 'shadowroot' in tag.attrs)) found.add('a declarative shadow root');
  }
  if (/<(?![a-zA-Z/!?])/.test(withoutCode(page.html))) found.add('an unescaped "<" in the text');
  return [...found].map((what) => ({ check: 'markup', where: page.path, message: `has ${what}: text there escapes the price and number checks` }));
}

/** CSS that writes words: a content value with digits, a price or attr(); and its url() links. */
function cssFindings(file: string, css: string, site: Site): Finding[] {
  const findings: Finding[] = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, ' ');
  for (const m of clean.matchAll(/(?<![\w-])content\s*:\s*([^;}]*)/gi)) {
    const value = normalizeText(decodeEscapes(m[1] ?? ''));
    if (/\p{Nd}|[$€£¥%¢]|attr\s*\(/iu.test(value)) findings.push({ check: 'markup', where: file, message: `writes text the page checks never read: content: ${value}` });
  }
  const base = new URL(file, SITE.origin);
  for (const m of clean.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/gi)) {
    const ref = (m[1] ?? '').trim();
    const problem = deadLink(ref, base, site) ?? offSite(ref, base);
    if (problem && !/^data:/i.test(ref)) findings.push({ check: 'link', where: file, message: `url(${ref}): ${problem}` });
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
    for (const m of xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)) {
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

/** An event page is one typed so, under /events/, or whose structured data is an Event. */
function eventFindings(page: SitePage, ldTypes: readonly string[], ctx: ValidationContext): Finding[] {
  const event = /event/i.test(page.type) || page.path.startsWith('/events/') || ldTypes.some((t) => /Event$/.test(t));
  if (!event || isNoindex(page)) return [];
  const permitted = startTags(page.html).some((tag) => ctx.permittedSnapshots.includes(tag.attrs['data-snapshot'] ?? '\u0000'));
  return permitted ? [] : [{ check: 'event', where: page.path, message: 'an event page without permitted price data must be noindex' }];
}

// ---------------------------------------------------------------------------------------------
// The call to action
// ---------------------------------------------------------------------------------------------

function ctaFindings(page: SitePage, cta: Cta): Finding[] {
  const tags = startTags(page.html);
  const add = (message: string): Finding[] => [{ check: 'cta', where: page.path, message }];
  if (cta === 'text') {
    const ok = tags.some((tag) => tag.name === 'a' && (tag.attrs.href ?? '').startsWith(`sms:${SMS_NUMBER}?&body=`));
    return ok ? [] : add(`cta is "text", so the page needs a "Text Billett" link (sms:${SMS_NUMBER}?&body=...)`);
  }
  const forms = tags.filter((tag) => tag.name === 'form');
  const formRanges = elementRanges(page.html, (tag) => tag.name === 'form');
  const waitlist = forms.findIndex((tag) => 'data-waitlist' in tag.attrs && tag.attrs['data-endpoint'] === SITE.waitlistUrl);
  const range = formRanges[waitlist];
  const inside = (tag: Tag) => range !== undefined && range[0] < tag.start && tag.start < range[1];
  const field = tags.some((tag) => tag.name === 'input' && (tag.attrs.type ?? '').toLowerCase() === 'tel' && inside(tag));
  const send = tags.some((tag) => tag.name === 'button' && (tag.attrs.type ?? '').toLowerCase() === 'submit' && inside(tag));
  const script = tags.some((tag) => tag.name === 'script' && tag.attrs.src === '/assets/waitlist.js');
  if (waitlist < 0 || !field || !send || !script) {
    return add(`cta is "waitlist", so the page needs the waitlist form (posting to ${SITE.waitlistUrl}, with its phone field and send button) and /assets/waitlist.js`);
  }
  if (forms.length > 1 || tags.some((tag) => 'formaction' in tag.attrs)) return add('cta is "waitlist", so the waitlist form is the only form on the page');
  return [];
}

function landingCtaFindings(page: SitePage): Finding[] {
  const form = startTags(page.html).some((tag) => tag.name === 'form' && tag.attrs.id === 'join');
  if (form && page.html.includes(SITE.waitlistUrl)) return [];
  return [{ check: 'cta', where: page.path, message: `the landing page's waitlist form (#join, posting to ${SITE.waitlistUrl}) is missing` }];
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
