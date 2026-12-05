/** "How Billett works": the landing page's three steps, shortened. Product facts only, no numbers. */

import { raw, type SafeHtml } from '../lib/html.ts';

export function howItWorks(): SafeHtml {
  return raw(`<section class="section" aria-labelledby="how-billett-works">
<h2 id="how-billett-works">How Billett works</h2>
<ol class="steps">
<li class="step card"><span class="step-num" aria-hidden="true" data-trace="ordinal">1</span><h3>Tell Billett what you love</h3><p>Your favorite teams, artists and more. Then connect your calendar and payment method.</p></li>
<li class="step card"><span class="step-num" aria-hidden="true" data-trace="ordinal">2</span><h3>Billett watches prices</h3><p>It tracks resale prices for the events you care about and texts you when a good deal lands on a night you're free.</p></li>
<li class="step card"><span class="step-num" aria-hidden="true" data-trace="ordinal">3</span><h3>Reply YES</h3><p>Billett shows you the exact seats and the all-in price. Reply YES and it books them; your tickets arrive by email.</p></li>
</ol>
</section>`);
}
