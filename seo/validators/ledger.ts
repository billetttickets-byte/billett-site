/**
 * The weekly page budgets (spec 4.2): new pages a week ≤ budgets.pages_per_week_max, newly
 * indexed pages a week ≤ budgets.indexed_pages_per_week_max (seo/config.json).
 *
 * seo/data/published.json records when each generated page was first published and first
 * indexed. A pull request that adds pages adds them there too (npm run ledger). The validators
 * then count the pages added, and first indexed, in the last 7 days.
 *
 * So that no date written in the file can hide a page from that count, the count uses the day a
 * page reached main, read from main's history (the "base"): a page main does not have yet counts
 * as today's, and a page main has counts on the later of its written date and the day the commit
 * that listed it landed on main. So a pull request merged a week after its check counts on the
 * day it merges, and the next one counts it too. Main's entries may not be removed, and their
 * dates may only move later. CI reads main's history (fetch-depth: 0): a pull request's check
 * compares with main, a push with main as it was before the push.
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

/** The day each page reached main: when a commit on main first listed it, and first listed it as indexed. */
export interface Landed {
  added: Map<string, string>;
  indexed: Map<string, string>;
}

/** Main's ledger, and when each of its entries landed there. */
export interface Base {
  ledger: Ledger;
  landed: Landed;
}

/** The landing days, from the ledger as each commit on main had it, oldest first, with the UTC day the commit landed. */
export function landedFrom(versions: readonly { day: string; ledger: Ledger }[]): Landed {
  const landed: Landed = { added: new Map(), indexed: new Map() };
  for (const { day, ledger } of versions) {
    for (const entry of ledger.pages) {
      if (typeof entry?.path !== 'string') continue;
      if (!landed.added.has(entry.path)) landed.added.set(entry.path, day);
      if (entry.indexed != null && !landed.indexed.has(entry.path)) landed.indexed.set(entry.path, day);
    }
  }
  return landed;
}

/** A base with no history: each entry counts on its own dates (tests, and a ledger with no history yet). */
export function baseOf(ledger: Ledger): Base {
  return { ledger, landed: { added: new Map(), indexed: new Map() } };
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

/** The later of two days; a value that is not a day is ignored. */
function later(a: unknown, b: unknown): string | null {
  const days = [a, b].filter(isDay);
  return days.length === 0 ? null : days.reduce((x, y) => (y > x ? y : x));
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
export function ledgerProblems(ledger: Ledger, pages: readonly LedgerPage[], budgets: { pages: number; indexed: number }, today: string, base: Base | null = null): string[] {
  const problems: string[] = [];
  const byPath = new Map<string, LedgerEntry>();
  const baseByPath = new Map((base?.ledger.pages ?? []).filter((e) => typeof e?.path === 'string').map((e) => [e.path, e]));
  let added = 0;
  let indexed = 0;
  ledger.pages.forEach((entry, i) => {
    const where = `${LEDGER_FILE}: pages[${i}] (${typeof entry.path === 'string' ? entry.path : 'no path'})`;
    if (typeof entry.path !== 'string' || !entry.path.startsWith('/')) problems.push(`${where}: path must start with "/"`);
    else if (byPath.has(entry.path)) problems.push(`${where}: listed twice`);
    else byPath.set(entry.path, entry);
    if (!isDay(entry.added) || entry.added > today) problems.push(`${where}: added must be a date, YYYY-MM-DD, not after today`);
    if (entry.indexed !== null && (!isDay(entry.indexed) || entry.indexed > today || entry.indexed < entry.added)) {
      problems.push(`${where}: indexed must be null or a date, YYYY-MM-DD, from added to today`);
    }
    // The day each counts on: today for what main does not have yet; otherwise the later of the
    // written date and the day it landed on main.
    const before = base && typeof entry.path === 'string' ? baseByPath.get(entry.path) : undefined;
    const addedDay = !base ? entry.added : before ? later(entry.added, base.landed.added.get(entry.path)) : today;
    const indexedDay = entry.indexed == null ? null : !base ? entry.indexed : before?.indexed != null ? later(entry.indexed, base.landed.indexed.get(entry.path)) : today;
    if (isDay(addedDay) && inLastWeek(addedDay, today)) added++;
    if (isDay(indexedDay) && inLastWeek(indexedDay, today)) indexed++;
    if (!before) return;
    if (isDay(before.added) && isDay(entry.added) && entry.added < before.added) problems.push(`${where}: added was ${before.added} on main and may not move earlier`);
    if (isDay(before.indexed) && (entry.indexed == null || (isDay(entry.indexed) && entry.indexed < before.indexed))) problems.push(`${where}: indexed was ${before.indexed} on main and may not be cleared or move earlier`);
  });
  for (const page of baseByPath.keys()) if (!byPath.has(page)) problems.push(`${LEDGER_FILE}: ${page} is on main's ledger and may not be removed`);
  const missing = pages.filter((page) => !byPath.has(page.path)).map((page) => page.path);
  if (missing.length > 0) problems.push(`${missing.length} page(s) not in ${LEDGER_FILE}, e.g. ${missing.slice(0, 3).join(', ')}: run npm run ledger`);
  const unmarked = pages.filter((page) => page.indexed && byPath.get(page.path)?.indexed == null).map((page) => page.path);
  if (unmarked.length > 0) problems.push(`${unmarked.length} indexed page(s) without an indexed date, e.g. ${unmarked.slice(0, 3).join(', ')}: run npm run ledger`);

  if (added > budgets.pages) problems.push(`${added} pages added in the last 7 days; the weekly budget is ${budgets.pages} (pages_per_week_max)`);
  if (indexed > budgets.indexed) problems.push(`${indexed} pages first indexed in the last 7 days; the weekly budget is ${budgets.indexed} (indexed_pages_per_week_max)`);
  return problems;
}

/**
 * The ledger with this build's pages added. With `base` (main's ledger and history), entries new
 * since main, and pages newly indexed since main, are dated today; entries main has are dated the
 * day they landed on main where that is later than main's written date, so dates written on a
 * branch days before its merge are corrected. Without a base, existing dates are kept.
 */
export function updateLedger(ledger: Ledger, pages: readonly LedgerPage[], today: string, base: Base | null = null): Ledger {
  const baseByPath = new Map((base?.ledger.pages ?? []).map((e) => [e.path, e]));
  const byPath = new Map(ledger.pages.filter((e) => typeof e?.path === 'string').map((entry) => [entry.path, { ...entry }]));
  if (base) {
    for (const entry of byPath.values()) {
      const before = baseByPath.get(entry.path);
      entry.added = before ? (later(before.added, base.landed.added.get(entry.path)) ?? today) : today;
      if (before?.indexed) entry.indexed = later(before.indexed, base.landed.indexed.get(entry.path)) ?? today;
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
