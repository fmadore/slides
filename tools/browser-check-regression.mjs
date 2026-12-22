#!/usr/bin/env node
/** browser-check must fail on each fault below, name it, and still finish: a
 *  small site with one fault per page is checked once, and its log read. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkArgs } from './lib/args.mjs';

checkArgs(process.argv.slice(2));
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const root = mkdtempSync(join(tmpdir(), 'slides-check-regression-'));
const write = (name, content) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), content); };
const CITATION = `<p id="cite-reference">Author, A. “A talk long enough to cite.” Presentation, 2026.</p>
  <button data-copy="cite-reference" data-copied="Copied" hidden>Copy reference</button>
  <pre id="cite-bibtex">@misc{author2026talk}</pre><button data-copy="cite-bibtex" data-copied="Copied" hidden>Copy BibTeX</button>
  <script src="../../shared/reader.js" defer></script>`;
const reader = (body, citation = CITATION) => `<!doctype html><html lang="en"><title>Reader</title><main><h1>Reader</h1>
  <section class="reader-slide" aria-labelledby="s1"><h2 id="s1">Section</h2><p>Text.</p>${body}</section>${citation}</main></html>`;
const page = title => `<!doctype html><html lang="en"><title>${title}</title><main><h1>${title}</h1></main></html>`;
let failures = 0;
function check(name, action) {
  try { action(); console.log(`ok    ${name}`); }
  catch (error) { failures += 1; console.error(`FAIL  ${name}: ${error.message}`); }
}
try {
  cpSync(join(REPO, 'shared'), join(root, 'shared'), { recursive: true });
  const poster = readFileSync(join(REPO, 'posters/_template/index.html'), 'utf8');
  const deck = readFileSync(join(REPO, 'talks/_template/index.html'), 'utf8');
  const qr = readFileSync(join(REPO, 'posters/_template/assets/qr-poster.png'));

  write('posters/damaged/index.html', poster);
  write('posters/damaged/assets/qr-poster.png', 'not an image');
  write('posters/damaged/read.html', reader('<a href="#nowhere">Broken anchor</a><img src="assets/gone.png" alt="Gone" loading="lazy">'));
  write('posters/unread/index.html', poster);
  write('posters/unread/assets/qr-poster.png', qr);
  write('talks/damaged/index.html', deck);
  write('talks/damaged/assets/qr-slides.png', 'not an image');
  write('talks/damaged/read.html', reader(''));
  // Rejects without an unhandled rejection, so no page error reports it too.
  write('talks/dead/index.html', `${page('Dead')}<script>window.Reveal={isReady:()=>true};window.DeckRuntime={ready:{then:(_, reject)=>reject(new Error('engine failed to boot'))}}</script>`);
  write('talks/dead/read.html', reader('<script>0</script>', ''));
  write('index.html', page('Archive').replace('</main>', '<ol><li class="talk"><a href="talks/damaged/">Damaged</a></li><li class="talk"><a href="talks/retired/">Retired</a></li></ol></main>'));
  write('404.html', page('Not found'));

  const artifacts = join(root, 'artifacts');
  const result = spawnSync(process.execPath, [join(REPO, 'tools/browser-check.mjs'), '--root', root, '--artifacts', artifacts], { encoding: 'utf8', timeout: 180000 });
  const log = result.stdout;
  const reported = (where, pattern) => assert.ok(log.split('\n').some(line => line.startsWith(`FAIL  ${where}: `) && pattern.test(line)), `not reported:\n${log}`);

  check('the run ends with a count and a failing status, whatever a page does', () => {
    assert.equal(result.status, 1, result.stderr);
    assert.match(log, /\nbrowser-check: \d+ failure\(s\)\n$/);
    assert.equal(result.stderr, '');
  });
  check('a deck that never boots is one failure, with evidence kept, and stops nothing else', () => {
    reported('talks/dead', /engine failed to boot/);
    assert.match(log, /^ok {4}contrast probe/m);
    assert.ok(readdirSync(artifacts).some(name => name.endsWith('.trace.zip')), 'no trace kept');
    assert.ok(readdirSync(artifacts).some(name => name.endsWith('.png')), 'no screenshot kept');
  });
  check('an image that answers 200 but decodes to nothing fails, in decks and posters', () => {
    reported('talks/damaged', /image shows nothing: #1\.0 assets\/qr-slides\.png/);
    reported('posters/damaged', /image shows nothing: assets\/qr-poster\.png/);
    assert.doesNotMatch(log, /^FAIL {2}posters\/unread: image/m);
  });
  check('poster reading editions are held to the same checks as talks', () => {
    reported('posters/unread/read.html', /reading edition missing/);
    reported('posters/damaged/read.html', /broken content links: #nowhere/);
    reported('posters/damaged/read.html', /unreadable local figures: assets\/gone\.png/);
    reported('talks/dead/read.html', /interactive runtime or private note markup/);
    reported('talks/dead/read.html', /the citation is missing/);
    assert.match(log, /^ok {4}talks\/damaged\/read\.html/m);
  });
  check('the landing page must list what is published, and nothing else', () => {
    reported('index.html', /talk dead has no row/);
    reported('index.html', /poster unread is not linked from any row/);
    reported('index.html', /row 2 is no published talk or poster \(talks\/retired\)/);
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`browser-check regression: ${failures ? `${failures} failure(s)` : 'passed'}`);
process.exitCode = failures ? 1 : 0;
