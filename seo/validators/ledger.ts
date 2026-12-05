/**
 * The weekly page budgets (spec 4.2): new pages a week ≤ budgets.pages_per_week_max, newly
 * indexed pages a week ≤ budgets.indexed_pages_per_week_max (seo/config.json).
 *
 * seo/data/published.json records when each generated page was first published and first
 * indexed. A pull request that adds pages adds them there too (npm run ledger), dated the day it
 * runs. The validators then count the entries dated in the last 7 days.
 *
 * So that a date cannot hide a page from that count, the ledger is also compared with main's
 * (the "base"): an entry new since main must be dated today or yesterday, and an entry main
 * already has keeps its dates. CI compares with the commit before the merge; a pull request left
 * unmerged for days fails until `npm run ledger` dates its new pages again.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const LEDGER_FILE = 'seo/data/published.json';

export interface LedgerEntry {
  /** The page's path, e.g. "/teams/golden-state-warriors/". */
  path: string;
  /** The day the page was first published, YYYY-MM-DD. */
  added: string;
  /** The day it was first indexed (robots index), YYYY-MM-DD; null while it never was. */
  indexed: string | null;
}

export interface Ledger {
  pages: LedgerEntry[];
}

/** A page the build makes, as the ledger sees it. */
export interface LedgerPage {
  path: string;
  indexed: boolean;
}

/** The ledger in a file's text, and what is wrong with its shape. Entries that are not objects are dropped. */
export function parseLedger(text: string): { ledger: Ledger; problems: string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ledger: { pages: [] }, problems: [`${LEDGER_FILE} is not valid JSON: ${err instanceof Error ? err.message : err}`] };
  }
  const pages = (raw as { pages?: unknown } | null)?.pages;
  if (!Array.isArray(pages)) return { ledger: { pages: [] }, problems: [`${LEDGER_FILE}: "pages" must be a list`] };
  const problems: string[] = [];
  const kept: LedgerEntry[] = [];
  pages.forEach((entry, i) => {
    if (entry && typeof entry === 'object' && !Array.isArray(entry)) kept.push(entry as LedgerEntry);
    else problems.push(`${LEDGER_FILE}: pages[${i}] must be an object with path, added and indexed`);
  });
  return { ledger: { pages: kept }, problems };
}

export function readLedger(root: string): { ledger: Ledger; problems: string[] } {
  let text: string;
  try {
    text = readFileSync(path.join(root, LEDGER_FILE), 'utf8');
  } catch (err) {
    return { ledger: { pages: [] }, problems: [`${LEDGER_FILE} could not be read: ${err instanceof Error ? err.message : err}`] };
  }
  return parseLedger(text);
}

export function writeLedger(root: string, ledger: Ledger): void {
  const pages = [...ledger.pages].sort((a, b) => a.path.localeCompare(b.path));
  writeFileSync(path.join(root, LEDGER_FILE), `${JSON.stringify({ pages }, null, 1)}\n`);
}

/** The days counted as "this week": today and the six days before it. */
export function inLastWeek(day: string, today: string): boolean {
  const ms = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`);
  return ms >= 0 && ms < 7 * 86_400_000;
}

/** Today or yesterday: how fresh a date new since main must be. */
function isRecent(day: string, today: string): boolean {
  const ms = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`);
  return ms >= 0 && ms <= 86_400_000;
}

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/**
 * What is wrong with the ledger for this build: missing pages, bad dates, dates that do not fit
 * main's ledger (when `base` is given), and budgets broken.
 */
export function ledgerProblems(ledger: Ledger, pages: readonly LedgerPage[], budgets: { pages: number; indexed: number }, today: string, base: Ledger | null = null): string[] {
  const problems: string[] = [];
  const byPath = new Map<string, LedgerEntry>();
  const baseByPath = new Map((base?.pages ?? []).filter((e) => typeof e?.path === 'string').map((e) => [e.path, e]));
  ledger.pages.forEach((entry, i) => {
    const where = `${LEDGER_FILE}: pages[${i}] (${typeof entry.path === 'string' ? entry.path : 'no path'})`;
    if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) problems.push(`${where}: path must start with "/"`);
    else if (byPath.has(entry.path)) problems.push(`${where}: listed twice`);
    else byPath.set(entry.path, entry);
    if (!isDay(entry.added) || entry.added > today) problems.push(`${where}: added must be a date, YYYY-MM-DD, not after today`);
    if (entry.indexed !== null && (!isDay(entry.indexed) || entry.indexed > today || entry.indexed < entry.added)) {
      problems.push(`${where}: indexed must be null or a date, YYYY-MM-DD, from added to today`);
    }
    if (!base || typeof entry.path !== 'string') return;
    const before = baseByPath.get(entry.path);
    if (!before) {
      if (isDay(entry.added) && !isRecent(entry.added, today)) problems.push(`${where}: new since main, so added must be today or yesterday, not ${entry.added}: run npm run ledger`);
    } else {
      if (entry.added !== before.added) problems.push(`${where}: added was ${before.added} on main and may not change`);
      if (before.indexed !== null && entry.indexed !== before.indexed) problems.push(`${where}: indexed was ${before.indexed} on main and may not change`);
    }
    if (entry.indexed !== null && (before?.indexed ?? null) === null && isDay(entry.indexed) && !isRecent(entry.indexed, today)) {
      problems.push(`${where}: newly indexed since main, so indexed must be today or yesterday, not ${entry.indexed}: run npm run ledger`);
    }
  });
  for (const page of baseByPath.keys()) if (!byPath.has(page)) problems.push(`${LEDGER_FILE}: ${page} is on main's ledger and may not be removed`);
  const missing = pages.filter((page) => !byPath.has(page.path)).map((page) => page.path);
  if (missing.length > 0) problems.push(`${missing.length} page(s) not in ${LEDGER_FILE}, e.g. ${missing.slice(0, 3).join(', ')}: run npm run ledger`);
  const unmarked = pages.filter((page) => page.indexed && byPath.get(page.path)?.indexed == null).map((page) => page.path);
  if (unmarked.length > 0) problems.push(`${unmarked.length} indexed page(s) without an indexed date, e.g. ${unmarked.slice(0, 3).join(', ')}: run npm run ledger`);

  const added = ledger.pages.filter((entry) => isDay(entry.added) && inLastWeek(entry.added, today)).length;
  const indexed = ledger.pages.filter((entry) => isDay(entry.indexed) && inLastWeek(entry.indexed as string, today)).length;
  if (added > budgets.pages) problems.push(`${added} pages added in the last 7 days; the weekly budget is ${budgets.pages} (pages_per_week_max)`);
  if (indexed > budgets.indexed) problems.push(`${indexed} pages first indexed in the last 7 days; the weekly budget is ${budgets.indexed} (indexed_pages_per_week_max)`);
  return problems;
}

/**
 * The ledger with this build's pages added. With `base` (main's ledger), entries new since main,
 * and pages newly indexed since main, are dated today, so a ledger written days ago is brought up
 * to date, and entries main has keep main's dates. Without a base, existing dates are kept.
 */
export function updateLedger(ledger: Ledger, pages: readonly LedgerPage[], today: string, base: Ledger | null = null): Ledger {
  const baseByPath = new Map((base?.pages ?? []).map((e) => [e.path, e]));
  const byPath = new Map(ledger.pages.filter((e) => typeof e?.path === 'string').map((entry) => [entry.path, { ...entry }]));
  if (base) {
    for (const entry of byPath.values()) {
      const before = baseByPath.get(entry.path);
      entry.added = before ? before.added : today;
      if (before?.indexed) entry.indexed = before.indexed;
      else if (entry.indexed !== null) entry.indexed = today;
    }
  }
  for (const page of pages) {
    const entry = byPath.get(page.path) ?? { path: page.path, added: today, indexed: null };
    if (page.indexed && entry.indexed === null) entry.indexed = today;
    byPath.set(page.path, entry);
  }
  return { pages: [...byPath.values()] };
}
