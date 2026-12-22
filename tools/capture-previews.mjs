#!/usr/bin/env node
/** The landing page's picture of a talk: one slide, in its final state.
 * usage: node tools/capture-previews.mjs [--decks slug,...]
 *
 * talks/talks.json names the slide in `preview`, as the address bar does after
 * "#/": "7", "14/1" inside a vertical stack, or the slide's own id. The picture
 * is written to talks/<slug>/preview.jpg and committed with the talk; run this
 * again after changing the slide or the choice. Live frames are blocked, so a
 * framed website shows its saved view.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { settleAnimations } from './lib/a11y.mjs';
import { checkArgs, valueArg } from './lib/args.mjs';
import { hermeticContext, openDeck } from './lib/pages.mjs';
import { launchChromium, startStaticServer } from './lib/runtime.mjs';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export async function capturePreview(browser, base, slug, at) {
  // Half scale: 640×360, twice the width the landing page gives it on a laptop.
  const context = await hermeticContext(browser, base,
    { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 0.5, reducedMotion: 'reduce' });
  try {
    const page = await context.newPage();
    await openDeck(page, base, `talks/${slug}`, { settle: false });
    const found = await page.evaluate(async at => {
      const slide = /^\d+(\/\d+)?$/.test(at) ? Reveal.getSlide(...at.split('/').map(Number)) : document.getElementById(at);
      if (!slide || !window.DeckRuntime.leafSlides().includes(slide)) return false;
      const { h, v } = Reveal.getIndices(slide);
      Reveal.slide(h, v || 0);
      await window.DeckRuntime.settle();
      while (Reveal.nextFragment()) { /* final authored state */ }
      return true;
    }, at);
    if (!found) throw new Error(`${slug}: no slide at "${at}"`);
    await settleAnimations(page);
    // The controls belong to the deck, not to a picture of the slide.
    await page.addStyleTag({ content: '.deck-footer, .reveal .progress { display: none !important; }' });
    return await page.screenshot({ type: 'jpeg', quality: 82 });
  } finally {
    await context.close();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  checkArgs(args, { valued: ['--decks'] });
  const only = valueArg(args, '--decks', null)?.split(',');
  const { talks } = JSON.parse(readFileSync(join(ROOT, 'talks', 'talks.json'), 'utf8'));
  const unknown = (only || []).filter(slug => !talks.some(talk => talk.slug === slug && talk.preview));
  if (unknown.length) throw new Error(`no talk with a preview slide: ${unknown.join(', ')}`);
  const site = await startStaticServer(ROOT);
  const browser = await launchChromium((await import('playwright')).chromium);
  try {
    for (const { slug, preview } of talks.filter(talk => talk.preview && (!only || only.includes(talk.slug)))) {
      const image = await capturePreview(browser, site.base, slug, preview);
      writeFileSync(join(ROOT, 'talks', slug, 'preview.jpg'), image);
      console.log(`${slug}: slide ${preview} (${Math.round(image.length / 1024)} KB)`);
    }
  } finally {
    await browser.close();
    await site.close();
  }
}
