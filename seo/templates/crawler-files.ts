/**
 * The files crawlers read: robots.txt, sitemap.xml and llms.txt. The build writes them whenever it
 * publishes generated pages (in off, the site is the landing page alone, as before). llms.txt's
 * words are copy the site already shows (the landing page; every generated page's footer note and
 * waitlist line) and the pages' titles and descriptions; only the note on the landing page's link
 * is its own wording. robots.txt's comments are its own, and say nothing about Billett; the
 * sitemap has no words. No numbers.
 */

import type { PageType, Robots, SitePolicy } from '../gates.ts';
import { canonicalUrl, SITE } from '../site.ts';
import { WAITLIST_LINE } from './cta.ts';

/**
 * AI crawlers robots.txt welcomes by name, as well as every other crawler, as their makers
 * document them: search crawlers, fetchers that read a page when someone asks, and the crawlers
 * that gather pages for model training.
 */
export const AI_CRAWLERS = {
  search: ['OAI-SearchBot', 'Claude-SearchBot', 'PerplexityBot'],
  asked: ['ChatGPT-User', 'Claude-User', 'Perplexity-User'],
  training: ['GPTBot', 'ClaudeBot'],
} as const;

export const SITEMAP_PATH = '/sitemap.xml';

/** What the crawler files need from a built page. */
export interface ListedPage {
  type: PageType;
  path: string;
  title: string;
  description: string;
  robots: Robots;
}

/** The landing page's place in the sitemap and llms.txt: it is copied, never generated. */
const LANDING = { path: '/', name: SITE.name, note: 'the waitlist, what Billett does and how it works' };

/** The legal pages (copied, never generated), for llms.txt's optional section. */
const LEGAL = [
  { path: '/terms/', name: 'Terms of Service' },
  { path: '/privacy/', name: 'Privacy Policy' },
  { path: '/refunds/', name: 'Refund and Cancellation Policy' },
];

/** llms.txt's sections, in order, and the page types each lists. */
const SECTIONS: { heading: string; types: readonly PageType[] }[] = [
  { heading: 'Pages', types: ['teams_index', 'guides_index'] },
  { heading: 'Guides', types: ['guide'] },
  { heading: 'Teams', types: ['team_hub'] },
  { heading: 'Artists', types: ['artist_hub'] },
];

/** The generated pages search engines may index: the ones the sitemap and llms.txt list. */
function indexed(pages: readonly ListedPage[]): ListedPage[] {
  // Code-unit order, so the files are the same whatever the build machine's locale.
  return pages.filter((page) => page.robots === 'index,follow').sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

export function robotsTxt(): string {
  return `# Every page on ${SITE.origin.replace(/^https:\/\//, '')} may be crawled. A page that should stay out of search
# says so in its robots meta tag (noindex), which a crawler can read only on a page it may fetch.
User-agent: *
Allow: /

# AI crawlers, welcome by name: search crawlers (${AI_CRAWLERS.search.join(', ')}),
# fetchers that read a page when someone asks (${AI_CRAWLERS.asked.join(', ')})
# and model training crawlers (${AI_CRAWLERS.training.join(', ')}).
${[...AI_CRAWLERS.search, ...AI_CRAWLERS.asked, ...AI_CRAWLERS.training].map((bot) => `User-agent: ${bot}`).join('\n')}
Allow: /

Sitemap: ${SITE.origin}${SITEMAP_PATH}
`;
}

function xmlEscape(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** The landing page and every indexed generated page: never a noindex page (the validators check). */
export function sitemapXml(pages: readonly ListedPage[]): string {
  const urls = [LANDING.path, ...indexed(pages).map((page) => page.path)].map((p) => `<url><loc>${xmlEscape(canonicalUrl(p))}</loc></url>`);
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
}

/** A page's title without the site's name, as a link's words. */
function linkName(title: string): string {
  return title.replace(/\s*\|\s*Billett$/, '');
}

/** Markdown link words: brackets would end the link early. */
function mdText(text: string): string {
  return oneLine(text).replace(/[[\]]/g, '');
}

/** One line: a line break in a list item would start a new block. */
function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * llms.txt (llmstxt.org): what Billett is, in sentences the site already shows, word for word
 * (the tagline, the landing page's own description of itself (its meta description) and two of
 * its "How it works" steps; every generated page's footer note and waitlist line), then the pages
 * worth reading: the same indexed pages the sitemap lists. A test fails when the landing page
 * stops showing a sentence quoted here, so the two never drift apart. The file states no number
 * and makes no claim about prices: it leaves those to the pages themselves. Who may use
 * Billett is the Terms' to say: this says only what the waitlist does, that it isn't open to
 * everyone yet.
 */
export function llmsTxt(pages: readonly ListedPage[], policy: SitePolicy): string {
  const listed = indexed(pages);
  const home = `[${SITE.name}](${canonicalUrl('/')})`;
  const start = policy.cta === 'waitlist' ? WAITLIST_LINE : `To start, fans text Billett from ${home}.`;
  const sections = SECTIONS.map(({ heading, types }) => {
    const items = listed.filter((page) => types.includes(page.type)).map((page) => `- [${mdText(linkName(page.title))}](${canonicalUrl(page.path)}): ${oneLine(page.description)}`);
    if (heading === 'Pages') items.unshift(`- [${LANDING.name}](${canonicalUrl(LANDING.path)}): ${LANDING.note}`);
    return items.length === 0 ? '' : `## ${heading}\n\n${items.join('\n')}\n\n`;
  }).join('');
  return `# ${SITE.name}

> ${SITE.tagline} Billett finds great seats for the teams and artists you love, on nights you're free, and books them when you reply YES.

Billett constantly tracks events you might be interested in. If a good deal pops up on a night you're free, it'll let you know. From the deal alert to choosing your seats to checking out, it all happens in iMessage, and your tickets are emailed to you.

Billett is independent and isn't affiliated with any team, league or venue. ${start}

${sections}## Optional

${LEGAL.map((page) => `- [${page.name}](${canonicalUrl(page.path)})`).join('\n')}
`;
}
