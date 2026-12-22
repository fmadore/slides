/* Reading editions must remain complete without script, network embeds or a
 * scaled slide canvas. Run against source and the actual publication build. */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { axeFindings } from './a11y.mjs';
import { brokenImages, hermeticContext } from './pages.mjs';

/* Text that reads as one word: an inline element whose last letter meets the
   next inline sibling's first letter with no whitespace node between them and
   no visible gap — "<span>Personae</span><span>Texts</span>" shows and is read
   as "PersonaeTexts". Flex/grid items are blockified, so a styled row passes. */
function runTogetherText() {
  const inline = el => getComputedStyle(el).display.startsWith('inline') && el.getClientRects().length;
  const out = [];
  for (const parent of document.querySelectorAll('.reader-slide *')) {
    for (const a of parent.children) {
      const b = a.nextSibling;
      if (!b || b.nodeType !== Node.ELEMENT_NODE || !inline(a) || !inline(b)) continue;
      const left = a.textContent, right = b.textContent;
      if (!/\p{L}$/u.test(left) || !/^\p{L}/u.test(right)) continue;
      const ra = [...a.getClientRects()].at(-1), rb = b.getClientRects()[0];
      const sameLine = ra.top < rb.bottom && rb.top < ra.bottom;
      const em = parseFloat(getComputedStyle(parent).fontSize);
      if (sameLine && rb.left - ra.right < 0.2 * em) out.push(`"${left.trim().slice(-20)}" + "${right.trim().slice(0, 20)}"`);
    }
  }
  return out;
}

/* A numbered step list must show one number: a list marker (or a counter in
   ::before) beside an authored .pipeline-number reads "1. 1". */
function doubleNumbers() {
  return [...document.querySelectorAll('.pipeline-steps > li')].filter(li => {
    const own = li.querySelector('.pipeline-number');
    if (!own || !own.getClientRects().length || getComputedStyle(own).visibility === 'hidden') return false;
    const cs = getComputedStyle(li);
    const marker = cs.display === 'list-item' && (cs.listStyleType !== 'none' || cs.listStyleImage !== 'none');
    return marker || /counter/.test(getComputedStyle(li, '::before').content);
  }).map(li => li.textContent.trim().replace(/\s+/g, ' ').slice(0, 40));
}

/** In the page: what a reading edition must be, whatever it was made from. */
function readerSemantics() {
  const sections = [...document.querySelectorAll('.reader-slide')];
  return {
    h1: document.querySelectorAll('h1').length,
    sections: sections.length,
    unlabeled: sections.filter(section => !document.getElementById(section.getAttribute('aria-labelledby'))).length,
    // The one script allowed only reveals the citation's copy buttons.
    forbidden: document.querySelectorAll('iframe,script:not([src="../../shared/reader.js"]),[data-notes],aside.notes,[data-private]').length,
    citation: document.querySelector('#cite-reference')?.textContent.trim().length > 40
      && /^@misc\{/.test(document.querySelector('#cite-bibtex')?.textContent.trim() || ''),
    deadButtons: [...document.querySelectorAll('button')].filter(button => button.getClientRects().length).length,
    missingTargets: [...document.querySelectorAll('a[href^="#"]')].map(link => link.getAttribute('href'))
      .filter(href => !document.getElementById(decodeURIComponent(href.slice(1)))),
    placeholders: /Loading (the extraction|the skill file)/.test(document.body.textContent),
  };
}

/** Check the reading edition of one published talk or poster (`path`, e.g.
 *  posters/<slug>). `fail` and `ok` take (where, message). */
export async function checkReader({ browser, root, base, path, fail, ok, diagnostics = null }) {
  const where = `${path}/read.html`;
  if (!existsSync(join(root, path, 'read.html'))) {
    fail(where, 'reading edition missing; run tools/build-index.py');
    return;
  }
  const problems = [];
  const report = problem => { problems.push(problem); fail(where, problem); };
  const viewport = { width: 390, height: 844 };
  const context = await hermeticContext(browser, base, { diagnostics, label: 'reader', viewport, javaScriptEnabled: false });
  try {
    const page = await context.newPage();
    page.on('request', request => {
      if (!request.url().startsWith(`${base}/`) && !request.url().startsWith('data:')) report(`offline reader requested ${request.url()}`);
    });
    page.on('response', response => {
      if (response.status() >= 400) report(`HTTP ${response.status()}: ${response.url()}`);
    });
    await page.goto(`${base}/${where}`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    const broken = await brokenImages(page);
    const semantics = await page.evaluate(readerSemantics);
    if (semantics.h1 !== 1 || !semantics.sections || semantics.unlabeled) report(`invalid reader outline: ${JSON.stringify(semantics)}`);
    if (semantics.forbidden) report('interactive runtime or private note markup remains');
    if (broken.length) report(`unreadable local figures: ${broken.join(', ')}`);
    if (semantics.missingTargets.length) report(`broken content links: ${semantics.missingTargets.join(', ')}`);
    if (!semantics.citation) report('the citation is missing');
    if (semantics.deadButtons) report('a button shows although no script runs');
    if (semantics.placeholders) report('runtime text asset was not inlined');
    for (const run of await page.evaluate(runTogetherText)) report(`run-together text: ${run}`);
    for (const step of await page.evaluate(doubleNumbers)) report(`pipeline step numbered twice: ${step}`);
    for (const fontSize of ['100%', '200%']) {
      const layout = await page.evaluate(size => {
        document.documentElement.style.fontSize = size;
        return {
          width: document.documentElement.clientWidth,
          scroll: document.documentElement.scrollWidth,
          textSize: parseFloat(getComputedStyle(document.querySelector('.reader-slide p')).fontSize),
          transform: getComputedStyle(document.querySelector('.reader-slide')).transform,
        };
      }, fontSize);
      if (layout.scroll > layout.width + 1) report(`${fontSize} text: horizontal document overflow (${layout.scroll}px at ${layout.width}px)`);
      if (layout.textSize < 13 || layout.transform !== 'none') report(`${fontSize} text: content uses a scaled or unreadable canvas`);
    }
  } catch (error) {
    report(error.message);
  } finally {
    // The diagnostic context waits for pending screenshots before closing.
    await context.close();
  }
  // axe itself requires script; keep this separate from the no-script reader
  // check above so the document never depends on one.
  const accessible = await hermeticContext(browser, base, { diagnostics, label: 'reader-a11y', viewport });
  try {
    const page = await accessible.newPage();
    await page.goto(`${base}/${where}`, { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    for (const finding of await axeFindings(page)) report(finding);
    // With script, each button copies exactly the text it stands under.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text; } } }));
    const buttons = page.locator('button[data-copy]:visible');
    if (await buttons.count() !== 2) report('the citation has no working copy buttons');
    for (const button of await buttons.all()) {
      const label = await button.textContent();
      await button.click();
      await page.waitForFunction(([node, label]) => node.textContent !== label, [await button.elementHandle(), label], { timeout: 2000 });
      const same = await button.evaluate(node => window.copied === document.getElementById(node.dataset.copy).textContent.trim());
      if (!same) report(`"${label}" copies something else`);
    }
  } catch (error) {
    report(error.message);
  } finally {
    await accessible.close();
  }
  if (!problems.length) ok(where, 'offline, no-script reading at 390px / 200% text; figures, outline, anchors and WCAG checks');
}
