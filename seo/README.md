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

The checks read a page the way a reader, a browser and a search engine do: entities decoded,
inline tags joined ("Stub<b>Hub</b>"), invisible characters dropped, fullwidth letters and digits
folded, and the words in meta tags and structured data included.

| Check | Pages | What fails |
| --- | --- | --- |
| `marketplace` | every published file | a name or site on the approved list (`validators/marketplaces.ts`), spelled any way a reader would still recognise it, or a link to a host carrying one of the brands (other countries' sites, image hosts, trackers). Ticketmaster and AXS may be named, never linked. |
| `price` | generated pages | a price or dollar figure, in words or digits, anywhere a reader or a search result sees it, unless it sits in an element citing a permitted snapshot (`data-snapshot`); price data in structured data. None is permitted while every permission is false. |
| `number` | generated pages | a number that traces to no source. Numbers inside the sourced names (`Golden 1 Center`), the footer's copyright year and step numbers pass. A step number is marked `data-trace="ordinal"` on the number of an item of a numbered list, running 1, 2, 3. |
| `placeholder` | generated pages | unfilled template text: `{{ }}`, `${ }`, `TODO`, `TBD`, `undefined`, `null`, `NaN`, `[object ...]` and the like (in the case code writes them). |
| `link` | every page | an internal link to a page, file or `#id` that is not published. On generated pages, also any link off billett.app (`OUTBOUND_HOSTS` in `validators/marketplaces.ts` lists any other site allowed; none is). |
| `title` | every page | a page without exactly one `<title>` and one `<h1>`, or one that shares either with another page. |
| `canonical` | every page | a missing canonical link, or one that is not the page's own address (the landing page is checked only if it has one). |
| `robots` | generated pages | anything but one robots meta, `index,follow` or `noindex,follow`. |
| `schema` | every page | structured data that does not parse, or lacks the schema.org context and a type. |
| `sitemap` | every sitemap | a listed page that does not exist, is listed twice, or is noindex; a sitemap index or `robots.txt` naming a sitemap that does not exist. |
| `event` | event pages | an event page (typed so, under `/events/`, or an `Event` in its structured data) without permitted price data that is not noindex. |
| `cta` | every page | a missing waitlist form with its phone field, send button and script, or another form on the page (or, once `cta` is `text`, a missing Text Billett link). |
| `markup` | generated pages, CSS | markup whose text these checks would not read: inline styles and scripts, `srcdoc`, shadow roots, a bare `<`, and CSS `content` with digits, prices or `attr()`. |
| `file` | every published file | a binary file of a type the checks cannot read. Text files are checked whatever their name. |
| `budget` | `data/published.json` | more new pages, or newly indexed pages, in 7 days than `budgets` allows. |

The landing page is copied byte for byte and keeps its demo, so its numbers are not checked and it
may show the agreed demo figures (`LANDING_DEMO_PRICES`: $109, $140, $218) and no other price. It
also gets `marketplace`, `link` (internal links only), `schema`, `canonical` (if it has one), the
shared-title part of `title` and its waitlist form.

**Writing copy.** The name check matches whole words in any case, so write "game time", not
"gametime" (Gametime is on the list), and avoid "victory live".

**Sourced numbers.** Today the only numbers a generated page may show are those inside sourced
names, the copyright year and step numbers. Event and venue pages (dates, times, capacities) need a
way to trace a number to `data/`: add it to the validators with those templates, comparing the
page's text with the value in the data.

**The weekly budgets.** `data/published.json` records the day each generated page was first
published and first indexed. A pull request that adds pages runs `npm run ledger`, which dates the
pages new since main today. CI compares the ledger with main's: a page new since main must be dated
today or yesterday, and main's dates may not change, so no page can be dated out of the weekly
count. A pull request left open for more than a day needs `npm run ledger` again before it merges.
The `budget` check counts the entries dated in the last 7 days.

**The acceptance test pages.** `validators/test-pages/` holds two copies of a real hub, one naming a
marketplace and one with an untraced number. They are never published. `test/validators.test.ts`
shows the validators fail a foundation build that includes them, naming each page and its problem
and nothing else. To see it by hand (it must fail):

```bash
npm run validate -- --test-pages
```

Only Ayaan merges changes to `validators/` (`PROTECTED_PATHS` in `gates.ts`).
