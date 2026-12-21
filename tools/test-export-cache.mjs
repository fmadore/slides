import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { extrasHash, reusableEvidence, reusableExtras, sharedInputs, trackInputs } from './lib/export-cache.mjs';
import { CACHE_DEPENDENCIES, exportDeck } from './lib/export-deck.mjs';
import { POSTER_CACHE_DEPENDENCIES, exportPoster } from './lib/export-poster.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function write(root, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), content);
  }
}

const lock = (playwright, axe = '1.0.0') => JSON.stringify({ packages: {
  'node_modules/playwright': { version: playwright }, 'node_modules/axe-core': { version: axe } } });

/** A repository with one deck and one poster, and shared files of every kind. */
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'slides-cache-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  write(root, {
    'shared/theme.css': '@import "fonts/fonts.css"', 'shared/deck.js': 'deck', 'shared/poster.css': '@import "fonts/fonts.css"',
    'shared/poster.js': 'poster', 'shared/reader.css': 'reader', 'shared/fonts/fonts.css': 'url(a.woff2)', 'shared/fonts/a.woff2': 'font',
    'shared/logo.svg': '<svg/>', 'shared/assets/used.png': 'used', 'shared/assets/unused.png': 'unused',
    'shared/brands/zmo/zmo.css': 'url(./logo.png)', 'shared/brands/zmo/logo.png': 'zmo', 'shared/reveal/reveal.js': 'reveal',
    'talks/demo/index.html': '<link href="../../shared/theme.css"><script src="../../shared/deck.js"></script><script src="../../shared/reveal/reveal.js"></script><img src="../../shared/assets/used.png">',
    'talks/demo/assets/image.png': 'image', 'talks/demo/read.html': 'reading edition',
    'posters/demo/index.html': '<link href="../../shared/poster.css"><script src="../../shared/poster.js"></script>',
    'posters/demo/assets/qr.png': 'qr', 'posters/demo/read.html': 'reading edition',
    'tools/export-pdf.mjs': 'export {}', 'package-lock.json': lock('1.0.0'),
  });
  return root;
}
const hashOf = (root, collection, extra = {}) =>
  extrasHash({ collection, root, repo: root, slug: 'demo', dependencyFiles: ['tools/export-pdf.mjs'], ...extra });

/** Which of the two pages a change to `name` re-exports. */
function invalidates(root, name, content = 'changed') {
  const before = [hashOf(root, 'talks'), hashOf(root, 'posters')];
  write(root, { [name]: content });
  const after = [hashOf(root, 'talks'), hashOf(root, 'posters')];
  return [before[0] !== after[0] && 'deck', before[1] !== after[1] && 'poster'].filter(Boolean).join('+') || 'nothing';
}

test('a change re-exports the pages that can show it, and only those', t => {
  const root = fixture(t);
  const cases = {
    'talks/demo/index.html': 'deck', 'talks/demo/assets/image.png': 'deck', 'talks/demo/read.html': 'nothing',
    'posters/demo/index.html': 'poster', 'posters/demo/assets/qr.png': 'poster', 'posters/demo/read.html': 'nothing',
    'tools/export-pdf.mjs': 'deck+poster', 'shared/fonts/a.woff2': 'deck+poster', 'shared/fonts/fonts.css': 'deck+poster',
    'shared/logo.svg': 'deck+poster', 'shared/reader.css': 'nothing', 'shared/assets/unused.png': 'nothing',
    'shared/brands/zmo/zmo.css': 'nothing', 'shared/something-new.js': 'deck+poster',
    'package.json': 'nothing',
  };
  for (const [name, expected] of Object.entries(cases)) {
    // A page keeps its references, or the rows after it would test another page.
    const kept = name.endsWith('index.html') ? `${readFileSync(join(root, name), 'utf8')}<p>more` : 'changed';
    assert.equal(invalidates(root, name, kept), expected, name);
  }
  assert.equal(invalidates(root, 'shared/assets/used.png'), 'deck');
  assert.equal(invalidates(root, 'shared/reveal/reveal.js'), 'deck');
  assert.equal(invalidates(root, 'shared/theme.css'), 'deck');
  assert.equal(invalidates(root, 'shared/deck.js'), 'deck');
  assert.equal(invalidates(root, 'shared/poster.css'), 'poster');
  assert.equal(invalidates(root, 'shared/poster.js'), 'poster');
  assert.equal(invalidates(root, 'package-lock.json', lock('1.0.0', '2.0.0')), 'nothing', 'axe does not render');
  assert.equal(invalidates(root, 'package-lock.json', lock('2.0.0')), 'deck+poster', 'Playwright does');
});

test('a brand skin becomes an input, logos included, once a page or a shared file names it', t => {
  const root = fixture(t), shared = join(root, 'shared'), deck = join(root, 'talks/demo');
  assert.ok(!sharedInputs(shared, deck).includes('brands/zmo/logo.png'));
  write(root, { 'talks/demo/index.html': '<link href="../../shared/brands/zmo/zmo.css">' });
  assert.ok(sharedInputs(shared, deck).includes('brands/zmo/logo.png'));
  write(root, { 'talks/demo/index.html': '<link href="../../shared/theme.css">', 'shared/theme.css': 'url(assets/unused.png)' });
  assert.ok(sharedInputs(shared, deck).includes('assets/unused.png'), 'through theme.css');
});

test('options, the page name, added and renamed files invalidate; generated files do not', t => {
  const root = fixture(t);
  assert.notEqual(hashOf(root, 'talks', { options: { snapshots: true } }), hashOf(root, 'talks', { options: { snapshots: false } }));
  const before = hashOf(root, 'talks');
  assert.equal(hashOf(root, 'talks'), before, 'stable');
  for (const name of ['slides.pdf', 'social-card.png', '.extras-hash', 'export-evidence.json']) write(root, { [`talks/demo/${name}`]: 'generated' });
  assert.equal(hashOf(root, 'talks'), before);
  rmSync(join(root, 'talks/demo/assets/image.png'));
  write(root, { 'talks/demo/assets/renamed.png': 'image' });
  assert.notEqual(hashOf(root, 'talks'), before);
});

test('a page that loads a file the hash leaves out fails instead of caching a stale export', t => {
  const root = fixture(t);
  let request;
  const check = trackInputs({ on: (name, handler) => { request = url => handler({ url: () => url }); } },
    { base: 'http://localhost:1', root, collection: 'talks', slug: 'demo' });
  for (const path of ['/talks/demo/', '/talks/demo/?print-pdf', '/talks/demo/assets/a%20b.png', '/talks/demo/assets/100%.png', '/shared/theme.css', '/shared/fonts/a.woff2', '/favicon.ico']) request(`http://localhost:1${path}`);
  request('https://elsewhere.example/shared/assets/unused.png');
  assert.doesNotThrow(check);
  request('http://localhost:1/shared/assets/unused.png');
  request('http://localhost:1/talks/other/assets/figure.png');
  assert.throws(check, /does not track \/shared\/assets\/unused\.png, \/talks\/other\/assets\/figure\.png/);
});

test('every module an export runs is one of its hash inputs', () => {
  const reach = (name, seen = new Set()) => {
    if (seen.has(name)) return seen;
    seen.add(name);
    for (const [, path] of readFileSync(join(REPO, name), 'utf8').matchAll(/from '(\.[^']+)'/g)) reach(posix.join(posix.dirname(name), path), seen);
    return seen;
  };
  // export-pdf.mjs itself, and the server and browser launch it takes from runtime.mjs.
  const inputs = name => [...new Set(['tools/export-pdf.mjs', ...reach(name), ...reach('tools/lib/runtime.mjs')])].sort();
  assert.deepEqual([...CACHE_DEPENDENCIES].sort(), inputs('tools/lib/export-deck.mjs'));
  assert.deepEqual([...POSTER_CACHE_DEPENDENCIES].sort(), inputs('tools/lib/export-poster.mjs'));
});

test('temporary frame failures expire; anything malformed or from the future is not reused', () => {
  const now = Date.now();
  const evidence = { version: 1, createdAt: new Date(now).toISOString(), frames: [{ captured: false }] };
  assert.equal(reusableEvidence(evidence, now), true);
  assert.equal(reusableEvidence(evidence, now + 3600001), false);
  assert.equal(reusableEvidence({ ...evidence, frames: [{ captured: true }] }, now + 3600001), true);
  assert.equal(reusableEvidence(null), false);
  assert.equal(reusableEvidence({ ...evidence, createdAt: 'invalid' }), false);
  assert.equal(reusableEvidence({ ...evidence, createdAt: new Date(now + 1000).toISOString() }, now), false);
  assert.equal(reusableEvidence({ ...evidence, frames: [{ captured: true, status: 503 }] }, now + 3600001), false);
});

test('a previous export is reused only whole and for the same inputs', t => {
  const root = fixture(t), dir = join(root, 'posters/demo');
  const evidence = { version: 1, createdAt: new Date().toISOString(), sourceDigest: 'abc' };
  const outputs = ['poster.pdf', 'social-card.png'];
  const complete = { 'poster.pdf': 'pdf', 'social-card.png': 'png', '.extras-hash': 'abc', 'export-evidence.json': JSON.stringify(evidence) };
  write(dir, complete);
  assert.deepEqual(reusableExtras(dir, 'abc', outputs), evidence);
  assert.equal(reusableExtras(dir, 'other', outputs), null);
  for (const [name, damaged] of [['.extras-hash', 'other'], ['export-evidence.json', '{'], ['export-evidence.json', JSON.stringify({ ...evidence, sourceDigest: 'other' })]]) {
    write(dir, { [name]: damaged });
    assert.equal(reusableExtras(dir, 'abc', outputs), null, `${name}: ${damaged}`);
    write(dir, complete);
  }
  for (const name of Object.keys(complete)) {
    rmSync(join(dir, name));
    assert.equal(reusableExtras(dir, 'abc', outputs), null, `without ${name}`);
    write(dir, complete);
  }
});

test('deck and poster exports return their cached files without opening a page', async t => {
  const root = fixture(t);
  const browser = { version: () => '1', newContext: async () => { throw new Error('opened a page'); } };
  const common = { browser, root, repo: root, base: 'http://unused.example', slug: 'demo', log: { log() {}, warn() {} } };
  for (const [collection, exporter, dependencyFiles, options, pdf] of [
    ['talks', exportDeck, CACHE_DEPENDENCIES, { frameSnapshots: true, frameTimeoutMs: 12000, browser: '1' }, 'slides.pdf'],
    ['posters', exportPoster, POSTER_CACHE_DEPENDENCIES, { browser: '1' }, 'poster.pdf'],
  ]) {
    const hash = hashOf(root, collection, { dependencyFiles, options });
    write(join(root, collection, 'demo'), { [pdf]: 'pdf', 'social-card.png': 'png', '.extras-hash': hash,
      'export-evidence.json': JSON.stringify({ version: 1, createdAt: new Date().toISOString(), sourceDigest: hash }) });
    assert.equal((await exporter(common)).cached, true, collection);
    await assert.rejects(exporter({ ...common, force: true }), /opened a page/, `${collection}: --force`);
    write(root, { [`${collection}/demo/assets/new.png`]: 'new' });
    await assert.rejects(exporter(common), /opened a page/, `${collection}: changed source`);
  }
});
