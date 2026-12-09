/**
 * The call to action: one component, switched by `cta` in seo/config.json. Everything a page shows
 * or loads for it comes from here: the form, the top-bar button and the script.
 *   waitlist  the waitlist form (posts to the app with this page's path as `source`)
 *   text      "Text Billett" (sms: link, QR code on desktop). Not built yet: every function here
 *             throws on it, and gate G6 keeps cta on "waitlist" until it is.
 */

import { html, raw, type SafeHtml } from '../lib/html.ts';
import { SITE } from '../site.ts';
import type { RenderContext } from './layout.ts';

/** The main call to action, in the page body. */
export function callToAction(ctx: RenderContext, label = 'Join the waitlist'): SafeHtml {
  if (ctx.policy.cta === 'waitlist') return waitlistForm(label);
  return notBuilt(ctx);
}

/** The top-bar button: jumps to the main call to action. */
export function navCallToAction(ctx: RenderContext): SafeHtml {
  if (ctx.policy.cta === 'waitlist') return raw('<a class="nav-cta" href="#join">Join the waitlist</a>');
  return notBuilt(ctx);
}

/** What the <head> loads for the call to action. */
export function ctaScripts(ctx: RenderContext): SafeHtml {
  if (ctx.policy.cta === 'waitlist') return raw('<script src="/assets/waitlist.js" defer></script>');
  return notBuilt(ctx);
}

function notBuilt(ctx: RenderContext): never {
  throw new Error(`The "${ctx.policy.cta}" call to action is not built yet. Keep cta on "waitlist" (gate G6).`);
}

/** The waitlist's own words, on every generated page; llms.txt repeats them. Plain text with no
 *  markup or characters to escape, so it goes into the page as written. */
export const WAITLIST_LINE = "Billett isn't open to everyone yet. Join the waitlist to save your spot.";

function waitlistForm(label: string): SafeHtml {
  return html`<form class="join" id="join" data-waitlist data-endpoint="${SITE.waitlistUrl}" novalidate>
<label class="join-label" for="join-phone">${label}<span class="visually-hidden">: your phone number</span></label>
<p class="join-status">${raw(WAITLIST_LINE)}</p>
<div class="pill"><input id="join-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="Your phone number" aria-describedby="join-note"><button class="send" type="submit" aria-label="Send my number" disabled><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg></button></div>
<p class="join-note" id="join-note" aria-live="polite"></p>
</form>`;
}
