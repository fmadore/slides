import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { syncExtras } from './sync-extras-cache.mjs';

test('restoration cannot republish removed decks or arbitrary cached files', t => {
  const folder = mkdtempSync(join(tmpdir(), 'slides-cache-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const root = join(folder, 'site'), cache = join(folder, 'cache');
  for (const [base, slug] of [[root, 'current'], [cache, 'current'], [cache, 'removed']]) mkdirSync(join(base, 'talks', slug), { recursive: true });
  writeFileSync(join(root, 'talks/current/index.html'), 'current');
  writeFileSync(join(cache, 'talks/current/slides.pdf'), 'pdf');
  writeFileSync(join(cache, 'talks/current/private.txt'), 'never copy');
  writeFileSync(join(cache, 'talks/removed/slides.pdf'), 'old');
  assert.equal(syncExtras({ root, cache }), 1);
  assert.equal(readFileSync(join(root, 'talks/current/slides.pdf'), 'utf8'), 'pdf');
  assert.equal(existsSync(join(root, 'talks/current/private.txt')), false);
  assert.equal(existsSync(join(root, 'talks/removed')), false);
  syncExtras({ root, cache, save: true });
  assert.equal(existsSync(join(cache, 'talks/removed/slides.pdf')), false);
  assert.equal(readFileSync(join(cache, 'talks/current/private.txt'), 'utf8'), 'never copy');
});

test('posters travel through the cache as decks do, with their own outputs', t => {
  const folder = mkdtempSync(join(tmpdir(), 'slides-cache-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const root = join(folder, 'site'), cache = join(folder, 'cache');
  const outputs = ['poster.pdf', 'social-card.png', '.extras-hash', 'export-evidence.json'];
  for (const path of ['site/talks', 'site/posters/current', 'site/posters/_draft', 'cache/posters/removed']) mkdirSync(join(folder, path), { recursive: true });
  for (const slug of ['current', '_draft']) writeFileSync(join(root, 'posters', slug, 'index.html'), slug);
  for (const slug of ['current', '_draft']) for (const name of [...outputs, 'slides.pdf', 'private.txt']) writeFileSync(join(root, 'posters', slug, name), `${slug} ${name}`);
  writeFileSync(join(cache, 'posters/removed/poster.pdf'), 'old');
  assert.equal(syncExtras({ root, cache, save: true }), outputs.length);
  assert.deepEqual(readdirSync(join(cache, 'posters/current')).sort(), [...outputs].sort());
  assert.equal(existsSync(join(cache, 'posters/_draft')), false);
  assert.equal(existsSync(join(cache, 'posters/removed/poster.pdf')), false);

  for (const name of outputs) rmSync(join(root, 'posters/current', name));
  writeFileSync(join(cache, 'posters/removed/poster.pdf'), 'old');
  assert.equal(syncExtras({ root, cache }), outputs.length);
  for (const name of outputs) assert.equal(readFileSync(join(root, 'posters/current', name), 'utf8'), `current ${name}`);
  assert.equal(existsSync(join(root, 'posters/removed')), false);
});

test('cache output symlinks are rejected', t => {
  const folder = mkdtempSync(join(tmpdir(), 'slides-cache-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const root = join(folder, 'site'), cache = join(folder, 'cache');
  for (const base of [root, cache]) mkdirSync(join(base, 'talks/current'), { recursive: true });
  writeFileSync(join(root, 'talks/current/index.html'), 'current');
  writeFileSync(join(folder, 'secret'), 'secret');
  symlinkSync(join(folder, 'secret'), join(cache, 'talks/current/slides.pdf'));
  assert.throws(() => syncExtras({ root, cache }), /unsafe cached output/);
});

test('saving never follows a dangling destination symlink outside the cache', t => {
  const folder = mkdtempSync(join(tmpdir(), 'slides-cache-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const root = join(folder, 'site'), cache = join(folder, 'cache');
  for (const base of [root, cache]) mkdirSync(join(base, 'talks/current'), { recursive: true });
  writeFileSync(join(root, 'talks/current/index.html'), 'current');
  writeFileSync(join(root, 'talks/current/slides.pdf'), 'pdf');
  const outside = join(folder, 'outside.pdf');
  symlinkSync(outside, join(cache, 'talks/current/slides.pdf'));
  assert.throws(() => syncExtras({ root, cache, save: true }), /unsafe output target/);
  assert.equal(existsSync(outside), false);
  assert.throws(() => syncExtras({ root, cache: join(root, 'nested') }), /must be separate/);
});
