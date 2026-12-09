/**
 * The static data the build reads: leagues and teams (seo/data/*.json).
 * Loaded strictly: any problem stops the build instead of publishing a half-right page.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { sourceProblems } from './sources.ts';

export interface League {
  id: string;
  /** Short name, e.g. "NBA". */
  name: string;
  fullName: string;
  sport: string;
  /** How many teams the league has. The build refuses a teams.json that does not list exactly
   *  this many, so a partial list can never publish a half-filled index. */
  teamCount: number;
}

/** Venues as a hub names a shared home: "A and B", "A, B and C". */
export function joinPlaces(places: readonly string[]): string {
  return places.length < 2 ? (places[0] ?? '') : `${places.slice(0, -1).join(', ')} and ${places[places.length - 1]}`;
}

export interface Venue {
  /** As the hub shows it: one venue, or a shared home ("Yankee Stadium and Citi Field"). */
  name: string;
  /** Set only when home games are split across venues: each venue's name, so that `name` is
   *  them joined ("A and B"). Structured data then names each place, never one place called by
   *  both names. */
  places?: string[];
  city: string;
  /** Two-letter state or province code. */
  region: string;
  country: 'US' | 'CA';
}

export interface Team {
  /** The hub's URL segment: /teams/<slug>/, always slugify(name), so URLs carry the full name and
   *  two "Kings" never collide. A rename changes the URL, which then needs a redirect (spec 4.3). */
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
  /** Where the facts were checked (never rendered). Reliable sources only (seo/sources.ts). */
  sources: string[];
  /** Set when a fact is disputed or changed recently (rename, move, new or relocated team): then
   *  the facts need two independent sources. Never rendered. */
  change?: Change;
  /** The date the facts were last checked, YYYY-MM-DD. */
  verified: string;
  /** Set when a fact is known to be temporary (a stopgap venue, an announced move, a name that
   *  changes next season): the date by which to check it again, YYYY-MM-DD. Never rendered. */
  reviewBy?: string;
}

export interface Change {
  /** What changed, e.g. "Comerica Park renamed Fifth Third Park from the 2027 season". */
  what: string;
  /** When it was announced, YYYY-MM-DD. */
  announced: string;
}

export interface SiteData {
  leagues: League[];
  teams: Team[];
}

export const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** "St. Louis Cardinals" → "st-louis-cardinals", "CF Montréal" → "cf-montreal". */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[.'’]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

export function loadData(root: string): SiteData {
  const read = (file: string): unknown => {
    try {
      return JSON.parse(readFileSync(path.join(root, 'seo', 'data', file), 'utf8'));
    } catch (err) {
      throw new Error(`seo/data/${file} could not be read: ${err instanceof Error ? err.message : err}`);
    }
  };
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
  if (!Array.isArray(data.teams) || data.teams.length === 0) return ['teams.json: "teams" must be a non-empty list'];

  const leagueIds = new Set<string>();
  for (const league of data.leagues) {
    for (const key of ['id', 'name', 'fullName', 'sport'] as const) {
      if (!nonEmpty(league?.[key])) problems.push(`league ${JSON.stringify(league?.id)}: ${key} is missing`);
    }
    if (!Number.isInteger(league?.teamCount) || league.teamCount < 1) problems.push(`league ${JSON.stringify(league?.id)}: teamCount must be a whole number above 0`);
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
      if (typeof team.name === 'string' && team.slug !== slugify(team.name)) {
        problems.push(`${where}: slug must be the full name, "${slugify(team.name)}"`);
      }
    }
    if (typeof team?.league === 'string' && !leagueIds.has(team.league)) problems.push(`${where}: unknown league "${team.league}"`);
    const venue = team?.venue;
    if (!venue || !nonEmpty(venue.name) || !nonEmpty(venue.city)) problems.push(`${where}: venue name and city are required`);
    if (venue && !/^[A-Z]{2}$/.test(String(venue.region))) problems.push(`${where}: venue region must be a two-letter code`);
    if (venue && venue.country !== 'US' && venue.country !== 'CA') problems.push(`${where}: venue country must be US or CA`);
    if (venue?.places !== undefined) {
      const places: unknown = venue.places;
      const whole = Array.isArray(places) && places.length >= 2 && places.every((place) => typeof place === 'string' && place.length > 0 && place.trim() === place && !/,| and /.test(place));
      if (!whole || new Set(places).size !== places.length || venue.name !== joinPlaces(places)) {
        problems.push(`${where}: venue places must list two or more different venues, and the venue name must be them joined ("A and B", "A, B and C")`);
      }
    }
    if (!Array.isArray(team?.sources) || team.sources.length === 0 || !team.sources.every((s) => /^https:\/\/\S+$/.test(String(s)))) {
      problems.push(`${where}: sources must be a non-empty list of https links`);
    } else {
      for (const problem of sourceProblems(team.sources, { changed: team.change !== undefined })) problems.push(`${where}: ${problem}`);
    }
    if (team?.change !== undefined && (!nonEmpty(team.change?.what) || !isDate(team.change?.announced))) {
      problems.push(`${where}: change needs "what" and an "announced" date (YYYY-MM-DD)`);
    }
    if (typeof team?.verified === 'string' && !isDate(team.verified)) problems.push(`${where}: verified must be a date, YYYY-MM-DD`);
    if (team?.reviewBy !== undefined && !isDate(team.reviewBy)) problems.push(`${where}: reviewBy must be a date, YYYY-MM-DD`);
  }

  for (const league of data.leagues) {
    const listed = data.teams.filter((team) => team?.league === league?.id).length;
    if (Number.isInteger(league?.teamCount) && listed !== league.teamCount) {
      problems.push(`league ${league.id}: teams.json lists ${listed} teams, expected ${league.teamCount}`);
    }
  }
  return problems;
}

/**
 * Teams whose reviewBy date has come (on or before today, YYYY-MM-DD): a temporary fact to check
 * again. The build reports them; it does not stop for them.
 */
export function dueForReview(teams: readonly Team[], today: string): Team[] {
  return teams.filter((team) => team.reviewBy !== undefined && team.reviewBy <= today);
}

/** A real calendar date written YYYY-MM-DD (so 2027-02-30 is not one). */
export function isDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function nonEmpty(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}
