#!/usr/bin/env node
/** Capture comparable visual fixtures, including the public archive.
 * --root TREE --fixtures BASE_TREE --out DIR [--changed FILE] [--decks slug,...]
 * Both sides use the base catalogue's HTML/assets, even when a PR edits it.
 * Public pages/decks retain their actual content so authored changes are visible.
 * The starters (talks/_template-zmo for the ZMO skin, posters/_template) are
 * stable fixtures too, taken from the base tree like the catalogue: none of the
 * sampled public decks need be a ZMO deck, and the skin restyles the chrome.
 * Every published poster is photographed, and three public decks: the first,
 * the middle and the last. --changed names a file listing the changed paths
 * (git diff --name-only): the public decks among them are photographed as well.
 * Only pages the base tree already has are captured, so both sides match.
 */
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { settleAnimations } from './lib/a11y.mjs';
import { checkArgs, listArg, valueArg } from './lib/args.mjs';
import { browserDiagnostics } from './lib/browser-diagnostics.mjs';
import { hermeticContext, openDeck, openPoster } from './lib/pages.mjs';
import { launchChromium, listDecks, listPosters, startStaticServer } from './lib/runtime.mjs';

/** The public decks to photograph: a sample of three, and every changed one. */
export function sampleDecks(available, changed = []) {
  const touched = new Set(changed.map(path => /^talks\/([^/]+)\//.exec(path)?.[1]));
  const sample = [available[0], available[Math.floor(available.length / 2)], available.at(-1)];
  return available.filter(slug => sample.includes(slug) || touched.has(slug));
}

async function main(argv) {
  const args = checkArgs(argv, { valued: ['--root', '--fixtures', '--out', '--changed', '--decks', '--executable-path'] });
  const root = resolve(valueArg(args, '--root', resolve(dirname(fileURLToPath(import.meta.url)), '..')));
  const fixtures = resolve(valueArg(args, '--fixtures', root));
  const out = valueArg(args, '--out');
  if (!out) throw new Error('usage: capture-visual.mjs --root TREE --fixtures BASE_TREE --out DIR [--changed FILE]');
  const changedFile = valueArg(args, '--changed', null);
  const changed = changedFile ? readFileSync(changedFile, 'utf8').split('\n').filter(Boolean) : [];
  const selected = listArg(args, '--decks') || sampleDecks(listDecks(fixtures, { includeDrafts: false }), changed);
  const posters = listPosters(fixtures);

  const stage = mkdtempSync(join(tmpdir(), 'slides-visual-'));
  let site, browser, context;
  const diagnostics = browserDiagnostics(join(out, 'diagnostics'));
  try {
    cpSync(join(root, 'shared'), join(stage, 'shared'), { recursive: true });
    for (const name of ['index.html', '404.html']) cpSync(join(root, name), join(stage, name));
    /** Drafts come from the base tree; so does a page this change removes: the
     *  archive already shows that, and the engine comparison stays complete. */
    const copy = (path, draft) => {
      const source = !draft && existsSync(join(root, path, 'index.html')) ? root : fixtures;
      cpSync(join(source, path), join(stage, path), { recursive: true });
    };
    const catalogue = existsSync(join(fixtures, 'talks/_showcase/index.html')) ? '_showcase' : '_template';
    const brand = existsSync(join(fixtures, 'talks/_template-zmo/index.html')) ? '_template-zmo' : null;
    const decks = [catalogue, ...(brand ? [brand] : []), ...selected];
    for (const slug of decks) copy(`talks/${slug}`, slug.startsWith('_'));
    for (const slug of posters) copy(`posters/${slug}`, slug.startsWith('_'));
    mkdirSync(out, { recursive: true });
    const label = slug => slug === catalogue ? 'catalogue' : slug === brand ? 'brand-zmo' : `deck-${slug}`;

    site = await startStaticServer(stage, { noStore: true });
    const { chromium } = await import('playwright');
    browser = await launchChromium(chromium, { executablePath: valueArg(args, '--executable-path', null) });
    for (const [width, height] of [[1280, 720], [390, 844]]) {
      context = await hermeticContext(browser, site.base, { diagnostics, label: `visual-${width}`,
        viewport: { width, height }, reducedMotion: 'reduce' });
      const page = await context.newPage();
      const shoot = async name => {
        await settleAnimations(page);
        await page.screenshot({ path: join(out, `${name}-${width}x${height}.png`) });
      };
      for (const [name, path] of [['index', '/'], ['404', '/404.html']]) {
        await page.goto(`${site.base}${path}`, { waitUntil: 'load' });
        await page.evaluate(() => document.fonts.ready);
        await shoot(`page-${name}`);
      }
      for (const slug of decks) {
        await openDeck(page, site.base, `talks/${slug}`, { settle: false });
        const shots = await page.evaluate(({ isCatalogue, isBrand }) => {
          const leaves = window.DeckRuntime.leafSlides();
          const point = (slide, name) => ({ name, ...Reveal.getIndices(slide) });
          if (isCatalogue) return leaves.filter(slide => slide.dataset.visualTest).map(slide => point(slide, slide.dataset.visualTest));
          // The brand fixture adds its first dark divider: the footer's on-dark register.
          const divider = isBrand && leaves.find(slide => slide.classList.contains('section'));
          return [point(leaves[0], 'cover'), ...(divider ? [point(divider, 'divider')] : []),
            point(leaves[Math.floor(leaves.length / 2)], 'content'), point(leaves.at(-1), 'closing')];
        }, { isCatalogue: slug === catalogue, isBrand: slug === brand });
        if (!shots.length) throw new Error(`${slug}: no visual fixtures selected`);
        for (const shot of shots) {
          await page.evaluate(async ({ h, v }) => {
            Reveal.slide(h, v || 0);
            await window.DeckRuntime.settle();
            while (Reveal.nextFragment()) { /* final authored state */ }
          }, shot);
          await shoot(`${label(slug)}-${shot.name}`);
        }
        if (slug === brand) {
          // The brand restyles the contents overlay too; shoot it open.
          await page.keyboard.press('t');
          await page.locator('.toc-overlay').waitFor({ state: 'visible' });
          await shoot(`${label(slug)}-contents`);
          await page.keyboard.press('Escape');
          await page.locator('.toc-overlay').waitFor({ state: 'hidden' });
        }
      }
      for (const slug of posters) {
        // The viewer as it opens; then the whole sheet, large enough to read.
        await openPoster(page, site.base, `posters/${slug}`);
        await shoot(`poster-${slug}-viewer`);
        if (width < 1280) continue;
        const sheet = await page.evaluate(() => {
          document.querySelector('.poster-toolbar').style.display = 'none';
          Object.assign(document.querySelector('.poster-viewport').style, { padding: '0', overflow: 'hidden' });
          const { offsetWidth, offsetHeight } = document.querySelector('.poster-sheet');
          return Math.ceil(1280 * offsetHeight / offsetWidth);
        });
        await page.setViewportSize({ width: 1280, height: sheet });
        await page.evaluate(() => window.PosterRuntime.setZoom(1280 / document.querySelector('.poster-sheet').offsetWidth));
        await shoot(`poster-${slug}-sheet`);
        await page.setViewportSize({ width, height });
      }
      await context.close();
      context = null;
    }
    console.log(`visual capture: ${selected.length} public decks, ${posters.length} posters, archive, 404, stable catalogue${brand ? ' and ZMO starter' : ''} → ${out}`);
  } catch (error) {
    diagnostics.capture('visual capture', error.stack || String(error));
    process.exitCode = 1;
    console.error(error);
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    if (site) await site.close();
    rmSync(stage, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main(process.argv.slice(2));
