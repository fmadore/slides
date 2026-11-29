/* Automated WCAG checks (axe-core) for tools/browser-check.mjs.
 *
 * WCAG 2.2 AA is the binding bar for the published site (PRODUCT.md). axe
 * reads what a browser can prove from the rendered page — contrast against
 * the ground actually painted, names and roles, keyboard reach into scroll
 * regions, links told apart by more than colour. It cannot judge whether alt
 * text is apt, whether a reading order makes sense, or whether a slide reads
 * from the back of a hall; those stay with review.
 *
 * Each check measures a settled page: slide transitions, fragment fades and
 * colour cross-fades are awaited first, because axe measuring a link halfway
 * through its fade reports a contrast the room never sees.
 *
 * axe leaves a contrast check `incomplete` when it cannot see the ground: text
 * over a background image or gradient (ZMO's SVG grounds, photo bleeds, the
 * gradient fields). Those are not dropped (#28): measureContrast() reads each
 * glyph against the pixels actually behind it, and checkContrastProbe() keeps
 * that measurement honest with one known-bad and one known-good fixture.
 */
import { createRequire } from 'node:module';
import { PNG } from 'pngjs';

const require = createRequire(import.meta.url);

export const AXE_SOURCE = require.resolve('axe-core/axe.min.js');
export const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

/* Decoration that WCAG 1.4.3 exempts as incidental text, which axe cannot
   tell from copy: the ghosted folio is a 224px numeral at about 6% ink,
   aria-hidden, drawn as a pressroom plate behind a field. */
export const DECORATIVE = ['.folio-ghost'];

export async function injectAxe(page) {
  if (!(await page.evaluate(() => typeof window.axe !== 'undefined'))) {
    await page.addScriptTag({ path: AXE_SOURCE });
  }
}

/** Wait until every finite animation and transition on the page has run. */
export async function settleAnimations(page) {
  await page.evaluate(async () => {
    const finite = document.getAnimations().filter(animation => {
      const timing = animation.effect && animation.effect.getComputedTiming();
      return timing && Number.isFinite(timing.endTime);
    });
    await Promise.all(finite.map(animation => animation.finished.catch(() => {})));
  });
}

/** Run axe over `include` (selectors; the whole document when omitted) and
 *  return one line per failing node: axe's violations, plus every contrast
 *  check axe could not decide (#28) measured against the painted pixels. */
export async function axeFindings(page, include = null) {
  await injectAxe(page);
  await settleAnimations(page);
  const { violations, review } = await page.evaluate(async ({ include, exclude, tags, measured }) => {
    const context = include ? { include: include.map(s => [s]), exclude: exclude.map(s => [s]) }
                            : { exclude: exclude.map(s => [s]) };
    const result = await window.axe.run(context, {
      runOnly: { type: 'tag', values: tags },
      iframes: false,            // live frames are other sites; their a11y is not this deck's
      resultTypes: ['violations', 'incomplete'],
    });
    const violations = result.violations.flatMap(violation => violation.nodes.map(node => {
      const why = (node.any[0] || node.all[0] || node.none[0] || {}).message || violation.help;
      return `${violation.id} (${violation.impact}): ${node.target.join(' ')} — ${why}`;
    }));
    const review = result.incomplete.filter(item => item.id === 'color-contrast').flatMap(item => item.nodes)
      .map(node => ({ target: node.target, data: (node.any[0] || {}).data || {} }))
      .filter(node => measured.includes(node.data.messageKey) && node.target.length === 1)
      .map(node => ({ target: node.target[0], reason: node.data.messageKey,
        expected: parseFloat(node.data.expectedContrastRatio) || 4.5 }));
    return { violations, review };
  }, { include, exclude: DECORATIVE, tags: WCAG_TAGS, measured: MEASURED });
  return violations.concat(await measureContrast(page, review));
}

/* The reasons axe gives up on a contrast check that a screenshot can settle:
   text over a background image or gradient (ZMO's SVG grounds, photo bleeds,
   the gradient fields), or beside generated content it cannot see through.
   Everything else axe leaves incomplete (text hidden behind another element,
   one-glyph strings, icon ligatures) stays with review. */
export const MEASURED = ['bgImage', 'bgGradient', 'pseudoContent'];

/* Of the glyph pixels of a text, the share that may fall below the ratio
   before it fails: a small allowance for edge pixels where a glyph meets a
   change in the ground. Text set over a busy patch of a photograph still fails. */
export const CONTRAST_TOLERANCE = 0.05;

function luminance(r, g, b) {
  const lin = c => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

async function screenshot(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  return PNG.sync.read(await page.screenshot({ animations: 'disabled', caret: 'hide', scale: 'css' }));
}

/** Photograph the page with the undecided texts painted and again with them
 *  made transparent. The pixels that change are the glyphs (and their
 *  underlines); the second shot holds the ground each one actually stands on.
 *  Decoration inside the text's box that is not text (a numbered badge, a
 *  rule, an icon) does not change, so it is never mistaken for the ground. */
export async function measureContrast(page, review) {
  if (!review.length) return [];
  const boxes = await page.evaluate(review => review.map(({ target }, index) => {
    const element = document.querySelector(target);
    if (!element) return null;
    // The text's own colour, with its alpha and every ancestor's opacity
    // folded in: axe leaves fgColor empty when it gives up on the ground.
    const rgba = /rgba?\(([^)]+)\)/.exec(getComputedStyle(element).color);
    if (!rgba) return null;
    const [r, g, b, a = 1] = rgba[1].split(/[\s,\/]+/).filter(Boolean).map(Number);
    let alpha = a;
    for (let el = element; el; el = el.parentElement) alpha *= parseFloat(getComputedStyle(el).opacity);
    element.setAttribute('data-axe-probe', String(index));
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    const right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    return right - left >= 2 && bottom - top >= 2 ? { left, top, right, bottom, fg: [r, g, b, alpha] } : null;
  }), review);
  let painted, ground;
  try {
    // Generated content (a numbered badge, an icon glyph) is not the text axe
    // asked about and cannot be measured as such: keep it out of both shots.
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.id = 'axe-contrast-pseudo';
      style.textContent = ':is([data-axe-probe], [data-axe-probe] *)::before, :is([data-axe-probe], [data-axe-probe] *)::after ' +
        '{ color: transparent !important; -webkit-text-fill-color: transparent !important; text-shadow: none !important; transition: none !important; }';
      document.head.append(style);
    });
    painted = await screenshot(page);
    await page.evaluate(() => {
      const style = document.createElement('style');
      style.id = 'axe-contrast-probe';
      style.textContent = '[data-axe-probe], [data-axe-probe] * { color: transparent !important; ' +
        '-webkit-text-fill-color: transparent !important; text-shadow: none !important; ' +
        'text-decoration-color: transparent !important; caret-color: transparent !important; transition: none !important; }';
      document.head.append(style);
    });
    ground = await screenshot(page);
  } finally {
    await page.evaluate(() => {
      document.getElementById('axe-contrast-probe')?.remove();
      document.getElementById('axe-contrast-pseudo')?.remove();
      document.querySelectorAll('[data-axe-probe]').forEach(element => element.removeAttribute('data-axe-probe'));
    });
  }
  const findings = [];
  review.forEach((node, i) => {
    const box = boxes[i];
    if (!box) return;
    const [fr, fg, fb, fa] = box.fg;
    if (fa <= 0) return;   // transparent text paints nothing to read
    const ratios = [];
    for (let y = Math.floor(box.top); y < Math.min(ground.height, Math.ceil(box.bottom)); y++) {
      for (let x = Math.floor(box.left); x < Math.min(ground.width, Math.ceil(box.right)); x++) {
        const o = (y * ground.width + x) * 4;
        const br = ground.data[o], bg = ground.data[o + 1], bb = ground.data[o + 2];
        // Only where the text itself painted something.
        if (Math.abs(painted.data[o] - br) + Math.abs(painted.data[o + 1] - bg) + Math.abs(painted.data[o + 2] - bb) < 24) continue;
        const lb = luminance(br, bg, bb);
        const lf = luminance(fr * fa + br * (1 - fa), fg * fa + bg * (1 - fa), fb * fa + bb * (1 - fa));
        ratios.push((Math.max(lf, lb) + 0.05) / (Math.min(lf, lb) + 0.05));
      }
    }
    if (ratios.length < 8) return;   // nothing measurable painted inside the viewport
    ratios.sort((a, b) => a - b);
    const worst = ratios[Math.floor(ratios.length * CONTRAST_TOLERANCE)];
    if (worst + 0.005 < node.expected) {
      const colour = `rgb(${fr}, ${fg}, ${fb}${fa < 1 ? ` / ${fa.toFixed(2)}` : ''})`;
      const ground = node.reason === 'bgGradient' ? 'gradient' : node.reason === 'bgImage' ? 'background image' : 'background';
      findings.push(`color-contrast (measured): ${node.target} — ${colour} text reaches ${worst.toFixed(2)}:1 ` +
        `over its painted ${ground} (needs ${node.expected}:1 under ${Math.round((1 - CONTRAST_TOLERANCE) * 100)}% of its glyphs)`);
    }
  });
  return findings;
}

/** Every leaf slide of a deck, fragments shown, with the footer over it; then
 *  the contents dialog, open. Returns [label, finding] pairs. */
export async function auditDeck(page) {
  const findings = [];
  const count = await page.evaluate(() => window.DeckRuntime.leafSlides().length);
  for (let i = 0; i < count; i++) {
    const label = await page.evaluate(async index => {
      const leaf = window.DeckRuntime.leafSlides()[index];
      const { h, v = 0 } = Reveal.getIndices(leaf);
      Reveal.slide(h, v);
      await window.DeckRuntime.settle();
      while (Reveal.nextFragment()) { /* the slide as it finally stands */ }
      return `#${h + 1}.${v}`;
    }, i);
    for (const finding of await axeFindings(page, ['.reveal .slides section.present', '.deck-footer'])) {
      findings.push([label, finding]);
    }
  }
  if (await page.locator('.toc-overlay').count()) {
    await page.evaluate(() => document.querySelector('.toc-btn').click());
    for (const finding of await axeFindings(page, ['.toc-overlay'])) findings.push(['contents', finding]);
    await page.keyboard.press('Escape');
  }
  return findings;
}

/** The measured contrast check must still catch text it should and pass text
 *  it should: a pale grey over a mid-grey gradient fails, white over a dark
 *  one passes, and a numbered badge inside a passing label stays out of it. */
export async function checkContrastProbe(browser) {
  const ctx = await browser.newContext({ viewport: { width: 800, height: 400 } });
  try {
    const page = await ctx.newPage();
    await page.setContent(`<!doctype html><html lang="en"><title>Contrast probe</title><main>
      <p id="bad" style="background:linear-gradient(90deg,#777,#888);color:#999;padding:20px;font:16px sans-serif">Pale text over a mid-grey gradient</p>
      <p id="good" style="background:linear-gradient(90deg,#000,#222);color:#fff;padding:20px;font:16px sans-serif">White text over a dark gradient</p>
      <style>#badge::before{content:"1";display:inline-block;width:40px;background:#cf7239;color:#fff;margin-right:12px}</style>
      <p id="badge" style="background:linear-gradient(#fff,#fff);color:#8a4a20;padding:20px;font:700 24px sans-serif">Labelled row</p>
    </main></html>`);
    const findings = await axeFindings(page);
    const flagged = id => findings.some(finding => finding.includes(`#${id} `));
    if (!flagged('bad')) throw new Error(`measured contrast missed pale text over a gradient: ${JSON.stringify(findings)}`);
    if (flagged('good')) throw new Error(`measured contrast failed white text over a dark gradient: ${JSON.stringify(findings)}`);
    if (flagged('badge')) throw new Error(`measured contrast read a generated badge as the ground: ${JSON.stringify(findings)}`);
  } finally {
    await ctx.close();
  }
}
