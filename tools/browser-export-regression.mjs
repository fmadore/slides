#!/usr/bin/env node
/** Hermetic browser fixtures for export failures; no third-party requests. */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { cpSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import { checkArgs } from './lib/args.mjs';
import { posterDownloadProblems, socialCardProblems } from './lib/downloads.mjs';
import { launchChromium, startStaticServer, watchPage } from './lib/runtime.mjs';
import { captureLiveFrames, installPrintFrameSnapshots } from './lib/pdf-frames.mjs';
import { printGeometry } from './lib/slides.mjs';
import { exportDeck } from './lib/export-deck.mjs';
import { PAPER_MM, exportPoster } from './lib/export-poster.mjs';
import { reusableEvidence } from './lib/export-cache.mjs';

checkArgs(process.argv.slice(2));
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = mkdtempSync(join(tmpdir(), 'slides-export-browser-'));
const deckDir = join(root, 'talks', 'demo');
mkdirSync(deckDir, { recursive: true });
mkdirSync(join(root, 'shared'));
writeFileSync(join(root, 'shared', 'theme.css'), 'fixture');
writeFileSync(join(deckDir, 'index.html'), 'fixture');
const fixture = `<!doctype html><style>
  @page { size:1280px 720px; margin:0 } body { margin:0 }
  .pdf-page { width:1280px; height:720px; position:relative; break-after:page }
  section { padding:20px } h1 { margin:0 }
  .pdf-imprint { position:absolute; bottom:10px; left:20px }
  </style><div class="reveal"><div class="slides"><section id="one"><h1>Export fixture</h1><p>One complete slide.</p></section></div></div>
  <script>
  const slide=document.querySelector('section');
  if(location.search.includes('print-pdf')){
    const wrapper=document.createElement('div');wrapper.className='pdf-page';slide.before(wrapper);wrapper.append(slide);
    const imprint=document.createElement('div');imprint.className='pdf-imprint';imprint.textContent='1 / 1';wrapper.append(imprint);
  }
  window.Reveal={getIndices:()=>({h:0,v:0})};
  window.DeckRuntime={ready:Promise.resolve(),leafSlides:()=>[slide],settle:()=>Promise.resolve()};
  </script>`;
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://fixture.test').pathname;
  if (path === '/frame/redirect') { response.writeHead(302, { location: '/frame/ok' }); response.end(); return; }
  if (path === '/frame/offline') { request.socket.destroy(); return; }
  if (path === '/frame/slow') { response.writeHead(200, { 'content-type': 'text/html' }); response.flushHeaders(); return; }
  if (path === '/talks/broken/missing-figure.png') { response.writeHead(404, { 'content-type': 'text/plain' }); response.end('not found'); return; }
  if (path === '/talks/broken/' || path === '/talks/whole/') {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(`<!doctype html><title>Deck</title><h1>Deck</h1>${path.includes('broken') ? '<img src="missing-figure.png" alt="A figure">' : ''}`);
    return;
  }
  if (path.startsWith('/frame/')) {
    const status = path === '/frame/404' ? 404 : path === '/frame/503' ? 503 : 200;
    response.writeHead(status, { 'content-type': 'text/html',
      ...(path === '/frame/denied' || path === '/frame/503' ? { 'x-frame-options': 'DENY' } : {}) });
    response.end(path === '/frame/blank' ? '<html><body></body></html>' : `<h1>${status} fixture</h1><p>Rendered content with an actual HTTP status.</p>`);
    return;
  }
  response.writeHead(200, { 'content-type': 'text/html' });
  response.end(path === '/talks/demo/' ? fixture : '<!doctype html><title>Frame test</title>');
});
let browser, failures = 0;
const quiet = { log() {}, warn() {} };

/** The real browser, except that every screenshot fails. */
const failingScreenshots = { version: () => browser.version(), async newContext(options) {
  const context = await browser.newContext(options);
  const original = context.newPage.bind(context);
  context.newPage = async () => { const page = await original(); page.screenshot = async () => { throw new Error('simulated screenshot failure'); }; return page; };
  return context;
} };

async function check(name, action) {
  try { await action(); console.log(`ok    ${name}`); }
  catch (error) { failures += 1; console.error(`FAIL  ${name}: ${error.stack}`); }
}

try {
  await new Promise(resolveListen => server.listen(0, '127.0.0.1', resolveListen));
  const base = `http://127.0.0.1:${server.address().port}`;
  browser = await launchChromium(chromium);
  console.log(`info  export regression: Chromium ${browser.version()}`);

  async function withPage(action) {
    const context = await browser.newContext();
    try { const page = await context.newPage(); await page.goto(base); await action(page); }
    finally { await context.close(); }
  }
  async function frame(page, endpoint) {
    await page.setContent(`<div class="reveal"><div class="slides"><section><iframe title="fixture" style="width:640px;height:360px" src="${base}/frame/${endpoint}"></iframe></section></div></div>`);
    return (await captureLiveFrames(page, { timeoutMs: 500, settleMs: 5 }))[0];
  }

  await check('HTTP 404 and blocked HTTP 503 captures remain retryable failures', () => withPage(async page => {
    for (const status of [404, 503]) {
      const capture = await frame(page, String(status));
      assert.equal(capture.dataUrl, null);
      assert.equal(capture.status, status);
      assert.equal(capture.finalUrl, `${base}/frame/${status}`);
      assert.equal(capture.captureMode, 'top-level');
      const createdAt = new Date().toISOString();
      assert.equal(reusableEvidence({ version: 1, createdAt, frames: [{ captured: false, status }] }, Date.now() + 3600001), false);
    }
  }));
  await check('successful embedded, redirected, and denied-frame recovery preserve evidence', () => withPage(async page => {
    for (const endpoint of ['ok', 'redirect', 'denied']) {
      const capture = await frame(page, endpoint);
      assert.ok(capture.dataUrl);
      assert.equal(capture.status, 200);
      assert.equal(capture.finalUrl, `${base}/frame/${endpoint === 'redirect' ? 'ok' : endpoint}`);
      assert.equal(capture.captureMode, endpoint === 'denied' ? 'top-level' : 'embedded');
    }
  }));
  await check('direct recovery preserves a scaled iframe desktop viewport', () => withPage(async page => {
    await page.setContent(`<div class="reveal"><div class="slides"><section>
      <iframe src="/frame/denied" style="border:0;width:900px;height:500px;transform:scale(.5)"></iframe>
      </section></div></div>`);
    const [frame] = await captureLiveFrames(page, { timeoutMs: 2000, settleMs: 5 });
    assert.equal(frame.captureMode, 'top-level');
    const capture = PNG.sync.read(Buffer.from(frame.dataUrl.split(',')[1], 'base64'));
    assert.deepEqual([capture.width, capture.height], [900, 500]);
  }));
  await check('offline and visually blank documents do not become successful snapshots', () => withPage(async page => {
    for (const endpoint of ['offline', 'blank']) {
      const capture = await frame(page, endpoint);
      assert.equal(capture.dataUrl, null);
      assert.match(capture.error, endpoint === 'blank' ? /blank/ : /failed|ERR_/);
    }
  }));
  await check('stalled frame navigation is bounded and recorded as a failure', () => withPage(async page => {
    await page.setContent(`<div class="reveal"><div class="slides"><section><iframe title="slow" src="${base}/frame/slow"></iframe></section></div></div>`, { waitUntil: 'domcontentloaded' });
    const [capture] = await captureLiveFrames(page, { timeoutMs: 100, settleMs: 0 });
    assert.equal(capture.dataUrl, null);
    assert.match(capture.error, /Timeout|timed out/);
  }));
  await check('relative and repeated frame URLs keep distinct capture-to-print mappings', () => withPage(async page => {
    await page.setContent('<div class="reveal"><div class="slides"><section><iframe title="first" src="/frame/ok"></iframe><iframe title="second" src="/frame/ok"></iframe></section></div></div>');
    const captures = await captureLiveFrames(page, { timeoutMs: 500, settleMs: 5 });
    assert.equal(captures.length, 2);
    assert.notEqual(captures[0].key, captures[1].key);
    assert.ok(captures.every(capture => capture.dataUrl && capture.url === `${base}/frame/ok`));
    assert.deepEqual(await installPrintFrameSnapshots(page, captures), { screenshots: 2, authoredFallbacks: 0, placeholders: 0 });
  }));
  await check('failed capture uses the authored screenshot and hides the original overlay', () => withPage(async page => {
    const png = new PNG({ width: 20, height: 20 }); png.data.fill(255);
    const source = `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
    await page.setContent(`<div class="reveal"><div class="slides"><section><div><iframe src="/frame/404" title="live"></iframe><img class="amrc-fallback" data-src="${source}" alt="Saved research map" hidden></div></section></div></div>`);
    const installed = await installPrintFrameSnapshots(page, []);
    assert.deepEqual(installed, { screenshots: 0, authoredFallbacks: 1, placeholders: 0 });
    assert.equal(await page.locator('[data-pdf-frame-state="authored-fallback"]').getAttribute('alt'), 'Saved research map');
    assert.equal(await page.locator('.amrc-fallback').evaluate(element => element.hidden), true);
  }));
  await check('a print-designated saved view fits the entire frame without a live capture', () => withPage(async page => {
    const png = new PNG({ width: 40, height: 20 });
    png.data.fill(255);
    const source = `data:image/png;base64,${PNG.sync.write(png).toString('base64')}`;
    await page.setContent(`<div class="reveal"><div class="slides"><section>
      <div class="site-frame-view" style="position:relative;width:220px;height:300px">
        <iframe data-print-saved-view data-src="/frame/stall" style="width:200%;transform:scale(.5)"></iframe>
        <img class="frame-fallback" src="${source}" hidden>
      </div></section></div></div>`);
    const records = await captureLiveFrames(page);
    assert.equal(records[0].captureMode, 'saved-view');
    assert.deepEqual(await installPrintFrameSnapshots(page, records), { screenshots: 0, authoredFallbacks: 1, placeholders: 0 });
    const dimensions = await page.locator('.pdf-frame-capture').evaluate(img => [
      img.offsetWidth, img.offsetHeight, getComputedStyle(img).objectFit,
    ]);
    assert.deepEqual(dimensions, [220, 300, 'contain']);
  }));
  await check('broken images in clipped regions fail print validation while deliberate crops pass', () => withPage(async page => {
    await page.setContent(`<style>.pdf-page{width:1280px;height:720px;position:relative}.pdf-imprint{position:absolute;bottom:0}section>div{overflow:hidden;width:600px;height:300px}</style><div class="pdf-page"><section><div><img src="data:image/png,invalid" alt="broken image"></div></section><div class="pdf-imprint">1</div></div>`);
    assert.match((await printGeometry(page)).join('\n'), /image failed: broken image/);
    await page.locator('section>div').evaluate(element => {
      element.innerHTML = '<p style="width:1500px">Deliberately clipped text in a document excerpt</p>';
    });
    assert.deepEqual(await printGeometry(page), []);
  }));
  // Reveal's print view keeps `hidden` on every section but the current one,
  // inside stacks too, while displaying them all (#40).
  await check('print validation measures pages whose section reveal leaves [hidden]', () => withPage(async page => {
    const pageOf = (n, body, attrs = '') => `<div class="pdf-page"><section${attrs}>${body}</section><div class="pdf-imprint">${n}</div></div>`;
    await page.setContent(`<style>.pdf-page{width:1280px;height:720px;position:relative}.pdf-imprint{position:absolute;bottom:0}section{display:block!important}</style>
      <div class="reveal"><div class="slides">
        ${pageOf(1, '<p>The current slide fits.</p>', ' class="present"')}
        <section class="stack" hidden>${pageOf(2, '<p>A fitting vertical slide.</p>', ' hidden')}${pageOf(3, '<p style="position:relative;top:800px">Runs off a hidden page</p><p hidden>Hidden copy is still skipped</p>', ' hidden')}</section>
        ${pageOf(4, '<p style="position:relative;top:800px">Also runs off</p>', ' hidden')}
      </div></div>`);
    const failures = await printGeometry(page);
    assert.equal(failures.length, 2, failures.join('\n'));
    // The message names the edge crossed and the overrun, so a CI-only
    // failure can be read from the log.
    assert.match(failures[0], /^page 3: Runs off a hidden page outside content bounds \(bottom \+\d+px\)$/);
    assert.match(failures[1], /^page 4: Also runs off outside content bounds \(bottom \+\d+px\)$/);
  }));
  // browser-check's page watcher: Chromium's console line for a local 404 names
  // no URL, so only the response listener can catch a deck's missing image.
  await check('a deck with one missing local image fails the browser check; a whole deck passes', async () => {
    for (const [slug, expected] of [['broken', /^HTTP 404: .*\/talks\/broken\/missing-figure\.png$/], ['whole', null]]) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const errors = await watchPage(page, base);
        await page.goto(`${base}/talks/${slug}/`, { waitUntil: 'load' });
        if (expected) { assert.equal(errors.length, 1, errors.join('\n')); assert.match(errors[0], expected); }
        else assert.deepEqual(errors, []);
      } finally { await context.close(); }
    }
  });
  await check('export writes a valid artifact set and reuses its cache', async () => {
    const options = { browser, root, repo, base, slug: 'demo', log: quiet };
    const first = await exportDeck(options);
    assert.equal(first.cached, false);
    assert.equal(first.evidence.pages, 1);
    assert.match(readFileSync(join(deckDir, 'slides.pdf'), 'latin1'), /^%PDF/);
    assert.equal((await exportDeck(options)).cached, true);
    assert.equal(browser.contexts().length, 0);
  });
  await check('social-card failure preserves previous PDF/card/evidence/hash and closes context', async () => {
    const before = new Map(readdirSync(deckDir).map(name => [name, readFileSync(join(deckDir, name))]));
    await assert.rejects(exportDeck({ browser: failingScreenshots, root, repo, base, slug: 'demo', force: true, log: quiet }), /screenshot failure/);
    for (const [name, bytes] of before) assert.deepEqual(readFileSync(join(deckDir, name)), bytes);
    assert.equal(browser.contexts().length, 0);
    assert.equal(readdirSync(deckDir).some(name => name.startsWith('.export-stage-')), false);
  });

  // Posters: the real engine, stylesheet and starter, at every sheet size.
  const posterSite = await startStaticServer(root);
  try {
    cpSync(join(repo, 'shared'), join(root, 'shared'), { recursive: true });
    const starter = readFileSync(join(repo, 'posters/_template/index.html'), 'utf8');
    const poster = (slug, html) => {
      cpSync(join(repo, 'posters/_template/assets'), join(root, 'posters', slug, 'assets'), { recursive: true });
      writeFileSync(join(root, 'posters', slug, 'index.html'), html);
      return { browser, root, repo, base: posterSite.base, slug, log: quiet };
    };
    const sized = sizeKey => {
      const [size, orientation] = sizeKey.split('-');
      const html = starter.replace('data-size="a0" data-orientation="portrait"', `data-size="${size}" data-orientation="${orientation}"`);
      assert.ok(html.includes(`data-size="${size}" data-orientation="${orientation}"`), 'the starter no longer declares its size');
      return html;
    };
    for (const sizeKey of Object.keys(PAPER_MM)) {
      await check(`the poster starter exports as one full-size ${sizeKey} sheet, and is then reused`, async () => {
        const options = poster(sizeKey, sized(sizeKey));
        const first = await exportPoster(options);
        assert.deepEqual([first.cached, first.evidence.size, first.evidence.pages], [false, sizeKey, 1]);
        const files = name => readFileSync(join(root, 'posters', sizeKey, name));
        assert.deepEqual(posterDownloadProblems(files('poster.pdf'), sizeKey), []);
        assert.deepEqual(socialCardProblems(files('social-card.png')), []);
        assert.equal((await exportPoster(options)).cached, true);
        assert.equal(browser.contexts().length, 0);
      });
    }
    await check('A1 sheets are set in A1 type: 1/√2 of the A0 size', async () => {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        const size = async slug => {
          await page.goto(`${posterSite.base}/posters/${slug}/`);
          return page.evaluate(() => ['h1', '.poster-section h2', '.poster-section li'].map(selector => parseFloat(getComputedStyle(document.querySelector(selector)).fontSize)));
        };
        const a0 = await size('a0-portrait'), a1 = await size('a1-portrait');
        a1.forEach((px, i) => assert.ok(Math.abs(px / a0[i] - Math.SQRT1_2) < 0.01, `${px}px on A1, ${a0[i]}px on A0`));
      } finally { await context.close(); }
    });
    await check('a poster that cannot be exported whole fails and keeps its previous files', async () => {
      const options = poster('fault', sized('a0-portrait'));
      await exportPoster(options);
      const kept = ['poster.pdf', 'social-card.png', '.extras-hash', 'export-evidence.json'];
      const read = () => kept.map(name => readFileSync(join(root, 'posters/fault', name)));
      const before = read();
      const faults = [
        [/image failed: assets\/qr-poster\.png/, () => writeFileSync(join(root, 'posters/fault/assets/qr-poster.png'), 'not an image')],
        [/overflows its a0-portrait sheet in screen/, () => poster('fault', starter.replace('<div class="poster-body">', '<div class="poster-body"><div style="height:1200mm;grid-column:1/-1"></div>'))],
        [/overflows its a0-portrait sheet in print/, () => poster('fault', starter.replace('</head>', '<style>@media print{.poster-body>*{min-height:900mm}}</style></head>'))],
        [/emitted 2 pages/, () => poster('fault', starter.replace('</head>', '<style>@media print{html{height:1300mm!important}}</style></head>'))],
        [/printed at \d+% of its size/, () => poster('fault', starter.replace('</head>', '<style>@media print{html{width:1200mm!important}}</style></head>'))],
        [/does not track \/posters\/a0-portrait\/assets\/qr-poster\.png/, () => poster('fault', starter.replace('assets/qr-poster.png', '../a0-portrait/assets/qr-poster.png'))],
      ];
      for (const [message, inject] of faults) {
        poster('fault', sized('a0-portrait'));
        inject();
        await assert.rejects(exportPoster(options), message);
      }
      poster('fault', sized('a0-portrait'));
      await assert.rejects(exportPoster({ ...options, browser: failingScreenshots, force: true }), /screenshot failure/);
      assert.deepEqual(read(), before);
      assert.equal(browser.contexts().length, 0);
      assert.equal((await exportPoster(options)).cached, true, 'restored source reuses the kept files');
    });
  } finally { await posterSite.close(); }
} finally {
  try { await browser?.close(); }
  finally { await new Promise(resolveClose => { server.closeAllConnections(); server.close(resolveClose); }); rmSync(root, { recursive: true, force: true }); }
}
console.log(`export browser regression: ${failures ? `${failures} failure(s)` : 'passed'}`);
process.exitCode = failures ? 1 : 0;
