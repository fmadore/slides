import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';

export const EXTRAS_CACHE_VERSION = '4';
// What the exporter writes, and the reading edition, which no export opens.
const NOT_RENDERED = new Set(['slides.pdf', 'poster.pdf', 'social-card.png', '.extras-hash', 'export-evidence.json', 'read.html']);
const TEXT = new Set(['.html', '.css', '.js', '.mjs', '.json', '.md', '.svg', '.txt']);

/** The npm packages whose code decides what an export looks like. The whole
 *  lockfile would also re-render every deck for a bump of axe or pixelmatch. */
export const RENDERING_PACKAGES = ['playwright', 'playwright-core', 'pngjs'];

function files(dir, base = dir) {
  return readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path, base) : [relative(base, path).replaceAll('\\', '/')];
  });
}

function hashFiles(hash, base, names) {
  for (const name of names) {
    hash.update(name);
    hash.update('\0');
    hash.update(readFileSync(join(base, name)));
    hash.update('\0');
  }
}

/** Shared files that only some pages load, each with the text that names it in
 *  a page (or in another shared file) that does. */
function optionalGroup(name) {
  const [folder, second] = name.split('/');
  if (folder === 'brands' && second) return `brands/${second}/`;
  if (folder === 'assets') return basename(name);
  if (folder === 'reveal') return 'reveal/';
  return ['reader.css', 'poster.css', 'poster.js', 'theme.css', 'deck.js', 'highlight.min.js'].includes(name) ? name : null;
}

const rendered = names => names.filter(name => !NOT_RENDERED.has(basename(name)));
const text = (base, names) => names.filter(name => TEXT.has(extname(name).toLowerCase()))
  .map(name => readFileSync(join(base, name), 'utf8')).join('\n');

/** The files under shared/ a page can depend on. Everything counts except an
 *  optional group (above) that neither the page's folder nor any shared file
 *  already counted mentions, comments included: when in doubt, it is an input. */
export function sharedInputs(shared, pageDir) {
  const all = files(shared);
  const wanted = new Set(all.filter(name => !optionalGroup(name)));
  let source = text(pageDir, rendered(files(pageDir))) + text(shared, [...wanted]);
  for (;;) {
    const found = all.filter(name => !wanted.has(name) && source.includes(optionalGroup(name)));
    if (!found.length) return all.filter(name => wanted.has(name));
    found.forEach(name => wanted.add(name));
    source += text(shared, found);
  }
}

/** Record what a page really loads, and name the files its hash leaves out:
 *  the export fails on one, so a page that reaches for a file in a way
 *  sharedInputs() cannot see never keeps a stale PDF. */
export function trackInputs(context, { base, root, collection, slug }) {
  const shared = new Set(sharedInputs(join(root, 'shared'), join(root, collection, slug)).map(name => `/shared/${name}`));
  const untracked = new Set();
  context.on('request', request => {
    if (!request.url().startsWith(`${base}/`)) return;
    let path = request.url().slice(base.length).split(/[?#]/, 1)[0];
    try { path = decodeURIComponent(path); } catch { /* a stray % is already literal */ }
    const own = path.startsWith(`/${collection}/${slug}/`) && !NOT_RENDERED.has(basename(path));
    if (!own && !shared.has(path) && path !== '/favicon.ico') untracked.add(path);
  });
  return () => {
    if (untracked.size) throw new Error(`the export cache does not track ${[...untracked].join(', ')} (tools/lib/export-cache.mjs)`);
  };
}

function packageVersions(repo) {
  const path = join(repo, 'package-lock.json');
  const packages = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')).packages || {} : {};
  return RENDERING_PACKAGES.map(name => {
    const entry = packages[`node_modules/${name}`];
    return [name, entry?.version ?? null, entry?.integrity ?? null];
  });
}

/** One page's inputs: its folder, the shared files it uses, the exporter's own
 *  code, the rendering packages and every option that changes the output. */
export function extrasHash({ collection, root, repo, slug, dependencyFiles = [], options = {} }) {
  const hash = createHash('sha256');
  const page = join(root, collection, slug), shared = join(root, 'shared');
  hash.update(`${collection}-extras-cache-v${EXTRAS_CACHE_VERSION}\0`);
  hash.update(JSON.stringify([Object.entries(options).sort(([a], [b]) => (a < b ? -1 : 1)), packageVersions(repo)]));
  hash.update('\0shared\0');
  hashFiles(hash, shared, sharedInputs(shared, page));
  hash.update('\0page\0');
  hashFiles(hash, page, rendered(files(page)));
  hash.update('\0tools\0');
  for (const name of [...dependencyFiles].sort()) {
    if (existsSync(join(repo, name))) hashFiles(hash, repo, [name]);
    else hash.update(`${name}\0<missing>\0`);
  }
  return hash.digest('hex');
}

/** The evidence of a previous export when it can stand for this one, else null. */
export function reusableExtras(dir, hash, outputs, now = Date.now()) {
  let evidence;
  try { evidence = JSON.parse(readFileSync(join(dir, 'export-evidence.json'), 'utf8')); } catch { return null; }
  const hashFile = join(dir, '.extras-hash');
  const current = reusableEvidence(evidence, now) && evidence.sourceDigest === hash &&
    existsSync(hashFile) && readFileSync(hashFile, 'utf8') === hash &&
    outputs.every(name => existsSync(join(dir, name)));
  return current ? evidence : null;
}

export function reusableEvidence(evidence, now = Date.now()) {
  if (!evidence || evidence.version !== 1) return false;
  const age = now - Date.parse(evidence.createdAt);
  if (!Number.isFinite(age) || age < 0) return false;
  if (evidence.frames?.some(frame => (frame.captureMode !== 'saved-view' && !frame.captured) || frame.status >= 400)) {
    return age < 60 * 60 * 1000;
  }
  return true;
}
