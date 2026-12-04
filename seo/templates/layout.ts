/** The page shell every generated page shares: head, top bar, breadcrumbs, footer. */

import type { PageType, Robots, SitePolicy } from '../gates.ts';
import { html, raw, type SafeHtml } from '../lib/html.ts';
import { canonicalUrl, SITE } from '../site.ts';

export interface Crumb {
  name: string;
  path: string;
}

export interface Page {
  type: PageType;
  /** Starts and ends with "/", e.g. "/teams/golden-state-warriors/". */
  path: string;
  /** The whole <title>. */
  title: string;
  description: string;
  robots: Robots;
  /** Ends with the page itself. Empty for none. */
  breadcrumbs: Crumb[];
  /** Everything inside <main>, after the breadcrumbs. */
  body: SafeHtml;
}

export interface RenderContext {
  policy: SitePolicy;
  /** For the footer's copyright line. */
  year: number;
  /** Links in the footer: the index pages this build publishes. */
  footerLinks: Crumb[];
}

// The landing page's tab icon, so every page matches it.
const ICON =
  "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><rect x='8' y='24' width='84' height='52' rx='8' fill='%230071e3'/><circle cx='8' cy='50' r='9' fill='%23ffffff'/><circle cx='92' cy='50' r='9' fill='%23ffffff'/></svg>";

export function renderPage(page: Page, ctx: RenderContext): string {
  const url = canonicalUrl(page.path);
  const doc = html`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${page.title}</title>
<meta name="description" content="${page.description}">
<meta name="robots" content="${page.robots}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE.name}">
<meta property="og:title" content="${page.title}">
<meta property="og:description" content="${page.description}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${SITE.origin}/brand/billett-logo-1024.png">
<link rel="icon" href="${ICON}">
<link rel="stylesheet" href="/assets/site.css">
<script src="/assets/waitlist.js" defer></script>
</head>
<body>
<header class="topbar"><div class="wrap"><a class="brand" href="/"><img class="brand-mark" src="/brand/billett-logo.svg" alt="" width="24" height="24">${SITE.name}</a>${navCta(ctx)}</div></header>
<main>
${breadcrumbs(page.breadcrumbs)}
${page.body}
</main>
<footer class="footer"><div class="wrap"><div class="footer-row"><span>© ${ctx.year} ${SITE.name}</span><nav aria-label="Site">${ctx.footerLinks.map((link) => html`<a href="${link.path}">${link.name}</a>`)}</nav><span>${SITE.tagline}</span></div></div></footer>
</body>
</html>
`;
  return doc.value;
}

function navCta(ctx: RenderContext): SafeHtml {
  // The text call to action is not built yet; callToAction() refuses it, so this never renders.
  return ctx.policy.cta === 'waitlist' ? raw('<a class="nav-cta" href="#join">Join the waitlist</a>') : raw('');
}

function breadcrumbs(crumbs: Crumb[]): SafeHtml {
  if (crumbs.length === 0) return raw('');
  const last = crumbs.length - 1;
  return html`<nav class="crumbs wrap" aria-label="Breadcrumb"><ol>${crumbs.map((crumb, i) =>
    i === last ? html`<li><span aria-current="page">${crumb.name}</span></li>` : html`<li><a href="${crumb.path}">${crumb.name}</a></li>`,
  )}</ol></nav>`;
}
