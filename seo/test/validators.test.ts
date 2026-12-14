import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { build } from '../build.ts';
import { loadData } from '../data.ts';
import { loadConfig, repoRoot, type SiteConfig } from '../gates.ts';
import { ASSET_FILES, SITE } from '../site.ts';
import { ledgerAt, readSite, tracedStrings, validateBuild } from '../validators/cli.ts';
import { contentModelOf, PAGE_CONTENT_MODEL, PAGE_LAYOUT } from '../validators/content-model.ts';
import { decodeEntities, elementRanges, readableAttributes, startTags, unclosedTag, unreadReferences, visibleText, withoutCode } from '../validators/html.ts';
import { ASSET_SHA256, bannedHost, type CheckId, cssDeclarationKeys, type Finding, LANDING_DEMO_PRICES, LEGAL_DECLARATIONS, LEGAL_OUTBOUND_HOSTS, LEGAL_PAGE_SHA256, LEGAL_PAGES, LEGAL_PRICES, LEGAL_STYLE_PROPERTIES, LINK_CLASSES, marketplaceFindings, PAGE_PICTURES, PAGE_SVG_SHA256, pageSvgs, PREVIEW_PICTURES, pictureSha256Of, ROW_CLASSES, SCHEMA_PICTURES, type Site, type SitePage, svgPinHash, TOP_BAR_ROW, validateSite, type ValidationContext } from '../validators/index.ts';
import { baseOf, inLastWeek, LEDGER_FILE, landedFrom, type Ledger, ledgerProblems, parseLedger, updateLedger } from '../validators/ledger.ts';

const root = repoRoot();
/** A clone cut short (git clone --depth): tests that read this repository's history need all of it. */
const shallowClone = execFileSync('git', ['rev-parse', '--is-shallow-repository'], { cwd: root, encoding: 'utf8' }).trim() === 'true';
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
  textFiles.set('/assets/waitlist.js', '// waitlist');
  for (const [file, text] of Object.entries(extra)) textFiles.set(file, text);
  // Each file's bytes, as readSite hashes them: a binary file's stand-in bytes are its path.
  const fileSha256 = new Map([...[...textFiles].map(([file, text]) => [file, sha256(text)] as const), ...binary.map((file) => [file, sha256(`binary ${file}`)] as const)]);
  return { pages: all, textFiles, files: new Set([...textFiles.keys(), ...binary]), fileSha256 };
}

/** The sha256 of a page's text, as LEGAL_PAGE_SHA256 pins it. */
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** Every picture file the lists allow, by path. */
const LISTED_PICTURES = [...Object.keys(PAGE_PICTURES), ...Object.keys(PREVIEW_PICTURES), ...Object.keys(SCHEMA_PICTURES)];

/**
 * Legal test pages, style sheets, scripts, SVG pictures and the listed picture files are pinned as
 * given, and so is the markup of the generated test pages, unless a test sets its own
 * (ctx.legalSha256, ctx.assetSha256, ctx.pageSvgSha256, ctx.pictureSha256, ctx.contentModel).
 */
function findings(pages: SitePage[], opts: { extra?: Record<string, string>; binary?: string[]; ctx?: Partial<ValidationContext>; landing?: SitePage } = {}): Finding[] {
  const s = site(pages, opts.extra, opts.binary);
  if (opts.landing) {
    s.pages[0] = opts.landing;
    s.textFiles.set('/index.html', opts.landing.html);
  }
  const legalSha256 = Object.fromEntries(pages.filter((p) => p.type === 'legal').map((p) => [p.path, sha256(p.html)]));
  // The test site's style sheets and scripts are pinned as given too (the real pins: ASSET_SHA256).
  const assetSha256 = Object.fromEntries([...s.textFiles].filter(([file]) => /\.(?:css|m?js)$/i.test(file)).map(([file, text]) => [file, sha256(text)]));
  // And the SVG pictures its generated pages draw (the real pins: PAGE_SVG_SHA256).
  const pageSvgSha256 = Object.fromEntries(pages.filter((p) => p.type !== 'legal').flatMap((p) => pageSvgs(p.html)).map(({ sha256: hash }) => [hash, 'a test picture']));
  // And the markup its generated pages hold (the real content model: PAGE_CONTENT_MODEL).
  const contentModel = contentModelOf(pages.filter((p) => p.type !== 'legal').map((p) => p.html));
  // And the listed picture files it publishes (the real pins: PAGE_PICTURES and the like).
  const pictureSha256 = Object.fromEntries(LISTED_PICTURES.filter((file) => s.files.has(file)).map((file) => [file, pictureSha256Of(file, s)]));
  return validateSite(s, { ...ctx, legalSha256, assetSha256, pageSvgSha256, pictureSha256, contentModel, ...opts.ctx });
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
    for (const body of ['<a href="https://bit.ly/3xYzAbc">Get tickets</a>', '<a href="https://www.nba.com/warriors/tickets">Buy tickets</a>', '<a href="//example.com/x">x</a>']) {
      expect(checks(findings([page({ body })])), body).toEqual(['link']);
    }
    // A picture is also one no check reads (PAGE_PICTURES).
    expect(checks(findings([page({ body: '<img src="https://cdn.example.com/a.png" alt="">' })]))).toEqual(['link', 'markup']);
    expect(checks(findings([page({ head: '<meta http-equiv="refresh" content="0; url=https://bit.ly/x">' })]))).toEqual(['link']);
    expect(checks(findings([page({ head: '<script type="application/ld+json">{"@context": "https://schema.org", "@type": "SportsTeam", "name": "Example", "sameAs": "https://example.com/team"}</script>' })]))).toEqual(['link']);
  });

  it('blocks non-web links on a generated page, but not mail, phone, text or inline pictures', () => {
    expect(checks(findings([page({ body: '<a href="javascript:void(0)">x</a>' })]))).toEqual(['link']);
    expect(findings([page({ body: '<a href="mailto:a@b.c">m</a><a href="tel:+14155550100">t</a><img src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E" alt="">' })])).toEqual([]);
    // A text or phone link to Billett's line is web-safe, but not while the call to action is the waitlist.
    expect(checks(findings([page({ body: '<a href="sms:+12255448890">s</a>' })]))).toEqual(['cta']);
    expect(checks(findings([page({ body: '<a href="tel:+12255448890">t</a>' })]))).toEqual(['cta']);
    expect(checks(findings([page({ body: '<a href="tel:225-544-8890">t</a>' })]))).toEqual(['cta']);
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
    expect(checks(findings([page({ body: '<span itemprop="price">140</span>' })]))).toEqual(['markup', 'number', 'price']);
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

describe('the legal pages', () => {
  /** A legal page that passes every check; each test changes one thing. */
  const legal = (opts: { path?: string; body?: string; head?: string; style?: string; canonical?: string | null } = {}): SitePage => {
    const p = opts.path ?? '/terms/';
    const canonical = opts.canonical === undefined ? `${SITE.origin}${p}` : opts.canonical;
    return {
      path: p,
      type: 'legal',
      html: `<!DOCTYPE html>
<html lang="en"><head>
<meta charset="utf-8">
<title>Terms ${p}</title>
${canonical === null ? '' : `<link rel="canonical" href="${canonical}">`}
<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect x='8' y='24' width='84' height='52' rx='8' fill='%230071e3'/></svg>">
<style>${opts.style ?? ':root { --blue:#0071e3; } main { max-width: 42em; } table { width:100%; }'}</style>
${opts.head ?? ''}
</head><body>
<header class="top"><a href="/">Billett</a></header>
<main>
<h1>Terms ${p}</h1>
<p class="updated">Last updated December 6, 2026</p>
<h2>1. Who can use Billett</h2>
<p>You must be 18 or older. Cancel within 15 days; we answer within 10 business days (see §3).</p>
<p>Your first order is limited to $750. Orders over $2,000 (or over $4,000 in a week) need an extra confirmation. The fee is 2.9% of the total plus $0.30. A teaser says "from about $113 each all-in". Liability is capped at $100.</p>
<p>Google user data follows the <a href="https://developers.google.com/terms/api-services-user-data-policy">Google API Services User Data Policy</a>.</p>
${opts.body ?? ''}
<p data-contact><a href="mailto:billett.tickets@gmail.com">billett.tickets@gmail.com</a> · Text: +1 (225) 544-8890</p>
</main>
</body></html>`,
    };
  };
  /**
   * A style's findings but the one for declarations the merged sheets do not write (LEGAL_DECLARATIONS):
   * how the property and value checks read a style that pin does not list.
   */
  const valueFindings = (style: string) => findings([legal({ style })]).filter((f) => !f.message.includes('LEGAL_DECLARATIONS'));

  it('hold their tags to the tree a browser builds: no dropped tag, and nothing a table moves', () => {
    for (const body of ['<p>Orders up to $750<td>,000 need a call.</p>', '<p>Orders up to $750<td>k need a call.</p>', '<p>Text us at (225) 544-88<td>90.</p>', '<p>IN<td>SERT ADDRESS</p>', '<div>Orders up to $750<table><tr><td>*</td></tr>,000 need a call.</table></div>', '<div>Bought on Stub<table><tr><td>*</td></tr>Hub</table></div>']) {
      expect(checks(findings([legal({ body })])), body).toContain('markup');
    }
    const noDoctype = legal();
    noDoctype.html = noDoctype.html.replace('<!DOCTYPE html>', '');
    expect(checks(findings([noDoctype]))).toEqual(['markup']);
  });

  it('read colours and sizes set through custom properties, and every length in a font', () => {
    for (const style of [':root { --clear: transparent; } p { color: var(--clear); }', ':root { --a: var(--b); --b: #0000; } p { color: var(--a); }', 'p { color: var(--none, transparent); }', 'p { color: rgb(0 0 0 / 0); }', 'p { color: hsl(0 0% 0% / 10%); }', 'p { color: #0000; }', 'p { color: #00000010; }', 'p { font: 400 1px serif; }', 'p { font-size: calc(1px); }', 'a:hover { color: transparent; }', 'p { letter-spacing: -1em; }', 'p { margin-left: -9999px; }', 'col { display: table-column; }', 'ol { counter-reset: list-item 749; }', 'p { -webkit-text-security: disc; }', 'li { list-style-type: "$5 "; }', 'p { contain: strict; }', 'p { zoom: 0.01; }', 'div { flex-wrap: wrap-reverse; }']) {
      expect(checks(findings([legal({ style })])), style).toContain('markup');
    }
    // The legal pages' own style: colours through custom properties, a font shorthand, small negative letter spacing.
    expect(findings([legal({ style: ':root { --ink:#1d1d1f; --line:rgba(0,0,0,.08); } body { margin:0; color:var(--ink); font: 17px/1.55 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif; } h1 { letter-spacing:-.02em; margin:.2em 0 .3em; } th, td { border-bottom:1px solid var(--line); vertical-align:top; } footer div { display:flex; gap:1.2em; flex-wrap:wrap; }' })])).toEqual([]);
    expect(valueFindings('body { font: 17px/1.55 -apple-system, sans-serif; }')).toEqual([]);
  });

  it('set only the properties the merged legal sheets use: a prefixed or any other property is a finding', () => {
    // Each of these hides, moves, reorders or turns text in a browser, under a name a list of banned properties can miss.
    for (const style of [
      'footer div { -webkit-flex-direction: row-reverse; }', 'h2 { -webkit-filter: opacity(0); }', '.updated { -webkit-transform: scale(0); }',
      'main > p:first-of-type { -webkit-clip-path: inset(50%); }', 'footer a { -webkit-order: -1; }', 'h1 { -webkit-writing-mode: vertical-rl; }',
      '.updated { offset-path: path("M0 0 H-5000"); offset-distance: 100%; }', '.updated { offset: path("M0 0 H-5000") 100%; }',
      'h1 { -webkit-mask-box-image: linear-gradient(transparent, transparent); }', 'h1 { mask-border: linear-gradient(transparent, transparent); }',
      'p { -webkit-box-reflect: below; }', 'p { -moz-transform: scale(0); }', 'p { -ms-filter: "alpha(opacity=0)"; }', 'p { margin-left: -9999px; }',
      'p { text-shadow: 0 0 0 #fff; }', 'p { -webkit-text-stroke: 9px #fff; }', 'p { background-clip: text; }', 'p { font-family: Webdings; }',
      'p { font-variant: small-caps; }', 'p { visibility: hidden; }', 'p { content-visibility: hidden; }', 'p { FILTER: opacity(0); }',
    ]) {
      const found = findings([legal({ style })]);
      expect(checks(found), style).toEqual(['markup']);
      expect(found.some((f) => f.message.includes('LEGAL_STYLE_PROPERTIES')), style).toBe(true);
    }
    // A custom property is read where it is used, not where it is set; its declaration is held by LEGAL_DECLARATIONS.
    expect(valueFindings(':root { --anything: scale(0); --x-y: 0; }')).toEqual([]);
    // The list is exactly what the merged sheets set: a property goes in or out with them.
    const used = new Set<string>();
    for (const p of LEGAL_PAGES) {
      const css = /<style>([\s\S]*?)<\/style>/.exec(readFileSync(path.join(root, p.slice(1), 'index.html'), 'utf8'))?.[1] ?? '';
      for (const m of css.matchAll(/(?:^|[{;])\s*([-\w]+)\s*:\s*[^;{}]*(?=[;}])/g)) if (!(m[1] ?? '').startsWith('--')) used.add((m[1] ?? '').toLowerCase());
    }
    expect([...LEGAL_STYLE_PROPERTIES].sort()).toEqual([...used].sort());
  });

  it('write only the declarations the merged sheets write, each in its own rule: a value on another selector can hide, join or cover text', () => {
    const sheet = (p: string) => /<style>([\s\S]*?)<\/style>/.exec(readFileSync(path.join(root, p.slice(1), 'index.html'), 'utf8'))?.[1] ?? '';
    // The list is exactly what the merged sheets write, and each sheet passes as it is.
    for (const p of LEGAL_PAGES) {
      const { keys, problem } = cssDeclarationKeys(sheet(p));
      expect(problem, p).toBeNull();
      expect(keys.filter((k) => !k.listed), p).toEqual([]);
      expect([...new Set(keys.map((k) => k.key))].sort(), p).toEqual([...LEGAL_DECLARATIONS].sort());
      expect(findings([legal({ style: sheet(p) })]), p).toEqual([]);
    }
    // Spaces, line breaks and comments between the words do not count.
    expect(findings([legal({ style: 'footer   div{display:flex}\n.top\ta {\n  display : inline-block ;\n} /* a note */ p, li { color:  var(--ink) }' })])).toEqual([]);
    // Words a browser joins or parts other than the checks read them: an element made inline, contents or block.
    const join = '<div>Billett, TO<div class="j">DO</div>, Danville, California</div><div>Orders up to $100<div class="c">000</div> need no review.</div>';
    for (const [style, body] of [
      ['.j { display: inline; } .c { display: contents; }', join],
      ['.j, .c { display: inline-block; }', join],
      ['div { display: inline-flex; }', join],
      ['.b { display: block; }', '<p>Tip-off TBD<span class="b">s are listed below.</span></p>'],
      ['.top a { display: inline; }', ''], ['footer div { display: grid; }', ''], ['p { display: flex; }', ''],
    ] as const) {
      const found = findings([legal({ style, body })]);
      expect(checks(found), style).toEqual(['markup']);
      expect(found.find((f) => f.message.includes('LEGAL_DECLARATIONS'))?.message, style).toContain(`${style.slice(0, style.indexOf('{'))}{ display:`);
    }
    // A value of a property the sheets use that hides or covers text, or another font, colour or rule around it.
    for (const style of [
      'main p a { padding: 400px 0; background: #fff; }', 'main p a { border-top: 400px solid #fff; }', '.top { border-bottom: 400px solid var(--line); }',
      'main p a { text-decoration: overline 300px #fff; }', '.top a { text-decoration: underline 300px; }', 'p, li { color: #fff; }', 'h2 { color: #fefefe; }',
      'a { color: var(--line); }', 'body { font: 17px Webdings; }', 'body { font: 17px/1.55 Webdings, sans-serif; }', ':root { --ink: #fff; }', '.updated { --muted: #fff; }',
      'body { background: #fff; color: #fff; }', 'a { color: var(--blue) !important; }', 'p, li, h2 { color: var(--ink); }', '.top a, p { padding: 14px 22px; }',
      '@media (min-width: 1px) { .top a { display: inline; } }', '@media print { p, li { color: var(--ink); } }', '@layer x { a { color: var(--blue); } }',
      'main { padding: 2em 1.3em 4em; p { color: #fff; } }', 'main { p, li { color: var(--ink); } padding: 400px 0; background: #fff; }',
      '@supports (font: -apple-system-body) and (-webkit-touch-callout: none) { html { font: -apple-system-body; } .top a { display: inline; } }',
      // Text outside a rule, a stray "}" and a ";" at the top are part of the next rule's selector, as CSS reads them.
      'color: #fff; .top a { display: inline-block; }', '} .top a { display: inline-block; }', '.top a { display: inline-block; } display: inline',
      // Brackets CSS reads otherwise: a "{", "}" or ";" in them stops the reading.
      'p, li { color: var(--ink; } h2 { display: none; }', 'p, li { color: var(--ink, [}); }',
    ]) {
      const found = findings([legal({ style })]);
      expect(checks(found), style).toEqual(['markup']);
      expect(found.some((f) => /LEGAL_DECLARATIONS|inside brackets/.test(f.message)), style).toBe(true);
    }
  });

  it('read their comments as CSS does: a "/*" inside a string starts none', () => {
    const between = (rule: string) => [
      `p { font: 17px/1.55 "/*", sans-serif; } ${rule} footer { font: 17px/1.55 "*/", sans-serif; }`,
      `p { font-family: "a\\"/*"; } ${rule} p { font-family: "*/"; }`,
      `p { font-family: 'a\\\n/*'; } ${rule} p { font-family: '*/'; }`,
    ];
    for (const style of between('h2 { -webkit-transform: scale(0); }')) {
      expect(findings([legal({ style })]).some((f) => f.message.includes('sets -webkit-transform, a property')), style).toBe(true);
    }
    for (const style of between('h2 { display: none; }')) {
      expect(findings([legal({ style })]).some((f) => f.message.includes('(display: none)')), style).toBe(true);
    }
    for (const style of between('h2::before { content: "Section 4"; }')) {
      expect(findings([legal({ style })]).some((f) => f.message.includes('writes text the page checks never read')), style).toBe(true);
    }
    // An element a rule there draws smaller, inside another the sheets draw smaller.
    for (const style of between('.x { font-size: .9em; }')) {
      const found = findings([legal({ style: `.updated { font-size: .9em; } ${style}`, body: '<p class="updated">Updated <span class="x">x</span></p>' })]);
      expect(found.some((f) => f.message.includes('both draw their text smaller')), style).toBe(true);
    }
    // A comment, and a "/*" escaped or in a string, are read as CSS reads them.
    expect(findings([legal({ style: 'p, li { color: var(--ink); } /* .top a { display: inline; } */ a { color: var(--blue); }' })])).toEqual([]);
    expect(checks(findings([legal({ style: 'p, li { color: var(--ink); } \\/* .top a { display: inline; } */' })]))).toEqual(['markup']);
  });

  it('read thousands of declarations, rules, strings and brackets in their style quickly', () => {
    for (const style of [
      '.x { color: #fff; }\n'.repeat(20000),
      `${'p '.repeat(20000)} { ${'color: #fff;'.repeat(20000)} }`,
      `${'a{'.repeat(20000)}${'color:#fff;'.repeat(20000)}`,
      `@media x { ${'p { color: #fff; } '.repeat(20000)} }`,
      '"/*'.repeat(20000),
      `p { color: ${'('.repeat(20000)} }`,
    ]) {
      const t = Date.now();
      expect(checks(findings([legal({ style })])), style.slice(0, 40)).toEqual(['markup']);
      expect(Date.now() - t, style.slice(0, 40)).toBeLessThan(2000);
    }
  });

  it('read a line height as a share of the font size, in any unit and in the font shorthand', () => {
    for (const style of [
      'p { font: 17px/0.1 -apple-system, sans-serif; }', 'p { font: 17px/.55 -apple-system, sans-serif; }', 'p { font: 17px / 0.1 serif; }', 'p { font: italic 600 17px/0 serif; }',
      'p { font: 17px/1px serif; }', 'p { font: 17px/9px serif; }', 'p { font: 17px/50% serif; }', ':root { --lh: 0.1; } p { font: 17px/var(--lh) serif; }',
      'p { font: 17px/1e-1 serif; }', 'p { font: 17px/ serif; }', 'p { font: 17px/1.55/0.1 serif; }', 'p { font: 17px/0.1 serif !important; }',
      'p { line-height: 0.1; }', 'p { line-height: 0.5; }', 'p { line-height: .79; }', 'p { line-height: 50%; }', 'p { line-height: 79%; }', 'p { line-height: 0.5em; }',
      'p { line-height: 0.5lh; }', 'p { line-height: 1ex; }', 'p { line-height: 1ch; }', 'p { line-height: 1cap; }', 'p { line-height: 9px; }', 'p { line-height: 12px; }',
      'p { line-height: 9pt; }', 'p { line-height: 0.7rem; }', 'p { line-height: 2vw; }', 'p { line-height: 1e-1; }', 'p { line-height: 0; }', 'p { line-height: -1; }',
      'p { line-height: 1 2; }', 'p { line-height: calc(1px); }', 'p { line-height: 1foo; }', 'p { line-height: tiny; }', 'p { line-height: 0.1 !important; }',
    ]) {
      expect(checks(findings([legal({ style })])), style).toEqual(['markup']);
    }
    // The merged sheets' line heights.
    for (const style of [
      'body { font: 17px/1.55 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", Helvetica, Arial, sans-serif; }', 'h1 { line-height:1.15; }',
      '@supports (font: -apple-system-body) and (-webkit-touch-callout: none) { html { font: -apple-system-body; } }',
    ]) {
      expect(findings([legal({ style })]), style).toEqual([]);
    }
    // Others a reader can read pass the value check (and are held by LEGAL_DECLARATIONS).
    for (const style of [
      'html { font: -apple-system-body; }', 'p { font: 17px serif; }', 'p { font: 17px/normal serif; }', 'p { font: 17px "A/0.1" serif; }', 'p { line-height: normal; }',
      'p { line-height: 0.8; }', 'p { line-height: 80%; }', 'p { line-height: 1.2em; }', 'p { line-height: 13px; }', 'p { line-height: 24px; }', 'p { line-height: 1.5rem; }',
      'p { line-height: 2ex; }', 'p { line-height: inherit; }', ':root { --lh: 1.4; } p { font: 17px/var(--lh) serif; }', 'p { font: 17px/0.1e1 serif; }',
    ]) {
      expect(valueFindings(style), style).toEqual([]);
    }
  });

  it('read "null" and "undefined" as legal English, and TODO as a slot', () => {
    expect(findings([legal({ body: '<p>A term found invalid is null and void; a term left undefined keeps its plain meaning; a null result is none.</p>' })])).toEqual([]);
    expect(checks(findings([legal({ body: '<p>TODO</p>' })]))).toEqual(['placeholder']);
  });

  it('read a data: picture whatever its parameters', () => {
    const svg = "data:image/svg+xml;a_b=c,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Ctext%3E%53tub%48ub%3C/text%3E%3C/svg%3E";
    // A picture that draws text is markup too (it can hide or reorder each letter).
    expect(checks(findings([page({ body: `<img alt="" src="${svg}">` })]))).toEqual(['marketplace', 'markup']);
    // On a legal page a picture is also an element legal text does not use.
    expect(checks(findings([legal({ body: `<img alt="" src="${svg}">` })]))).toEqual(['marketplace', 'markup']);
  });

  it('read a pinned figure before a comma as that figure, on the landing page too', () => {
    expect(findings([], { landing: { ...LANDING, html: LANDING.html.replace('<h1>', '<p>From $140, all in.</p><h1>') } })).toEqual([]);
  });

  it('pass as merged: their own style sheet, dates and section numbers, the agreed figures, the contact line', () => {
    expect(LEGAL_PAGES).toEqual(['/terms/', '/privacy/', '/refunds/']);
    expect(findings([legal(), legal({ path: '/privacy/' }), legal({ path: '/refunds/' })])).toEqual([]);
  });

  it('name no marketplace', () => {
    const found = findings([legal({ body: '<p>Event data comes from SeatGeek.</p>' })]);
    expect(checks(found)).toEqual(['marketplace']);
  });

  it('show no price but the agreed figures, anywhere in the file', () => {
    expect(LEGAL_PRICES).toEqual(['$750', '$2,000', '$4,000', '$0.30', '$113', '$100']);
    const found = findings([legal({ body: '<p>Your first order is limited to $500.</p>' })]);
    expect(found).toEqual([expect.objectContaining({ check: 'price', where: '/terms/' })]);
    expect(found[0]?.message).toContain('"$500"');
    expect(checks(findings([legal({ body: '<p>A fee of forty dollars.</p>' })]))).toEqual(['price']);
    expect(checks(findings([legal({ body: '<p>A fee of 5 euros.</p>' })]))).toEqual(['price']);
    expect(checks(findings([legal({ head: '<meta name="description" content="Orders from $25">' })]))).toEqual(['price']);
    expect(checks(findings([legal({ style: 'p, li { color: var(--ink); } /* $9 */' })]))).toEqual(['price']);
    // Whole and as written: a pinned figure with a magnitude, or in other money, is another price.
    for (const text of ['Orders up to $750k.', 'Liability up to $100 million.', 'Orders in the $2,000s.', 'A fee of $.99 per ticket.', 'A fee of 50 CAD.', 'A fee of five euros.', 'A fee of 500 yen.', 'A fee of ₱500.', 'It costs a grand.']) {
      expect(checks(findings([legal({ body: `<p>${text}</p>` })])), text).toEqual(['price']);
    }
    expect(findings([legal({ body: '<p>Limited to $750, and we try 3 times.</p>' })])).toEqual([]);
  });

  it('carry no unfilled placeholder', () => {
    const found = findings([legal({ body: '<p>Billett is operated by [LEGAL ENTITY NAME], [MAILING ADDRESS].</p>' })]);
    expect(checks(found)).toEqual(['placeholder']);
    expect(checks(findings([legal({ body: '<p>Approved on TBD.</p>' })]))).toEqual(['placeholder']);
    // A drafting note, however long.
    const note = '<p>These terms are governed by California law. [Dispute-resolution clause: arbitration with a small-claims carve-out, or California courts.]</p>';
    expect(checks(findings([legal({ body: note })]))).toEqual(['placeholder']);
    expect(checks(findings([legal({ body: '<p>[A note that runs\nover two lines]</p>' })]))).toEqual(['placeholder']);
  });

  it('link off billett.app only to the sites allowed for them', () => {
    const found = findings([legal({ body: '<p><a href="https://example.com/policy">Policy</a></p>' })]);
    expect(checks(found)).toEqual(['link']);
    expect(found[0]?.message).toContain('LEGAL_OUTBOUND_HOSTS');
    expect(LEGAL_OUTBOUND_HOSTS).toEqual(['developers.google.com']);
    // Only from a link a reader follows: nothing on the page loads from there.
    expect(checks(findings([legal({ head: '<script src="https://developers.google.com/x.js"></script>' })]))).toEqual(['link', 'markup']);
    expect(checks(findings([legal({ head: '<link rel="stylesheet" href="https://developers.google.com/x.css">' })]))).toEqual(['link', 'markup']);
    expect(checks(findings([legal({ head: '<base href="https://developers.google.com/">' })]))).toEqual(['link', 'markup']);
    expect(checks(findings([legal({ head: '<meta http-equiv="refresh" content="0; url=https://developers.google.com/terms/">' })]))).toEqual(['link']);
    // (A picture in its style sheet is also markup: a legal page shows none.)
    const css = findings([legal({ style: 'body { background: url(https://developers.google.com/x.png); }' })]);
    expect(checks(css)).toEqual(['link', 'markup']);
    expect(css.find((f) => f.check === 'link')?.message).toContain('legal pages link only');
    expect(findings([legal({ body: '<p><a href="ftp://example.com/x">x</a></p>' })])[0]?.message).toContain('legal pages use web links');
    // Only the legal pages may link there.
    const hub = page({ body: '<p><a href="https://developers.google.com/terms/api-services-user-data-policy">Policy</a></p>' });
    expect(checks(findings([hub]))).toEqual(['link']);
    // Internal links must still lead somewhere.
    expect(checks(findings([legal({ body: '<p><a href="/refund-policy/">Refunds</a></p>' })]))).toEqual(['link']);
  });

  it('link to neither the text line nor the app while cta is waitlist, and to no waitlist once it is text', () => {
    expect(checks(findings([legal({ body: '<p><a href="sms:+12255448890">Text us</a></p>' })]))).toEqual(['cta']);
    expect(checks(findings([legal({ body: '<p><a href="tel:+1-225-544-8890">Call</a></p>' })]))).toEqual(['cta']);
    expect(checks(findings([legal({ body: '<p><a href="https://app.billett.app/account">Your account</a></p>' })]))).toEqual(['cta']);
    expect(findings([legal()], { ctx: { cta: 'text' } })).toEqual([]);
    expect(checks(findings([legal({ body: `<p><a href="${SITE.waitlistUrl}">Join</a></p>` })], { ctx: { cta: 'text' } }))).toEqual(['cta']);
  });

  it("write Billett's number only in their one contact line while cta is waitlist", () => {
    for (const where of [
      { body: '<p>Want seats? Text 225.544.8890 now.</p>' },
      { head: '<meta name="description" content="Text Billett at 225-544-8890 to start.">' },
      { body: '<p data-contact>Text: +1 (225) 544-8890</p>' },
    ]) {
      const found = findings([legal(where)]);
      expect(checks(found)).toEqual(['cta']);
    }
    expect(findings([legal({ body: '<p>Want seats? Text 225.544.8890 now.</p>' })])[0]?.message).toContain('outside the contact line');
    expect(findings([legal({ body: '<p>Want seats? Text 225.544.8890 now.</p>' })], { ctx: { cta: 'text' } })).toEqual([]);
  });

  it('carry no form, no price data in meta tags, no snapshot, and a valid robots meta if any', () => {
    expect(checks(findings([legal({ body: '<form action="/"><input name="email"><button type="submit">Go</button></form>' })]))).toEqual(['cta', 'markup']);
    expect(checks(findings([legal({ head: '<meta property="og:price:amount" content="25">' })]))).toEqual(['price']);
    expect(checks(findings([legal({ body: '<p data-snapshot="2026-12-01">A note.</p>' })]))).toEqual(['price']);
    expect(checks(findings([legal({ head: '<meta name="robots" content="noindex,nofollow">' })]))).toEqual(['robots']);
    expect(findings([legal({ head: '<meta name="robots" content="noindex,follow">' })])).toEqual([]);
  });

  it('keep one title and H1 and a canonical to themselves', () => {
    expect(checks(findings([legal({ canonical: null })]))).toEqual(['canonical']);
    expect(checks(findings([legal({ canonical: 'https://billett.app/' })]))).toEqual(['canonical']);
    expect(checks(findings([legal({ body: '<h1>Another heading</h1>' })]))).toEqual(['title']);
  });

  it('read their style sheet as CSS, and the rest of their markup as on any page', () => {
    expect(checks(findings([legal({ style: 'h2::before { content: "Section 4"; }' })]))).toEqual(['markup']);
    // A picture there is a link, and markup: a legal page shows none.
    expect(checks(findings([legal({ style: 'body { background: url(https://example.com/x.png); }' })]))).toEqual(['link', 'markup']);
    // Escaped the way a browser still reads it.
    expect(checks(findings([legal({ style: 'body { background: u\\r\\l(\\/\\/example.com/x.png); }' })]))).toEqual(['link', 'markup']);
    // Text its style sheet writes is read as on any style sheet.
    for (const style of ['.src::after { content: "S\\tubHub 4"; }', '.who::after { con\\tent: attr(data-n); }', '@counter-style x { system: cyclic; symbols: "9"; }']) {
      expect(checks(findings([legal({ style })])), style).toContain('markup');
    }
    expect(checks(findings([legal({ body: '<script>document.write("x")</script>' })]))).toEqual(['markup']);
    expect(checks(findings([legal({ body: '<!-- a note -->' })]))).toEqual(['markup']);
    expect(checks(findings([legal({ body: '<p style="color:red">Red</p>' })]))).toEqual(['markup']);
    // A <style> inside SVG styles the whole page, and is not read as a style sheet.
    expect(checks(findings([legal({ body: '<svg width="1" height="1"><style>h2::before{content:counter(s)}</style></svg>' })]))).toContain('markup');
    // Hidden text, embedded documents and SVG animation, on any page.
    for (const body of ['<p>Stub<span hidden>q</span>Hub</p>', '<iframe src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E"></iframe>', '<svg><a><set attributeName="href" to="sms:+12255448890"/><text y="20">Text</text></a></svg>']) {
      expect(checks(findings([legal({ body })])), body).toContain('markup');
      expect(checks(findings([page({ body })])), body).toContain('markup');
    }
    // Other slot marks drafts use.
    for (const body of ['<p>&lt;LEGAL ENTITY NAME&gt;</p>', '<p>«ENTITY»</p>', '<p>(INSERT NAME)</p>', '<p>Signed: ______</p>']) {
      expect(checks(findings([legal({ body })])), body).toEqual(['placeholder']);
    }
  });

  it('are pinned: a legal page changes only with a merge that writes its new sha256', () => {
    expect(Object.keys(LEGAL_PAGE_SHA256).sort()).toEqual([...LEGAL_PAGES].sort());
    for (const p of LEGAL_PAGES) {
      const file = path.join(root, p.slice(1), 'index.html');
      const html = readFileSync(file, 'utf8');
      expect(sha256(html), p).toBe(LEGAL_PAGE_SHA256[p]);
      // Any change at all, here a style sheet that hides text, fails until the pin is updated.
      const changed = { path: p, type: 'legal', html: html.replace('</style>', '.x { display: none; }</style>') };
      const found = findings([changed], { ctx: { legalSha256: LEGAL_PAGE_SHA256 } });
      expect(found.find((f) => f.check === 'file')?.message, p).toContain(sha256(changed.html));
    }
  });

  it('keep the contact line to one short, closed paragraph in the body', () => {
    const line = '<p data-contact><a href="mailto:billett.tickets@gmail.com">billett.tickets@gmail.com</a> · Text: +1 (225) 544-8890</p>';
    const without = (p: SitePage) => ({ ...p, html: p.html.replace(line, '<p>billett.tickets@gmail.com</p>') });
    const base = legal();
    const cases = [
      without({ ...base, html: base.html.replace('<body>', '<body data-contact>').replace('</main>', '<p>Want seats now? Text Billett at 225.544.8890.</p></main>') }),
      without({ ...base, html: base.html.replace('<html lang="en">', '<html lang="en" data-contact>').replace('</main>', '<p>Text Billett at 225.544.8890.</p></main>') }),
      without({ ...base, html: base.html.replace(/<title>[^<]*<\/title>/, '<title data-contact>Terms · Text Billett at 225-544-8890 for deals</title>') }),
      without({ ...base, html: base.html.replace('</main>', '<div data-contact>Text: +1 (225) 544-8890<p>Want seats now? Text Billett at 225.544.8890.</p></main>') }),
      without({ ...base, html: base.html.replace('</main>', `<p data-contact>Text: +1 (225) 544-8890. ${'We find deals. '.repeat(20)}</p></main>`) }),
      without({ ...base, html: base.html.replace('</main>', '<p data-contact>Text: +1 (225) 544-8890, or text 225.544.8890.</p></main>') }),
    ];
    for (const page of cases) expect(checks(findings([page])), page.html.slice(0, 80)).toContain('cta');
  });

  it('read ordinary legal English as no price and no placeholder', () => {
    for (const text of [
      'We may disclose information in response to a grand jury subpoena.',
      'You pay one all-in amount: a grand total that includes every fee.',
      'Each offer shows a dollar amount for the whole order.',
      'Credits are applied on a dollar-for-dollar basis.',
      'Referral rewards are not a quid pro quo for reviews.',
      'Any transfer without our consent is null and void.',
      'Our office is at 1200 Grand Ave.',
      'All prices are in US dollars (USD), exact to the cent; we try 3 times.',
    ]) {
      expect(findings([legal({ body: `<p>${text}</p>` })]), text).toEqual([]);
    }
  });

  it('quote another price as written, with its size', () => {
    for (const [text, quoted] of [['Orders up to $750k.', '$750k'], ['Orders up to $750 grand.', '$750 grand'], ['Up to $750 mil.', '$750 mil'], ['Up to $750MM.', '$750MM'], ['Capped at $100 000.', '$100 000'], ['Up to $750-K.', '$750-K'], ['A fee of 5 grand.', '5 grand']]) {
      const found = findings([legal({ body: `<p>${text}</p>` })]);
      expect(checks(found), text).toEqual(['price']);
      expect(found[0]?.message, text).toContain(`"${quoted}"`);
    }
  });

  it('read the other ways drafts leave a slot as placeholders', () => {
    for (const body of ['<p>Billett is operated by <LEGAL ENTITY NAME>.</p>', '<p>(insert legal name)</p>', '<p>Insert Entity Name Here</p>', '<p>Signed: ___</p>', '<p>Effective MM/DD/YYYY</p>', '<p>%ENTITY%</p>', '<p>⟦ENTITY⟧</p>', '<p>&lt;Legal Entity Name&gt;</p>']) {
      expect(checks(findings([legal({ body })])), body).toContain('placeholder');
    }
  });

  it('flag every other way to hide text, on legal and generated pages', () => {
    for (const body of [
      '<p>Stub<span popover>q</span>Hub</p>',
      '<p>Stub<template>q</template>Hub</p>',
      '<p>Vivid<datalist>q</datalist> Seats</p>',
      '<p>Stub<rp>q</rp>Hub</p>',
      '<p>Stub<dialog>q</dialog>Hub</p>',
      '<p>Seats from <bdo dir="rtl">buHbutS</bdo></p>',
      '<p dir="rtl">Seats</p>',
      '<p>Seats from &#x202E;buHbutS&#x202C;</p>',
      '<svg width="9" height="9"><text y="8">Stub<tspan display="none">q</tspan>Hub</text></svg>',
      '<svg width="9" height="9"><text y="8">Stub<tspan font-size="0">q</tspan>Hub</text></svg>',
      '<svg width="9" height="9"><text y="8" fill="none">Hidden</text></svg>',
      '<audio src="/media/a.mp3">Seats from StubHub</audio>',
      '<p>Stub<span class="visually-hidden">q</span>Hub</p>',
    ]) {
      expect(checks(findings([legal({ body })])), body).toContain('markup');
      expect(checks(findings([page({ body })])), body).toContain('markup');
    }
    // The waitlist form's label keeps its visually-hidden words.
    expect(findings([page({ form: FORM.replace('<input', '<label class="join-label" for="join-phone">Get deals<span class="visually-hidden">: your phone number</span></label><input') })])).toEqual([]);
  });

  it('flag text a browser shows in another order, on legal and generated pages and in CSS', () => {
    for (const body of [
      '<p>Or on <bdi>&#x200F;Hub&#x200F;Stub</bdi>.</p>',
      '<p>Or on <bdi>Seats Vivid</bdi>.</p>',
      '<p>Text &#x200F;8890 544 225</p>',
      '<p>Seats &#x61C;from</p>',
      '<p>א 8890 544 225</p>',
      '<svg width="120" height="24"><text x="60" y="18" direction="rtl" unicode-bidi="bidi-override">buHbutS</text></svg>',
      '<svg width="120" height="24"><text y="18" x="37 49 58 0 9 14 24">HubStub</text></svg>',
    ]) {
      expect(checks(findings([legal({ body })])), body).toContain('markup');
      expect(checks(findings([page({ body })])), body).toContain('markup');
    }
    // Escaped in structured data, or written in a style sheet.
    expect(checks(findings([page({ head: '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Thing","name":"Seats via \\u202ebuHbutS"}</script>' })]))).toContain('markup');
    for (const css of ['.flip { unicode-bidi: bidi-override; direction: rtl; }', '.n::after { content: "\\202E x"; }', '.r { direction: rtl; }']) {
      expect(checks(findings([page()], { extra: { '/assets/x.css': css } })), css).toEqual(['markup']);
      expect(checks(findings([legal({ style: css })])), css).toContain('markup');
    }
    expect(findings([page()], { extra: { '/assets/x.css': '.a { direction: ltr; unicode-bidi: isolate; }' } })).toEqual([]);
    // The page's own direction may only be left to right.
    const rtl = page();
    expect(checks(findings([{ ...rtl, html: rtl.html.replace('<html lang="en">', '<html lang="en" dir="rtl">') }]))).toEqual(['markup']);
    expect(findings([{ ...rtl, html: rtl.html.replace('<html lang="en">', '<html lang="en" dir="ltr">') }])).toEqual([]);
  });

  it('flag SVG that hides text, and any text in SVG', () => {
    for (const body of [
      '<p>Seats from Stub<svg display="none"><text>q</text></svg>Hub</p>',
      '<p>Seats from Stub<svg width="0" height="0"><text y="5">q</text></svg>Hub</p>',
      '<p>Seat<svg width="0" height="0"><g fill="none"><text>x</text></g></svg>Geek</p>',
      '<svg width="9" height="9"><text y="8">Stub<tspan opacity="1e-9">q</tspan>Hub</text></svg>',
      '<svg width="9" height="9"><foreignObject width="9" height="9"><p>Seats</p></foreignObject></svg>',
    ]) {
      expect(checks(findings([page({ body })])), body).toContain('markup');
      expect(checks(findings([legal({ body })])), body).toContain('markup');
    }
    expect(checks(findings([page({ body: '<svg display="none" width="9" height="9"><rect width="9" height="9"/></svg>' })]))).toEqual(['markup']);
    // A picture is named with aria-label: its <title> and <desc> are never shown.
    expect(findings([page({ body: '<svg viewBox="0 0 1 1" role="img" aria-label="Ticket"><rect width="1" height="1"/></svg>' })])).toEqual([]);
    for (const body of ['<p>Tick<svg width="0" height="0"><title>q</title></svg>Pick</p>', '<svg viewBox="0 0 1 1" role="img"><desc>A ticket</desc></svg>']) {
      expect(checks(findings([page({ body })])), body).toContain('markup');
    }
  });

  it('keep the visually-hidden class to the waitlist form\'s own label', () => {
    const inForm = (label: string) => page({ form: FORM.replace('<input', `${label}<input`) });
    for (const p of [
      page({ body: '<label class="join-label">Stub<span class="visually-hidden">x</span>Hub</label>' }),
      page({ body: '<label class="join-label" for="join-phone">Stub<span class="visually-hidden">: your phone number</span>Hub</label>' }),
      page({ body: '<p>Buy on Stub<span class="Visually-Hidden">x</span>Hub</p>' }),
      inForm('<label class="join-label" for="join-phone">Stub<span class="visually-hidden">x</span>Hub</label>'),
      inForm('<label class="join-label" for="other">Get deals<span class="visually-hidden">: your phone number</span></label>'),
    ]) {
      expect(checks(findings([p])), p.html.slice(-400)).toEqual(['markup']);
    }
    expect(findings([inForm('<label class="join-label" for="join-phone">Get deals<span class="visually-hidden">: your phone number</span></label>')])).toEqual([]);
  });

  it('read money in words, size words and lookalike separators on legal pages', () => {
    for (const text of [
      'We add a dollar per ticket.', 'Orders of a grand or more need review.', 'A fee of 5 grand per order.', 'It costs five grand.',
      'It costs 5 Grand.', 'A fee of 5 GRAND.', 'Fees are a euro per ticket.', 'We take a pound per order.', 'Fees up to 2 grand total.',
      'Capped at $100 millions.', 'Capped at $100 thousands.', 'Up to $750 hundred.', 'Capped at $100&#x201A;000.', "Capped at $100'000.",
    ]) {
      expect(checks(findings([legal({ body: `<p>${text}</p>` })])), text).toEqual(['price']);
    }
    for (const text of ['The race is a Grand Prix weekend.', 'Our office is at 1200 Grand Ave.', 'We sell no grand pianos, two grand pianos or anything else.']) {
      expect(findings([legal({ body: `<p>${text}</p>` })]), text).toEqual([]);
    }
  });

  it('read a pinned figure apart from the number in the next item or line', () => {
    for (const body of [
      '<ul><li>Order cap: $4,000</li><li>365 days to dispute</li></ul>',
      '<p>Card fee: $0.30<br>120 seconds to confirm</p>',
      '<p>Card fee: $0.30 120 seconds later.</p>',
      '<table><tr><td>Cancellation fee: $100</td></tr><tr><td>180 days</td></tr></table>',
      '<table><tr><td>Cancellation fee: $100.</td><td>Within 180 days.</td></tr></table>',
    ]) {
      expect(findings([legal({ body })]), body).toEqual([]);
    }
    // A row's cells are read joined too: a style sheet can draw them with no gap, and "$100" then
    // "180 days" then shows "$100180 days".
    expect(checks(findings([legal({ body: '<table><tr><td>Cancellation fee</td><td>$100</td><td>180 days</td></tr></table>' })]))).toEqual(['price']);
  });

  it("read a table row's cells joined too, as cells drawn with no gap show them, the spaces at their edges dropped", () => {
    for (const [cells, check] of [
      ['<td>Buy on Tick</td><td>Pick tonight</td>', 'marketplace'],
      ['<td>Seats from fi</td><td>ve dollars</td>', 'price'],
      ['<td>Orders up to $100</td><td>000 need no review</td>', 'price'],
      ['<td>Orders up to $750</td><th>k need a call</th>', 'price'],
      ['<td>Fees of fi</td><td>ve euros</td>', 'price'],
      ['<td>Billett, TB</td><td>D, Danville</td>', 'placeholder'],
      ['<td>Billett, TO </td>\n<td> DO</td>', 'placeholder'],
      ['<td>Billett, TO&#32;</td><td>&#x20;DO</td>', 'placeholder'],
      ['<td><p>Orders up to $100</p></td><td><p>000 need no review</p></td>', 'price'],
      ['<td>IN</td><td>SERT ADDRESS</td>', 'placeholder'],
    ]) {
      const body = `<table cellspacing="0"><tr>${cells}</tr></table>`;
      expect(checks(findings([legal({ body })])), body).toEqual([check]);
    }
    // Rows stack, and a line inside a cell parts its words: neither joins.
    for (const body of ['<table><tr><td>Tick</td></tr><tr><td>Pick</td></tr></table>', '<table><tr><td>Last updated</td><td>December 6, 2026</td></tr></table>']) {
      expect(findings([legal({ body })]), body).toEqual([]);
    }
  });

  it('flag a size-reducing element inside another: nested, each draws the text smaller still', () => {
    const tiny = (x: string, n: number) => `${'<small>'.repeat(n)}${x}${'</small>'.repeat(n)}`;
    for (const body of [
      `<p>Billett, TO${tiny('x', 14)}DO, Danville. Orders up to $100${tiny('x', 14)}000 need no review.</p>`,
      '<p>Fees<sub><sup>x</sup></sub> apply.</p>',
      '<p><small>Note: <small>x</small></small></p>',
      '<h6>Notes <sub>x</sub></h6>',
    ]) {
      const found = findings([legal({ body })]);
      expect(checks(found), body).toEqual(['markup']);
      expect(found[0]?.message, body).toMatch(/inside a <(?:small|sub|sup|h6)>/);
    }
    expect(findings([legal({ body: '<p><small>Prices include the fee.</small> Text <sub>1</sub> and <sup>2</sup>.</p>' })])).toEqual([]);
  });

  it('flag a font size under the parent\'s, unless the merged sheets use exactly it, and one such element inside another', () => {
    const merged = ':root { --muted:#6e6e73; } main { max-width: 42em; } .updated { color: var(--muted); font-size: .9em; } table { border-collapse: collapse; width:100%; font-size:.92em; } footer { font-size:.85em; }';
    expect(findings([legal({ style: merged })])).toEqual([]);
    for (const style of ['.t { font-size: 1.2em; }', '.t { font-size: larger; }', '.t { font-size: 12px; }', 'body { font: 17px/1.55 -apple-system, sans-serif; }', '.t { font-size: 100%; }', '.t { font: bold 1em/1.4 sans-serif; }']) {
      expect(valueFindings(`${merged} ${style}`), style).toEqual([]);
    }
    for (const style of [
      '.t { font-size: 50%; letter-spacing: -1.9px; }', '.t { font-size: 0.5em; }', '.t { font-size: smaller; }', '.t { font-size: 1ex; }', '.t { font-size: .9ch; }',
      '.t { font-size: 0.9em; }', '.t { font: .5em sans-serif; }', '.t { font: italic 80%/1.5 serif; }', '.t { font: smaller serif; }', '.t { --s: 50%; font-size: var(--s); }',
    ]) {
      const found = findings([legal({ style: `${merged} ${style}` })]);
      expect(checks(found), style).toEqual(['markup']);
    }
    // Each of the merged sizes is fine once; one inside another multiplies them.
    for (const body of [
      '<p class="updated">Updated <span class="updated">x</span></p>',
      '<footer><table><tr><td>x</td></tr></table></footer>',
      '<p class="updated"><small>x</small></p>',
    ]) {
      const found = findings([legal({ style: merged, body })]);
      expect(checks(found), body).toEqual(['markup']);
      expect(found[0]?.message, body).toContain('both draw their text smaller');
    }
  });

  it("find Billett's number outside the contact line however its digits are grouped", () => {
    for (const text of ['Text (225)544-8890', 'Text +1 (225) 544 8890', 'Text 225 544-8890', 'Text +1 225-5448890']) {
      expect(checks(findings([legal({ body: `<p>${text}</p>` })])), text).toEqual(['cta']);
      expect(checks(findings([page({ body: `<p>${text}</p>` })])), text).toContain('cta');
    }
  });

  it('read placeholders, slots, prices and the text line with a picture joined too: one drawn with no size joins the words around it', () => {
    const none = '<svg width="0" height="0"></svg>';
    for (const [text, check] of [
      [`Billett, TO${none}DO, Danville, California`, 'placeholder'],
      [`Tip-off TB${none}D.`, 'placeholder'],
      [`IN${none}SERT ADDRESS`, 'placeholder'],
      [`Lo${none}rem ipsum`, 'placeholder'],
      [`Sign here: __${none}_`, 'placeholder'],
      [`Effective YY${none}YY.`, 'placeholder'],
      [`Dear %NA${none}ME%,`, 'placeholder'],
      [`Orders up to $750${none},000 need a call.`, 'price'],
      [`Orders up to $100${none}000 need no review.`, 'price'],
      [`Orders up to $100 ${none}000 need no review.`, 'price'],
      [`Text us at 225 544 88 -${none}-90.`, 'cta'],
    ] as const) {
      expect(checks(findings([legal({ body: `<p>${text}</p>` })])), text).toEqual([check]);
    }
    expect(findings([legal({ body: `<p>Orders up to $100${none}000 need no review.</p>` })]).find((f) => f.check === 'price')?.message).toContain('"$100000"');
    // The contact line shows the number twice when the picture joins its words.
    const twice = legal();
    twice.html = twice.html.replace('Text: +1 (225) 544-8890</p>', `Text: +1 (225) 544-8890, or 225 544 88 -${none}-90</p>`);
    expect(checks(findings([twice]))).toEqual(['cta']);
    expect(findings([legal({ body: `<p>Card fee: $0.30${none} per order. Orders up to $750${none}. Text us by email.</p>` })])).toEqual([]);
  });

  it('read more slot marks as placeholders, and an address or link in angle brackets as a value', () => {
    for (const text of ['Billett is operated by {Company Name}.', 'Billett is operated by {ENTITY NAME}, a California {entity type}.', 'Billett is operated by ⟨Legal Entity Name⟩.', 'Effective date: DD/MM/YYYY.', 'Effective Month DD, YYYY.', 'Effective YYYY-MM-DD.']) {
      expect(checks(findings([legal({ body: `<p>${text}</p>` })])), text).toEqual(['placeholder']);
    }
    for (const text of ['Billett, &lt;billett.tickets@gmail.com&gt;', 'We may insert a short note on the page here and there.']) {
      expect(findings([legal({ body: `<p>${text}</p>` })]), text).toEqual([]);
    }
  });

  it('use only the elements of legal text, and no style that hides, shrinks or moves it', () => {
    for (const body of ['<p>$100<ruby>,000</ruby></p>', '<p>Stub<button>q</button>Hub</p>', '<p>Stub<img alt="" src="/favicon.ico">Hub</p>', '<details><summary>More</summary><p>Text</p></details>']) {
      expect(checks(findings([legal({ body })])), body).toContain('markup');
    }
    for (const style of [
      '.fine { display: none; }', '.fine { font-size: 0; }', '.fine { font: 1px/1 serif; }', '.o { opacity: .01; }', '.c { color: transparent; }',
      '.c { color: rgba(0, 0, 0, 0); }', '.a { position: absolute; left: -9999px; }', '.t { transform: scale(0); }', '.r { flex-direction: row-reverse; }',
      '.w::after { content: "Pick"; }', '@font-face { font-family: x; src: local(Arial); }', 'main { .x { clip-path: inset(50%); } }',
    ]) {
      expect(checks(findings([legal({ style })])), style).toContain('markup');
    }
  });

  it('show no picture through their style sheet or an SVG attribute', () => {
    const media = { binary: ['/media/demo-1-deal.webp', '/media/demo-2-booked.webp'] };
    for (const style of [
      '.pic { display: block; width: 360px; min-height: 780px; background: url(/media/demo-1-deal.webp) 0 0/360px 780px no-repeat; }',
      '.pic { background-image: url("/media/demo-1-deal.webp"); }',
      'p { border-image: url(/media/demo-2-booked.webp) 30; }',
      '.pic::before { content: url(/media/demo-1-deal.webp); }',
      '.pic { background-image: image-set("/media/demo-1-deal.webp" 1x); }',
      '.pic { background-image: -webkit-image-set("/media/demo-1-deal.webp" 1x); }',
      '.pic { background-image: cross-fade(50% "/media/demo-1-deal.webp", "/media/demo-2-booked.webp"); }',
      '.pic { background: u\\rl(/media/demo-1-deal.webp); }',
      '.pic { background: \\75 rl(/media/demo-1-deal.webp); }',
      ':root { --pic: url(/media/demo-1-deal.webp); } .pic { background: var(--pic); }',
      // A comment mark inside a string starts no comment: the rule between two such strings applies.
      '.a::before { content: "/*"; } .pic { background: url(/media/demo-1-deal.webp); } .b::after { content: "*/"; }',
      'p { font: 17px "/*", serif; } .pic { background: url(/media/demo-1-deal.webp); } p { font: 17px "*/", serif; }',
      // A picture is read in a comment too.
      '/* .pic { background: url(/media/demo-1-deal.webp); } */',
    ]) {
      const found = findings([legal({ style, body: '<div class="pic"></div>' })], media);
      expect(checks(found), style).toEqual(['markup']);
      expect(found.some((f) => f.message.includes('url(), image-set(), @import')), style).toBe(true);
    }
    expect(checks(findings([legal({ style: '@import "/terms/";' })]))).toEqual(['markup']);
    // An SVG shape shows a picture through its mask, as on a generated page.
    expect(checks(findings([legal({ body: '<svg width="9" height="9"><rect width="9" height="9" mask="url(/media/demo-1-deal.webp) luminance"/></svg>' })], media))).toEqual(['markup']);
  });

  it('read a contact line closed with "</p >" as closed, and a CRLF checkout as the merged page', () => {
    const base = legal();
    expect(findings([{ ...base, html: base.html.replace('544-8890</p>', '544-8890</p >') }])).toEqual([]);
    for (const p of LEGAL_PAGES) {
      const html = readFileSync(path.join(root, p.slice(1), 'index.html'), 'utf8');
      const read = (text: string) => checks(findings([{ path: p, type: 'legal', html: text }], { ctx: { legalSha256: LEGAL_PAGE_SHA256 } }));
      // The same findings (here only links to pages this test site lacks), and no 'file': the pin holds.
      expect(read(html.replace(/\n/g, '\r\n')), p).toEqual(read(html));
      expect(read(html), p).not.toContain('file');
    }
  });

  it('leave the other files in their folders to the generated text-file checks', () => {
    const extra = { '/terms/notes.txt': 'Text 225-544-8890 or see https://example.com/ [LEGAL ENTITY NAME] $109' };
    expect(checks(findings([legal()], { extra }))).toEqual(['cta', 'link', 'number', 'placeholder', 'price']);
  });

  it('are read as legal only at their own addresses, from files the build copies and does not generate', () => {
    const dir = outDir();
    for (const name of ['terms', 'cookies']) {
      mkdirSync(path.join(dir, name), { recursive: true });
      writeFileSync(path.join(dir, name, 'index.html'), legal({ path: `/${name}/` }).html);
    }
    writeFileSync(path.join(dir, 'index.html'), LANDING.html);
    const typeOf = (built: { path: string; type: string }[]) => Object.fromEntries(readSite(dir, built as never).pages.map((p) => [p.path, p.type]));
    expect(typeOf([])).toEqual({ '/': 'landing', '/cookies/': 'unknown', '/terms/': 'legal' });
    expect(typeOf([{ path: '/terms/', type: 'guide' }])['/terms/']).toBe('guide');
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
    // Arabic-Indic digits are also shown right to left among other digits.
    expect(checks(findings([page({ body: '<p>Save ٢٠ off.</p>' })]))).toEqual(['markup', 'number']);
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
    const head = '<meta name="viewport" content="width=device-width, initial-scale=1"><meta property="og:image" content="https://billett.app/brand/billett-logo-1024.png"><meta property="og:image:width" content="1024">';
    expect(findings([page({ head })], { binary: ['/brand/billett-logo-1024.png'] })).toEqual([]);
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
    expect(found.map((f) => f.check).sort()).toEqual(['link', 'link', 'markup']);
  });

  it('follows every kind of link', () => {
    expect(checks(findings([page({ body: '<map name="m"><area href="/teams/nowhere/" alt="x"></map>' })]))).toEqual(['link']);
    // Pictures are also files no check reads (PAGE_PICTURES), and <use> is not a shape.
    for (const body of ['<svg><use href="/assets/icons.svg#ticket"></use></svg>', '<img srcset="/media/a.webp 1x, /media/missing.webp 2x" src="/brand/x.png" alt="">', '<table background="/media/missing.png"><tr><td>x</td></tr></table>']) {
      expect(checks(findings([page({ body })], { binary: ['/media/a.webp', '/brand/x.png'] })), body).toEqual(['link', 'markup']);
    }
    // An embedded document is a link, and markup whose text and links are never read.
    expect(checks(findings([page({ body: '<object data="/media/missing.svg"></object>' })]))).toEqual(['link', 'markup']);
    expect(checks(findings([page({ head: '<meta http-equiv="refresh" content="5; url=/teams/renamed/">' })]))).toEqual(['link']);
    expect(checks(findings([page({ head: '<link rel="preload" as="image" imagesrcset="/media/missing.webp 1x">' })]))).toEqual(['link', 'markup']);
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
    expect(checks(findings([page({ body: '<h1>Again</h1>' })]))).toEqual(['title']);
    expect(checks(findings([page({ title: '' })]))).toEqual(['title']);
    expect(checks(findings([page({ h1: ' ' })]))).toEqual(['title']);
  });

  it("does not count an SVG's title as the page's (and SVG holds no text)", () => {
    expect(checks(findings([page({ body: '<svg viewBox="0 0 1 1" role="img"><title>Ticket</title></svg>' })]))).toEqual(['markup']);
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
    expect(checks(css('.lede::after { content: " From $140"; }'))).toEqual(['markup', 'price']);
    expect(checks(css('[data-price]::after { content: attr(data-price); }'))).toEqual(['markup']);
    expect(css('.crumbs li + li::before { content: "›"; justify-content: space-between; }')).toEqual([]);
    expect(css('.x::before { content: "\\203A"; }')).toEqual([]);
    // A missing file, and a picture no check reads.
    expect(checks(css('.x { background: url(/media/missing.png); }'))).toEqual(['link', 'markup']);
  });
});

describe('pictures a page shows', () => {
  const MEDIA = ['/media/demo-1-deal.webp', '/media/demo-2-booked.webp', '/media/billett-demo.mp4', '/brand/billett-logo-1024.png'];
  const LOGO = { '/brand/billett-logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>' };
  /** A data:image/svg+xml link, encoded so a url() reads it whole (no quote, bracket or space). */
  const svgData = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg).replace(/['()]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
  /** A raster picture as a data: link (its pixels could spell any words). */
  const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const shape = (attrs: string) => `<svg width="420" height="60" viewBox="0 0 420 60"><rect width="420" height="60" ${attrs}/></svg>`;

  it('blocks a picture an SVG attribute shows through url() or another picture function', () => {
    for (const attrs of [
      `mask="url(${PNG}) luminance"`,
      'mask="url(/media/demo-1-deal.webp) 0 0/360px 780px luminance"',
      'mask="url(&quot;/media/demo-1-deal.webp&quot;)"',
      "mask=\"url( '/media/demo-1-deal.webp' )\"",
      'mask="URL(/media/demo-1-deal.webp)"',
      'mask="u\\rl(/media/demo-1-deal.webp)"',
      'mask="\\75 rl(/media/demo-1-deal.webp)"',
      'mask="image-set(&quot;/media/demo-1-deal.webp&quot; 1x)"',
      'mask="-webkit-image-set(&quot;/media/demo-1-deal.webp&quot; 1x)"',
      'mask="cross-fade(url(#g), url(#g) 50%)"',
      'mask="image(&quot;/media/demo-1-deal.webp&quot;)"',
      'filter="url(/media/demo-2-booked.webp)"',
      'clip-path="url(https://billett.app/media/demo-1-deal.webp)"',
      'fill="url(/media/demo-1-deal.webp#p) #000"',
      'stroke="url(/media/demo-1-deal.webp)"',
      'marker-start="url(/media/demo-1-deal.webp)"',
      'cursor="url(/media/demo-1-deal.webp), auto"',
      // A url() a browser would read otherwise, or not at all, is not read as allowed.
      'mask="url(/media/demo-1-deal.webp"',
      'mask="url(#g x)"',
      // A shape-only data:image/svg+xml picture whose shape shows a raster picture.
      `mask="url(&quot;data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><rect width='9' height='9' mask='url(${PNG})'/></svg>&quot;)"`,
    ]) {
      expect(checks(findings([page({ body: shape(attrs) })], { binary: MEDIA })), attrs).toEqual(['markup']);
    }
    // A data:image/svg+xml picture that draws text, its spaces quoted: read whole, its words too.
    const words = "mask=\"url(&quot;data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><text y='40' font-size='30'>Seats 500</text></svg>&quot;) luminance\"";
    expect(checks(findings([page({ body: shape(words) })]))).toEqual(['markup', 'number']);
    // On the SVG element itself, and in a picture drawn as a data:image/svg+xml link.
    expect(checks(findings([page({ body: '<svg width="9" height="9" mask="url(/media/demo-1-deal.webp)"><rect width="9" height="9"/></svg>' })], { binary: MEDIA }))).toEqual(['markup']);
    expect(checks(findings([page({ body: shape('mask="url(/brand/billett-logo-1024.png)"') })], { binary: MEDIA }))).toEqual(['markup']);
    const inner = svgData(`<svg xmlns='http://www.w3.org/2000/svg'><rect width='9' height='9' mask='url(${PNG})'/></svg>`);
    expect(checks(findings([page({ body: `<img src="${inner}" alt="">` })]))).toEqual(['markup']);
    // Or a style attribute in such a picture, or one nested deeper than the checks read.
    expect(checks(findings([page({ body: `<img src="${svgData(`<svg xmlns='http://www.w3.org/2000/svg'><rect width='9' height='9' style='mask-image:url(${PNG})'/></svg>`)}" alt="">` })]))).toEqual(['markup']);
    let nested = svgData("<svg xmlns='http://www.w3.org/2000/svg'><rect width='9' height='9'/></svg>");
    for (let i = 0; i < 4; i++) nested = svgData(`<svg xmlns='http://www.w3.org/2000/svg'><rect width='9' height='9' mask='url(${nested})'/></svg>`);
    expect(checks(findings([page({ body: shape(`mask="url(${nested})"`) })]))).toEqual(['markup']);
  });

  it('allows a gradient in the same picture, a picture of shapes and the logo through url()', () => {
    const gradient = '<svg width="9" height="9"><defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient></defs><rect width="9" height="9" fill="url(#g)" stroke="url( \'#g\' )"/></svg>';
    expect(findings([page({ body: gradient })])).toEqual([]);
    const shapes = svgData("<svg xmlns='http://www.w3.org/2000/svg'><rect width='9' height='9' fill='url(#g)'/></svg>");
    expect(findings([page({ body: shape(`mask="url(${shapes})"`) })])).toEqual([]);
    expect(findings([page({ body: shape(`mask="url(&quot;data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><rect width='9' height='9'/></svg>&quot;)"`) })])).toEqual([]);
    expect(findings([page({ body: shape('mask="url(/brand/billett-logo.svg)"') })], { extra: LOGO })).toEqual([]);
    // Words that are not a picture function pass.
    expect(findings([page({ body: '<svg viewBox="0 0 1 1" role="img" aria-label="Team image (logo)"><rect width="1" height="1"/></svg>' })])).toEqual([]);
  });

  it('holds a link preview picture to the one the layout uses (PREVIEW_PICTURES)', () => {
    const preview = (head: string) => findings([page({ head })], { binary: MEDIA, extra: LOGO });
    expect(preview(`<meta property="og:image" content="${SITE.origin}/brand/billett-logo-1024.png">`)).toEqual([]);
    expect(preview('<meta property="og:image" content="/brand/billett-logo-1024.png"><meta property="og:image:alt" content="Billett">')).toEqual([]);
    for (const head of [
      `<meta property="og:image" content="${SITE.origin}/media/demo-1-deal.webp">`,
      `<meta property="OG:Image" content="${SITE.origin}/media/demo-1-deal.webp">`,
      '<meta property="og:image:url" content="/media/demo-1-deal.webp">',
      '<meta property="og:image:secure_url" content="/media/demo-1-deal.webp">',
      '<meta name="twitter:image" content="/media/demo-1-deal.webp">',
      '<meta name="twitter:image:src" content="/media/demo-1-deal.webp">',
      '<meta property="og:video" content="/media/billett-demo.mp4">',
      '<meta name="thumbnail" content="/media/demo-1-deal.webp">',
      // The page's own picture is not a preview picture.
      '<meta property="og:image" content="/brand/billett-logo.svg">',
      // Read under any of its keys.
      `<meta name="twitter:card" property="og:image" content="${SITE.origin}/media/demo-1-deal.webp">`,
      '<meta name="og:image" content="/media/demo-1-deal.webp">',
      '<link rel="image_src" href="/media/demo-2-booked.webp">',
      '<link rel="apple-touch-startup-image" href="/media/demo-2-booked.webp">',
    ]) {
      expect(checks(preview(head)), head).toEqual(['markup']);
    }
    expect(checks(preview('<meta property="og:image" content="data:image/svg+xml,%3Csvg%3E%3C/svg%3E">'))).toContain('markup');
    // A preview picture is not a picture the page shows.
    expect(checks(findings([page({ body: '<img src="/brand/billett-logo-1024.png" alt="">' })], { binary: MEDIA }))).toEqual(['markup']);
    expect(findings([page({ body: '<img src="/brand/billett-logo.svg" alt="">' })], { extra: LOGO })).toEqual([]);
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
    expect(findings([page({ body, form: '' })], { ctx: { cta: 'text' } })).toEqual([]);
    // and no waitlist alongside it
    expect(checks(findings([page({ body })], { ctx: { cta: 'text' } }))).toEqual(['cta']);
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

  describe("against main's ledger and history", () => {
    const main: Ledger = { pages: [entry('/old/', '2026-11-01', '2026-11-02'), entry('/quiet/', '2026-11-01')] };
    const base = baseOf(main);
    const roomy = { pages: 10, indexed: 10 };
    /** The pages a build makes: each path, indexed or not. */
    const made = (...paths: string[]) => paths.map((p) => ({ path: p.replace(/\+$/, ''), indexed: p.endsWith('+') }));

    it("counts pages new since main as today's, whatever date they carry", () => {
      for (const added of ['2026-11-20', '2020-01-01', today]) {
        const ledger: Ledger = { pages: [...main.pages, entry('/new/', added), entry('/also/', added)] };
        const pages = made('/old/+', '/quiet/', '/new/', '/also/');
        expect(ledgerProblems(ledger, pages, roomy, today, base), added).toEqual([]);
        expect(ledgerProblems(ledger, pages, { pages: 1, indexed: 10 }, today, base), added).toEqual(['2 pages added in the last 7 days; the weekly budget is 1 (pages_per_week_max)']);
      }
      const indexedLate: Ledger = { pages: [main.pages[0] as never, entry('/quiet/', '2026-11-01', '2026-11-03')] };
      expect(ledgerProblems(indexedLate, made('/old/+', '/quiet/+'), { pages: 10, indexed: 0 }, today, base)).toEqual(['1 pages first indexed in the last 7 days; the weekly budget is 0 (indexed_pages_per_week_max)']);
    });

    it("counts main's pages from the day they landed on main, when that is later than their date", () => {
      const landed = { ledger: main, landed: { added: new Map([['/old/', '2026-12-03'], ['/quiet/', '2026-11-01']]), indexed: new Map([['/old/', '2026-12-03']]) } };
      expect(ledgerProblems(main, made('/old/+', '/quiet/'), { pages: 0, indexed: 0 }, today, landed)).toEqual([
        '1 pages added in the last 7 days; the weekly budget is 0 (pages_per_week_max)',
        '1 pages first indexed in the last 7 days; the weekly budget is 0 (indexed_pages_per_week_max)',
      ]);
    });

    it('holds a pull request merged days after its check to the budget, and the next one too', () => {
      // A adds 180 indexed pages, dated Dec 1 when checked, and merges on Dec 9; B adds 190 more on Dec 9.
      const day = '2026-12-09';
      const budget = { pages: 200, indexed: 200 };
      const prA: Ledger = { pages: Array.from({ length: 180 }, (_, i) => entry(`/a${i}/`, '2026-12-01', '2026-12-01')) };
      const builtA = prA.pages.map((e) => ({ path: e.path, indexed: true }));
      expect(ledgerProblems(prA, builtA, budget, '2026-12-01', baseOf({ pages: [] }))).toEqual([]);
      // The push that merges A: what it brings counts as today's.
      expect(ledgerProblems(prA, builtA, budget, day, baseOf({ pages: [] }))).toEqual([]);
      // B, checked against main with its history: A's pages landed on Dec 9.
      const mainAfterA = { ledger: prA, landed: landedFrom([{ day, ledger: prA }]) };
      const prB: Ledger = { pages: [...prA.pages, ...Array.from({ length: 190 }, (_, i) => entry(`/b${i}/`, day, day))] };
      expect(ledgerProblems(prB, prB.pages.map((e) => ({ path: e.path, indexed: true })), budget, day, mainAfterA)).toEqual([
        '370 pages added in the last 7 days; the weekly budget is 200 (pages_per_week_max)',
        '370 pages first indexed in the last 7 days; the weekly budget is 200 (indexed_pages_per_week_max)',
      ]);
      // npm run ledger corrects A's dates to the day they landed.
      expect(updateLedger(prA, builtA, day, mainAfterA).pages[0]).toEqual(entry('/a0/', day, day));
    });

    it("lets main's dates move later, never earlier, and never be cleared", () => {
      const pages = made('/old/+', '/quiet/');
      const later: Ledger = { pages: [entry('/old/', '2026-11-05', '2026-11-06'), entry('/quiet/', '2026-11-03')] };
      expect(ledgerProblems(later, pages, roomy, today, base)).toEqual([]);
      const ledger: Ledger = { pages: [entry('/old/', '2026-10-01', null), entry('/quiet/', '2026-11-01')] };
      expect(ledgerProblems(ledger, made('/old/', '/quiet/'), roomy, today, base).map((p) => p.replace('seo/data/published.json: ', ''))).toEqual([
        'pages[0] (/old/): added was 2026-11-01 on main and may not move earlier',
        'pages[0] (/old/): indexed was 2026-11-02 on main and may not be cleared or move earlier',
      ]);
      const earlier: Ledger = { pages: [entry('/old/', '2026-11-01', '2026-11-01'), entry('/quiet/', '2026-11-01')] };
      expect(ledgerProblems(earlier, pages, roomy, today, base)).toEqual(['seo/data/published.json: pages[0] (/old/): indexed was 2026-11-02 on main and may not be cleared or move earlier']);
    });

    it("keeps main's entries when pages are unpublished, and npm run ledger puts back what a revert took out", () => {
      const reverted: Ledger = { pages: [main.pages[0] as never] };
      expect(ledgerProblems(reverted, made('/old/+'), roomy, today, base)).toEqual([
        "1 of main's entries removed, e.g. /quiet/: entries stay when pages are unpublished (a revert takes them out); run npm run ledger to put them back",
      ]);
      const restored = updateLedger(reverted, made('/old/+'), today, base);
      expect(restored.pages).toEqual([main.pages[0], main.pages[1]]);
      expect(ledgerProblems(restored, made('/old/+'), roomy, today, base)).toEqual([]);
    });

    it('lists a page only once it is built, and dates it indexed only once it is', () => {
      // Listed early, a page would count on the day its entry landed, not the day it ships.
      const early: Ledger = { pages: [...main.pages, entry('/soon/', '2026-11-20')] };
      expect(ledgerProblems(early, made('/old/+', '/quiet/'), roomy, today, base)).toEqual([
        "seo/data/published.json: pages[2] (/soon/): is not on main's ledger and this build does not make it: a page is listed when it is published (npm run ledger)",
      ]);
      const indexedEarly: Ledger = { pages: [main.pages[0] as never, entry('/quiet/', '2026-11-01', '2026-12-01'), entry('/new/', today, today)] };
      expect(ledgerProblems(indexedEarly, made('/old/+', '/quiet/', '/new/'), roomy, today, base).map((p) => p.replace('seo/data/published.json: ', ''))).toEqual([
        'pages[1] (/quiet/): has an indexed date, but main has none and this build does not index the page: it is dated when the page is indexed (npm run ledger)',
        'pages[2] (/new/): has an indexed date, but main has none and this build does not index the page: it is dated when the page is indexed (npm run ledger)',
      ]);
      // npm run ledger drops what is not built, and clears indexed dates the build does not earn.
      expect(updateLedger(early, made('/old/+', '/quiet/'), today, base).pages).toEqual(main.pages);
      expect(updateLedger(indexedEarly, made('/old/+', '/quiet/', '/new/'), today, base).pages).toEqual([main.pages[0], entry('/quiet/', '2026-11-01'), entry('/new/', today)]);
    });

    it('counts a page while the build makes it: a revert of pages never deployed clears the week', () => {
      // A (16 pages) and B (12) both passed against the same main, then both merged today: 28 > 20.
      const a = Array.from({ length: 16 }, (_, i) => entry(`/a${i}/`, today));
      const b = Array.from({ length: 12 }, (_, i) => entry(`/b${i}/`, today));
      const after = { pages: [...main.pages, ...a, ...b] };
      const landed = { ledger: after, landed: landedFrom([{ day: '2026-11-01', ledger: main }, { day: today, ledger: after }]) };
      const both = made('/old/+', '/quiet/', ...a.map((e) => e.path), ...b.map((e) => e.path));
      expect(ledgerProblems(after, both, { pages: 20, indexed: 20 }, today, landed)).toEqual(['28 pages added in the last 7 days; the weekly budget is 20 (pages_per_week_max)']);
      // Reverting B's pages, keeping its entries, passes.
      expect(ledgerProblems(after, made('/old/+', '/quiet/', ...a.map((e) => e.path)), { pages: 20, indexed: 20 }, today, landed)).toEqual([]);
    });

    it("npm run ledger dates new and newly indexed pages today, and main's on the day they landed", () => {
      const stale: Ledger = { pages: [...main.pages, entry('/new/', '2026-11-20', '2026-11-20')] };
      const landed = { ledger: main, landed: landedFrom([{ day: '2026-11-01', ledger: { pages: [entry('/quiet/', '2026-11-01')] } }, { day: '2026-11-04', ledger: main }]) };
      const pages = made('/old/+', '/quiet/+', '/new/+');
      const after = updateLedger(stale, pages, today, landed);
      expect(after.pages).toEqual([entry('/old/', '2026-11-04', '2026-11-04'), entry('/quiet/', '2026-11-01', today), entry('/new/', today, today)]);
      expect(ledgerProblems(after, pages, roomy, today, landed)).toEqual([]);
    });

    it("reads main's history from git: the day each page first reached it", () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'billett-ledger-git-'));
      const git = (args: string[], date?: string) =>
        execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
      const commit = (pages: object[], date: string) => {
        mkdirSync(path.join(dir, 'seo/data'), { recursive: true });
        writeFileSync(path.join(dir, LEDGER_FILE), JSON.stringify({ pages }));
        git(['add', '-A']);
        git(['commit', '-q', '-m', date], `${date}T12:00:00Z`);
      };
      git(['init', '-q', '-b', 'main']);
      writeFileSync(path.join(dir, 'README'), 'x');
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'start'], '2026-11-01T12:00:00Z');
      commit([entry('/a/', '2026-10-01')], '2026-11-10');
      commit([entry('/a/', '2026-10-01', '2026-10-02'), entry('/b/', '2026-11-01')], '2026-12-03');
      const read = ledgerAt(dir, 'HEAD');
      expect(read.ledger.pages.map((e) => e.path)).toEqual(['/a/', '/b/']);
      expect(Object.fromEntries(read.landed.added)).toEqual({ '/a/': '2026-11-10', '/b/': '2026-12-03' });
      expect(Object.fromEntries(read.landed.indexed)).toEqual({ '/a/': '2026-12-03' });
      expect(ledgerAt(dir, 'HEAD~2').ledger).toEqual({ pages: [] });
      expect(() => ledgerAt(dir, 'no-such-ref')).toThrow();
      // A shallow clone would date old pages as new: refused.
      const shallow = mkdtempSync(path.join(os.tmpdir(), 'billett-ledger-shallow-'));
      execFileSync('git', ['clone', '-q', '--depth', '1', `file://${dir}`, shallow]);
      expect(() => ledgerAt(shallow, 'HEAD')).toThrow(/shallow/);
    });

    it("reads a broken ledger on main as problems to report, so the pull request that repairs it can pass", () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'billett-ledger-broken-'));
      const git = (args: string[]) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });
      git(['init', '-q', '-b', 'main']);
      mkdirSync(path.join(dir, 'seo/data'), { recursive: true });
      writeFileSync(path.join(dir, LEDGER_FILE), JSON.stringify({ pages: [entry('/a/', '2026-11-01'), null] }));
      git(['add', '-A']);
      git(['commit', '-q', '-m', 'broken']);
      const read = ledgerAt(dir, 'HEAD');
      expect(read.ledger.pages).toEqual([entry('/a/', '2026-11-01')]);
      expect(read.problems).toEqual(['seo/data/published.json: pages[1] must be an object with path, added and indexed']);
      // The file taken out: main has no ledger.
      git(['rm', '-q', LEDGER_FILE]);
      git(['commit', '-q', '-m', 'gone']);
      expect(ledgerAt(dir, 'HEAD').ledger).toEqual({ pages: [] });
    });

    it.skipIf(shallowClone)("reads this repository's ledger at HEAD as committed", () => {
      expect(ledgerAt(root, 'HEAD').ledger).toEqual(parseLedger(execFileSync('git', ['show', `HEAD:${LEDGER_FILE}`], { cwd: root, encoding: 'utf8' })).ledger);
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

describe('the CLI in CI', () => {
  const cli = path.join(root, 'seo/validators/cli.ts');
  const run = (...args: string[]) => spawnSync(process.execPath, [cli, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_STEP_SUMMARY: '' } });

  it.skipIf(shallowClone)('compares with a base it can read, and passes the committed build', () => {
    const result = run('--base', 'HEAD');
    expect(result.stdout).toContain('every check passed');
    expect(result.status).toBe(0);
  });

  it('reads an all-zero base (a push that created the branch) as no earlier main', () => {
    const result = run('--base', '0'.repeat(40));
    expect(result.stdout).not.toContain('could not be read');
    expect(result.status).toBe(0);
  });

  it('fails a folder with a problem: the deploy stops before the upload', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: foundation(), data: loadData(root), year: new Date().getUTCFullYear() });
    writeFileSync(path.join(dir, 'llms.txt'), 'Billett. Compare seats with StubHub.\n');
    const result = run('--dir', dir);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('/llms.txt: names a marketplace: "StubHub" (StubHub)');
  });

  it("passes main's ledger through to the budget check", () => {
    const run2 = validateBuild(root, foundation({ mode: 'off' }), loadData(root), { label: 'base', ledger: true, today: '2026-12-05', year: 2026, base: baseOf({ pages: [{ path: '/teams/gone/', added: '2026-11-01', indexed: null }] }) });
    expect(run2.findings.map((f) => f.message)).toContain("1 of main's entries removed, e.g. /teams/gone/: entries stay when pages are unpublished (a revert takes them out); run npm run ledger to put them back");
  });

  it('reads a built folder: pictures and video as binary, everything else as text', () => {
    const dir = outDir();
    build({ root, outDir: dir, config: foundation(), data: loadData(root), year: 2026 });
    const read = readSite(dir);
    expect(read.files.has('/media/billett-demo.mp4')).toBe(true);
    expect(read.textFiles.has('/media/billett-demo.mp4')).toBe(false);
    expect(read.textFiles.has('/brand/billett-logo.svg')).toBe(true);
    expect(read.textFiles.has('/assets/site.css')).toBe(true);
  });
});

describe('the HTML tokenizer', () => {
  it('ends a tag where a browser does: a quote opens a value only right after "="', () => {
    const doc = '<img alt=a"b><p>From $140</p><span title="x">y</span>';
    expect(startTags(doc).map((t) => t.name)).toEqual(['img', 'p', 'span']);
    expect(startTags(doc)[0]?.attrs.alt).toBe('a"b');
    expect(visibleText(doc)).toBe('From $140 y');
    expect(startTags('<p class "x>y">z')[0]?.attrs).toEqual({ class: '', '"x': '' });
    expect(visibleText('<p class "x>y">z')).toBe('y">z');
  });

  it('reads a title or textarea body as text, comments and tags included', () => {
    // The title ends at its first end tag, so the rest shows as text after it.
    expect(visibleText('<title>Hi <!-- </title> --> $140</title>')).toBe('Hi <!-- --> $140');
    expect(visibleText('<title>Hi <b>x</b></title>')).toBe('Hi <b>x</b>');
    expect(visibleText('<textarea><!-- $140 --></textarea>')).toBe('<!-- $140 -->');
    expect(visibleText('<svg><title>Pic <b>x</b></title></svg>')).toBe('Pic x');
  });

  it('reads CDATA as text, and ends comments as browsers do', () => {
    expect(visibleText('<svg><text><![CDATA[From $140]]></text></svg>')).toBe('From $140');
    expect(visibleText('a<!-->b<!--->c<!-- x --!>d')).toBe('abcd');
    expect(visibleText('<script>var a = "</p>";</script>e')).toBe('e');
  });

  it('reads everything after a tag left open at the end', () => {
    expect(visibleText('a <img alt="x')).toBe('a <img alt="x');
  });

  it('ends a script body where a browser does, past "</script>" after "<!--" and "<script"', () => {
    const S = '<script src="/assets/waitlist.js">';
    const hide = (text: string) => `${S}<!--<script></script>${text}${S}--></script>`;
    expect(visibleText(`<p>Tick${hide('junk')}Pick</p>`)).toBe('TickPick');
    expect(visibleText(`<p>Seats from $${hide('Philadelphia ')}76${hide('ers')} tonight</p>`)).toBe('Seats from $76 tonight');
    // Each is one script, then "z", as Chromium builds it.
    for (const doc of [
      '<script><!--</script>z',
      '<script><!-->x</script>z',
      '<script><!--->x</script>z',
      '<script><!--<script>-->x</script>z',
      '<script><!--<script></script>x</script>z',
      '<script><!--<SCRIPT/></Script >x</SCRIPT>z',
      '<script><!--<script\n>--!></script>x</script>z',
      '<script><!--<scripts></script>z',
      '<script><!--<script -->x</script>z',
      '<script><!--<script>- -></script>-- ></script>z',
      '<script><!--<script>-<-></script>x</script>z',
      '<script>a<!--b-->c<script></script>z',
      '<script><!--<script><!--</script>--></script>z',
      '<script>x<!-<script></script>z',
    ]) {
      expect(visibleText(doc), doc).toBe('z');
    }
    expect(visibleText('<p>a</p><script><!--<script></script>b')).toBe('a');
    expect(visibleText('<style><!--<script></style>z')).toBe('z');
  });

  it('matches elements in one pass, an unclosed <li> included', () => {
    const many = `<ol>${'<li>x'.repeat(20000)}</ol>`;
    const t = Date.now();
    expect(elementRanges(many, (tag) => tag.name === 'li')).toHaveLength(20000);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('reads input values of every kind, list starts and positions', () => {
    expect(readableAttributes('<input type="text" value="From $140"><input type="hidden" value="v"><ol start="37"><li value="5">x</li></ol>')).toEqual(['From $140', 'v', '37', '5']);
    expect(readableAttributes('<meta itemprop="position" content="2"><meta name="msapplication-TileColor" content="#0071e3">')).toEqual([]);
  });
});

describe('markup that reads differently', () => {
  it('blocks comments, CDATA, a tag left open, RDFa, style attributes and odd elements on generated pages', () => {
    const open = page();
    expect(unclosedTag(`${open.html}<img alt="x`)).toBeGreaterThan(0);
    expect(checks(findings([{ ...open, html: `${open.html}<img alt="x` }]))).toEqual(['markup']);
    for (const body of ['<!-- note -->', '<svg><text><![CDATA[x]]></text></svg>', '<p property="name">x</p>', '<div typeof="Event">x</div>', '<p style="color:red">x</p>', '<xmp>x</xmp>', '<div/>x</div>', '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Thing","name":"<!--"}</script>', '<meta property="og:title" content="x">']) {
      expect(checks(findings([page({ body })])), body).toContain('markup');
    }
    expect(findings([page({ head: '<meta property="og:title" content="x">', body: '<svg viewBox="0 0 1 1"><path d="M0 0"/></svg><br/>' })])).toEqual([]);
  });

  it('reads the text a script swallows as a browser does, and blocks a script that loads a file and has a body', () => {
    const S = '<script src="/assets/waitlist.js">';
    const hide = (text: string) => `${S}<!--<script></script>${text}${S}--></script>`;
    // A browser shows "TickPick" and "Seats from $76 tonight": one script swallows each hidden part.
    expect(checks(findings([page({ body: `<p>Tick${hide('junk')}Pick</p>` })]))).toEqual(['marketplace', 'markup']);
    expect(checks(findings([page({ body: `<p>Seats from $${hide('Philadelphia ')}76${hide('ers')} tonight</p>` })]))).toEqual(['markup', 'number', 'price']);
    // The name check reads the page as a browser shows it too, with structured data out from between the words.
    const ld = '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Thing"}</script>';
    expect(checks(findings([page({ body: `<p>Tick${ld}Pick</p>` })]))).toEqual(['marketplace']);
    expect(checks(findings([page({ body: `<p>Seat<b>${ld}</b>Geek</p>` })]))).toEqual(['marketplace']);
    // A script that loads a file runs that file, never its body.
    for (const body of [`${S}var x = 1;</script>`, `${S}<!-- --></script>`, `${S}<!--</script>`, '<script src="/assets/waitlist.js" defer>x</script>']) {
      const found = findings([page({ body })]);
      expect(checks(found), body).toEqual(['markup']);
      expect(found.some((f) => f.message.includes('a <script> that loads a file and has a body')), body).toBe(true);
    }
    // "<!--" or "<script" in any script body, whatever its type.
    for (const body of [`${S}<!-- --></script>`, '<script type="text/plain"><!-- x --></script>', '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Thing","name":"<script"}</script>']) {
      expect(findings([page({ body })]).some((f) => f.message.includes('"<!--" or "<script" inside a script')), body).toBe(true);
    }
    // Space alone in a script that loads a file is nothing.
    expect(findings([page({ body: '<script src="/assets/waitlist.js" defer>\n  </script>' })])).toEqual([]);
  });
});

describe('numbers in words, and spelled prices', () => {
  it('blocks numbers written as words from two up', () => {
    for (const text of ['They won seven titles.', 'Forty-one home games.', 'Thousands of fans.', 'a dozen games', 'Two seats together']) {
      expect(checks(findings([page({ body: `<p>${text}</p>` })])), text).toEqual(['number']);
    }
  });

  it('allows "one", "half", and number words inside sourced names in any letter case', () => {
    expect(findings([page({ body: '<p>One of the best seats. The second half.</p>' })])).toEqual([]);
    expect(findings([page({ body: '<p>Twenty One Pilots</p>' })], { ctx: { tracedStrings: ['Twenty One Pilots'] } })).toEqual([]);
    expect(findings([page({ body: '<p>GOLDEN 1 CENTER</p>' })])).toEqual([]);
  });

  it('blocks a spelled price even next to a sourced name, with any dash, or in USD', () => {
    for (const text of ['Fifty Bucks', 'fifty‐dollar seats', 'twenty USD', 'forty‑five dollars']) {
      expect(checks(findings([page({ body: `<p>${text}</p>` })], { ctx: { tracedStrings: ['Bucks', 'Golden 1 Center'] } })), text).toContain('price');
    }
    expect(findings([page({ body: '<p>Milwaukee Bucks</p>' })], { ctx: { tracedStrings: ['Milwaukee Bucks', 'Bucks'] } })).toEqual([]);
  });

  it("allows Billett's own number as pages write it once the text line is open, and no other", () => {
    const sms = '<a href="sms:+12255448890?&body=Hi%20Billett">Text Billett</a>';
    for (const n of ['+1 (225) 544-8890', '(225) 544-8890', '225-544-8890', '225.544.8890']) {
      expect(findings([page({ body: `${sms}<p>Text ${n}</p>`, form: '' })], { ctx: { cta: 'text' } }), n).toEqual([]);
      // While the call to action is the waitlist, the line is not open yet.
      expect(checks(findings([page({ body: `<p>Questions? Text ${n}.</p>` })])), n).toEqual(['cta']);
    }
    expect(checks(findings([page({ body: '<p>Text (225) 544-8891</p>' })]))).toEqual(['number']);
    expect(checks(findings([page({ head: '<meta name="description" content="Text Billett at 225-544-8890">' })]))).toEqual(['cta']);
  });
});

describe('marketplace names, harder cases', () => {
  it('blocks names joined by any dash, a middle dot, or an encoded space, and lookalike letters', () => {
    for (const text of ['Stub‐Hub', 'Stub&hyphen;Hub', 'Seat·Geek', 'Live‑Nation', 'SеatGeek', 'StubΗub']) {
      expect(checks(marketplaceFindings('/x', `<p>${text}</p>`)), text).toEqual(['marketplace']);
    }
    expect(checks(marketplaceFindings('/x', '<img src="data:image/svg+xml,%3Csvg%3E%3Ctext%3EStub%20Hub%3C/text%3E%3C/svg%3E">'))).toEqual(['marketplace']);
  });

  it('reads banned sites token by token, quickly, on any input', () => {
    expect(checks(marketplaceFindings('/x', 'see www.stubhub.com.'))).toEqual(['marketplace']);
    // (The name StubHub itself is still a finding; these are not its site.)
    expect(marketplaceFindings('/x', 'notstubhub.com stubhub.com-x').filter((f) => f.message.includes('site'))).toEqual([]);
    const t = Date.now();
    marketplaceFindings('/x', `${'a.'.repeat(60000)}x ${'9'.repeat(60000)}`);
    expect(Date.now() - t).toBeLessThan(2000);
  });

  it('blocks a landing page link to a marketplace host hidden by a tab, a line break or a backslash', () => {
    const landing = (extra: string) => ({ ...LANDING, html: LANDING.html.replace('<h1>', `${extra}<h1>`) });
    for (const href of ['https://tick&#9;etmaster.com/', 'https://tick&#10;etmaster.com/', 'https://a&Tab;xs.com/', 'https:\\\\axs.com\\x']) {
      expect(checks(findings([], { landing: landing(`<a href="${href}">x</a>`) })), href).toEqual(['marketplace']);
    }
  });
});

describe('structured data, more cases', () => {
  const ld = (json: object) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...json })}</script>`;

  it('reads a copyright year as the footer does', () => {
    const org = (copyrightYear: number) => ld({ '@type': 'Organization', name: 'Billett', copyrightYear });
    expect(findings([page({ head: org(2026) })])).toEqual([]);
    expect(checks(findings([page({ head: org(2025) })]))).toEqual(['number']);
  });

  it("reads schema.org's own terms as vocabulary, not links", () => {
    expect(findings([page({ head: ld({ '@type': 'SportsEvent', name: 'Game', eventStatus: 'https://schema.org/EventScheduled' }) })])).toEqual([]);
  });

  it('allows list positions that run 1, 2, 3 and picture sizes; blocks positions that do not', () => {
    const list = (positions: number[]) => ld({ '@type': 'BreadcrumbList', itemListElement: positions.map((position) => ({ '@type': 'ListItem', position, name: 'Teams', item: `${SITE.origin}/` })) });
    expect(findings([page({ head: list([1, 2]) })])).toEqual([]);
    expect(checks(findings([page({ head: list([1, 37]) })]))).toEqual(['number']);
    expect(findings([page({ head: ld({ '@type': 'Organization', name: 'Billett', logo: { '@type': 'ImageObject', url: `${SITE.origin}/brand/billett-logo-512.png`, width: 512, height: '512' } }) })], { binary: ['/brand/billett-logo-512.png'] })).toEqual([]);
  });

  it('treats a page about an event as an event page, but not a hub that lists games', () => {
    const games = { event: [{ '@type': 'SportsEvent', name: 'Game' }] };
    expect(findings([page({ robots: 'index,follow', head: ld({ '@type': 'SportsTeam', name: 'Team', ...games }) })])).toEqual([]);
    expect(checks(findings([page({ robots: 'index,follow', head: ld({ '@type': 'WebPage', name: 'Game', mainEntity: { '@type': 'SportsEvent', name: 'Game' } }) })]))).toEqual(['event']);
    expect(checks(findings([page({ robots: 'index,follow', head: ld({ '@graph': [{ '@type': 'SportsEvent', name: 'Game' }] }) })]))).toEqual(['event']);
  });
});

describe('the landing page, every reading of it', () => {
  const landing = (extra: string) => ({ ...LANDING, html: LANDING.html.replace('<h1>', `${extra}<h1>`) });

  it('pins prices in scripts, structured data, styles, input values and inline pictures too', () => {
    for (const extra of ['<img alt="" src="data:image/svg+xml,%3Csvg xmlns=%22http://www.w3.org/2000/svg%22%3E%3Ctext%3E%2499%3C/text%3E%3C/svg%3E">', '<script>el.textContent = "From $99"</script>', '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Thing","name":"$99 seats"}</script>', '<style>.x::after{content:"$99"}</style>', '<input value="$99">', '<img src="data:image/svg+xml,%3Csvg%3E%3Ctext%3E$99%3C/text%3E%3C/svg%3E" alt="">']) {
      expect(checks(findings([], { landing: landing(extra) })), extra).toEqual(['price']);
    }
    expect(findings([], { landing: landing('<script>show("$109", "$218")</script>') })).toEqual([]);
  });
});

describe('the call to action, more cases', () => {
  it('allows several waitlist forms, and blocks a second call to action while cta is "waitlist"', () => {
    expect(findings([page({ body: FORM.replace('id="join"', 'id="join-2"') })])).toEqual([]);
    expect(checks(findings([page({ body: '<a href="https://app.billett.app/signup">Sign up</a>' })]))).toEqual(['cta']);
    expect(checks(findings([page({ body: '<form data-waitlist data-endpoint="https://app.billett.app/waitlist"><input type="tel"></form>' })]))).toEqual(['cta']);
  });
});

describe('style sheets, more cases', () => {
  const css = (rule: string) => findings([page()], { extra: { '/assets/site.css': rule } });

  it('checks @import, image-set() and written addresses, and blocks counters', () => {
    expect(checks(css('@import "https://example.com/x.css";'))).toEqual(['link']);
    expect(checks(css('.x { background: image-set("https://example.com/a.png" 1x); }'))).toEqual(['link', 'markup']);
    expect(checks(css('ol li::before { content: counter(item); }'))).toEqual(['markup']);
    expect(checks(css('@counter-style x { system: cyclic; symbols: "*"; }'))).toEqual(['markup']);
  });
});

describe('other published text files', () => {
  it('reads llms.txt, Markdown, sitemaps, robots.txt and SVG for prices, numbers and placeholders', () => {
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\nFans save 37% on average.\n' } }))).toEqual(['number']);
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\nSeats from $140.\n' } }))).toContain('price');
    expect(checks(findings([page()], { extra: { '/notes.md': 'TODO: write this' } }))).toEqual(['placeholder']);
    expect(findings([page()], { extra: { '/llms.txt': '# Billett\n- [Golden 1 Center](https://billett.app/teams/example/): a venue\n- [Teams](/teams/example/ "Every team")\n' } })).toEqual([]);
    const sitemap = (extra: string) => `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${SITE.origin}/</loc><lastmod>2026-12-05</lastmod></url>${extra}</urlset>`;
    expect(findings([page()], { extra: { '/sitemap.xml': sitemap('') } })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/sitemap.xml': sitemap('<note>Over 500 teams</note>') } }))).toEqual(['number']);
    expect(findings([page()], { extra: { '/robots.txt': 'User-agent: *\nAllow: /\nDisallow: /tmp2/\n' } })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/robots.txt': '# Welcome, 8 bots\nUser-agent: *\nAllow: /\n' } }))).toEqual(['number']);
    expect(checks(findings([page()], { extra: { '/assets/badge.svg': '<svg><text x="1" y="2">From $140</text></svg>' } }))).toContain('price');
  });

  it('blocks a price in the site script, and any text file of a kind with no reader', () => {
    expect(checks(findings([page()], { extra: { '/assets/other.js': 'el.textContent = "From $140";' } }))).toEqual(['price']);
    expect(checks(findings([page()], { extra: { '/data.json': '{"a": 1}' } }))).toEqual(['file']);
    expect(checks(findings([page()], { extra: { '/teams/x.js': 'var a = 1;' } }))).toEqual(['file']);
    expect(findings([page()], { extra: { '/.nojekyll': '' } })).toEqual([]);
  });

  it("holds the landing page's own files to the demo figures, not the number check", () => {
    expect(findings([page()], { extra: { '/brand/x.svg': '<svg><text>38 x 38, $109</text></svg>', '/CNAME': 'billett.app\n' } })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/brand/x.svg': '<svg><text>$99</text></svg>' } }))).toEqual(['price']);
  });
});

describe('unfilled slots, ordinals and lookalikes', () => {
  it('blocks the slots a draft or template leaves', () => {
    for (const text of ['Tickets for [Team Name] at [Venue]', 'Doors open [insert time].', 'Catch {team} at {venue}', 'Game on Invalid Date', 'Save Infinity% today', 'Section XX, Row XX', 'Hello %s, your seats', 'TK: add a quote here']) {
      expect(checks(findings([page({ body: `<p>${text}</p>` })])), text).toContain('placeholder');
    }
    expect(checks(findings([page({ title: '[Team Name] tickets' })]))).toContain('placeholder');
    expect(checks(findings([page()], { extra: { '/guide.md': 'Arrive early at [Venue Name].\n' } }))).toEqual(['placeholder']);
  });

  it('counts ordinals from "fourth" up, and "twice", as numbers; not "first", "second" or "third"', () => {
    for (const text of ['They are chasing a fifth title.', 'A seventh straight win at home.', 'Their tenth season.', 'They have won it twice.', 'The twenty-fifth season.']) {
      expect(checks(findings([page({ body: `<p>${text}</p>` })])), text).toEqual(['number']);
    }
    expect(findings([page({ body: '<p>The first game, the second half, the third period.</p>' })])).toEqual([]);
    expect(findings([page({ body: '<p>Fifth Third Park</p>' })], { ctx: { tracedStrings: ['Fifth Third Park'] } })).toEqual([]);
  });

  it('reads lookalike letters as the Latin ones in the price, number and placeholder checks', () => {
    expect(checks(findings([page({ body: '<p>They won sеven titles.</p>' })]))).toEqual(['number']);
    expect(checks(findings([page({ body: '<p>Тhirty years of games.</p>' })]))).toEqual(['number']);
  });

  it('reads one Bucks game and the second half off the bench as no price; ten bucks and half off still are', () => {
    const bucks = { ctx: { tracedStrings: ['Milwaukee Bucks', 'Bucks'] } };
    expect(findings([page({ body: '<p>Catch just one Bucks game this year.</p>' })], bucks)).toEqual([]);
    expect(findings([page({ body: '<p>He came on in the second half off the bench.</p>' })])).toEqual([]);
    expect(checks(findings([page({ body: '<p>Seats for one buck.</p>' })], bucks))).toEqual(['price']);
    expect(checks(findings([page({ body: '<p>Half off the face value.</p>' })]))).toEqual(['price']);
  });

  it('blocks a price with its currency after the number', () => {
    for (const text of ['From 99 € today', '99€', '99 euros', '40 GBP']) {
      expect(checks(findings([page({ body: `<p>${text}</p>` })])), text).toContain('price');
    }
    const landing = { ...LANDING, html: LANDING.html.replace('<h1>', '<p>From 99 €</p><h1>') };
    expect(checks(findings([], { landing }))).toEqual(['price']);
  });

  it('reads a meta description even when it looks like a link, and a position only on a bare itemprop', () => {
    expect(checks(findings([page({ head: '<meta name="description" content="https://billett.app/{{team}}">' })]))).toContain('placeholder');
    expect(checks(findings([page({ head: '<meta name="description" itemprop="position" content="7">' })]))).toContain('number');
  });
});

describe('text a browser joins', () => {
  it('reads any tag but a block as joining the words around it', () => {
    const found = findings([page({ body: '<p>Buy on Tick<x>Pick</x> or Game<ruby>time</ruby> for fif<ruby>ty</ruby> dollars, ha<ruby>lf</ruby> off. TO<x>DO</x></p>' })]);
    expect(checks(found)).toEqual(['marketplace', 'markup', 'number', 'placeholder', 'price']);
    for (const body of ['<p>Tick<img alt="" src="/favicon.ico">Pick</p>', '<p>Tick<svg width="0" height="0"></svg>Pick</p>', '<p>Tick<input type="hidden">Pick</p>']) {
      expect(checks(findings([page({ body })])), body).toContain('marketplace');
    }
    // A block, a line break or a table cell parts them, as a browser does.
    for (const body of ['<ul><li>Golden State</li><li>Warriors</li></ul>', '<p>Text Billett<br>the teams you follow.</p>', '<table><tr><td>Golden 1 Center</td><td>Pacific Division</td></tr></table>']) {
      expect(findings([page({ body })]), body).toEqual([]);
    }
  });

  it('reads names and the text line with every tag joined too: a style sheet can show two blocks in a row', () => {
    // A block in a row is markup; its words are still read side by side.
    expect(checks(findings([page({ body: '<div class="pill"><span>Tick</span><p>Pick</p></div>' })]))).toEqual(['marketplace', 'markup']);
    expect(checks(findings([page({ body: '<div class="pill"><span>(225) 544</span><p>-8890</p></div>' })]))).toEqual(['cta', 'markup', 'number']);
    // A row drops the spaces between its items: "TO DO" in two spans shows "TODO".
    expect(checks(findings([page({ body: '<a class="nav-cta" href="#join"><span>TO</span> <span>DO</span></a>' })]))).toEqual(['placeholder']);
    expect(findings([page({ body: '<a class="nav-cta" href="#join"><span>Join</span> <span>the waitlist</span></a>' })])).toEqual([]);
  });

  it('reads number words with pictures and controls joined too, and digits and sourced names with them parting the words', () => {
    const LOGO = { '/brand/billett-logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>' };
    const none = '<svg width="0" height="0"></svg>';
    for (const [body, word] of [
      ['<p>Se<img src="/brand/billett-logo.svg" alt="" width="0" height="0">ven titles in a row.</p>', 'Seven'],
      [`<p>Se${none}ven titles in a row.</p>`, 'Seven'],
      ['<p>Se<input type="hidden">ven titles in a row.</p>', 'Seven'],
      ['<p>Se<audio></audio>ven titles in a row.</p>', 'Seven'],
      [`<p>Champions tw${none}ice.</p>`, 'twice'],
      [`<p>Save o${none}ne per${none}cent.</p>`, 'one percent'],
    ] as const) {
      const found = findings([page({ body })], { extra: LOGO }).filter((f) => f.check === 'number');
      expect(found.length, body).toBe(1);
      expect(found[0]?.message, body).toContain(`"${word}"`);
    }
    // A picture at a sourced name's edge leaves the name whole; digits around one are read apart.
    expect(findings([page({ body: `<p>Fifth Third Park${none}Orlando</p>` })], { ctx: { tracedStrings: ['Fifth Third Park'] } })).toEqual([]);
    expect(findings([page({ body: `<p>Fifth Third ${none}Park and Se${none}ven Oaks</p>` })], { ctx: { tracedStrings: ['Fifth Third Park', 'Seven Oaks'] } })).toEqual([]);
    expect(findings([page({ body: '<p>Golden 1 Center<img src="/brand/billett-logo.svg" alt="">Sacramento, and Golden 1<img src="/brand/billett-logo.svg" alt="">Center</p>' })], { extra: LOGO })).toEqual([]);
    // A sized picture shows the words on each side as words of their own.
    expect(checks(findings([page({ body: '<p>Billett<img src="/brand/billett-logo.svg" alt="">seven titles</p>' })], { extra: LOGO }))).toEqual(['number']);
  });

  it('reads a long run of number words, and of words split by pictures, quickly', () => {
    for (const body of [`<p>${'seven '.repeat(10000)}</p>`, `<p>${'Se<svg width="0" height="0"></svg>ven '.repeat(5000)}</p>`, `<p>${'o<svg width="0" height="0"></svg>ne per<svg width="0" height="0"></svg>cent '.repeat(5000)}</p>`]) {
      const t = Date.now();
      expect(checks(findings([page({ body })])), body.slice(0, 40)).toEqual(['number']);
      expect(Date.now() - t, body.slice(0, 40)).toBeLessThan(1000);
    }
    // A number in words longer than the reader takes at once is still a price.
    expect(checks(findings([page({ body: `<p>${'seven '.repeat(40)}dollars</p>` })]))).toEqual(['number', 'price']);
  });

  it('flags elements a browser shows its own way: unknown ones, ruby, and the class the waitlist script sets', () => {
    for (const body of ['<p>Seats <x-deal>now</x-deal></p>', '<p><big>Seats</big></p>', '<p><font color="white">Seats</font></p>', '<p><ruby>Seats<rt>now</rt></ruby></p>', '<div class="pill done"><span class="send">q</span></div>']) {
      expect(checks(findings([page({ body })])), body).toEqual(['markup']);
    }
  });
});

describe('the site\'s style sheets and scripts', () => {
  it('are pinned: each changes, and another is published, only with a merge that writes its sha256', () => {
    expect(Object.keys(ASSET_SHA256).sort()).toEqual(ASSET_FILES.map((f) => `/assets/${f}`).sort());
    for (const name of ASSET_FILES) {
      const text = readFileSync(path.join(root, 'seo', 'assets', name), 'utf8');
      expect(sha256(text.replace(/\r\n?/g, '\n')), name).toBe(ASSET_SHA256[`/assets/${name}`]);
      // Here a rule that hides text.
      const changed = `${text}\n.aside { display: none; }`;
      const found = findings([page()], { extra: { [`/assets/${name}`]: changed }, ctx: { assetSha256: { ...ASSET_SHA256, '/assets/waitlist.js': sha256('// waitlist') } } });
      expect(found.find((f) => f.check === 'file' && f.where === `/assets/${name}`)?.message, name).toContain(sha256(changed));
    }
    for (const file of ['/assets/extra.js', '/assets/print.css', '/teams/x.css', '/terms/x.mjs']) {
      const found = findings([page()], { extra: { [file]: '/* new */' }, ctx: { assetSha256: { '/assets/waitlist.js': sha256('// waitlist') } } });
      expect(found.map((f) => [f.check, f.where]), file).toContainEqual(['file', file]);
    }
  });
});

describe('markup a browser reads its own way, more cases', () => {
  it('blocks <noscript>, event handlers and microdata', () => {
    expect(checks(findings([page({ body: '<noscript><i class="</noscript><p>Seats from $99</p>"></i></noscript>' })]))).toContain('markup');
    expect(checks(findings([page({ body: '<noscript><p>Turn on scripts.</p></noscript>' })]))).toEqual(['markup']);
    for (const body of ['<p onclick="location.href=\'sms:+12255448890\'">Deals</p>', '<img src="/" alt="" onload="this.after(\'Seats\')">', '<p ONMOUSEOVER="x()">Deals</p>']) {
      expect(checks(findings([page({ body })])), body).toEqual(['markup']);
    }
    expect(checks(findings([page({ body: '<div itemscope itemtype="https://schema.org/SportsEvent"><span itemprop="name">Game</span></div>' })]))).toEqual(['markup']);
  });

  it('reads the words an inline SVG picture draws', () => {
    const svg = (text: string) => `<svg xmlns='http://www.w3.org/2000/svg'><text>${text}</text></svg>`;
    const pct = (text: string) => `data:image/svg+xml,${encodeURIComponent(svg(text))}`;
    const b64 = (text: string) => `data:image/svg+xml;base64,${Buffer.from(svg(text)).toString('base64')}`;
    // Each is markup too: a picture draws shapes only.
    expect(checks(findings([page({ body: `<img src="${pct('Seats from $99')}" alt="">` })]))).toEqual(['markup', 'number', 'price']);
    expect(checks(findings([page({ body: `<img src="${b64('Over 500 fans')}" alt="">` })]))).toEqual(['markup', 'number']);
    expect(checks(findings([page({ body: `<video poster="${pct('{{team}}')}"></video>` })]))).toEqual(['markup', 'placeholder']);
    // An empty <text> is still not a shape; a picture of shapes passes.
    expect(checks(findings([page({ body: `<img src="${pct('')}" alt="">` })]))).toEqual(['markup']);
    expect(findings([page({ body: `<img src="data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg'><rect width='1' height='1'/></svg>")}" alt="">` })])).toEqual([]);
  });

  it('reads data: pictures wrapped over several lines, and words after a picture', () => {
    const named = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><text>Buy on StubHub</text></svg>").toString('base64');
    const wrapped = named.replace(/(.{76})/g, '$1\n');
    expect(checks(findings([page({ body: `<img src="data:image/svg+xml;base64,${wrapped}" alt="">` })]))).toContain('marketplace');
    expect(checks(findings([page({ body: '<img src="data:image/svg+xml,%3Csvg%3E%3Ctext%3EStub\nHub%3C/text%3E%3C/svg%3E" alt="">' })]))).toContain('marketplace');
    expect(checks(findings([page({ body: '<p>data:image/png;base64, Compare with StubHub</p>' })]))).toContain('marketplace');
    const landing = { ...LANDING, html: LANDING.html.replace('<h1>', '<img src="data:image/svg+xml,%3Csvg%3E\n%3Ctext%3E$99%3C/text%3E%3C/svg%3E" alt=""><h1>') };
    expect(checks(findings([], { landing }))).toEqual(['price']);
  });
});

describe('links, more cases', () => {
  it('reads a meta refresh with or without "url="', () => {
    for (const content of ['0; https://bit.ly/x', '0, https://bit.ly/x', "3; URL='https://bit.ly/x'"]) {
      expect(checks(findings([page({ head: `<meta http-equiv="refresh" content="${content}">` })])), content).toEqual(['link']);
    }
    expect(checks(findings([page({ head: '<meta http-equiv="refresh" content="0; https://app.billett.app/signup">' })]))).toEqual(['cta']);
  });

  it('checks SVG xlink:href links and <image src>', () => {
    const svg = (inner: string) => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" aria-hidden="true">${inner}</svg>`;
    // An <a> in SVG is not a shape: markup too.
    expect(checks(findings([page({ body: svg('<a xlink:href="https://example.com/"><rect width="1" height="1"/></a>') })]))).toEqual(['link', 'markup']);
    expect(checks(findings([page({ body: svg('<a xlink:href="https://app.billett.app/signup"><rect width="1" height="1"/></a>') })]))).toEqual(['cta', 'markup']);
    expect(checks(findings([page({ body: svg('<a xlink:href="/teams/no-such-team/"><rect width="1" height="1"/></a>') })]))).toEqual(['link', 'markup']);
    // A browser reads <image> as <img>; pages write <img>.
    expect(checks(findings([page({ body: '<image src="https://example.com/a.png">' })]))).toEqual(['link', 'markup']);
  });

  it('lets a page warm up the waitlist and load its script however its address is written', () => {
    expect(findings([page({ head: '<link rel="preconnect" href="https://app.billett.app"><link rel="dns-prefetch" href="https://app.billett.app/">' })])).toEqual([]);
    expect(checks(findings([page({ head: '<link rel="preconnect prefetch" href="https://app.billett.app/signup">' })]))).toEqual(['cta']);
    for (const src of ['/assets/waitlist.js?v=2', 'https://billett.app/assets/waitlist.js', 'https://www.billett.app/assets/waitlist.js']) {
      const p = page();
      p.html = p.html.replace('src="/assets/waitlist.js"', `src="${src}"`);
      expect(findings([p]), src).toEqual([]);
    }
    const away = page();
    away.html = away.html.replace('src="/assets/waitlist.js"', 'src="https://example.com/assets/waitlist.js"');
    expect(checks(findings([away]))).toEqual(['cta', 'link', 'markup']);
  });
});

describe('event pages, more cases', () => {
  const ld = (data: object) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...data })}</script>`;
  it('knows the kinds of Event whose names do not end in "Event", and a page about one', () => {
    for (const data of [{ '@type': 'Festival', name: 'x' }, { '@type': 'EventSeries', name: 'x' }, { '@type': 'WebPage', mainEntity: { '@type': 'Hackathon', name: 'x' } }, { '@type': 'Article', about: { '@type': 'SportsEvent', name: 'x' } }, { '@type': 'schema:Festival', name: 'x' }]) {
      expect(checks(findings([page({ path: '/guides/x/', type: 'guide', robots: 'index,follow', head: ld(data) })])), JSON.stringify(data)).toEqual(['event']);
    }
    expect(findings([page({ path: '/guides/x/', type: 'guide', robots: 'noindex,follow', head: ld({ '@type': 'Festival', name: 'x' }) })])).toEqual([]);
    expect(findings([page({ path: '/guides/x/', type: 'guide', robots: 'index,follow', head: ld({ '@type': 'Article', about: { '@type': 'SportsTeam', name: 'x' } }) })])).toEqual([]);
  });
});

describe('structured data a machine reads', () => {
  const ld = (data: object) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...data })}</script>`;
  it('leaves out speakable selectors and picture sizes, but reads a price hidden in one', () => {
    expect(findings([page({ head: ld({ '@type': 'WebPage', name: 'x', speakable: { '@type': 'SpeakableSpecification', cssSelector: ['h1', '.lede'], xpath: ['/html/body/h2[1]'] } }) })])).toEqual([]);
    expect(findings([page({ head: ld({ '@type': 'WebPage', name: 'x', image: { '@type': 'ImageObject', url: `${SITE.origin}/brand/billett-logo-512.png`, width: '1024 px', height: { '@type': 'QuantitativeValue', value: 512, unitCode: 'E37' } } }) })], { binary: ['/brand/billett-logo-512.png'] })).toEqual([]);
    expect(checks(findings([page({ head: ld({ '@type': 'WebPage', name: 'x', image: { '@type': 'ImageObject', width: { '@type': 'QuantitativeValue', value: 512, unitCode: 'CMT' } } }) })]))).toEqual(['number']);
    expect(checks(findings([page({ head: ld({ '@type': 'WebPage', name: 'x', speakable: { '@type': 'SpeakableSpecification', cssSelector: ['h1 $99'] } }) })]))).toContain('price');
  });
});

describe('published text files, more cases', () => {
  it('holds the links in llms.txt and Markdown to where a page may link, and to the call to action', () => {
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\nMore at https://example.com/deals\n' } }))).toEqual(['link']);
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\n- [More](https://example.com/)\n' } }))).toEqual(['link']);
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\n- [Old page](/teams/gone/)\n' } }))).toEqual(['link']);
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\nSign up: https://app.billett.app/signup\n' } }))).toEqual(['cta']);
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\nText us: sms:+12255448890\n' } }))).toEqual(['cta']);
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\nText (225) 544-8890 for deals.\n' } }))).toEqual(['cta']);
    expect(findings([page()], { extra: { '/llms.txt': `# Billett\n- [Join the waitlist](${SITE.waitlistUrl})\n[home]: https://billett.app/ "Billett"\n` } })).toEqual([]);
  });

  it('passes numbered steps that run 1, 2, 3 and a crawl delay; blocks numbers out of order', () => {
    expect(findings([page()], { extra: { '/llms.txt': '# How it works\n1. Pick your teams.\n2. Get a text.\n   1. Say yes.\n   2. Get seats.\n3. Go.\n\n1. Again.\n' } })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/llms.txt': '# Billett\n3. Pick your teams.\n' } }))).toEqual(['number']);
    expect(findings([page()], { extra: { '/robots.txt': 'User-agent: *\nCrawl-delay: 10\nAllow: /\n' } })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/robots.txt': 'User-agent: *\nCrawl-delay: 10 seconds, 8 bots\n' } }))).toEqual(['number']);
  });

  it('reads sitemap values that are not links, dates or priorities', () => {
    const sitemap = (extra: string) => `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"><url><loc>${SITE.origin}/</loc>${extra}</url></urlset>`;
    expect(findings([page()], { extra: { '/sitemap.xml': sitemap(`<lastmod>2026-12-05T10:00:00+00:00</lastmod><priority>0.8</priority><changefreq>weekly</changefreq><image:image><image:loc>${SITE.origin}/brand/billett-logo-1024.png</image:loc></image:image>`) }, binary: ['/brand/billett-logo-1024.png'] })).toEqual([]);
    expect(checks(findings([page()], { extra: { '/sitemap.xml': sitemap('<lastmod>undefined</lastmod>') } }))).toEqual(['placeholder']);
    expect(checks(findings([page()], { extra: { '/sitemap.xml': sitemap('<priority>5</priority>') } }))).toEqual(['number']);
    expect(checks(findings([page()], { extra: { '/sitemap.xml': sitemap('<image:image><image:loc>https://example.com/a.png</image:loc></image:image>') } }))).toEqual(['link']);
    const attributed = `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc id="x">${SITE.origin}/teams/no-such-team/</loc></url></urlset>`;
    expect(checks(findings([page()], { extra: { '/sitemap.xml': attributed } }))).toEqual(['sitemap']);
  });

  it('reads only .html and .htm files as pages: an .xhtml or .xht file, which a browser reads as XML, is a finding', () => {
    // Read as XML, an element in another namespace has no style, so its <p>s part nothing: a browser shows "Buy on TickPick tonight".
    const xhtml = '<?xml version="1.0" encoding="UTF-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>Fans</title></head><body><h1>Fans</h1><div xmlns="urn:x-billett"><p>Buy on Tick</p><p>Pick tonight.</p></div></body></html>';
    for (const file of ['/teams/example/fans.xhtml', '/teams/example/fans.xht', '/teams/example/FANS.XHTML']) {
      const found = findings([page()], { extra: { [file]: xhtml } });
      expect(found.map((f) => `${f.check} ${f.where}`), file).toEqual([`file ${file}`]);
      expect(found[0]?.message, file).toContain('write .html');
    }
    // With a NUL byte, or typed as a page, it is a finding too.
    expect(findings([page()], { binary: ['/teams/example/fans.xhtml'] }).map((f) => `${f.check} ${f.where}`)).toEqual(['file /teams/example/fans.xhtml']);
    expect(findings([page(), page({ path: '/teams/example/fans.xhtml', title: 'Fans', h1: 'Fans' })]).map((f) => `${f.check} ${f.where}`)).toContain('file /teams/example/fans.xhtml');
    // readSite reads them as files, not pages; an .htm file is a page.
    const dir = outDir();
    mkdirSync(path.join(dir, 'teams'), { recursive: true });
    writeFileSync(path.join(dir, 'index.html'), LANDING.html);
    for (const name of ['fans.xhtml', 'fans.xht', 'fans.htm', 'fans.HTML']) writeFileSync(path.join(dir, 'teams', name), xhtml);
    const read = readSite(dir);
    expect(read.pages.map((p) => p.path).sort()).toEqual(['/', '/teams/fans.HTML', '/teams/fans.htm']);
    expect([...read.textFiles.keys()].sort()).toEqual(['/index.html', '/teams/fans.HTML', '/teams/fans.htm', '/teams/fans.xht', '/teams/fans.xhtml']);
  });

  it("reads an SVG file's style rules as CSS, not as words", () => {
    // A <style> is not a shape (markup), but its numbers are not words.
    expect(checks(findings([page()], { extra: { '/assets/badge.svg': '<svg xmlns="http://www.w3.org/2000/svg"><style>.st0{fill:#1D1D1F;stroke-width:1.5}</style><path class="st0" d="M0 0"/></svg>' } }))).toEqual(['markup']);
    expect(checks(findings([page()], { extra: { '/assets/badge.svg': '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[text::after{content:"$9"}]]></style></svg>' } }))).toEqual(['markup', 'price']);
    expect(checks(findings([page()], { extra: { '/assets/badge.svg': '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><a xlink:href="https://example.com/"><path d="M0 0"/></a></svg>' } }))).toEqual(['link', 'markup']);
  });

  it('reads a style sheet: selectors named "content", inline pictures, and var() in content', () => {
    const css = (rule: string) => findings([page()], { extra: { '/assets/site.css': rule } });
    expect(css('.content:hover { color: #1d1d1f; } #content:target { scroll-margin-top: 72px; }')).toEqual([]);
    expect(checks(css('.a { .b { color: red } content: "$9"; }'))).toEqual(['markup', 'price']);
    expect(checks(css('.a::after { content: var(--label); }'))).toEqual(['markup']);
    // An inline picture is not a link off the site (its xmlns), and shows only if it is pinned.
    const pinnedSvg = { pageSvgSha256: { [svgPinHash("<svg xmlns='http://www.w3.org/2000/svg'></svg>")]: 'a test picture' } };
    expect(findings([page()], { extra: { '/assets/site.css': ".x { background: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E\"); }" }, ctx: pinnedSvg })).toEqual([]);
    expect(checks(css(".x { background: url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E\"); }"))).toEqual(['markup']);
    expect(checks(css('.x { background: url(data:font/woff2;base64,d09GMgABAAAAAAZ//1234+//==); }'))).toEqual(['markup']);
    expect(checks(css(".x { background: url(\"data:image/svg+xml,%3Csvg%3E%3C/svg%3E\") , url('https://example.com/a.png'); }"))).toEqual(['link', 'markup']);
  });
});

describe('the page tree a browser builds', () => {
  const at = (body: string) => checks(findings([page({ body })]));
  const pins = { '/assets/waitlist.js': sha256('// waitlist'), '/assets/site.css': sha256('body { margin: 0; }') };

  it('needs the standard doctype first: without it a page can load itself as a style sheet', () => {
    for (const doctype of ['', '<!DOCTYPE html PUBLIC "-//W3C//DTD HTML 4.01 Transitional//EN">']) {
      const p = page();
      p.html = p.html.replace('<!doctype html>', doctype);
      expect(checks(findings([p])), doctype).toEqual(['markup']);
    }
    const quirks = page({ head: '<link rel="stylesheet" href="./">', body: '<p id="q" data-a="Stub" data-css={}#q::after{content:attr(data-a)}>Tickets on</p>' });
    expect(checks(findings([quirks]))).toEqual(['markup']);
  });

  it('loads only the pinned style sheet and script', () => {
    const extra = { '/assets/site.css': 'body { margin: 0; }' };
    expect(findings([page({ head: '<link rel="stylesheet" href="/assets/site.css">' })], { extra, ctx: { assetSha256: pins } })).toEqual([]);
    expect(checks(findings([page({ head: '<link rel="stylesheet" href="/">' })], { extra, ctx: { assetSha256: pins } }))).toEqual(['markup']);
    expect(checks(findings([page({ head: '<link rel="alternate stylesheet" href="/assets/waitlist.js">' })], { extra, ctx: { assetSha256: pins } }))).toEqual(['markup']);
    expect(checks(findings([page({ body: '<script src="/" defer></script>' })], { extra, ctx: { assetSha256: pins } }))).toEqual(['markup']);
    // In the landing page's folders too: a style sheet or script there is pinned, or it fails.
    for (const file of ['/media/extra.css', '/brand/extra.js']) {
      expect(checks(findings([page()], { extra: { [file]: '.x {}' }, ctx: { assetSha256: pins } })), file).toEqual(['file']);
    }
    expect(checks(findings([page({ head: '<link rel="stylesheet" href="/media/extra.css">' })], { extra: { '/media/extra.css': '.x {}' }, ctx: { assetSha256: pins } }))).toEqual(['file', 'markup']);
  });

  it('reads a tag a browser drops, or a stray end tag, as markup: the words around it join on screen', () => {
    for (const body of ['<p>Seats from twen<td>ty dollars</p>', '<p>Half pr<meta>ice: twen<tbody>ty bucks</p>', '<p>TO<td>DO</p>', '<p>a<tr>b</p>', '<p>a<caption>b</p>', '<p>a<col>b</p>', '<p>a<link rel="next" href="/">b</p>', '<p>a<body>b</p>', '<p>a<html>b</p>', '<p>a<title>b</title>c</p>', '<p>x</div>y</p>', '<p>x</p></p>', '<div>a</span></div>', '<p>a</br>b</p>']) {
      expect(at(body), body).toContain('markup');
    }
  });

  it('reads text and elements a table moves before itself as markup', () => {
    for (const body of ['<div>Find seats on Stub<table><tr><td>*</td></tr>Hub</table></div>', 'Seats for one <table><tr><td>*</td></tr>dollar</table>', '<table><tr><td>a</td></tr><p>b</p></table>', '<table><tr>x<td>a</td></tr></table>', '<table><colgroup>x</colgroup></table>']) {
      expect(at(body), body).toContain('markup');
    }
    expect(findings([page({ body: '<table><caption>Games</caption><thead><tr><th>Arena</th></tr></thead><tbody><tr><td>Golden 1 Center</td></tr></tbody></table>' })])).toEqual([]);
  });

  it('reads an element a browser closes, or moves out of a picture, as markup', () => {
    for (const body of ['<p>a<div>b</div></p>', '<p>a<ul><li>b</li></ul></p>', '<p>a<table><tr><td>b</td></tr></table></p>', '<a href="/">a<a href="/">b</a></a>', '<h2>a<h3>b</h3></h2>', '<li>a</li>', '<div><li>a</li></div>', '<dd>a</dd>', '<dl><dd><div><dt>a</dt></div></dd></dl>', '<svg viewBox="0 0 1 1"><p>Stub</p></svg>Hub', '<select><option>a</option></select>', '<details><summary>More</summary><p>Text</p></details>']) {
      expect(at(body), body).toContain('markup');
    }
    expect(findings([page({ body: '<dl><div><dt>Arena</dt><dd>Golden 1 Center</dd></div></dl><ul><li><p>a</p><ul><li>b</li></ul></li></ul><p><a href="/"><span>Home</span></a></p>' })])).toEqual([]);
  });

  it('needs <html>, <head> and <body> in order, every element closed, and nothing after the body', () => {
    const after = page();
    after.html = after.html.replace('</body></html>', '</body>Stub</html>');
    expect(checks(findings([after]))).toEqual(['markup']);
    const open = page();
    open.html = open.html.replace('</body></html>', '');
    expect(checks(findings([open]))).toEqual(['markup']);
    const headless = page();
    headless.html = headless.html.replace('<head>', '').replace('</head>', '');
    expect(checks(findings([headless]))).toEqual(['markup']);
    expect(checks(findings([page({ head: '<p>x</p>' })]))).toContain('markup');
  });

  it("reads a row's items side by side, so a block or a closed <details> in one is markup", () => {
    expect(at('<div class="pill"><details><summary>Seat</summary>*</details>Geek</div>')).toContain('markup');
    expect(at('<div class="pill"><span>TO</span><p>DO</p></div>')).toEqual(['markup', 'placeholder']);
  });

  it('shows only the logo and shapes drawn in data: SVG', () => {
    const logo = { '/brand/billett-logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>' };
    expect(findings([page({ body: '<img src="/brand/billett-logo.svg" alt="">' })], { extra: logo })).toEqual([]);
    expect(checks(findings([page({ body: '<img src="/media/demo-1-deal.webp" alt="">' })], { binary: ['/media/demo-1-deal.webp'] }))).toEqual(['markup']);
    expect(checks(findings([page({ body: '<video src="/media/billett-demo.mp4"></video>' })], { binary: ['/media/billett-demo.mp4'] }))).toEqual(['markup']);
    // The logo is shown on every page, so it draws shapes only; the landing page's other pictures are its own.
    expect(checks(findings([page()], { extra: { '/brand/billett-logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text>Deals</text></svg>' } }))).toEqual(['markup']);
    expect(findings([page()], { extra: { '/media/deal.svg': '<svg xmlns="http://www.w3.org/2000/svg"><text>Deals</text></svg>' } })).toEqual([]);
    // A data: picture's hidden or reordered text, and a picture inside one.
    const hidden = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><text>Seats on Stub<tspan font-size='0'>*</tspan>Hub</text></svg>";
    const reordered = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'><text x='118'>Geek</text><text x='0'>Tickets on Seat</text></svg>";
    const image = `data:image/svg+xml,${encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg'><image href='data:image/png;base64,iVBORw0KGgo='/></svg>")}`;
    for (const src of [hidden, reordered, image]) expect(at(`<img alt="" src="${src}">`), src).toContain('markup');
  });
});

describe('characters the checks do not read as a browser does', () => {
  const at = (body: string) => checks(findings([page({ body })]));
  /** The three legal pages as merged, with `body` after the terms page's heading. */
  const legal = (body: string): SitePage[] =>
    LEGAL_PAGES.map((p) => {
      const html = readFileSync(path.join(root, p, 'index.html'), 'utf8');
      return { path: p, type: 'legal', html: p === '/terms/' ? html.replace(/(<h1[^>]*>[\s\S]*?<\/h1>)/, `$1\n${body}`) : html };
    });
  const landing = (extra: string) => ({ ...LANDING, html: LANDING.html.replace('<h1>', `${extra}<h1>`) });

  it('blocks a named reference these checks do not decode, which a browser decodes from its full table', () => {
    // A browser shows "StubНub, TiсkPiсk, SеatGееk" (Cyrillic), "𝕊𝕥𝕦𝕓ℍ𝕦𝕓" and "[Venue Name] {team} {{x}}".
    for (const body of ['<p>Stub&Ncy;ub, Ti&scy;kPi&scy;k, S&iecy;atG&iecy;&iecy;k</p>', '<p>&Sopf;&topf;&uopf;&bopf;&Hopf;&uopf;&bopf;</p>', '<p>Stub&Hfr;ub or Ti&cscr;kPi&cscr;k</p>', '<p>&lsqb;Venue Name&rsqb; &lcub;team&rcub; &lcub;&lcub;x&rcub;&rcub;</p>', '<p>Seats from &pound9 tonight</p>', '<a href="/" title="Stub&Ncy;ub">Home</a>', '<p>&Amp; &Lt; &zwsp; &ampx; &copy</p>']) {
      expect(at(body), body).toContain('markup');
      expect(findings([page({ body })]).find((f) => f.check === 'markup')?.message, body).toContain('character reference');
    }
    // The names these checks decode, written as a browser reads them, and a bare "&".
    expect(at('<p>Home games at AT&amp;T Stadium &AMP; &copy; &rarr; &mdash; &nbsp; &NoBreak; &Tab;: rock & roll, &#38;</p>')).toEqual([]);
  });

  it('tells the references a browser decodes otherwise from an "&" it shows as written', () => {
    expect(unreadReferences('&amp; &AMP; &copy; &Tab; &NoBreak; AT&T R&B Q&A ?a=1&b=2 sms:+1?&body=Hi &zwsp & #')).toEqual([]);
    // A name not in NAMED, or not spelled as the standard spells it; a legacy name without its ";", alone or starting a word.
    expect(unreadReferences('&Amp; &Lt; &zwsp; &Ncy; &ampx; &copy &notify &pound9 &amp')).toEqual(['&Amp;', '&Lt;', '&zwsp;', '&Ncy;', '&ampx;', '&copy', '&notify', '&pound9', '&amp']);
  });

  it('reads a legacy name without its ";" in an attribute value as a browser does: as written before "=", a letter or a digit', () => {
    // In a link a browser keeps "&region=us" and "&timestamp=1" as written; in text it shows "®ion=us" and "×tamp=1".
    expect(unreadReferences('/?a=1&region=us&center=37.7&timestamp=1&copy=2&notify=on&pound9&curren2', true)).toEqual([]);
    expect(unreadReferences('/?a=1&copy', true)).toEqual(['&copy']);
    expect(unreadReferences('/?a=1&copy&b=2&pound;&lsqb;&Ncy;', true)).toEqual(['&copy', '&lsqb;', '&Ncy;']);
    expect(unreadReferences('&region=us &timestamp=1')).toEqual(['&region', '&timestamp']);
    for (const body of ['<p><a href="/?a=1&region=us">Home</a></p>', '<p><a href=/?a=1&region=us&center=37.7>Home</a></p>', '<p><a href="/" title="Seats &amp; more&nbspx">Home</a></p>']) {
      expect(findings([page({ body })]), body).toEqual([]);
    }
    for (const body of ['<p><a href="/?a=1&copy">Home</a></p>', '<p><a href=/?a=1&copy>Home</a></p>', '<p>&region=us</p>', '<p><a href="/" title="Stub&Ncy;ub">Home</a></p>', '<p><a href="/" title="&pound 9">Home</a></p>']) {
      expect(findings([page({ body })]).find((f) => f.check === 'markup')?.message, body).toContain('character reference');
    }
    // On the landing page and the legal pages too: query parameters in a link are no reference.
    const links = '<a href="https://www.youtube.com/watch?v=abc&t=30&timestamp=1">Video</a> <a href="https://maps.google.com/?q=Chase+Center&region=us&center=37.7,-122.3">Map</a>';
    expect(findings([], { landing: landing(links) })).toEqual([]);
    expect(checks(findings([], { landing: landing('<p>&region=us</p>') }))).toEqual(['markup']);
    expect(findings(legal('<p><a href="/?a=1&region=us">Home</a></p>'))).toEqual([]);
  });

  it('blocks one on a legal page, where legacy money and bracketed slots hide in them', () => {
    for (const body of ['<p>Orders over &pound9,000 or &cent50 or &yen900.</p>', '<p>&lsqb;LEGAL ENTITY NAME&rsqb;</p>', '<p>Bought on Stub&Ncy;ub.</p>']) {
      expect(checks(findings(legal(body))), body).toContain('markup');
    }
    expect(findings(legal('<p>Billett &amp; you.</p>'))).toEqual([]);
  });

  it('blocks one on the landing page, whose names the marketplace check reads', () => {
    expect(checks(findings([], { landing: landing('<p>Stub&Ncy;ub</p>') }))).toEqual(['markup']);
    expect(checks(findings([], { landing: landing('<span title="Ti&scy;kPi&scy;k">x</span>') }))).toEqual(['markup']);
    // Code is not read for references: a script's "&&" is no reference.
    expect(findings([], { landing: landing('<script>if (a&&b) go()</script>') })).toEqual([]);
  });

  it('decodes numeric references as a browser does', () => {
    expect(decodeEntities('&#150; &#128;5 &#x80; &#x99; &#0; &#xD800; &#x110000; &#x81;')).toBe('– €5 € ™ \ufffd \ufffd \ufffd \u0081');
    // A browser shows "Stub–Hub" (an en dash) and "€50".
    expect(at('<p>Stub&#150;Hub</p>')).toEqual(['marketplace']);
    expect(checks(findings(legal('<p>Orders over &#128;50.</p>')))).toEqual(['price']);
  });

  it('reads through, and blocks, characters a browser drops or draws as nothing', () => {
    // A browser shows "TickPick, TODO": DEL and U+FFF9 to U+FFFB draw with no width.
    expect(at('<p>Tick\u007fPick, TO\ufffbDO</p>')).toEqual(['marketplace', 'markup', 'placeholder']);
    for (const body of ['<p>Tick\ufff9Pick</p>', '<p>Tick\ufffaPick</p>', '<p>Tick&#127;Pick</p>', '<p>Tick&#xFFF9;Pick</p>', '<p>a\u0000b</p>', '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Thing","name":"Tick\\u0000Pick"}</script>']) {
      expect(at(body), body).toContain('markup');
    }
    expect(checks(findings(legal('<p>TO\u007fDO</p>')))).toEqual(['markup', 'placeholder']);
    expect(checks(findings([], { landing: landing('<p>Tick\u007fPick</p>') }))).toEqual(['marketplace']);
  });

  it('reads no file with a NUL byte as text, wherever the NUL is', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: foundation(), data: loadData(root), year: 2026 });
    const file = path.join(dir, 'teams', 'index.html');
    const html = readFileSync(file, 'utf8');
    expect(html.length).toBeGreaterThan(9000);
    // Past the first 8 KB: a browser drops the NUL and shows "TickPick and TODO".
    writeFileSync(file, html.replace('</main>', '<p class="wrap">Tick\u0000Pick and TO\u0000DO</p></main>'));
    const read = readSite(dir, result.pages);
    expect(read.textFiles.has('/teams/index.html')).toBe(false);
    const found = validateSite(read, { ...ctx, tracedStrings: tracedStrings(loadData(root)) });
    expect(found.filter((f) => f.where === '/teams/index.html').map((f) => f.check)).toEqual(['file']);
  });

  it('reads a page of thousands of references and characters quickly', () => {
    const body = `<p>${'<b>&Ncy;\u007f&amp;</b>'.repeat(5000)}</p>`;
    const t = Date.now();
    expect(at(body)).toContain('markup');
    expect(Date.now() - t).toBeLessThan(1000);
  });
});

describe('rows and inline boxes the style sheet lays out', () => {
  const found = (body: string, form?: string) => findings([page({ body, form })], { extra: { '/brand/billett-logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>' } });
  const at = (body: string, form?: string) => checks(found(body, form));
  const says = (body: string, form?: string) => found(body, form).map((f) => `${f.check}: ${f.message}`).join('\n');
  // The top bar as templates/layout.ts writes it.
  const BRAND = '<a class="brand" href="/"><img class="brand-mark" src="/brand/billett-logo.svg" alt="" width="24" height="24">Billett</a>';
  const NAV = '<a class="nav-cta" href="#join">Join the waitlist</a>';
  const inBar = (inner: string) => `<header class="topbar"><div class="wrap">${inner}</div></header>`;
  const bar = (inner: string) => at(inBar(inner));
  // The waitlist pill as templates/cta.ts writes it.
  const FIELD = '<input id="join-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="Your phone number" aria-describedby="join-note">';
  const SEND = '<button class="send" type="submit" aria-label="Send my number" disabled><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg></button>';
  const inPill = (inner: string) => FORM.replace(/<input[\s\S]*<\/button>/, `<div class="pill">${inner}</div>`);
  const pill = (inner: string) => at('', inPill(inner));

  it('holds the top bar to the brand link and the call to action: a row with no gap shows anything else joined to them', () => {
    expect(bar(BRAND + NAV)).toEqual([]);
    expect(bar(`\n${BRAND}\n${NAV}\n`)).toEqual([]);
    for (const inner of [
      `${BRAND}<div>Tick</div><div>Pick</div>${NAV}`,
      `${BRAND}<span><span>Tick</span></span><div>Pick</div>${NAV}`,
      `${BRAND}<div>Fi</div><div>ve&nbsp;dollars&nbsp;a&nbsp;seat</div>${NAV}`,
      `${BRAND}<div>Buy&nbsp;at&nbsp;ticketmaster</div><div>.com&nbsp;tonight</div>${NAV}`,
      `${BRAND}<span>Seats from fi</span> <span>ve dollars</span>${NAV}`,
      `${BRAND}<span>Ticket</span><span>Smarter</span>${NAV}`,
      `${BRAND}Seats${NAV}`,
      `${BRAND}&#32;${NAV}`,
      BRAND,
      NAV + BRAND,
      `${BRAND}${NAV}${NAV}`,
      BRAND.replace('Billett</a>', 'Billett<span>Tick</span><span>Pick</span></a>') + NAV,
      BRAND.replace('Billett</a>', 'Seats</a>') + NAV,
      BRAND.replace('<img', 'Tick<img') + NAV,
      BRAND.replace('<a class="brand"', '<span class="brand"').replace('</a>', '</span>') + NAV,
    ]) {
      expect(says(inBar(inner)), inner).toMatch(/^markup: .*in the top bar/m);
    }
    // A .wrap anywhere inside a .topbar is that row.
    expect(says('<div class="topbar"><div><p class="wrap">Tick</p></div></div>')).toMatch(/^markup: .*in the top bar/);
    // The call to action in it is read as its own row, its words apart from the brand's.
    for (const space of [' ', '&#32;']) {
      expect(bar(`${BRAND}<a class="nav-cta" href="#join"><span>Game</span>${space}<span>time</span></a>`), space).toEqual(['marketplace']);
    }
  });

  it('puts the classes the style sheet lays out inline (brand, nav-cta) only on links, and brand only in the top bar', () => {
    for (const body of [
      '<div>Tick<div class="brand">Pick</div></div>',
      '<div><div class="brand">Tick</div><div class="brand">Pick</div></div>',
      '<h2>Home games at Tick<div class="brand">Pick</div></h2>',
      '<div>Tick<p class="nav-cta">Pick</p></div>',
      '<p>Seats<span class="Brand">now</span></p>',
      // A brand link sets its items apart (a gap): "Seats from five dollars", read "fromfive".
      '<p><a class="brand" href="/">Seats from<span>five dollars</span></a></p>',
    ]) {
      expect(says(body), body).toMatch(/^markup: .*(?:lays out inline|the brand class)/m);
    }
    expect(at('<p>Or <a class="nav-cta" href="#join">join the waitlist</a>.</p>')).toEqual([]);
  });

  it('holds the waitlist pill to its phone field and send button, with no text: a field shows its words joined to the text before it', () => {
    expect(pill(FIELD + SEND)).toEqual([]);
    for (const inner of [
      'Tick<input value="Pick" aria-label="x">',
      'Tick<input placeholder="Pick" aria-label="x">',
      'Seat<input value="Geek" aria-label="x">',
      'Tick<input type="button" value="Pick">',
      `Tick${FIELD}${SEND}`,
      `${FIELD}Tick${SEND}`,
      `${FIELD}${SEND}Tick`,
      `${FIELD}&#32;${SEND}`,
      `${FIELD}${SEND.replace('</svg>', '</svg>Pick')}`,
      `${FIELD.replace('type="tel"', 'type="text"')}${SEND}`,
      `${FIELD}${FIELD.replace('join-phone', 'other')}${SEND}`,
      `${SEND}${FIELD}`,
      FIELD,
      `${FIELD}<span>${SEND}</span>`,
    ]) {
      expect(says('', inPill(inner)), inner).toMatch(/^markup: .*in the waitlist pill/m);
    }
  });

  it("keeps the join label's hidden words its last child: hidden words between two shown ones join them", () => {
    const inLabel = (inner: string) => FORM.replace('<input', `<label class="join-label" for="join-phone">${inner}</label><input`);
    expect(at('', inLabel('Get deals<span class="visually-hidden">: your phone number</span>\n'))).toEqual([]);
    for (const inner of [
      'Tick<span class="visually-hidden">: your phone number</span>Pick',
      '<b>Tick<span class="visually-hidden">: your phone number</span></b>Pick',
      'Tick<span class="visually-hidden">: your phone number</span><b>Pick</b>',
      'Tick<span class="visually-hidden">: your phone number</span>&#32;',
    ]) {
      expect(at('', inLabel(inner)), inner).toEqual(['markup']);
      expect(says('', inLabel(inner)), inner).toMatch(/^markup: .*visually-hidden/);
    }
  });

  it("drops spaces written as references between a row's items, as a browser drops them, and keeps a no-break space", () => {
    for (const space of ['&#32;', '&#x20;', '&NewLine;', '&Tab;', '&#9;', '&#10;', '&#12;', '&#13;', '&#x2028;']) {
      expect(at(`<a class="nav-cta" href="#join"><span>Game</span>${space}<span>time</span></a>`), space).toEqual(['marketplace']);
      expect(at(`<a class="nav-cta" href="#join"><span>Se</span>${space}<span>ven titles</span></a>`), space).toEqual(['number']);
    }
    for (const space of ['&nbsp;', '&#160;', '\u00a0', '&ensp;', '&#x3000;']) {
      expect(at(`<a class="nav-cta" href="#join"><span>Game</span>${space}<span>time</span></a>`), space).toEqual([]);
    }
  });

  it('knows every row and inline box in the pinned style sheet', () => {
    // Any rule that lays children out side by side with no gap is a row the checks read
    // (ROW_CLASSES, the top bar); any class laid out inline is one the checks keep to links.
    const css = readFileSync(path.join(root, 'seo', 'assets', 'site.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
    const rows: string[] = [];
    const inline: string[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decls = new Map([...(m[2] ?? '').matchAll(/([\w-]+)\s*:\s*([^;]*)/g)].map((d) => [(d[1] ?? '').toLowerCase(), (d[2] ?? '').trim().toLowerCase()]));
      const display = decls.get('display') ?? '';
      const gap = ['gap', 'column-gap', 'grid-gap', 'grid-column-gap'].some((name) => decls.has(name));
      const sideBySide = /^(?:inline-)?flex$/.test(display) ? !/column/.test(decls.get('flex-direction') ?? decls.get('flex-flow') ?? '') : /^(?:inline-)?grid$/.test(display) && (decls.has('grid-template-columns') || decls.has('grid-template') || /column/.test(decls.get('grid-auto-flow') ?? ''));
      for (const selector of (m[1] ?? '').split(',').map((s) => s.trim().replace(/\s+/g, ' '))) {
        if (sideBySide && !gap) rows.push(selector);
        if (/^inline|^contents$/.test(display) && !/(?:^| )a$/.test(selector)) inline.push(selector);
      }
    }
    expect(rows.sort()).toEqual([...ROW_CLASSES.map((name) => `.${name}`), TOP_BAR_ROW].sort());
    expect(inline.sort()).toEqual(LINK_CLASSES.map((name) => `.${name}`).sort());
  });

  it('reads a page of thousands of rows, bars and labels quickly', () => {
    const inForm = (html: string) => FORM.replace('<input', `${html}<input`);
    for (const [body, form] of [
      [`<header class="topbar">${'<div class="wrap">'.repeat(5000)}${'</div>'.repeat(5000)}</header>`],
      [`<header class="topbar">${'<div class="wrap"><a class="brand" href="/"><img src="/brand/billett-logo.svg" alt="">Billett</a><a class="nav-cta" href="/">Join</a></div>'.repeat(5000)}</header>`],
      [`${'<div class="topbar"><div class="wrap">'.repeat(2500)}${'</div></div>'.repeat(2500)}`],
      [`<header class="topbar"><div class="wrap">${BRAND}${'<a class="nav-cta" href="/">'.repeat(5000)}${'</a>'.repeat(5000)}</div></header>`],
      ['', inForm(`${'<div class="pill">'.repeat(5000)}${'</div>'.repeat(5000)}`)],
      ['', inForm('<div class="pill"><input type="tel"><button><svg></svg></button></div>'.repeat(5000))],
      ['', inForm(`<label class="join-label" for="join-phone">${'<span class="visually-hidden">'.repeat(5000)}${'</span>'.repeat(5000)}</label>`)],
      ['', inForm(`${'<label class="join-label" for="join-phone">'.repeat(5000)}x<span class="visually-hidden">: your phone number</span>${'</label>'.repeat(5000)}`)],
      ['', inForm('<label class="join-label" for="join-phone">x<span class="visually-hidden">: your phone number</span></label>'.repeat(5000))],
      [`<a class="nav-cta" href="#join">${'<span>Seats</span>&#32;'.repeat(5000)}</a>`],
    ] as [string, string?][]) {
      const t = Date.now();
      at(body, form);
      expect(Date.now() - t, (body || form || '').slice(0, 80)).toBeLessThan(1000);
    }
  });
});

describe('the SVG pictures a generated page draws', () => {
  // The real pins: findings() otherwise pins every picture on its test pages as given.
  const pinned = { pageSvgSha256: PAGE_SVG_SHA256 };
  const markup = (found: Finding[]) => found.filter((f) => f.check === 'markup').map((f) => f.message);
  const unpinned = (found: Finding[]) => markup(found).filter((m) => m.includes('PAGE_SVG_SHA256'));
  // Shapes alone that draw "$500": an S with a bar through it, a 5 and two zeros.
  const SHAPES = '<polyline points="22,8 6,8 6,20 22,20 22,32 6,32"/><line x1="14" y1="4" x2="14" y2="36"/><polyline points="50,8 34,8 34,20 50,20 50,32 34,32"/><polyline points="62,8 78,8 78,32 62,32 62,8"/><polyline points="90,8 106,8 106,32 90,32 90,8"/>';
  const PRICE = `<svg viewBox="0 0 120 40" width="240" height="80" fill="none" stroke="#1d1d1f" stroke-width="3" aria-label="Billett">${SHAPES}</svg>`;
  const PRICE_DOC = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 40' fill='none' stroke='#1d1d1f' stroke-width='3'>${SHAPES.replace(/"/g, "'")}</svg>`;
  // The send arrow and the tab icon, as templates/cta.ts and templates/layout.ts write them.
  const ARROW = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>';
  const ICON = "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect x='8' y='24' width='84' height='52' rx='8' fill='%230071e3'/><circle cx='8' cy='50' r='9' fill='%23ffffff'/><circle cx='92' cy='50' r='9' fill='%23ffffff'/></svg>";
  const icon = (href: string) => `<link rel="icon" href="${href}">`;
  const b64 = (svg: string) => `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;

  it('pins exactly the pictures the templates draw: the send arrow and the tab icon', () => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: foundation(), data: loadData(root), year: 2026 });
    const drawn = new Set<string>();
    for (const built of result.pages) {
      const html = readFileSync(path.join(dir, built.path.endsWith('/') ? `${built.path}index.html` : built.path), 'utf8');
      for (const { sha256: hash } of pageSvgs(html)) drawn.add(hash);
    }
    expect([...drawn].sort()).toEqual(Object.keys(PAGE_SVG_SHA256).sort());
    expect(findings([page({ head: icon(`data:image/svg+xml,${ICON}`), body: ARROW })], { ctx: pinned })).toEqual([]);
  });

  it('flags any other picture, though it draws shapes only, inline or as a data: link', () => {
    const hub = (head: string, body: string) => findings([page({ head, body: `<p>Seats from</p>${body}` })], { ctx: pinned });
    for (const [head, body] of [
      ['', PRICE],
      ['', `<img alt="" src="data:image/svg+xml,${encodeURIComponent(PRICE_DOC)}">`],
      ['', `<img alt="" src="${b64(PRICE_DOC)}">`],
      [icon(`data:image/svg+xml,${encodeURIComponent(PRICE_DOC)}`), ''],
      // In a url() of a pinned picture: the arrow is then another picture, and so is the one in it.
      ['', ARROW.replace('<path', `<path mask="url(&quot;data:image/svg+xml,${PRICE_DOC.replace(/#/g, '%23')}&quot;)"`)],
      // The arrow or the icon with one shape more, one moved or one scaled.
      ['', ARROW.replace('</svg>', '<path d="M2 14h12"/></svg>')],
      ['', ARROW.replace('M8 13V3', 'M8 15V3')],
      ['', ARROW.replace('viewBox="0 0 16 16"', 'viewBox="0 0 8 8"')],
      [icon(`data:image/svg+xml,${ICON.replace("r='9'", "r='19'")}`), ''],
      // A reference inside the picture is read as written: written where a quote stands, it reads otherwise.
      ['', ARROW.replace('fill="none"', 'fill="&#110;one"')],
    ]) {
      const found = hub(head, body);
      expect(checks(found), body || head).toEqual(['markup']);
      expect(unpinned(found), body || head).not.toEqual([]);
    }
    // Several on a page: each one's sha256, up to a few.
    const many = unpinned(hub('', PRICE + PRICE.replace('120 40', '120 41') + PRICE.replace('120 40', '120 42') + PRICE.replace('120 40', '120 43')));
    expect(many.length).toBeGreaterThan(1);
  });

  it('reads a pinned picture however its link and the spaces between its tags are written', () => {
    const escaped = ICON.replace(/'/g, '&#39;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    for (const [head, body] of [
      [icon(`data:image/svg+xml,${escaped}`), ARROW],
      [icon(`data:image/svg+xml,${encodeURIComponent(decodeURIComponent(ICON))}`), ARROW.replace(/></g, '>\n  <')],
      [icon(b64(decodeURIComponent(ICON))), `<p>${ARROW}</p>`],
      [icon(`data:image/svg+xml;charset=utf-8,${ICON.replace(/></g, '> <')}`), ''],
    ]) {
      expect(findings([page({ head, body })], { ctx: pinned }), head + body).toEqual([]);
    }
  });

  it('prints the sha256 of a picture that is not pinned, which pins it; a pinned one still draws shapes only', () => {
    const found = unpinned(findings([page({ body: PRICE })], { ctx: pinned }));
    const hash = /[0-9a-f]{64}/.exec(found[0] ?? '')?.[0] ?? '';
    expect(hash).toBe(pageSvgs(PRICE)[0]?.sha256);
    expect(hash).toBe(sha256(PRICE));
    // Pinned, the picture passes; and a picture that draws text fails though it is pinned.
    expect(findings([page({ body: PRICE })], { ctx: { pageSvgSha256: { ...PAGE_SVG_SHA256, [hash]: 'a test picture' } } })).toEqual([]);
    const text = '<svg viewBox="0 0 9 9"><text y="8">Seats</text></svg>';
    const found2 = findings([page({ body: text })], { ctx: { pageSvgSha256: { [sha256(text)]: 'a test picture' } } });
    expect(checks(found2)).toEqual(['markup']);
    expect(unpinned(found2)).toEqual([]);
  });

  it('leaves the legal pages to their own pin, and the landing page to its own pictures', () => {
    const legalPage: SitePage = { path: '/terms/', type: 'legal', html: page({ body: PRICE }).html };
    expect(unpinned(findings([legalPage], { ctx: pinned }))).toEqual([]);
    expect(unpinned(findings([page()], { ctx: pinned, landing: { ...LANDING, html: LANDING.html.replace('<h1>', `${PRICE}<h1>`) } }))).toEqual([]);
  });

  it('reads a page of thousands of pictures quickly', () => {
    const one = '<svg viewBox="0 0 1 1"><rect width="1" height="1"/></svg>';
    for (const body of [
      one.repeat(5000),
      `${'<svg>'.repeat(5000)}${'</svg>'.repeat(5000)}`,
      `<img alt="" src="data:image/svg+xml,%3Csvg%3E%3C/svg%3E">`.repeat(5000),
      `<svg>${'<rect mask="url(data:image/svg+xml,%3Csvg%3E%3C/svg%3E)"/>'.repeat(5000)}</svg>`,
      `<svg>${`<rect mask="${'url(data:image/svg+xml,%3Csvg%3E%3C/svg%3E) '.repeat(5000)}"/>`}</svg>`,
      `<img alt="" src="x${'data:image/svg+xml,'.repeat(5000)}">`,
      `<svg><rect mask="${'url(&quot;data:image/svg+xml,data:image/svg+xml;base64,&quot;)'.repeat(5000)}"/></svg>`,
      `<svg>${'>\n<'.repeat(5000)}</svg>`,
    ]) {
      const t = Date.now();
      expect(checks(findings([page({ body })], { ctx: pinned })), body.slice(0, 60)).toContain('markup');
      expect(Date.now() - t, body.slice(0, 60)).toBeLessThan(1000);
    }
    // Links that never reach their ",": each character of the value is read once.
    for (const value of [`x${'data:image/svg+xml;'.repeat(5000)}`, `x${'data:image/svg+xml;a"'.repeat(5000)}`]) {
      const t = Date.now();
      expect(pageSvgs(`<img alt="" src='${value}'>`)).toEqual([]);
      expect(Date.now() - t, value.slice(0, 60)).toBeLessThan(200);
    }
  });
});

describe('the picture files the lists allow, and other places a picture can show', () => {
  const data = loadData(root);
  const real: ValidationContext = { cta: 'waitlist', year: 2026, tracedStrings: tracedStrings(data), permittedSnapshots: [] };
  // "$500" in shapes alone: an S with a bar through it, a 5 and two zeros, as a logo file.
  const LOGO_500 = `<svg xmlns="http://www.w3.org/2000/svg" width="38" height="38" viewBox="0 0 120 40" fill="none" stroke="#1d1d1f" stroke-width="3">
  <polyline points="22,8 6,8 6,20 22,20 22,32 6,32"/>
  <line x1="14" y1="4" x2="14" y2="36"/>
  <polyline points="50,8 34,8 34,20 50,20 50,32 34,32"/>
  <polyline points="62,8 78,8 78,32 62,32 62,8"/>
  <polyline points="90,8 106,8 106,32 90,32 90,8"/>
</svg>
`;
  // A picture with other pixels (any PNG could spell "StubHub seats $500").
  const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const PNG_BYTES = Buffer.from(PNG_BASE64, 'base64');
  const LOGO = { '/brand/billett-logo.svg': '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>' };
  const MEDIA = ['/media/demo-1-deal.webp', '/media/billett-demo.mp4', '/brand/billett-logo-1024.png', '/brand/billett-logo-512.png'];
  /** A foundation build with `change` made to its folder, checked as built (the real pins): its findings. */
  const built = (change: (dir: string) => void): Finding[] => {
    const dir = outDir();
    const result = build({ root, outDir: dir, config: foundation(), data, year: 2026 });
    change(dir);
    return validateSite(readSite(dir, result.pages), real);
  };

  it('pins each listed picture file by what it shows, and prints the sha256 of a changed one', () => {
    expect(built(() => {})).toEqual([]);
    const found = built((dir) => {
      writeFileSync(path.join(dir, 'brand/billett-logo.svg'), LOGO_500);
      writeFileSync(path.join(dir, 'brand/billett-logo-1024.png'), PNG_BYTES);
      writeFileSync(path.join(dir, 'brand/billett-logo-512.png'), PNG_BYTES);
    });
    expect(found.map((f) => [f.check, f.where])).toEqual([
      ['file', '/brand/billett-logo.svg'],
      ['file', '/brand/billett-logo-1024.png'],
      ['file', '/brand/billett-logo-512.png'],
    ]);
    expect(found[0]?.message).toContain(`PAGE_PICTURES (seo/validators/index.ts): ${svgPinHash(LOGO_500)}`);
    expect(found[1]?.message).toContain(`PREVIEW_PICTURES (seo/validators/index.ts): ${createHash('sha256').update(PNG_BYTES).digest('hex')}`);
    expect(found[2]?.message).toContain('SCHEMA_PICTURES');
    // The logo is read as a picture pin reads it: its line endings and the spaces between its tags do not count.
    expect(built((dir) => {
      const file = path.join(dir, 'brand/billett-logo.svg');
      writeFileSync(file, readFileSync(file, 'utf8').replace(/\n/g, '\r\n').replace(/></g, '>\n  <'));
    })).toEqual([]);
  });

  it('holds a listed picture whose bytes or text were not read as not pinned', () => {
    // A site read with no sha256 of each file's bytes.
    const s = site([], {}, ['/brand/billett-logo-1024.png']);
    const unread: Site = { pages: s.pages, textFiles: s.textFiles, files: s.files };
    expect(validateSite(unread, ctx).filter((f) => f.where.startsWith('/brand/')).map((f) => [f.check, f.where, f.message])).toEqual([['file', '/brand/billett-logo-1024.png', expect.stringContaining('PREVIEW_PICTURES (seo/validators/index.ts) whose bytes the checks did not read')]]);
    // An SVG with a NUL byte is not read as text.
    const nul = site([], {}, ['/brand/billett-logo.svg']);
    expect(validateSite(nul, ctx).filter((f) => f.where.startsWith('/brand/')).map((f) => f.message)).toEqual(expect.arrayContaining([expect.stringContaining('PAGE_PICTURES (seo/validators/index.ts) whose text the checks did not read')]));
  });

  it('holds the pictures structured data names to SCHEMA_PICTURES, under any picture key, at any depth', () => {
    const ld = (item: object) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', ...item })}</script>`;
    const at = (item: object) => checks(findings([page({ head: ld(item) })], { binary: MEDIA, extra: LOGO }));
    // As the layout names Billett, and a picture's own words and sizes.
    const org = { '@type': 'Organization', '@id': `${SITE.origin}/#organization`, name: 'Billett', url: `${SITE.origin}/`, logo: `${SITE.origin}/brand/billett-logo-512.png` };
    expect(at({ '@graph': [org, { '@type': 'WebPage', '@id': `${SITE.origin}/teams/example/#webpage`, url: `${SITE.origin}/teams/example/`, publisher: { '@id': org['@id'] } }] })).toEqual([]);
    expect(at({ '@type': 'Organization', name: 'Billett', logo: { '@type': 'ImageObject', url: '/brand/billett-logo-512.png', contentUrl: `${SITE.origin}/brand/billett-logo-512.png?v=2`, caption: 'Billett', encodingFormat: 'image/png', width: 512, height: 512 } })).toEqual([]);
    for (const item of [
      { '@type': 'Organization', name: 'Billett', logo: `${SITE.origin}/media/demo-1-deal.webp` },
      // The preview picture and the page's own logo are not pictures structured data names.
      { '@type': 'Organization', name: 'Billett', logo: '/brand/billett-logo-1024.png' },
      { '@type': 'Organization', name: 'Billett', logo: '/brand/billett-logo.svg' },
      { '@type': 'WebPage', name: 'x', image: ['/brand/billett-logo-512.png', '/media/demo-1-deal.webp'] },
      { '@type': 'WebPage', name: 'x', image: 'pictures/seats.webp' },
      { '@type': 'WebPage', name: 'x', image: { '@list': ['pictures/seats.webp'] } },
      { '@type': 'WebPage', name: 'x', image: { '@value': 'pictures/seats.webp' } },
      { '@type': 'WebPage', name: 'x', primaryImageOfPage: { '@type': 'ImageObject', contentUrl: '/media/demo-1-deal.webp' } },
      { '@type': 'WebPage', name: 'x', thumbnailUrl: '/media/demo-1-deal.webp' },
      { '@type': 'WebPage', name: 'x', video: { '@type': 'VideoObject', name: 'Demo', contentUrl: '/media/billett-demo.mp4', thumbnailUrl: '/brand/billett-logo-512.png' } },
      { '@type': 'WebPage', name: 'x', about: { '@type': 'SportsTeam', name: 'Team', location: { '@type': 'StadiumOrArena', name: 'Arena', photo: { '@type': 'Photograph', url: '/media/demo-1-deal.webp' } } } },
      { '@type': 'WebPage', name: 'x', 'schema:image': '/media/demo-1-deal.webp' },
      { '@type': 'WebPage', name: 'x', 'http://schema.org/logo': '/media/demo-1-deal.webp' },
      { '@type': 'WebPage', name: 'x', heroImage: '/media/demo-1-deal.webp' },
      // A reference to another item: a picture is named by its link.
      { '@graph': [{ '@type': 'Organization', name: 'Billett', logo: { '@id': `${SITE.origin}/#logo` } }, { '@id': `${SITE.origin}/#logo`, url: '/media/demo-1-deal.webp' }] },
      // A media object's links, under any key.
      { '@type': 'WebPage', name: 'x', subjectOf: { '@type': 'ImageObject', contentUrl: '/media/demo-1-deal.webp' } },
      { '@type': 'WebPage', name: 'x', hasPart: { '@type': 'https://schema.org/VideoObject', name: 'Demo', embedUrl: '/media/billett-demo.mp4' } },
    ]) {
      expect(at(item), JSON.stringify(item)).toEqual(['markup']);
    }
    expect(at({ '@type': 'WebPage', name: 'x', image: `data:image/png;base64,${PNG_BASE64}` })).toContain('markup');
    // A key renamed by an @context inside an item.
    expect(at({ '@type': 'WebPage', name: 'x', subjectOf: { '@context': { pic: 'https://schema.org/image' }, '@type': 'Thing', pic: '/media/demo-1-deal.webp' } })).toEqual(['schema']);
    expect(at({ '@type': 'WebPage', name: 'x', subjectOf: { '@context': 'https://schema.org', '@type': 'Thing', name: 'y' } })).toEqual([]);
    // The landing page's structured data is its own, as its pictures are.
    const landing = { ...LANDING, html: LANDING.html.replace('</head>', `${ld({ '@type': 'Organization', name: 'Billett', logo: '/media/demo-1-deal.webp' })}</head>`) };
    expect(findings([page()], { binary: MEDIA, landing })).toEqual([]);
  });

  it('flags a web app manifest and Windows tile settings, and publishes no manifest or browserconfig file', () => {
    for (const head of [
      '<link rel="manifest" href="/teams/example/">',
      '<link rel="Manifest" href="/teams/example/">',
      '<meta name="msapplication-config" content="/teams/example/">',
      '<meta name="msapplication-TileImage" content="/brand/billett-logo-1024.png">',
      '<meta name="msapplication-task" content="name=Deals;action-uri=/teams/;icon-uri=/media/deals.ico">',
    ]) {
      expect(checks(findings([page({ head })], { binary: MEDIA })), head).toEqual(['markup']);
    }
    const manifest = '{"name":"Billett","icons":[{"src":"/media/demo-1-deal.webp","sizes":"512x512"}]}';
    const tiles = '<?xml version="1.0" encoding="utf-8"?><browserconfig><msapplication><tile><square150x150logo src="/media/demo-1-deal.webp"/></tile></msapplication></browserconfig>';
    for (const [file, text] of [['/site.webmanifest', manifest], ['/brand/site.webmanifest', manifest], ['/media/app.WebManifest', manifest], ['/browserconfig.xml', tiles], ['/brand/browserconfig.xml', tiles], ['/brand/tiles.xml', tiles]] as const) {
      expect(findings([page()], { binary: MEDIA, extra: { [file]: text } }).map((f) => [f.check, f.where]), file).toEqual([['file', file]]);
    }
  });

  it('holds the pictures a published style sheet shows to the ones a page may show', () => {
    const css = (rule: string, more: Partial<ValidationContext> = {}) => checks(findings([page()], { binary: MEDIA, extra: { ...LOGO, '/assets/site.css': rule }, ctx: more }));
    for (const rule of ['.brand-mark { background: url(/brand/billett-logo.svg) center/contain no-repeat; }', `.brand-mark { background: url("${SITE.origin}/brand/billett-logo.svg"); }`, '.brand-mark { background: url( ../brand/billett-logo.svg ); }']) {
      expect(css(rule), rule).toEqual([]);
    }
    for (const rule of [
      '.x { background: url(/media/demo-1-deal.webp); }',
      '.x { background: url(/brand/billett-logo-1024.png); }',
      '.x { background-image: url(\'/brand/billett-logo-512.png\'); }',
      '.x::before { content: url(/media/demo-1-deal.webp); }',
      `.x { background: url(data:image/png;base64,${PNG_BASE64}); }`,
      '.x { mask: url(#m); }',
      '@font-face { font-family: X; src: url(/media/demo-1-deal.webp) format("woff2"); }',
      '.x { background: u\\rl(/media/demo-1-deal.webp); }',
      '.x { background: \\75 rl(/media/demo-1-deal.webp); }',
      '.x { background: image-set("/media/demo-1-deal.webp" 1x); }',
      '.x { background: url(/media/demo-1-deal.webp; }',
      // A comment mark inside a string starts no comment: the rule between two such strings applies.
      '.a::before { content: "/*"; } .x { background: url(/media/demo-1-deal.webp); } .b::after { content: "*/"; }',
    ]) {
      expect(css(rule), rule).toContain('markup');
    }
    // An SVG picture of shapes in a data: link shows only if it is pinned (PAGE_SVG_SHA256).
    const price = LOGO_500.replace(/\n\s*/g, '');
    const rule = `.x { background: url("data:image/svg+xml,${encodeURIComponent(price)}"); }`;
    expect(css(rule)).toEqual(['markup']);
    expect(css(rule, { pageSvgSha256: { [svgPinHash(price)]: 'a test picture' } })).toEqual([]);
  });

  it('reads thousands of pictures in structured data and style sheets quickly', () => {
    const many = (item: object) => `<script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'WebPage', name: 'x', ...item })}</script>`;
    // (The other structured data checks read a block a thousand items deep.)
    let deep: unknown = '/media/demo-1-deal.webp';
    for (let i = 0; i < 1000; i++) deep = { '@type': 'Thing', image: deep };
    for (const head of [
      many({ image: Array.from({ length: 20000 }, () => '/brand/billett-logo-512.png') }),
      many({ image: Array.from({ length: 20000 }, (_v, i) => `/media/demo-${i}.webp`) }),
      many({ subjectOf: Array.from({ length: 20000 }, () => ({ '@type': 'ImageObject', contentUrl: '/brand/billett-logo-512.png', caption: 'Billett' })) }),
      many({ about: deep }),
    ]) {
      const t = Date.now();
      findings([page({ head })], { binary: MEDIA });
      expect(Date.now() - t, head.slice(0, 120)).toBeLessThan(2000);
    }
    for (const rule of [
      '.x { background: url(/brand/billett-logo.svg); }\n'.repeat(20000),
      `.x { background: ${'url('.repeat(20000)}`,
      `.x { background: url("${'url("'.repeat(20000)}`,
      `.x { background: url(${'a'.repeat(20000)}`,
      `.x { background: ${'url(data:'.repeat(20000)}`,
      `.x { background: ${'image-set('.repeat(20000)}`,
      `/* ${'url( '.repeat(20000)} */`,
    ]) {
      const t = Date.now();
      expect(checks(findings([page()], { binary: MEDIA, extra: { ...LOGO, '/assets/site.css': rule } })), rule.slice(0, 60)).toEqual(rule.startsWith('.x { background: url(/brand') ? [] : ['markup']);
      expect(Date.now() - t, rule.slice(0, 60)).toBeLessThan(1000);
    }
  });
});

describe("the templates' markup, and the layout the style sheet draws", () => {
  const data = loadData(root);
  const real: ValidationContext = { cta: 'waitlist', year: 2026, tracedStrings: tracedStrings(data), permittedSnapshots: [] };
  const HUB = '/teams/golden-state-warriors/';
  const RELATED = '<section class="section" aria-labelledby="more-teams">';
  const FOOTER_NAV = '<nav aria-label="Site"><a href="/teams/">Teams</a></nav>';
  let built: Site | null = null;
  const builtSite = (): Site => {
    if (!built) {
      const dir = outDir();
      const result = build({ root, outDir: dir, config: foundation(), data, year: 2026 });
      built = readSite(dir, result.pages);
    }
    return built;
  };
  /** A real hub with `change` made to its markup, checked as built (the real pins and content model): its findings. */
  const hub = (change: (html: string) => string): Finding[] => {
    const s = builtSite();
    const page = s.pages.find((p) => p.path === HUB) as SitePage;
    const changed = { ...page, html: change(page.html) };
    const keep = ['/index.html', '/teams/index.html', `${HUB}index.html`, ...ASSET_FILES.map((file) => `/assets/${file}`)];
    const textFiles = new Map([...s.textFiles].filter(([file]) => keep.includes(file)));
    textFiles.set(`${HUB}index.html`, changed.html);
    const found = validateSite({ pages: [s.pages.find((p) => p.path === '/') as SitePage, changed], textFiles, files: s.files }, real);
    return found.filter((f) => f.where === HUB || f.where === `${HUB}index.html`);
  };
  const before = (marker: string, insert: string) => (html: string) => {
    if (!html.includes(marker)) throw new Error(`no ${marker}`);
    return html.replace(marker, `${insert}${marker}`);
  };
  const markup = (found: Finding[]) => found.filter((f) => f.check === 'markup').map((f) => f.message);

  it('pass a real hub as built', () => {
    expect(hub((html) => html)).toEqual([]);
  });

  it('hold every generated page to the markup the templates write, and the model to all of it', () => {
    const s = builtSite();
    const htmls = s.pages.filter((p) => p.type !== 'landing' && p.type !== 'legal').map((p) => p.html);
    const used = contentModelOf(htmls);
    // Each element the templates write, and nothing they do not: a template that writes new markup
    // needs a change to PAGE_CONTENT_MODEL too.
    expect(Object.keys(used).sort()).toEqual(Object.keys(PAGE_CONTENT_MODEL).sort());
    for (const [key, rule] of Object.entries(used)) {
      const allowed = PAGE_CONTENT_MODEL[key];
      expect(allowed, key).toBeDefined();
      expect([...rule.parents].sort(), key).toEqual([...(allowed?.parents ?? [])].sort());
      for (const attr of rule.attrs) expect(allowed?.attrs.some((a) => a === attr || a.startsWith(`${attr}=`)), `${key} ${attr}`).toBe(true);
      if (rule.text) expect(allowed?.text, key).toBe(true);
    }
  });

  it('flag any element, class set, place, attribute or text the templates do not write, naming the element and its place', () => {
    for (const [change, says] of [
      [before(RELATED, '<p>Seven<span class="join-label">titles in a row</span></p>'), '<span class="join-label"> in <p>, an element the templates do not write'],
      [before(RELATED, '<p>Golden State hosts this one.</p>'), '<p> in <div class="wrap">, where the templates do not put it'],
      [before(RELATED, '<div class="step">Tip-off soon<span>, for now</span></div>'), '<div class="step"> in <div class="wrap">, an element the templates do not write'],
      [before(RELATED, '<div class="footer-row">Seats<span>for fans</span></div>'), 'text directly in <div class="footer-row">'],
      [before(RELATED, '<table cellspacing="0"><tr><td>Golden State</td><td>Warriors</td></tr></table>'), '<table> in <div class="wrap">, an element the templates do not write'],
      [(html: string) => html.replace('<p class="lede">', '<p class="lede" data-x="y">'), '<p class="lede"> with the attribute data-x="y"'],
      [(html: string) => html.replace('type="tel"', 'type="text"'), '<input> with the attribute type="text"'],
      [(html: string) => html.replace('<p class="lede">', '<p class="Lede">'), '<p class="Lede"> in <section class="hero">, an element the templates do not write'],
      [(html: string) => html.replace('<span class="step-num"', 'Step <span class="step-num"'), 'text directly in <li class="card step">'],
      [(html: string) => html.replace('<p class="join-note" id="join-note" aria-live="polite"></p>', '<p class="join-note" id="join-note" aria-live="polite">Seats</p>'), 'text directly in <p class="join-note">'],
      [(html: string) => html.replace('</dl>', '<dt>Arena</dt><dd><small>Chase Center</small></dd></dl>'), '<small> in <dd>, an element the templates do not write'],
    ] as [(html: string) => string, string][]) {
      const found = markup(hub(change));
      expect(found.some((m) => m.includes(says)), `${says}\n${found.join('\n')}`).toBe(true);
    }
  });

  it('read words where site.css parts them, whatever the tags: a block class, and each item of a flex or grid row (gaps included)', () => {
    const footer = (links: string) => (html: string) => html.replace(FOOTER_NAV, `<nav aria-label="Site">${links}</nav>`);
    // Allowed markup: each link in the footer's row sits apart, so the checks must read them apart.
    for (const [change, check] of [
      [footer('<a href="/teams/">Seats from $76</a><a href="/teams/">ers fans can afford</a>'), 'price'],
      [footer('<a href="/teams/">Seven</a><a href="/teams/">titles in a row</a>'), 'number'],
      [footer('<a href="/teams/">Buy on TickPick</a><a href="/teams/">and save</a>'), 'marketplace'],
      [footer('<a href="/teams/">Tip-off TBD</a><a href="/teams/">Golden State</a>'), 'placeholder'],
      [(html: string) => html.replace('<span>© 2026 Billett</span>', '<span>© 2026 Billett</span><span>Tip-off TBD</span><span>Golden State hosts</span>'), 'placeholder'],
    ] as [(html: string) => string, CheckId][]) {
      expect(checks(hub(change)), check).toContain(check);
      expect(checks(hub(change)), check).not.toContain('markup');
    }
    // Set apart from the content model (tests pin their own markup), the reading still parts them.
    for (const [body, check] of [
      ['<p>Buy on Tick<b>Pick</b><span class="join-label">and save tonight</span></p>', 'marketplace'],
      ['<p>Seats from $76<span class="join-label">ers fans can afford</span></p>', 'price'],
      ['<p>Seven<span class="join-label">titles in a row</span></p>', 'number'],
      ['<p>Tip-off: TBD<span class="join-label">Golden State hosts this one</span></p>', 'placeholder'],
      ['<div class="step">Tip-off TBD<span>s for now</span></div>', 'placeholder'],
      ['<div class="footer-row">Seats from<span>five dollars</span></div>', 'price'],
      ['<ul class="league-nav"><span>Seven</span><span>titles</span></ul>', 'number'],
      ['<footer class="footer"><nav><a href="/">Seven</a><a href="/">titles</a></nav></footer>', 'number'],
      ['<div class="topbar"><div class="wrap"><span>Seven</span><span>titles</span></div></div>', 'number'],
    ] as [string, CheckId][]) {
      expect(checks(findings([page({ body })], { ctx: { tracedStrings: [...ctx.tracedStrings, 'Philadelphia 76ers', '76ers'] } })), body).toContain(check);
    }
    // A row a class lays out only inside another (".footer nav") is no row elsewhere: its links join.
    expect(findings([page({ body: '<nav><a href="/">Golden 1</a><a href="/"> Center</a></nav>' })])).toEqual([]);
  });

  it('flag a size-reducing element inside another on a generated page', () => {
    const tiny = (x: string, n: number) => `${'<small>'.repeat(n)}${x}${'</small>'.repeat(n)}`;
    for (const body of [`<p>Buy on Tick${tiny('x', 12)}Pick tonight</p>`, `<p>Se${tiny('x', 12)}ven titles in a row</p>`, '<p>a<sub><sup>x</sup></sub>b</p>']) {
      const found = findings([page({ body })]);
      expect(found.some((f) => f.check === 'markup' && f.message.includes('both draw their text smaller')), body).toBe(true);
    }
  });

  it('knows every display rule in the pinned style sheet', () => {
    // PAGE_LAYOUT is site.css's display rules, as written: a new one needs its place there.
    const css = readFileSync(path.join(root, 'seo', 'assets', 'site.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, ' ');
    const rules: { selector: string; display: string }[] = [];
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      for (const d of (m[2] ?? '').matchAll(/(?:^|;)\s*display\s*:\s*([^;]*)/gi)) {
        for (const selector of (m[1] ?? '').split(',')) rules.push({ selector: selector.trim().replace(/\s+/g, ' '), display: (d[1] ?? '').trim() });
      }
    }
    expect(rules).toEqual([...PAGE_LAYOUT]);
  });

  it('read pages of thousands of elements quickly', () => {
    const cases: [string, () => unknown][] = [
      ['deep rows', () => findings([page({ body: `${'<div class="footer-row">'.repeat(5000)}x${'</div>'.repeat(5000)}` })])],
      ['flat row items', () => findings([page({ body: `<footer class="footer"><nav>${'<a href="/">x</a>'.repeat(5000)}</nav></footer>` })])],
      ['deep small', () => findings([page({ body: `<p>${'<small>'.repeat(5000)}x${'</small>'.repeat(5000)}</p>` })])],
      ['real model, deep', () => hub(before(RELATED, `${'<div class="wrap">'.repeat(5000)}x${'</div>'.repeat(5000)}`))],
      ['real model, flat', () => hub(before(RELATED, '<span class="a b c d">x</span>'.repeat(5000)))],
    ];
    for (const [what, run] of cases) {
      const t = Date.now();
      run();
      expect(Date.now() - t, what).toBeLessThan(1500);
    }
  });
});

describe('long runs in a page or file', () => {
  // Each is read in one pass: a reader that rescans a run from every place in it takes minutes on a page of a few hundred KB.
  const RUN = 200_000;
  const timed = <T>(what: string, run: () => T): T => {
    const t = Date.now();
    const result = run();
    expect(Date.now() - t, what).toBeLessThan(1000);
    return result;
  };
  const spaces = ' '.repeat(RUN);

  it("trims the spaces around a row's items in one pass", () => {
    expect(timed('spaces inside a row', () => findings([page({ body: `<p><a class="nav-cta" href="#join">Join the${spaces}waitlist</a></p>` })]))).toEqual([]);
    expect(timed('spaces at the end of a row', () => findings([page({ body: `<p><a class="nav-cta" href="#join">Join the waitlist${spaces}</a></p>` })]))).toEqual([]);
    // Still read as a browser shows the row: the spaces between its items dropped.
    expect(checks(timed('spaces between items', () => findings([page({ body: `<p><a class="nav-cta" href="#join"><span>Stub</span>${spaces}<span>Hub</span></a></p>` })])))).toEqual(['marketplace']);
  });

  it('reads a url() with long runs of spaces in one pass, in an SVG attribute and in a style sheet', () => {
    const svg = (value: string) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path mask="${value}" d="M0 0"/></svg>`;
    // Left open, the url() shows nothing a browser reads as these checks would: a finding.
    for (const value of [`url(${spaces}#m`, `url(${spaces}`, `url("#m"${spaces}`, `url(#m${spaces}x)`]) {
      expect(checks(timed(value.slice(0, 12), () => findings([page({ body: svg(value) })]))), value.slice(0, 12)).toContain('markup');
    }
    // Closed, it reads as written without the spaces.
    const closed = timed('closed, in an SVG attribute', () => findings([page({ body: svg(`url(${spaces}"#m"${spaces})`) })]));
    expect(closed.map((f) => f.check)).toEqual(findings([page({ body: svg('url("#m")') })]).map((f) => f.check));
    const css = (rule: string) => findings([page()], { extra: { '/assets/site.css': rule, '/brand/billett-logo.svg': '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>' } });
    expect(checks(timed('left open, in a style sheet', () => css(`.x { mask: url(${spaces}x }`)))).toEqual(['markup']);
    expect(timed('closed, in a style sheet', () => css(`.x { mask: url(${spaces}/brand/billett-logo.svg${spaces}) }`))).toEqual([]);
    expect(checks(timed('another file, in a style sheet', () => css(`.x { mask: url(${spaces}/brand/other.svg${spaces}) }`)))).toEqual(['link', 'markup']);
  });

  it('reads data: links whose parameters never reach their "," in one pass', () => {
    for (const unit of ['data:image/svg+xml;', 'data:text/plain;base64;', 'data:text/html;charset=utf-8;', 'data:image/svg+xml;"']) {
      const run = unit.repeat(Math.ceil(RUN / unit.length));
      timed(`${unit} in a page`, () => findings([page({ body: `<p>${run.replace(/"/g, '&quot;')}</p>` })]));
      timed(`${unit} in a text file`, () => marketplaceFindings('/llms.txt', run));
      timed(`${unit} in an attribute`, () => marketplaceFindings('/x/', `<p title='${run}'>x</p>`));
    }
    // And still read: the payload after a long run of parameters, as text or as base64.
    const named = (text: string) => marketplaceFindings('/llms.txt', text).length > 0;
    const params = 'data:text/plain;a=b;'.repeat(Math.ceil(RUN / 20));
    expect(timed('a payload after the run', () => named(`${params}x,Stub%48ub`))).toBe(true);
    expect(timed('a base64 payload after the run', () => named(`${params}base64,${Buffer.from('Seats on StubHub').toString('base64')}`))).toBe(true);
    expect(named(`data:text/plain;base64,${Buffer.from('Seats on StubHub').toString('base64')}`)).toBe(true);
    expect(named('data:text/plain;charset=utf-8,Stub%48ub')).toBe(true);
    expect(named('data:text/plain,Stub%48ub')).toBe(true);
    // A payload under another parameter than base64 is read as text, as a browser shows it.
    expect(named(`data:text/plain;base64x,${Buffer.from('Seats on StubHub').toString('base64')}`)).toBe(false);
  });
});
