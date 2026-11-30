import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseBlogArticle, parseBlogFeed, fetchCloudflare, fetchHuggingFaceBlog, fetchOpenai, BLOG_WINDOW_MS } from '../src/ingest/adapters/blogs';
import { ANTHROPIC_ORIGIN, fetchAnthropic, parseAnthropicListing } from '../src/ingest/adapters/anthropic';
import { fixture } from './helpers';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const DATE = '2026-11-29T00:00:00Z';
function rss(entries: string): string { return `<rss><channel><title>Test publication</title>${entries}</channel></rss>`; }
function entry(url: string, date = DATE, rest = ''): string {
  return `<item><title>A model update</title><link>${url}</link><pubDate>${date}</pubDate>${rest}</item>`;
}
function listing(url: string, date = DATE, description = 'A useful engineering article.') {
  return `<main><article><header><time datetime="${date}">${date}</time></header><a href="${url}"><h3>Reliable agents</h3></a><p>${description}</p></article></main>`;
}
function detail(date = DATE) {
  return `<meta property="article:published_time" content="${date}"><meta property="og:image" content="https://assets.claude.com/cover.jpg"><script type="application/ld+json">{"@type":"Article","author":{"name":"An author"}}</script><main><article><header><p>Navigation</p></header><aside><p>Related articles</p></aside><p>A detailed explanation of how the system works.</p><footer><p>Footer</p></footer></article></main>`;
}
function stub(routes: Record<string, string | number>) {
  const fetcher = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const value = routes[url];
    return typeof value === 'string' ? new Response(value) : new Response('unavailable', { status: value ?? 404 });
  });
  vi.stubGlobal('fetch', fetcher);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  return fetcher;
}
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('official blog feeds', () => {
  it('keeps the seven-day boundary and excludes older, invalid and future dates', () => {
    const xml = rss([
      entry('https://openai.com/index/boundary', new Date(NOW - BLOG_WINDOW_MS).toISOString()),
      entry('https://openai.com/index/old', new Date(NOW - BLOG_WINDOW_MS - 1).toISOString()),
      entry('https://openai.com/index/bad', 'bad date'),
      entry('https://openai.com/index/future', new Date(NOW + 6 * 60_000).toISOString()),
    ].join(''));
    expect(parseBlogFeed(xml, 'openai', NOW).map((item) => item.url)).toEqual(['https://openai.com/index/boundary']);
  });

  it('retains only official editorial HF posts, including headline-only entries', () => {
    const xml = rss([
      entry('https://huggingface.co/blog/a-model'),
      entry('https://huggingface.co/blog/SomeUser/a-model'),
      entry('https://huggingface.co/blog/organization/a-model'),
      entry('https://huggingface.co/blog/zh/a-model'),
      entry('https://evil.example/blog/a-model'),
    ].join(''));
    const items = parseBlogFeed(xml, 'hf-blog', NOW);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ source: 'hf-blog', brief: '', url: 'https://huggingface.co/blog/a-model' });
  });

  it('reads Cloudflare authors, categories, and image enclosures without image-alt descriptions', async () => {
    const xml = rss(entry('https://blog.cloudflare.com/agents/', DATE, '<guid>agents-guid</guid><description>Actual article summary.</description><media:description>Image alt text</media:description><dc:creator>Alice</dc:creator><dc:creator>Bob</dc:creator><category>AI</category><enclosure url="https://blog.cloudflare.com/cover.png" type="image/png"/>'));
    const fetcher = stub({ 'https://blog.cloudflare.com/rss/': xml });
    const items = await fetchCloudflare(NOW);
    expect(items[0]).toMatchObject({ externalId: 'agents-guid', body: 'Actual article summary.', author: 'Alice, Bob', images: ['https://blog.cloudflare.com/cover.png'], extra: { category: 'AI' } });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('enriches a headline-only official post with article text, author and cover', async () => {
    const url = 'https://huggingface.co/blog/a-model';
    stub({ 'https://huggingface.co/blog/feed.xml': rss(entry(url)), [url]: detail() });
    const [item] = await fetchHuggingFaceBlog(NOW);
    expect(item?.brief).toContain('A detailed explanation');
    expect(item?.body).not.toMatch(/Navigation|Related articles|Footer/);
    expect(item?.author).toBe('An author');
    expect(item?.images).toEqual(['https://assets.claude.com/cover.jpg']);
  });

  it('keeps an article when detail fetch fails, without using a generic site description', async () => {
    const url = 'https://huggingface.co/blog/a-model';
    stub({ 'https://huggingface.co/blog/feed.xml': rss(entry(url)), [url]: 403 });
    const [item] = await fetchHuggingFaceBlog(NOW);
    expect(item).toMatchObject({ title: 'A model update', url, brief: '' });
    expect(parseBlogArticle('<meta name="description" content="A Blog post by Someone on Hugging Face">', url).brief).toBe('');
  });

  it('excludes a resurfaced old article using its actual publication date', async () => {
    const url = 'https://huggingface.co/blog/old';
    stub({ 'https://huggingface.co/blog/feed.xml': rss(entry(url)), [url]: detail('2026-10-01T00:00:00Z') });
    expect(await fetchHuggingFaceBlog(NOW)).toEqual([]);
  });

  it('enriches missing OpenAI summaries and leaves existing summaries alone', async () => {
    const url = 'https://openai.com/index/empty';
    const other = 'https://openai.com/index/summary';
    const fetcher = stub({ 'https://openai.com/news/rss.xml': rss(entry(url) + entry(other, DATE, '<description>Already summarized.</description>')), [url]: detail() });
    const items = await fetchOpenai(NOW);
    expect(items.map((item) => item.brief)).toEqual(['A detailed explanation of how the system works.', 'Already summarized.']);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('deduplicates repeated GUIDs and distinguishes a valid empty feed from invalid HTML', () => {
    const xml = rss(entry('https://openai.com/index/a', DATE, '<guid>a</guid>'));
    expect(parseBlogFeed(xml.replace('</channel>', entry('https://openai.com/index/a', DATE, '<guid>a</guid>') + '</channel>'), 'openai', NOW)).toHaveLength(1);
    expect(parseBlogFeed(rss(''), 'openai', NOW)).toEqual([]);
    expect(() => parseBlogFeed('<html>challenge</html>', 'openai', NOW)).toThrow();
  });
});

describe('Anthropic News and Engineering', () => {
  it('parses real news table markup and treats an older valid list as an empty update', () => {
    const html = fixture('anthropic-news.html');
    expect(parseAnthropicListing(html, 'news', Date.parse('2026-11-21T00:00:00Z'))[0]?.url).toBe(`${ANTHROPIC_ORIGIN}/news/ipo-close`);
    expect(parseAnthropicListing(html, 'news', NOW)).toEqual([]);
  });

  it('parses a real engineering grid with a research-path URL and the source date', () => {
    const [item] = parseAnthropicListing(fixture('anthropic-engineering.html'), 'engineering', NOW);
    expect(item).toMatchObject({ url: `${ANTHROPIC_ORIGIN}/research/migrating-api-to-rust`, publishedAt: Date.parse('2026-11-25T00:00:00Z'), extra: { category: 'Engineering' } });
  });

  it('skips invalid dates and rejects a page without an article list', () => {
    expect(parseAnthropicListing(listing('/news/a', 'invalid'), 'news', NOW)).toEqual([]);
    expect(() => parseAnthropicListing('<main><h1>Challenge</h1></main>', 'news', NOW)).toThrow('unexpected article listing');
  });

  it('merges duplicate articles across sections using canonical URLs', async () => {
    const url = `${ANTHROPIC_ORIGIN}/research/agents`;
    const fetcher = stub({ [`${ANTHROPIC_ORIGIN}/news`]: listing('/research/agents?utm_source=news'), [`${ANTHROPIC_ORIGIN}/engineering`]: listing('/research/agents/'), [url]: detail() });
    const items = await fetchAnthropic(NOW);
    expect(items).toHaveLength(1);
    expect(items[0]?.externalId).toBe(url);
    expect(items[0]?.extra?.categories).toEqual(['News', 'Engineering']);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('publishes the working section when the other fails', async () => {
    stub({ [`${ANTHROPIC_ORIGIN}/news`]: 403, [`${ANTHROPIC_ORIGIN}/engineering`]: listing('/research/agents'), [`${ANTHROPIC_ORIGIN}/research/agents`]: 403 });
    const [item] = await fetchAnthropic(NOW);
    expect(item?.brief).toBe('A useful engineering article.');
    expect(console.warn).toHaveBeenCalled();
  });

  it('fails the source when both sections fail instead of reporting a healthy empty feed', async () => {
    stub({});
    await expect(fetchAnthropic(NOW)).rejects.toThrow('News and Engineering both failed');
  });
});
