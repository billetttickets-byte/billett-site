/**
 * The validators (spec 4.2): checks every published file before it ships. CI runs them on every
 * pull request (npm run validate), and the deploy runs them again, so a failing page blocks both
 * the merge and the deploy. Only Ayaan merges changes to seo/validators/ (PROTECTED_PATHS).
 *
 * Which pages each check covers:
 * - every published file: marketplace names and sites;
 * - every page: internal links, repeated titles and H1s, structured data;
 * - generated pages: prices, untraced numbers, placeholders, canonical, robots, the call to
 *   action. The landing page is copied unchanged and keeps its own demo prices (agreed Dec 4),
 *   so it gets only the waitlist-form check among these.
 */

import type { Cta } from '../gates.ts';
import { SITE } from '../site.ts';
import { decodeEntities, elementRanges, firstElementText, readableAttributes, scriptBodies, startTags, type Tag, visibleText } from './html.ts';
import { BANNED_DOMAINS, BANNED_NAMES } from './marketplaces.ts';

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
  /** Every published file's path, text or not, for the link check. */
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

export function validateSite(site: Site, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];
  for (const [file, text] of site.textFiles) findings.push(...marketplaceFindings(file, text));
  for (const page of site.pages) {
    findings.push(...linkFindings(page, site), ...schemaFindings(page));
    if (page.type === 'landing') {
      findings.push(...landingCtaFindings(page), ...canonicalFindings(page, false));
      continue;
    }
    findings.push(
      ...contentFindings(page, ctx),
      ...canonicalFindings(page, true),
      ...robotsFindings(page),
      ...structureFindings(page),
      ...ctaFindings(page, ctx.cta),
      ...eventFindings(page),
    );
  }
  findings.push(...duplicateFindings(site.pages), ...sitemapFindings(site));
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Marketplace names and sites: every published file, all of it (text, attributes, scripts)
// ---------------------------------------------------------------------------------------------

const NAME_RES = BANNED_NAMES.map((name) => ({
  name,
  re: new RegExp(`(?<![\\p{L}\\p{N}])${name.split(/\s+/).map(escapeRe).join('\\s+')}(?![\\p{L}\\p{N}])`, 'iu'),
}));
const DOMAIN_RES = BANNED_DOMAINS.map((domain) => ({
  domain,
  re: new RegExp(`(?<![a-z0-9-])(?:[a-z0-9-]+\\.)*${escapeRe(domain)}(?![a-z0-9-])`, 'i'),
}));

export function marketplaceFindings(where: string, text: string): Finding[] {
  // Embedded images (data: URIs) are pixels, not words; anything else counts, comments included.
  const content = decodeEntities(text.replace(/data:[a-z]+\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, ' '));
  const findings: Finding[] = [];
  for (const { name, re } of NAME_RES) {
    const m = re.exec(content);
    if (m) findings.push({ check: 'marketplace', where, message: `names a marketplace: "${m[0]}" (${name})` });
  }
  for (const { domain, re } of DOMAIN_RES) {
    const m = re.exec(content);
    if (m) findings.push({ check: 'marketplace', where, message: `names or links a marketplace site: "${m[0]}" (${domain})` });
  }
  return findings;
}

// ---------------------------------------------------------------------------------------------
// Prices, numbers and placeholders: what a reader sees on a generated page
// ---------------------------------------------------------------------------------------------

const PRICE = /[$€£¥]\s?\d|\d\s?(?:USD|dollars?|bucks|cents?)\b|\bUSD\s?\d|\d\s?¢/i;
const PLACEHOLDER = /\{\{|\}\}|\[\[|\]\]|\b(?:TODO|TBD|FIXME|XXX|PLACEHOLDER)\b|lorem ipsum|\bundefined\b|\bNaN\b|\[object Object\]/i;

function contentFindings(page: SitePage, ctx: ValidationContext): Finding[] {
  const findings: Finding[] = [];
  const add = (check: CheckId, message: string) => findings.push({ check, where: page.path, message });

  // Traced elements: a data-trace="ordinal" holding a small whole number (step 1, 2, 3), and a
  // data-snapshot naming a permitted price snapshot. Their text is left out of the number checks.
  const skip: [number, number][] = [];
  const traced = elementRanges(page.html, (tag) => 'data-trace' in tag.attrs || 'data-snapshot' in tag.attrs);
  const tracedTags = startTags(page.html).filter((tag) => 'data-trace' in tag.attrs || 'data-snapshot' in tag.attrs);
  tracedTags.forEach((tag, i) => {
    const range = traced[i] as [number, number];
    const inner = visibleText(page.html.slice(range[0], range[1]));
    if ('data-snapshot' in tag.attrs) {
      if (ctx.permittedSnapshots.includes(tag.attrs['data-snapshot'] ?? '')) skip.push(range);
      else add('price', `cites price snapshot "${tag.attrs['data-snapshot']}", which is not permitted`);
    } else if (tag.attrs['data-trace'] === 'ordinal') {
      if (/^\d{1,2}$/.test(inner) && Number(inner) >= 1) skip.push(range);
      else add('number', `data-trace="ordinal" must hold a whole number from 1 to 99, not "${inner}"`);
    } else {
      add('number', `unknown data-trace "${tag.attrs['data-trace']}"`);
    }
  });

  const text = `${visibleText(page.html, skip)} ${readableAttributes(page.html).join(' ')}`;
  const price = PRICE.exec(text);
  if (price) add('price', `shows a price or dollar figure not traced to a permitted snapshot: "${around(text, price.index)}"`);
  const placeholder = PLACEHOLDER.exec(text);
  if (placeholder) add('placeholder', `has an unfilled placeholder: "${around(text, placeholder.index)}"`);

  // What is left once the copyright year and the sourced names are taken out must hold no digits.
  let rest = text.split(`© ${ctx.year}`).join(' ');
  for (const traced of [...ctx.tracedStrings].filter((s) => /\d/.test(s)).sort((a, b) => b.length - a.length)) {
    rest = rest.split(traced).join(' ');
  }
  const untraced = [...new Set(rest.match(/\S*\d\S*/g) ?? [])];
  if (untraced.length > 0) add('number', `has numbers that trace to no source: ${untraced.slice(0, 5).map((n) => `"${n}"`).join(', ')}`);
  return findings;
}

function around(text: string, at: number): string {
  return text.slice(Math.max(0, at - 30), at + 30).trim();
}

// ---------------------------------------------------------------------------------------------
// Links, titles, canonical, robots, structured data
// ---------------------------------------------------------------------------------------------

const LINK_ATTRS: Record<string, string[]> = {
  a: ['href'], link: ['href'], script: ['src'], img: ['src', 'srcset'], source: ['src', 'srcset', 'data-src'],
  video: ['src', 'poster'], audio: ['src'], form: ['action'], iframe: ['src'],
};

function linkFindings(page: SitePage, site: Site): Finding[] {
  const findings: Finding[] = [];
  const base = new URL(page.path, SITE.origin);
  for (const tag of startTags(page.html)) {
    for (const attr of LINK_ATTRS[tag.name] ?? []) {
      const value = tag.attrs[attr];
      if (!value) continue;
      const refs = attr === 'srcset' ? value.split(',').map((part) => part.trim().split(/\s+/)[0] ?? '') : [value];
      for (const ref of refs) {
        const problem = deadLink(ref, base, site);
        if (problem) findings.push({ check: 'link', where: page.path, message: `${tag.name} ${attr}="${ref}": ${problem}` });
      }
    }
  }
  return findings;
}

function deadLink(ref: string, base: URL, site: Site): string | null {
  if (ref === '' || ref === '#' || /^(mailto|tel|sms|data|javascript):/i.test(ref)) return null;
  let url: URL;
  try {
    url = new URL(ref, base);
  } catch {
    return 'not a valid link';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.host !== 'billett.app' && url.host !== 'www.billett.app') return null;
  let file = decodeURIComponent(url.pathname);
  if (file.endsWith('/')) file += 'index.html';
  else if (!site.files.has(file) && !/\.[a-z0-9]+$/i.test(file)) file += '/index.html';
  if (!site.files.has(file)) return 'no such page or file';
  const id = decodeURIComponent(url.hash.slice(1));
  // "#top" always means the top of the page (HTML spec), with or without such an id.
  if (id && id.toLowerCase() !== 'top') {
    const target = site.textFiles.get(file) ?? '';
    if (!startTags(target).some((tag) => tag.attrs.id === id || (tag.name === 'a' && tag.attrs.name === id))) return `no element with id "${id}"`;
  }
  return null;
}

function structureFindings(page: SitePage): Finding[] {
  const findings: Finding[] = [];
  const tags = startTags(page.html);
  const titles = elementRanges(page.html, (tag) => tag.name === 'title').length;
  const h1s = tags.filter((tag) => tag.name === 'h1').length;
  if (titles !== 1 || !firstElementText(page.html, 'title')) findings.push({ check: 'title', where: page.path, message: `needs exactly one non-empty <title>, has ${titles}` });
  if (h1s !== 1 || !firstElementText(page.html, 'h1')) findings.push({ check: 'title', where: page.path, message: `needs exactly one non-empty <h1>, has ${h1s}` });
  return findings;
}

function duplicateFindings(pages: readonly SitePage[]): Finding[] {
  const findings: Finding[] = [];
  for (const name of ['title', 'h1'] as const) {
    const byText = new Map<string, string[]>();
    for (const page of pages) {
      const text = firstElementText(page.html, name);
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

function robotsFindings(page: SitePage): Finding[] {
  const robots = robotsOf(page);
  if (robots.length === 1 && (robots[0] === 'index,follow' || robots[0] === 'noindex,follow')) return [];
  return [{ check: 'robots', where: page.path, message: `needs one robots meta, "index,follow" or "noindex,follow"; has ${JSON.stringify(robots)}` }];
}

function schemaFindings(page: SitePage): Finding[] {
  const findings: Finding[] = [];
  for (const body of scriptBodies(page.html, 'application/ld+json')) {
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch (err) {
      findings.push({ check: 'schema', where: page.path, message: `structured data does not parse: ${err instanceof Error ? err.message : err}` });
      continue;
    }
    for (const item of Array.isArray(data) ? data : [data]) {
      const obj = item as Record<string, unknown> | null;
      const context = typeof obj?.['@context'] === 'string' && /^https?:\/\/schema\.org\/?$/.test(obj['@context'] as string);
      const typed = typeof obj?.['@type'] === 'string' || Array.isArray(obj?.['@graph']);
      if (!context || !typed) findings.push({ check: 'schema', where: page.path, message: 'structured data needs "@context": "https://schema.org" and an "@type" (or "@graph")' });
    }
  }
  return findings;
}

function sitemapFindings(site: Site): Finding[] {
  const xml = site.textFiles.get('/sitemap.xml');
  if (xml === undefined) return [];
  const findings: Finding[] = [];
  const byPath = new Map(site.pages.map((page) => [page.path, page]));
  const seen = new Set<string>();
  for (const m of xml.matchAll(/<loc>\s*([^<]*?)\s*<\/loc>/g)) {
    const loc = decodeEntities(m[1] ?? '');
    const add = (message: string) => findings.push({ check: 'sitemap', where: '/sitemap.xml', message: `${loc}: ${message}` });
    if (seen.has(loc)) add('listed twice');
    seen.add(loc);
    if (!loc.startsWith(`${SITE.origin}/`)) {
      add(`must start with ${SITE.origin}/`);
      continue;
    }
    const page = byPath.get(loc.slice(SITE.origin.length));
    if (!page) add('no such page');
    else if (robotsOf(page).some((r) => r.split(',').includes('noindex'))) add('is noindex, so it must not be in the sitemap');
  }
  return findings;
}

function eventFindings(page: SitePage): Finding[] {
  if (page.type !== 'event') return [];
  const hasPrices = startTags(page.html).some((tag) => 'data-snapshot' in tag.attrs);
  if (hasPrices || robotsOf(page).some((r) => r.split(',').includes('noindex'))) return [];
  return [{ check: 'event', where: page.path, message: 'an event page without price data must be noindex' }];
}

// ---------------------------------------------------------------------------------------------
// The call to action
// ---------------------------------------------------------------------------------------------

function ctaFindings(page: SitePage, cta: Cta): Finding[] {
  const tags = startTags(page.html);
  if (cta === 'text') {
    const ok = tags.some((tag) => tag.name === 'a' && (tag.attrs.href ?? '').startsWith(`sms:${SMS_NUMBER}?&body=`));
    return ok ? [] : [{ check: 'cta', where: page.path, message: `cta is "text", so the page needs a "Text Billett" link (sms:${SMS_NUMBER}?&body=...)` }];
  }
  const form = tags.some((tag) => tag.name === 'form' && 'data-waitlist' in tag.attrs && tag.attrs['data-endpoint'] === SITE.waitlistUrl);
  const field = tags.some((tag) => tag.name === 'input' && tag.attrs.type === 'tel');
  const send = tags.some((tag) => tag.name === 'button' && tag.attrs.type === 'submit');
  const script = tags.some((tag) => tag.name === 'script' && tag.attrs.src === '/assets/waitlist.js');
  if (form && field && send && script) return [];
  return [{ check: 'cta', where: page.path, message: `cta is "waitlist", so the page needs the waitlist form posting to ${SITE.waitlistUrl} and /assets/waitlist.js` }];
}

function landingCtaFindings(page: SitePage): Finding[] {
  const form = startTags(page.html).some((tag) => tag.name === 'form' && tag.attrs.id === 'join');
  if (form && page.html.includes(SITE.waitlistUrl)) return [];
  return [{ check: 'cta', where: page.path, message: `the landing page's waitlist form (#join, posting to ${SITE.waitlistUrl}) is missing` }];
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
