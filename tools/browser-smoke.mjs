#!/usr/bin/env node
/** Fast browser coverage for the actual publication, without draft fixtures.
 * --root SITE --publication [--exports] [--browser chromium|firefox|webkit]
 * --decks slug,... and --posters slug,... limit the run (naming only one kind
 * skips the other); --artifacts DIR retains failure evidence. --exports also
 * opens every download: page counts, sheet sizes and social cards.
 */
import assert from 'node:assert/strict';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgs, selection, valueArg } from './lib/args.mjs';
import { browserDiagnostics } from './lib/browser-diagnostics.mjs';
import { deckPdfProblems, posterDownloadProblems, socialCardProblems } from './lib/downloads.mjs';
import { hermeticContext, openDeck, openPoster } from './lib/pages.mjs';
import { isCancelledRequest, launchChromium, listDecks, listPosters, startStaticServer } from './lib/runtime.mjs';

const args = checkArgs(process.argv.slice(2), {
  valued: ['--root', '--browser', '--decks', '--posters', '--artifacts', '--executable-path'],
  flags: ['--publication', '--exports'],
});
const root = resolve(valueArg(args, '--root', resolve(dirname(fileURLToPath(import.meta.url)), '..')));
const engine = valueArg(args, '--browser', 'chromium');
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine), 'unsupported browser');
const publication = args.includes('--publication');
const exportsRequired = args.includes('--exports');
const selected = selection(args);
const decks = listDecks(root, { includeDrafts: false, only: selected.decks });
const posters = listPosters(root, { includeDrafts: false, only: selected.posters });
assert.ok(decks.length || posters.length, 'no published deck or poster selected');
const playwright = await import('playwright');
const site = await startStaticServer(root, { noStore: true });
const diagnostics = browserDiagnostics(valueArg(args, '--artifacts', null));
let browser, context;
try {
  browser = engine === 'chromium'
    ? await launchChromium(playwright.chromium, { executablePath: valueArg(args, '--executable-path', null) })
    : await playwright[engine].launch();
  context = await hermeticContext(browser, site.base, { diagnostics, label: `${engine}-publication`,
    viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('response', response => {
    if (response.url().startsWith(site.base) && response.status() >= 400) errors.push(`${response.status()} ${response.url()}`);
  });
  page.on('requestfailed', async request => {
    if (request.url().startsWith(site.base) && !await isCancelledRequest(request)) errors.push(`failed (${request.failure()?.errorText}) ${request.url()}`);
  });
  const fitsPhone = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

  async function checkReader(path) {
    await page.goto(`${site.base}/${path}/read.html`, { waitUntil: 'load' });
    assert.ok(await page.locator('h1').count(), `${path}: reader has a title`);
    assert.equal(await page.locator('aside.notes, [data-notes], iframe').count(), 0, `${path}: reader exposes no notes or live frames`);
    assert.ok(await fitsPhone(), `${path}: reader fits the phone viewport`);
  }
  async function checkDownload(path, type, problems) {
    const response = await context.request.get(`${site.base}/${path}`);
    assert.equal(response.status(), 200, `${path} must exist`);
    assert.match(response.headers()['content-type'] || '', new RegExp(type));
    assert.deepEqual(problems(await response.body()), [], path);
  }
  const done = (path, what) => console.log(`ok    ${engine}: ${path} — ${what}${exportsRequired ? ', exports' : ''}`);

  await page.goto(`${site.base}/?q=zz-no-matching-talk-smoke-test`, { waitUntil: 'load' });
  assert.equal(await page.locator('li.talk:visible').count(), 0, 'search URL must restore its filter');
  await page.locator('#clear-filters').click();
  assert.ok(await page.locator('li.talk:visible').count() > 0, 'clear filters restores the archive');
  for (const slug of decks) {
    const path = `talks/${slug}`;
    await openDeck(page, site.base, path);
    if (publication) {
      assert.equal(await page.locator('aside.notes, [data-notes], script[src*="notes.js"]').count(), 0, `${slug}: notes survived publication`);
      assert.equal(await page.evaluate(() => typeof window.RevealNotes), 'undefined', `${slug}: speaker plugin exposed`);
    }
    const { before, slides } = await page.evaluate(() => ({ before: Reveal.getIndices().h, slides: window.DeckRuntime.leafSlides().length }));
    await page.keyboard.press('ArrowRight');
    await page.waitForFunction(previous => Reveal.getIndices().h > previous, before);
    await page.locator('.toc-btn').click();
    await page.locator('.toc-overlay').waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('.toc-overlay').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('.toc-btn').evaluate(element => element === document.activeElement), true, `${slug}: contents must restore focus`);
    await checkReader(path);
    if (exportsRequired) {
      await checkDownload(`${path}/slides.pdf`, 'application/pdf', bytes => deckPdfProblems(bytes, slides));
      await checkDownload(`${path}/social-card.png`, 'image/png', socialCardProblems);
    }
    done(path, `navigation, contents, read view${publication ? ', notes-free' : ''}`);
  }
  for (const slug of posters) {
    const path = `posters/${slug}`;
    await openPoster(page, site.base, path);
    const metrics = await page.evaluate(() => window.PosterRuntime.metrics());
    assert.equal(metrics.overflow, false, `${path}: overflows its ${metrics.size} sheet`);
    assert.ok(await fitsPhone(), `${path}: fits the phone viewport`);
    await page.locator('[data-zoom-step="1"]').click();
    const reachable = await page.locator('.poster-viewport').evaluate(view => {
      const frame = view.querySelector('.poster-frame');
      view.scrollLeft = 0;
      const left = frame.getBoundingClientRect().left >= view.getBoundingClientRect().left - 1;
      view.scrollLeft = view.scrollWidth;
      return left && frame.getBoundingClientRect().right <= view.getBoundingClientRect().right + 1;
    });
    assert.ok(reachable, `${path}: both edges reachable after zoom`);
    await checkReader(path);
    if (exportsRequired) {
      await checkDownload(`${path}/poster.pdf`, 'application/pdf', bytes => posterDownloadProblems(bytes, metrics.size));
      await checkDownload(`${path}/social-card.png`, 'image/png', socialCardProblems);
    }
    done(path, 'sheet fit, zoom, read view');
  }
  if (exportsRequired && !selected.decks && !selected.posters) await checkDownload('social-card.png', 'image/png', socialCardProblems);
  await page.goto(`${site.base}/404.html`);
  assert.ok(await page.locator('h1').count(), '404 has a heading');
  assert.deepEqual(errors, [], 'local resource or runtime errors');
} catch (error) {
  diagnostics.capture(engine, error.stack || String(error));
  process.exitCode = 1;
  console.error(error);
} finally {
  if (context) await context.close();
  if (browser) await browser.close();
  await site.close();
}
