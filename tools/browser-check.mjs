#!/usr/bin/env node
/* Browser checks for every deck, at the three standard viewport sizes.
 *
 * For each deck (every talks/<dir>/index.html) plus the landing page:
 *   • 1280×720  — no JS/page errors, no failed local resources, no slide
 *                 auto-fitted below the readability threshold (data-fit-fail),
 *                 no raw overflow on unfitted slides, and no WCAG 2.2 A/AA
 *                 failure axe-core can prove on any slide, its footer or the
 *                 open contents dialog (tools/lib/a11y.mjs)
 *   • 844×390   — the persistent footer never covers slide content
 *   • 390×844   — reveal's scroll view stays off; the canvas fits horizontally;
 *                 no slide auto-fitted below the threshold under the narrow
 *                 (≤640px) chrome, whose tighter slide padding re-runs auto-fit
 *                 at a different scale than the desktop pass measures
 *
 * Every page opened at every size also fails on page errors and on any local
 * resource answering HTTP >= 400 (tools/lib/runtime.mjs watchPage).
 *
 * Then once, on the component catalogue: the motion switch — .no-draw must
 * zero --draw-run and reach every animated mark and every counting numeral;
 * the interaction journeys and the .barchart 2:1 geometry; and on the ZMO
 * starter, its contents rows and nav focus ring (tools/lib/interactions.mjs).
 * Reading editions of the selected published decks are checked too.
 * The landing page (1280×720 and 390×844) and the 404 page get the same axe
 * pass as the slides.
 *
 * Usage:
 *   node tools/browser-check.mjs [--root DIR] [--screenshots DIR] [--decks a,b] [--artifacts DIR]
 *
 * --root defaults to the repository root (checks the source tree); pass a
 * build directory (e.g. _site) to check the publication build instead.
 * --screenshots captures representative template slides at all three sizes
 * (used by the visual-regression job). Requires playwright (npm i playwright
 * or a global install) and a chromium (npx playwright install chromium).
 *
 * Exit status: 1 if any check failed, else 0.
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditDeck, axeFindings, checkContrastProbe } from './lib/a11y.mjs';
import { browserDiagnostics } from './lib/browser-diagnostics.mjs';
import { checkReaders } from './lib/reader-check.mjs';
import { checkBarchartGeometry, checkBrandChrome, checkInteractions } from './lib/interactions.mjs';
import {
  intArg,
  launchChromium,
  listDecks,
  listPosters,
  mapLimit,
  startStaticServer,
  valueArg,
  watchPage,
} from './lib/runtime.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const ROOT = resolve(valueArg(args, '--root', REPO));
const SHOT_DIR = valueArg(args, '--screenshots', null);
const ONLY = valueArg(args, '--decks', null)?.split(',');
const ONLY_POSTERS = valueArg(args, '--posters', null)?.split(',');
const diagnostics = browserDiagnostics(valueArg(args, '--artifacts', null));
const CONCURRENCY = intArg(args, '--concurrency', 2);
const EXECUTABLE_PATH = valueArg(args, '--executable-path', null);
const BROWSER_CHANNEL = valueArg(args, '--browser-channel', null);

const { chromium } = await import('playwright');

const staticSite = await startStaticServer(ROOT, { noStore: true });
const BASE = staticSite.base;

// Every deck in talks/ and poster in posters/ (published and underscore-prefixed alike).
const decks = ONLY_POSTERS && !ONLY ? [] : listDecks(ROOT, { includeDrafts: true, only: ONLY });
const posters = ONLY && !ONLY_POSTERS ? [] : listPosters(ROOT, { includeDrafts: true, only: ONLY_POSTERS });

const failures = [];
function fail(where, msg) { failures.push({ where, msg }); diagnostics.capture(where, msg); console.log(`FAIL  ${where}: ${msg}`); }
function ok(where, msg) { console.log(`ok    ${where}: ${msg}`); }

const browser = await launchChromium(chromium, {
  executablePath: EXECUTABLE_PATH,
  channel: BROWSER_CHANNEL,
});

async function newContext(options) {
  return diagnostics.attach(await browser.newContext(options));
}

// Every openPage() caller reports `errors` (via failErrors) before closing: a
// pass that drops them lets a missing local script, font or image through.
async function openPage(ctx, url) {
  const page = await ctx.newPage();
  const errors = await watchPage(page, BASE);
  await page.goto(url, { waitUntil: 'load', timeout: 30000 });
  await page.evaluate(() => document.fonts ? document.fonts.ready : null);
  await page.waitForTimeout(600);
  return { page, errors };
}
function failErrors(where, errors, scope = 'console') {
  for (const e of errors) fail(where, `${scope}: ${e}`);
}

const isDeckReady = () => typeof window.Reveal !== 'undefined' && Reveal.isReady && Reveal.isReady();

async function checkDeck(deck) {
  const url = `${BASE}/talks/${deck}/`;
  const where = `talks/${deck}`;

  // ---- 1280×720: errors, fit failures, raw overflow --------------------
  {
    const ctx = await newContext({ viewport: { width: 1280, height: 720 } });
    const { page, errors } = await openPage(ctx, url);
    await page.waitForFunction(isDeckReady, null, { timeout: 15000 }).catch(() => {});
    const report = await page.evaluate(async () => {
      const out = { fits: [], fitFails: [], overflows: [] };
      for (const leaf of window.DeckRuntime.leafSlides()) {
        const { h, v = 0 } = Reveal.getIndices(leaf);
        Reveal.slide(h, v);
        await window.DeckRuntime.settle();
        // walk fragments so fragment-revealed content is laid out too
        while (Reveal.nextFragment()) { /* step through */ }
        const all = [leaf];
        for (const s of all) {
          const label = `#${h + 1}.${v}`;
          if (s.hasAttribute('data-fit')) out.fits.push(`${label}×${s.getAttribute('data-fit')}`);
          if (s.hasAttribute('data-fit-fail')) out.fitFails.push(`${label} scale ${s.getAttribute('data-fit-fail')}`);
          if (!s.querySelector(':scope > .fit') &&
              (s.scrollHeight > s.clientHeight + 2 || s.scrollWidth > s.clientWidth + 2)) {
            out.overflows.push(`${label} (${s.scrollWidth}×${s.scrollHeight} in ${s.clientWidth}×${s.clientHeight})`);
          }
        }
      }
      return out;
    }).catch(e => ({ error: String(e) }));
    if (report.error) fail(where, `could not inspect slides: ${report.error}`);
    else {
      for (const f of report.fitFails) fail(where, `slide auto-fitted below threshold: ${f} (trim it or add data-fit-allow)`);
      for (const o of report.overflows) fail(where, `slide overflows the 1280×720 canvas: ${o}`);
      ok(where, `1280×720 — ${report.fits.length ? 'auto-fitted: ' + report.fits.join(', ') : 'no slide needed fitting'}`);
    }
    try {
      const findings = await auditDeck(page);
      for (const [slide, finding] of findings) fail(where, `a11y ${slide}: ${finding}`);
      if (!findings.length) ok(where, '1280×720 — no WCAG A/AA failures on any slide or the contents dialog');
    } catch (error) {
      fail(where, `could not run the accessibility check: ${error.message}`);
    }
    failErrors(where, errors);
    await ctx.close();
  }

  // ---- 844×390: footer must never cover slide content -------------------
  {
    const ctx = await newContext({ viewport: { width: 844, height: 390 }, hasTouch: true });
    const { page, errors } = await openPage(ctx, url);
    await page.waitForFunction(isDeckReady, null, { timeout: 15000 }).catch(() => {});
    const bad = await page.evaluate(async () => {
      const footer = document.querySelector('.deck-footer').getBoundingClientRect();
      const out = [];
      for (const leaf of window.DeckRuntime.leafSlides()) {
        const { h, v = 0 } = Reveal.getIndices(leaf);
        Reveal.slide(h, v);
        await window.DeckRuntime.settle();
        const r = Reveal.getCurrentSlide().getBoundingClientRect();
        if (r.bottom > footer.top + 1) out.push(`#${h + 1} (+${Math.round(r.bottom - footer.top)}px)`);
      }
      return out;
    }).catch(() => ['inspect error']);
    if (bad.length) fail(where, `844×390 — footer overlaps slides: ${bad.join(', ')}`);
    else ok(where, '844×390 — footer clear of all slides');
    failErrors(where, errors, '844×390');
    await ctx.close();
  }

  // ---- 390×844: fixed canvas, no scroll view, no horizontal clipping ----
  {
    const ctx = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const { page, errors } = await openPage(ctx, url);
    await page.waitForFunction(isDeckReady, null, { timeout: 15000 }).catch(() => {});
    // Auto-fit only measures once webfonts settle; wait so the walk below sees
    // real data-fit stamps instead of racing them.
    await page.evaluate(() => document.fonts.ready).catch(() => {});
    const r = await page.evaluate(async () => {
      const scroll = !!document.querySelector('.reveal.reveal-scroll');
      const rect = document.querySelector('.slides').getBoundingClientRect();
      // The ≤640px chrome tightens --slide-pad-x, so auto-fit lands at a
      // different scale here than the 1280×720 pass measures — walk the deck
      // so a narrow-only data-fit-fail surfaces in CI, not in someone's hand.
      const fitFails = [];
      for (const leaf of window.DeckRuntime.leafSlides()) {
        const { h, v = 0 } = Reveal.getIndices(leaf);
        Reveal.slide(h, v);
        await window.DeckRuntime.settle();
        for (const s of [leaf]) {
          if (s.hasAttribute('data-fit-fail')) fitFails.push(`#${h + 1} scale ${s.getAttribute('data-fit-fail')}`);
        }
      }
      return { scroll, left: rect.left, right: rect.right, vw: innerWidth, fitFails };
    }).catch(() => null);
    if (!r) fail(where, '390×844 — could not inspect');
    else {
      if (r.scroll) fail(where, '390×844 — reveal switched to scroll view');
      if (r.left < -1 || r.right > r.vw + 1) fail(where, `390×844 — canvas clipped horizontally (${Math.round(r.left)}..${Math.round(r.right)} in ${r.vw})`);
      for (const f of r.fitFails) fail(where, `390×844 — slide auto-fitted below threshold: ${f} (trim it or add data-fit-allow)`);
      if (!r.scroll && r.left >= -1 && r.right <= r.vw + 1 && !r.fitFails.length) ok(where, '390×844 — fixed canvas, no clipping, no fit failures');
    }
    failErrors(where, errors, '390×844');
    await ctx.close();
  }
}

async function checkPoster(slug) {
  const url = `${BASE}/posters/${slug}/`;
  const where = `posters/${slug}`;

  // ---- 1280×720: errors, physical sheet overflow, WCAG A/AA ----------------
  {
    const ctx = await newContext({ viewport: { width: 1280, height: 720 } });
    const { page, errors } = await openPage(ctx, url);
    await page.waitForFunction(() => Boolean(window.PosterRuntime?.ready), null, { timeout: 15000 }).catch(() => {});
    const metrics = await page.evaluate(async () => {
      if (!window.PosterRuntime) return { error: 'PosterRuntime missing' };
      await window.PosterRuntime.ready;
      return window.PosterRuntime.metrics();
    }).catch(e => ({ error: String(e) }));
    if (metrics.error) fail(where, `could not inspect poster: ${metrics.error}`);
    else if (metrics.overflow) {
      fail(where, `poster overflows ${metrics.size} sheet (sheet +${metrics.sheetOverflowX}×${metrics.sheetOverflowY}px, body +${metrics.bodyOverflowX}×${metrics.bodyOverflowY}px)`);
    } else {
      ok(where, `1280×720 — ${metrics.size} sheet fits cleanly (body fill ${metrics.fillPercent}%)`);
    }
    try {
      const findings = await axeFindings(page);
      for (const finding of findings) fail(where, `a11y 1280×720: ${finding}`);
      if (!findings.length) ok(where, '1280×720 — no WCAG A/AA failures');
    } catch (error) {
      fail(where, `could not run the accessibility check: ${error.message}`);
    }
    failErrors(where, errors, '1280×720');
    await ctx.close();
  }

  // ---- 390×844: viewer fits phone viewport without horizontal overflow -----
  {
    const ctx = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const { page, errors } = await openPage(ctx, url);
    await page.waitForFunction(() => Boolean(window.PosterRuntime?.ready), null, { timeout: 15000 }).catch(() => {});
    await page.evaluate(() => window.PosterRuntime?.ready).catch(() => {});
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth).catch(() => 999);
    if (overflow > 1) fail(where, `390×844 — page overflows horizontally by ${overflow}px`);
    else ok(where, '390×844 — fits phone viewport');
    failErrors(where, errors, '390×844');
    await ctx.close();
  }

  // ---- reading edition (for published posters) -----------------------------
  if (!slug.startsWith('_') && existsSync(join(ROOT, 'posters', slug, 'read.html'))) {
    const ctx = await newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const { page, errors } = await openPage(ctx, `${url}read.html`);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth).catch(() => 999);
    if (overflow > 1) fail(`${where}/read.html`, `390×844 — reader overflows horizontally by ${overflow}px`);
    else ok(`${where}/read.html`, '390×844 — reader fits phone viewport');
    try {
      const findings = await axeFindings(page);
      for (const finding of findings) fail(`${where}/read.html`, `a11y: ${finding}`);
      if (!findings.length) ok(`${where}/read.html`, 'no WCAG A/AA failures');
    } catch (error) {
      fail(`${where}/read.html`, `could not run the accessibility check: ${error.message}`);
    }
    failErrors(`${where}/read.html`, errors);
    await ctx.close();
  }
}

await mapLimit(decks, CONCURRENCY, checkDeck);
await mapLimit(posters, CONCURRENCY, checkPoster);
if (decks.length) await checkReaders({ browser, root: ROOT, base: BASE, fail, ok, diagnostics, only: ONLY });
if (decks.includes('_showcase')) {
  try { await checkInteractions(browser, BASE, diagnostics); }
  catch (error) { fail('interactions', error.stack || String(error)); }
  try { await checkBarchartGeometry(browser, BASE, diagnostics); }
  catch (error) { fail('barchart geometry', error.stack || String(error)); }
}
// The measured contrast behind every a11y pass above: prove it still bites.
try { await checkContrastProbe(browser); ok('contrast probe', 'undecided contrast is measured: a failing fixture fails, a passing one passes'); }
catch (error) { fail('contrast probe', error.stack || String(error)); }
// The ZMO skin's chrome, on its starter: with the interaction run, or alone.
if (decks.includes('_template-zmo') || (decks.includes('_showcase') && existsSync(join(ROOT, 'talks', '_template-zmo', 'index.html')))) {
  try { await checkBrandChrome(browser, BASE, diagnostics); }
  catch (error) { fail('brand chrome', error.stack || String(error)); }
}

// ---- landing page and 404 ---------------------------------------------------
{
  const ctx = await newContext({ viewport: { width: 1280, height: 720 } });
  const { page, errors } = await openPage(ctx, `${BASE}/`);
  const talks = await page.evaluate(() => document.querySelectorAll('li.talk').length);
  if (talks < 1) fail('index.html', 'landing page lists no talks');
  else ok('index.html', `landing page lists ${talks} talks`);
  failErrors('index.html', errors);
  await ctx.close();
}
for (const [path, width, height] of [['/', 1280, 720], ['/', 390, 844], ['/404.html', 1280, 720]]) {
  const where = path === '/' ? 'index.html' : path.slice(1);
  if (!existsSync(join(ROOT, path === '/' ? 'index.html' : path.slice(1)))) continue;
  const ctx = await newContext({ viewport: { width, height } });
  const { page, errors } = await openPage(ctx, `${BASE}${path}`);
  try {
    const findings = await axeFindings(page);
    for (const finding of findings) fail(where, `a11y ${width}×${height}: ${finding}`);
    if (!findings.length) ok(where, `${width}×${height} — no WCAG A/AA failures`);
  } catch (error) {
    fail(where, `could not run the accessibility check: ${error.message}`);
  }
  failErrors(where, errors, `${width}×${height}`);
  await ctx.close();
}

// ---- the one stiller: .no-draw has to reach every animated mark -----------
// The opt-out no deck applies is the opt-out nothing exercises. `--draw-run` is
// the single property print, `?print-pdf`, prefers-reduced-motion and .no-draw
// all throw, and the promise is that throwing it stills the whole signature.
// This measures the catalogue twice — switch off, then on — so a mark that
// stopped reading the switch shows up, and so does a theme that quietly lost
// its motion: a run that counts zero animated marks proves nothing and fails.
{
  const stillDeck = existsSync(join(ROOT, 'talks', '_showcase', 'index.html')) ? '_showcase' : '_template';
  const where = `talks/${stillDeck}`;
  const ctx = await newContext({
    viewport: { width: 1280, height: 720 },
    reducedMotion: 'no-preference',   // the switch under test must be the only one thrown
  });
  const { page, errors } = await openPage(ctx, `${BASE}/talks/${stillDeck}/`);
  await page.waitForFunction(isDeckReady, null, { timeout: 15000 }).catch(() => {});
  const report = await page.evaluate(() => {
    const ms = value => {
      const n = parseFloat(value);
      return isNaN(n) ? 0 : (/ms$/.test(String(value).trim()) ? n : n * 1000);
    };
    const label = (el, pseudo) => {
      const cls = el.getAttribute && el.getAttribute('class');
      return `${el.tagName.toLowerCase()}${cls ? '.' + cls.trim().split(/\s+/).join('.') : ''}${pseudo || ''}`;
    };
    // Every animated mark on a slide, including the ::before/::after the
    // signature actually draws its rules and plates with.
    const marksOn = slide => {
      const out = [];
      for (const el of [slide, ...slide.querySelectorAll('*')]) {
        for (const pseudo of [null, '::before', '::after']) {
          const cs = getComputedStyle(el, pseudo);
          if (!cs.animationName || cs.animationName === 'none') continue;
          out.push({
            what: label(el, pseudo),
            name: cs.animationName,
            longest: Math.max(...cs.animationDuration.split(',').map(ms)),
          });
        }
      }
      return out;
    };
    const walk = () => {
      const slides = [];
      const hs = Reveal.getHorizontalSlides();
      for (let h = 0; h < hs.length; h++) {
        Reveal.slide(h, 0);
        while (Reveal.nextFragment()) { /* fragment-revealed marks count too */ }
        const slide = Reveal.getCurrentSlide();
        slides.push({
          h: h + 1,
          drawRun: getComputedStyle(slide).getPropertyValue('--draw-run').trim(),
          marks: marksOn(slide),
          // deck.js reads the same property before starting a count, so the JS
          // half is measured here too: nothing may still be rolling.
          rolling: [...slide.querySelectorAll('[data-count]')]
            .filter(el => el._countRAF)
            .map(el => label(el, null)),
          counts: slide.querySelectorAll('[data-count]').length,
        });
      }
      return slides;
    };
    const moving = walk();
    document.querySelector('.reveal').classList.add('no-draw');
    const still = walk();
    return { moving, still };
  }).catch(error => ({ error: String(error) }));

  if (report.error) {
    fail(where, `could not measure the motion switch: ${report.error}`);
  } else {
    const count = slides => slides.reduce((n, s) => n + s.marks.length, 0);
    const running = slides => slides.flatMap(s => s.marks
      .filter(m => m.longest > 0).map(m => `#${s.h} ${m.what} (${m.name})`));
    const marks = count(report.moving);
    const drew = running(report.moving).length;
    const stillRunning = running(report.still);
    const notZeroed = report.still.filter(s => s.drawRun !== '0s').map(s => `#${s.h} (${s.drawRun})`);
    const rolling = report.still.flatMap(s => s.rolling.map(w => `#${s.h} ${w}`));
    const counters = report.moving.reduce((n, s) => n + s.counts, 0);

    if (!marks || !drew) {
      fail(where, `motion switch: found ${marks} animated mark(s), ${drew} of them running — ` +
                  'nothing to still, so this check would pass on a theme with no signature left');
    }
    if (!counters) fail(where, 'motion switch: no [data-count] numerals in the catalogue to still');
    for (const m of notZeroed) fail(where, `motion switch: .no-draw left --draw-run at ${m}`);
    for (const m of stillRunning) fail(where, `motion switch: .no-draw did not reach ${m}`);
    for (const m of rolling) fail(where, `motion switch: a count is still rolling under .no-draw — ${m}`);
    if (marks && drew && counters && !notZeroed.length && !stillRunning.length && !rolling.length) {
      ok(where, `motion switch — .no-draw stills all ${drew} animated mark(s) and ${counters} count(s)`);
    }
  }
  failErrors(where, errors, 'motion switch');
  await ctx.close();
}

// ---- representative screenshots (visual regression source) ----------------
// Capture the component catalogue: talks/_showcase where it exists, falling
// back to talks/_template for older trees (before the starter/catalogue split).
if (SHOT_DIR) {
  mkdirSync(SHOT_DIR, { recursive: true });
  const shotDeck = existsSync(join(ROOT, 'talks', '_showcase', 'index.html')) ? '_showcase' : '_template';
  const fallbackShots = [
    { name: 'cover', index: 0 },
    { name: 'index', index: 1 },
    { name: 'divider', index: 2 },
    { name: 'content', index: 3 },
    { name: 'data-viz', index: 19 },
    { name: 'closing', index: 23 },
  ];
  for (const [w, h] of [[1280, 720], [844, 390], [390, 844]]) {
    const ctx = await newContext({ viewport: { width: w, height: h } });
    const { page, errors } = await openPage(ctx, `${BASE}/talks/${shotDeck}/`);
    await page.waitForFunction(isDeckReady, null, { timeout: 15000 }).catch(() => {});
    const markedShots = await page.evaluate(() => Reveal.getHorizontalSlides()
      .map((slide, index) => ({ name: slide.dataset.visualTest, index }))
      .filter(shot => shot.name));
    const shots = markedShots.length ? markedShots : fallbackShots;
    for (const shot of shots) {
      const current = await page.evaluate(i => {
        Reveal.slide(i, 0);
        return Reveal.getIndices().h;
      }, shot.index);
      if (current !== shot.index) {
        fail('screenshots', `${shotDeck}: could not select visual-test slide ${shot.name} (#${shot.index + 1})`);
        continue;
      }
      await page.waitForTimeout(1800); // let transitions, rule-draw and count-ups settle
      await page.screenshot({ path: join(SHOT_DIR, `catalogue-${shot.name}-${w}x${h}.png`) });
    }
    failErrors('screenshots', errors, `${shotDeck} @ ${w}×${h}`);
    await ctx.close();
    console.log(`ok    screenshots: ${shotDeck} @ ${w}×${h} → ${SHOT_DIR}`);
  }
}

await browser.close();
await staticSite.close();
console.log(failures.length
  ? `\nbrowser-check: ${failures.length} failure(s)`
  : '\nbrowser-check: all checks passed');
process.exit(failures.length ? 1 : 0);
