/**
 * billett.app search pages: the rollout modes and the gates that guard them.
 *
 * seo/config.json sets what the site does. Its `mode` moves only when every gate that mode
 * needs passes here AND Ayaan merges the pull request that changes it. Nothing moves it on
 * its own, and target dates are targets, not triggers.
 *
 *   off           today's landing page and nothing else
 *   foundation    team hubs (noindex,follow), guides, index pages; manual pull requests; waitlist
 *   shadow        the daily loop opens pull requests; nothing merges without Ayaan
 *   live          the loop publishes; hubs are indexed once they carry real data
 *   live_limited  the fallback: the loop runs on guides; hubs and event pages stay noindex
 *
 * Fail closed: a gate that errors, or that has no way yet to prove itself, counts as failed.
 * So today only `off` and `foundation` can pass. Each later gate gets its real check before
 * the mode that needs it.
 *
 * Only Ayaan merges changes to this file (PROTECTED_PATHS). CI runs it on every pull request and
 * on main:
 *   npm run gates
 */

import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------------------------
// The config
// ---------------------------------------------------------------------------------------------

export const CONFIG_FILE = 'seo/config.json';

export const MODES = ['off', 'foundation', 'shadow', 'live', 'live_limited'] as const;
export type Mode = (typeof MODES)[number];

export const CTAS = ['waitlist', 'text'] as const;
export type Cta = (typeof CTAS)[number];

/** Data sources. A source's prices or schedules render only while its permission is true. */
export const SOURCES = ['ticketnetwork', 'ticketsdev', 'seatgeek'] as const;
export type Source = (typeof SOURCES)[number];

const BUDGET_KEYS = ['pages_per_week_max', 'indexed_pages_per_week_max', 'tokens_per_day_max'] as const;

export interface SiteConfig {
  /** What the site publishes (see the table above). */
  mode: Mode;
  /** Kill switch: true stops all publishing and auto-merge; the site stays as last published. */
  paused: boolean;
  /** Every page's main call to action: the waitlist form, or "Text Billett". */
  cta: Cta;
  /** Hubs ship noindex,follow until they carry real data. */
  index_hubs: boolean;
  /** Written permission to publish data derived from each source. Ayaan sets these by hand. */
  permissions: Record<Source, boolean>;
  budgets: {
    pages_per_week_max: number;
    indexed_pages_per_week_max: number;
    tokens_per_day_max: number;
  };
  audit: { min_score: number };
}

export type Parsed = { ok: true; config: SiteConfig } | { ok: false; problems: string[] };

/** Reads seo/config.json. Anything unreadable or unexpected is a problem, never a default. */
export function loadConfig(root: string): Parsed {
  let text: string;
  try {
    text = readFileSync(path.join(root, CONFIG_FILE), 'utf8');
  } catch (err) {
    return { ok: false, problems: [`cannot read ${CONFIG_FILE}: ${message(err)}`] };
  }
  return parseConfig(text);
}

export function parseConfig(text: string): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, problems: [`${CONFIG_FILE} is not valid JSON (comments are not allowed): ${message(err)}`] };
  }
  return validateConfig(raw);
}

/**
 * Checks the shape exactly: every key present, no unknown keys (a typo such as "index_hub"
 * must fail, not quietly fall back to a default), and every value of the right type.
 */
export function validateConfig(raw: unknown): Parsed {
  const problems: string[] = [];
  if (!isObject(raw)) return { ok: false, problems: [`${CONFIG_FILE} must be a JSON object`] };

  exactKeys(raw, ['mode', 'paused', 'cta', 'index_hubs', 'permissions', 'budgets', 'audit'], '', problems);
  oneOf(raw.mode, MODES, 'mode', problems);
  bool(raw.paused, 'paused', problems);
  oneOf(raw.cta, CTAS, 'cta', problems);
  bool(raw.index_hubs, 'index_hubs', problems);

  const permissions = raw.permissions;
  if (objectAt(permissions, 'permissions', problems)) {
    exactKeys(permissions, SOURCES, 'permissions.', problems);
    for (const source of SOURCES) bool(permissions[source], `permissions.${source}`, problems);
  }
  const budgets = raw.budgets;
  if (objectAt(budgets, 'budgets', problems)) {
    exactKeys(budgets, BUDGET_KEYS, 'budgets.', problems);
    for (const key of BUDGET_KEYS) intInRange(budgets[key], 1, Number.MAX_SAFE_INTEGER, `budgets.${key}`, problems);
  }
  const audit = raw.audit;
  if (objectAt(audit, 'audit', problems)) {
    exactKeys(audit, ['min_score'], 'audit.', problems);
    intInRange(audit.min_score, 0, 100, 'audit.min_score', problems);
  }

  return problems.length > 0 ? { ok: false, problems } : { ok: true, config: raw as unknown as SiteConfig };
}

// ---------------------------------------------------------------------------------------------
// Rules: the mode table, applied to the config itself
// ---------------------------------------------------------------------------------------------

/** Modes whose call to action is the waitlist form, whatever G6 says. */
const WAITLIST_ONLY_MODES: readonly Mode[] = ['off', 'foundation'];

/** Hubs may be indexed only in live, once they carry data from a permitted source. */
const INDEX_HUBS_MODES: readonly Mode[] = ['live'];

export function ruleProblems(config: SiteConfig): string[] {
  const problems: string[] = [];
  if (WAITLIST_ONLY_MODES.includes(config.mode) && config.cta !== 'waitlist') {
    problems.push(`cta must be "waitlist" in ${config.mode}`);
  }
  if (config.index_hubs && !INDEX_HUBS_MODES.includes(config.mode)) {
    problems.push(`index_hubs can be true only in ${INDEX_HUBS_MODES.join(', ')}: hubs ship noindex,follow until they carry real data`);
  }
  if (config.index_hubs && !SOURCES.some((source) => config.permissions[source])) {
    problems.push('index_hubs needs at least one source with permission: hubs carry data only from a permitted source');
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------
// What each mode publishes. The build reads this; it never decides it.
// ---------------------------------------------------------------------------------------------

/**
 * The page types the build knows. Venue and event pages join this list when their templates
 * are built (after foundation, before live), with the modes that may publish them.
 */
export const PAGE_TYPES = ['teams_index', 'team_hub', 'artist_hub', 'guides_index', 'guide'] as const;
export type PageType = (typeof PAGE_TYPES)[number];

const MODE_PAGES: Record<Mode, readonly PageType[]> = {
  off: [],
  foundation: PAGE_TYPES,
  shadow: PAGE_TYPES,
  live: PAGE_TYPES,
  live_limited: PAGE_TYPES,
};

export type Robots = 'index,follow' | 'noindex,follow';

export interface SitePolicy {
  /** Page types the build may publish. Empty in off: the landing page and nothing else. */
  pageTypes: readonly PageType[];
  /** index_hubs from the config. A hub is indexed only with this on AND once it carries
   *  schedule or price data: see hubRobots(). */
  indexHubs: boolean;
  cta: Cta;
  /** Sources whose data may render (G2). Nothing renders from any other source. */
  permittedSources: Source[];
}

export function sitePolicy(config: SiteConfig): SitePolicy {
  return {
    pageTypes: MODE_PAGES[config.mode],
    indexHubs: config.index_hubs,
    cta: config.cta,
    permittedSources: SOURCES.filter((source) => config.permissions[source]),
  };
}

/** Robots for a team or artist hub. Hubs ship noindex,follow until they carry schedule or price
 *  data (spec section 1, live), and even then only with index_hubs on. */
export function hubRobots(policy: SitePolicy, carriesData: boolean): Robots {
  return policy.indexHubs && carriesData ? 'index,follow' : 'noindex,follow';
}

/**
 * Whether the deploy may publish: the config is valid, every gate it needs passes, and the
 * kill switch is off. While paused the site stays as last published.
 */
export function deployAllowed(report: Report): boolean {
  return report.pass && report.config !== null && !report.config.paused;
}

// ---------------------------------------------------------------------------------------------
// Gates
// ---------------------------------------------------------------------------------------------

export const GATE_IDS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7'] as const;
export type GateId = (typeof GATE_IDS)[number];

/** The gates each mode needs. Every mode past shadow keeps shadow's gates. */
const MODE_GATES: Record<Mode, readonly GateId[]> = {
  off: [],
  foundation: [],
  shadow: ['G4', 'G7'],
  live: ['G1', 'G3', 'G4', 'G5', 'G7'],
  // The fallback when supply or permission slips: everything live needs except the catalog
  // (agreed by Ayaan, Dec 4). G2 still applies per permitted source, as in every mode.
  live_limited: ['G3', 'G4', 'G5', 'G7'],
};

/** The gates this config needs: its mode's, plus G2 for any permitted source and G6 for the text CTA. */
export function gatesNeeded(config: SiteConfig): GateId[] {
  const needed = new Set<GateId>(MODE_GATES[config.mode]);
  if (SOURCES.some((source) => config.permissions[source])) needed.add('G2');
  if (config.cta === 'text') needed.add('G6');
  return GATE_IDS.filter((id) => needed.has(id));
}

export interface GateContext {
  config: SiteConfig;
  /** The repository root, for gates that read files in it. */
  root: string;
  /** Reads a GitHub REST API path (G7). Tests pass a stub; the default asks api.github.com. */
  github?: GitHubReader;
}
export type GitHubReader = (apiPath: string) => Promise<unknown>;
export interface GateOutcome {
  pass: boolean;
  detail: string;
}
export interface Gate {
  id: GateId;
  name: string;
  check: (ctx: GateContext) => GateOutcome | Promise<GateOutcome>;
}
export interface GateResult extends GateOutcome {
  id: GateId;
  name: string;
}

/** A gate with no way yet to prove itself fails closed. */
function noCheckYet(needs: string): GateOutcome {
  return { pass: false, detail: `no check yet, so it fails closed. Needs: ${needs}` };
}

/**
 * Paths only Ayaan merges changes to. Everything runs on one GitHub account, so GitHub cannot
 * require his review; instead the loop never merges a pull request that touches one of these
 * (protectedPathsTouched), and he merges it himself. A path ending in "/" is a directory.
 */
export const PROTECTED_PATHS = ['seo/config.json', 'seo/gates.ts', 'seo/sources.ts', 'seo/validators/', '.github/', 'package.json'] as const;

/** The changed files that are protected paths, or inside one. Empty means the loop may merge. */
export function protectedPathsTouched(files: readonly string[]): string[] {
  return files.filter((file) => {
    const f = file.trim().replace(/^\.?\//, '');
    return PROTECTED_PATHS.some((p) => (p.endsWith('/') ? f.startsWith(p) : f === p));
  });
}

/** The repository whose main branch G7 checks. */
export const REPO = 'billetttickets-byte/billett-site';
/** The CI checks main must require: the jobs in .github/workflows/checks.yml, by name. */
export const REQUIRED_CHECKS = ['Tests and gates'] as const;
/** GitHub Actions' app id. A required check must come from Actions, not any app posting that name. */
export const GITHUB_ACTIONS_APP_ID = 15368;

export const GATES: readonly Gate[] = [
  {
    id: 'G1',
    name: 'catalog_access',
    check: () => noCheckYet('the wholesale catalog reachable with production credentials and returning events'),
  },
  {
    id: 'G2',
    name: 'data_permission',
    check: ({ config }) => {
      const permitted = SOURCES.filter((source) => config.permissions[source]);
      if (permitted.length === 0) return { pass: true, detail: 'no source has permission, so nothing renders from one' };
      return noCheckYet(`a link to the written confirmation for each permitted source (${permitted.join(', ')})`);
    },
  },
  {
    id: 'G3',
    name: 'shadow_clean',
    check: ({ config }) =>
      noCheckYet(`7 consecutive shadow days with zero critical validator failures and an audit score of at least ${config.audit.min_score}`),
  },
  {
    id: 'G4',
    name: 'kill_switch_tested',
    check: () => noCheckYet('a logged test where paused: true stopped publishing and a revert restored the last good state'),
  },
  {
    id: 'G5',
    name: 'usage_budget',
    check: ({ config }) => noCheckYet(`a 7-day average of daily tokens at or under ${config.budgets.tokens_per_day_max}`),
  },
  {
    id: 'G6',
    name: 'text_ready',
    check: () => noCheckYet("the texting plan without a contact cap, the app's first-reply consent message, and keyword parsing in the app"),
  },
  {
    id: 'G7',
    name: 'repo_checks',
    check: async ({ github = readGitHub }) => {
      const gaps = repoCheckGaps(await github(`/repos/${REPO}/rules/branches/main`));
      if (gaps.length > 0) return { pass: false, detail: `main's rules: ${gaps.join('; ')}` };
      return { pass: true, detail: `a ruleset on main requires ${REQUIRED_CHECKS.map((c) => `"${c}"`).join(', ')} from GitHub Actions on branches up to date with main, and blocks force-pushes and deletion` };
    },
  },
];

// ---------------------------------------------------------------------------------------------
// Main's rules (G7)
// ---------------------------------------------------------------------------------------------

/**
 * What main's active rules lack, read from GET /repos/{repo}/rules/branches/main (the rules of
 * every active ruleset that applies to main). Empty when G7 passes. Anything unreadable fails.
 * The check must run on a branch up to date with main (strict): two pull requests that each pass
 * alone could otherwise both merge and together break what the check holds, such as the weekly
 * page budget.
 */
export function repoCheckGaps(rules: unknown): string[] {
  if (!Array.isArray(rules)) return ["main's rules could not be read"];
  const types = new Set(rules.map((rule) => (isObject(rule) ? rule.type : undefined)));
  const required = rules
    .filter((rule) => isObject(rule) && rule.type === 'required_status_checks')
    .flatMap((rule) => {
      const parameters = (rule as Record<string, unknown>).parameters;
      const checks = isObject(parameters) ? parameters.required_status_checks : undefined;
      const strict = isObject(parameters) && parameters.strict_required_status_checks_policy === true;
      return Array.isArray(checks) ? checks.filter(isObject).map((check) => ({ ...check, strict })) : [];
    });
  const gaps: string[] = [];
  for (const name of REQUIRED_CHECKS) {
    const fromActions = required.filter((check) => check.context === name && check.integration_id === GITHUB_ACTIONS_APP_ID);
    if (fromActions.length === 0) gaps.push(`the "${name}" check from GitHub Actions is not required`);
    else if (!fromActions.some((check) => check.strict)) gaps.push(`the "${name}" check does not require branches to be up to date before merging`);
  }
  if (!types.has('non_fast_forward')) gaps.push('force-pushes are not blocked');
  if (!types.has('deletion')) gaps.push('deleting the branch is not blocked');
  return gaps;
}

/** Reads a public GitHub REST path. In GitHub Actions, GITHUB_TOKEN raises the rate limit. */
async function readGitHub(apiPath: string): Promise<unknown> {
  const token = process.env.GITHUB_TOKEN;
  const response = await fetch(`https://api.github.com${apiPath}`, {
    headers: {
      accept: 'application/vnd.github+json',
      'x-github-api-version': '2022-11-28',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    const why = typeof body?.message === 'string' ? `: ${body.message.slice(0, 120)}` : '';
    throw new Error(`GitHub answered ${response.status} for ${apiPath}${why}`);
  }
  return response.json();
}

// ---------------------------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------------------------

export interface Report {
  config: SiteConfig | null;
  /** The config doesn't parse, or breaks the mode table. */
  problems: string[];
  needed: GateId[];
  gates: GateResult[];
  pass: boolean;
}

export async function checkSite(parsed: Parsed, opts: { root: string; gates?: readonly Gate[]; github?: GitHubReader }): Promise<Report> {
  if (!parsed.ok) return { config: null, problems: parsed.problems, needed: [], gates: [], pass: false };
  const { config } = parsed;
  const problems = ruleProblems(config);
  const needed = gatesNeeded(config);
  const available = opts.gates ?? GATES;
  const gates: GateResult[] = [];
  for (const id of needed) {
    const gate = available.find((candidate) => candidate.id === id);
    if (!gate) {
      gates.push({ id, name: 'unknown', pass: false, detail: 'no gate with this id' });
      continue;
    }
    gates.push({ id, name: gate.name, ...(await runGate(gate, { config, root: opts.root, github: opts.github })) });
  }
  return { config, problems, needed, gates, pass: problems.length === 0 && gates.every((gate) => gate.pass) };
}

/** Only an explicit `pass: true` passes. A throw, a rejection or a malformed answer fails. */
async function runGate(gate: Gate, ctx: GateContext): Promise<GateOutcome> {
  try {
    const outcome = await gate.check(ctx);
    return { pass: outcome?.pass === true, detail: String(outcome?.detail ?? 'no detail') };
  } catch (err) {
    return { pass: false, detail: `error, counted as failed: ${message(err)}` };
  }
}

export function formatReport(report: Report): string {
  const lines = ['## Site gates', ''];
  const { config } = report;
  if (config) {
    lines.push(`mode: ${config.mode} · cta: ${config.cta} · paused: ${config.paused} · index_hubs: ${config.index_hubs}`, '');
  }
  for (const problem of report.problems) lines.push(`- FAIL config: ${problem}`);
  if (config && report.needed.length === 0) lines.push(`- no gates needed for ${config.mode}`);
  for (const gate of report.gates) lines.push(`- ${gate.pass ? 'PASS' : 'FAIL'} ${gate.id} ${gate.name}: ${gate.detail}`);
  lines.push('', `Result: ${report.pass ? 'PASS' : 'FAIL'}`);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(obj: Record<string, unknown>, expected: readonly string[], where: string, problems: string[]): void {
  for (const key of expected) if (!(key in obj)) problems.push(`${where}${key} is missing`);
  for (const key of Object.keys(obj)) if (!expected.includes(key)) problems.push(`${where}${key} is not a known setting`);
}

// Each check below skips a missing value: exactKeys has already reported it.

function objectAt(value: unknown, where: string, problems: string[]): value is Record<string, unknown> {
  if (value === undefined) return false;
  if (isObject(value)) return true;
  problems.push(`${where} must be an object`);
  return false;
}

function oneOf(value: unknown, allowed: readonly string[], where: string, problems: string[]): void {
  if (value === undefined) return;
  if (typeof value !== 'string' || !allowed.includes(value)) problems.push(`${where} must be one of: ${allowed.join(', ')}`);
}

function bool(value: unknown, where: string, problems: string[]): void {
  if (value === undefined) return;
  if (typeof value !== 'boolean') problems.push(`${where} must be true or false`);
}

function intInRange(value: unknown, min: number, max: number, where: string, problems: string[]): void {
  if (value === undefined) return;
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    const range = max === Number.MAX_SAFE_INTEGER ? `of at least ${min}` : `from ${min} to ${max}`;
    problems.push(`${where} must be a whole number ${range}`);
  }
}

// ---------------------------------------------------------------------------------------------
// Command line
//   npm run gates               the check; exits 1 if it fails
//   npm run gates -- --deploy   also writes deploy=true|false to $GITHUB_OUTPUT (false while paused)
//   git diff --name-only origin/main... | node seo/gates.ts --protected
//       lists the changed files only Ayaan merges; exits 1 if there are any, so the loop stops
// ---------------------------------------------------------------------------------------------

export function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

async function main(): Promise<void> {
  if (process.argv.includes('--protected')) {
    const touched = protectedPathsTouched(readFileSync(0, 'utf8').split('\n').filter((line) => line.trim().length > 0));
    console.log(touched.length > 0 ? `Only Ayaan merges this change. Protected: ${touched.join(', ')}` : 'No protected path changed.');
    process.exitCode = touched.length > 0 ? 1 : 0;
    return;
  }
  const root = repoRoot();
  const report = await checkSite(loadConfig(root), { root });
  let text = formatReport(report);
  if (process.argv.includes('--deploy')) {
    const deploy = deployAllowed(report);
    text += `\nDeploy: ${deploy ? 'yes' : report.config?.paused ? 'no (paused: the site stays as last published)' : 'no'}`;
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `deploy=${deploy}\n`);
  }
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${text}\n`);
  process.exitCode = report.pass ? 0 : 1;
}

if (process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
