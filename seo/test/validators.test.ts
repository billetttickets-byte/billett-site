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
import { decodeEntities, elementRanges, readableAttributes, startTags, visibleText, withoutCode } from '../validators/html.ts';
import { bannedHost, type CheckId, type Finding, LANDING_DEMO_PRICES, marketplaceFindings, type Site, type SitePage, validateSite, type ValidationContext } from '../validators/index.ts';
import { inLastWeek, type Ledger, ledgerProblems, parseLedger, updateLedger } from '../validators/ledger.ts';

const root = repoRoot();
const tmp = mkdtempSync(path.join(os.tmpdir(), 'billett-validators-'));
let n = 0;
const outDir = () => path.join(tmp, `site-${++n}`);

const ctx: ValidationContext = { cta: 'waitlist', year: 2026, tracedStrings: ['Golden 1 Center', 'Pacific Division', '50 Cent'], permittedSnapshots: [] };

const FORM = `<form class="join" id="join" data-waitlist data-endpoint="${SITE.waitlistUrl}" novalidate>
<input id="join-phone" name="phone" type="tel" placeholder="Your phone number"><button class="send" type="submit" aria-label="Send my number">Send</button>
</form>`;

/** A generated page that passes every check; each test changes one thing. */
function page(opts: { path?: string; title?: string; h1?: string; body?: string; head?: string; robots?: string | null; canonical?: string | null; form?: string; type?: string } = {}): SitePage {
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
  return { path: p, type: opts.type ?? 'team_hub', html };
}

const LANDING: SitePage = {
  path: '/',
  type: 'landing',
  html: `<!doctype html><html><head><title>Billett</title></head><body><h1>Billett</h1><p aria-label="A deal under $140">Under $140</p><form id="join"></form><script>fetch("${SITE.waitlistUrl}")</script></body></html>`,
};

function site(pages: SitePage[], extra: Record<string, string> = {}, binary: string[] = []): Site {
  const all = [LANDING, ...pages];
  const textFiles = new Map<string, string>();
  for (const p of all) textFiles.set(p.path.endsWith('/') ? `${p.path}index.html` : p.path, p.html);
  for (const [file, text] of Object.entries(extra)) textFiles.set(file, text);
  textFiles.set('/assets/waitlist.js', '// waitlist');
  return { pages: all, textFiles, files: new Set([...textFiles.keys(), ...binary]) };
}

function findings(pages: SitePage[], opts: { extra?: Record<string, string>; binary?: string[]; ctx?: Partial<ValidationContext>; landing?: SitePage } = {}): Finding[] {
  const s = site(pages, opts.extra, opts.binary);
  if (opts.landing) {
    s.pages[0] = opts.landing;
    s.textFiles.set('/index.html', opts.landing.html);
  }
  return validateSite(s, { ...ctx, ...opts.ctx });
}

function checks(found: Finding[]): CheckId[] {
  return [...new Set(found.map((f) => f.check))].sort();
}

function foundation(overrides: Partial<SiteConfig> = {}): SiteConfig {
  const committed = loadConfig(root);
  if (!committed.ok) throw new Error(committed.problems.join('; '));
  return { ...committed.config, mode: 'foundation', paused: false, cta: 'waitlist', index_hubs: false, ...overrides };
}

describe('the base test page', () => {
  it('passes every check, so each test below fails for its one change only', () => {
    expect(findings([page()])).toEqual([]);
  });
});

describe('marketplace names', () => {
  const named = (text: string) => marketplaceFindings('/x', text).length > 0;

  it('blocks the approved names in any letter case, and their spacing variants', () => {
    for (const text of ['Seats on StubHub.', 'stubhub', 'Stub Hub', 'SEATGEEK', 'Seat Geek', 'Vivid Seats', 'Ticket Network', 'TicketNetwork', 'TEVO', 'Victory Live', 'Live Nation', 'Tickets.dev', 'RapidAPI']) {
      expect(named(text), text).toBe(true);
    }
  });

  it('blocks joined, hyphenated and handle forms of two-word names', () => {
    for (const text of ['LiveNation', '@LiveNation', '#LiveNation', 'Live-Nation', 'VividSeats', '@VividSeats', 'Vivid-Seats', 'TicketEvolution', 'VictoryLive', 'TicketLiquidator', 'EventTicketsCenter', 'Stub-Hub', 'Seat-Geek', 'Mercury-order', 'Stub   Hub', 'Seat\nGeek']) {
      expect(named(text), text).toBe(true);
    }
  });

  it('blocks names split by inline markup, invisible characters or entities', () => {
    for (const text of ['Vivid <strong>Seats</strong>', 'Live <b>Nation</b>', 'Seat<wbr>Geek', 'Stub<span>Hub</span>', 'Stub&shy;Hub', 'Stub​Hub', 'Stub&#8203;Hub', 'Stub&ZeroWidthSpace;Hub', 'Seat‍Geek', 'Seat⁠Geek', 'Stub&#72;ub', 'Stub&#72ub', '&#83;eatGeek', 'ＳｔｕｂＨｕｂ']) {
      expect(named(text), text).toBe(true);
    }
  });

  it('blocks names written with script, JSON or CSS escapes', () => {
    expect(named('const s = "\\u0053tubHub";')).toBe(true);
    expect(named('{"name": "St\\u0075bHub"}')).toBe(true);
    expect(named('.x::after { content: "Stub\\48 ub"; }')).toBe(true);
  });

  it('blocks the Mercury supplier phrases but not the Phoenix Mercury or the word "vivid"', () => {
    expect(named('Your Mercury order is in.')).toBe(true);
    expect(named('Mercury API')).toBe(true);
    expect(named('Phoenix Mercury tickets')).toBe(false);
    expect(named('Mercury at home in Phoenix')).toBe(false);
    expect(named('A vivid night at the ballpark.')).toBe(false);
    expect(named('A network of friends.')).toBe(false);
    expect(named('Be in your seat before game time.')).toBe(false);
  });

  it('matches whole words only', () => {
    expect(named('Stevo and devotees')).toBe(false);
    expect(named('StubHubber')).toBe(false);
  });

  it('reports a name once, though the list holds both spellings', () => {
    expect(marketplaceFindings('/x', 'StubHub')).toHaveLength(1);
  });

  it('checks everything in a file, comments and scripts included, but not raster pictures', () => {
    expect(named('<!-- from StubHub -->')).toBe(true);
    expect(named('<script>const s = "seatgeek"</script>')).toBe(true);
    expect(named('<img src="data:image/png;base64,U3R1Ykh1Yg==">')).toBe(false);
  });

  it('decodes other base64 data (SVG pictures, HTML) and reads it', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><text>As seen on StubHub</text></svg>').toString('base64');
    expect(named(`<img src="data:image/svg+xml;base64,${svg}">`)).toBe(true);
    const html = Buffer.from('<a href="https://www.stubhub.com/e/1">x</a>').toString('base64');
    expect(named(`<iframe src="data:text/html;base64,${html}"></iframe>`)).toBe(true);
    expect(named('<p>Also listed at data:x/y;base64,StubHub tonight</p>')).toBe(true);
  });
});

describe('marketplace sites', () => {
  const named = (text: string) => marketplaceFindings('/x', text).length > 0;

  it('allows the names Ticketmaster and AXS but blocks links to their sites, anywhere they are hosted', () => {
    expect(named('Tickets arrive in your Ticketmaster or AXS account.')).toBe(false);
    for (const text of [
      '<a href="https://www.ticketmaster.com/event/1">tickets</a>',
      'https://axs.com/',
      'ticketmaster.ca',
      '<img src="https://s1.ticketm.net/dam/a/x.jpg" alt="">',
      '<a href="https://ticketmaster.evyy.net/c/1">x</a>',
      '<a href="https://www.ticketmaster.co.uk/">x</a>',
      '<a href="https://www.ticketmaster.de/">x</a>',
      '<a href="https://axs.co.uk/">x</a>',
      '<a href="https://www.livenation.co.uk/">x</a>',
    ]) {
      expect(named(text), text).toBe(true);
    }
  });

  it('blocks marketplace sites with any subdomain, tracker or country domain', () => {
    for (const text of ['<a href="https://seatgeek.com/">x</a>', '<img src="https://img.vividseats.com/a.png">', 'see stubhub.com', '<a href="https://vivid-seats.pxf.io/x">x</a>', '<a href="https://www.vividseats.ca/">x</a>']) {
      expect(named(text), text).toBe(true);
    }
    expect(named('notstubhub.com.example')).toBe(false);
  });

  it('reads a host as a browser does: escapes, entities and wide characters do not hide it', () => {
    for (const text of ['<a href="https://www.ticketmaster%2Ecom/">x</a>', '<a href="https://axs%2Ecom/">x</a>', '<a href="https://www.ticketmaster。com/">x</a>', '<a href="https://www.ticketmaster&period;com/">x</a>', '<a href="https://www.ticketmaster&#46com/">x</a>', '<a href="https://ｔｉｃｋｅｔｍａｓｔｅｒ.com/">x</a>']) {
      expect(named(text), text).toBe(true);
    }
  });

  it('names banned hosts by their brand label', () => {
    expect(bannedHost('www.ticketmaster.co.uk')).toBe('ticketmaster');
    expect(bannedHost('vivid-seats.pxf.io')).toBe('vividseats');
    expect(bannedHost('img.stubhub.com')).toBe('stubhub.com');
    expect(bannedHost('www.nba.com')).toBeNull();
  });

  it('checks every published file, not only pages', () => {
    expect(findings([page()], { extra: { '/assets/site.css': '/* colours from SeatGeek */' } })).toEqual([expect.objectContaining({ check: 'marketplace', where: '/assets/site.css' })]);
    expect(findings([page()], { extra: { '/media/game.ics': 'DESCRIPTION:Seats on StubHub' } })).toEqual([expect.objectContaining({ check: 'marketplace', where: '/media/game.ics' })]);
  });
});

describe('published files', () => {
  it('allows pictures, video and fonts, and blocks any other binary file', () => {
    expect(findings([page()], { binary: ['/media/a.webp', '/media/b.mp4', '/brand/c.png'] })).toEqual([]);
    expect(findings([page()], { binary: ['/media/notes.bin'] })).toEqual([expect.objectContaining({ check: 'file', where: '/media/notes.bin' })]);
    expect(findings([page()], { binary: ['/media/flyer.pdf'] })).toEqual([expect.objectContaining({ check: 'file' })]);
  });
});

describe('links off billett.app', () => {
  it('blocks any off-site link on a generated page', () => {
    for (const body of ['<a href="https://bit.ly/3xYzAbc">Get tickets</a>', '<a href="https://www.nba.com/warriors/tickets">Buy tickets</a>', '<img src="https://cdn.example.com/a.png" alt="">', '<a href="//example.com/x">x</a>']) {
      expect(checks(findings([page({ body })])), body).toEqual(['link']);
    }
    expect(checks(findings([page({ head: '<meta http-equiv="refresh" content="0; url=https://bit.ly/x">' })]))).toEqual(['link']);
    expect(checks(findings([page({ head: '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "SportsTeam", "name": "Example", "sameAs": "https://example.com/team"}</script>' })]))).toEqual(['link']);
  });

  it('blocks non-web links on a generated page, but not mail, phone, text or inline pictures', () => {
    expect(checks(findings([page({ body: '<a href="javascript:void(0)">x</a>' })]))).toEqual(['link']);
    expect(findings([page({ body: '<a href="mailto:a@b.c">m</a><a href="tel:+12255448890">t</a><a href="sms:+12255448890">s</a><img src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E" alt="">' })])).toEqual([]);
  });

  it('allows billett.app and the app', () => {
    expect(findings([page({ body: '<a href="https://billett.app/">x</a><a href="https://www.billett.app/teams/example/">y</a>' })])).toEqual([]);
  });

  it('lets the landing page link off-site, but never to a marketplace', () => {
    const landing = (extra: string) => ({ ...LANDING, html: LANDING.html.replace('<h1>', `${extra}<h1>`) });
    expect(findings([], { landing: landing('<a href="https://www.instagram.com/billett">Instagram</a>') })).toEqual([]);
    expect(checks(findings([], { landing: landing('<a href="https://www.ticketmaster.co.uk/">x</a>') }))).toEqual(['marketplace']);
  });
});

describe('prices', () => {
  it('blocks a price or dollar figure on a generated page', () => {
    for (const body of ['<p>From $140</p>', '<p>Seats for 90 dollars</p>', '<p>USD 75</p>', '<p>&#36;99</p>', '<p>Seats from $４０</p>', '<p>Seats from forty dollars</p>', '<p>Half price tonight</p>']) {
      expect(checks(findings([page({ body })])), body).toContain('price');
    }
  });

  it('blocks a price in an attribute a reader sees, or a meta tag another site shows', () => {
    for (const head of ['<meta name="description" content="Seats from $40">', '<meta name="Description" content="Seats from $40">', '<meta property="og:price:amount" content="$40">', '<meta property="og:image:alt" content="Seats from $40">', '<meta name="twitter:data1" content="$40">', '<meta itemprop="price" content="$40">', '<meta name="description" content="price:$140">']) {
      expect(checks(findings([page({ head })])), head).toContain('price');
    }
    expect(checks(findings([page({ head: '<meta property="og:price:amount" content="140">' })]))).toEqual(['number', 'price']);
    expect(checks(findings([page({ body: '<span itemprop="price">140</span>' })]))).toEqual(['number', 'price']);
    expect(checks(findings([page({ body: '<img src="/" alt="Seats from $40">' })]))).toContain('price');
    expect(checks(findings([page({ body: '<input type="submit" value="Book for $140">' })]))).toContain('price');
  });

  it('blocks price data in structured data, and prices in its words', () => {
    const offers = '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "SportsTeam", "name": "Example", "offers": {"@type": "AggregateOffer", "lowPrice": "140", "priceCurrency": "USD"}}</script>';
    const found = findings([page({ head: offers })]);
    expect(found.filter((f) => f.check === 'price').map((f) => f.message)).toEqual(['structured data carries price data (offers), which no permitted snapshot traces']);
    const words = '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "SportsTeam", "name": "Example", "description": "Seats from $140"}</script>';
    expect(checks(findings([page({ head: words })]))).toEqual(['number', 'price']);
  });

  it('blocks a snapshot that is not permitted, even around text with no figure', () => {
    const found = findings([page({ body: '<p>Prices fell <span data-snapshot="2026-12-01-gsw">recently</span>.</p>' })]);
    expect(found).toEqual([expect.objectContaining({ check: 'price', message: 'cites price snapshot "2026-12-01-gsw", which is not permitted' })]);
  });

  it('allows the figure in a permitted snapshot', () => {
    const body = '<p>Lately <span data-snapshot="2026-12-01-gsw">$140</span>.</p>';
    expect(findings([page({ body })], { ctx: { permittedSnapshots: ['2026-12-01-gsw'] } })).toEqual([]);
    expect(checks(findings([page({ body })]))).toEqual(['number', 'price']);
  });

  it('does not let a step number hide a price', () => {
    const body = '<ol><li><span data-trace="ordinal">1</span> Seats from $<span data-trace="ordinal">2</span> tonight</li></ol>';
    expect(checks(findings([page({ body })]))).toContain('price');
  });

  it('allows a sourced name that looks like a price ("50 Cent")', () => {
    expect(findings([page({ body: '<p>Billett watches prices for 50 Cent shows.</p>' })])).toEqual([]);
  });
});

describe('the landing page demo', () => {
  const landing = (extra: string) => ({ ...LANDING, html: LANDING.html.replace('<h1>', `${extra}<h1>`) });

  it('may show the agreed demo figures, and its numbers are not checked', () => {
    expect(LANDING_DEMO_PRICES).toEqual(['$109', '$140', '$218']);
    expect(findings([], { landing: landing('<p>Sec 214, Row 6 · $140/seat · $218 total · $109. Save 37%.</p>') })).toEqual([]);
  });

  it('may show no other price', () => {
    const found = findings([], { landing: landing('<p>Lower bowl from $89 tonight.</p>') });
    expect(found).toEqual([expect.objectContaining({ check: 'price', where: '/' })]);
    expect(found[0]?.message).toContain('"$89"');
    expect(checks(findings([], { landing: landing('<p>Seats for 140 euros or €140</p>') }))).toEqual(['price']);
    expect(checks(findings([], { landing: landing('<p>Only forty dollars</p>') }))).toEqual(['price']);
    expect(checks(findings([], { landing: landing('<img src="/x.webp" alt="Seats from $95">') }))).toEqual(['link', 'price']);
  });

  it("keeps the landing page's waitlist form", () => {
    const broken = { ...LANDING, html: LANDING.html.replace('<form id="join"></form>', '') };
    expect(checks(findings([], { landing: broken }))).toEqual(['cta']);
  });

  it('checks its canonical only if it has one', () => {
    const wrong = { ...LANDING, html: LANDING.html.replace('</head>', '<link rel="canonical" href="https://billett.app/index.html">\n</head>') };
    expect(checks(findings([], { landing: wrong }))).toEqual(['canonical']);
  });
});

describe('numbers', () => {
  it('blocks an untraced number', () => {
    const found = findings([page({ body: '<p>Fans save 37% on average.</p>' })]);
    expect(checks(found)).toEqual(['number']);
    expect(found[0]?.message).toContain('"37%"');
  });

  it('blocks spelled-out percentages and digits of any script', () => {
    expect(checks(findings([page({ body: '<p>Save twenty percent.</p>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<p>Save ٢٠ off.</p>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<p>Only ½ the fans.</p>' })]))).toEqual(['number']);
  });

  it('allows the copyright year, numbers inside sourced names, and step numbers', () => {
    const body = '<p>Home is Golden 1 Center in the Pacific Division.</p><ol><li><span data-trace="ordinal">1</span> Tell us</li><li><span data-trace="ordinal">2</span> Wait</li></ol>';
    expect(findings([page({ body })])).toEqual([]);
  });

  it('matches sourced names whatever the spacing', () => {
    expect(findings([page({ body: '<p>Home is Golden&nbsp;1  Center.</p>' })])).toEqual([]);
  });

  it('blocks a different copyright year and a number next to a sourced name', () => {
    expect(checks(findings([page({ body: '<p>&copy; 2019</p>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<p>Golden 1 Center seats 18,064.</p>' })]))).toEqual(['number']);
  });

  it('accepts step numbers only on the items of a numbered list, running 1, 2, 3', () => {
    const list = (...items: string[]) => `<ol>${items.map((i) => `<li>${i} Step</li>`).join('')}</ol>`;
    const ord = (v: string) => `<span data-trace="ordinal">${v}</span>`;
    expect(checks(findings([page({ body: `<p>${ord('4')} more</p>` })]))).toEqual(['number']);
    expect(checks(findings([page({ body: `<ul><li>${ord('1')}</li></ul>` })]))).toEqual(['number']);
    expect(checks(findings([page({ body: list(ord('1'), ord('3')) })]))).toEqual(['number']);
    expect(checks(findings([page({ body: list(ord('2')) })]))).toEqual(['number']);
    expect(checks(findings([page({ body: list(ord('1') + ord('2')) })]))).toEqual(['number']);
    expect(checks(findings([page({ body: list(ord('100')) })]))).toEqual(['number']);
    expect(checks(findings([page({ body: list(ord('1 of 3')) })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<span data-trace="stats">4</span>' })]))).toEqual(['number']);
    expect(findings([page({ body: list(ord('1'), ord('2'), ord('3')) + list(ord('1')) })])).toEqual([]);
  });

  it('does not let a step number hide numbers outside it', () => {
    const found = findings([page({ body: '<ol><li><span data-trace="ordinal">1</span> then 42 more</li></ol>' })]);
    expect(checks(found)).toEqual(['number']);
    expect(found[0]?.message).toContain('"42"');
  });

  it('checks numbers in meta tags and structured data', () => {
    expect(checks(findings([page({ head: '<meta name="description" content="Top 10 seats">' })]))).toEqual(['number']);
    expect(checks(findings([page({ head: '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "SportsTeam", "name": "Example", "foundingDate": "1946"}</script>' })]))).toEqual(['number']);
  });

  it('leaves out machine-only meta tags and links', () => {
    const head = '<meta name="viewport" content="width=device-width, initial-scale=1"><meta property="og:image" content="https://billett.app/brand/logo-1024.png"><meta property="og:image:width" content="1024">';
    expect(findings([page({ head })], { binary: ['/brand/logo-1024.png'] })).toEqual([]);
  });
});

describe('placeholders', () => {
  it('blocks unfilled template text', () => {
    for (const body of ['<p>{{team}}</p>', '<p>Venue: undefined</p>', '<p>Date TBD</p>', '<p>[object Object]</p>', '<p>[object Promise]</p>', '<p>Lorem ipsum</p>', '<p>NaN games</p>', '<p>${team.name} home games</p>', '<p>at null, CA</p>']) {
      expect(checks(findings([page({ body })])), body).toContain('placeholder');
    }
  });

  it('blocks a placeholder in a page title', () => {
    expect(checks(findings([page({ title: '{{name}} tickets' })]))).toContain('placeholder');
  });

  it('matches the markers in the case code writes them, so ordinary words pass', () => {
    expect(findings([page({ body: '<p>Todo Tour with Nan and friends.</p>' })])).toEqual([]);
  });
});

describe('internal links', () => {
  it('blocks a link to a page or file that is not published', () => {
    const found = findings([page({ body: '<a href="/teams/nowhere/">x</a><img src="/media/missing.png" alt="">' })]);
    expect(found.map((f) => f.check)).toEqual(['link', 'link']);
  });

  it('follows every kind of link', () => {
    for (const body of ['<map name="m"><area href="/teams/nowhere/" alt="x"></map>', '<object data="/media/missing.svg"></object>', '<svg><use href="/assets/icons.svg#ticket"></use></svg>', '<img srcset="/media/a.webp 1x, /media/missing.webp 2x" src="/brand/x.png" alt="">']) {
      expect(checks(findings([page({ body })], { binary: ['/media/a.webp', '/brand/x.png'] })), body).toEqual(['link']);
    }
    expect(checks(findings([page({ head: '<meta http-equiv="refresh" content="5; url=/teams/renamed/">' })]))).toEqual(['link']);
    expect(checks(findings([page({ head: '<link rel="preload" as="image" imagesrcset="/media/missing.webp 1x">' })]))).toEqual(['link']);
  });

  it('blocks a link to an id the target page lacks, and allows #top', () => {
    expect(checks(findings([page({ body: '<a href="#nothing">x</a>' })]))).toEqual(['link']);
    expect(findings([page({ body: '<a href="#join">x</a><a href="#top">top</a><a href="/#join">x</a>' })])).toEqual([]);
  });

  it('reports a bad % escape instead of crashing', () => {
    const found = findings([page({ body: '<a href="/teams/%E0%A4%A/">x</a><a href="#%zz">y</a>' })]);
    expect(found.map((f) => f.check)).toEqual(['link', 'link']);
    expect(found[0]?.message).toContain('bad % escape');
  });

  it('follows links between generated pages, with or without the trailing slash', () => {
    const a = page({ path: '/teams/a/', body: '<a href="/teams/b/">b</a><a href="https://billett.app/teams/b">b</a>' });
    const b = page({ path: '/teams/b/' });
    expect(findings([a, b])).toEqual([]);
  });
});

describe('titles and headings', () => {
  it('needs exactly one non-empty title and h1', () => {
    expect(checks(findings([page({ body: '<h1>Two</h1>' })]))).toEqual(['title']);
    expect(checks(findings([page({ title: '' })]))).toEqual(['title']);
    expect(checks(findings([page({ h1: ' ' })]))).toEqual(['title']);
  });

  it("does not count an SVG's title as the page's", () => {
    expect(findings([page({ body: '<svg viewBox="0 0 1 1" role="img"><title>Ticket</title></svg>' })])).toEqual([]);
  });

  it('blocks a title shared by two pages', () => {
    const found = findings([page({ path: '/teams/a/', title: 'Same' }), page({ path: '/teams/b/', title: 'Same' })]);
    expect(found.map((f) => [f.check, f.where, f.message.slice(0, 20)])).toEqual([
      ['title', '/teams/a/', 'shares its <title> "'],
      ['title', '/teams/b/', 'shares its <title> "'],
    ]);
  });

  it('blocks an h1 shared by two pages with different titles', () => {
    const found = findings([page({ path: '/teams/a/', h1: 'Same' }), page({ path: '/teams/b/', h1: 'Same' })]);
    expect(found.map((f) => f.message)).toEqual(['shares its <h1> "Same" with /teams/b/', 'shares its <h1> "Same" with /teams/a/']);
  });
});

describe('canonical and robots', () => {
  it('needs one canonical link pointing at the page itself', () => {
    expect(checks(findings([page({ canonical: null })]))).toEqual(['canonical']);
    expect(checks(findings([page({ canonical: 'https://billett.app/' })]))).toEqual(['canonical']);
    expect(checks(findings([page({ head: `<link rel="canonical" href="${SITE.origin}/teams/example/" / >` })]))).toEqual(['canonical']);
  });

  it('needs one robots meta: index,follow or noindex,follow', () => {
    expect(findings([page({ robots: 'index, follow' })])).toEqual([]);
    expect(checks(findings([page({ robots: null })]))).toEqual(['robots']);
    expect(checks(findings([page({ robots: 'noindex,nofollow' })]))).toEqual(['robots']);
  });
});

describe('structured data', () => {
  const ld = (json: string) => `<script type="application/ld+json">${json}</script>`;

  it('blocks structured data that does not parse or lacks a schema.org context and type', () => {
    expect(checks(findings([page({ head: ld('{"@context": "https://schema.org",}') })]))).toEqual(['schema']);
    expect(checks(findings([page({ head: ld('{"@type": "SportsTeam"}') })]))).toEqual(['schema']);
  });

  it('allows a well-formed block, with an @type or an @graph', () => {
    expect(findings([page({ head: ld('{"@context": "https://schema.org", "@type": "SportsTeam", "name": "Example", "url": "https://billett.app/teams/example/"}') })])).toEqual([]);
    expect(findings([page({ head: ld('{"@context": "https://schema.org", "@graph": [{"@type": "WebPage", "name": "Example"}]}') })])).toEqual([]);
  });

  it('blocks a marketplace name hidden in JSON escapes', () => {
    expect(checks(findings([page({ head: ld('{"@context": "https://schema.org", "@type": "Thing", "name": "St\\u0075bHub"}') })]))).toEqual(['marketplace']);
  });
});

describe('markup that hides text from the checks', () => {
  it('blocks inline styles and scripts, srcdoc, shadow roots and a bare "<" on generated pages', () => {
    for (const html of ['<style>.lede::after{content:"From $140"}</style>', '<script>document.title = "x"</script>', '<iframe srcdoc="&lt;p&gt;From&lt;/p&gt;"></iframe>', '<div><template shadowrootmode="open"><p>Seats</p></template></div>', '<p>Seats under <$40 tonight</p>']) {
      expect(checks(findings([page({ body: html })])), html).toContain('markup');
    }
  });

  it('reads text a browser shows despite odd comments', () => {
    expect(checks(findings([page({ body: '<!-->Seats from $140<!-- end -->' })]))).toContain('price');
    expect(checks(findings([page({ body: '<!-- a --!>Seats from $140 <!-- b -->' })]))).toContain('price');
  });

  it('blocks CSS that writes digits, prices or attributes as text, and allows plain marks', () => {
    const css = (rule: string) => findings([page()], { extra: { '/assets/site.css': rule } });
    expect(checks(css('.lede::after { content: " From $140"; }'))).toEqual(['markup']);
    expect(checks(css('[data-price]::after { content: attr(data-price); }'))).toEqual(['markup']);
    expect(css('.crumbs li + li::before { content: "›"; justify-content: space-between; }')).toEqual([]);
    expect(css('.x::before { content: "\\203A"; }')).toEqual([]);
    expect(checks(css('.x { background: url(/media/missing.png); }'))).toEqual(['link']);
  });
});

describe('sitemaps', () => {
  const urlset = (...locs: string[]) => `<?xml version="1.0"?><urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`;

  it('allows indexed pages', () => {
    expect(findings([page({ robots: 'index,follow' })], { extra: { '/sitemap.xml': urlset(`${SITE.origin}/`, `${SITE.origin}/teams/example/`) } })).toEqual([]);
  });

  it('blocks a noindex page, a missing page, a repeat and an outside address', () => {
    const found = findings([page()], { extra: { '/sitemap.xml': urlset(`${SITE.origin}/teams/example/`, `${SITE.origin}/teams/gone/`, `${SITE.origin}/`, `${SITE.origin}/`, 'https://example.com/') } });
    expect(found.map((f) => f.message)).toEqual([
      'https://billett.app/teams/example/: is noindex, so it must not be in a sitemap',
      'https://billett.app/teams/gone/: no such page',
      'https://billett.app/: listed twice',
      'https://example.com/: must start with https://billett.app/',
    ]);
  });

  it('checks every sitemap file, CDATA included, and follows a sitemap index', () => {
    const noindex = `<urlset><url><loc><![CDATA[${SITE.origin}/teams/example/]]></loc></url></urlset>`;
    expect(checks(findings([page()], { extra: { '/sitemap-teams.xml': noindex } }))).toEqual(['sitemap']);
    const index = `<sitemapindex><sitemap><loc>${SITE.origin}/sitemap-teams.xml</loc></sitemap></sitemapindex>`;
    expect(findings([page({ robots: 'index,follow' })], { extra: { '/sitemap.xml': index, '/sitemap-teams.xml': urlset(`${SITE.origin}/teams/example/`) } })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/sitemap.xml': `<sitemapindex><sitemap><loc>${SITE.origin}/sitemap-gone.xml</loc></sitemap></sitemapindex>` } }))).toEqual(['sitemap']);
  });

  it('checks the sitemaps robots.txt names', () => {
    expect(findings([page()], { extra: { '/robots.txt': `Sitemap: ${SITE.origin}/sitemap.xml`, '/sitemap.xml': urlset(`${SITE.origin}/`) } })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/robots.txt': `Sitemap: ${SITE.origin}/sitemap-gone.xml` } }))).toEqual(['sitemap']);
  });
});

describe('event pages', () => {
  const ld = '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "SportsEvent", "name": "Example game"}</script>';

  it('must be noindex without permitted price data, however they are recognised', () => {
    expect(checks(findings([page({ path: '/x/', robots: 'index,follow', type: 'event' })]))).toEqual(['event']);
    expect(checks(findings([page({ path: '/events/x/', robots: 'index,follow', type: 'unknown' })]))).toEqual(['event']);
    expect(checks(findings([page({ path: '/x/', robots: 'index,follow', head: ld })]))).toEqual(['event']);
    expect(checks(findings([page({ path: '/x/', robots: 'index,follow', type: 'event_page' })]))).toEqual(['event']);
    expect(findings([page({ path: '/events/x/', robots: 'noindex,follow', type: 'unknown' })])).toEqual([]);
  });

  it('may be indexed with a permitted snapshot', () => {
    const body = '<p>Lately <span data-snapshot="s1">$140</span>.</p>';
    expect(findings([page({ path: '/events/x/', robots: 'index,follow', body })], { ctx: { permittedSnapshots: ['s1'] } })).toEqual([]);
  });
});

describe('the call to action', () => {
  it('needs the waitlist form, its phone field and button, and its script while cta is "waitlist"', () => {
    expect(checks(findings([page({ form: '<p>Join us</p>' })]))).toEqual(['cta']);
    expect(checks(findings([page({ form: FORM.replace(SITE.waitlistUrl, 'https://app.billett.app/other') })]))).toEqual(['cta']);
    expect(checks(findings([page({ form: FORM.replace('type="tel"', 'type="text"') })]))).toEqual(['cta']);
    expect(checks(findings([page({ form: FORM.replace('type="submit"', 'type="button"') })]))).toEqual(['cta']);
    const outside = `<input type="tel"><button type="submit">Send</button><form data-waitlist data-endpoint="${SITE.waitlistUrl}"></form>`;
    expect(checks(findings([page({ form: outside })]))).toEqual(['cta']);
    const noScript = page();
    noScript.html = noScript.html.replace('<script src="/assets/waitlist.js" defer></script>', '');
    expect(checks(findings([noScript]))).toEqual(['cta']);
  });

  it('allows no other form or form action', () => {
    expect(checks(findings([page({ body: '<form action="/teams/example/"><button type="submit">Go</button></form>' })]))).toEqual(['cta']);
    expect(checks(findings([page({ body: '<button formaction="/teams/example/">Go</button>' })]))).toEqual(['cta']);
  });

  it('needs a Text Billett link while cta is "text"', () => {
    expect(checks(findings([page()], { ctx: { cta: 'text' } }))).toEqual(['cta']);
    const body = '<a href="sms:+12255448890?&body=Hi%20Billett">Text Billett</a>';
    expect(findings([page({ body })], { ctx: { cta: 'text' } })).toEqual([]);
  });
});

describe('the HTML readers', () => {
  it('read start tags as HTML does', () => {
    const [tag] = startTags('<A HREF=/x Title="a > b" title="second" data-x/>');
    expect(tag?.name).toBe('a');
    expect(tag?.attrs).toEqual({ href: '/x', title: 'a > b', 'data-x': '' });
    expect(startTags('<img alt="a"title="b">')[0]?.attrs).toEqual({ alt: 'a', title: 'b' });
    expect(startTags('<link rel="canonical" href="/x" / >')[0]?.attrs.href).toBe('/x');
    expect(startTags('a < b and 3<4').length).toBe(0);
  });

  it('match nested and void elements', () => {
    const doc = '<div id="a"><div id="b">x</div></div><br><p>y</p>';
    const [outer, inner] = elementRanges(doc, (t) => t.name === 'div');
    expect(doc.slice(...(outer as [number, number]))).toBe('<div id="a"><div id="b">x</div></div>');
    expect(doc.slice(...(inner as [number, number]))).toBe('<div id="b">x</div>');
    expect(elementRanges(doc, (t) => t.name === 'br')).toEqual([[37, 41]]);
  });

  it('blank comments and code in one pass, keeping offsets', () => {
    const doc = '<p>a</p><script src="/x.js">var y = "<!--"</script><p>b</p><!-- c --><style>p{}</style>';
    const clean = withoutCode(doc);
    expect(clean).toHaveLength(doc.length);
    expect(clean).toContain('<script src="/x.js">');
    expect(clean).not.toContain('var y');
    expect(visibleText(doc)).toBe('a b');
  });

  it('render inline tags without a space and block tags with one; keep a literal "<"', () => {
    expect(visibleText('<p>$<span>140</span></p><p>next</p>')).toBe('$140 next');
    expect(visibleText('<p>Only < 10 seats</p>')).toBe('Only < 10 seats');
  });

  it('decode entities as browsers do, and a little more', () => {
    expect(decodeEntities('&#72ub &#x48;i &amp; &Period; &copy;')).toBe('Hub Hi & . ©');
  });

  it('read the attributes a reader or another site sees, but not technical or link values', () => {
    const doc = '<img alt="Alt"><a title="Title" aria-label="Label"></a><meta property="og:description" content="OG"><meta name="viewport" content="width=1"><meta property="og:url" content="https://billett.app/"><span itemprop="name" content="Item"></span>';
    expect(readableAttributes(doc)).toEqual(['Alt', 'Title', 'Label', 'OG', 'Item']);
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

  it("holds a real build's pages to the budget", () => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: foundation(), data: loadData(root), year: 2026 });
    const pages = result.pages.map((p) => ({ path: p.path, indexed: p.robots === 'index,follow' }));
    const ledger = updateLedger({ pages: [] }, pages, today);
    const indexed = pages.filter((p) => p.indexed).length;
    expect(ledgerProblems(ledger, pages, { pages: pages.length, indexed }, today)).toEqual([]);
    expect(ledgerProblems(ledger, pages, { pages: pages.length - 1, indexed }, today)).toEqual([`${pages.length} pages added in the last 7 days; the weekly budget is ${pages.length - 1} (pages_per_week_max)`]);
  });

  it('blocks pages missing from the ledger and indexed pages without a date', () => {
    const problems = ledgerProblems({ pages: [entry('/a/', '2026-12-01')] }, [{ path: '/a/', indexed: true }, { path: '/b/', indexed: false }], budgets, today);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('/b/');
    expect(problems[1]).toContain('/a/');
  });

  it('blocks bad entries, naming each by its place in the list', () => {
    const ledger: Ledger = { pages: [entry('/a/', '2026-13-01'), entry('/b/', '2026-12-09'), entry('/c/', '2026-12-01'), entry('/c/', '2026-12-01'), entry('/d/', '2026-12-03', '2026-12-02'), entry('e', '2026-12-01')] };
    expect(ledgerProblems(ledger, [], { pages: 10, indexed: 10 }, today).map((p) => p.replace('seo/data/published.json: ', ''))).toEqual([
      'pages[0] (/a/): added must be a date, YYYY-MM-DD, not after today',
      'pages[1] (/b/): added must be a date, YYYY-MM-DD, not after today',
      'pages[3] (/c/): listed twice',
      'pages[4] (/d/): indexed must be null or a date, YYYY-MM-DD, from added to today',
      'pages[5] (e): path must start with "/"',
    ]);
  });

  it('reads a broken ledger as problems, not a crash', () => {
    expect(parseLedger('{').problems[0]).toContain('not valid JSON');
    expect(parseLedger('{"pages": {}}').problems).toEqual(['seo/data/published.json: "pages" must be a list']);
    const parsed = parseLedger('{"pages": [null, "/a/", {"path": "/b/", "added": "2026-12-05", "indexed": null}]}');
    expect(parsed.problems).toHaveLength(2);
    expect(parsed.ledger.pages).toEqual([entry('/b/', '2026-12-05')]);
    expect(updateLedger(parsed.ledger, [{ path: '/c/', indexed: false }], today).pages).toHaveLength(2);
  });

  describe("against main's ledger", () => {
    const base: Ledger = { pages: [entry('/old/', '2026-11-01', '2026-11-02'), entry('/quiet/', '2026-11-01')] };

    it('passes fresh new entries and unchanged old ones', () => {
      const ledger: Ledger = { pages: [...base.pages, entry('/new/', '2026-12-04'), entry('/now/', '2026-12-05', '2026-12-05')] };
      expect(ledgerProblems(ledger, [], { pages: 10, indexed: 10 }, today, base)).toEqual([]);
    });

    it('blocks a new entry dated more than a day ago, so it cannot dodge the weekly count', () => {
      for (const added of ['2026-11-20', '2020-01-01']) {
        const problems = ledgerProblems({ pages: [...base.pages, entry('/new/', added)] }, [], { pages: 10, indexed: 10 }, today, base);
        expect(problems, added).toEqual([`seo/data/published.json: pages[2] (/new/): new since main, so added must be today or yesterday, not ${added}: run npm run ledger`]);
      }
    });

    it("blocks changing or removing main's entries, and backdating a new index date", () => {
      const ledger: Ledger = { pages: [entry('/old/', '2026-10-01', '2026-11-02'), entry('/quiet/', '2026-11-01', '2026-11-03')] };
      const problems = ledgerProblems(ledger, [], { pages: 10, indexed: 10 }, today, base);
      expect(problems.map((p) => p.replace('seo/data/published.json: ', ''))).toEqual([
        'pages[0] (/old/): added was 2026-11-01 on main and may not change',
        'pages[1] (/quiet/): newly indexed since main, so indexed must be today or yesterday, not 2026-11-03: run npm run ledger',
      ]);
      expect(ledgerProblems({ pages: [base.pages[0] as never] }, [], { pages: 10, indexed: 10 }, today, base)).toEqual(['seo/data/published.json: /quiet/ is on main\'s ledger and may not be removed']);
    });

    it('npm run ledger dates new and newly indexed pages today, and keeps main dates', () => {
      const stale: Ledger = { pages: [...base.pages, entry('/new/', '2026-11-20')] };
      const after = updateLedger(stale, [{ path: '/old/', indexed: true }, { path: '/quiet/', indexed: true }, { path: '/new/', indexed: false }], today, base);
      expect(after.pages).toEqual([entry('/old/', '2026-11-01', '2026-11-02'), entry('/quiet/', '2026-11-01', today), entry('/new/', today)]);
      expect(ledgerProblems(after, [], { pages: 10, indexed: 10 }, today, base)).toEqual([]);
    });
  });
});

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

  it('report an unlisted foundation build as budget findings', () => {
    const run = validateBuild(root, foundation(), data, { label: 'ledger', ledger: true, today: '2026-12-05', year: 2026 });
    expect(checks(run.findings)).toEqual(['budget']);
    expect(run.findings[0]?.message).toContain('page(s) not in seo/data/published.json');
  });

  it('read every built page and type it from the build', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: foundation(), data, year: 2026 });
    const read = readSite(dir, result.pages);
    expect(read.pages.find((p) => p.path === '/')?.type).toBe('landing');
    expect(read.pages.filter((p) => p.type === 'team_hub').length).toBe(result.pages.filter((p) => p.type === 'team_hub').length);
    expect(read.pages.some((p) => p.type === 'unknown')).toBe(false);
    expect([...read.files].filter((f) => !read.textFiles.has(f)).every((f) => /\.(png|webp|mp4|webm)$/.test(f))).toBe(true);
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
    expect(result.stdout).not.toMatch(/FAIL (price|placeholder|link|title|canonical|robots|schema|sitemap|event|cta|markup|file|budget)/);
  });

  it('are blocked for the same two problems in any year', () => {
    const run2031 = validateBuild(root, foundation(), loadData(root), { label: '2031', ledger: false, today: '2031-03-01', year: 2031, testPages: true });
    expect(run2031.findings.map((f) => [f.check, f.where])).toEqual([
      ['marketplace', '/teams/test-marketplace-name/index.html'],
      ['number', '/teams/test-untraced-number/'],
    ]);
  });

  it('stay out of the published site', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: foundation(), data: loadData(root), year: 2026 });
    expect([...readSite(dir).files].some((f) => f.includes('test-'))).toBe(false);
  });

  it("report main's ledger as a finding when it cannot be read, rather than crash", () => {
    const result = run('--base', 'no-such-ref');
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("main's ledger could not be read at no-such-ref");
  });
});
