# seo/

The generator for billett.app's pages beyond the landing page: `/teams/` and one hub per team.
`npm run build` writes the site to `_site/`; the Deploy workflow publishes it from `main`.

- `config.json` sets the mode. `gates.ts` says what each mode may publish and refuses anything else.
  Mode `off` publishes the landing page alone, byte for byte.
- `data/` holds the facts the pages state: `leagues.json` and `teams.json`.
- `templates/` renders pages; `assets/` holds their CSS and the waitlist script.
- `validators/` checks every published file before it ships (below).
- `test/` runs on every pull request (`npm test`), followed by `npm run gates`, `npm run build` and
  `npm run validate`. Two tests read this repository's git history; in a shallow clone they are
  skipped (`git fetch --unshallow` runs them).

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

The checks read a page the way a reader, a browser and a search engine do. A small tokenizer
written to the HTML standard (`validators/html.ts`) finds tags, comments, script bodies and title
text where a browser does (after `<!--` and `<script`, a script body runs past `</script>`, as in a
browser); then character references are decoded as a browser decodes them, every tag but a
block's joined ("Stub<b>Hub</b>", "Tick<x>Pick</x>"; blocks, line breaks and table cells part
words, and so do pictures and controls, which names, prices, placeholders and number words are
also read with joined, on legal pages too: "Tick<img alt="">Pick", "Se<img alt="">ven"), invisible
characters dropped (and those a browser draws as
nothing: DEL, U+FFF9 to U+FFFB), fullwidth letters and digits folded, and the words in attributes,
meta tags and structured data included. A row the style sheet lays out with no gap (`.pill`,
`.nav-cta`: `ROW_CLASSES`) is read as it shows: its items side by side, the spaces between them
dropped, written as spaces or as references (`&#32;`; a no-break space stays, as a browser draws
it). The top bar (`.topbar .wrap`) is such a row, so it holds only the brand link (the logo and
the site's name) and the call to action; the waitlist pill holds only its phone field and send
button, and no text. The classes the style sheet lays out inline (`brand`, `nav-cta`:
`LINK_CLASSES`) go only on links, and `brand`, whose items sit apart, only on the top bar's brand
link. These readings hold only while the page's tags nest the way a browser builds them, so a page
must (the `markup` check): start with `<!DOCTYPE html>`; hold `<head>` then `<body>` in `<html>`;
close every element with its own end tag, in order; keep table parts in their places, with nothing
but table parts directly in a table or row; and open no paragraph, list item, link, form, button or
heading where a browser closes the one before it.

Generated pages are written only by `templates/`, so they hold only the markup the templates write
(`PAGE_CONTENT_MODEL` in `validators/content-model.ts`): each element with its exact class set, the
attributes it may carry, the elements it may sit in, and whether text may sit directly in it.
Anything else is a `markup` finding that names the element and its place (a `<span
class="join-label">` in a `<p>`, a table, a `<small>`, text directly in `.footer-row`). A template
that writes new markup needs a change to that list too, which only Ayaan merges, as for a pinned
style sheet. Their words are also read as `site.css` lays them out (`PAGE_LAYOUT`, its display
rules): an element it lays out as a block, row or grid parts the words around it whatever its tag,
and so does each item of a flex or grid row, gap or not ("Seven<span class="join-label">titles"
shows "Seven"; two links in the footer's row show apart). An element drawn smaller (`small`, `sub`,
`sup`, `h5`, `h6`) inside another is a finding on every page: nested, they draw words too small to
see.

A page also writes only the character references the checks decode: the common names in `NAMED`
(`validators/html.ts`), such as `&amp;`, `&lt;` and `&copy;`, spelled exactly, with their `;`. A
browser decodes some 2,000 more, some even without the `;` (`&Ncy;` shows a Cyrillic letter,
`&lsqb;` a bracket, `&pound9` "£9"), so any other is a `markup` finding, on the landing page too:
write the character itself, or `&` as `&amp;`. An `&` that starts no reference ("AT&T",
`?a=1&b=2`) is fine, and so is one in an attribute value whose legacy name, without its `;`, a
browser leaves as written there: before `=`, a letter or a digit (`?a=1&region=us`,
`&timestamp=1`). In text, or at the end of a value (`?a=1&copy` shows "?a=1©"), it is a finding.

| Check | Pages | What fails |
| --- | --- | --- |
| `marketplace` | every published file | a name or site on the approved list (`validators/marketplaces.ts`), spelled any way a reader would still recognise it (any dash or dot between the words, lookalike Cyrillic or Greek letters, inside a `data:` picture, or across a script, as `Tick<script>...</script>Pick` shows "TickPick"), or a link, on any page, to a host carrying one of the brands (other countries' sites, image hosts, trackers). Ticketmaster and AXS may be named, never linked. |
| `price` | generated pages and text files | a price or dollar figure, in words or digits, with its currency before or after the number, anywhere a reader or a search result sees it (inline SVG pictures included), unless it sits in an element citing a permitted snapshot (`data-snapshot`); price data in structured data; any price in the site's scripts and style sheets. None is permitted while every permission is false. |
| `number` | generated pages and text files | a number that traces to no source, in digits or in words from "two" up ("seven titles", "thousands of fans"), ordinals from "fourth" up ("a fifth title") and "twice". Numbers inside the sourced names (`Golden 1 Center`, in any letter case), Billett's own number (see `cta`), the footer's copyright year and step numbers pass. A step number is marked `data-trace="ordinal"` on the number of an item of a numbered list, running 1, 2, 3; list positions in structured data, and numbered lists in `.txt` and `.md` files, must run 1, 2, 3 too. |
| `placeholder` | generated pages and text files | unfilled template text: `{{ }}`, `${ }`, a slot a draft leaves (`[Venue Name]`, `{team}`), `TODO`, `TBD`, `TK`, `undefined`, `null`, `NaN`, `Invalid Date`, `%s`, `XX`, `[object ...]` and the like (in the case code writes them). |
| `link` | every page, CSS, text files | an internal link to a page, file or `#id` that is not published. On generated pages, in the style sheet and in generated text files (`llms.txt`, Markdown, sitemaps, SVG), also any link off billett.app (`OUTBOUND_HOSTS` in `validators/marketplaces.ts` lists any other site allowed; none is). |
| `title` | every page | a page without exactly one `<title>` and one `<h1>`, or one that shares either with another page. |
| `canonical` | every page | a missing canonical link, or one that is not the page's own address (the landing page is checked only if it has one). |
| `robots` | generated pages | anything but one robots meta, `index,follow` or `noindex,follow`. |
| `schema` | every page | structured data that does not parse, or lacks the schema.org context and a type; an `@context` inside an item other than schema.org's (it can rename keys). |
| `sitemap` | every sitemap | a listed page that does not exist, is listed twice, or is noindex; a sitemap index or `robots.txt` naming a sitemap that does not exist. |
| `event` | event pages | an event page (typed so, under `/events/`, or about an `Event` or one of its kinds, such as `Festival` or `EventSeries`, in its structured data: a top-level item, `@graph` member, `mainEntity` or `about`) without permitted price data that is not noindex. A hub that lists its games as events is not an event page; a guide is about a team or venue, not a game. |
| `cta` | every page, generated text files | while `cta` is `waitlist`: a missing waitlist form with its phone field, send button and script, a form that is not a waitlist form, Billett's number written out, a text or phone link to it, or a link to the app other than the waitlist (a `preconnect` to it is fine). Once `cta` is `text`: a missing Text Billett link, or a waitlist form or link. |
| `markup` | generated and legal pages, CSS, SVG files | markup a browser reads differently from these checks, or whose text they would not read: a character reference they do not decode (see above); a character a browser drops or draws as nothing (NUL, DEL, U+FFF9 to U+FFFB, also as a reference or escape); no `<!DOCTYPE html>` first (in quirks mode a page or text file can load as a style sheet); a tree a browser builds otherwise (a stray or misplaced end tag, an element left open, a table part out of place, text or an element directly in a table or row, a head element in the body or a body element in the head, an element a browser closes early such as `<div>` in `<p>` or `<a>` in `<a>`, HTML inside SVG); on generated pages, any element, class set, attribute, place or text the templates do not write (`PAGE_CONTENT_MODEL`); an element drawn smaller (`small`, `sub`, `sup`, `h5`, `h6`) inside another; a block inside a row (`ROW_CLASSES`); anything in the top bar but the brand link and the call to action, or in the waitlist pill but its phone field and send button (text included); the `nav-cta` class on anything but a link, or `brand` anywhere but the top bar's brand link; comments, CDATA, a tag left open, inline styles and scripts (event handlers such as `onclick` included), a script that loads a file and has a body, `<!--` or `<script` in any script body, `style` attributes, `srcdoc`, shadow roots, RDFa and microdata, `<xmp>`, `<noscript>` and the like, `<div/>`, a bare `<`; text hidden or reordered (the `hidden` and `popover` attributes, `<template>`, `<datalist>`, `<rp>`, `<dialog>`, `<details>` and `<summary>`, list boxes, fallback text in `<audio>`, `<video>` or `<canvas>`, text or any element but a shape in SVG, inline, in a `data:` picture or in an SVG file (its `<title>` and `<desc>` included: name a picture with `aria-label`; the landing page's own pictures are exempt, but for the logo generated pages show), a picture such SVG shows through `url()` but a gradient in it or a `data:` picture of shapes, SVG attributes that hide, `<bdo>`, `<bdi>`, `dir` but `dir="ltr"` on `<html>`, right-to-left letters, bidirectional marks and controls, also as escapes, the `visually-hidden` class but on the waitlist form's own hidden label words, the label's last child, the `done` class the waitlist script sets); elements a browser shows its own way (one the HTML standard does not know, ruby); CSS `direction` and `unicode-bidi` that reorder text; `<base>`, embedded documents (`<iframe>`, `<object>`, `<embed>`) and SVG animation; on generated pages, any picture or media file but the logo (`PAGE_PICTURES`: a raster picture, a video or a caption track could show any words), named in a tag or through `url()` in an SVG attribute (`mask`, `filter`, `clip-path`, `fill`, `stroke`, `cursor` and the like may hold only the logo, a gradient in the page, `url(#id)`, or a `data:` picture of shapes; `image-set()` and the other picture functions, CSS escapes and a `url()` a browser reads otherwise are findings), any SVG picture, inline or in a `data:` link, but the pinned ones (`PAGE_SVG_SHA256`: shapes alone can draw words; see below), a link preview picture (`og:image`, `twitter:image`, `og:video`, `image_src` and the like) but the logo's larger copy (`PREVIEW_PICTURES`), a picture its structured data names (`logo`, `image`, `thumbnailUrl` and any other picture key, at any depth, and a media object's links; an `@id` there counts, so a picture is named by its link) but the app icon (`SCHEMA_PICTURES`), a web app manifest (`<link rel="manifest">`), Windows tile settings (any `msapplication-*` meta, a browserconfig file among them), a `srcset`, and a style sheet or script other than the pinned ones; in a published style sheet, a `url()` but the logo (`PAGE_PICTURES`) or a pinned SVG picture (`PAGE_SVG_SHA256`), in a comment too (no other picture, font or file), and `image-set()` and the other picture functions; CSS `content` with digits, prices, `attr()`, `var()` or counters, and `@counter-style` (CSS escapes are read as a browser reads them). |
| `file` | every published file | an `.xhtml` or `.xht` page (a browser reads it as XML, where markup can join words the checks read apart: write `.html`), a binary file of a type the checks cannot read, a page or text file with a NUL byte anywhere (a browser drops it from a page's text, so the checks do not read such a file), or a text file of a kind they have no reader for (anything but pages, CSS, the site's scripts in `/assets/`, sitemaps and other XML, `robots.txt`, `.txt`, `.md` and SVG); a style sheet or script that is not the one pinned in `ASSET_SHA256`; a picture the lists allow that is not the one pinned in `PAGE_PICTURES`, `PREVIEW_PICTURES` or `SCHEMA_PICTURES`; a legal page that is not the one pinned in `LEGAL_PAGE_SHA256`; a web app manifest (`.webmanifest`) or a browserconfig file, anywhere (the landing page's folders included). |
| `budget` | `data/published.json` | more new pages, or newly indexed pages, in 7 days than `budgets` allows, counted by the day each reached main; a page listed before it is built, or dated indexed before it is; one of main's entries taken out. |

The landing page and its files (`LANDING_FILES` in `site.ts`) are copied byte for byte and keep
the demo, so their numbers are not checked and they may show the agreed demo figures
(`LANDING_DEMO_PRICES`: $109, $140, $218) and no other price, anywhere in the file: text,
attributes, scripts, styles, structured data and inline pictures. The landing page also gets
`marketplace`, `link` (internal links, and no marketplace site), `schema`, `canonical` (if it has
one), the shared-title part of `title`, its waitlist form, and the `markup` rule on character
references (its words are read for marketplace names through them).

The site's style sheet and script (`seo/assets/`, published under `/assets/`) are **pinned** the same
way: `ASSET_SHA256` holds the sha256 of each as Ayaan merged it, since a style sheet can hide, move
or write text and a script can change a page after the checks read it. A changed one, or any other
`.css` or `.js` file the site would publish (the landing page's folders included), fails until a
change to `validators/` that he merges writes its hash, and a generated page loads no style sheet
or script but these. To change one, edit it, run `npm run validate`, and put the printed sha256 in
`ASSET_SHA256` in the same pull request.

The SVG pictures a generated page draws are **pinned** too, since shapes alone can draw words
("$500" in five lines, or a logo): `PAGE_SVG_SHA256` holds the sha256 of each one a page may draw,
inline or in a `data:image/svg+xml` link, as Ayaan merged it (today the waitlist button's send
arrow and the tab icon). Any other is a `markup` finding that prints its sha256, and the pinned ones
are still held to shapes. A picture is read as written, but for the spaces between its tags and a
`data:` link's own encoding (references in the attribute, percent-encoding or base64). To add an
icon, put it on a page, run `npm run validate`, and put the printed sha256 in `PAGE_SVG_SHA256` in
the same pull request.

The picture files the lists allow are **pinned** as well, by what they show, not only by their
paths, since a picture can show any words and the build copies `brand/` as it is: `PAGE_PICTURES`
(the logo a page shows), `PREVIEW_PICTURES` (the logo's larger copy, a link preview's picture) and
`SCHEMA_PICTURES` (the app icon, the one picture structured data may name) hold the sha256 of each
as Ayaan merged it. An SVG is read as an SVG pin reads it (line endings and the spaces between its
tags do not count), any other picture by its bytes. A changed one is a `file` finding that prints
its new sha256: to change one, replace the file, run `npm run validate`, and put the printed sha256
in its list in the same pull request.

The legal pages (`/terms/`, `/privacy/`, `/refunds/`: `LEGAL_PAGES` in `validators/index.ts`) are
copied byte for byte too, and **pinned**: `LEGAL_PAGE_SHA256` holds the sha256 of each page as
Ayaan merged it, so a legal page (its text, markup and style sheet) changes only with a change to
`validators/` that he merges himself. To change one, edit the page, run `npm run validate`, and put
the sha256 the finding prints in `LEGAL_PAGE_SHA256` in the same pull request (line endings do not
count, so a Windows checkout prints the same hash).

The checks still run on every version, to catch a mistake before he reads it. Legal pages get every
check a generated page gets, but for these:

- their numbers are not traced (a legal text dates itself and numbers its sections, days and ages);
- their prices are pinned instead: only the agreed figures (`LEGAL_PRICES`: $750, $2,000, $4,000,
  $0.30, $113, $100), whole and as written ("$750k", "$750 grand", "$100 million", "$100 millions",
  "$100 000" and "$100'000" are other prices; "$100" in one list item and "365 days" in the next
  are not), anywhere in the file; no other money, in any currency or in words ("50 CAD", "five
  euros", "a dollar per ticket", "five grand"; "a grand jury", "a dollar amount", "a grand total"
  and "1200 Grand Ave" are fine); no price data in meta tags or itemprops, and no snapshot cited;
- a table row's cells are read joined too, as well as apart, for names, prices and placeholders: a
  style sheet can draw cells with no gap, the spaces at their edges dropped ("Se</td><td>ven
  dollars", "$100</td><td>000", "TO </td><td>DO"). So a figure goes in one cell with its words:
  "$100" in one cell and "180 days" in the next reads "$100180", another price;
- a slot a draft leaves is a placeholder: any text in brackets or braces, however long (`[ ]`,
  `{ }`, `« »`, `【 】`, `⟨ ⟩` and the like), `<NAME>` written out or as a tag (an email address or
  link in angle brackets is a value), `INSERT`, `FILL IN`, `(insert ...)`, `Insert ... Here`, `___`,
  date templates (`MM/DD/YYYY`, `Month DD, YYYY`, `YYYY-MM-DD`), `%NAME%` ("null" and "undefined"
  are legal English and pass: no code fills a legal page in);
- they use only the elements of legal text (`LEGAL_ELEMENTS`: text, lists, tables, the page's frame
  and simple SVG shapes); a picture, form, button or ruby is a finding; their SVG pictures are held
  by the page's own pin, not `PAGE_SVG_SHA256`;
- their `<style>` is allowed and read as a style sheet (a `<style>` inside SVG is not), its
  comments as CSS reads them (a `/*` inside a string starts none). It writes only the declarations
  the merged sheets write, each in the rule it sits in (`LEGAL_DECLARATIONS`: the selector and any
  at-rule around it, the property and the value, as written but for spaces; custom properties
  too), since a value they use can hide, join or cover text on another selector: `display: inline`
  on a `<div>` joins its words to the next, and a white background behind a large padding, a thick
  border or text decoration, white text or a picture font hides them. Any other declaration, one of
  theirs in another rule (or inside `@media`), text outside a rule, and a `{`, `}` or `;` inside
  brackets are findings; the finding prints them, to add with the page's new sha256. It also sets
  only the properties the merged sheets set (`LEGAL_STYLE_PROPERTIES`): any other, a prefixed one
  such as `-webkit-transform` included, is a finding, since CSS can hide, move or draw over text
  under many names. Those it sets may not hide, shrink, move or write text:
  no `display: none` (or another display legal text does not use), tiny font (every length in a
  `font` counts), a font size under the parent's (a size in `%`, `em`, `ex`, `ch` and the like
  under 1, or `smaller`, in `font` too) but the merged sheets' own as written (`.9em`, `.92em`,
  `.85em`), an element one of those shrinks inside another (they multiply), a line height under
  0.8 of the font size (in any unit, after the slash in a `font` too; a length in pixels or the
  like under about 12.8 px), clear or faint colour (a value set through a custom property is read
  as each value it can take), large negative margins or letter spacing, reversed wrapping, or a
  baseline moved by a length; and no `@font-face`, `@counter-style` or `@property`. It loads
  nothing: no `url()`, `image-set()` or other picture function (a picture can show any words) and
  no `@import`, even in a comment. None of the merged sheets does any of this; the pin is what
  guarantees it, this catches a mistake. They load no script and no outside style sheet;
- a robots meta is optional, but one they have must be `index,follow` or `noindex,follow`;
- they need no waitlist form, and carry no form at all;
- they may write Billett's number once, in their contact line: one short, closed `<p>` or
  `<address>` in the body, marked `data-contact`; nowhere else while `cta` is `waitlist` (found by
  its ten digits, however they are grouped), and they never link to the text line or the app then;
- an `<a href>` may go to the sites in `LEGAL_OUTBOUND_HOSTS` (the Google user-data policy the
  privacy page cites); nothing else on them loads from another site.

Other files in their folders are checked as generated text files. A new figure or site goes in
those lists in a change Ayaan merges.

**Writing copy.** The name check matches whole words in any case, so write "game time", not
"gametime" (Gametime is on the list), and avoid "victory live". Numbers in words count as numbers,
so write "a few", not "three", and "another title", not "a fifth title", unless the number is
sourced ("twice" counts too; "first", "second" and "third" do not). For a time not yet set, write
"time to be announced": "TBD" reads as a placeholder, and so does any text in square brackets.
While `cta` is `waitlist`, no page shows Billett's number (the legal pages' contact line aside):
the text line is not open yet.

**Pages the site does not have.** Every `.html` (or `.htm`) file but the landing page and the
legal pages is checked as a generated page, so a custom
404 page or a search engine's verification file would fail. The site has neither: verify ownership
by DNS or a meta tag (`google-site-verification` is a technical meta tag the checks leave out). A
404 page needs its own page type in `validators/cli.ts` first.

**Sourced numbers.** Today the only numbers a generated page may show are those inside sourced
names, the copyright year and step numbers. Event and venue pages (dates, times, capacities) need a
way to trace a number to `data/`: add it to the validators with those templates, comparing the
page's text with the value in the data.

**The weekly budgets.** `data/published.json` records the day each generated page was first
published and first indexed. A pull request that adds pages runs `npm run ledger`, which dates the
pages new since main today. The `budget` check counts the pages the build makes that were added,
and first indexed, in the last 7 days, by the day each reached main, read from main's git history:
a page main does not have yet counts as today's, and one main has counts on the later of its
written date and the day the commit that listed it landed. So no written date can move a page out
of the weekly count, a pull request merged days after its check counts on the day it merges, and a
stale date never blocks a merge. A page is listed only once the build makes it, and dated indexed
only once it is indexed, so nothing can be listed early to count on an earlier day. Main's entries
stay when pages are unpublished, and their dates may only move later; `npm run ledger` corrects
them to the day they landed, and puts back any a revert took out. CI reads the whole history
(`fetch-depth: 0`): a pull request's check compares with main, a push with main as it was before
the push, and a deploy started by hand with main as it is.

A page counts while the build makes it, so unpublishing a page frees its place that week: a pull
request that removes pages gets a careful look. Two pull requests that each pass against the same
main can still go over the budget together once both merge; the repo checks (G7) require branches
to be up to date before merging, so the second one's check runs again with the first one on main
and fails. If it happens anyway, main's push check and the deploy fail, and nothing over the
budget is published. To recover, revert the later pull request and run `npm run ledger` on the
revert: its pages stop counting once they are not built. When they come back, they count on the
day they first landed on main, not the day they return.

**The acceptance test pages.** `validators/test-pages/` holds two copies of a real hub, one naming a
marketplace and one with an untraced number. They are never published. `test/validators.test.ts`
shows the validators fail a foundation build that includes them, naming each page and its problem
and nothing else. To see it by hand (it must fail):

```bash
npm run validate -- --test-pages
```

Only Ayaan merges changes to `validators/` (`PROTECTED_PATHS` in `gates.ts`).
