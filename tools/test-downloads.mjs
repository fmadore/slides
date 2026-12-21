import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG } from 'pngjs';
import { deckPdfProblems, posterDownloadProblems, socialCardProblems } from './lib/downloads.mjs';

const pdf = pages => Buffer.from(`%PDF-1.4\n${'<</Type /Page\n>>\n'.repeat(pages)}<</Type /Pages>>\n%%EOF\n`);

test('a deck PDF is complete and has one page per slide', () => {
  assert.deepEqual(deckPdfProblems(pdf(3), 3), []);
  assert.match(deckPdfProblems(pdf(2), 3)[0], /2 pages for 3 slides/);
  assert.match(deckPdfProblems(Buffer.alloc(0), 3)[0], /not a complete PDF \(0 bytes\)/);
  assert.match(deckPdfProblems(pdf(3).subarray(0, 30), 3)[0], /not a complete PDF/, 'truncated');
  assert.match(deckPdfProblems(Buffer.from('<!doctype html>'), 3)[0], /not a complete PDF/);
  assert.match(posterDownloadProblems(Buffer.alloc(0), 'a0-portrait')[0], /not a complete PDF/);
  assert.match(posterDownloadProblems(pdf(2), 'a0-portrait').join(), /emitted 2 pages/);
});

test('a social card decodes at its published size and shows something', () => {
  const card = new PNG({ width: 1280, height: 720 });
  card.data.fill(255);
  assert.match(socialCardProblems(PNG.sync.write(card))[0], /flat colour/);
  card.data[4000] = 0;
  assert.deepEqual(socialCardProblems(PNG.sync.write(card)), []);
  assert.match(socialCardProblems(PNG.sync.write(new PNG({ width: 2, height: 2 })))[0], /2×2, not 1280×720/);
  assert.match(socialCardProblems(Buffer.alloc(0))[0], /not a readable PNG/);
});
