import { describe, expect, it } from 'vitest';
import type { FeedItem, FeedResponse, SourceId } from '../src/shared/types';
import {
  buildFeedResponse,
  buildSnapshot,
  feedQueryKey,
  itemShard,
  type FeedQuery,
  type SnapshotMeta,
} from '../src/ingest/snapshot';

const NOW = 1_800_000_000_000;
const DAY = 24 * 60 * 60_000;

function item(
  id: string,
  source: SourceId,
  publishedAt: number,
  overrides: Partial<FeedItem> = {},
): FeedItem {
  return {
    id,
    source,
    externalId: id,
    storyKey: null,
    title: id,
    titleZh: null,
    body: null,
    brief: null,
    briefZh: null,
    bodyZh: null,
    url: `https://example.com/${id}`,
    author: null,
    authorHandle: null,
    publishedAt,
    firstSeenAt: publishedAt,
    fetchedAt: NOW,
    metrics: {},
    hotScore: 0,
    isHot: false,
    images: [],
    extra: {},
    hidden: false,
    contentHash: null,
    ...overrides,
  };
}

const items = [
  item('x:new', 'x', NOW - 1_000, { hotScore: 40, isHot: true }),
  item('x:old', 'x', NOW - 2_000, { hotScore: 90, isHot: true }),
  item('v2ex:new', 'v2ex', NOW - 3_000, { hotScore: 80, isHot: true }),
  item('simonw:new', 'simonw', NOW - 4_000),
  item('hn:stale', 'hn', NOW - 5_000, {
    fetchedAt: NOW - 2 * 24 * 60 * 60_000,
    hotScore: 100,
    isHot: true,
  }),
];

const meta: SnapshotMeta = {
  lastUpdated: NOW - 10,
  dataVersion: 7,
  lastRefreshAt: NOW - 20,
  sources: {},
};

function query(overrides: Partial<FeedQuery> = {}): FeedQuery {
  return {
    view: 'latest',
    source: 'all',
    limit: 30,
    ...overrides,
  };
}

describe('snapshot feed builder', () => {
  it('keeps official blogs in latest source pages and out of precomputed rankings', () => {
    const blogs = (['cloudflare', 'hf-blog', 'openai', 'anthropic'] as const)
      .map((source) => item(`${source}:post`, source, NOW, { hotScore: 100, isHot: true }));
    for (const source of ['cloudflare', 'hf-blog', 'openai', 'anthropic'] as const) {
      expect(buildFeedResponse(blogs, query({ source }), meta, NOW).items.map((entry) => entry.source)).toEqual([source]);
    }
    expect(buildFeedResponse(blogs, query({ view: 'hot' }), meta, NOW).items).toEqual([]);
    expect(buildFeedResponse(blogs, query({ view: 'rising' }), meta, NOW).items).toEqual([]);
  });

  it('matches latest, balanced hot and rising semantics', () => {
    const latest = buildFeedResponse(items, query(), meta, NOW);
    expect(latest.items.map((entry) => entry.id)).toEqual([
      'x:new',
      'x:old',
      'v2ex:new',
      'simonw:new',
      'hn:stale',
    ]);
    expect(latest.counts).toEqual({
      all: 5,
      bySource: { x: 2, v2ex: 1, simonw: 1, hn: 1 },
    });
    expect(latest.totals).toEqual({ hot: 3, rising: 4 });

    const hot = buildFeedResponse(items, query({ view: 'hot' }), meta, NOW);
    expect(hot.items.map((entry) => entry.id)).toEqual([
      'x:old',
      'v2ex:new',
      'x:new',
    ]);
  });

  it('keeps merged cross-source copies out of every view and count', () => {
    const merged = [
      ...items,
      item('v2ex:dup', 'v2ex', NOW - 500, {
        clusterOf: 'x:new', hotScore: 200, isHot: true,
      }),
    ];
    const latest = buildFeedResponse(merged, query(), meta, NOW);
    expect(latest.items.map((entry) => entry.id)).not.toContain('v2ex:dup');
    expect(latest.counts.all).toBe(5);

    const hot = buildFeedResponse(merged, query({ view: 'hot' }), meta, NOW);
    expect(hot.items.map((entry) => entry.id)).not.toContain('v2ex:dup');
    expect(hot.counts.all).toBe(3);

    const rising = buildFeedResponse(merged, query({ view: 'rising' }), meta, NOW);
    expect(rising.items.map((entry) => entry.id)).not.toContain('v2ex:dup');
  });

  it('keeps hot-ineligible and re-fetched old posts out of ranked views', () => {
    const gated = [
      ...items,
      item('x:gated', 'x', NOW - 500, { hotScore: 1000, isHot: true, hotEligible: false }),
      item('hn:refetched', 'hn', NOW - 4 * DAY, { fetchedAt: NOW, hotScore: 1000, isHot: true }),
    ];
    const hot = buildFeedResponse(gated, query({ view: 'hot' }), meta, NOW);
    expect(hot.items.map((entry) => entry.id)).not.toContain('x:gated');
    expect(hot.items.map((entry) => entry.id)).not.toContain('hn:refetched');
    expect(hot.counts.all).toBe(3);

    // Latest still shows both; only the ranked views apply the quality gate.
    const latest = buildFeedResponse(gated, query(), meta, NOW);
    expect(latest.items.map((entry) => entry.id)).toEqual(
      expect.arrayContaining(['x:gated', 'hn:refetched']),
    );
  });

  it('decays stored hot scores by publication age', () => {
    const aged = [
      item('hn:old', 'hn', NOW - DAY, { hotScore: 90, isHot: true }),
      item('hn:new', 'hn', NOW - 1_000, { hotScore: 60, isHot: true }),
    ];
    const hot = buildFeedResponse(aged, query({ view: 'hot' }), meta, NOW);
    expect(hot.items.map((entry) => entry.id)).toEqual(['hn:new', 'hn:old']);
  });

  it('filters by source and produces stable cursors', () => {
    const first = buildFeedResponse(items, query({ source: 'x', limit: 1 }), meta, NOW);
    expect(first.items.map((entry) => entry.id)).toEqual(['x:new']);
    expect(first.nextCursor).toBeTruthy();
    const second = buildFeedResponse(
      items,
      query({ source: 'x', limit: 1, cursor: first.nextCursor ?? undefined }),
      meta,
      NOW,
    );
    expect(second.items.map((entry) => entry.id)).toEqual(['x:old']);
  });

  it('paginates tied timestamps in deterministic UTF-16 id order', () => {
    // `localeCompare` treats 'a' as before 'B', while the cursor predicate
    // uses raw code units ('a' = 97 > 'B' = 66). The sort must use the same
    // order or a page-two item disappears.
    const tied = [
      item('x:B', 'x', NOW - 1_000),
      item('x:a', 'x', NOW - 1_000),
      item('x:0', 'x', NOW - 1_000),
    ];
    const first = buildFeedResponse(tied, query({ limit: 2 }), meta, NOW);
    expect(first.items.map((entry) => entry.id)).toEqual(['x:a', 'x:B']);
    expect(first.nextCursor).toBeTruthy();

    const second = buildFeedResponse(
      tied,
      query({ limit: 2, cursor: first.nextCursor ?? undefined }),
      meta,
      NOW,
    );
    expect(second.items.map((entry) => entry.id)).toEqual(['x:0']);
    expect(second.nextCursor).toBeNull();
    // Every id appears exactly once across the pages.
    expect([...first.items, ...second.items].map((entry) => entry.id).sort())
      .toEqual(['x:0', 'x:B', 'x:a']);
  });
});

describe('snapshot artifact', () => {
  it('packs canonical output and common responses into byte ranges', () => {
    const { artifacts, manifest } = buildSnapshot(items, meta, NOW);
    const pack = artifacts[0]!.body;
    expect(manifest.packSize).toBe(pack.length);
    expect(manifest.packSha256).toMatch(/^[0-9a-f]{64}$/);

    const key = feedQueryKey(query());
    const range = manifest.responses[key];
    expect(range).toBeDefined();
    const response = JSON.parse(
      pack.subarray(range!.offset, range!.offset + range!.length).toString('utf8'),
    ) as FeedResponse;
    expect(response.items).toHaveLength(5);
    expect(response.dataVersion).toBe(7);

    const canonical = JSON.parse(
      pack.subarray(manifest.canonical.offset, manifest.canonical.offset + manifest.canonical.length).toString('utf8'),
    ) as FeedItem[];
    expect(manifest.formatVersion).toBe(2);
    expect(canonical).toHaveLength(5);
  });
  it('keeps merged copies in canonical output and flags them in the catalog', () => {
    const merged = [
      ...items,
      item('v2ex:dup', 'v2ex', NOW - 500, { clusterOf: 'x:new' }),
      item('x:gated', 'x', NOW - 500, { hotEligible: false }),
    ];
    const { artifacts, manifest } = buildSnapshot(merged, meta, NOW);
    const pack = artifacts[0]!.body;
    const catalogRange = manifest.catalog;
    const part = artifacts.find((entry) => entry.key === (catalogRange.key ?? manifest.packKey))!;
    const tuples = JSON.parse(
      part.body.subarray(catalogRange.offset, catalogRange.offset + catalogRange.length).toString('utf8'),
    ) as Array<[string, SourceId, number, number, number, number, string, number]>;
    expect(tuples.find((tuple) => tuple[0] === 'x:new')?.[6]).toBe('');
    expect(tuples.find((tuple) => tuple[0] === 'v2ex:dup')?.[6]).toBe('x:new');
    expect(tuples.find((tuple) => tuple[0] === 'x:new')?.[7]).toBe(1);
    expect(tuples.find((tuple) => tuple[0] === 'x:gated')?.[7]).toBe(0);

    const canonical = JSON.parse(
      pack.subarray(manifest.canonical.offset, manifest.canonical.offset + manifest.canonical.length).toString('utf8'),
    ) as FeedItem[];
    expect(canonical.map((entry) => entry.id)).toContain('v2ex:dup');
  });

  it('splits packages without splitting a JSON response across artifacts', () => {
    const { artifacts, manifest } = buildSnapshot(items, meta, NOW, 4096);
    expect(artifacts.length).toBeGreaterThan(1);
    expect(manifest.packSize).toBe(artifacts.reduce((sum, part) => sum + part.body.length, 0));
    for (const range of [...Object.values(manifest.responses), ...manifest.canonicalParts]) {
      const part = artifacts.find((entry) => entry.key === range.key)!;
      expect(range.offset + range.length).toBeLessThanOrEqual(part.body.length);
      expect(() => JSON.parse(part.body.subarray(range.offset, range.offset + range.length).toString())).not.toThrow();
    }
  });

  it('indexes exact UTF-8 item bytes independently of canonical block size', () => {
    const source = [item('x:汉字', 'x', NOW, { body: '含中文、emoji 🚀 和换行\n' })];
    const { artifacts, manifest } = buildSnapshot(source, meta, NOW);
    const indexRange = manifest.itemIndexes[itemShard(source[0]!.id)]!;
    const indexArtifact = artifacts.find((entry) => entry.key === indexRange.key)!;
    const index = JSON.parse(indexArtifact.body.subarray(indexRange.offset, indexRange.offset + indexRange.length).toString()) as Record<string, { key: string; offset: number; length: number }>;
    const range = index[source[0]!.id]!;
    const part = artifacts.find((entry) => entry.key === range.key)!;
    expect(JSON.parse(part.body.subarray(range.offset, range.offset + range.length).toString())).toEqual(source[0]);
  });

});
