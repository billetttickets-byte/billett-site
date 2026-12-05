import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { repoRoot } from '../gates.ts';

const root = repoRoot();

/** A stand-in for a page element: records its event listeners, ignores everything else. */
function element(props: Record<string, unknown> = {}) {
  const listeners: Record<string, (e: unknown) => void> = {};
  return {
    listeners,
    addEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = fn; },
    setAttribute() {},
    removeAttribute() {},
    focus() {},
    classList: { add() {} },
    ...props,
  };
}

/** Runs the hubs' waitlist.js on a page at `href`, submits a number, and returns what it posted. */
async function hubPost(href: string): Promise<Record<string, unknown>> {
  const url = new URL(href);
  const field = element({ value: '', readOnly: false });
  const send = element({ disabled: true });
  const note = element({ textContent: '' });
  const pill = element();
  const form = element({
    getAttribute: (name: string) => (name === 'data-endpoint' ? 'https://app.billett.app/waitlist' : null),
    querySelector: (selector: string) =>
      ({ '.pill': pill, 'input[type=tel]': field, 'button[type=submit]': send, '.join-note': note })[selector] ?? null,
  });
  let posted: Record<string, unknown> | null = null;
  const context = vm.createContext({
    URLSearchParams,
    window: { location: url },
    document: { querySelectorAll: () => [form], activeElement: null, body: {} },
    fetch: async (_endpoint: string, init: { body: string }) => {
      posted = JSON.parse(init.body);
      return { status: 200, json: async () => ({ status: 'added' }) };
    },
  });
  vm.runInContext(readFileSync(path.join(root, 'seo/assets/waitlist.js'), 'utf8'), context);
  field.value = '4155550123';
  field.listeners.input?.({});
  form.listeners.submit?.({ preventDefault() {} });
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (!posted) throw new Error('nothing was posted');
  return posted;
}

/** The landing page's own signupSource(), run on a page at `href`. */
function landingSource(href: string): string {
  const html = readFileSync(path.join(root, 'index.html'), 'utf8');
  const fn = html.match(/function signupSource\(\) \{[\s\S]*?\n {2}\}/)?.[0];
  if (!fn) throw new Error('index.html has no signupSource()');
  return vm.runInNewContext(`${fn}; signupSource()`, { URLSearchParams, window: { location: new URL(href) } });
}

// Each case: the page's URL, and the source both forms must send.
const CASES: [string, string][] = [
  ['https://billett.app/teams/golden-state-warriors/', '/teams/golden-state-warriors/'],
  ['https://billett.app/teams/golden-state-warriors/?k=reel3', '/teams/golden-state-warriors/?k=reel3'],
  // Only k leaves the page: tracking ids and anything else in the URL stay behind.
  ['https://billett.app/teams/golden-state-warriors/?utm_source=ig&k=Reel_3-b&fbclid=abc', '/teams/golden-state-warriors/?k=Reel_3-b'],
  ['https://billett.app/?k=reel3&k=other', '/?k=reel3'],
  // Not a plain keyword: dropped, and the sign-up still goes through with the path alone.
  ['https://billett.app/?k=', '/'],
  ['https://billett.app/?k=reel+3', '/'],
  ['https://billett.app/?k=%3Cscript%3E', '/'],
  ['https://billett.app/?k=caf%C3%A9', '/'],
  [`https://billett.app/?k=${'a'.repeat(41)}`, '/'],
  [`https://billett.app/?k=${'a'.repeat(40)}`, `/?k=${'a'.repeat(40)}`],
  ['https://billett.app/?K=reel3', '/'],
];

describe('the waitlist source', () => {
  it('on a hub: the path, plus a plain ?k= keyword and nothing else from the URL', async () => {
    for (const [href, source] of CASES) {
      expect(await hubPost(href), href).toEqual({ phone: '+14155550123', source });
    }
  });

  it('on the landing page: the same rule', () => {
    for (const [href, source] of CASES) expect(landingSource(href), href).toBe(source);
  });

  it('the landing page sends it with the phone number', () => {
    const html = readFileSync(path.join(root, 'index.html'), 'utf8');
    expect(html).toContain('body: JSON.stringify({ phone: phone, source: signupSource() })');
    expect(html).toContain('<link rel="canonical" href="https://billett.app/">');
  });
});
