# seo/

The generator for billett.app's pages beyond the landing page: `/teams/` and one hub per team.
`npm run build` writes the site to `_site/`; the Deploy workflow publishes it from `main`.

- `config.json` sets the mode. `gates.ts` says what each mode may publish and refuses anything else.
  Mode `off` publishes the landing page alone, byte for byte.
- `data/` holds the facts the pages state: `leagues.json` and `teams.json`.
- `templates/` renders pages; `assets/` holds their CSS and the waitlist script.
- `test/` runs on every pull request (`npm test`), followed by `npm run gates` and `npm run build`.

## The source standard

This rule is permanent: it applies to every fact on every page, now and in every later round.

1. Every fact traces to a reliable source: the league's or team's official site, the venue's own
   site, or a major outlet. Fan sites and team blogs, wikis, aggregators, sportsbooks, ticket
   marketplaces, content farms and AI-written pages never count.
2. A fact that is disputed or changed recently (in about the last 12 months: a rename, a move, a
   new or relocated team) needs two independent sources: publishers with different owners, not two
   sites of the same company. A club's own site counts with its league's. Mark the team with
   `change` (what changed, and when it was announced).
3. Nothing is filled in from memory.
4. A source is a page someone opened and read. A search result's title, snippet or summary is a
   lead, not a source: open the page before citing it.

Rule 4 came after the first round of team data, much of which was checked from search results.
Every team's sources are opened again before any hub publishes.

`sources.ts` lists the publishers that count, and the build refuses a team whose sources fail the
rule. To cite a new publisher, add it there in a pull request. Only Ayaan merges changes to
`sources.ts` (it is one of `PROTECTED_PATHS` in `gates.ts`).

When a fact is known to be temporary (a stopgap venue, an announced move, a name that changes next
season), set `reviewBy` to the date by which to check it again. Once that date comes, `npm run build`
prints a reminder naming the team.

## Who the pages are for

Billett serves fans in the US (`site.ts`, `SERVED_COUNTRIES`). Teams based elsewhere stay in
`teams.json`, so each league's list stays complete, but they get no hub and nothing links to them.
Their games at US venues belong on the US home team's page.

## Rules every page keeps

- No prices render while every permission in `config.json` is false.
- Calls to action point to the waitlist.
- No ticket marketplace is named or linked. Templates and data are written that way today; an
  automatic check of every rendered page is still to come.
- A page's URL is the team's full name (`/teams/golden-state-warriors/`). A rename changes the URL,
  so the old one needs a redirect.
