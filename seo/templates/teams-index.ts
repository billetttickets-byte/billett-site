/** /teams/: every team hub, grouped by league (teams Billett serves). Indexed: it is the crawl path to the hubs. */

import type { League, Team } from '../data.ts';
import { html } from '../lib/html.ts';
import { SERVED_AREA } from '../site.ts';
import { callToAction } from './cta.ts';
import type { Page, RenderContext } from './layout.ts';
import { teamHubPath } from './team-hub.ts';

export const TEAMS_INDEX_PATH = '/teams/';

export function teamsIndex(leagues: League[], teams: Team[], ctx: RenderContext): Page {
  const shown = leagues.filter((league) => teams.some((team) => team.league === league.id));
  const names = shown.map((league) => league.name);
  const list = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names.join('');

  const body = html`<div class="wrap">
<section class="hero">
<h1>Your team's tickets, by text.</h1>
<p class="lede">Pick your team. Billett watches resale prices for its games near you and texts you when a good deal lands on a night you're free.</p>
${callToAction(ctx)}
<ul class="league-nav" aria-label="Leagues">${shown.map((league) => html`<li><a href="#${league.id}">${league.name}</a></li>`)}</ul>
</section>
${shown.map((league) => html`<section class="section league" id="${league.id}" aria-labelledby="${league.id}-title">
<h2 id="${league.id}-title">${league.fullName} (${league.name})</h2>
<ul class="link-grid">${teams
    .filter((team) => team.league === league.id)
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((team) => html`<li><a href="${teamHubPath(team)}">${team.name}</a></li>`)}</ul>
</section>`)}
</div>`;

  return {
    type: 'teams_index',
    path: TEAMS_INDEX_PATH,
    title: `Team Tickets by Text: ${names.join(', ')} | Billett`,
    description: `Pick your team, and Billett watches resale prices for its games near you and texts you when a good deal fits your calendar. Every ${list} team in ${SERVED_AREA}.`,
    robots: 'index,follow',
    breadcrumbs: [
      { name: 'Home', path: '/' },
      { name: 'Teams', path: TEAMS_INDEX_PATH },
    ],
    body,
    kind: 'CollectionPage',
  };
}
