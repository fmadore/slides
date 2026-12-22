#!/usr/bin/env node
/* Browser checks for every deck, poster and reading edition.
 *
 * Each deck (every talks/<dir>/index.html) at the three standard sizes:
 *   • 1280×720  — no slide auto-fitted below the readability threshold
 *                 (data-fit-fail), no raw overflow on unfitted slides, no image
 *                 that decodes to nothing, and no WCAG 2.2 A/AA failure
 *                 axe-core can prove on any slide, its footer or the open
 *                 contents dialog (tools/lib/a11y.mjs)
 *   • 844×390   — the persistent footer never covers slide content
 *   • 390×844   — reveal's scroll view stays off; the canvas fits horizontally;
 *                 no slide auto-fitted below the threshold under the narrow
 *                 (≤640px) chrome, whose tighter slide padding re-runs auto-fit
 *                 at a different scale than the desktop pass measures
 * Each poster: sheet overflow, images and WCAG at 1280×720; the viewer at
 * 390×844. Each published talk and poster: its reading edition
 * (tools/lib/reader-check.mjs).
 *
 * Every page also fails on page errors and on any local resource answering
 * HTTP >= 400 (tools/lib/runtime.mjs watchPage). These passes run with reduced
 * motion, so no time goes into watching marks draw themselves.
 *
 * Then once: the motion switch on the component catalogue, with motion on —
 * marks must run and numerals roll to their authored value, and .no-draw and
 * reduced motion must each still all of them; the interaction journeys, on the
 * fixture deck in tools/fixtures/engine and the catalogue; the .barchart 2:1
 * geometry; the ZMO starter's contents rows and nav focus ring; the landing
 * page (every published page listed, WCAG at 1280×720 and 390×844) and the 404
 * page. A run restricted to decks without _showcase skips the journeys.
 *
 * Usage:
 *   node tools/browser-check.mjs [--root DIR] [--decks a,b] [--posters a,b]
 *                                [--concurrency N] [--artifacts DIR]
 *
 * --root defaults to the repository root (checks the source tree); pass a
 * build directory (e.g. _site) to check the publication build instead. Naming
 * only decks skips posters and the other way round. --concurrency is how many
 * checks run at once (default: one per CPU, 2 to 6). Requires `npm ci` and a
 * chromium (npx playwright install chromium).
 *
 * Exit status: 1 if any check failed, else 0.
 */
import { existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { auditDeck, axeFindings, checkContrastProbe } from './lib/a11y.mjs';
import { checkArgs, intArg, selection, valueArg } from './lib/args.mjs';
import { browserDiagnostics } from './lib/browser-diagnostics.mjs';
import * as interactions from './lib/interactions.mjs';
import { landingProblems, landingRows, publishedSlugs } from './lib/landing.mjs';
import { checkMotionSwitch } from './lib/motion-check.mjs';
import { brokenImages, openDeck, openPoster } from './lib/pages.mjs';
import { checkReader } from './lib/reader-check.mjs';
import * as regressions from './lib/runtime-regressions.mjs';
import {
  defaultConcurrency, launchChromium, listDecks, listPosters, runInOrder, startStaticServer, watchPage,
} from './lib/runtime.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = checkArgs(process.argv.slice(2), {
  valued: ['--root', '--decks', '--posters', '--concurrency', '--artifacts', '--executable-path', '--browser-channel'],
});
const ROOT = resolve(valueArg(args, '--root', REPO));
const selected = selection(args);
const CONCURRENCY = intArg(args, '--concurrency', defaultConcurrency());
const diagnostics = browserDiagnostics(valueArg(args, '--artifacts', null));

// Every deck in talks/ and poster in posters/ (published and underscore-prefixed alike).
const decks = listDecks(ROOT, { only: selected.decks });
const posters = listPosters(ROOT, { only: selected.posters });

const { chromium } = await import('playwright');
const staticSite = await startStaticServer(ROOT, { noStore: true });
const BASE = staticSite.base;
const browser = await launchChromium(chromium, {
  executablePath: valueArg(args, '--executable-path', null),
  channel: valueArg(args, '--browser-channel', null),
});

let failures = 0;
const jobs = [];
/** Queue one check. It gets its own diagnostics and log; whatever it throws is
 *  one failure of its own, captured before its pages close. */
function job(name, run) {
  jobs.push({ name, async run(log) {
    const scope = diagnostics.scope();
    const contexts = [];
    const check = {
      diagnostics: scope,
      fail(where, msg) { failures += 1; scope.capture(where, msg); log.log(`FAIL  ${where}: ${msg}`); },
      ok(where, msg) { log.log(`ok    ${where}: ${msg}`); },
      /** A page of its own, still by default; its errors are reported when the check ends. */
      async page(options) {
        const context = await scope.attach(await browser.newContext({ reducedMotion: 'reduce', ...options }));
        const page = await context.newPage();
        page.setDefaultTimeout(30000);
        contexts.push({ context, errors: await watchPage(page, BASE), size: `${options.viewport.width}×${options.viewport.height}` });
        return page;
      },
      async axe(page, where, size) {
        const findings = await axeFindings(page);
        for (const finding of findings) check.fail(where, `a11y ${size}: ${finding}`);
        if (!findings.length) check.ok(where, `${size} — no WCAG A/AA failures`);
      },
    };
    try {
      await run(check);
    } catch (error) {
      check.fail(name, error.stack || String(error));
    } finally {
      for (const { context, errors, size } of contexts) {
        for (const error of errors) check.fail(name, `${size}: ${error}`);
        await context.close();
      }
    }
  } });
}

/** In the page: show a leaf slide as it finally stands, and measure it. */
async function visitSlide({ index, images }) {
  const leaf = window.DeckRuntime.leafSlides()[index];
  const { h, v = 0 } = Reveal.getIndices(leaf);
  Reveal.slide(h, v);
  await window.DeckRuntime.settle();
  while (Reveal.nextFragment()) { /* fragment-revealed content is laid out too */ }
  const broken = [];
  for (const image of images ? leaf.querySelectorAll('img[src]') : []) {
    // A damaged file answers 200 and logs nothing; only decoding tells.
    await Promise.race([image.decode().catch(() => {}), new Promise(done => setTimeout(done, 5000))]);
    if (image.complete && image.naturalWidth === 0) broken.push(image.getAttribute('src'));
  }
  const overflows = !leaf.querySelector(':scope > .fit') &&
    (leaf.scrollHeight > leaf.clientHeight + 2 || leaf.scrollWidth > leaf.clientWidth + 2);
  return {
    label: `#${h + 1}.${v}`,
    fit: leaf.getAttribute('data-fit'),
    fitFail: leaf.getAttribute('data-fit-fail'),
    overflow: overflows ? `${leaf.scrollWidth}×${leaf.scrollHeight} in ${leaf.clientWidth}×${leaf.clientHeight}` : null,
    footerOverlap: Math.round(leaf.getBoundingClientRect().bottom - document.querySelector('.deck-footer').getBoundingClientRect().top),
    broken,
  };
}
async function visitAll(page) {
  const count = await page.evaluate(() => window.DeckRuntime.leafSlides().length);
  const slides = [];
  for (let index = 0; index < count; index++) slides.push(await page.evaluate(visitSlide, { index, images: false }));
  return slides;
}
const TRIM = '(trim it or add data-fit-allow)';

function deckJobs(deck) {
  const where = `talks/${deck}`;
  const path = `talks/${deck}`;

  job(where, async check => {
    const page = await check.page({ viewport: { width: 1280, height: 720 } });
    await openDeck(page, BASE, path);
    const slides = [];
    const findings = await auditDeck(page, async index => {
      const slide = await page.evaluate(visitSlide, { index, images: true });
      slides.push(slide);
      return slide.label;
    });
    for (const slide of slides) {
      if (slide.fitFail !== null) check.fail(where, `slide auto-fitted below threshold: ${slide.label} scale ${slide.fitFail} ${TRIM}`);
      if (slide.overflow) check.fail(where, `slide overflows the 1280×720 canvas: ${slide.label} (${slide.overflow})`);
      for (const image of slide.broken) check.fail(where, `image shows nothing: ${slide.label} ${image}`);
    }
    const fits = slides.filter(slide => slide.fit !== null).map(slide => `${slide.label}×${slide.fit}`);
    check.ok(where, `1280×720 — ${fits.length ? 'auto-fitted: ' + fits.join(', ') : 'no slide needed fitting'}`);
    for (const [slide, finding] of findings) check.fail(where, `a11y ${slide}: ${finding}`);
    if (!findings.length) check.ok(where, '1280×720 — no WCAG A/AA failures on any slide or the contents dialog');
  });

  job(where, async check => {
    const page = await check.page({ viewport: { width: 844, height: 390 }, hasTouch: true });
    await openDeck(page, BASE, path);
    const covered = (await visitAll(page)).filter(slide => slide.footerOverlap > 1);
    if (covered.length) check.fail(where, `844×390 — footer overlaps slides: ${covered.map(slide => `${slide.label} (+${slide.footerOverlap}px)`).join(', ')}`);
    else check.ok(where, '844×390 — footer clear of all slides');
  });

  job(where, async check => {
    const page = await check.page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await openDeck(page, BASE, path);
    // The ≤640px chrome tightens --slide-pad-x, so auto-fit lands at a
    // different scale here than the 1280×720 pass measures — walk the deck so a
    // narrow-only data-fit-fail surfaces in CI, not in someone's hand.
    const tight = (await visitAll(page)).filter(slide => slide.fitFail !== null);
    const canvas = await page.evaluate(() => {
      const { left, right } = document.querySelector('.slides').getBoundingClientRect();
      return { left, right, width: innerWidth, scroll: !!document.querySelector('.reveal.reveal-scroll') };
    });
    const clipped = canvas.left < -1 || canvas.right > canvas.width + 1;
    if (canvas.scroll) check.fail(where, '390×844 — reveal switched to scroll view');
    if (clipped) check.fail(where, `390×844 — canvas clipped horizontally (${Math.round(canvas.left)}..${Math.round(canvas.right)} in ${canvas.width})`);
    for (const slide of tight) check.fail(where, `390×844 — slide auto-fitted below threshold: ${slide.label} scale ${slide.fitFail} ${TRIM}`);
    if (!canvas.scroll && !clipped && !tight.length) check.ok(where, '390×844 — fixed canvas, no clipping, no fit failures');
  });
}

function posterJobs(slug) {
  const where = `posters/${slug}`;
  job(where, async check => {
    const page = await check.page({ viewport: { width: 1280, height: 720 } });
    await openPoster(page, BASE, where);
    const metrics = await page.evaluate(() => window.PosterRuntime.metrics());
    if (metrics.overflow) {
      check.fail(where, `poster overflows ${metrics.size} sheet (sheet +${metrics.sheetOverflowX}×${metrics.sheetOverflowY}px, body +${metrics.bodyOverflowX}×${metrics.bodyOverflowY}px)`);
    } else check.ok(where, `1280×720 — ${metrics.size} sheet fits cleanly (body fill ${metrics.fillPercent}%)`);
    for (const image of await brokenImages(page)) check.fail(where, `image shows nothing: ${image}`);
    await check.axe(page, where, '1280×720');
  });
  job(where, async check => {
    const page = await check.page({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    await openPoster(page, BASE, where);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    if (overflow > 1) check.fail(where, `390×844 — page overflows horizontally by ${overflow}px`);
    else check.ok(where, '390×844 — fits phone viewport');
  });
}

decks.forEach(deckJobs);
posters.forEach(posterJobs);
for (const [collection, slugs] of [['talks', decks], ['posters', posters]]) {
  for (const slug of slugs.filter(slug => !slug.startsWith('_'))) {
    job(`${collection}/${slug}/read.html`, check => checkReader({ browser, root: ROOT, base: BASE, path: `${collection}/${slug}`, ...check }));
  }
}

/** Checks that throw on failure and return what they proved. */
const journey = (name, run) => job(name, async check => check.ok(name, await run(browser, BASE, check.diagnostics)));
if (decks.includes('_showcase')) {
  journey('interactions', interactions.checkInteractions);
  journey('landing filters', interactions.checkLandingFilters);
  journey('slide search', interactions.checkSlideSearch);
  journey('frame handshake and scroll panel', interactions.checkFrameHandshake);
  journey('barchart geometry', interactions.checkBarchartGeometry);
  journey('layout and touch regressions', regressions.checkRuntimeRegressions);
  journey('live frames', regressions.checkLiveFrames);
  journey('numbering, remote keys, washes', regressions.checkNumberingAndRemote);
  journey('print fit', regressions.checkPrintFitRemeasure);
}
// The measured contrast behind every a11y pass above: prove it still bites.
journey('contrast probe', checkContrastProbe);
// The ZMO skin's chrome, on its starter: with the interaction run, or alone.
if (decks.includes('_template-zmo') || (decks.includes('_showcase') && existsSync(join(ROOT, 'talks', '_template-zmo', 'index.html')))) {
  journey('brand chrome', interactions.checkBrandChrome);
}
// Motion on: the only pass that watches the signature draw itself.
const catalogue = ['_showcase', '_template'].find(deck => existsSync(join(ROOT, 'talks', deck, 'index.html')));
if (catalogue) journey(`talks/${catalogue}: motion switch`, (...common) => checkMotionSwitch(...common, catalogue));

job('index.html', async check => {
  const page = await check.page({ viewport: { width: 1280, height: 720 } });
  await page.goto(`${BASE}/`, { waitUntil: 'load' });
  const published = { talks: publishedSlugs(ROOT, 'talks'), posters: publishedSlugs(ROOT, 'posters') };
  const problems = landingProblems(await landingRows(page), published);
  for (const problem of problems) check.fail('index.html', problem);
  if (!problems.length) check.ok('index.html', `landing page lists all ${published.talks.length} talks and ${published.posters.length} poster(s)`);
});
for (const [path, width, height] of [['index.html', 1280, 720], ['index.html', 390, 844], ['404.html', 1280, 720]]) {
  if (!existsSync(join(ROOT, path))) continue;
  job(path, async check => {
    const page = await check.page({ viewport: { width, height } });
    await page.goto(`${BASE}/${path === 'index.html' ? '' : path}`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    await check.axe(page, path, `${width}×${height}`);
  });
}

await runInOrder(jobs, CONCURRENCY);
await browser.close();
await staticSite.close();
console.log(failures ? `\nbrowser-check: ${failures} failure(s)` : '\nbrowser-check: all checks passed');
process.exit(failures ? 1 : 0);
