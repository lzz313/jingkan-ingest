import { load } from 'cheerio';
import type { NormalizedItem } from '../../shared/types';
import { extractImages, firstSentences, hashText, stripHtml } from '../../shared/html';
import { mapLimit } from '../async';
import { fetchText } from '../fetch';
import { parseRss, parseRssDate } from '../rss';
import { isWithinRecentWindow } from '../time-window';

export const BLOG_WINDOW_MS = 7 * 24 * 60 * 60_000;
type RssBlogSource = 'cloudflare' | 'hf-blog' | 'openai';
const FEEDS: Record<RssBlogSource, string> = {
  cloudflare: 'https://blog.cloudflare.com/rss/',
  'hf-blog': 'https://huggingface.co/blog/feed.xml',
  openai: 'https://openai.com/news/rss.xml',
};
const HOSTS: Record<RssBlogSource, string> = {
  cloudflare: 'blog.cloudflare.com',
  'hf-blog': 'huggingface.co',
  openai: 'openai.com',
};
const BODY_LIMIT = 2_000;

/** A stable article URL, restricted to the publication we are ingesting. */
export function blogArticleUrl(raw: string, base: string): string | null {
  try {
    const url = new URL(raw, base);
    if (url.protocol !== 'https:' || url.hostname !== new URL(base).hostname || url.username || url.password) return null;
    url.hash = '';
    url.search = '';
    url.pathname = url.pathname.replace(/\/+$/, '');
    return url.toString();
  } catch { return null; }
}

export function parseBlogFeed(xml: string, source: RssBlogSource, now = Date.now()): NormalizedItem[] {
  const entries = parseRss(xml.replace(/<media:description\b[^>]*>[\s\S]*?<\/media:description>/gi, ''));
  const items = new Map<string, NormalizedItem>();
  for (const entry of entries) {
    const url = blogArticleUrl(entry.link, `https://${HOSTS[source]}`);
    if (!entry.link || !entry.title || !url) continue;
    // Official editorial posts have one slug. User/org and translated posts
    // have additional path segments; they are outside this English feed.
    if (source === 'hf-blog' && !/^\/blog\/[^/]+$/.test(new URL(url).pathname)) continue;
    const publishedAt = parseRssDate(entry.pubDate, Number.NaN);
    if (!isWithinRecentWindow(publishedAt, now, BLOG_WINDOW_MS)) continue;
    const body = stripHtml(entry.description || entry.content).slice(0, BODY_LIMIT);
    const externalId = entry.guid || url;
    items.set(externalId, {
      source, externalId, title: entry.title, url, publishedAt,
      body, brief: firstSentences(body, 220), author: entry.creator || undefined,
      metrics: {}, images: [...new Set([...(entry.image ? [entry.image] : []), ...extractImages(entry.description || entry.content || '', url)])],
      extra: { category: entry.categories[0], categories: entry.categories, timeSource: 'rss' },
      contentHash: hashText(`${entry.title}\n${body}\n${url}`),
    });
  }
  return [...items.values()];
}

export function parseBlogArticle(html: string, url: string) {
  const $ = load(html);
  const jsonLd: Record<string, unknown>[] = [];
  function collect(value: unknown): void {
    if (Array.isArray(value)) { value.forEach(collect); return; }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (record['@graph']) collect(record['@graph']);
    if (['Article', 'BlogPosting', 'SocialMediaPosting', 'NewsArticle'].includes(String(record['@type']))) jsonLd.push(record);
  }
  $('script[type="application/ld+json"]').each((_, script) => {
    try { collect(JSON.parse($(script).text())); } catch { /* Other structured data is optional. */ }
  });
  const metadata = jsonLd[0];
  const date = $('meta[property="article:published_time"]').attr('content') || metadata?.datePublished;
  const publishedAt = typeof date === 'string' ? parseRssDate(date, Number.NaN) : Number.NaN;
  const authors = metadata?.author;
  const author = (Array.isArray(authors) ? authors : [authors])
    .map((value: unknown) => typeof value === 'string' ? value : value && typeof value === 'object' ? (value as Record<string, unknown>).name : '')
    .filter((value): value is string => typeof value === 'string' && Boolean(value.trim())).join(', ');
  const content = $('.blog-content').first().length ? $('.blog-content').first() : $('main article').first();
  const article = content.clone();
  article.find('script, style, nav, aside, header, footer, button, figure').remove();
  // Paragraphs avoid publishing navigation, author widgets, and comments.
  const body = article.find('p').map((_, p) => stripHtml($.html(p))).get().filter(Boolean).join('\n\n').slice(0, BODY_LIMIT);
  const image = $('meta[property="og:image"]').attr('content');
  const images = image ? extractImages(`<img src="${image.replace(/"/g, '&quot;')}">`, url) : [];
  return { body, brief: firstSentences(body, 220), author, publishedAt, images };
}

export async function enrichBlogItems(items: NormalizedItem[], now: number): Promise<NormalizedItem[]> {
  const enriched = await mapLimit(items, 4, async (item) => {
    try {
      const detail = parseBlogArticle(await fetchText(item.url, { retries: 0 }), item.url);
      if (Number.isFinite(detail.publishedAt) && !isWithinRecentWindow(detail.publishedAt, now, BLOG_WINDOW_MS)) return null;
      const body = detail.body || item.body || '';
      return {
        ...item, body, brief: firstSentences(body, 220),
        author: detail.author || item.author,
        publishedAt: Number.isFinite(detail.publishedAt) ? detail.publishedAt : item.publishedAt,
        images: detail.images.length ? detail.images : item.images,
        contentHash: hashText(`${item.title}\n${body}\n${item.url}`),
      };
    } catch (error) {
      console.warn(`[${item.source}] article unavailable: ${item.url}: ${String(error)}`);
      return item;
    }
  });
  return enriched.filter((item): item is NormalizedItem => item !== null);
}

async function fetchRssBlog(source: RssBlogSource, now: number): Promise<NormalizedItem[]> {
  const xml = await fetchText(FEEDS[source], { headers: { accept: 'application/rss+xml,application/xml,text/xml' } });
  const items = parseBlogFeed(xml, source, now);
  // HF's feed contains headlines only; occasionally other feeds omit a
  // summary as well. Enrich just those items instead of refetching every page.
  const needsDetail = items.filter((item) => !item.body);
  const details = new Map((await enrichBlogItems(needsDetail, now)).map((item) => [item.externalId, item]));
  return items.flatMap((item) => item.body ? [item] : details.has(item.externalId) ? [details.get(item.externalId)!] : []);
}

export const fetchCloudflare = (now = Date.now()) => fetchRssBlog('cloudflare', now);
export const fetchHuggingFaceBlog = (now = Date.now()) => fetchRssBlog('hf-blog', now);
export const fetchOpenai = (now = Date.now()) => fetchRssBlog('openai', now);
