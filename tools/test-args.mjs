import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkArgs, intArg, listArg, selection, valueArg } from './lib/args.mjs';

test('argument helpers validate missing and invalid values', () => {
  assert.equal(valueArg(['--root', 'site'], '--root'), 'site');
  assert.equal(valueArg([], '--root', 'repo'), 'repo');
  assert.throws(() => valueArg(['--root'], '--root'), /requires a value/);
  assert.equal(intArg(['--concurrency', '3'], '--concurrency', 1), 3);
  assert.throws(() => intArg(['--concurrency', '0'], '--concurrency', 1), /positive integer/);
  for (const value of ['1.5', '3junk', '-2', '1e3', ' 3', '9007199254740992']) {
    assert.throws(() => intArg(['--concurrency', value], '--concurrency', 1), /positive integer/);
  }
  assert.deepEqual(listArg(['--decks', 'a, b'], '--decks'), ['a', 'b']);
  assert.equal(listArg([], '--decks'), null);
  assert.throws(() => listArg(['--decks', 'a,,b'], '--decks'), /empty slug/);
});

test('unknown options, stray words and missing values are rejected', () => {
  const spec = { valued: ['--root', '--decks'], flags: ['--force'] };
  assert.deepEqual(checkArgs(['--root', 'x', '--force'], spec), ['--root', 'x', '--force']);
  assert.throws(() => checkArgs(['--deck', 'x'], spec), /unknown argument: --deck/);
  assert.throws(() => checkArgs(['x'], spec), /unknown argument: x/);
  assert.throws(() => checkArgs(['--root', '--force'], spec), /--root requires a value/);
  // The second of two spellings is checked too, not only the first.
  assert.throws(() => checkArgs(['--root', 'a', '--root'], spec), /--root requires a value/);
});

test('naming decks skips posters and the other way round; naming neither covers both', () => {
  assert.deepEqual(selection([]), { decks: null, posters: null });
  assert.deepEqual(selection(['--decks', 'a']), { decks: ['a'], posters: [] });
  assert.deepEqual(selection(['--posters', 'p']), { decks: [], posters: ['p'] });
  assert.deepEqual(selection(['--decks', 'a', '--posters', 'p']), { decks: ['a'], posters: ['p'] });
});

test('every tool refuses an option it does not know, before starting a browser', () => {
  for (const tool of ['browser-check', 'browser-check-regression', 'browser-export-regression', 'browser-pipeline', 'browser-smoke', 'build-shared',
    'capture-visual', 'contact-sheet', 'export-pdf', 'sync-extras-cache', 'validate', 'visual-diff']) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL(`./${tool}.mjs`, import.meta.url)), '--no-such-option'], { encoding: 'utf8', timeout: 20000 });
    assert.notEqual(result.status, 0, tool);
    assert.match(result.stderr, /unknown argument: --no-such-option/, tool);
  }
});
