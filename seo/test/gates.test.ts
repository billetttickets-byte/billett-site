import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkSite,
  codeownersGaps,
  formatReport,
  type Gate,
  gatesNeeded,
  loadConfig,
  parseConfig,
  PROTECTED_PATHS,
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

const check = (raw: unknown, gates?: readonly Gate[]) =>
  checkSite(parseConfig(typeof raw === 'string' ? raw : JSON.stringify(raw)), { root, gates });

const failed = (report: Awaited<ReturnType<typeof check>>) => report.gates.filter((gate) => !gate.pass).map((gate) => gate.id);

describe('the committed config', () => {
  it('parses, is in mode off with every permission false, and passes', async () => {
    const parsed = loadConfig(root);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config.mode).toBe('off');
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

describe('CODEOWNERS (G7)', () => {
  const owner = '@billetttickets-byte';

  it("gives Ayaan every protected path in the repo's file", () => {
    expect(codeownersGaps(readFileSync(path.join(root, '.github/CODEOWNERS'), 'utf8'))).toEqual([]);
  });

  it('reports every path when the file is missing', () => {
    expect(codeownersGaps(null)).toEqual([...PROTECTED_PATHS]);
  });

  it('accepts a directory rule above a path', () => {
    expect(codeownersGaps(`/seo/ ${owner}\n/.github/ ${owner}\n/package.json ${owner}`)).toEqual([]);
  });

  it('lets a later rule take a path away, as GitHub does', () => {
    const text = `/seo/ ${owner}\n/.github/ ${owner}\n/package.json ${owner}\n/seo/gates.ts @someone-else`;
    expect(codeownersGaps(text)).toEqual(['seo/gates.ts']);
  });

  it('treats a bare name as matching at any depth', () => {
    const text = `/seo/ ${owner}\n/.github/ ${owner}\n/package.json ${owner}\nconfig.json @someone-else`;
    expect(codeownersGaps(text)).toEqual(['seo/config.json']);
  });

  it('treats a rule for a file inside a protected directory as taking that directory', () => {
    const text = `/seo/ ${owner}\n/.github/ ${owner}\n/package.json ${owner}\n/seo/validators/names.ts @someone-else`;
    expect(codeownersGaps(text)).toEqual(['seo/validators/']);
  });

  it('fails closed on a glob it cannot read with certainty', () => {
    const text = `/seo/ ${owner}\n/.github/ ${owner}\n/package.json ${owner}\n*.md @someone-else`;
    expect(codeownersGaps(text)).toEqual([...PROTECTED_PATHS]);
  });
});
