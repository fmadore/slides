import assert from 'node:assert/strict';
import test from 'node:test';
import { landingProblems } from './lib/landing.mjs';

const published = { talks: ['a', 'b'], posters: ['a'] };

test('a poster may have its own row or be a link on its talk’s row', () => {
  assert.deepEqual(landingProblems([['talks/a'], ['posters/a', 'talks/a'], ['talks/b']], published), []);
  assert.deepEqual(landingProblems([['talks/a', 'posters/a'], ['talks/b']], published), []);
});

test('missing, unknown and repeated rows are reported', () => {
  assert.deepEqual(landingProblems([['posters/a', 'talks/a'], ['talks/b']], published), ['talk a has no row']);
  assert.deepEqual(landingProblems([['talks/a'], ['talks/b']], published), ['poster a is not linked from any row']);
  assert.deepEqual(landingProblems([['talks/a', 'posters/a'], ['talks/b'], ['talks/gone']], published), ['row 3 is no published talk or poster (talks/gone)']);
  assert.deepEqual(landingProblems([['talks/a', 'posters/a'], ['talks/b'], ['talks/b']], published), ['talks/b has more than one row']);
  assert.deepEqual(landingProblems([], published).length, 3);
  assert.match(landingProblems([['talks/a', 'posters/a'], ['talks/b'], []], published).join(), /row 3 .*no link/);
});
