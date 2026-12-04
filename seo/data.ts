/**
 * The static data the build reads: leagues and teams (seo/data/*.json).
 * Loaded strictly: any problem stops the build instead of publishing a half-right page.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface League {
  id: string;
  /** Short name, e.g. "NBA". */
  name: string;
  fullName: string;
  sport: string;
}

export interface Venue {
  name: string;
  city: string;
  /** Two-letter state or province code. */
  region: string;
  country: 'US' | 'CA';
}

export interface Team {
  /** The hub's URL segment: /teams/<slug>/. Never changes once published, even if the team is renamed. */
  slug: string;
  /** League id (leagues.json). */
  league: string;
  /** Official full name, e.g. "Golden State Warriors". */
  name: string;
  /** The name fans use alone, e.g. "Warriors". */
  shortName: string;
  /** Display form, e.g. "Western Conference", "American League", "NFC"; null if none. */
  conference: string | null;
  /** Display form, e.g. "Pacific Division", "AL West", "NFC West"; null if none. */
  division: string | null;
  venue: Venue;
  /** Where the facts were checked (never rendered). */
  sources: string[];
  /** The date the facts were last checked, YYYY-MM-DD. */
  verified: string;
}

export interface SiteData {
  leagues: League[];
  teams: Team[];
}

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function loadData(root: string): SiteData {
  const read = (file: string): unknown => JSON.parse(readFileSync(path.join(root, 'seo', 'data', file), 'utf8'));
  const leagues = (read('leagues.json') as { leagues?: unknown }).leagues;
  const teams = (read('teams.json') as { teams?: unknown }).teams;
  const data = { leagues, teams } as SiteData;
  const problems = dataProblems(data);
  if (problems.length > 0) throw new Error(`seo/data has problems:\n- ${problems.join('\n- ')}`);
  return data;
}

export function dataProblems(data: SiteData): string[] {
  const problems: string[] = [];
  if (!Array.isArray(data.leagues) || data.leagues.length === 0) return ['leagues.json: "leagues" must be a non-empty list'];
  if (!Array.isArray(data.teams)) return ['teams.json: "teams" must be a list'];

  const leagueIds = new Set<string>();
  for (const league of data.leagues) {
    for (const key of ['id', 'name', 'fullName', 'sport'] as const) {
      if (!nonEmpty(league?.[key])) problems.push(`league ${JSON.stringify(league?.id)}: ${key} is missing`);
    }
    if (typeof league?.id === 'string') {
      if (!SLUG.test(league.id)) problems.push(`league ${league.id}: id must be lowercase letters, digits and hyphens`);
      if (leagueIds.has(league.id)) problems.push(`league ${league.id}: listed twice`);
      leagueIds.add(league.id);
    }
  }

  const slugs = new Set<string>();
  for (const team of data.teams) {
    const where = `team ${JSON.stringify(team?.slug ?? team?.name)}`;
    for (const key of ['slug', 'league', 'name', 'shortName', 'verified'] as const) {
      if (!nonEmpty(team?.[key])) problems.push(`${where}: ${key} is missing`);
    }
    for (const key of ['conference', 'division'] as const) {
      if (team?.[key] !== null && !nonEmpty(team?.[key])) problems.push(`${where}: ${key} must be text or null`);
    }
    if (typeof team?.slug === 'string') {
      if (!SLUG.test(team.slug)) problems.push(`${where}: slug must be lowercase letters, digits and hyphens`);
      if (slugs.has(team.slug)) problems.push(`${where}: slug is used twice`);
      slugs.add(team.slug);
    }
    if (typeof team?.league === 'string' && !leagueIds.has(team.league)) problems.push(`${where}: unknown league "${team.league}"`);
    const venue = team?.venue;
    if (!venue || !nonEmpty(venue.name) || !nonEmpty(venue.city)) problems.push(`${where}: venue name and city are required`);
    if (venue && !/^[A-Z]{2}$/.test(String(venue.region))) problems.push(`${where}: venue region must be a two-letter code`);
    if (venue && venue.country !== 'US' && venue.country !== 'CA') problems.push(`${where}: venue country must be US or CA`);
    if (!Array.isArray(team?.sources) || team.sources.length === 0 || !team.sources.every((s) => /^https:\/\/\S+$/.test(String(s)))) {
      problems.push(`${where}: sources must be a non-empty list of https links`);
    }
    if (typeof team?.verified === 'string' && !/^\d{4}-\d{2}-\d{2}$/.test(team.verified)) problems.push(`${where}: verified must be YYYY-MM-DD`);
  }
  return problems;
}

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}
