import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { EXTRAS_CACHE_VERSION, hashTree, treeDigest } from './export-cache.mjs';
import { publishArtifacts } from './export-artifacts.mjs';

export const POSTER_CACHE_DEPENDENCIES = [
  'package-lock.json',
  'tools/export-pdf.mjs',
  'tools/lib/export-cache.mjs',
  'tools/lib/export-poster.mjs',
  'tools/lib/export-artifacts.mjs',
  'tools/lib/runtime.mjs',
];

const PAPER_MM = {
  'a0-portrait':  { width: '841mm',  height: '1189mm' },
  'a0-landscape': { width: '1189mm', height: '841mm'  },
  'a1-portrait':  { width: '594mm',  height: '841mm'  },
  'a1-landscape': { width: '841mm',  height: '594mm'  },
};

export function posterExtrasHash({ root, repo, slug, sharedDigest, dependencyFiles = POSTER_CACHE_DEPENDENCIES, options = {} }) {
  const hash = createHash('sha256');
  hash.update(`poster-extras-cache-v${EXTRAS_CACHE_VERSION}\0`);
  hash.update(JSON.stringify(Object.entries(options).sort(([a], [b]) => a.localeCompare(b))));
  hash.update(sharedDigest || treeDigest(join(root, 'shared')));
  hash.update('\0');
  hashTree(join(root, 'posters', slug), hash);
  for (const rel of dependencyFiles.sort()) {
    const path = join(repo, rel);
    hash.update(rel.replaceAll('\\', '/'));
    hash.update('\0');
    hash.update(existsSync(path) ? readFileSync(path) : '<missing>');
    hash.update('\0');
  }
  return hash.digest('hex');
}

/** Export poster.pdf (exact physical 1-page sheet) and social-card.png (1280×720). */
export async function exportPoster({
  browser, root, repo, base, slug, sharedDigest,
  force = false, log = console, publish = publishArtifacts,
}) {
  const posterDir = join(root, 'posters', slug);
  const hash = posterExtrasHash({
    root, repo, slug, sharedDigest,
    options: { browser: browser.version() },
  });
  const hashFile = join(posterDir, '.extras-hash');
  const evidenceFile = join(posterDir, 'export-evidence.json');
  let previous;
  try { previous = JSON.parse(readFileSync(evidenceFile, 'utf8')); } catch { /* rebuild */ }
  if (!force && previous?.version === 1 && existsSync(hashFile) &&
      readFileSync(hashFile, 'utf8') === hash && previous.sourceDigest === hash &&
      existsSync(join(posterDir, 'poster.pdf')) && existsSync(join(posterDir, 'social-card.png'))) {
    log.log(`ok    poster/${slug}: unchanged — reusing cached poster.pdf + social-card.png`);
    return { cached: true, evidence: previous };
  }

  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    const page = await context.newPage();
    const posterUrl = `${base}/posters/${slug}/`;
    await page.goto(posterUrl, { waitUntil: 'load', timeout: 60000 });
    await page.evaluate(() => window.PosterRuntime?.ready || document.fonts?.ready);

    const info = await page.evaluate(() => {
      const size = (document.body.dataset.size || 'a0').toLowerCase();
      const orientation = (document.body.dataset.orientation || 'portrait').toLowerCase();
      const metrics = window.PosterRuntime ? window.PosterRuntime.metrics() : null;
      return { sizeKey: `${size}-${orientation}`, metrics };
    });
    if (info.metrics?.overflow) {
      throw new Error(
        `poster overflows its ${info.sizeKey} sheet (sheet +${info.metrics.sheetOverflowX}×${info.metrics.sheetOverflowY}px, body +${info.metrics.bodyOverflowX}×${info.metrics.bodyOverflowY}px)`
      );
    }

    const paper = PAPER_MM[info.sizeKey] || PAPER_MM['a0-portrait'];
    const pdf = await page.pdf({
      width: paper.width,
      height: paper.height,
      printBackground: true,
      preferCSSPageSize: true,
      margin: { top: '0', right: '0', bottom: '0', left: '0' },
    });
    const pageCount = (pdf.toString('latin1').match(/\/Type[\s]*\/Page[^s]/g) || []).length;
    if (pageCount !== 1) {
      throw new Error(`poster PDF emitted ${pageCount} pages (expected 1 page for ${info.sizeKey})`);
    }

    // Social card (1280×720): hide toolbar and fit poster width to 1280px so
    // the card shows the navy masthead + upper broadsheet cleanly at 16:9.
    await page.emulateMedia({ media: 'screen', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      const tb = document.querySelector('.poster-toolbar');
      if (tb) tb.style.display = 'none';
      const vp = document.querySelector('.poster-viewport');
      if (vp) { vp.style.padding = '0'; vp.style.overflow = 'hidden'; }
      const sheet = document.querySelector('.poster-sheet');
      if (sheet && window.PosterRuntime) {
        window.PosterRuntime.setZoom(1280 / sheet.offsetWidth);
      }
    });
    const card = await page.screenshot({ type: 'png', animations: 'disabled' });
    const evidence = {
      version: 1,
      kind: 'poster',
      slug,
      size: info.sizeKey,
      pages: pageCount,
      sourceDigest: hash,
      createdAt: new Date().toISOString(),
    };
    publish(posterDir, {
      'poster.pdf': pdf,
      'social-card.png': card,
      '.extras-hash': hash,
      'export-evidence.json': JSON.stringify(evidence, null, 2) + '\n',
    });
    log.log(`ok    poster/${slug}: poster.pdf (${info.sizeKey}, 1 page, ${Math.round(pdf.length / 1024)} KB) + social-card.png`);
    return { cached: false, evidence };
  } finally {
    await context.close();
  }
}
