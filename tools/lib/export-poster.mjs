import { join } from 'node:path';
import { extrasHash, reusableExtras, trackInputs } from './export-cache.mjs';
import { publishArtifacts } from './export-artifacts.mjs';
import { brokenImages } from './pages.mjs';
import { pdfPageCount, pdfPageSizes, pdfPrintScale } from './pdf.mjs';

// Every module this one reaches (tools/test-export-cache.mjs checks the list).
export const POSTER_CACHE_DEPENDENCIES = [
  'tools/export-pdf.mjs', 'tools/lib/export-artifacts.mjs', 'tools/lib/export-cache.mjs',
  'tools/lib/export-poster.mjs', 'tools/lib/pages.mjs', 'tools/lib/pdf.mjs', 'tools/lib/runtime.mjs',
];

/** Sheet sizes in millimetres, [width, height]. */
export const PAPER_MM = {
  'a0-portrait':  [841, 1189],
  'a0-landscape': [1189, 841],
  'a1-portrait':  [594, 841],
  'a1-landscape': [841, 594],
};
const MM_PER_INCH = 25.4;

/** What is wrong with a poster PDF: its page count, its physical size, or a
 *  page Chromium shrank to fit content wider than the paper. */
export function posterPdfProblems(pdf, sizeKey) {
  const problems = [];
  const pages = pdfPageCount(pdf);
  if (pages !== 1) problems.push(`emitted ${pages} pages (expected 1 page for ${sizeKey})`);
  const expected = PAPER_MM[sizeKey].map(mm => mm * 72 / MM_PER_INCH);
  for (const size of pdfPageSizes(pdf)) {
    if (size.some((points, i) => Math.abs(points - expected[i]) > 1)) {
      problems.push(`has a ${size.map(points => Math.round(points * MM_PER_INCH / 72)).join('×')} mm page (expected ${PAPER_MM[sizeKey].join('×')} mm)`);
    }
  }
  const scale = pdfPrintScale(pdf);
  if (scale === null) problems.push('has no readable print scale, so its physical size cannot be confirmed');
  else if (Math.abs(scale - 0.75) > 0.002) problems.push(`printed at ${Math.round(scale / 0.75 * 100)}% of its size`);
  return problems;
}

const describeOverflow = m => `sheet +${m.sheetOverflowX}×${m.sheetOverflowY}px, body +${m.bodyOverflowX}×${m.bodyOverflowY}px`;

/** Export poster.pdf (exact physical 1-page sheet) and social-card.png (1280×720). */
export async function exportPoster({ browser, root, repo, base, slug,
  force = false, log = console, publish = publishArtifacts }) {
  const posterDir = join(root, 'posters', slug);
  const hash = extrasHash({ collection: 'posters', root, repo, slug,
    dependencyFiles: POSTER_CACHE_DEPENDENCIES, options: { browser: browser.version() } });
  const previous = force ? null : reusableExtras(posterDir, hash, ['poster.pdf', 'social-card.png']);
  if (previous) {
    log.log(`ok    poster/${slug}: unchanged — reusing cached poster.pdf + social-card.png`);
    return { cached: true, evidence: previous };
  }

  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const checkInputs = trackInputs(context, { base, root, collection: 'posters', slug });
    const page = await context.newPage();
    await page.goto(`${base}/posters/${slug}/`, { waitUntil: 'load', timeout: 60000 });
    if (!await page.evaluate(() => Boolean(window.PosterRuntime))) throw new Error('PosterRuntime missing');
    await page.evaluate(() => window.PosterRuntime.ready);
    const broken = await brokenImages(page);
    if (broken.length) throw new Error(`image failed: ${broken.join(', ')}`);

    const sizeKey = await page.evaluate(() => window.PosterRuntime.metrics().size);
    if (!PAPER_MM[sizeKey]) throw new Error(`unknown sheet size ${sizeKey}`);
    // On screen, then in the print layout the PDF is made from.
    for (const media of ['screen', 'print']) {
      await page.emulateMedia({ media });
      const metrics = await page.evaluate(() => window.PosterRuntime.metrics());
      if (metrics.overflow) throw new Error(`poster overflows its ${sizeKey} sheet in ${media} (${describeOverflow(metrics)})`);
      const expected = PAPER_MM[sizeKey].map(mm => mm * 96 / MM_PER_INCH);
      if (Math.abs(metrics.naturalWidth - expected[0]) > 1 || Math.abs(metrics.naturalHeight - expected[1]) > 1) {
        throw new Error(`poster sheet measures ${metrics.naturalWidth}×${metrics.naturalHeight}px in ${media}, not ${expected.map(Math.round).join('×')}px (${sizeKey})`);
      }
    }

    const [width, height] = PAPER_MM[sizeKey].map(mm => `${mm}mm`);
    const pdf = await page.pdf({ width, height, printBackground: true, preferCSSPageSize: true,
      margin: { top: '0', right: '0', bottom: '0', left: '0' } });
    const problems = posterPdfProblems(pdf, sizeKey);
    if (problems.length) throw new Error(`poster PDF ${problems.join('; ')}`);

    // Social card (1280×720): hide toolbar and fit poster width to 1280px so
    // the card shows the navy masthead + upper broadsheet cleanly at 16:9.
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      document.querySelector('.poster-toolbar').style.display = 'none';
      Object.assign(document.querySelector('.poster-viewport').style, { padding: '0', overflow: 'hidden' });
      window.PosterRuntime.setZoom(1280 / document.querySelector('.poster-sheet').offsetWidth);
    });
    const card = await page.screenshot({ type: 'png', animations: 'disabled' });
    checkInputs();
    const evidence = { version: 1, kind: 'poster', slug, size: sizeKey, pages: 1,
      sourceDigest: hash, createdAt: new Date().toISOString() };
    publish(posterDir, { 'poster.pdf': pdf, 'social-card.png': card,
      'export-evidence.json': JSON.stringify(evidence, null, 2) + '\n', '.extras-hash': hash });
    log.log(`ok    poster/${slug}: poster.pdf (${sizeKey}, 1 page, ${Math.round(pdf.length / 1024)} KB) + social-card.png`);
    return { cached: false, evidence };
  } finally {
    await context.close();
  }
}
