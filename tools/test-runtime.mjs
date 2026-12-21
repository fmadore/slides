import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { get } from 'node:http';
import {
  listDecks,
  listPosters,
  mapLimit,
  resolveServedPath,
  runInOrder,
  startStaticServer,
} from './lib/runtime.mjs';

test('served paths stay inside the configured root', () => {
  const root = path.resolve('fixture-root');
  assert.equal(resolveServedPath(root, '/'), path.join(root, 'index.html'));
  assert.equal(resolveServedPath(root, '/talks/demo/index.html'), path.join(root, 'talks', 'demo', 'index.html'));
  assert.equal(resolveServedPath(root, '/../secret'), null);
  assert.equal(resolveServedPath(root, '/%2e%2e/secret'), null);
  assert.equal(resolveServedPath(root, '/%E0%A4%A'), null);
});

test('deck discovery is sorted, filterable, and ignores folders without an index', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'slides-runtime-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const deck of ['2026-b', '2026-a', '_template']) {
    await mkdir(path.join(root, 'talks', deck), { recursive: true });
    await writeFile(path.join(root, 'talks', deck, 'index.html'), deck);
  }
  await mkdir(path.join(root, 'talks', 'empty'));
  assert.deepEqual(listDecks(root), ['2026-a', '2026-b', '_template']);
  assert.deepEqual(listDecks(root, { includeDrafts: false }), ['2026-a', '2026-b']);
  assert.deepEqual(listDecks(root, { only: ['2026-b'] }), ['2026-b']);
  assert.throws(() => listDecks(root, { only: ['2026-b', 'typo'] }), /unknown decks: typo/);
  assert.throws(() => listDecks(root, { only: [''] }), /unknown decks/);
  assert.throws(() => listDecks(root, { includeDrafts: false, only: ['_template'] }), /unknown decks/);
});

test('posters are listed as decks are, and a site may have none', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'slides-runtime-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  assert.deepEqual(listPosters(root), []);
  assert.throws(() => listPosters(root, { only: ['2026-a'] }), /unknown posters: 2026-a/);
  assert.throws(() => listDecks(root), /ENOENT/, 'a site without talks is a wrong --root');
  for (const slug of ['2026-b', '2026-a', '_template']) {
    await mkdir(path.join(root, 'posters', slug), { recursive: true });
    await writeFile(path.join(root, 'posters', slug, 'index.html'), slug);
  }
  await mkdir(path.join(root, 'posters', 'empty'));
  assert.deepEqual(listPosters(root), ['2026-a', '2026-b', '_template']);
  assert.deepEqual(listPosters(root, { includeDrafts: false }), ['2026-a', '2026-b']);
  assert.deepEqual(listPosters(root, { only: ['_template'] }), ['_template']);
  assert.deepEqual(listPosters(root, { only: [] }), []);
  assert.throws(() => listPosters(root, { only: ['typo'] }), /unknown posters: typo/);
  assert.throws(() => listPosters(root, { includeDrafts: false, only: ['_template'] }), /unknown posters/);
});

test('static server returns files, MIME headers, cache policy, and safe 404s', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'slides-server-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, 'index.html'), '<h1>slides</h1>');
  const site = await startStaticServer(root, { noStore: true });
  t.after(() => site.close());
  const ok = await fetch(`${site.base}/`);
  assert.equal(ok.status, 200);
  assert.match(ok.headers.get('content-type'), /^text\/html/);
  assert.equal(ok.headers.get('cache-control'), 'no-store');
  assert.equal(await ok.text(), '<h1>slides</h1>');
  assert.equal((await fetch(`${site.base}/missing`)).status, 404);
  assert.equal((await fetch(`${site.base}/%2e%2e/secret`)).status, 404);
  assert.equal((await fetch(`${site.base}/?q=a/b`)).status, 200);
  // Request targets that are no URL: these used to bring the server down.
  const raw = target => new Promise((resolve, reject) => get(site.base, { path: target, timeout: 5000 }, response => {
    response.resume();
    resolve(response.statusCode);
  }).on('timeout', function noAnswer() { this.destroy(new Error(`no answer to ${target}`)); }).on('error', reject));
  for (const target of ['//', '//?a', '///x', '//[', '/%']) assert.ok([200, 404].includes(await raw(target)), target);
  assert.equal(await raw('/'), 200, 'still serving');
});

test('mapLimit processes every value and respects its concurrency limit', async () => {
  let active = 0;
  let peak = 0;
  const seen = [];
  await mapLimit([1, 2, 3, 4, 5], 2, async value => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 5));
    seen.push(value);
    active -= 1;
  });
  assert.deepEqual(seen.sort(), [1, 2, 3, 4, 5]);
  assert.equal(peak, 2);
});

test('jobs run together but report in order, and one failure stops nothing', async () => {
  const lines = [];
  const out = { log: line => lines.push(line), warn: line => lines.push(`warn ${line}`), error: line => lines.push(`error ${line}`) };
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  const finished = [];
  const failures = await runInOrder([
    { name: 'slow', async run(log) { log.log('slow 1'); await wait(30); log.warn('slow 2'); finished.push('slow'); } },
    { name: 'broken', async run(log) { log.log('broken 1'); throw new Error('no'); } },
    { name: 'quick', async run(log) { log.log('quick 1'); finished.push('quick'); } },
  ], 3, out);
  assert.equal(failures, 1);
  assert.deepEqual(finished, ['quick', 'slow'], 'really concurrent');
  assert.deepEqual(lines, ['slow 1', 'warn slow 2', 'broken 1', 'error FAIL  broken: no', 'quick 1']);
});
