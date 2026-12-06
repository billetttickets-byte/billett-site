/** Facts about billett.app that every generated page uses. */
export const SITE = {
  origin: 'https://billett.app',
  name: 'Billett',
  tagline: 'Your ticket concierge, by text.',
  /** The app's waitlist endpoint (the same one the landing page posts to). It accepts billett.app pages only. */
  waitlistUrl: 'https://app.billett.app/waitlist',
} as const;

/**
 * Billett serves fans in the US only. Team hubs exist only for teams whose home venue is in a
 * served country. Canadian teams stay in seo/data, since their games at US venues still matter,
 * and get their hubs back when Billett serves Canada.
 */
export const SERVED_COUNTRIES: readonly string[] = ['US'];
/** How the pages name the served area. */
export const SERVED_AREA = 'the US';

/** The landing page and its files: copied into _site/ byte for byte, never generated. */
export const LANDING_FILES = ['index.html', 'CNAME', 'media', 'brand', 'terms', 'privacy', 'refunds'] as const;

/** The build's own static files, copied to /assets/ whenever any generated page is published. */
export const ASSET_FILES = ['site.css', 'waitlist.js'] as const;

export function canonicalUrl(pagePath: string): string {
  return `${SITE.origin}${pagePath}`;
}
