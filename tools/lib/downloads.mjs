/** What is wrong with a published download, judged by its bytes: a truncated or
 *  empty file still answers 200 with the right content type. */
import { PNG } from 'pngjs';
import { posterPdfProblems } from './export-poster.mjs';
import { pdfPageCount } from './pdf.mjs';

const isPdf = bytes => bytes.subarray(0, 5).toString() === '%PDF-' && bytes.subarray(-1024).includes('%%EOF');

export function deckPdfProblems(bytes, slides) {
  if (!isPdf(bytes)) return [`is not a complete PDF (${bytes.length} bytes)`];
  const pages = pdfPageCount(bytes);
  return pages === slides ? [] : [`has ${pages} pages for ${slides} slides`];
}

export const posterDownloadProblems = (bytes, sizeKey) =>
  isPdf(bytes) ? posterPdfProblems(bytes, sizeKey) : [`is not a complete PDF (${bytes.length} bytes)`];

export function socialCardProblems(bytes) {
  let card;
  try { card = PNG.sync.read(bytes); } catch (error) { return [`is not a readable PNG (${bytes.length} bytes: ${error.message})`]; }
  if (card.width !== 1280 || card.height !== 720) return [`is ${card.width}×${card.height}, not 1280×720`];
  const first = card.data.readUInt32BE(0);
  for (let i = 4; i < card.data.length; i += 4) if (card.data.readUInt32BE(i) !== first) return [];
  return ['is a single flat colour'];
}
