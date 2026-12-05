# seo/

The generator for billett.app's pages beyond the landing page: `/teams/` and one hub per team.
`npm run build` writes the site to `_site/`; the Deploy workflow publishes it from `main`.

- `config.json` sets the mode. `gates.ts` says what each mode may publish and refuses anything else.
  Mode `off` publishes the landing page alone, byte for byte.
- `data/` holds the facts the pages state: `leagues.json` and `teams.json`.
- `templates/` renders pages; `assets/` holds their CSS and the waitlist script.
- `validators/` checks every published file before it ships (below).
- `test/` runs on every pull request (`npm test`), followed by `npm run gates`, `npm run build` and
  `npm run validate`.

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
rule. To cite a new publisher, add it there in a pull request; `sources.ts` is protected by
CODEOWNERS.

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
- No ticket marketplace is named or linked. The validators check every published file for the
  approved list in `validators/marketplaces.ts`.
- A page's URL is the team's full name (`/teams/golden-state-warriors/`). A rename changes the URL,
  so the old one needs a redirect.

## The validators

`npm run validate` builds the committed config into a temporary folder and checks every file in
it. While the committed mode publishes nothing beyond the landing page (`off`), it also builds and
checks a foundation preview, so the next mode's pages are checked before they can ship. Any finding
fails the run: CI blocks the pull request, and the Deploy workflow stops before it uploads (there it
also checks `_site/` exactly as it will be published).

| Check | Pages | What fails |
| --- | --- | --- |
| `marketplace` | every published file | a name or site on the approved list (`validators/marketplaces.ts`). Ticketmaster and AXS may be named, never linked. |
| `price` | generated pages | a price or dollar figure, unless it sits in an element citing a permitted snapshot (`data-snapshot`). None is permitted while every permission is false. |
| `number` | generated pages | a number that traces to no source. Numbers inside the sourced names (`Golden 1 Center`), the footer's copyright year and step numbers marked `data-trace="ordinal"` pass. |
| `placeholder` | generated pages | unfilled template text: `{{ }}`, `TODO`, `TBD`, `undefined`, `NaN` and the like. |
| `link` | every page | an internal link to a page, file or `#id` that is not published. |
| `title` | every page | a page without exactly one `<title>` and one `<h1>`, or one that shares either with another page. |
| `canonical` | every page | a missing canonical link, or one that is not the page's own address (the landing page is checked only if it has one). |
| `robots` | generated pages | anything but one robots meta, `index,follow` or `noindex,follow`. |
| `schema` | every page | structured data that does not parse, or lacks the schema.org context and a type. |
| `sitemap` | `sitemap.xml` | a listed page that does not exist, is listed twice, or is noindex. |
| `event` | event pages | an event page without price data that is not noindex. |
| `cta` | every page | a missing waitlist form (or, once `cta` is `text`, a missing Text Billett link). |
| `budget` | `data/published.json` | more new pages, or newly indexed pages, in 7 days than `budgets` allows. |

The landing page is copied byte for byte and keeps its own demo prices, so among the page checks it
gets only `link`, `schema`, `canonical` (if it has one), the shared-title part of `title` and its
waitlist form.

**The weekly budgets.** `data/published.json` records the day each generated page was first
published and first indexed. A pull request that adds pages runs `npm run ledger`, which dates the
new ones today; merge it within a day or two. The `budget` check counts the entries dated in the
last 7 days.

**The acceptance test pages.** `validators/test-pages/` holds two copies of a real hub, one naming a
marketplace and one with an untraced number. They are never published. `test/validators.test.ts`
shows the validators fail a foundation build that includes them, naming each page and its problem
and nothing else. To see it by hand (it must fail):

```bash
npm run validate -- --test-pages
```

Only Ayaan merges changes to `validators/` (`PROTECTED_PATHS` in `gates.ts`).
