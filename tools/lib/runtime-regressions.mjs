import assert from 'node:assert/strict';
import { FIXTURE } from './interactions.mjs';
import { blockExternal, hermeticContext, openDeck } from './pages.mjs';

const PHONE = { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' };

/** Exercise changes of state that a settled screenshot cannot cover. */
export async function checkRuntimeRegressions(browser, base, diagnostics = null) {
  const ctx = await hermeticContext(browser, base, { diagnostics, label: 'runtime-regressions', ...PHONE });
  try {
    const page = await ctx.newPage();
    const select = async id => page.evaluate(id => {
      const { h, v } = Reveal.getIndices(document.getElementById(id));
      Reveal.slide(h, v);
    }, id);
    const fitsSafeArea = () => {
      const slide = Reveal.getCurrentSlide();
      const rect = slide.getBoundingClientRect();
      const css = getComputedStyle(slide);
      const bottom = rect.bottom - parseFloat(css.paddingBottom) * Reveal.getScale();
      const fit = slide.querySelector(':scope > .fit');
      // A flex wrapper includes the final child's trailing margin. Measure the
      // actual content boxes, as the fit engine does, rather than that margin.
      const children = [...(fit || slide).children].filter(child => child.tagName !== 'ASIDE' && child.offsetParent !== null &&
        !['absolute', 'fixed'].includes(getComputedStyle(child).position));
      return children.length > 0 && children.every(child => child.getBoundingClientRect().bottom <= bottom + 2) &&
        (!fit || Math.abs(parseFloat(fit.style.left) - parseFloat(css.paddingLeft)) < 1);
    };
    await openDeck(page, base, FIXTURE);

    // Populate the ordinary fit cache at the narrow breakpoint. The second
    // slide fits there without a wrapper, but needs fitting on desktop.
    await select('tall-pair');
    await page.evaluate(() => window.DeckRuntime.settle());
    await select('picture-list');
    await page.evaluate(() => window.DeckRuntime.settle());
    const fitted = id => page.evaluate(id => !!document.querySelector(`#${id} > .fit`), id);
    assert.deepEqual([await fitted('tall-pair'), await fitted('picture-list')], [true, false],
      'the fixture must need fitting at 390px on its first slide only');
    await page.setViewportSize({ width: 1280, height: 720 });
    // Do not call settle() after resizing or revisiting a cached slide: that
    // helper forces a refit and used to hide the runtime's missing invalidation.
    await page.waitForFunction(fitsSafeArea, null, { timeout: 5000 });
    assert.equal(await fitted('picture-list'), true, 'the fixture must need fitting at 1280px');
    await select('tall-pair');
    await page.waitForFunction(fitsSafeArea, null, { timeout: 5000 });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForFunction(fitsSafeArea, null, { timeout: 5000 });

    // .shot frames can wrap an image. Each one must expose the image's
    // description, display its pixels, and restore its trigger.
    await select('four-views');
    await page.evaluate(() => window.DeckRuntime.settle());
    const shots = page.locator('#four-views .shot');
    assert.equal(await shots.count(), 4);
    for (let i = 0; i < 4; i++) {
      const trigger = shots.nth(i);
      const alt = await trigger.locator('img').getAttribute('alt');
      const source = await trigger.locator('img').evaluate(img => img.currentSrc || img.src);
      assert.ok((await trigger.getAttribute('aria-label')).includes(alt));
      await trigger.focus();
      await page.keyboard.press('Enter');
      await page.waitForFunction(source => {
        const image = document.querySelector('.deck-lightbox img');
        return !image.hidden && image.complete && image.naturalWidth > 0 && image.src === source;
      }, source, { timeout: 5000 });
      assert.equal(await page.locator('.deck-lightbox figcaption').textContent(), alt);
      await page.keyboard.press('Escape');
      await page.locator('.deck-lightbox').waitFor({ state: 'hidden' });
      assert.equal(await trigger.evaluate(element => document.activeElement === element), true);
    }

    // First prove that this native touch gesture navigates the deck. The same
    // quick flick must not change slides behind the open contents dialog.
    const touch = await ctx.newCDPSession(page);
    const swipe = async () => {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 450 }] });
      for (const x of [220, 150, 80]) {
        await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: 450 }] });
      }
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    await page.evaluate(() => Reveal.slide(0, 0));
    await swipe();
    await page.waitForFunction(() => Reveal.getIndices().h === 1);
    await page.evaluate(() => Reveal.slide(0, 0));
    await page.locator('.toc-btn').click();
    await page.locator('.toc-overlay').waitFor({ state: 'visible' });
    await swipe();
    assert.equal(await page.evaluate(() => Reveal.getIndices().h), 0);
    assert.equal(await page.locator('.toc-overlay').isVisible(), true);
    await page.keyboard.press('Escape');
    await page.locator('.toc-overlay').waitFor({ state: 'hidden' });
    await touch.detach();

    // A visible anchor must receive pointer input as well as keyboard focus.
    const logo = page.locator('.foot-logo');
    assert.equal(await logo.evaluate(element => {
      const rect = element.getBoundingClientRect();
      return document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)?.closest('.foot-logo') === element;
    }), true);
    await logo.evaluate(element => {
      window.logoClicks = 0;
      element.addEventListener('click', event => { event.preventDefault(); window.logoClicks++; });
    });
    await logo.click();
    assert.equal(await page.evaluate(() => window.logoClicks), 1);
    await page.keyboard.press('Tab');
    await logo.focus();
    assert.equal(await logo.evaluate(element => {
      const css = getComputedStyle(element);
      return document.activeElement === element && css.outlineStyle !== 'none' && parseFloat(css.outlineWidth) >= 2;
    }), true);
    return 'resize and cached slides, wrapped gallery, native touch dialog, footer link';
  } catch (error) {
    diagnostics?.capture('runtime regressions', error.stack || String(error));
    throw error;
  } finally {
    await ctx.close();
  }
}

/** Which of a frame, its saved view and the engine's notice the room sees. */
export async function checkLiveFrames(browser, base, diagnostics = null) {
  const ctx = await hermeticContext(browser, base, { diagnostics, label: 'live-frames', ...PHONE });
  try {
    const page = await ctx.newPage();
    // A live frame shows directly, with no opt-in control. What decides is
    // reachability: the engine probes the frame's URL with a no-cors fetch.
    // Recording that probe lets each check wait for the engine's own verdict
    // (its handlers are attached first, so they have run once ours resolves).
    const recordProbe = () => page.evaluate(() => {
      const native = window.fetch;
      window.fetch = (...args) => (window.frameProbe = native(...args));
    });
    const probed = () => page.evaluate(() => window.frameProbe.then(() => true, () => false));
    const reachable = origin => ctx.route(url => url.origin === origin,
      route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Stub</title>' }));
    const visit = selector => page.evaluate(selector => {
      const { h, v } = Reveal.getIndices(document.querySelector(selector).closest('section'));
      Reveal.slide(0, 0);
      Reveal.slide(h, v);
      return document.querySelector('.present [data-frame-notice] p')?.textContent ?? null;
    }, selector);
    const frameShown = () => page.evaluate(() => {
      const frame = document.querySelector('.present iframe');
      return frame.style.visibility !== 'hidden' &&
        [...frame.parentElement.querySelectorAll('.frame-fallback')].every(fallback => fallback.hidden);
    });

    // An author's saved view survives an unreachable site, a load event (which
    // blocked and error documents also fire) and the fallback timer.
    await openDeck(page, base, FIXTURE);
    await recordProbe();
    assert.equal(await page.locator('.frame-show').count(), 0);
    const trustedAny = '#frame-any iframe';
    await visit(trustedAny);
    await page.evaluate(() => window.DeckRuntime.settle());
    const fallback = page.locator('.present .frame-fallback');
    assert.equal(await probed(), false);
    assert.equal(await fallback.isVisible(), true);
    assert.ok(await fallback.locator('img').evaluate(img => img.complete && img.naturalWidth > 0));
    await page.evaluate(() => document.querySelector('.present iframe').dispatchEvent(new Event('load')));
    await page.waitForTimeout(8250);
    assert.equal(await fallback.isVisible(), true);
    // Once the site answers, a trust declaration for any origin, or for this
    // page's origin, lets the saved view give way to the live frame.
    await reachable('https://live-any.example');
    await visit(trustedAny);
    assert.equal(await probed(), true);
    assert.equal(await fallback.isVisible(), false);
    assert.equal(await frameShown(), true);
    await page.evaluate(selector => {
      const frame = document.querySelector(selector);
      frame.dataset.frameTrusted = location.origin;
      frame.dataset.thisOrigin = '';
    }, trustedAny);
    await visit('iframe[data-this-origin]');
    assert.equal(await probed(), true);
    assert.equal(await frameShown(), true);
    // Reachable is not enough when the declaration names another origin: the
    // published-site declaration does not cover this local page.
    const elsewhere = '#frame-elsewhere iframe';
    await reachable('https://live-elsewhere.example');
    await visit(elsewhere);
    assert.equal(await probed(), true);
    assert.equal(await fallback.isVisible(), true);
    assert.equal(await frameShown(), false);
    await ctx.unrouteAll();
    await blockExternal(ctx, base);

    // A frame with no saved view gets the engine's notice: loading while the
    // probe is pending, then a readable unavailable notice with a persistent
    // Open link; once the site answers, the notice gives way to the frame.
    await openDeck(page, base, FIXTURE);
    await recordProbe();
    const bare = '#frame-bare iframe';
    assert.equal(await visit(bare), 'Loading the site…');
    assert.equal(await probed(), false);
    const notice = page.locator('.present [data-frame-notice]');
    assert.equal(await notice.isVisible(), true);
    assert.equal(await notice.locator('p').textContent(), 'Live view unavailable — it needs a network connection.');
    const openSite = notice.locator('a');
    assert.equal(await openSite.textContent(), 'Open the site ↗');
    assert.equal(await openSite.getAttribute('target'), '_blank');
    assert.equal(await openSite.getAttribute('href'), await page.locator('.present .site-frame-open').getAttribute('href'));
    assert.equal(await page.locator('.frame-show').count(), 0);
    await reachable('https://live-bare.example');
    await visit(bare);
    assert.equal(await probed(), true);
    assert.equal(await notice.isVisible(), false);
    assert.equal(await frameShown(), true);
    assert.equal(await page.locator('.present iframe').isVisible(), true);
    return 'saved view, trust, notice, reachability';
  } catch (error) {
    diagnostics?.capture('live frames', error.stack || String(error));
    throw error;
  } finally {
    await ctx.close();
  }
}

/** One number per stop on the main line, on screen, in the contents and on
 *  paper; a presenter remote that no overlay can swallow; true washes. */
export async function checkNumberingAndRemote(browser, base, diagnostics = null) {
  const ctx = await hermeticContext(browser, base, {
    diagnostics, label: 'numbering-remote', viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce',
  });
  try {
    const page = await ctx.newPage();
    await openDeck(page, base, FIXTURE);
    const live = await page.evaluate(() => {
      const folios = {};
      for (const slide of window.DeckRuntime.leafSlides()) {
        const { h, v = 0 } = Reveal.getIndices(slide);
        Reveal.slide(h, v);
        folios[slide.id] = ['.cur', '.tot'].map(part => document.querySelector(`.counter ${part}`).textContent).join('/');
      }
      return folios;
    });
    const total = live['after-stack'].split('/')[1];
    assert.equal(live['stack-second'], live['stack-top']);
    assert.equal(live['stack-third'], live['stack-top']);
    assert.equal(Number(live['after-stack'].split('/')[0]), Number(live['stack-top'].split('/')[0]) + 1);
    const contents = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.toc-item')]
      .map(item => [item.querySelector('.toc-label').textContent, item.querySelector('.toc-folio').textContent])));
    assert.equal(`${contents['After the stack']}/${total}`, live['after-stack']);
    assert.equal(contents.Annexe, 'A01');

    // Page Down and Page Up are all a remote sends: over an open overlay they
    // close it and move the deck. Space and the arrows still act on the dialog.
    const at = () => page.evaluate(() => Reveal.getCurrentSlide().id);
    const open = selector => page.locator(selector).evaluate(element => element.classList.contains('open'));
    await page.evaluate(() => Reveal.slide(Reveal.getIndices(document.getElementById('tall-pair')).h));
    await page.keyboard.press('t');
    await page.locator('.toc-overlay').waitFor({ state: 'visible' });
    await page.keyboard.press('ArrowDown');
    assert.deepEqual([await at(), await open('.toc-overlay')], ['tall-pair', true]);
    await page.keyboard.press('PageDown');
    assert.deepEqual([await at(), await open('.toc-overlay')], ['picture-list', false]);

    await page.evaluate(() => Reveal.slide(Reveal.getIndices(document.getElementById('four-views')).h));
    const alts = await page.locator('#four-views .shot img').evaluateAll(images => images.map(image => image.alt));
    await page.locator('#four-views .shot').first().click();
    await page.locator('.deck-lightbox').waitFor({ state: 'visible' });
    const shown = alt => page.waitForFunction(alt => document.querySelector('.deck-lightbox figcaption').textContent === alt, alt, { timeout: 5000 });
    await shown(alts[0]);
    await page.locator('.lightbox-next').click();
    await shown(alts[1]);
    await page.locator('.lightbox-prev').click();
    await shown(alts[0]);
    assert.equal(await open('.deck-lightbox'), true, 'the image buttons must not close the viewer');
    // Tab reaches all three controls and stays inside the dialog.
    await page.locator('.lightbox-close').focus();
    const stops = [];
    for (let i = 0; i < 3; i++) {
      await page.keyboard.press('Tab');
      stops.push(await page.evaluate(() => document.activeElement.className));
    }
    assert.deepEqual(stops, ['lightbox-prev', 'lightbox-next', 'lightbox-close']);
    await page.keyboard.press('PageUp');
    assert.deepEqual([await at(), await open('.deck-lightbox')], ['picture-list', false]);

    // A wash is a trace of its own colour: mixed in OKLCH, both came out blue.
    const washes = await page.evaluate(() => Object.fromEntries(['green', 'amber', 'navy'].map(name => {
      const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const probe = document.body.appendChild(document.createElement('div'));
      probe.style.color = `var(--${name}-wash)`;
      canvas.fillStyle = getComputedStyle(probe).color;
      probe.remove();
      canvas.fillRect(0, 0, 1, 1);
      return [name, [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3)];
    })));
    const strongest = ([r, g, b]) => ['red', 'green', 'blue'][[r, g, b].indexOf(Math.max(r, g, b))];
    assert.deepEqual(Object.values(washes).map(strongest), ['green', 'red', 'blue'], `washes: ${JSON.stringify(washes)}`);

    await openDeck(page, base, FIXTURE, { query: '?print-pdf', settle: false });
    await page.waitForFunction(() => document.querySelector('.reveal .pdf-page #annexe-two'));
    await page.evaluate(() => window.DeckRuntime.settle());
    const printed = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll('.pdf-page')]
      .map(sheet => [sheet.querySelector('section').id, sheet.querySelector('.pi-folio').textContent.replace(/\s/g, '')])));
    for (const [id, folio] of Object.entries(live)) {
      if (!id.startsWith('annexe')) assert.equal(printed[id], folio, `#${id} is ${folio} on screen and ${printed[id]} on paper`);
    }
    assert.deepEqual([printed['annexe-one'], printed['annexe-two']], ['A01', 'A02']);
    return 'one number per stop on screen, in contents and on paper; remote keys over overlays; washes';
  } catch (error) {
    diagnostics?.capture('numbering and remote', error.stack || String(error));
    throw error;
  } finally {
    await ctx.close();
  }
}

/** Print auto-fit must judge the zoom it applied, not the layout it measured
 *  before zooming (#43). Chromium can reflow text under zoom (`ch` caps resolve
 *  from the rounded zoomed font size), so the fixture forces the same failure
 *  deterministically: a block that only grows once its .fit wrapper is zoomed.
 *  The engine must re-measure, lower the scale and keep the slide in its page. */
export async function checkPrintFitRemeasure(browser, base, diagnostics = null) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  try {
    if (diagnostics) await diagnostics.attach(ctx, 'print-fit-remeasure');
    const fixture = `${base}/talks/_template/print-fit-fixture.html`;
    await ctx.route(url => url.href.startsWith(fixture), async route => {
      const template = await (await route.fetch({ url: `${base}/talks/_template/` })).text();
      const slides = `<div class="slides">
        <section id="grow" data-toc="Grow">
          <h2 class="slide-title">A slide that grows under zoom</h2>
          <div class="block" style="height:100px;background:#ddd"></div>
          <div class="grow" style="background:#bbb"></div>
        </section>
      </div>`;
      const body = template
        .replace(/<div class="slides">[\s\S]*?<\/div>\s*<\/div>\s*<!-- reveal\.js core/, `${slides}</div>\n<!-- reveal.js core`)
        .replace('</style>', '.grow{height:0}.fit[style*="zoom"] .grow{height:120px}</style>');
      await route.fulfill({ status: 200, contentType: 'text/html', body });
    });
    await ctx.route('**/*', route => route.request().url().startsWith(`${base}/`) ? route.fallback() : route.abort());
    const page = await ctx.newPage();
    await page.goto(`${fixture}?print-pdf`);
    await page.evaluate(() => window.DeckRuntime.ready);
    // Reveal's print layout moves each slide into a detached .pdf-page, yields a
    // frame and only then attaches the pages (pdf-ready); `ready` can resolve in
    // between, when #grow is briefly out of the document.
    await page.waitForFunction(() => document.querySelector('.reveal .pdf-page #grow'));
    await page.evaluate(() => window.DeckRuntime.settle());
    const result = await page.evaluate(async () => {
      const slide = document.getElementById('grow');
      const css = getComputedStyle(slide);
      const title = slide.querySelector('.slide-title');
      const block = slide.querySelector('.block');
      // Size the block so the unzoomed slide overflows its safe area by about 4%:
      // the first scale lands near 0.96, then the zoom-only block adds 120px.
      const safeH = slide.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom);
      const used = block.offsetTop + block.offsetHeight - title.offsetTop + parseFloat(getComputedStyle(title).marginTop);
      block.style.height = `${100 + safeH * 1.04 - used}px`;
      await window.DeckRuntime.settle();
      const fit = slide.querySelector(':scope > .fit');
      const scale = slide.getBoundingClientRect().height / slide.offsetHeight || 1;
      const limit = slide.getBoundingClientRect().bottom - parseFloat(css.paddingBottom) * scale;
      const bottom = Math.max(...[...(fit || slide).children].map(child => child.getBoundingClientRect().bottom));
      return { fitted: !!fit, zoom: fit && fit.style.zoom, dataFit: slide.getAttribute('data-fit'), overrun: (bottom - limit) / scale };
    });
    assert.ok(result.fitted && result.zoom, `print fixture was not zoom-fitted: ${JSON.stringify(result)}`);
    assert.ok(result.overrun <= 3, `print fit overran the safe area by ${result.overrun.toFixed(1)}px at ×${result.dataFit} (re-measure after zoom)`);
    assert.ok(Number(result.dataFit) < 0.9, `data-fit should report the corrected scale, got ×${result.dataFit}`);
    return `a slide that grows under zoom is measured again and kept in its page (×${result.dataFit})`;
  } finally {
    await ctx.close();
  }
}
