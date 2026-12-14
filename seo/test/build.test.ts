import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { build } from '../build.ts';
import { dueForReview, isDate, loadData, type SiteData, slugify, type Team } from '../data.ts';
import { checkSite, deployAllowed, hubRobots, parseConfig, repoRoot, type SiteConfig, sitePolicy } from '../gates.ts';
import { LANDING_FILES } from '../site.ts';
import { type ListedPage, llmsTxt, sitemapXml } from '../templates/crawler-files.ts';

const root = repoRoot();
const tmp = mkdtempSync(path.join(os.tmpdir(), 'billett-build-'));
let n = 0;
const outDir = () => path.join(tmp, `site-${++n}`);

afterAll(() => {
  // Leave temp output for inspection on failure; the OS cleans tmp.
});

function config(overrides: Partial<SiteConfig> = {}): SiteConfig {
  return {
    mode: 'foundation',
    paused: false,
    cta: 'waitlist',
    index_hubs: false,
    permissions: { ticketnetwork: false, ticketsdev: false, seatgeek: false },
    budgets: { pages_per_week_max: 200, indexed_pages_per_week_max: 200, tokens_per_day_max: 1_500_000 },
    audit: { min_score: 90 },
    ...overrides,
  };
}

function team(overrides: Partial<Team>): Team {
  return {
    slug: 'golden-state-warriors',
    league: 'nba',
    name: 'Golden State Warriors',
    shortName: 'Warriors',
    conference: 'Western Conference',
    division: 'Pacific Division',
    venue: { name: 'Chase Center', city: 'San Francisco', region: 'CA', country: 'US' },
    sources: ['https://www.nba.com/warriors/'],
    verified: '2026-12-04',
    ...overrides,
  };
}

const leagues: SiteData['leagues'] = [
  { id: 'nba', name: 'NBA', fullName: 'National Basketball Association', sport: 'basketball', teamCount: 2 },
  { id: 'nhl', name: 'NHL', fullName: 'National Hockey League', sport: 'hockey', teamCount: 1 },
];

const data: SiteData = {
  leagues,
  teams: [
    team({}),
    team({ slug: 'sacramento-kings', name: 'Sacramento Kings', shortName: 'Kings', venue: { name: 'Golden 1 Center', city: 'Sacramento', region: 'CA', country: 'US' } }),
    team({ slug: 'los-angeles-kings', league: 'nhl', name: 'Los Angeles Kings', shortName: 'Kings', division: 'Pacific Division', venue: { name: 'Crypto.com Arena', city: 'Los Angeles', region: 'CA', country: 'US' } }),
  ],
};

/** A page's words, tags dropped, entities decoded, spaces folded (enough for these pages). */
function visible(html: string): string {
  const text = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ');
  const decoded = text.replace(/&#39;|&#x27;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  return decoded.replace(/\s+/g, ' ');
}

/** Every string a JSON value holds but its types and the schema.org context. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([key, v]) => (key === '@type' || key === '@context' ? [] : strings(v)));
  return [];
}

function files(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const entry of readdirSync(d)) {
      const full = path.join(d, entry);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(path.relative(dir, full));
    }
  };
  walk(dir);
  return out.sort();
}

const landingFiles = () => [
  'CNAME',
  'index.html',
  ...files(path.join(root, 'media')).map((f) => path.join('media', f)),
  ...files(path.join(root, 'brand')).map((f) => path.join('brand', f)),
  ...['terms', 'privacy', 'refunds'].flatMap((dir) => files(path.join(root, dir)).map((f) => path.join(dir, f))),
].sort();

function expectLandingIdentical(dir: string): void {
  for (const file of landingFiles()) {
    expect(readFileSync(path.join(dir, file)).equals(readFileSync(path.join(root, file))), file).toBe(true);
  }
}

const read = (dir: string, file: string) => readFileSync(path.join(dir, file), 'utf8');

/** Removes names from the data, which may hold digits (e.g. "Golden 1 Center"). */
function stripData(text: string, teams: Team[] = data.teams): string {
  let rest = text;
  for (const t of teams) rest = rest.split(t.name).join(' ').split(t.venue.name).join(' ');
  return rest;
}

describe('mode off', () => {
  it('publishes exactly the landing page, byte for byte, and nothing else', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: config({ mode: 'off' }), data });
    expect(result.pages).toEqual([]);
    expect(files(dir)).toEqual(landingFiles());
    expectLandingIdentical(dir);
  });
});

describe('the committed config', () => {
  it('builds foundation: the landing page byte for byte, plus /teams/ and the team hubs, never indexed', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir });
    expect(result.config.mode).toBe('foundation');
    expect(result.pages.find((p) => p.path === '/teams/')?.robots).toBe('index,follow');
    const hubs = result.pages.filter((p) => p.type === 'team_hub');
    expect(hubs.length).toBeGreaterThan(100);
    expect(hubs.every((p) => p.robots === 'noindex,follow')).toBe(true);
    for (const file of landingFiles()) expect(files(dir), file).toContain(file);
    expectLandingIdentical(dir);
  });
});

describe('mode foundation', () => {
  const dir = outDir();
  const result = build({ root, outDir: dir, config: config(), data, year: 2026 });
  const hub = read(dir, 'teams/golden-state-warriors/index.html');

  it('publishes /teams/ and one hub per team, plus the landing page unchanged, the assets and the crawler files', () => {
    expect(result.pages.map((page) => page.path)).toEqual([
      '/teams/',
      '/teams/golden-state-warriors/',
      '/teams/sacramento-kings/',
      '/teams/los-angeles-kings/',
    ]);
    expect(files(dir)).toEqual([
      ...landingFiles(),
      'assets/site.css',
      'assets/waitlist.js',
      'llms.txt',
      'robots.txt',
      'sitemap.xml',
      'teams/golden-state-warriors/index.html',
      'teams/index.html',
      'teams/los-angeles-kings/index.html',
      'teams/sacramento-kings/index.html',
    ].sort());
    expectLandingIdentical(dir);
  });

  it('ships hubs noindex,follow and indexes /teams/', () => {
    for (const page of result.pages) expect(page.robots).toBe(page.type === 'team_hub' ? 'noindex,follow' : 'index,follow');
    expect(hub).toContain('<meta name="robots" content="noindex,follow">');
    expect(read(dir, 'teams/index.html')).toContain('<meta name="robots" content="index,follow">');
  });

  it('gives each page its canonical URL, a unique title and one H1', () => {
    expect(hub).toContain('<link rel="canonical" href="https://billett.app/teams/golden-state-warriors/">');
    expect(new Set(result.pages.map((page) => page.title)).size).toBe(result.pages.length);
    for (const page of result.pages) expect(read(dir, page.file).match(/<h1[ >]/g)).toHaveLength(1);
  });

  it('renders the waitlist form, posting to the app', () => {
    for (const page of result.pages) {
      const text = read(dir, page.file);
      expect(text).toContain('data-endpoint="https://app.billett.app/waitlist"');
      expect(text.match(/<form /g)).toHaveLength(1);
      expect(text).toContain('<script src="/assets/waitlist.js" defer></script>');
    }
    expect(read(dir, 'assets/waitlist.js')).toContain('source: signupSource(window.location)');
  });

  it('states only facts from the data: no prices, no numbers beyond the year', () => {
    for (const page of result.pages) {
      const text = read(dir, page.file);
      // What search results and link previews show: the title and the description.
      for (const shown of [page.title, page.description]) {
        expect(shown).not.toMatch(/\$\s?\d/);
        expect(stripData(shown).match(/\d/g) ?? [], shown).toEqual([]);
      }
      const visible = text.replace(/<head>[\s\S]*<\/head>/, '').replace(/<[^>]+>/g, ' ');
      expect(visible).not.toMatch(/\$\s?\d/);
      // The only digits: the copyright year, names from the data (e.g. "Golden 1 Center"),
      // and on hubs the three step numbers.
      const digits = stripData(visible.replace(/© 2026/, '')).match(/\d/g) ?? [];
      expect(digits).toEqual(page.type === 'team_hub' ? ['1', '2', '3'] : []);
    }
    expect(hub).toContain('Golden State Warriors home games are at Chase Center in San Francisco, CA.');
  });

  it('links a hub to its division, never across leagues', () => {
    expect(hub).toContain('href="/teams/sacramento-kings/"');
    expect(hub).not.toContain('href="/teams/los-angeles-kings/"');
    expect(hub).toContain('More Pacific Division teams');
  });

  it('lets every crawler in, the eight AI crawlers by name, and points them to the sitemap', () => {
    const robots = read(dir, 'robots.txt');
    expect(robots).toMatch(/^User-agent: \*\nAllow: \/$/m);
    for (const bot of ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User']) expect(robots).toContain(`User-agent: ${bot}\n`);
    expect(robots).not.toMatch(/disallow/i);
    expect(robots).toContain('Sitemap: https://billett.app/sitemap.xml');
    // The whole file, so any change to it is a change to this test too. Each crawler is named as its
    // maker documents it: the training crawlers are not called search engines.
    expect(robots).toBe([
      '# Every page on billett.app may be crawled. A page that should stay out of search',
      '# says so in its robots meta tag (noindex), which a crawler can read only on a page it may fetch.',
      'User-agent: *',
      'Allow: /',
      '',
      '# AI crawlers, welcome by name: search crawlers (OAI-SearchBot, Claude-SearchBot, PerplexityBot),',
      '# fetchers that read a page when someone asks (ChatGPT-User, Claude-User, Perplexity-User)',
      '# and model training crawlers (GPTBot, ClaudeBot).',
      'User-agent: OAI-SearchBot',
      'User-agent: Claude-SearchBot',
      'User-agent: PerplexityBot',
      'User-agent: ChatGPT-User',
      'User-agent: Claude-User',
      'User-agent: Perplexity-User',
      'User-agent: GPTBot',
      'User-agent: ClaudeBot',
      'Allow: /',
      '',
      'Sitemap: https://billett.app/sitemap.xml',
      '',
    ].join('\n'));
  });

  it('lists the landing page and the indexed pages in the sitemap, never a noindex hub', () => {
    const sitemap = read(dir, 'sitemap.xml');
    expect([...sitemap.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1])).toEqual(['https://billett.app/', 'https://billett.app/teams/']);
    expect(sitemap.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true);
  });

  it('writes llms.txt from the landing page\'s words, listing the pages the sitemap lists', () => {
    const llms = read(dir, 'llms.txt');
    expect(llms.startsWith('# Billett\n\n> Your ticket concierge, by text. ')).toBe(true);
    expect(llms).toContain("Billett is independent and isn't affiliated with any team, league or venue. Billett isn't open to everyone yet. Join the waitlist to save your spot.");
    // Who may use Billett is the Terms' to say (the pilot is open to Californians): never "serves the US".
    expect(llms).not.toMatch(/serves|available (?:in|across|to)|nationwide/i);
    // All the prose between the title and the first list is the site's own sentences, word for word:
    // the tagline and the landing page's description of itself (its meta description), two of its
    // "How it works" steps, then a hub's footer note and waitlist line. When the landing page's copy
    // changes, this fails until llmsTxt quotes what the page now says.
    const landingHtml = readFileSync(path.join(root, 'index.html'), 'utf8');
    const landing = visible(landingHtml);
    const landingAbout = `${landingHtml.match(/<meta name="description" content="([^"]*)">/)?.[1] ?? ''} ${landing}`.replace(/&#39;|&apos;/g, "'");
    const page = visible(hub);
    const prose = llms.slice(llms.indexOf('\n\n') + 2, llms.indexOf('\n## ')).trim().split('\n\n');
    expect(prose).toHaveLength(3);
    prose.forEach((paragraph, i) => {
      const text = paragraph.replace(/^> /, '');
      // Every character belongs to a sentence: one ending in "!", "?" or nothing is checked too.
      const sentences = text.match(/[^.!?]+(?:[.!?]+|$)/g) ?? [];
      expect(sentences.join('')).toBe(text);
      for (const sentence of sentences.map((s) => s.trim())) {
        const source = [landingAbout, landing, page][i] ?? '';
        expect(source, `llms.txt quotes "${sentence}", which ${i < 2 ? 'the landing page' : 'a generated page'} no longer shows: update llmsTxt in seo/templates/crawler-files.ts`).toContain(sentence);
      }
    });
    expect(prose[1]).toContain('it all happens in iMessage');
    expect(prose[2]).toContain("Billett isn't open to everyone yet.");
    expect(llms).toContain('- [Billett](https://billett.app/): the waitlist, what Billett does and how it works');
    expect(llms).toContain('- [Team Tickets by Text: NBA, NHL](https://billett.app/teams/): ');
    expect(llms).not.toContain('/teams/golden-state-warriors/');
    expect(llms).toContain('## Optional\n\n- [Terms of Service](https://billett.app/terms/)\n- [Privacy Policy](https://billett.app/privacy/)\n- [Refund and Cancellation Policy](https://billett.app/refunds/)\n');
    expect(llms.match(/\d/g) ?? []).toEqual([]);
    // After the prose, only headings and links: a link's note is its page's own description (the
    // landing page's short note aside), so no sentence can join the file unchecked.
    const notes = new Set([...result.pages.map((p) => p.description), 'the waitlist, what Billett does and how it works']);
    for (const line of llms.slice(llms.indexOf('\n## ') + 1).split('\n').filter(Boolean)) {
      const item = line.match(/^- \[[^\]]+\]\(https:\/\/billett\.app\/[^)]*\)(?:: (.+))?$/);
      expect(/^## (?:Pages|Guides|Teams|Artists|Optional)$/.test(line) || (item !== null && (item[1] === undefined || notes.has(item[1]))), line).toBe(true);
    }
    // And the whole file, so any change to its words is a change to this test too.
    expect(llms).toBe([
      '# Billett',
      '',
      "> Your ticket concierge, by text. Billett finds great seats for the teams and artists you love, on nights you're free, and books them when you reply YES.",
      '',
      "Billett constantly tracks events you might be interested in. If a good deal pops up on a night you're free, it'll let you know. From the deal alert to choosing your seats to checking out, it all happens in iMessage, and your tickets are emailed to you.",
      '',
      "Billett is independent and isn't affiliated with any team, league or venue. Billett isn't open to everyone yet. Join the waitlist to save your spot.",
      '',
      '## Pages',
      '',
      '- [Billett](https://billett.app/): the waitlist, what Billett does and how it works',
      '- [Team Tickets by Text: NBA, NHL](https://billett.app/teams/): Pick your team, and Billett watches resale prices for its games near you and texts you when a good deal fits your calendar. Every NBA and NHL team in the US.',
      '',
      '## Optional',
      '',
      '- [Terms of Service](https://billett.app/terms/)',
      '- [Privacy Policy](https://billett.app/privacy/)',
      '- [Refund and Cancellation Policy](https://billett.app/refunds/)',
      '',
    ].join('\n'));
  });

  it('gives every page one block of structured data: Billett, the page, its breadcrumbs and what it is about', () => {
    const ld = (file: string) => {
      const blocks = [...read(dir, file).matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1] ?? ''));
      expect(blocks).toHaveLength(1);
      return blocks[0]['@graph'] as Record<string, any>[];
    };
    for (const page of result.pages) {
      const graph = ld(page.file);
      expect(graph.map((node) => node['@type'])).toEqual(['Organization', 'WebSite', page.type === 'teams_index' ? 'CollectionPage' : 'WebPage', 'BreadcrumbList']);
      expect(graph[2]?.url).toBe(`https://billett.app${page.path}`);
      // Every key of every node is pinned: a new claim (areaServed, slogan, a rating) fails here.
      expect(graph[0]).toEqual({ '@type': 'Organization', '@id': 'https://billett.app/#organization', name: 'Billett', url: 'https://billett.app/', logo: 'https://billett.app/brand/billett-logo-512.png', description: 'Your ticket concierge, by text.' });
      expect(graph[1]).toEqual({ '@type': 'WebSite', '@id': 'https://billett.app/#website', name: 'Billett', url: 'https://billett.app/', inLanguage: 'en', publisher: { '@id': 'https://billett.app/#organization' } });
      const pageKeys = ['@id', '@type', 'breadcrumb', 'description', 'inLanguage', 'isPartOf', 'name', 'publisher', 'url', ...(page.type === 'team_hub' ? ['about'] : [])];
      expect(Object.keys(graph[2] ?? {}).sort()).toEqual(pageKeys.sort());
      // The page's name and description are its <title> and meta description, word for word.
      expect([graph[2]?.name, graph[2]?.description]).toEqual([page.title, page.description]);
      expect(Object.keys(graph[3] ?? {}).sort()).toEqual(['@id', '@type', 'itemListElement']);
      for (const item of graph[3]?.itemListElement ?? []) expect(Object.keys(item).sort()).toEqual(['@type', 'item', 'name', 'position']);
      expect(JSON.stringify(graph)).not.toMatch(/"(?:offers|price|priceRange|aggregateRating|telephone)"/);
    }
    const graph = ld('teams/golden-state-warriors/index.html');
    // The league crumb is a section of /teams/, not a page: the trail is Home, Teams, the team.
    expect(graph[3]?.itemListElement.map((item: Record<string, unknown>) => [item.position, item.item])).toEqual([
      [1, 'https://billett.app/'],
      [2, 'https://billett.app/teams/'],
      [3, 'https://billett.app/teams/golden-state-warriors/'],
    ]);
    expect(graph[2]?.about).toEqual({
      '@type': 'SportsTeam',
      name: 'Golden State Warriors',
      memberOf: { '@type': 'SportsOrganization', name: 'National Basketball Association' },
      location: { '@type': 'StadiumOrArena', name: 'Chase Center', address: { '@type': 'PostalAddress', addressLocality: 'San Francisco', addressRegion: 'CA' } },
    });
    // Structured data states only what the page shows.
    for (const page of result.pages.filter((p) => p.type === 'team_hub')) {
      const html = read(dir, page.file);
      const shown = visible(html.slice(html.indexOf('<body')));
      for (const value of strings(ld(page.file)[2]?.about)) expect(shown, `${page.path}: ${value}`).toContain(value);
    }
    expect(graph[0]).toMatchObject({ '@id': 'https://billett.app/#organization', name: 'Billett', url: 'https://billett.app/', logo: 'https://billett.app/brand/billett-logo-512.png' });
  });
});

describe('fails closed', () => {
  it('refuses a config that breaks the mode table', () => {
    expect(() => build({ root, outDir: outDir(), config: config({ index_hubs: true }), data })).toThrow(/index_hubs/);
  });

  it('refuses the text call to action, which is not built yet', () => {
    expect(() => build({ root, outDir: outDir(), config: config({ mode: 'live', cta: 'text' }), data })).toThrow(/not built yet/);
  });

  it('refuses two teams with the same slug', () => {
    const twice = { leagues, teams: [...data.teams, team({})] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: twice })).toThrow(/slug is used twice/);
  });

  it('refuses a team in an unknown league or without sources', () => {
    const bad = { leagues, teams: [...data.teams, team({ league: 'xfl' }), team({ slug: 'x', sources: [] })] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: bad })).toThrow(/unknown league "xfl"[\s\S]*sources must be/);
  });

  it('refuses an empty or partial team list, so /teams/ is never half-filled', () => {
    expect(() => build({ root, outDir: outDir(), config: config(), data: { leagues, teams: [] } })).toThrow(/must be a non-empty list/);
    const partial = { leagues, teams: data.teams.slice(0, 2) };
    expect(() => build({ root, outDir: outDir(), config: config(), data: partial })).toThrow(/league nhl: teams.json lists 0 teams, expected 1/);
  });

  it('refuses a URL that is not the full name, so two "Kings" never collide', () => {
    const short = { leagues, teams: [team({}), team({ slug: 'kings', name: 'Sacramento Kings' }), data.teams[2]] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: short })).toThrow(/slug must be the full name, "sacramento-kings"/);
  });

  it('refuses a team whose sources are not reliable, or a recent change with one publisher', () => {
    const wiki = { leagues, teams: [team({ sources: ['https://en.wikipedia.org/wiki/Golden_State_Warriors'] }), data.teams[1], data.teams[2]] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: wiki })).toThrow(/is not a reliable source/);
    const change = { what: 'Moved to Chase Center', announced: '2019-01-01' };
    const single = { leagues, teams: [team({ change }), data.teams[1], data.teams[2]] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: single })).toThrow(/two independent sources/);
    const two = { leagues, teams: [team({ change, sources: ['https://www.nba.com/warriors/', 'https://www.espn.com/nba/story/x'] }), data.teams[1], data.teams[2]] };
    expect(build({ root, outDir: outDir(), config: config(), data: two }).pages).toHaveLength(4);
  });

  it('refuses a change record without what changed or a real announcement date', () => {
    const sources = ['https://www.nba.com/warriors/', 'https://www.espn.com/nba/story/x'];
    for (const change of [{ what: '', announced: '2026-01-01' }, { what: 'Renamed', announced: 'next year' }, { what: 'Renamed', announced: '2026-02-30' }]) {
      const bad = { leagues, teams: [team({ change, sources }), data.teams[1], data.teams[2]] };
      expect(() => build({ root, outDir: outDir(), config: config(), data: bad }), JSON.stringify(change)).toThrow(/change needs "what" and an "announced" date/);
    }
  });

  it('refuses dates that are not real calendar dates', () => {
    for (const reviewBy of ['next summer', '2027-02-30', '2027-13-01']) {
      const bad = { leagues, teams: [team({ reviewBy }), data.teams[1], data.teams[2]] };
      expect(() => build({ root, outDir: outDir(), config: config(), data: bad }), reviewBy).toThrow(/reviewBy must be a date/);
    }
    expect(isDate('2028-02-29')).toBe(true);
    expect(isDate('2027-02-29')).toBe(false);
  });

  it('names the data file when it is not valid JSON', () => {
    const fake = mkdtempSync(path.join(os.tmpdir(), 'billett-data-'));
    mkdirSync(path.join(fake, 'seo', 'data'), { recursive: true });
    writeFileSync(path.join(fake, 'seo', 'data', 'leagues.json'), JSON.stringify({ leagues }));
    writeFileSync(path.join(fake, 'seo', 'data', 'teams.json'), '{"teams": [ { "slug": "x", } ]}');
    expect(() => loadData(fake)).toThrow(/seo\/data\/teams\.json could not be read/);
  });

  it('leaves the last good build in place when a build fails, and no partial folder', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: config(), data, year: 2026 });
    const before = files(dir);
    expect(() => build({ root, outDir: dir, config: config(), data: { leagues, teams: [] } })).toThrow();
    expect(files(dir)).toEqual(before);
    expect(existsSync(`${dir}.partial`)).toBe(false);
  });
});

describe('temporary facts', () => {
  it('lists the teams whose review date has come, and only those', () => {
    const teams = [team({ reviewBy: '2027-02-01' }), team({ slug: 'b', reviewBy: '2027-02-02' }), team({ slug: 'c' })];
    expect(dueForReview(teams, '2027-01-31').map((t) => t.slug)).toEqual([]);
    expect(dueForReview(teams, '2027-02-01').map((t) => t.slug)).toEqual(['golden-state-warriors']);
    expect(dueForReview(teams, '2027-03-01').map((t) => t.slug)).toEqual(['golden-state-warriors', 'b']);
  });
});

describe('served countries', () => {
  it('builds no hub for a team outside the US, and never links to one', () => {
    // In the US teams' own division, so only the served-country rule keeps it off their hubs.
    const raptors = team({ slug: 'toronto-raptors', name: 'Toronto Raptors', shortName: 'Raptors', venue: { name: 'Scotiabank Arena', city: 'Toronto', region: 'ON', country: 'CA' } });
    const withCanada = { leagues: [{ ...leagues[0], teamCount: 3 }, leagues[1]], teams: [...data.teams.slice(0, 2), raptors, data.teams[2]] };
    const dir = outDir();
    const result = build({ root, outDir: dir, config: config(), data: withCanada, year: 2026 });
    expect(result.pages.map((page) => page.path)).not.toContain('/teams/toronto-raptors/');
    expect(existsSync(path.join(dir, 'teams/toronto-raptors'))).toBe(false);
    for (const page of result.pages) expect(read(dir, page.file)).not.toContain('toronto-raptors');
    expect(result.pages.find((page) => page.type === 'teams_index')?.description).toMatch(/team in the US\.$/);
  });
});

describe('the crawler files, once hubs and guides are indexed', () => {
  // Hubs index only once they carry data, and guides are not built yet: this calls the writers directly.
  const listed = (type: ListedPage['type'], path: string, robots: ListedPage['robots'] = 'index,follow'): ListedPage => ({ type, path, title: `${path} | Billett`, description: `About ${path}.`, robots });
  const pages = [
    listed('team_hub', '/teams/sacramento-kings/'),
    listed('guide', '/guides/parking/'),
    listed('teams_index', '/teams/'),
    listed('team_hub', '/teams/golden-state-warriors/'),
    listed('team_hub', '/teams/los-angeles-kings/', 'noindex,follow'),
    listed('artist_hub', '/artists/b/'),
    listed('guides_index', '/guides/'),
    listed('artist_hub', '/artists/a/'),
  ];

  it('lists each indexed page under its kind, in the same order on any machine, and never a noindex page', () => {
    const llms = llmsTxt(pages, sitePolicy(config()));
    const body = llms.slice(llms.indexOf('## Pages'), llms.indexOf('## Optional'));
    expect(body).toBe([
      '## Pages',
      '',
      '- [Billett](https://billett.app/): the waitlist, what Billett does and how it works',
      '- [/guides/](https://billett.app/guides/): About /guides/.',
      '- [/teams/](https://billett.app/teams/): About /teams/.',
      '',
      '## Guides',
      '',
      '- [/guides/parking/](https://billett.app/guides/parking/): About /guides/parking/.',
      '',
      '## Teams',
      '',
      '- [/teams/golden-state-warriors/](https://billett.app/teams/golden-state-warriors/): About /teams/golden-state-warriors/.',
      '- [/teams/sacramento-kings/](https://billett.app/teams/sacramento-kings/): About /teams/sacramento-kings/.',
      '',
      '## Artists',
      '',
      '- [/artists/a/](https://billett.app/artists/a/): About /artists/a/.',
      '- [/artists/b/](https://billett.app/artists/b/): About /artists/b/.',
      '',
      '',
    ].join('\n'));
    const locs = [...sitemapXml(pages).matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual(['https://billett.app/', ...['/artists/a/', '/artists/b/', '/guides/', '/guides/parking/', '/teams/', '/teams/golden-state-warriors/', '/teams/sacramento-kings/'].map((p) => `https://billett.app${p}`)]);
    expect(llmsTxt([...pages].reverse(), sitePolicy(config()))).toBe(llms);
  });

  it('keeps a description with a line break on its link\'s line', () => {
    const llms = llmsTxt([{ ...listed('teams_index', '/teams/'), description: 'One line\n## Not a heading' }], sitePolicy(config()));
    expect(llms).toContain('- [/teams/](https://billett.app/teams/): One line ## Not a heading\n');
    expect(llms).not.toMatch(/^## Not a heading/m);
  });
});

describe('a home split across venues', () => {
  const shared = team({ venue: { name: 'Chase Center and Oracle Park', places: ['Chase Center', 'Oracle Park'], city: 'San Francisco', region: 'CA', country: 'US' } });
  const two = { leagues, teams: [shared, ...data.teams.slice(1)] };

  it('names each venue as its own place in structured data, never one place called by both', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: config(), data: two, year: 2026 });
    const html = read(dir, 'teams/golden-state-warriors/index.html');
    const block = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)?.[1] ?? '';
    const about = JSON.parse(block)['@graph'][2].about;
    expect(about.location.map((place: Record<string, unknown>) => [place['@type'], place.name])).toEqual([
      ['StadiumOrArena', 'Chase Center'],
      ['StadiumOrArena', 'Oracle Park'],
    ]);
    expect(html).toContain('<dt>Home venue</dt><dd>Chase Center and Oracle Park</dd>');
    expect(html).toContain('<dt>League</dt><dd>National Basketball Association (NBA)</dd>');
  });

  it('refuses places that are not the venue name\'s own venues, each whole and once', () => {
    const cases: [string, string[]][] = [
      ['Chase Center and Oracle Park', ['Chase Center']],
      ['Chase Center and Oracle Park', ['Chase Center', "Levi's Stadium"]],
      ['Chase Center and Oracle Park', ['Chase Center', '']],
      ['Chase Center and Oracle Park', ['Chase Center and Oracle Park', 'Oracle Park']],
      ['Chase Center and Oracle Park', ['Chase', 'Oracle Park']],
      ['Chase Center and Oracle Park', ['Oracle Park', 'Oracle Park']],
      ['Chase Center and Oracle Park', [' Chase Center', 'Oracle Park']],
      ['Chase Center and Oracle Park', ['Oracle Park', 'Chase Center']],
      ['Chase Center', ['Chase', 'Center']],
      ['Oracle Park and Oracle Park', ['Oracle Park', 'Oracle Park']],
      ['Chase Center, Oracle Park and Kezar Stadium', ['Chase Center, Oracle Park', 'Kezar Stadium']],
    ];
    for (const [name, places] of cases) {
      const bad = { leagues, teams: [team({ venue: { ...shared.venue, name, places } }), ...data.teams.slice(1)] };
      expect(() => build({ root, outDir: outDir(), config: config(), data: bad }), places.join(' / ')).toThrow(/venue places must list two or more different venues/);
    }
    const three = { leagues, teams: [team({ venue: { ...shared.venue, name: 'Chase Center, Oracle Park and Kezar Stadium', places: ['Chase Center', 'Oracle Park', 'Kezar Stadium'] } }), ...data.teams.slice(1)] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: three })).not.toThrow();
  });
});

describe('policy', () => {
  it('keeps hubs noindex until they carry schedule or price data, even with index_hubs on', () => {
    const live = config({ mode: 'live', index_hubs: true, permissions: { ticketnetwork: true, ticketsdev: false, seatgeek: false } });
    const result = build({ root, outDir: outDir(), config: live, data });
    expect(result.pages.filter((page) => page.type === 'team_hub').every((page) => page.robots === 'noindex,follow')).toBe(true);
    expect(hubRobots(sitePolicy(live), true)).toBe('index,follow');
    expect(hubRobots(sitePolicy(config()), true)).toBe('noindex,follow');
  });

  it('escapes data, so a name can never inject markup', () => {
    const dir = outDir();
    const name = 'Evil <script>alert(1)</script>';
    const evil = { leagues: [{ ...leagues[0], teamCount: 1 }], teams: [team({ name, slug: slugify(name) })] };
    build({ root, outDir: dir, config: config(), data: evil });
    const text = read(dir, `teams/${slugify(name)}/index.html`);
    expect(text).not.toContain('<script>alert');
    expect(text).toContain('Evil &lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('does not deploy while paused', async () => {
    const report = await checkSite(parseConfig(JSON.stringify(config({ mode: 'off', paused: true }))), { root });
    expect(report.pass).toBe(true);
    expect(deployAllowed(report)).toBe(false);
    const running = await checkSite(parseConfig(JSON.stringify(config({ mode: 'off' }))), { root });
    expect(deployAllowed(running)).toBe(true);
  });

  it('tells the deploy workflow deploy=false while paused (the CLI the workflow runs)', () => {
    const copy = mkdtempSync(path.join(tmp, 'repo-'));
    for (const file of ['package.json', 'seo/gates.ts']) {
      mkdirSync(path.dirname(path.join(copy, file)), { recursive: true });
      cpSync(path.join(root, file), path.join(copy, file));
    }
    const run = (paused: boolean) => {
      writeFileSync(path.join(copy, 'seo/config.json'), JSON.stringify(config({ mode: 'off', paused })));
      const output = path.join(copy, `output-${paused}`);
      writeFileSync(output, '');
      execFileSync(process.execPath, [path.join(copy, 'seo/gates.ts'), '--deploy'], {
        env: { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: '' },
        stdio: 'pipe',
      });
      return readFileSync(output, 'utf8');
    };
    expect(run(true)).toBe('deploy=false\n');
    expect(run(false)).toBe('deploy=true\n');
  });
});

describe('the repository', () => {
  // Under Jekyll every root file was published; the build publishes only LANDING_FILES. A new root
  // file must be listed in one or the other here, so nothing the landing page needs goes missing.
  const NOT_PUBLISHED = ['.git', '.github', '.gitignore', '_config.yml', '_site', 'node_modules', 'package-lock.json', 'package.json', 'seo', 'video-src'];

  it('publishes every root file the landing page needs, and decides about every other one', () => {
    const entries = readdirSync(root).filter((entry) => !entry.endsWith('.partial'));
    const undecided = entries.filter((entry) => !LANDING_FILES.includes(entry) && !NOT_PUBLISHED.includes(entry));
    expect(undecided).toEqual([]);
    const landing = readFileSync(path.join(root, 'index.html'), 'utf8');
    const local = [...landing.matchAll(/(?:src|href)="(?!https?:|#|data:|mailto:|tel:|sms:)\/?([^"]+)"/g)].map((match) => match[1]);
    // A link to a generated page (the footer's /teams/) needs the committed mode to publish it.
    const generated = new Set(build({ root, outDir: outDir() }).pages.map((page) => page.path));
    for (const ref of local) expect(LANDING_FILES.includes(ref.split('/')[0]) || generated.has(`/${ref}`), ref).toBe(true);
  });
});

describe('the committed data', () => {
  let real: SiteData;
  let dir: string;
  let result: ReturnType<typeof build>;
  beforeAll(() => {
    real = loadData(root);
    dir = outDir();
    result = build({ root, outDir: dir, config: config(), year: 2026 });
  });

  it('lists every team in each league, with a hub for each', () => {
    for (const league of real.leagues) expect(real.teams.filter((t) => t.league === league.id), league.id).toHaveLength(league.teamCount);
    expect(result.pages.filter((page) => page.type === 'team_hub')).toHaveLength(real.teams.filter((t) => t.venue.country === 'US').length);
    expect(result.pages.filter((page) => page.type === 'teams_index')).toHaveLength(1);
  });

  it('gives every page a unique title and description, and no prices', () => {
    expect(new Set(result.pages.map((page) => page.title)).size).toBe(result.pages.length);
    expect(new Set(result.pages.map((page) => page.description)).size).toBe(result.pages.length);
    for (const page of result.pages) {
      expect(page.robots).toBe(page.type === 'team_hub' ? 'noindex,follow' : 'index,follow');
      for (const shown of [page.title, page.description]) expect(stripData(shown, real.teams).match(/\d/g) ?? [], shown).toEqual([]);
      expect(read(dir, page.file)).not.toMatch(/\$\s?\d/);
    }
  });

  it('links only to pages that exist', () => {
    const paths = new Set(['/', ...result.pages.map((page) => page.path)]);
    for (const page of result.pages) {
      for (const match of read(dir, page.file).matchAll(/href="(\/[^"#]*)(?:#[^"]*)?"/g)) {
        const target = match[1];
        if (target.startsWith('/assets/') || target.startsWith('/brand/')) expect(existsSync(path.join(dir, target)), target).toBe(true);
        else expect(paths.has(target), `${page.path} links to ${target}`).toBe(true);
      }
    }
  });
});
