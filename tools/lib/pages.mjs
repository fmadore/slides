/** Opening pages the same way in every browser tool. */

const local = (url, base) => url.startsWith(base) && !/^\d/.test(url.slice(base.length));

/** Abort every request that would leave `base`. `onBlocked` sees each URL. */
export async function blockExternal(target, base, onBlocked = () => {}) {
  await target.route('**/*', route => {
    const url = route.request().url();
    if (local(url, base)) return route.continue();
    onBlocked(url);
    return route.abort();
  });
}

/** A context that can only reach the local site, with failure evidence attached. */
export async function hermeticContext(browser, base, { diagnostics = null, label = 'browser', ...options } = {}) {
  const context = await browser.newContext(options);
  if (diagnostics) await diagnostics.attach(context, label);
  await blockExternal(context, base);
  return context;
}

/** Open a deck (`path` is its folder, e.g. talks/_showcase) and wait for its
 *  engine; `settle` also waits for the fit of the slide it opens on. */
export async function openDeck(page, base, path, { query = '', settle = true } = {}) {
  await page.goto(`${base}/${path}/${query}`, { waitUntil: 'load' });
  await page.waitForFunction(() => window.DeckRuntime?.ready && window.Reveal?.isReady());
  await page.evaluate(() => window.DeckRuntime.ready);
  if (settle) await page.evaluate(() => window.DeckRuntime.settle());
}

export async function openPoster(page, base, path) {
  await page.goto(`${base}/${path}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => Boolean(window.PosterRuntime?.ready));
  await page.evaluate(() => window.PosterRuntime.ready);
}

/** Load every image, lazy ones included, and return the ones that show nothing.
 *  A damaged file answers 200, so no request ever fails for it. */
export async function brokenImages(page) {
  return page.evaluate(async () => {
    await Promise.all([...document.images].map(image => {
      image.loading = 'eager';
      return image.decode().catch(() => {});
    }));
    return [...document.images].filter(image => !image.complete || image.naturalWidth === 0)
      .map(image => image.getAttribute('src') || image.alt || '(no source)');
  });
}
