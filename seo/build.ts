/**
 * The site generator: writes _site/, which the deploy workflow publishes as-is.
 *
 *   1. Copies the landing page, media/, brand/ and CNAME byte for byte. Nothing else from the
 *      repo is ever published, so the sources in seo/ are never served.
 *   2. Publishes only the page types seo/gates.ts allows for the current mode. In off that is
 *      none: the landing page and nothing else.
 *
 * It fails closed: an invalid config or bad data stops the build; nothing half-right is written.
 *
 *   npm run build
 */

import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { type SiteData, dataProblems, loadData } from './data.ts';
import { type PageType, type SiteConfig, loadConfig, repoRoot, ruleProblems, sitePolicy } from './gates.ts';
import { ASSET_FILES, LANDING_FILES } from './site.ts';
import { type Crumb, type Page, type RenderContext, renderPage } from './templates/layout.ts';
import { teamHub } from './templates/team-hub.ts';
import { TEAMS_INDEX_PATH, teamsIndex } from './templates/teams-index.ts';

export interface BuildOptions {
  /** The repository root (holds index.html, media/, brand/, CNAME and seo/). */
  root: string;
  /** Where to write; replaced entirely. */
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

  rmSync(opts.outDir, { recursive: true, force: true });
  mkdirSync(opts.outDir, { recursive: true });
  for (const entry of LANDING_FILES) {
    const from = path.join(opts.root, entry);
    if (!existsSync(from)) throw new Error(`The landing page file ${entry} is missing`);
    cpSync(from, path.join(opts.outDir, entry), { recursive: true });
  }

  const allowed = (type: PageType) => policy.pageTypes.includes(type);
  if (policy.pageTypes.length === 0) return { config, pages: [] };

  const data = opts.data ?? loadData(opts.root);
  const problems = dataProblems(data);
  if (problems.length > 0) throw new Error(`seo/data has problems:\n- ${problems.join('\n- ')}`);
  const footerLinks: Crumb[] = [];
  if (allowed('teams_index')) footerLinks.push({ name: 'Teams', path: TEAMS_INDEX_PATH });
  const ctx: RenderContext = { policy, year: opts.year ?? new Date().getFullYear(), footerLinks };

  const pages: Page[] = [];
  if (allowed('teams_index')) pages.push(teamsIndex(data.leagues, data.teams, ctx));
  if (allowed('team_hub')) {
    for (const team of data.teams) {
      const league = data.leagues.find((candidate) => candidate.id === team.league);
      if (!league) throw new Error(`Team ${team.slug} has an unknown league`);
      pages.push(teamHub(team, league, data.teams, ctx));
    }
  }

  const built: BuiltPage[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    if (!allowed(page.type)) throw new Error(`${page.path}: ${page.type} pages are not allowed in ${config.mode}`);
    if (!/^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*\/)+$/.test(page.path)) throw new Error(`${page.path}: not a valid page path`);
    if (seen.has(page.path)) throw new Error(`${page.path}: two pages share this path`);
    seen.add(page.path);
    const file = path.join(page.path.slice(1), 'index.html');
    const target = path.join(opts.outDir, file);
    if (existsSync(target)) throw new Error(`${page.path}: would overwrite a landing page file`);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, renderPage(page, ctx));
    built.push({ type: page.type, path: page.path, title: page.title, robots: page.robots, file });
  }

  if (built.length > 0) {
    mkdirSync(path.join(opts.outDir, 'assets'), { recursive: true });
    for (const asset of ASSET_FILES) cpSync(path.join(opts.root, 'seo', 'assets', asset), path.join(opts.outDir, 'assets', asset));
  }
  return { config, pages: built };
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
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
