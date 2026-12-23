// axe-core (WCAG 2.1 A and AA) on a Playwright page. Returns one line per problem. Used by a11y.mjs and the browser E2E.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const AXE = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

export async function axeProblems(page) {
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; }' }); // measure end states
  await page.evaluate(AXE);
  return page.evaluate(async () => (await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] })).violations
    .flatMap((x) => x.nodes.map((n) => `${x.id} (${x.impact}) ${n.target.join(' ')} | ${n.html.slice(0, 110)} | ${(n.any[0]?.message ?? n.all[0]?.message ?? n.none[0]?.message ?? '').slice(0, 170)}`)));
}
