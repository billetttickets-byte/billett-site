/**
 * The site generator: writes _site/, which the deploy workflow publishes as-is.
 *
 *   1. Copies the landing page, media/, brand/ and CNAME byte for byte. Nothing else from the
 *      repo is ever published, so the sources in seo/ are never served.
 *   2. Publishes only the page types seo/gates.ts allows for the current mode. In off that is
 *      none: the landing page and nothing else.
 *   3. With any generated page, writes the files crawlers read: robots.txt, sitemap.xml (indexed
 *      pages only) and llms.txt (templates/crawler-files.ts).
 *
 * It fails closed: an invalid config or bad data stops the build before anything is written, and
 * pages are written to a staging folder that replaces _site/ only once every page is done. A
 * failed build leaves _site/ as it was.
 *
 *   npm run build
 */

import { cpSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type SiteData, dataProblems, dueForReview, loadData } from './data.ts';
import { type PageType, type SiteConfig, type SitePolicy, loadConfig, repoRoot, ruleProblems, sitePolicy } from './gates.ts';
import { ASSET_FILES, LANDING_FILES, SERVED_COUNTRIES } from './site.ts';
import { llmsTxt, robotsTxt, SITEMAP_PATH, sitemapXml } from './templates/crawler-files.ts';
import { type Crumb, type Page, type RenderContext, renderPage } from './templates/layout.ts';
import { teamHub } from './templates/team-hub.ts';
import { TEAMS_INDEX_PATH, teamsIndex } from './templates/teams-index.ts';

export interface BuildOptions {
  /** The repository root (holds index.html, media/, brand/, CNAME and seo/). */
  root: string;
  /** Where to write; replaced entirely, and only by a complete build. */
  outDir: string;
  /** Overrides seo/config.json (tests). */
  config?: SiteConfig;
  /** Overrides seo/data (tests). */
  data?: SiteData;
  /** For the footer's copyright line. */
  year?: number;
}

export interface BuiltPage {
  type: PageType;
  path: string;
  title: string;
  description: string;
  robots: Page['robots'];
  /** The written file, relative to outDir. */
  file: string;
}

export interface BuildResult {
  config: SiteConfig;
  pages: BuiltPage[];
}

export function build(opts: BuildOptions): BuildResult {
  const config = opts.config ?? configOrThrow(opts.root);
  const rules = ruleProblems(config);
  if (rules.length > 0) throw new Error(`seo/config.json breaks the mode table:\n- ${rules.join('\n- ')}`);
  const policy = sitePolicy(config);
  for (const entry of LANDING_FILES) {
    if (!existsSync(path.join(opts.root, entry))) throw new Error(`The landing page file ${entry} is missing`);
  }

  // Render every page in memory first: bad data or a template error stops here, before any write.
  const pages = policy.pageTypes.length === 0 ? [] : renderPages(opts, config, policy);

  const staging = `${opts.outDir}.partial`;
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true });
  try {
    for (const entry of LANDING_FILES) cpSync(path.join(opts.root, entry), path.join(staging, entry), { recursive: true });
    for (const page of pages) {
      const target = path.join(staging, page.file);
      if (existsSync(target)) throw new Error(`${page.path}: would overwrite a landing page file`);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, page.html);
    }
    if (pages.length > 0) {
      mkdirSync(path.join(staging, 'assets'), { recursive: true });
      for (const asset of ASSET_FILES) cpSync(path.join(opts.root, 'seo', 'assets', asset), path.join(staging, 'assets', asset));
      const crawlerFiles: [string, string][] = [['robots.txt', robotsTxt()], [SITEMAP_PATH.slice(1), sitemapXml(pages)], ['llms.txt', llmsTxt(pages, policy)]];
      for (const [name, text] of crawlerFiles) {
        if (existsSync(path.join(staging, name))) throw new Error(`/${name}: would overwrite a landing page file`);
        writeFileSync(path.join(staging, name), text);
      }
    }
  } catch (err) {
    rmSync(staging, { recursive: true, force: true });
    throw err;
  }
  rmSync(opts.outDir, { recursive: true, force: true });
  renameSync(staging, opts.outDir);
  return { config, pages: pages.map(({ html: _html, ...page }) => page) };
}

function renderPages(opts: BuildOptions, config: SiteConfig, policy: SitePolicy): (BuiltPage & { html: string })[] {
  const allowed = (type: PageType) => policy.pageTypes.includes(type);
  const data = opts.data ?? loadData(opts.root);
  const problems = dataProblems(data);
  if (problems.length > 0) throw new Error(`seo/data has problems:\n- ${problems.join('\n- ')}`);
  const footerLinks: Crumb[] = [];
  if (allowed('teams_index')) footerLinks.push({ name: 'Teams', path: TEAMS_INDEX_PATH });
  const ctx: RenderContext = { policy, year: opts.year ?? new Date().getUTCFullYear(), footerLinks };

  // Hubs only for teams Billett serves (seo/site.ts); the others stay in the data.
  const served = data.teams.filter((team) => SERVED_COUNTRIES.includes(team.venue.country));
  const pages: Page[] = [];
  if (allowed('teams_index')) pages.push(teamsIndex(data.leagues, served, ctx));
  if (allowed('team_hub')) {
    for (const team of served) {
      const league = data.leagues.find((candidate) => candidate.id === team.league);
      if (!league) throw new Error(`Team ${team.slug} has an unknown league`);
      pages.push(teamHub(team, league, served, ctx));
    }
  }

  const seen = new Set<string>();
  return pages.map((page) => {
    if (!allowed(page.type)) throw new Error(`${page.path}: ${page.type} pages are not allowed in ${config.mode}`);
    if (!/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)+$/.test(page.path)) throw new Error(`${page.path}: not a valid page path`);
    if (seen.has(page.path)) throw new Error(`${page.path}: two pages share this path`);
    seen.add(page.path);
    const file = path.join(page.path.slice(1), 'index.html');
    return { type: page.type, path: page.path, title: page.title, description: page.description, robots: page.robots, file, html: renderPage(page, ctx) };
  });
}

function configOrThrow(root: string): SiteConfig {
  const parsed = loadConfig(root);
  if (!parsed.ok) throw new Error(`seo/config.json is invalid:\n- ${parsed.problems.join('\n- ')}`);
  return parsed.config;
}

function main(): void {
  const root = repoRoot();
  const outDir = path.join(root, '_site');
  const { config, pages } = build({ root, outDir });
  const counts = new Map<string, number>();
  for (const page of pages) counts.set(page.type, (counts.get(page.type) ?? 0) + 1);
  const summary = [...counts].map(([type, count]) => `${count} ${type}`).join(', ');
  console.log(`Built _site/ in mode ${config.mode}: the landing page${summary ? ` + ${summary}` : ' only'}.`);
  // The data is checked in every mode, even when no page uses it, and temporary facts are flagged.
  const today = new Date().toISOString().slice(0, 10);
  for (const team of dueForReview(loadData(root).teams, today)) {
    console.warn(`Check again: ${team.slug} (reviewBy ${team.reviewBy}). Re-verify its facts, then move or drop the date.`);
  }
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
