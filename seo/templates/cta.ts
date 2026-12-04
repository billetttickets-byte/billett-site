/**
 * The call to action: one component, switched by `cta` in seo/config.json.
 *   waitlist  the waitlist form (posts to the app with this page's path as `source`)
 *   text      "Text Billett" (sms: link, QR code on desktop). Not built yet: it throws, and
 *             gate G6 keeps cta on "waitlist" until it is.
 */

import { html, type SafeHtml } from '../lib/html.ts';
import { SITE } from '../site.ts';
import type { RenderContext } from './layout.ts';

export function callToAction(ctx: RenderContext, label = 'Join the waitlist'): SafeHtml {
  if (ctx.policy.cta === 'waitlist') return waitlistForm(label);
  throw new Error(`The "${ctx.policy.cta}" call to action is not built yet. Keep cta on "waitlist" (gate G6).`);
}

function waitlistForm(label: string): SafeHtml {
  return html`<form class="join" id="join" data-waitlist data-endpoint="${SITE.waitlistUrl}" novalidate>
<label class="join-label" for="join-phone">${label}</label>
<div class="pill"><input id="join-phone" name="phone" type="tel" inputmode="tel" autocomplete="tel" placeholder="Your phone number"><button class="send" type="submit" aria-label="Join the waitlist" disabled><svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg></button></div>
<p class="join-note" aria-live="polite" hidden></p>
</form>`;
}
