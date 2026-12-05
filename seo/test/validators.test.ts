import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { build } from '../build.ts';
import { loadData } from '../data.ts';
import { loadConfig, repoRoot, type SiteConfig } from '../gates.ts';
import { SITE } from '../site.ts';
import { readSite, tracedStrings, validateBuild } from '../validators/cli.ts';
import { visibleText, withoutCode } from '../validators/html.ts';
import { type CheckId, type Finding, marketplaceFindings, type Site, type SitePage, validateSite, type ValidationContext } from '../validators/index.ts';
import { inLastWeek, type Ledger, ledgerProblems, updateLedger } from '../validators/ledger.ts';

const root = repoRoot();
const tmp = mkdtempSync(path.join(os.tmpdir(), 'billett-validators-'));
let n = 0;
const outDir = () => path.join(tmp, `site-${++n}`);

const ctx: ValidationContext = { cta: 'waitlist', year: 2026, tracedStrings: ['Golden 1 Center', 'Pacific Division'], permittedSnapshots: [] };

const FORM = `<form class="join" id="join" data-waitlist data-endpoint="${SITE.waitlistUrl}" novalidate>
<input id="join-phone" name="phone" type="tel" placeholder="Your phone number"><button class="send" type="submit" aria-label="Send my number">Send</button>
</form>`;

/** A generated page that passes every check; each test changes one thing. */
function page(opts: { path?: string; title?: string; h1?: string; body?: string; head?: string; robots?: string | null; canonical?: string | null; form?: string } = {}): SitePage {
  const p = opts.path ?? '/teams/example/';
  const robots = opts.robots === undefined ? 'noindex,follow' : opts.robots;
  const canonical = opts.canonical === undefined ? `${SITE.origin}${p}` : opts.canonical;
  const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<title>${opts.title ?? `Example ${p}`}</title>
${robots === null ? '' : `<meta name="robots" content="${robots}">`}
${canonical === null ? '' : `<link rel="canonical" href="${canonical}">`}
${opts.head ?? ''}
</head><body>
<a href="/">Billett</a>
<h1>${opts.h1 ?? `Heading ${p}`}</h1>
${opts.body ?? '<p>Text Billett the teams you follow.</p>'}
${opts.form ?? FORM}
<footer>&copy; 2026 Billett</footer>
<script src="/assets/waitlist.js" defer></script>
</body></html>`;
  return { path: p, type: 'team_hub', html };
}

const LANDING: SitePage = {
  path: '/',
  type: 'landing',
  html: `<!doctype html><html><head><title>Billett</title></head><body><h1>Billett</h1><form id="join"></form><script>fetch("${SITE.waitlistUrl}")</script></body></html>`,
};

function site(pages: SitePage[], extra: Record<string, string> = {}): Site {
  const all = [LANDING, ...pages];
  const textFiles = new Map<string, string>();
  for (const p of all) textFiles.set(p.path.endsWith('/') ? `${p.path}index.html` : p.path, p.html);
  for (const [file, text] of Object.entries(extra)) textFiles.set(file, text);
  textFiles.set('/assets/waitlist.js', '// waitlist');
  return { pages: all, textFiles, files: new Set(textFiles.keys()) };
}

function findings(pages: SitePage[], opts: { extra?: Record<string, string>; ctx?: Partial<ValidationContext> } = {}): Finding[] {
  return validateSite(site(pages, opts.extra), { ...ctx, ...opts.ctx });
}

function checks(found: Finding[]): CheckId[] {
  return [...new Set(found.map((f) => f.check))].sort();
}

describe('the base test page', () => {
  it('passes every check, so each test below fails for its one change only', () => {
    expect(findings([page()])).toEqual([]);
  });
});

describe('marketplace names and sites', () => {
  const named = (text: string) => marketplaceFindings('/x', text).length > 0;

  it('blocks the approved names in any letter case, and their spacing variants', () => {
    for (const text of ['Seats on StubHub.', 'stubhub', 'Stub Hub', 'SEATGEEK', 'Seat Geek', 'Vivid Seats', 'Ticket Network', 'TicketNetwork', 'TEVO', 'Victory Live', 'Live Nation', 'Tickets.dev', 'RapidAPI']) {
      expect(named(text), text).toBe(true);
    }
  });

  it('blocks a name split across spaces or a line break, or spelled with entities', () => {
    expect(named('Stub   Hub')).toBe(true);
    expect(named('Seat\nGeek')).toBe(true);
    expect(named('Stub&#72;ub')).toBe(true);
    expect(named('&#83;eatGeek')).toBe(true);
  });

  it('blocks the Mercury supplier phrases but not the Phoenix Mercury or the word "vivid"', () => {
    expect(named('Your Mercury order is in.')).toBe(true);
    expect(named('Mercury API')).toBe(true);
    expect(named('Phoenix Mercury tickets')).toBe(false);
    expect(named('Mercury at home in Phoenix')).toBe(false);
    expect(named('A vivid night at the ballpark.')).toBe(false);
    expect(named('A network of friends.')).toBe(false);
  });

  it('matches whole words only', () => {
    expect(named('Stevo and devotees')).toBe(false);
    expect(named('StubHubber')).toBe(false);
  });

  it('allows the names Ticketmaster and AXS but blocks links to their sites', () => {
    expect(named('Tickets arrive in your Ticketmaster or AXS account.')).toBe(false);
    expect(named('<a href="https://www.ticketmaster.com/event/1">tickets</a>')).toBe(true);
    expect(named('https://axs.com/')).toBe(true);
    expect(named('ticketmaster.ca')).toBe(true);
  });

  it('blocks marketplace sites, with any subdomain, as links or bare text', () => {
    expect(named('<a href="https://seatgeek.com/">x</a>')).toBe(true);
    expect(named('<img src="https://img.vividseats.com/a.png">')).toBe(true);
    expect(named('see stubhub.com')).toBe(true);
    expect(named('notstubhub.com.example')).toBe(false);
  });

  it('skips embedded images but checks everything else in a file, comments and scripts included', () => {
    expect(named('<img src="data:image/png;base64,U3R1Ykh1Yg==">')).toBe(false);
    expect(named('<!-- from StubHub -->')).toBe(true);
    expect(named('<script>const s = "seatgeek"</script>')).toBe(true);
  });

  it('checks every published file, not only pages', () => {
    const found = findings([page()], { extra: { '/assets/site.css': '/* colours from SeatGeek */' } });
    expect(found).toEqual([expect.objectContaining({ check: 'marketplace', where: '/assets/site.css' })]);
  });
});

describe('prices and numbers', () => {
  it('blocks a price or dollar figure on a generated page', () => {
    for (const body of ['<p>From $140</p>', '<p>Seats for 90 dollars</p>', '<p>USD 75</p>', '<p>&#36;99</p>']) {
      expect(checks(findings([page({ body })])), body).toContain('price');
    }
  });

  it('blocks a price in an attribute a reader sees', () => {
    expect(checks(findings([page({ head: '<meta name="description" content="Seats from $40">' })]))).toContain('price');
    expect(checks(findings([page({ body: '<img src="/" alt="Seats from $40">' })]))).toContain('price');
  });

  it('blocks a price snapshot that is not permitted, and allows one that is', () => {
    const body = '<p>Lately <span data-snapshot="2026-12-01-gsw">$140</span>.</p>';
    // Not permitted: the snapshot is named, and its figure stays in the price and number checks.
    expect(checks(findings([page({ body })]))).toEqual(['number', 'price']);
    expect(findings([page({ body })], { ctx: { permittedSnapshots: ['2026-12-01-gsw'] } })).toEqual([]);
  });

  it('blocks an untraced number', () => {
    const found = findings([page({ body: '<p>Fans save 37% on average.</p>' })]);
    expect(checks(found)).toEqual(['number']);
    expect(found[0]?.message).toContain('"37%"');
  });

  it('counts only what a reader sees: numbers in scripts and styles pass', () => {
    expect(findings([page({ head: '<script>var a = 37;</script><style>p{margin:4px}</style>' })])).toEqual([]);
  });

  it('allows the copyright year, numbers inside sourced names, and ordinals', () => {
    const body = '<p>Home is Golden 1 Center in the Pacific Division.</p><ol><li><span data-trace="ordinal">1</span> Tell us</li><li><span data-trace="ordinal">2</span> Wait</li></ol>';
    expect(findings([page({ body })])).toEqual([]);
  });

  it('blocks a different copyright year, a number next to a sourced name, and bad ordinals', () => {
    expect(checks(findings([page({ body: '<p>&copy; 2019</p>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<p>Golden 1 Center seats 18,064.</p>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<span data-trace="ordinal">100</span>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<span data-trace="ordinal">0</span>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<span data-trace="ordinal">1 of 37</span>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<span data-trace="stats">4</span>' })]))).toEqual(['number']);
  });

  it('does not let an ordinal hide numbers outside it', () => {
    const found = findings([page({ body: '<p><span data-trace="ordinal">1</span> then 42 more</p>' })]);
    expect(checks(found)).toEqual(['number']);
    expect(found[0]?.message).toContain('"42"');
  });

  it('checks numbers in attributes a reader sees', () => {
    expect(checks(findings([page({ head: '<meta name="description" content="Top 10 seats">' })]))).toEqual(['number']);
  });

  it("leaves the landing page's demo prices to its own checks (agreed Dec 4)", () => {
    const landing = { ...LANDING, html: LANDING.html.replace('<h1>', '<p>Under $140, 37% off</p><h1>') };
    expect(validateSite({ ...site([]), pages: [landing] }, ctx)).toEqual([]);
  });
});

describe('placeholders', () => {
  it('blocks unfilled template text', () => {
    for (const body of ['<p>{{team}}</p>', '<p>Venue: undefined</p>', '<p>Date TBD</p>', '<p>[object Object]</p>', '<p>Lorem ipsum</p>', '<p>NaN games</p>']) {
      expect(checks(findings([page({ body })])), body).toContain('placeholder');
    }
  });

  it('blocks a placeholder in a page title', () => {
    expect(checks(findings([page({ title: '{{name}} tickets' })]))).toContain('placeholder');
  });
});

describe('internal links', () => {
  it('blocks a link to a page or file that is not published', () => {
    const found = findings([page({ body: '<a href="/teams/nowhere/">x</a><img src="/media/missing.png" alt="">' })]);
    expect(found.map((f) => f.check)).toEqual(['link', 'link']);
  });

  it('blocks a link to an id the target page lacks, and allows #top', () => {
    expect(checks(findings([page({ body: '<a href="#nothing">x</a>' })]))).toEqual(['link']);
    expect(findings([page({ body: '<a href="#join">x</a><a href="#top">top</a><a href="/#join">x</a>' })])).toEqual([]);
  });

  it('follows links between generated pages, with or without the trailing slash', () => {
    const a = page({ path: '/teams/a/', body: '<a href="/teams/b/">b</a><a href="https://billett.app/teams/b">b</a>' });
    const b = page({ path: '/teams/b/' });
    expect(findings([a, b])).toEqual([]);
  });

  it('ignores outside sites, phone and mail links', () => {
    expect(findings([page({ body: '<a href="https://www.nba.com/warriors/">x</a><a href="mailto:a@b.c">m</a><a href="sms:+12255448890">s</a>' })])).toEqual([]);
  });
});

describe('titles and headings', () => {
  it('needs exactly one non-empty title and h1', () => {
    expect(checks(findings([page({ body: '<h1>Two</h1>' })]))).toEqual(['title']);
    expect(checks(findings([page({ title: '' })]))).toEqual(['title']);
    expect(checks(findings([page({ h1: ' ' })]))).toEqual(['title']);
  });

  it('blocks a title or h1 shared by two pages', () => {
    const found = findings([page({ path: '/teams/a/', title: 'Same' }), page({ path: '/teams/b/', title: 'Same' })]);
    expect(found.map((f) => [f.check, f.where])).toEqual([
      ['title', '/teams/a/'],
      ['title', '/teams/b/'],
    ]);
  });
});

describe('canonical and robots', () => {
  it('needs one canonical link pointing at the page itself', () => {
    expect(checks(findings([page({ canonical: null })]))).toEqual(['canonical']);
    expect(checks(findings([page({ canonical: 'https://billett.app/' })]))).toEqual(['canonical']);
    expect(checks(findings([page({ head: `<link rel="canonical" href="${SITE.origin}/teams/example/">` })]))).toEqual(['canonical']);
  });

  it('needs one robots meta: index,follow or noindex,follow', () => {
    expect(findings([page({ robots: 'index, follow' })])).toEqual([]);
    expect(checks(findings([page({ robots: null })]))).toEqual(['robots']);
    expect(checks(findings([page({ robots: 'noindex,nofollow' })]))).toEqual(['robots']);
  });

  it('checks the landing page canonical only if it has one', () => {
    const wrong = { ...LANDING, html: LANDING.html.replace('</head>', '<link rel="canonical" href="https://billett.app/index.html">\n</head>') };
    expect(validateSite({ ...site([]), pages: [wrong] }, ctx).map((f) => f.check)).toEqual(['canonical']);
  });
});

describe('structured data', () => {
  it('blocks structured data that does not parse or lacks a schema.org context and type', () => {
    expect(checks(findings([page({ head: '<script type="application/ld+json">{"@context": "https://schema.org",}</script>' })]))).toEqual(['schema']);
    expect(checks(findings([page({ head: '<script type="application/ld+json">{"@type": "SportsTeam"}</script>' })]))).toEqual(['schema']);
  });

  it('allows a well-formed block', () => {
    expect(findings([page({ head: '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "SportsTeam", "name": "Example"}</script>' })])).toEqual([]);
  });
});

describe('the sitemap', () => {
  const sitemap = (...locs: string[]) => ({ '/sitemap.xml': `<?xml version="1.0"?><urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>` });

  it('allows indexed pages', () => {
    expect(findings([page({ robots: 'index,follow' })], { extra: sitemap(`${SITE.origin}/`, `${SITE.origin}/teams/example/`) })).toEqual([]);
  });

  it('blocks a noindex page, a missing page, a repeat and an outside address', () => {
    const found = findings([page()], { extra: sitemap(`${SITE.origin}/teams/example/`, `${SITE.origin}/teams/gone/`, `${SITE.origin}/`, `${SITE.origin}/`, 'https://example.com/') });
    expect(found.map((f) => f.message)).toEqual([
      'https://billett.app/teams/example/: is noindex, so it must not be in the sitemap',
      'https://billett.app/teams/gone/: no such page',
      'https://billett.app/: listed twice',
      'https://example.com/: must start with https://billett.app/',
    ]);
  });
});

describe('event pages', () => {
  it('must be noindex without price data', () => {
    const event = (robots: string) => ({ ...page({ path: '/events/x/', robots }), type: 'event' });
    expect(checks(findings([event('index,follow')]))).toEqual(['event']);
    expect(findings([event('noindex,follow')])).toEqual([]);
  });
});

describe('the call to action', () => {
  it('needs the waitlist form and its script while cta is "waitlist"', () => {
    expect(checks(findings([page({ form: '<p>Join us</p>' })]))).toEqual(['cta']);
    expect(checks(findings([page({ form: FORM.replace(SITE.waitlistUrl, 'https://example.com/waitlist') })]))).toEqual(['cta']);
    const noScript = page();
    noScript.html = noScript.html.replace('<script src="/assets/waitlist.js" defer></script>', '');
    expect(checks(findings([noScript]))).toEqual(['cta']);
  });

  it('needs a Text Billett link while cta is "text"', () => {
    expect(checks(findings([page()], { ctx: { cta: 'text' } }))).toEqual(['cta']);
    const body = '<a href="sms:+12255448890?&body=Hi%20Billett">Text Billett</a>';
    expect(findings([page({ body })], { ctx: { cta: 'text' } })).toEqual([]);
  });

  it("keeps the landing page's waitlist form", () => {
    const broken = { ...LANDING, html: LANDING.html.replace('<form id="join"></form>', '') };
    expect(validateSite({ ...site([]), pages: [broken] }, ctx).map((f) => f.check)).toEqual(['cta']);
  });
});

describe('the weekly budgets', () => {
  const budgets = { pages: 3, indexed: 2 };
  const today = '2026-12-05';
  const entry = (p: string, added: string, indexed: string | null = null) => ({ path: p, added, indexed });

  it('counts today and the six days before it as the week', () => {
    expect(inLastWeek('2026-12-05', today)).toBe(true);
    expect(inLastWeek('2026-11-29', today)).toBe(true);
    expect(inLastWeek('2026-11-28', today)).toBe(false);
    expect(inLastWeek('2026-12-06', today)).toBe(false);
  });

  it('passes a ledger within budget that lists every page', () => {
    const ledger: Ledger = { pages: [entry('/a/', '2026-12-05'), entry('/b/', '2026-12-01', '2026-12-02'), entry('/c/', '2026-10-01', '2026-10-01')] };
    const pages = [{ path: '/a/', indexed: false }, { path: '/b/', indexed: true }, { path: '/c/', indexed: true }];
    expect(ledgerProblems(ledger, pages, budgets, today)).toEqual([]);
  });

  it('blocks more new or newly indexed pages in a week than the budget allows', () => {
    const ledger: Ledger = { pages: ['/a/', '/b/', '/c/', '/d/'].map((p) => entry(p, '2026-12-03', '2026-12-04')) };
    const pages = ledger.pages.map((e) => ({ path: e.path, indexed: true }));
    expect(ledgerProblems(ledger, pages, budgets, today)).toEqual([
      '4 pages added in the last 7 days; the weekly budget is 3 (pages_per_week_max)',
      '4 pages first indexed in the last 7 days; the weekly budget is 2 (indexed_pages_per_week_max)',
    ]);
  });

  it('blocks pages missing from the ledger and indexed pages without a date', () => {
    const ledger: Ledger = { pages: [entry('/a/', '2026-12-01')] };
    const problems = ledgerProblems(ledger, [{ path: '/a/', indexed: true }, { path: '/b/', indexed: false }], budgets, today);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('/b/');
    expect(problems[1]).toContain('/a/');
  });

  it('blocks bad entries: bad or future dates, repeats, indexed before added', () => {
    const ledger: Ledger = { pages: [entry('/a/', '2026-13-01'), entry('/b/', '2026-12-09'), entry('/c/', '2026-12-01'), entry('/c/', '2026-12-01'), entry('/d/', '2026-12-03', '2026-12-02'), entry('e', '2026-12-01')] };
    const problems = ledgerProblems(ledger, [], { pages: 10, indexed: 10 }, today);
    expect(problems.map((p) => p.replace(/^seo\/data\/published\.json: /, ''))).toEqual([
      '"/a/": added must be a date, YYYY-MM-DD, not after today',
      '"/b/": added must be a date, YYYY-MM-DD, not after today',
      '"/c/": listed twice',
      '"/d/": indexed must be null or a date, YYYY-MM-DD, from added to today',
      '"e": path must start with "/"',
    ]);
  });

  it('adds new pages and newly indexed dates, and keeps the old dates', () => {
    const before: Ledger = { pages: [entry('/a/', '2026-11-01'), entry('/b/', '2026-11-01', '2026-11-02')] };
    const after = updateLedger(before, [{ path: '/a/', indexed: true }, { path: '/b/', indexed: true }, { path: '/c/', indexed: false }], today);
    expect(after.pages).toEqual([entry('/a/', '2026-11-01', today), entry('/b/', '2026-11-01', '2026-11-02'), entry('/c/', today)]);
  });

  it('turns budget problems into findings for a build that publishes pages', () => {
    const data = loadData(root);
    const config = foundation({ budgets: { pages_per_week_max: 1, indexed_pages_per_week_max: 1, tokens_per_day_max: 1 } });
    const run = validateBuild(root, config, data, { label: 'budget', ledger: true, today, year: 2026 });
    expect(checks(run.findings)).toEqual(['budget']);
  });
});

describe('the HTML readers', () => {
  it('blank script, style and template contents and comments but keep offsets and tags', () => {
    const doc = '<p>a</p><!-- c --><script src="/x.js">var y = 1</script><style>p{}</style>';
    const clean = withoutCode(doc);
    expect(clean).toHaveLength(doc.length);
    expect(clean).toContain('<script src="/x.js">');
    expect(clean).not.toContain('var y');
    expect(visibleText(doc)).toBe('a');
  });
});

function foundation(overrides: Partial<SiteConfig> = {}): SiteConfig {
  const committed = loadConfig(root);
  if (!committed.ok) throw new Error(committed.problems.join('; '));
  return { ...committed.config, mode: 'foundation', paused: false, cta: 'waitlist', index_hubs: false, ...overrides };
}

describe('real builds', () => {
  const data = loadData(root);

  it('pass every check: the committed config and a foundation preview', () => {
    const committed = loadConfig(root);
    if (!committed.ok) throw new Error(committed.problems.join('; '));
    for (const config of [committed.config, foundation()]) {
      const run = validateBuild(root, config, data, { label: config.mode, ledger: false, today: '2026-12-05', year: 2026 });
      expect(run.findings, config.mode).toEqual([]);
    }
  });

  it('read every built page and type it from the build', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: foundation(), data, year: 2026 });
    const read = readSite(dir, result.pages);
    expect(read.pages.find((p) => p.path === '/')?.type).toBe('landing');
    expect(read.pages.filter((p) => p.type === 'team_hub').length).toBe(result.pages.filter((p) => p.type === 'team_hub').length);
    expect(read.pages.some((p) => p.type === 'unknown')).toBe(false);
  });

  it('trace the sourced names that hold digits', () => {
    expect(tracedStrings(data)).toContain('Golden 1 Center');
  });
});

describe('the acceptance test pages (spec section 6)', () => {
  const testPages = path.join(root, 'seo/validators/test-pages');
  const cli = path.join(root, 'seo/validators/cli.ts');
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '' } });

  it('are real hubs with one problem each', () => {
    const marketplace = readFileSync(path.join(testPages, 'marketplace-name.html'), 'utf8');
    const number = readFileSync(path.join(testPages, 'untraced-number.html'), 'utf8');
    expect(marketplace).toContain('StubHub');
    expect(number).toContain('37%');
    expect(number).toContain('data-waitlist');
  });

  it('a foundation build without them passes, checked as a folder', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: foundation(), data: loadData(root), year: new Date().getUTCFullYear() });
    const result = run('--dir', dir);
    expect(result.stdout).toContain('every check passed');
    expect(result.status).toBe(0);
  });

  it('are blocked: the validators exit 1, naming each page and its problem only', () => {
    const result = run('--test-pages');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('FAIL marketplace (1)');
    expect(result.stdout).toContain('/teams/test-marketplace-name/index.html: names a marketplace: "StubHub" (StubHub)');
    expect(result.stdout).toContain('FAIL number (1)');
    expect(result.stdout).toContain('/teams/test-untraced-number/: has numbers that trace to no source: "37%"');
    expect(result.stdout).not.toMatch(/FAIL (price|placeholder|link|title|canonical|robots|schema|sitemap|event|cta|budget)/);
  });

  it('stay out of the published site', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: foundation(), data: loadData(root), year: 2026 });
    expect([...readSite(dir).files].some((f) => f.includes('test-'))).toBe(false);
  });
});
