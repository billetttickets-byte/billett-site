/**
 * The marketplace names and sites no public page may carry: Ayaan's approved list (Dec 4, 2026).
 * Only Ayaan merges changes to this file (PROTECTED_PATHS in seo/gates.ts).
 *
 * Exact brand names only, never generic words: "vivid", "mercury" and "network" alone must pass,
 * so the Phoenix Mercury, Freddie Mercury and a "vivid" description all do.
 */

/**
 * Names matched as whole words in any letter case, anywhere in a published file. A space in a
 * name matches any run of whitespace, so "Stub  Hub" and a line break between the words count.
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
  'axs.com',
];
