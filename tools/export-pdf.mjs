#!/usr/bin/env node
/* Export notes-free PDFs and social-card images for every published deck and poster.
 *
 * Run against the publication build (so the PDFs are notes-free):
 *   python3 tools/strip-notes.py _site
 *   node tools/export-pdf.mjs --root _site
 *
 * For each talks/<slug>/ in --root it writes, next to the deck:
 *   slides.pdf       — reveal's ?print-pdf export, one page per slide,
 *                      backgrounds rendered; the page count is verified
 *                      against the deck's slide count
 *   social-card.png  — a 1280×720 screenshot of the cover slide (the
 *                      og:image each deck's metadata points to)
 * For each posters/<slug>/: poster.pdf, one sheet at its exact physical size
 * (page size and print scale verified), and its social-card.png.
 *
 * It also writes <root>/social-card.png, the same 1280×720 shot of the
 * landing page, which is the og:image for the site root and doubles as the
 * repository's GitHub social preview.
 *
 * Incremental: a hash of the page's folder, the shared files it uses, the
 * exporter and its options is stored in .extras-hash; pages whose hash is
 * unchanged keep their cached artifacts (tools/lib/export-cache.mjs).
 * Before printing, live iframes are visited in the interactive deck and their
 * painted surfaces are substituted into the print view. A labelled static
 * placeholder is used when a remote page cannot be captured. Pass
 * --no-frame-snapshots to disable this or --frame-timeout-ms N to tune it.
 * --force regenerates everything; --decks a,b and --posters a,b restrict the
 * set (naming only one kind skips the other); --concurrency N (default 3) is
 * how many pages are exported at once.
 */
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgs, intArg, selection, valueArg } from './lib/args.mjs';
import { exportDeck, exportLandingCard } from './lib/export-deck.mjs';
import { exportPoster } from './lib/export-poster.mjs';
import { launchChromium, listDecks, listPosters, runInOrder, startStaticServer } from './lib/runtime.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const VALUED = ['--root', '--decks', '--posters', '--concurrency', '--frame-timeout-ms', '--executable-path', '--browser-channel'];
const FLAGS = ['--force', '--refresh-frames', '--no-frame-snapshots'];

export async function main(args = process.argv.slice(2)) {
  checkArgs(args, { valued: VALUED, flags: FLAGS });
  const root = resolve(valueArg(args, '--root', REPO));
  const selected = selection(args);
  const everything = !selected.decks && !selected.posters;
  const frameTimeoutMs = intArg(args, '--frame-timeout-ms', 12000);
  // Three at a time: most of an export is spent waiting for live frames.
  const concurrency = intArg(args, '--concurrency', 3);
  // Validate selection before allocating a server or starting a browser.
  const decks = listDecks(root, { includeDrafts: false, only: selected.decks });
  const posters = listPosters(root, { includeDrafts: false, only: selected.posters });
  const { chromium } = await import('playwright');
  let site, browser, failures = 0;
  try {
    site = await startStaticServer(root);
    browser = await launchChromium(chromium, {
      executablePath: valueArg(args, '--executable-path', null),
      channel: valueArg(args, '--browser-channel', null),
    });
    console.log(`info  browser: Chromium ${browser.version()}`);
    const common = { browser, root, repo: REPO, base: site.base, force: args.includes('--force') };
    failures = await runInOrder([
      ...decks.map(slug => ({ name: slug, run: log => exportDeck({ ...common, slug, log, frameTimeoutMs,
        refreshFrames: args.includes('--refresh-frames'), frameSnapshots: !args.includes('--no-frame-snapshots') }) })),
      ...posters.map(slug => ({ name: `poster/${slug}`, run: log => exportPoster({ ...common, slug, log }) })),
      ...(everything ? [{ name: 'landing page', run: async log => {
        await exportLandingCard({ browser, root, base: site.base });
        log.log('ok    landing page: social-card.png');
      } }] : []),
    ], concurrency);
  } finally {
    try { await browser?.close(); } finally { await site?.close(); }
  }
  console.log(failures ? `\nexport-pdf: ${failures} failure(s)` : '\nexport-pdf: done');
  return failures ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code; }).catch(error => {
    console.error(`export-pdf: ${error.message}`);
    process.exitCode = 1;
  });
}
