/** Facts read straight from the PDFs Chromium writes, without a PDF library. */
import { inflateSync } from 'node:zlib';

export function pdfPageCount(pdf) {
  return (pdf.toString('latin1').match(/\/Type[\s]*\/Page[^s]/g) || []).length;
}

/** Page sizes in points, one [width, height] per MediaBox. */
export function pdfPageSizes(pdf) {
  return [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[([^\]]*)\]/g)].map(match => {
    const [x0, y0, x1, y1] = match[1].trim().split(/\s+/).map(Number);
    return [x1 - x0, y1 - y0];
  });
}

/** Points printed per CSS pixel on the first page: 0.75 at true size. When
 *  content is wider than its page Chromium shrinks the whole page to fit and
 *  reports nothing, so a sheet can sit in one corner of a correctly sized page.
 *  The scale is the product of the two matrices that open the content stream;
 *  null when the stream does not start that way. */
export function pdfPrintScale(pdf) {
  const text = pdf.toString('latin1');
  const reference = /\/Contents\s+(\d+) 0 R/.exec(text)?.[1];
  const object = reference ? text.search(new RegExp(`(?:^|\\n)${reference} 0 obj`)) : -1;
  if (object < 0) return null;
  const start = /stream\r?\n/g;
  start.lastIndex = object;
  if (!start.exec(text)) return null;
  const end = text.indexOf('endstream', start.lastIndex);
  let content;
  try { content = inflateSync(pdf.subarray(start.lastIndex, end)).toString('latin1'); } catch { return null; }
  const number = '(-?[\\d.]+)';
  const matrix = `${number} 0 0 -?[\\d.]+ ${number} ${number} cm`;
  const match = new RegExp(`^${matrix}\\s+q\\s+${matrix}`).exec(content);
  return match ? Number(match[1]) * Number(match[4]) : null;
}
