/**
 * Structured data (schema.org JSON-LD) for a generated page: one @graph naming Billett (the
 * Organization and the WebSite), the page itself, its breadcrumb trail and, on a page about one
 * thing, that thing. Facts only from seo/data and seo/site.ts: no prices, offers, ratings or
 * numbers, and nothing the page does not show.
 */

import { canonicalUrl, SITE } from '../site.ts';
import type { Crumb } from './layout.ts';

type Json = Record<string, unknown>;

export const ORGANIZATION_ID = `${SITE.origin}/#organization`;
export const WEBSITE_ID = `${SITE.origin}/#website`;

/** The landing page's app icon, as a picture search engines can show for Billett. */
export const LOGO_URL = `${SITE.origin}/brand/billett-logo-512.png`;

export interface PageSchema {
  path: string;
  title: string;
  description: string;
  breadcrumbs: Crumb[];
  /** "CollectionPage" for an index of other pages; "WebPage" otherwise. */
  kind: 'WebPage' | 'CollectionPage';
  /** What the page is about (a team, an artist), if one thing. */
  about?: Json;
}

export function pageSchema(page: PageSchema): Json {
  const url = canonicalUrl(page.path);
  // A crumb that is a section of another page ("/teams/#nba") is not a page of its own.
  const trail = page.breadcrumbs.filter((crumb) => !crumb.path.includes('#'));
  const breadcrumbId = `${url}#breadcrumb`;
  const webPage: Json = {
    '@type': page.kind,
    '@id': `${url}#webpage`,
    url,
    name: page.title,
    description: page.description,
    inLanguage: 'en',
    isPartOf: { '@id': WEBSITE_ID },
    publisher: { '@id': ORGANIZATION_ID },
    ...(trail.length > 1 ? { breadcrumb: { '@id': breadcrumbId } } : {}),
    ...(page.about ? { about: page.about } : {}),
  };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': ORGANIZATION_ID,
        name: SITE.name,
        url: `${SITE.origin}/`,
        logo: LOGO_URL,
        description: SITE.tagline,
      },
      {
        '@type': 'WebSite',
        '@id': WEBSITE_ID,
        name: SITE.name,
        url: `${SITE.origin}/`,
        inLanguage: 'en',
        publisher: { '@id': ORGANIZATION_ID },
      },
      webPage,
      ...(trail.length > 1
        ? [{
          '@type': 'BreadcrumbList',
          '@id': breadcrumbId,
          itemListElement: trail.map((crumb, i) => ({ '@type': 'ListItem', position: i + 1, name: crumb.name, item: canonicalUrl(crumb.path) })),
        }]
        : []),
    ],
  };
}
