import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkSite,
  formatReport,
  type Gate,
  gatesNeeded,
  GITHUB_ACTIONS_APP_ID,
  type GitHubReader,
  loadConfig,
  parseConfig,
  protectedPathsTouched,
  repoCheckGaps,
  repoRoot,
  type SiteConfig,
} from '../gates.ts';

const root = repoRoot();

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

/** Main's rules as GitHub returns them, one entry per rule. */
const fullRules = [
  { type: 'deletion', ruleset_id: 1 },
  { type: 'non_fast_forward', ruleset_id: 1 },
  {
    type: 'required_status_checks',
    ruleset_id: 1,
    parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'Tests and gates', integration_id: GITHUB_ACTIONS_APP_ID }] },
  },
];
/** Tests never call GitHub: by default main has no rules, as today. */
const stubGitHub = (rules: unknown = []): GitHubReader => async () => rules;

const check = (raw: unknown, gates?: readonly Gate[], github: GitHubReader = stubGitHub()) =>
  checkSite(parseConfig(typeof raw === 'string' ? raw : JSON.stringify(raw)), { root, gates, github });

const failed = (report: Awaited<ReturnType<typeof check>>) => report.gates.filter((gate) => !gate.pass).map((gate) => gate.id);

describe('the committed config', () => {
  it('parses, is in mode foundation with every permission false, and passes', async () => {
    const parsed = loadConfig(root);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config.mode).toBe('foundation');
    expect(Object.values(parsed.config.permissions)).toEqual([false, false, false]);
    const report = await checkSite(parsed, { root });
    expect(report.pass).toBe(true);
  });

  it('passes from the command line (npm run gates)', () => {
    const out = execFileSync(process.execPath, [path.join(root, 'seo/gates.ts')], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
    expect(out).toContain('Result: PASS');
  });
});

describe('the config shape', () => {
  it('passes foundation, which needs no gates', async () => {
    const report = await check(config());
    expect(report.needed).toEqual([]);
    expect(report.pass).toBe(true);
  });

  it('fails on comments: the file must be plain JSON', async () => {
    const report = await check('{ "mode": "off" // off | foundation\n}');
    expect(report.pass).toBe(false);
    expect(report.problems[0]).toContain('not valid JSON');
  });

  it('fails on an unknown key instead of ignoring a typo', async () => {
    const { index_hubs: _, ...rest } = config();
    const report = await check({ ...rest, index_hub: true });
    expect(report.pass).toBe(false);
    expect(report.problems).toEqual(['index_hubs is missing', 'index_hub is not a known setting']);
  });

  it('fails on a missing nested key and a wrong type', async () => {
    const report = await check({ ...config(), paused: 'no', permissions: { ticketnetwork: false, ticketsdev: false } });
    expect(report.pass).toBe(false);
    expect(report.problems).toContain('paused must be true or false');
    expect(report.problems).toContain('permissions.seatgeek is missing');
  });

  it('fails on an unknown mode or cta', async () => {
    const report = await check({ ...config(), mode: 'launch', cta: 'call' });
    expect(report.problems).toEqual(['mode must be one of: off, foundation, shadow, live, live_limited', 'cta must be one of: waitlist, text']);
  });

  it('fails on budgets that are not positive whole numbers, and an audit score over 100', async () => {
    const report = await check(config({ budgets: { pages_per_week_max: 0, indexed_pages_per_week_max: 1.5, tokens_per_day_max: 10 }, audit: { min_score: 101 } }));
    expect(report.problems).toEqual([
      'budgets.pages_per_week_max must be a whole number of at least 1',
      'budgets.indexed_pages_per_week_max must be a whole number of at least 1',
      'audit.min_score must be a whole number from 0 to 100',
    ]);
  });
});

describe('the mode table', () => {
  it('keeps hubs noindex outside live', async () => {
    const report = await check(config({ index_hubs: true }));
    expect(report.pass).toBe(false);
    expect(report.problems.join(' ')).toContain('index_hubs can be true only in live');
  });

  it('keeps the waitlist call to action in foundation, even with the text CTA', async () => {
    const report = await check(config({ cta: 'text' }));
    expect(report.problems).toEqual(['cta must be "waitlist" in foundation']);
    expect(failed(report)).toEqual(['G6']);
  });
});

describe('gates', () => {
  it('needs G4 and G7 for shadow, and both fail closed today', async () => {
    const report = await check(config({ mode: 'shadow' }));
    expect(report.needed).toEqual(['G4', 'G7']);
    expect(failed(report)).toEqual(['G4', 'G7']);
    expect(report.pass).toBe(false);
  });

  it('passes G7 once main has the ruleset, and asks GitHub about this repository', async () => {
    const asked: string[] = [];
    const github: GitHubReader = async (apiPath) => { asked.push(apiPath); return fullRules; };
    const report = await check(config({ mode: 'shadow' }), undefined, github);
    expect(report.gates.find((gate) => gate.id === 'G7')).toMatchObject({ name: 'repo_checks', pass: true });
    expect(asked).toEqual(['/repos/billetttickets-byte/billett-site/rules/branches/main']);
  });

  it('fails G7 when GitHub cannot be reached', async () => {
    const report = await check(config({ mode: 'shadow' }), undefined, async () => { throw new Error('GitHub answered 503'); });
    expect(report.gates.find((gate) => gate.id === 'G7')?.detail).toContain('503');
    expect(failed(report)).toContain('G7');
  });

  it('needs G1, G3, G4, G5 and G7 for live', () => {
    expect(gatesNeeded(config({ mode: 'live' }))).toEqual(['G1', 'G3', 'G4', 'G5', 'G7']);
  });

  it('needs everything live needs except the catalog (G1) for live_limited', () => {
    expect(gatesNeeded(config({ mode: 'live_limited' }))).toEqual(['G3', 'G4', 'G5', 'G7']);
  });

  it('needs G2 as soon as any source has permission, and fails it closed', async () => {
    const report = await check(config({ permissions: { ticketnetwork: true, ticketsdev: false, seatgeek: false } }));
    expect(report.needed).toEqual(['G2']);
    expect(report.gates[0]?.pass).toBe(false);
    expect(report.gates[0]?.detail).toContain('ticketnetwork');
  });

  it('counts a gate that throws, or answers without an explicit pass, as failed', async () => {
    const gates: Gate[] = [
      { id: 'G4', name: 'throws', check: () => { throw new Error('boom'); } },
      { id: 'G7', name: 'vague', check: () => ({ pass: 'yes' }) as never },
    ];
    const report = await check(config({ mode: 'shadow' }), gates);
    expect(report.gates.map((gate) => [gate.id, gate.pass])).toEqual([['G4', false], ['G7', false]]);
    expect(report.gates[0]?.detail).toContain('boom');
  });

  it('passes a mode once its gates pass', async () => {
    const pass: Gate[] = ['G4', 'G7'].map((id) => ({ id: id as Gate['id'], name: id, check: () => ({ pass: true, detail: 'ok' }) }));
    expect((await check(config({ mode: 'shadow' }), pass)).pass).toBe(true);
  });

  it('fails a needed gate that does not exist', async () => {
    const report = await check(config({ mode: 'shadow' }), []);
    expect(report.gates.map((gate) => gate.detail)).toEqual(['no gate with this id', 'no gate with this id']);
  });

  it('reports what failed in the summary', async () => {
    const text = formatReport(await check(config({ mode: 'shadow' })));
    expect(text).toContain('FAIL G4 kill_switch_tested');
    expect(text).toContain('Result: FAIL');
  });
});

describe("main's rules (G7)", () => {
  it('passes with the required check from GitHub Actions on up-to-date branches, no force-pushes and no deletion', () => {
    expect(repoCheckGaps(fullRules)).toEqual([]);
  });

  it('needs branches to be up to date before merging, so two pull requests cannot each pass alone and merge together', () => {
    const loose = fullRules.map((rule) => (rule.type === 'required_status_checks' ? { ...rule, parameters: { ...rule.parameters, strict_required_status_checks_policy: false } } : rule));
    expect(repoCheckGaps(loose)).toEqual(['the "Tests and gates" check does not require branches to be up to date before merging']);
    // A second, strict ruleset requiring the same check is enough.
    expect(repoCheckGaps([...loose, { ...fullRules[2], ruleset_id: 2 }])).toEqual([]);
  });

  it('lists everything missing when main has no rules', () => {
    expect(repoCheckGaps([])).toEqual([
      'the "Tests and gates" check from GitHub Actions is not required',
      'force-pushes are not blocked',
      'deleting the branch is not blocked',
    ]);
  });

  it('does not accept the check from another app, or from any app', () => {
    for (const integration_id of [99999, undefined]) {
      const rules = fullRules.map((rule) =>
        rule.type === 'required_status_checks' ? { ...rule, parameters: { strict_required_status_checks_policy: true, required_status_checks: [{ context: 'Tests and gates', integration_id }] } } : rule,
      );
      expect(repoCheckGaps(rules), String(integration_id)).toEqual(['the "Tests and gates" check from GitHub Actions is not required']);
    }
  });

  it('finds each rule in whichever ruleset holds it', () => {
    const split = fullRules.map((rule, i) => ({ ...rule, ruleset_id: i + 1 }));
    expect(repoCheckGaps(split)).toEqual([]);
  });

  it('fails closed on an answer it cannot read', () => {
    for (const answer of [null, {}, 'oops', { message: 'Not Found' }]) {
      expect(repoCheckGaps(answer)).toEqual(["main's rules could not be read"]);
    }
    expect(repoCheckGaps([null, 7, { type: 'required_status_checks', parameters: null }])).toHaveLength(3);
  });
});

describe('protected paths', () => {
  it('lists the changed files only Ayaan merges', () => {
    const files = ['seo/config.json', 'seo/gates.ts', 'seo/sources.ts', 'seo/validators/names.ts', '.github/workflows/checks.yml', 'package.json'];
    expect(protectedPathsTouched(files)).toEqual(files);
    expect(protectedPathsTouched(['./seo/gates.ts', '/package.json'])).toEqual(['./seo/gates.ts', '/package.json']);
  });

  it('lets everything else through', () => {
    expect(protectedPathsTouched(['index.html', 'seo/build.ts', 'seo/data/teams.json', 'seo/validators.md', 'package-lock.json', 'seo/test/gates.test.ts'])).toEqual([]);
  });

  it('answers on the command line, for the loop', () => {
    const run = (input: string) => {
      try {
        return { code: 0, out: execFileSync(process.execPath, [path.join(root, 'seo/gates.ts'), '--protected'], { input, stdio: 'pipe' }).toString() };
      } catch (err) {
        const e = err as { status: number; stdout: Buffer };
        return { code: e.status, out: e.stdout.toString() };
      }
    };
    expect(run('index.html\nseo/build.ts\n')).toEqual({ code: 0, out: 'No protected path changed.\n' });
    expect(run('index.html\n.github/CODEOWNERS\n')).toEqual({ code: 1, out: 'Only Ayaan merges this change. Protected: .github/CODEOWNERS\n' });
  });
});
