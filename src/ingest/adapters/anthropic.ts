import { load } from 'cheerio';
import type { NormalizedItem } from '../../shared/types';
import { extractImages, firstSentences, hashText, stripHtml } from '../../shared/html';
import { fetchText } from '../fetch';
import { isWithinRecentWindow } from '../time-window';
import { BLOG_WINDOW_MS, blogArticleUrl, enrichBlogItems } from './blogs';

export const ANTHROPIC_ORIGIN = 'https://www.anthropic.com';
const SECTIONS = ['news', 'engineering'] as const;

function parsePublicationDate(raw: string): number {
  const value = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(`${value}T00:00:00Z`);
  // A date without an offset must not depend on the runner's time zone.
  if (/^[A-Za-z]{3,9} \d{1,2}, \d{4}$/.test(value)) return Date.parse(`${value} 00:00:00 GMT`);
  return value ? Date.parse(value) : Number.NaN;
}

export function parseAnthropicListing(html: string, section: typeof SECTIONS[number], now = Date.now()): NormalizedItem[] {
  const $ = load(html);
  const items = new Map<string, NormalizedItem>();
  let recognized = 0;
  $('main a').each((_, element) => {
    const link = $(element);
    const heading = link.parent().is('h2,h3,h4') ? link.parent() : link.find('h2,h3,h4').first();
    if (!heading.length) return;
    const href = link.attr('href');
    if (!href || href.startsWith('#')) return;
    const url = blogArticleUrl(href, ANTHROPIC_ORIGIN);
    if (!url || new URL(url).pathname === `/${section}`) return;
    // Dates sit beside the link in cards, carousels and news table rows.
    // Stop at the closest shared container, before reaching a whole list.
    let container = link;
    for (let depth = 0; depth < 6 && !container.find('time').length; depth++) {
      const parent = container.parent();
      if (!parent.length || parent.is('main,body,section,ul')) return;
      container = parent;
    }
    const time = container.find('time').first();
    if (!time.length) return;
    recognized++;
    const publishedAt = parsePublicationDate(time.attr('datetime') || time.text());
    if (!isWithinRecentWindow(publishedAt, now, BLOG_WINDOW_MS)) return;
    const title = heading.text().trim();
    if (!title) return;
    const body = container.find('p').filter((_, p) => !$(p).closest('header').length)
      .map((_, p) => stripHtml($.html(p))).get().join('\n\n').slice(0, 2_000);
    const previous = items.get(url);
    if (previous && (previous.body?.length ?? 0) >= body.length) return;
    items.set(url, {
      source: 'anthropic', externalId: url, title, url, publishedAt,
      body, brief: firstSentences(body, 220), metrics: {},
      images: extractImages($.html(container), ANTHROPIC_ORIGIN),
      extra: { category: section === 'news' ? 'News' : 'Engineering', timeSource: 'post' },
      contentHash: hashText(`${title}\n${body}\n${url}`),
    });
  });
  if (!recognized) throw new Error(`Anthropic ${section} returned an unexpected article listing`);
  return [...items.values()];
}

export async function fetchAnthropic(now = Date.now()): Promise<NormalizedItem[]> {
  const results = await Promise.allSettled(SECTIONS.map(async (section) =>
    parseAnthropicListing(await fetchText(`${ANTHROPIC_ORIGIN}/${section}`), section, now)));
  const items = new Map<string, NormalizedItem>();
  let successes = 0;
  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') {
      console.warn(`[anthropic] ${SECTIONS[index]} failed: ${String(result.reason)}`);
      continue;
    }
    successes++;
    for (const item of result.value) {
      const previous = items.get(item.url);
      items.set(item.url, previous ? {
        ...((previous.body?.length ?? 0) >= (item.body?.length ?? 0) ? previous : item),
        extra: { ...previous.extra, categories: ['News', 'Engineering'] },
      } : item);
    }
  }
  if (!successes) throw new Error('Anthropic News and Engineering both failed');
  return enrichBlogItems([...items.values()], now);
}
