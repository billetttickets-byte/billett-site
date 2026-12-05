/**
 * The weekly page budgets (spec 4.2): new pages a week ≤ budgets.pages_per_week_max, newly
 * indexed pages a week ≤ budgets.indexed_pages_per_week_max (seo/config.json).
 *
 * seo/data/published.json records when each generated page was first published and first
 * indexed. A pull request that adds pages adds them there too (npm run ledger), dated the day it
 * was written, so merge it within a day or two of that date. The validators then count the
 * entries dated in the last 7 days.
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

export function readLedger(root: string): Ledger {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path.join(root, LEDGER_FILE), 'utf8'));
  } catch (err) {
    throw new Error(`${LEDGER_FILE} could not be read: ${err instanceof Error ? err.message : err}`);
  }
  const pages = (raw as { pages?: unknown })?.pages;
  if (!Array.isArray(pages)) throw new Error(`${LEDGER_FILE}: "pages" must be a list`);
  return { pages: pages as LedgerEntry[] };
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

function isDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

/** What is wrong with the ledger for this build: missing pages, bad dates, budgets broken. */
export function ledgerProblems(ledger: Ledger, pages: readonly LedgerPage[], budgets: { pages: number; indexed: number }, today: string): string[] {
  const problems: string[] = [];
  const byPath = new Map<string, LedgerEntry>();
  for (const entry of ledger.pages) {
    const where = `${LEDGER_FILE}: ${JSON.stringify(entry?.path)}`;
    if (typeof entry?.path !== 'string' || !entry.path.startsWith('/')) problems.push(`${where}: path must start with "/"`);
    else if (byPath.has(entry.path)) problems.push(`${where}: listed twice`);
    else byPath.set(entry.path, entry);
    if (!isDay(entry?.added) || entry.added > today) problems.push(`${where}: added must be a date, YYYY-MM-DD, not after today`);
    if (entry?.indexed !== null && (!isDay(entry?.indexed) || entry.indexed > today || entry.indexed < entry.added)) {
      problems.push(`${where}: indexed must be null or a date, YYYY-MM-DD, from added to today`);
    }
  }
  const missing = pages.filter((page) => !byPath.has(page.path)).map((page) => page.path);
  if (missing.length > 0) problems.push(`${missing.length} page(s) not in ${LEDGER_FILE}, e.g. ${missing.slice(0, 3).join(', ')}: run npm run ledger`);
  const unmarked = pages.filter((page) => page.indexed && byPath.get(page.path)?.indexed == null).map((page) => page.path);
  if (unmarked.length > 0) problems.push(`${unmarked.length} indexed page(s) without an indexed date, e.g. ${unmarked.slice(0, 3).join(', ')}: run npm run ledger`);

  const added = ledger.pages.filter((entry) => isDay(entry?.added) && inLastWeek(entry.added, today)).length;
  const indexed = ledger.pages.filter((entry) => isDay(entry?.indexed) && inLastWeek(entry.indexed as string, today)).length;
  if (added > budgets.pages) problems.push(`${added} pages added in the last 7 days; the weekly budget is ${budgets.pages} (pages_per_week_max)`);
  if (indexed > budgets.indexed) problems.push(`${indexed} pages first indexed in the last 7 days; the weekly budget is ${budgets.indexed} (indexed_pages_per_week_max)`);
  return problems;
}

/** The ledger with this build's new pages added, and newly indexed pages dated, today. */
export function updateLedger(ledger: Ledger, pages: readonly LedgerPage[], today: string): Ledger {
  const byPath = new Map(ledger.pages.map((entry) => [entry.path, { ...entry }]));
  for (const page of pages) {
    const entry = byPath.get(page.path) ?? { path: page.path, added: today, indexed: null };
    if (page.indexed && entry.indexed === null) entry.indexed = today;
    byPath.set(page.path, entry);
  }
  return { pages: [...byPath.values()] };
}
