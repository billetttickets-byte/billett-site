import { mkdtempSync, readdirSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { build } from '../build.ts';
import type { SiteData, Team } from '../data.ts';
import { checkSite, deployAllowed, parseConfig, repoRoot, type SiteConfig } from '../gates.ts';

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
  { id: 'nba', name: 'NBA', fullName: 'National Basketball Association', sport: 'basketball' },
  { id: 'nhl', name: 'NHL', fullName: 'National Hockey League', sport: 'hockey' },
];

const data: SiteData = {
  leagues,
  teams: [
    team({}),
    team({ slug: 'sacramento-kings', name: 'Sacramento Kings', shortName: 'Kings', venue: { name: 'Golden 1 Center', city: 'Sacramento', region: 'CA', country: 'US' } }),
    team({ slug: 'los-angeles-kings', league: 'nhl', name: 'Los Angeles Kings', shortName: 'Kings', division: 'Pacific Division', venue: { name: 'Crypto.com Arena', city: 'Los Angeles', region: 'CA', country: 'US' } }),
  ],
};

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
].sort();

function expectLandingIdentical(dir: string): void {
  for (const file of landingFiles()) {
    expect(readFileSync(path.join(dir, file)).equals(readFileSync(path.join(root, file))), file).toBe(true);
  }
}

const read = (dir: string, file: string) => readFileSync(path.join(dir, file), 'utf8');

describe('mode off', () => {
  it('publishes exactly the landing page, byte for byte, and nothing else', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: config({ mode: 'off' }), data });
    expect(result.pages).toEqual([]);
    expect(files(dir)).toEqual(landingFiles());
    expectLandingIdentical(dir);
  });

  it('is what the committed config builds', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir });
    expect(result.config.mode).toBe('off');
    expect(files(dir)).toEqual(landingFiles());
  });
});

describe('mode foundation', () => {
  const dir = outDir();
  const result = build({ root, outDir: dir, config: config(), data, year: 2026 });
  const hub = read(dir, 'teams/golden-state-warriors/index.html');

  it('publishes /teams/ and one hub per team, plus the landing page unchanged and the assets', () => {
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
    expect(read(dir, 'assets/waitlist.js')).toContain('source: window.location.pathname');
  });

  it('states only facts from the data: no prices, no numbers beyond the year', () => {
    for (const page of result.pages) {
      const visible = read(dir, page.file).replace(/<head>[\s\S]*<\/head>/, '').replace(/<[^>]+>/g, ' ');
      expect(visible).not.toMatch(/\$\s?\d/);
      // The only digits: the copyright year, names from the data (e.g. "Golden 1 Center"),
      // and on hubs the three step numbers.
      let rest = visible.replace(/© 2026/, '');
      for (const t of data.teams) rest = rest.split(t.name).join(' ').split(t.venue.name).join(' ');
      const digits = rest.match(/\d/g) ?? [];
      expect(digits).toEqual(page.type === 'team_hub' ? ['1', '2', '3'] : []);
    }
    expect(hub).toContain('Golden State Warriors home games are at Chase Center in San Francisco, CA.');
  });

  it('links a hub to its division, never across leagues', () => {
    expect(hub).toContain('href="/teams/sacramento-kings/"');
    expect(hub).not.toContain('href="/teams/los-angeles-kings/"');
    expect(hub).toContain('More Pacific Division teams');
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
    const twice = { leagues, teams: [team({}), team({ name: 'Copy' })] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: twice })).toThrow(/slug is used twice/);
  });

  it('refuses a team in an unknown league or without sources', () => {
    const bad = { leagues, teams: [team({ league: 'xfl' }), team({ slug: 'x', sources: [] })] };
    expect(() => build({ root, outDir: outDir(), config: config(), data: bad })).toThrow(/unknown league "xfl"[\s\S]*sources must be/);
  });
});

describe('policy', () => {
  it('indexes hubs only when the config allows it (live, with a permitted source)', () => {
    const live = config({ mode: 'live', index_hubs: true, permissions: { ticketnetwork: true, ticketsdev: false, seatgeek: false } });
    const result = build({ root, outDir: outDir(), config: live, data });
    expect(result.pages.filter((page) => page.type === 'team_hub').every((page) => page.robots === 'index,follow')).toBe(true);
  });

  it('escapes data, so a name can never inject markup', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: config(), data: { leagues, teams: [team({ name: 'Evil <script>alert(1)</script>' })] } });
    const text = read(dir, 'teams/golden-state-warriors/index.html');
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
});
