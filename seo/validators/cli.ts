/**
 * Runs the validators.
 *
 *   npm run validate                  builds the committed config into a temporary folder and
 *                                     checks every file; while that publishes no generated pages
 *                                     (mode off), it also builds and checks a foundation preview,
 *                                     so the next mode's pages are checked before they can ship.
 *                                     Exits 1 on any finding: CI and the deploy stop there.
 *   npm run validate -- --dir <dir>   checks a folder as it is; every page but / and the legal
 *                                     pages (LEGAL_PAGES) counts as generated.
 *   npm run validate -- --test-pages  builds a foundation preview with the acceptance test pages
 *                                     (seo/validators/test-pages/) added as hubs. It must fail,
 *                                     naming those two pages and nothing else (spec section 6).
 *   npm run ledger                    adds the committed build's pages to seo/data/published.json,
 *                                     dating pages new since main today, and pages main has on
 *                                     the day they landed there.
 *
 *   --base <git ref>                  compares seo/data/published.json with the ledger at that
 *                                     commit, and counts the weekly budgets by the day each page
 *                                     reached it, read from its history (so CI fetches it all).
 *                                     A pull request's check uses main; a push, main as it was
 *                                     before the push (all zeros when the push created the
 *                                     branch: then every page counts as new); npm run ledger,
 *                                     origin/main when it can.
 */

import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type BuiltPage } from '../build.ts';
import { dueForReview, loadData, type SiteData as Data } from '../data.ts';
import { loadConfig, repoRoot, type SiteConfig, sitePolicy } from '../gates.ts';
import { type CheckId, type Finding, isLandingFile, LEGAL_PAGES, type Site, type SitePage, validateSite, type ValidationContext } from './index.ts';
import { addLanded, type Base, baseOf, type Landed, LEDGER_FILE, type Ledger, type LedgerPage, ledgerProblems, parseLedger, readLedger, updateLedger, writeLedger } from './ledger.ts';

/** The acceptance test pages (spec section 6): real hubs with one problem each, never published. */
export const TEST_PAGES_DIR = 'seo/validators/test-pages';

/**
 * Every file in a built folder. A file with no NUL byte anywhere is read as text, so every text
 * file is checked whatever its name (one with a NUL is not, and validateSite reports a page or
 * text file that has one: a browser drops a NUL from a page's text); pages (.html and .htm only:
 * a browser reads .xhtml and .xht as XML, and validateSite flags those) are typed from the build
 * where known, "/" is the landing page, the legal pages are typed by address (a copied index.html
 * at a LEGAL_PAGES address), and any other page is "unknown" and checked as generated.
 */
export function readSite(dir: string, built: readonly Pick<BuiltPage, 'path' | 'type'>[] = []): Site {
  const types = new Map(built.map((page) => [page.path, page.type as string]));
  const fileSha256 = new Map<string, string>();
  const site: Site = { pages: [], textFiles: new Map(), files: new Set(), fileSha256 };
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const full = path.join(folder, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      const file = `/${path.relative(dir, full).split(path.sep).join('/')}`;
      site.files.add(file);
      const bytes = readFileSync(full);
      // Its bytes' sha256, for the pinned pictures (PAGE_PICTURES and the like in index.ts).
      fileSha256.set(file, createHash('sha256').update(bytes).digest('hex'));
      if (bytes.includes(0)) continue;
      const text = bytes.toString('utf8');
      site.textFiles.set(file, text);
      if (!/\.html?$/i.test(name)) continue;
      const pagePath = file.endsWith('/index.html') ? file.slice(0, -'index.html'.length) : file;
      // The build's own pages by their type; the landing page and the legal pages it copies by address.
      const copied = !types.has(pagePath) && isLandingFile(file);
      const type = pagePath === '/' ? 'landing' : (types.get(pagePath) ?? (copied && LEGAL_PAGES.includes(pagePath) ? 'legal' : 'unknown'));
      site.pages.push({ path: pagePath, type, html: text });
    }
  };
  walk(dir);
  return site;
}

/** Strings from the sourced data that may hold digits: names of teams, venues, cities, leagues. */
export function tracedStrings(data: Data): string[] {
  const strings = new Set<string>();
  for (const league of data.leagues) for (const s of [league.name, league.fullName]) strings.add(s);
  for (const team of data.teams) {
    for (const s of [team.name, team.shortName, team.conference, team.division, team.venue.name, team.venue.city]) if (s) strings.add(s);
  }
  return [...strings];
}

export interface Run {
  label: string;
  pages: number;
  findings: Finding[];
}

/** How many versions of the ledger are read from git at a time: memory stays flat as history grows. */
const BATCH = 25;

/**
 * main's ledger at a git ref (an empty one if the ref has no such file yet), and the day each of
 * its entries landed: the ledger as each commit on the ref's first-parent line that changed it
 * had it, oldest first, dated by the commit's UTC day. Throws if git cannot read the ref, or if
 * the clone is shallow, since a cut-off history would date old pages as new. Shape problems in
 * the ref's own ledger are returned, not thrown, so a pull request that repairs them can pass.
 */
export function ledgerAt(root: string, ref: string): Base & { problems: string[] } {
  const run = (args: string[], input?: string) => execFileSync('git', args, { cwd: root, input, maxBuffer: 256 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] });
  const git = (args: string[], input?: string) => run(args, input).toString('utf8');
  const commit = git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).trim();
  if (git(['rev-parse', '--is-shallow-repository']).trim() === 'true') throw new Error('the clone is shallow, so main\'s history cannot be read: fetch it all (git fetch --unshallow; in CI, fetch-depth: 0)');
  // Each commit is compared with its first parent, so a merge counts on the day it landed on main.
  const commits = git(['log', '--first-parent', '--reverse', '--format=%H %ct', commit, '--', LEDGER_FILE])
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [hash, time] = line.split(' ');
      return { hash: hash as string, day: new Date(Number(time) * 1000).toISOString().slice(0, 10) };
    });
  // The ledger's blob after each of those commits, in one call (none where a commit deleted it).
  const blobs = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], commits.map((c) => `${c.hash}:${LEDGER_FILE}\n`).join(''))
    .split('\n')
    .slice(0, commits.length)
    .map((line) => (/ blob$/.test(line) ? line.split(' ')[0] : null));
  const landed: Landed = { added: new Map(), indexed: new Map() };
  let last: { ledger: Ledger; problems: string[] } = { ledger: { pages: [] }, problems: [] };
  const versions = commits.map((c, i) => ({ day: c.day, blob: blobs[i] ?? null }));
  for (let at = 0; at < versions.length; at += BATCH) {
    const batch = versions.slice(at, at + BATCH);
    const wanted = batch.filter((v) => v.blob);
    const out = wanted.length > 0 ? run(['cat-file', '--batch'], wanted.map((v) => `${v.blob}\n`).join('')) : Buffer.alloc(0);
    let pos = 0;
    for (const version of batch) {
      if (!version.blob) {
        last = { ledger: { pages: [] }, problems: [] };
        continue;
      }
      // Each object comes as "<name> blob <size>\n<bytes>\n".
      const eol = out.indexOf(10, pos);
      const size = Number(out.subarray(pos, eol).toString('utf8').split(' ')[2]);
      last = parseLedger(out.subarray(eol + 1, eol + 1 + size).toString('utf8'));
      pos = eol + 1 + size + 1;
      addLanded(landed, version.day, last.ledger);
    }
  }
  return { ledger: last.ledger, landed, problems: last.problems };
}

/**
 * Builds a config into a temporary folder, checks it, and removes the folder. With testPages, the
 * acceptance test pages are added to the build as /teams/test-<name>/ before the check, their
 * note comment taken off and their footer year set to the build's.
 */
export function validateBuild(root: string, config: SiteConfig, data: Data, opts: { label: string; ledger: boolean; today: string; year: number; testPages?: boolean; base?: Base | null }): Run {
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'billett-validate-'));
  try {
    const result = build({ root, outDir, config, data, year: opts.year });
    if (opts.testPages) {
      for (const name of readdirSync(path.join(root, TEST_PAGES_DIR)).filter((file) => file.endsWith('.html'))) {
        const folder = path.join(outDir, 'teams', `test-${name.slice(0, -'.html'.length)}`);
        mkdirSync(folder, { recursive: true });
        // The note at the top of each file says what it is for; pages carry no comments.
        const page = readFileSync(path.join(root, TEST_PAGES_DIR, name), 'utf8')
          .replace(/^<!--[\s\S]*?-->\s*/, '')
          .replace(/© \d{4} Billett/g, `© ${opts.year} Billett`);
        writeFileSync(path.join(folder, 'index.html'), page);
      }
    }
    const ctx: ValidationContext = { cta: config.cta, year: opts.year, tracedStrings: tracedStrings(data), permittedSnapshots: [] };
    const findings = validateSite(readSite(outDir, result.pages), ctx);
    if (opts.ledger) {
      const read = readLedger(root);
      const pages: LedgerPage[] = result.pages.map((page) => ({ path: page.path, indexed: page.robots === 'index,follow' }));
      const budgets = { pages: config.budgets.pages_per_week_max, indexed: config.budgets.indexed_pages_per_week_max };
      for (const message of [...read.problems, ...ledgerProblems(read.ledger, pages, budgets, opts.today, opts.base ?? null)]) {
        findings.push({ check: 'budget', where: LEDGER_FILE, message: message.startsWith(`${LEDGER_FILE}: `) ? message.slice(LEDGER_FILE.length + 2) : message });
      }
    }
    return { label: opts.label, pages: result.pages.length, findings };
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
}

export function formatRun(run: Run): string {
  const lines = [`## Validators: ${run.label} (${run.pages} generated page${run.pages === 1 ? '' : 's'})`, ''];
  if (run.findings.length === 0) lines.push('- every check passed');
  const byCheck = new Map<CheckId, Finding[]>();
  for (const finding of run.findings) byCheck.set(finding.check, [...(byCheck.get(finding.check) ?? []), finding]);
  for (const [check, findings] of byCheck) {
    lines.push(`- FAIL ${check} (${findings.length})`);
    for (const finding of findings.slice(0, 20)) lines.push(`  - ${finding.where}: ${finding.message}`);
    if (findings.length > 20) lines.push(`  - and ${findings.length - 20} more`);
  }
  return lines.join('\n');
}

async function main(): Promise<void> {
  const root = repoRoot();
  const args = process.argv.slice(2);
  const today = new Date().toISOString().slice(0, 10);
  const year = new Date().getUTCFullYear();
  const parsed = loadConfig(root);
  if (!parsed.ok) throw new Error(`seo/config.json: ${parsed.problems.join('; ')}`);
  const config = parsed.config;
  const data = loadData(root);

  const baseAt = args.indexOf('--base');
  const baseRef = baseAt >= 0 ? args[baseAt + 1] : undefined;
  if (baseAt >= 0 && !baseRef) throw new Error('--base needs a git ref');
  const inCi = process.env.GITHUB_ACTIONS === 'true';
  const warn = (message: string, title = 'Validators') => console.warn(inCi ? `::warning title=${title}::${message}` : `Warning: ${message}`);
  /** main's ledger at a ref. A push that created the branch names no earlier commit (all zeros): then every page counts as new. */
  const readBase = (ref: string): Base => {
    if (/^0{40}$/.test(ref)) return baseOf({ pages: [] });
    const read = ledgerAt(root, ref);
    for (const problem of read.problems) warn(`main's ledger at ${ref}: ${problem}; its readable entries are used`);
    return read;
  };

  if (args.includes('--update-ledger')) {
    let base: Base | null = null;
    try {
      base = readBase(baseRef ?? 'origin/main');
    } catch (err) {
      if (baseRef) throw err;
      console.warn(`Warning: origin/main could not be read (${err instanceof Error ? err.message.split('\n')[0] : err}), so existing dates are kept. Fetch main and run this again before merging.`);
    }
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'billett-ledger-'));
    try {
      const result = build({ root, outDir, config, data, year });
      const before = readLedger(root);
      if (before.problems.length > 0) throw new Error(before.problems.join('; '));
      const after = updateLedger(before.ledger, result.pages.map((page) => ({ path: page.path, indexed: page.robots === 'index,follow' })), today, base);
      writeLedger(root, after);
      console.log(`${LEDGER_FILE}: ${after.pages.length - before.ledger.pages.length} page(s) added, ${after.pages.length} in all.`);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
    return;
  }

  const runs: Run[] = [];
  const dirAt = args.indexOf('--dir');
  const preview: SiteConfig = { ...config, mode: 'foundation', paused: false, cta: 'waitlist', index_hubs: false };
  if (args.includes('--test-pages')) {
    runs.push(validateBuild(root, preview, data, { label: 'a foundation preview with the acceptance test pages (must fail)', ledger: false, today, year, testPages: true }));
  } else if (dirAt >= 0) {
    const dir = args[dirAt + 1];
    if (!dir) throw new Error('--dir needs a folder');
    const site = readSite(path.resolve(dir));
    const ctx: ValidationContext = { cta: config.cta, year, tracedStrings: tracedStrings(data), permittedSnapshots: [] };
    runs.push({ label: dir, pages: site.pages.filter((page) => page.type !== 'landing' && page.type !== 'legal').length, findings: validateSite(site, ctx) });
  } else {
    let base: Base | null = null;
    const findings: Finding[] = [];
    if (baseRef) {
      try {
        base = readBase(baseRef);
      } catch (err) {
        findings.push({ check: 'budget', where: LEDGER_FILE, message: `main's ledger could not be read at ${baseRef}: ${err instanceof Error ? err.message.split('\n')[0] : err}` });
      }
    }
    const run = validateBuild(root, config, data, { label: `the committed config (mode ${config.mode})`, ledger: true, today, year, base });
    run.findings.unshift(...findings);
    runs.push(run);
    if (sitePolicy(config).pageTypes.length === 0) {
      runs.push(validateBuild(root, preview, data, { label: 'a foundation preview (not published)', ledger: false, today, year }));
    }
  }

  const text = runs.map(formatRun).join('\n\n');
  console.log(text);
  for (const team of dueForReview(data.teams, today)) warn(`${team.slug}: its reviewBy date (${team.reviewBy}) has come. Re-verify its facts, then move or drop the date.`, 'Check again');
  if (inCi) for (const run of runs) for (const f of run.findings) console.log(`::error title=Validator ${f.check}::${f.where}: ${f.message.replace(/\r?\n/g, ' ')}`);
  if (process.env.GITHUB_STEP_SUMMARY) {
    const { appendFileSync } = await import('node:fs');
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  }
  process.exitCode = runs.some((run) => run.findings.length > 0) ? 1 : 0;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
