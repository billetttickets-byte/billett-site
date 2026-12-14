/**
 * A team hub: /teams/<slug>/. Its URL never changes; its content grows as data arrives.
 * In foundation it carries only facts from seo/data/teams.json (no prices, no schedule), so it
 * ships noindex,follow (hubRobots in seo/gates.ts).
 */

import type { League, Team } from '../data.ts';
import { hubRobots } from '../gates.ts';
import { html, raw, type SafeHtml } from '../lib/html.ts';
import { callToAction } from './cta.ts';
import { howItWorks } from './how-it-works.ts';
import type { Page, RenderContext } from './layout.ts';

export function teamHubPath(team: Team): string {
  return `/teams/${team.slug}/`;
}

export function venueLine(team: Team): string {
  return `${team.venue.name} in ${team.venue.city}, ${team.venue.region}`;
}

/** Teams to link from a hub: the same division, else the same conference, else the league. */
export function relatedTeams(team: Team, teams: Team[]): Team[] {
  const sameLeague = teams.filter((other) => other.league === team.league && other.slug !== team.slug);
  const byDivision = team.division ? sameLeague.filter((other) => other.division === team.division) : [];
  const byConference = team.conference ? sameLeague.filter((other) => other.conference === team.conference) : [];
  const chosen = byDivision.length > 0 ? byDivision : byConference.length > 0 ? byConference : sameLeague;
  return [...chosen].sort((a, b) => a.name.localeCompare(b.name));
}

/** No hub renders schedule or price data yet; when a data module lands, it sets this per hub. */
const CARRIES_DATA = false;

export function teamHub(team: Team, league: League, teams: Team[], ctx: RenderContext): Page {
  const related = relatedTeams(team, teams);
  const relatedHeading = related.length > 0 && team.division && related.every((other) => other.division === team.division)
    ? `More ${team.division} teams`
    : `More ${league.name} teams`;

  const body = html`<div class="wrap">
<section class="hero">
<h1>${team.name} tickets, by text.</h1>
<p class="lede">Billett watches resale prices for ${team.shortName} games near you and texts you when a good deal lands on a night you're free. Reply YES and it's booked.</p>
${callToAction(ctx)}
</section>
<section class="section narrow" aria-labelledby="home-games">
<div class="card">
<h2 id="home-games">Home games</h2>
<p>${team.name} home games are at ${venueLine(team)}.</p>
${facts(team, league)}
</div>
</section>
${howItWorks()}
${relatedSection(relatedHeading, related, league)}
</div>`;

  return {
    type: 'team_hub',
    path: teamHubPath(team),
    title: `${team.name} Tickets by Text | Billett`,
    description: `Billett watches resale prices for ${team.name} games near you and texts you when a good deal fits your calendar. Home games at ${venueLine(team)}.`,
    robots: hubRobots(ctx.policy, CARRIES_DATA),
    breadcrumbs: [
      { name: 'Home', path: '/' },
      { name: 'Teams', path: '/teams/' },
      { name: league.name, path: `/teams/#${league.id}` },
      { name: team.name, path: teamHubPath(team) },
    ],
    body,
    about: teamSchema(team, league),
  };
}

/**
 * The team, as structured data: the facts the hub shows, nothing more (the team and its venue
 * from seo/data/teams.json, the league from seo/data/leagues.json). A home split across venues
 * (`venue.places`) is one place each, never one place named for both.
 */
export function teamSchema(team: Team, league: League): Record<string, unknown> {
  const address = { '@type': 'PostalAddress', addressLocality: team.venue.city, addressRegion: team.venue.region };
  const places = (team.venue.places ?? [team.venue.name]).map((name) => ({ '@type': 'StadiumOrArena', name, address }));
  return {
    '@type': 'SportsTeam',
    name: team.name,
    memberOf: { '@type': 'SportsOrganization', name: league.fullName },
    location: places.length === 1 ? places[0] : places,
  };
}

function facts(team: Team, league: League): SafeHtml {
  return html`<dl class="facts">
<dt>League</dt><dd>${league.fullName} (${league.name})</dd>
${team.conference ? html`<dt>Conference</dt><dd>${team.conference}</dd>` : ''}
${team.division ? html`<dt>Division</dt><dd>${team.division}</dd>` : ''}
<dt>Home venue</dt><dd>${team.venue.name}</dd>
<dt>City</dt><dd>${team.venue.city}, ${team.venue.region}</dd>
</dl>`;
}

function relatedSection(heading: string, related: Team[], league: League): SafeHtml {
  const list = related.length === 0
    ? raw('')
    : html`<h2 id="more-teams">${heading}</h2>
<ul class="link-grid">${related.map((other) => html`<li><a href="${teamHubPath(other)}">${other.name}</a></li>`)}</ul>`;
  return html`<section class="section"${related.length === 0 ? '' : raw(' aria-labelledby="more-teams"')}>
${list}
<p class="more-links"><a href="/teams/#${league.id}">All ${league.name} teams</a> · <a href="/teams/">Every team</a></p>
</section>`;
}
