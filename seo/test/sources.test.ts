import { describe, expect, it } from 'vitest';
import { publisherOf, sourceProblems } from '../sources.ts';

describe('the source standard', () => {
  it('accepts official league and team sites and major outlets, subdomains included', () => {
    expect(publisherOf('https://www.nba.com/rockets/news/x')?.id).toBe('nba');
    expect(publisherOf('https://comets.wnba.com/news/x')?.id).toBe('nba');
    expect(publisherOf('https://pr.nba.com/x')?.id).toBe('nba');
    expect(publisherOf('https://www.espn.com/wnba/story/_/id/1')?.id).toBe('espn');
    expect(publisherOf('https://www.si.com/mlb/biggest-mlb-stadiums-by-seating-capacity')?.id).toBe('si');
    expect(publisherOf('https://www.usatoday.com/story/sports/nfl/2026/09/01/x/1/')?.id).toBe('usa-today');
  });

  it('refuses fan sites, wikis, aggregators and look-alike domains', () => {
    expect(publisherOf('https://www.si.com/nfl/bengals/onsi/news/x')).toBeNull();
    expect(publisherOf('https://www.si.com/nba/timberwolves/minnesota-timberwolves-news/x')).toBeNull();
    expect(publisherOf('https://www.si.com/wnba/mercury/x')).toBeNull();
    // An On SI site's front page, and the same paths with odd case or doubled slashes.
    expect(publisherOf('https://www.si.com/nfl/49ers')).toBeNull();
    expect(publisherOf('https://www.si.com/nba/lakers/')).toBeNull();
    expect(publisherOf('https://www.si.com/NFL/chiefs/news/x')).toBeNull();
    expect(publisherOf('https://www.si.com//nfl/chiefs/news/x')).toBeNull();
    // USA Today's team "Wire" sites live on its subdomains; AP copy on ABC News is AP's.
    expect(publisherOf('https://ninerswire.usatoday.com/2026/01/01/x/')).toBeNull();
    expect(publisherOf('https://abcnews.go.com/Sports/wireStory/x-1')).toBeNull();
    expect(publisherOf('https://en.wikipedia.org/wiki/List_of_current_NFL_stadiums')).toBeNull();
    expect(publisherOf('https://sports.yahoo.com/x')).toBeNull();
    expect(publisherOf('https://notnba.com/x')).toBeNull();
    expect(publisherOf('https://nba.com.evil.example/x')).toBeNull();
    expect(publisherOf('http://www.nba.com/x')).toBeNull();
  });

  it('needs one reliable source, and two independent ones for a recent change', () => {
    expect(sourceProblems(['https://www.nba.com/warriors/'], { changed: false })).toEqual([]);
    expect(sourceProblems(['https://en.wikipedia.org/wiki/X'], { changed: false })).toEqual([
      'https://en.wikipedia.org/wiki/X is not a reliable source (seo/sources.ts)',
      'needs at least one reliable source',
    ]);
    const notIndependent = ['changed or disputed, so it needs two independent sources (different owners; a club counts with its league)'];
    // nba.com and wnba.com are one publisher, so not independent.
    expect(sourceProblems(['https://www.nba.com/x', 'https://www.wnba.com/y'], { changed: true })).toEqual(notIndependent);
    expect(sourceProblems(['https://www.wnba.com/y', 'https://www.espn.com/z'], { changed: true })).toEqual([]);
  });

  it('counts sites with one owner, and a club with its league, as one source', () => {
    const notIndependent = ['changed or disputed, so it needs two independent sources (different owners; a club counts with its league)'];
    // One story on two NBC sites.
    expect(sourceProblems(['https://www.nbcsportsbayarea.com/news/x/', 'https://www.nbcbayarea.com/news/x/'], { changed: true })).toEqual(notIndependent);
    expect(sourceProblems(['https://www.espn.com/a', 'https://abcnews.go.com/b'], { changed: true })).toEqual(notIndependent);
    expect(sourceProblems(['https://www.nfl.com/news/x', 'https://www.chiefs.com/news/x'], { changed: true })).toEqual(notIndependent);
    expect(sourceProblems(['https://www.mlssoccer.com/news/x', 'https://www.orlandocitysc.com/news/x'], { changed: true })).toEqual(notIndependent);
    expect(sourceProblems(['https://www.chiefs.com/news/x', 'https://www.espn.com/nfl/story/x'], { changed: true })).toEqual([]);
  });
});
