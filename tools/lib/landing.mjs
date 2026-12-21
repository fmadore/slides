/** The archive on the landing page, compared with what the site publishes. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCollection } from './runtime.mjs';

/** Published slugs: the manifest where it exists (the source tree), else the
 *  folders (a publication build carries no manifests). */
export function publishedSlugs(root, collection) {
  const manifest = join(root, collection, `${collection}.json`);
  if (!existsSync(manifest)) return listCollection(root, collection, { includeDrafts: false });
  return JSON.parse(readFileSync(manifest, 'utf8'))[collection].map(record => record.slug);
}

/** `rows` holds, for each archive row, the pages it links to, its own first:
 *  every talk needs a row of its own, a poster may be a link on its talk's row
 *  instead, and no row may point at something unpublished or listed twice. */
export function landingProblems(rows, { talks, posters }) {
  const pages = [...talks.map(slug => `talks/${slug}`), ...posters.map(slug => `posters/${slug}`)];
  const own = rows.map(links => links[0]);
  return [
    ...talks.filter(slug => !own.includes(`talks/${slug}`)).map(slug => `talk ${slug} has no row`),
    ...posters.filter(slug => !rows.some(links => links.includes(`posters/${slug}`))).map(slug => `poster ${slug} is not linked from any row`),
    ...rows.flatMap((links, i) => (pages.includes(links[0]) ? [] : [`row ${i + 1} is no published talk or poster (${links[0] || 'no link'})`])),
    ...own.filter((page, i) => page && own.indexOf(page) !== i).map(page => `${page} has more than one row`),
  ];
}

/** In the page: the talks/<slug> and posters/<slug> each row links to. */
export const landingRows = page => page.locator('li.talk').evaluateAll(items => items.map(item =>
  [...item.querySelectorAll('a[href]')].map(link => /(?:^|\/)((?:talks|posters)\/[^/?#]+)/.exec(link.getAttribute('href'))?.[1]).filter(Boolean)));
