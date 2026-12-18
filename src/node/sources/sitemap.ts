/**
 * A sitemap (or sitemap index) and the text of its pages. Each page's title, section, tags and
 * date come from its Open Graph / article meta tags; its text from `<article>`, `<main>` or
 * `<body>`, in that order.
 */

import { XMLParser } from 'fast-xml-parser';
import { decodeEntities, htmlToText } from '../text.ts';
import type { CatalogItem } from '../types.ts';
import { compact, isoDate } from './feed.ts';

type Node = Record<string, unknown>;

/** Options for {@link loadSitemap}. */
export interface SitemapOptions {
  /** Fetches a URL's body as text (the sitemap's, and each page's). */
  fetchText: (url: string) => Promise<string>;
  /** Pages fetched at once (default 4). */
  concurrency?: number;
  /** Stop after this many pages. */
  limit?: number;
}

/** Loads the pages a sitemap (or sitemap index) lists, as catalog items. */
export async function loadSitemap(url: string, options: SitemapOptions): Promise<CatalogItem[]> {
  const concurrency = options.concurrency ?? 4;
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new RangeError(`concurrency must be a positive integer, not ${concurrency}`);
  }
  const limit = options.limit ?? Infinity;
  const pages = await sitemapUrls(url, options.fetchText, new Set(), limit);
  const selected = pages.slice(0, limit);
  const items: CatalogItem[] = new Array(selected.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < selected.length) {
      const i = next++;
      const page = selected[i]!;
      items[i] = parsePage(page.loc, await options.fetchText(page.loc), page.lastmod);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  return items;
}

async function sitemapUrls(
  url: string,
  fetchText: (url: string) => Promise<string>,
  seen: Set<string>,
  limit: number,
): Promise<{ loc: string; lastmod?: string }[]> {
  if (seen.has(url) || limit <= 0) return [];
  seen.add(url);
  const doc = new XMLParser({ isArray: (name) => name === 'url' || name === 'sitemap' }).parse(
    await fetchText(url),
  ) as Node;
  const index = doc.sitemapindex as Node | undefined;
  if (index) {
    const nested = ((index.sitemap as Node[] | undefined) ?? [])
      .map(locOf)
      .filter((loc): loc is string => loc !== undefined);
    const found: { loc: string; lastmod?: string }[] = [];
    // Stop fetching child sitemaps once the limit is met.
    for (const loc of nested) {
      if (found.length >= limit) break;
      found.push(...(await sitemapUrls(loc, fetchText, seen, limit - found.length)));
    }
    return found;
  }
  const set = doc.urlset as Node | undefined;
  if (!set) throw new Error(`${url} is not a sitemap`);
  return ((set.url as Node[] | undefined) ?? []).flatMap((u) => {
    const loc = locOf(u);
    return loc ? [compact({ loc, lastmod: u.lastmod ? String(u.lastmod) : undefined })] : [];
  });
}

function locOf(node: Node): string | undefined {
  if (node.loc === undefined || node.loc === null) return undefined;
  const loc = String(node.loc).trim();
  return loc || undefined;
}

/**
 * A page as a catalog item: title, section, tags, date and image from its Open Graph and
 * article meta tags, text from `<article>`, `<main>` or `<body>`. The id is the URL.
 */
export function parsePage(url: string, html: string, lastmod?: string): CatalogItem {
  const metaValues = new Map<string, string>();
  const tags: string[] = [];
  for (const attrs of metaTagAttrs(html)) {
    let prop: string | undefined;
    let name: string | undefined;
    let content: string | undefined;
    for (const attr of attrs.matchAll(
      /(?<=^|[\s"'])([a-zA-Z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g,
    )) {
      const key = attr[1]!.toLowerCase();
      const value = attr[2] ?? attr[3]!;
      if (key === 'property' && prop === undefined) prop = value.toLowerCase();
      else if (key === 'name' && name === undefined) name = value.toLowerCase();
      else if (key === 'content' && content === undefined) content = value;
    }
    if (content === undefined) continue;
    const decoded = decodeEntities(content);
    if (prop !== undefined) {
      if (!metaValues.has(prop)) metaValues.set(prop, decoded);
      if (prop === 'article:tag') tags.push(decoded);
    }
    if (name !== undefined && !metaValues.has(name)) {
      metaValues.set(name, decoded);
    }
  }
  const meta = (name: string): string | undefined => metaValues.get(name.toLowerCase());
  const title =
    meta('og:title') ?? htmlToText(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? '');
  const body =
    /<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html)?.[1] ??
    /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ??
    /<body\b[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ??
    html;
  const date = meta('article:published_time') ?? lastmod;
  return compact({
    // The full URL, like feeds' links: pages that differ only in their query are different items.
    id: url,
    url,
    title: title || url,
    text: htmlToText(body),
    section: meta('article:section'),
    tags: tags.length ? tags : undefined,
    date: date ? isoDate(date) : undefined,
    image: meta('og:image'),
  });
}

/**
 * Extracts the raw attribute slice of every `<meta ...>` tag in a single linear pass, ignoring
 * `<` and `>` inside quoted attribute values and stopping at an unquoted `<` for unclosed tags.
 */
function metaTagAttrs(html: string): string[] {
  const out: string[] = [];
  const open = /<meta(?=\s)/gi;
  let match: RegExpExecArray | null;
  while ((match = open.exec(html)) !== null) {
    const start = match.index + 5;
    let quote = '';
    let i = start;
    for (; i < html.length; i++) {
      const ch = html[i]!;
      if (quote) {
        if (ch === quote) quote = '';
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        out.push(html.slice(start, i));
        break;
      } else if (ch === '<') {
        // Unclosed <meta before the next tag: let the next iteration inspect it.
        i--;
        break;
      }
    }
    open.lastIndex = i + 1;
  }
  return out;
}
