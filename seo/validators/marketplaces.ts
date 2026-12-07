/**
 * The marketplace names and sites no public page may carry: Ayaan's approved list (Dec 4, 2026).
 * Only Ayaan merges changes to this file (PROTECTED_PATHS in seo/gates.ts).
 *
 * Exact brand names only, never generic words: "vivid", "mercury" and "network" alone must pass,
 * so the Phoenix Mercury, Freddie Mercury and a "vivid" description all do.
 */

/**
 * Names matched as whole words in any letter case, anywhere in a published file. A space in a
 * name matches nothing or any run of spaces, dashes of any kind, dots, underscores or middle dots,
 * so "LiveNation", "Live-Nation" and a line break between the words all count. The text is read
 * as a reader sees it too: entities decoded, inline tags removed ("Stub<b>Hub</b>"), invisible
 * characters dropped, Cyrillic and Greek letters that look Latin read as Latin, and the content
 * of data: links decoded.
 */
export const BANNED_NAMES: readonly string[] = [
  'StubHub',
  'Stub Hub',
  'SeatGeek',
  'Seat Geek',
  'Vivid Seats',
  'TickPick',
  'Gametime',
  'TicketNetwork',
  'Ticket Network',
  'Ticket Evolution',
  'TEVO',
  'Victory Live',
  'TicketVault',
  'Viagogo',
  'Tickets.dev',
  'RapidAPI',
  'TicketsNow',
  'TicketCity',
  'TicketSmarter',
  'Ticket Liquidator',
  'Event Tickets Center',
  'ScoreBig',
  'Razorgator',
  'Live Nation',
  // Mercury as a supplier name: these phrases only, never "Mercury" alone.
  'Mercury order',
  'Mercury orders',
  'Mercury transaction',
  'Mercury transactions',
  'Mercury API',
  'Mercury Retail',
];

/** Sites no page may link to or name, each with its subdomains. */
export const BANNED_DOMAINS: readonly string[] = [
  'stubhub.com',
  'seatgeek.com',
  'vividseats.com',
  'tickpick.com',
  'gametime.co',
  'ticketnetwork.com',
  'ticketevolution.com',
  'viagogo.com',
  'tickets.dev',
  'rapidapi.com',
  'ticketsnow.com',
  'ticketcity.com',
  'ticketsmarter.com',
  'ticketliquidator.com',
  'eventticketscenter.com',
  'scorebig.com',
  'razorgator.com',
  'livenation.com',
  // Ticketmaster and AXS: their names may appear ("your Ticketmaster or AXS account"), but no
  // page links to their sites.
  'ticketmaster.com',
  'ticketmaster.ca',
  'ticketm.net',
  'axs.com',
];

/**
 * A link whose host has one of these labels (hyphens ignored) is a marketplace link wherever it
 * points: other countries' sites (ticketmaster.co.uk, axs.co.uk), image hosts and affiliate
 * trackers (ticketmaster.evyy.net, vivid-seats.pxf.io). Hosts are read as a browser reads them,
 * so "%2E", fullwidth letters and ideographic full stops do not hide one.
 */
export const BANNED_HOST_LABELS: readonly string[] = [
  'stubhub',
  'seatgeek',
  'vividseats',
  'tickpick',
  'gametime',
  'ticketnetwork',
  'ticketevolution',
  'tevo',
  'victorylive',
  'ticketvault',
  'viagogo',
  'rapidapi',
  'ticketsnow',
  'ticketcity',
  'ticketsmarter',
  'ticketliquidator',
  'eventticketscenter',
  'scorebig',
  'razorgator',
  'livenation',
  'ticketmaster',
  'ticketm',
  'axs',
];

/**
 * Hosts other than billett.app that generated pages may link to. Empty: the pages link nowhere
 * else, so a link to any other site (a marketplace, a tracker, a shortener) is a finding. To
 * allow one, add its exact host here in a pull request.
 */
export const OUTBOUND_HOSTS: readonly string[] = [];
