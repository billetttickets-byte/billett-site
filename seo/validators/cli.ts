/**
 * Runs the validators.
 *
 *   npm run validate                  builds the committed config into a temporary folder and
 *                                     checks every file; while that publishes no generated pages
 *                                     (mode off), it also builds and checks a foundation preview,
 *                                     so the next mode's pages are checked before they can ship.
 *                                     Exits 1 on any finding: CI and the deploy stop there.
 *   npm run validate -- --dir <dir>   checks a folder as it is; every page but / counts as
 *                                     generated.
 *   npm run validate -- --test-pages  builds a foundation preview with the acceptance test pages
 *                                     (seo/validators/test-pages/) added as hubs. It must fail,
 *                                     naming those two pages and nothing else (spec section 6).
 *   npm run ledger                    adds the committed build's pages to seo/data/published.json.
 */

import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build, type BuiltPage } from '../build.ts';
import { dueForReview, loadData, type SiteData as Data } from '../data.ts';
import { loadConfig, repoRoot, type SiteConfig, sitePolicy } from '../gates.ts';
import { type CheckId, type Finding, type Site, type SitePage, validateSite, type ValidationContext } from './index.ts';
import { type LedgerPage, ledgerProblems, readLedger, updateLedger, writeLedger } from './ledger.ts';

/** The acceptance test pages (spec section 6): real hubs with one problem each, never published. */
export const TEST_PAGES_DIR = 'seo/validators/test-pages';

const TEXT_FILE = /\.(html?|css|js|mjs|txt|xml|json|md|svg|webmanifest)$/i;

/** Every file in a built folder: text files read, HTML pages typed from the build where known. */
export function readSite(dir: string, built: readonly Pick<BuiltPage, 'path' | 'type'>[] = []): Site {
  const types = new Map(built.map((page) => [page.path, page.type as string]));
  const site: Site = { pages: [], textFiles: new Map(), files: new Set() };
  const walk = (folder: string) => {
    for (const name of readdirSync(folder).sort()) {
      const full = path.join(folder, name);
      if (statSync(full).isDirectory()) {
        walk(full);
        continue;
      }
      const file = `/${path.relative(dir, full).split(path.sep).join('/')}`;
      site.files.add(file);
      if (!TEXT_FILE.test(name)) continue;
      const text = readFileSync(full, 'utf8');
      site.textFiles.set(file, text);
      if (!/\.html?$/i.test(name)) continue;
      const pagePath = file.endsWith('/index.html') ? file.slice(0, -'index.html'.length) : file;
      site.pages.push({ path: pagePath, type: pagePath === '/' ? 'landing' : (types.get(pagePath) ?? 'unknown'), html: text });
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

/**
 * Builds a config into a temporary folder, checks it, and removes the folder. With testPages, the
 * acceptance test pages are added to the build as /teams/test-<name>/ before the check.
 */
export function validateBuild(root: string, config: SiteConfig, data: Data, opts: { label: string; ledger: boolean; today: string; year: number; testPages?: boolean }): Run {
  const outDir = mkdtempSync(path.join(os.tmpdir(), 'billett-validate-'));
  try {
    const result = build({ root, outDir, config, data, year: opts.year });
    if (opts.testPages) {
      for (const name of readdirSync(path.join(root, TEST_PAGES_DIR)).filter((file) => file.endsWith('.html'))) {
        const folder = path.join(outDir, 'teams', `test-${name.slice(0, -'.html'.length)}`);
        mkdirSync(folder, { recursive: true });
        cpSync(path.join(root, TEST_PAGES_DIR, name), path.join(folder, 'index.html'));
      }
    }
    const ctx: ValidationContext = { cta: config.cta, year: opts.year, tracedStrings: tracedStrings(data), permittedSnapshots: [] };
    const findings = validateSite(readSite(outDir, result.pages), ctx);
    if (opts.ledger && result.pages.length > 0) {
      const pages: LedgerPage[] = result.pages.map((page) => ({ path: page.path, indexed: page.robots === 'index,follow' }));
      const budgets = { pages: config.budgets.pages_per_week_max, indexed: config.budgets.indexed_pages_per_week_max };
      for (const message of ledgerProblems(readLedger(root), pages, budgets, opts.today)) findings.push({ check: 'budget', where: 'seo/data/published.json', message });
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

  if (args.includes('--update-ledger')) {
    const outDir = mkdtempSync(path.join(os.tmpdir(), 'billett-ledger-'));
    try {
      const result = build({ root, outDir, config, data, year });
      const before = readLedger(root);
      const after = updateLedger(before, result.pages.map((page) => ({ path: page.path, indexed: page.robots === 'index,follow' })), today);
      writeLedger(root, after);
      console.log(`seo/data/published.json: ${after.pages.length - before.pages.length} page(s) added, ${after.pages.length} in all.`);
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
    runs.push({ label: dir, pages: site.pages.filter((page) => page.type !== 'landing').length, findings: validateSite(site, ctx) });
  } else {
    runs.push(validateBuild(root, config, data, { label: `the committed config (mode ${config.mode})`, ledger: true, today, year }));
    if (sitePolicy(config).pageTypes.length === 0) {
      runs.push(validateBuild(root, preview, data, { label: 'a foundation preview (not published)', ledger: false, today, year }));
    }
  }

  const text = runs.map(formatRun).join('\n\n');
  console.log(text);
  const inCi = process.env.GITHUB_ACTIONS === 'true';
  for (const team of dueForReview(data.teams, today)) {
    const message = `${team.slug}: its reviewBy date (${team.reviewBy}) has come. Re-verify its facts, then move or drop the date.`;
    console.warn(inCi ? `::warning title=Check again::${message}` : `Warning: ${message}`);
  }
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
