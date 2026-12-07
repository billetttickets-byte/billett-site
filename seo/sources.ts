/**
 * The source standard: a permanent rule for everything the site publishes, by hand or by the loop
 * (Ayaan, Dec 5, 2026). Only Ayaan merges changes to this file (PROTECTED_PATHS in gates.ts).
 *
 *   1. Every published fact traces to a reliable source: an official league or team site, the
 *      venue's own site, or a major news outlet. Fan sites and team blogs, wikis, aggregators,
 *      sportsbooks, ticket marketplaces, content farms and AI-written listicles never count.
 *   2. A fact that is disputed or changed recently (in about the last 12 months: a rename, a move,
 *      a new or relocated team) needs two independent sources: publishers with different owners,
 *      not two pages or two sites of the same one. A club and its league count as one.
 *   3. Nothing is filled in from memory. A fact without a source is left out.
 *   4. A source is a page someone opened and read. A search result's title, snippet or summary is
 *      a lead, not a source: open the page before citing it.
 *
 * The build enforces this on seo/data: every source URL must belong to a publisher listed here,
 * and a team with a `change` record needs two independent ones. To cite a new publisher, add it
 * here in a pull request Ayaan reviews.
 */

export type PublisherKind = 'league' | 'team' | 'venue' | 'outlet';

export interface Publisher {
  id: string;
  name: string;
  kind: PublisherKind;
  /**
   * Independence: two sources are independent only if their groups differ (the group defaults to
   * the id). Publishers with one owner share a group, so a story syndicated across one company's
   * sites counts once (CBS Sports and CBS News; ESPN and ABC; a station group's stations). A
   * club's own site shares its league's group, since the league republishes club news.
   */
  group?: string;
  /** Registrable domains; subdomains count (pr.nba.com is nba.com) unless exactHost is set. */
  domains: readonly string[];
  /** Only the domain itself counts, not its subdomains, which host other publishers (fan sites). */
  exactHost?: boolean;
  /** Paths on these domains that are not this publisher (fan sites hosted on si.com, wire copy).
   *  Matched against the lower-cased path with repeated slashes collapsed. */
  excludePaths?: RegExp;
}

export const PUBLISHERS: readonly Publisher[] = [
  // Leagues, with the team sites they host (nba.com/warriors, mlb.com/dodgers, comets.wnba.com).
  // The NBA runs wnba.com's platform, so the two count as one publisher.
  { id: 'nba', name: 'NBA and WNBA', kind: 'league', domains: ['nba.com', 'wnba.com'] },
  { id: 'mlb', name: 'MLB', kind: 'league', domains: ['mlb.com'] },
  { id: 'nfl', name: 'NFL', kind: 'league', domains: ['nfl.com'] },
  { id: 'nhl', name: 'NHL', kind: 'league', domains: ['nhl.com'] },
  { id: 'mls', name: 'MLS', kind: 'league', domains: ['mlssoccer.com'] },

  // National and international outlets.
  { id: 'ap', name: 'The Associated Press', kind: 'outlet', domains: ['apnews.com'] },
  { id: 'reuters', name: 'Reuters', kind: 'outlet', domains: ['reuters.com'] },
  { id: 'espn', name: 'ESPN', kind: 'outlet', group: 'disney', domains: ['espn.com'] },
  { id: 'cbs', name: 'CBS', kind: 'outlet', domains: ['cbssports.com', 'cbsnews.com'] },
  { id: 'nbc-sports', name: 'NBC Sports', kind: 'outlet', group: 'nbcuniversal', domains: ['nbcsports.com'] },
  { id: 'fox-sports', name: 'Fox Sports', kind: 'outlet', group: 'fox', domains: ['foxsports.com'] },
  { id: 'usa-today', name: 'USA Today', kind: 'outlet', group: 'gannett', domains: ['usatoday.com'], exactHost: true },
  { id: 'nyt', name: 'The New York Times and The Athletic', kind: 'outlet', domains: ['nytimes.com', 'theathletic.com'] },
  { id: 'wapo', name: 'The Washington Post', kind: 'outlet', domains: ['washingtonpost.com'] },
  { id: 'la-times', name: 'Los Angeles Times', kind: 'outlet', domains: ['latimes.com'] },
  // Sports Illustrated's own reporting. Its "On SI" team sites (si.com/nfl/49ers, and every page
  // under one) are fan sites, not SI: under a league section, only a single hyphenated article slug
  // counts (si.com/mlb/biggest-mlb-stadiums-by-seating-capacity).
  { id: 'si', name: 'Sports Illustrated', kind: 'outlet', domains: ['si.com'], excludePaths: /\/onsi(\/|$)|^\/(?:nfl|nba|wnba|mlb|nhl|mls|soccer|college|high-school)\/(?:[^/]+\/.|[^/-]+\/?$)/ },
  { id: 'sbj', name: 'Sports Business Journal', kind: 'outlet', domains: ['sportsbusinessjournal.com'] },
  { id: 'fos', name: 'Front Office Sports', kind: 'outlet', domains: ['frontofficesports.com'] },
  { id: 'axios', name: 'Axios', kind: 'outlet', group: 'cox-enterprises', domains: ['axios.com'] },
  { id: 'tsn', name: 'TSN', kind: 'outlet', group: 'bell-media', domains: ['tsn.ca'] },
  { id: 'sportsnet', name: 'Sportsnet', kind: 'outlet', domains: ['sportsnet.ca'] },
  { id: 'cbc', name: 'CBC', kind: 'outlet', domains: ['cbc.ca'] },
  { id: 'ctv', name: 'CTV News', kind: 'outlet', group: 'bell-media', domains: ['ctvnews.ca', 'cp24.com'] },
  { id: 'globe-and-mail', name: 'The Globe and Mail', kind: 'outlet', domains: ['theglobeandmail.com'] },
  { id: 'abc-news', name: 'ABC News', kind: 'outlet', group: 'disney', domains: ['abcnews.com', 'abcnews.go.com'], excludePaths: /\/wirestory\// },

  // Established local newsrooms in team cities: newspapers, network-affiliate TV, public radio.
  { id: 'boston-globe', name: 'The Boston Globe', kind: 'outlet', domains: ['bostonglobe.com'] },
  { id: 'ajc', name: 'The Atlanta Journal-Constitution', kind: 'outlet', group: 'cox-enterprises', domains: ['ajc.com'] },
  { id: 'dallas-news', name: 'The Dallas Morning News', kind: 'outlet', group: 'hearst', domains: ['dallasnews.com'] },
  { id: 'detroit-news', name: 'The Detroit News', kind: 'outlet', domains: ['detroitnews.com'] },
  { id: 'freep', name: 'Detroit Free Press', kind: 'outlet', group: 'gannett', domains: ['freep.com'] },
  { id: 'houston-chronicle', name: 'Houston Chronicle', kind: 'outlet', group: 'hearst', domains: ['houstonchronicle.com'] },
  { id: 'seattle-times', name: 'The Seattle Times', kind: 'outlet', domains: ['seattletimes.com'] },
  { id: 'review-journal', name: 'Las Vegas Review-Journal', kind: 'outlet', domains: ['reviewjournal.com'] },
  { id: 'sun-times', name: 'Chicago Sun-Times', kind: 'outlet', domains: ['suntimes.com'] },
  { id: 'deseret', name: 'Deseret News', kind: 'outlet', domains: ['deseret.com'] },
  { id: 'abc7', name: 'ABC7 (KABC, WLS, KGO, WABC)', kind: 'outlet', group: 'disney', domains: ['abc7.com', 'abc7chicago.com', 'abc7news.com', 'abc7ny.com'] },
  { id: '6abc', name: '6abc (WPVI)', kind: 'outlet', group: 'disney', domains: ['6abc.com'] },
  { id: 'nbc-owned', name: 'NBC owned stations', kind: 'outlet', group: 'nbcuniversal', domains: ['nbcchicago.com', 'nbcnewyork.com', 'nbcmiami.com', 'nbcdfw.com', 'nbcbayarea.com', 'nbcwashington.com', 'nbclosangeles.com', 'nbcboston.com', 'nbcsandiego.com'] },
  { id: 'nbc-sports-regional', name: 'NBC Sports regional networks', kind: 'outlet', group: 'nbcuniversal', domains: ['nbcsportsbayarea.com', 'nbcsportsphiladelphia.com', 'nbcsportsboston.com', 'nbcsportschicago.com'] },
  { id: 'fox-owned', name: 'FOX owned stations', kind: 'outlet', group: 'fox', domains: ['fox5ny.com', 'fox2detroit.com', 'fox5dc.com', 'fox5atlanta.com', 'fox4news.com', 'fox13news.com', 'fox10phoenix.com', 'fox6now.com', 'fox9.com', 'fox26houston.com', 'fox29.com', 'fox32chicago.com', 'foxla.com'] },
  { id: 'wdiv', name: 'WDIV Local 4 Detroit', kind: 'outlet', group: 'graham-media', domains: ['clickondetroit.com'] },
  { id: 'wxyz', name: 'WXYZ Detroit', kind: 'outlet', group: 'scripps', domains: ['wxyz.com'] },
  { id: 'kprc', name: 'KPRC 2 Houston', kind: 'outlet', group: 'graham-media', domains: ['click2houston.com'] },
  { id: 'wplg', name: 'WPLG Local 10 Miami', kind: 'outlet', group: 'graham-media', domains: ['local10.com'] },
  { id: 'wpxi', name: 'WPXI Pittsburgh', kind: 'outlet', group: 'cox-media-group', domains: ['wpxi.com'] },
  { id: 'wftv', name: 'WFTV Orlando', kind: 'outlet', group: 'cox-media-group', domains: ['wftv.com'] },
  { id: 'ksat', name: 'KSAT San Antonio', kind: 'outlet', group: 'graham-media', domains: ['ksat.com'] },
  { id: 'kiro', name: 'KIRO 7 Seattle', kind: 'outlet', group: 'cox-media-group', domains: ['kiro7.com'] },
  { id: 'wsmv', name: 'WSMV Nashville', kind: 'outlet', group: 'gray', domains: ['wsmv.com'] },
  { id: 'kshb', name: 'KSHB Kansas City', kind: 'outlet', group: 'scripps', domains: ['kshb.com'] },
  { id: 'kmbc', name: 'KMBC Kansas City', kind: 'outlet', group: 'hearst', domains: ['kmbc.com'] },
  { id: 'kctv', name: 'KCTV5 Kansas City', kind: 'outlet', group: 'gray', domains: ['kctv5.com'] },
  { id: 'fox4kc', name: 'FOX4 Kansas City', kind: 'outlet', domains: ['fox4kc.com'] },
  { id: 'first-coast-news', name: 'First Coast News (WTLV) Jacksonville', kind: 'outlet', group: 'tegna', domains: ['firstcoastnews.com'] },
  { id: 'news4jax', name: 'News4JAX (WJXT) Jacksonville', kind: 'outlet', group: 'graham-media', domains: ['news4jax.com'] },
  { id: 'wfaa', name: 'WFAA Dallas', kind: 'outlet', group: 'tegna', domains: ['wfaa.com'] },
  { id: 'wsb', name: 'WSB-TV Atlanta', kind: 'outlet', group: 'cox-media-group', domains: ['wsbtv.com'] },
  { id: 'atlanta-news-first', name: 'Atlanta News First (WANF)', kind: 'outlet', group: 'gray', domains: ['atlantanewsfirst.com'] },
  { id: 'wbns', name: '10TV (WBNS) Columbus', kind: 'outlet', domains: ['10tv.com'] },
  { id: 'nbc4-columbus', name: 'NBC4 (WCMH) Columbus', kind: 'outlet', domains: ['nbc4i.com'] },
  { id: 'kcra', name: 'KCRA Sacramento', kind: 'outlet', group: 'hearst', domains: ['kcra.com'] },
  { id: 'wcpo', name: 'WCPO Cincinnati', kind: 'outlet', group: 'scripps', domains: ['wcpo.com'] },
  { id: 'wlwt', name: 'WLWT Cincinnati', kind: 'outlet', group: 'hearst', domains: ['wlwt.com'] },
  { id: 'wesh', name: 'WESH 2 Orlando', kind: 'outlet', group: 'hearst', domains: ['wesh.com'] },
  { id: 'news3lv', name: 'News 3 (KSNV) Las Vegas', kind: 'outlet', domains: ['news3lv.com'] },
  { id: 'kptv', name: 'KPTV Portland', kind: 'outlet', group: 'gray', domains: ['kptv.com'] },
  { id: 'cleveland19', name: 'Cleveland 19 (WOIO)', kind: 'outlet', group: 'gray', domains: ['cleveland19.com'] },
  { id: 'azfamily', name: 'Arizona\'s Family (KTVK/KPHO)', kind: 'outlet', group: 'gray', domains: ['azfamily.com'] },
  { id: 'wtop', name: 'WTOP Washington', kind: 'outlet', domains: ['wtop.com'] },
  { id: 'wkyc', name: 'WKYC Cleveland', kind: 'outlet', group: 'tegna', domains: ['wkyc.com'] },
  { id: 'star-tribune', name: 'Star Tribune (Minneapolis)', kind: 'outlet', domains: ['startribune.com'] },
  { id: 'spectrum-news', name: 'Spectrum News', kind: 'outlet', domains: ['spectrumlocalnews.com', 'baynews9.com'] },
  { id: 'npr-stations', name: 'NPR member stations (KERA, WABE, WLRN, WUSF, TPR, OPB)', kind: 'outlet', domains: ['keranews.org', 'wabe.org', 'wlrn.org', 'wusf.org', 'tpr.org', 'opb.org'] },

  // Official team sites on their own domains (team sites on league domains count as the league).
  // A club counts with its league for independence: the league republishes club news.
  { id: 'buffalo-bills', name: 'Buffalo Bills', kind: 'team', group: 'nfl', domains: ['buffalobills.com'] },
  { id: 'bengals', name: 'Cincinnati Bengals', kind: 'team', group: 'nfl', domains: ['bengals.com'] },
  { id: 'jaguars', name: 'Jacksonville Jaguars', kind: 'team', group: 'nfl', domains: ['jaguars.com'] },
  { id: 'chiefs', name: 'Kansas City Chiefs', kind: 'team', group: 'nfl', domains: ['chiefs.com'] },
  { id: 'columbus-crew', name: 'Columbus Crew', kind: 'team', group: 'mls', domains: ['columbuscrew.com'] },
  { id: 'fc-dallas', name: 'FC Dallas', kind: 'team', group: 'mls', domains: ['fcdallas.com'] },
  { id: 'inter-miami', name: 'Inter Miami CF', kind: 'team', group: 'mls', domains: ['intermiamicf.com'] },
  { id: 'nycfc', name: 'New York City FC', kind: 'team', group: 'mls', domains: ['nycfc.com', 'newyorkcityfc.com'] },
  { id: 'red-bulls', name: 'New York Red Bulls', kind: 'team', group: 'mls', domains: ['newyorkredbulls.com'] },
  { id: 'st-louis-city', name: 'St. Louis CITY SC', kind: 'team', group: 'mls', domains: ['stlcitysc.com'] },
  { id: 'whitecaps', name: 'Vancouver Whitecaps FC', kind: 'team', group: 'mls', domains: ['whitecapsfc.com'] },
  { id: 'houston-dynamo', name: 'Houston Dynamo FC', kind: 'team', group: 'mls', domains: ['houstondynamofc.com'] },
  { id: 'cowboys', name: 'Dallas Cowboys', kind: 'team', group: 'nfl', domains: ['dallascowboys.com'] },
  { id: 'broncos', name: 'Denver Broncos', kind: 'team', group: 'nfl', domains: ['denverbroncos.com'] },
  { id: 'lions', name: 'Detroit Lions', kind: 'team', group: 'nfl', domains: ['detroitlions.com'] },
  { id: 'packers', name: 'Green Bay Packers', kind: 'team', group: 'nfl', domains: ['packers.com'] },
  { id: 'colts', name: 'Indianapolis Colts', kind: 'team', group: 'nfl', domains: ['colts.com'] },
  { id: 'raiders', name: 'Las Vegas Raiders', kind: 'team', group: 'nfl', domains: ['raiders.com'] },
  { id: 'dolphins', name: 'Miami Dolphins', kind: 'team', group: 'nfl', domains: ['miamidolphins.com'] },
  { id: 'vikings', name: 'Minnesota Vikings', kind: 'team', group: 'nfl', domains: ['vikings.com'] },
  { id: 'jets', name: 'New York Jets', kind: 'team', group: 'nfl', domains: ['newyorkjets.com'] },
  { id: 'eagles', name: 'Philadelphia Eagles', kind: 'team', group: 'nfl', domains: ['philadelphiaeagles.com'] },
  { id: '49ers', name: 'San Francisco 49ers', kind: 'team', group: 'nfl', domains: ['49ers.com'] },
  { id: 'buccaneers', name: 'Tampa Bay Buccaneers', kind: 'team', group: 'nfl', domains: ['buccaneers.com'] },
  { id: 'commanders', name: 'Washington Commanders', kind: 'team', group: 'nfl', domains: ['commanders.com'] },
  { id: 'minnesota-united', name: 'Minnesota United FC', kind: 'team', group: 'mls', domains: ['mnufc.com'] },
  { id: 'cf-montreal', name: 'CF Montréal', kind: 'team', group: 'mls', domains: ['cfmontreal.com'] },
  { id: 'real-salt-lake', name: 'Real Salt Lake', kind: 'team', group: 'mls', domains: ['rsl.com'] },
  { id: 'ravens', name: 'Baltimore Ravens', kind: 'team', group: 'nfl', domains: ['baltimoreravens.com'] },
  { id: 'seahawks', name: 'Seattle Seahawks', kind: 'team', group: 'nfl', domains: ['seahawks.com'] },
  { id: 'lafc', name: 'Los Angeles Football Club', kind: 'team', group: 'mls', domains: ['lafc.com'] },
  { id: 'philadelphia-union', name: 'Philadelphia Union', kind: 'team', group: 'mls', domains: ['philadelphiaunion.com'] },
  { id: 'timbers', name: 'Portland Timbers', kind: 'team', group: 'mls', domains: ['timbers.com'] },
  { id: 'orlando-city', name: 'Orlando City SC', kind: 'team', group: 'mls', domains: ['orlandocitysc.com'] },
  { id: 'sporting-kc', name: 'Sporting Kansas City', kind: 'team', group: 'mls', domains: ['sportingkc.com'] },

  // Official venue sites.
  { id: 'spectrum-center', name: 'Spectrum Center', kind: 'venue', domains: ['spectrumcentercharlotte.com'] },
  { id: 'ball-arena', name: 'Ball Arena', kind: 'venue', domains: ['ballarena.com'] },
  { id: 'golden-1-center', name: 'Golden 1 Center', kind: 'venue', domains: ['golden1center.com'] },
  { id: 'toyota-center', name: 'Toyota Center', kind: 'venue', domains: ['toyotacenter.com'] },
  { id: 'american-airlines-center', name: 'American Airlines Center', kind: 'venue', domains: ['americanairlinescenter.com'] },
  { id: 'state-farm-arena', name: 'State Farm Arena', kind: 'venue', domains: ['statefarmarena.com'] },
  { id: 'crypto-arena', name: 'Crypto.com Arena', kind: 'venue', domains: ['cryptoarena.com'] },
  { id: 'carefirst-arena', name: 'CareFirst Arena', kind: 'venue', domains: ['carefirstarena.com'] },
  { id: 'capital-one-arena', name: 'Capital One Arena', kind: 'venue', domains: ['capitalonearena.com'] },
  { id: 'etihad-park', name: 'Etihad Park', kind: 'venue', domains: ['etihadpark.com'] },
  { id: 'state-farm-stadium', name: 'State Farm Stadium', kind: 'venue', domains: ['statefarmstadium.com'] },
  { id: 'mercedes-benz-stadium', name: 'Mercedes-Benz Stadium', kind: 'venue', domains: ['mercedesbenzstadium.com'] },
  { id: 'allegiant-stadium', name: 'Allegiant Stadium', kind: 'venue', domains: ['allegiantstadium.com'] },
  { id: 'gillette-stadium', name: 'Gillette Stadium', kind: 'venue', domains: ['gillettestadium.com'] },
  { id: 'metlife-stadium', name: 'MetLife Stadium', kind: 'venue', domains: ['metlifestadium.com'] },
  { id: 'sofi-stadium', name: 'SoFi Stadium', kind: 'venue', domains: ['sofistadium.com'] },
];

export function hostOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.hostname.toLowerCase().replace(/^www\./, '') : null;
  } catch {
    return null;
  }
}

/** Sources in one group are not independent of each other. */
export function independenceGroup(publisher: Publisher): string {
  return publisher.group ?? publisher.id;
}

/** The publisher a URL belongs to, or null if it is not a reliable source. */
export function publisherOf(url: string, publishers: readonly Publisher[] = PUBLISHERS): Publisher | null {
  const host = hostOf(url);
  if (host === null) return null;
  const pathname = new URL(url).pathname.toLowerCase().replace(/\/{2,}/g, '/');
  for (const publisher of publishers) {
    const onDomain = publisher.domains.some((domain) => host === domain || (!publisher.exactHost && host.endsWith(`.${domain}`)));
    if (onDomain && !(publisher.excludePaths && publisher.excludePaths.test(pathname))) return publisher;
  }
  return null;
}

/**
 * Problems with the sources for one fact (or one record of facts).
 *   changed: the fact is disputed or changed recently, so it needs two independent publishers.
 */
export function sourceProblems(sources: readonly string[], opts: { changed: boolean }, publishers: readonly Publisher[] = PUBLISHERS): string[] {
  const problems: string[] = [];
  const groups = new Set<string>();
  for (const url of sources) {
    const publisher = publisherOf(url, publishers);
    if (publisher === null) problems.push(`${url} is not a reliable source (seo/sources.ts)`);
    else groups.add(independenceGroup(publisher));
  }
  if (groups.size === 0) problems.push('needs at least one reliable source');
  else if (opts.changed && groups.size < 2) problems.push('changed or disputed, so it needs two independent sources (different owners; a club counts with its league)');
  return problems;
}
