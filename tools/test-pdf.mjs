import assert from 'node:assert/strict';
import test from 'node:test';
import { deflateSync } from 'node:zlib';
import { PAPER_MM, posterPdfProblems } from './lib/export-poster.mjs';
import { pdfPageCount, pdfPageSizes, pdfPrintScale } from './lib/pdf.mjs';

/** A PDF laid out as Chromium writes one; `scale` is the page's fit-to-width factor. */
function pdf(mm, { pages = 1, scale = 1, content = null } = {}) {
  const [width, height] = mm.map(value => value * 72 / 25.4);
  const stream = deflateSync(Buffer.from(content ?? `.24 0 0 -.24 0 ${height} cm\nq\n${3.125 * scale} 0 0 ${3.125 * scale} 0 0 cm\n0 0 10 10 re\nf\nQ\n`));
  return Buffer.concat([Buffer.from('%PDF-1.4\n5 0 obj\n<</Filter /FlateDecode>> stream\n'), stream, Buffer.from('\nendstream\nendobj\n'),
    ...Array.from({ length: pages }, () => Buffer.from(`6 0 obj\n<</Type /Page\n/MediaBox [0 0 ${width} ${height}]\n/Contents 5 0 R>>\nendobj\n`)),
    Buffer.from('7 0 obj\n<</Type /Pages /Count 1>>\nendobj\n')]);
}

test('page count, page size and print scale are read from the file', () => {
  const sheet = pdf([841, 1189], { pages: 2 });
  assert.equal(pdfPageCount(sheet), 2);
  assert.deepEqual(pdfPageSizes(sheet).map(size => size.map(Math.round)), [[2384, 3370], [2384, 3370]]);
  assert.ok(Math.abs(pdfPrintScale(sheet) - 0.75) < 1e-9);
  assert.equal(pdfPrintScale(pdf([841, 1189], { content: 'q 1 0 0 1 0 0 cm' })), null);
  assert.equal(pdfPrintScale(Buffer.from('%PDF-1.4 nothing here')), null);
});

test('a poster PDF must be one page of its own size at full scale', () => {
  for (const [size, mm] of Object.entries(PAPER_MM)) assert.deepEqual(posterPdfProblems(pdf(mm), size), [], size);
  assert.match(posterPdfProblems(pdf([1189, 841], { pages: 2 }), 'a0-landscape').join(), /emitted 2 pages/);
  assert.match(posterPdfProblems(pdf([841, 1189]), 'a1-portrait').join(), /has a 841×1189 mm page \(expected 594×841 mm\)/);
  assert.match(posterPdfProblems(pdf([594, 841], { scale: 0.7066 }), 'a1-portrait').join(), /printed at 71% of its size/);
  assert.match(posterPdfProblems(pdf([841, 1189], { content: 'q' }), 'a0-portrait').join(), /no readable print scale/);
});
