export const SOURCE_IDS = [
  'x',
  'v2ex',
  'nodeseek',
  'linuxdo',
  'hn',
  'github',
  'lobsters',
  'reddit',
  'hf-papers',
  'simonw',
  'google-ai',
  'producthunt',
  'cloudflare',
  'hf-blog',
  'openai',
  'anthropic',
] as const;
export type SourceId = (typeof SOURCE_IDS)[number];

export interface ItemMetrics {
  views?: number;
  likes?: number;
  retweets?: number;
  replies?: number;
  points?: number;
  comments?: number;
  upvotes?: number;
  starsToday?: number;
  starsTotal?: number;
  posts?: number;
  participants?: number;
  /** Position in the source's own hot ranking (Reddit RSS). */
  rank?: number;
  [key: string]: number | string | undefined;
}

export interface CorePost {
  url: string;
  label?: string;
  handle?: string;
  views?: number;
  likes?: number;
  retweets?: number;
  replies?: number;
}

export interface ItemExtra {
  category?: string;
  node?: string;
  nodeTitle?: string;
  lang?: string;
  /** Space-separated community tags (Lobsters). */
  tags?: string;
  corePosts?: CorePost[];
  relatedUrls?: string[];
  hnUrl?: string;
  postsCount?: number;
  participants?: number;
  arxivUrl?: string;
  paperUrl?: string;
  productUrl?: string;
  submittedBy?: string;
  timeSource?: 'post' | 'rss' | 'trending' | 'digest' | string;
  contextBlocked?: boolean;
  [key: string]: unknown;
}

/** The shape every ingestion adapter must produce. */
export interface NormalizedItem {
  source: SourceId;
  externalId: string;
  storyKey?: string;
  title: string;
  titleZh?: string;
  body?: string;
  brief?: string;
  briefZh?: string;
  bodyZh?: string;
  url: string;
  author?: string;
  authorHandle?: string;
  publishedAt: number;
  metrics?: ItemMetrics;
  images?: string[];
  extra?: ItemExtra;
  hidden?: boolean;
  contentHash?: string;
}

/** Another discussion of the same story, merged into the card as a link. */
export interface RelatedItem {
  id: string;
  source: SourceId;
  title: string;
  titleZh: string | null;
  url: string;
  author: string | null;
  publishedAt: number;
}

export interface FeedItem {
  id: string;
  source: SourceId;
  externalId: string;
  storyKey: string | null;
  title: string;
  titleZh: string | null;
  body: string | null;
  brief: string | null;
  briefZh: string | null;
  bodyZh: string | null;
  url: string;
  author: string | null;
  authorHandle: string | null;
  publishedAt: number;
  firstSeenAt: number;
  fetchedAt: number;
  metrics: ItemMetrics;
  hotScore: number;
  isHot: boolean;
  images: string[];
  extra: ItemExtra;
  hidden: boolean;
  contentHash: string | null;
  /** Set on a merged duplicate: the id of the card it belongs to. */
  clusterOf?: string | null;
  /** Present on the cluster root; one link per source, oldest first. */
  related?: RelatedItem[];
  /** False excludes an item from the hot and rising views; absent means eligible. */
  hotEligible?: boolean;
}

export type FeedView = 'latest' | 'hot' | 'rising';

export interface SourceCounts {
  all: number;
  bySource: Partial<Record<SourceId, number>>;
}

export interface FeedResponse {
  snapshotId?: string;
  items: FeedItem[];
  nextCursor: string | null;
  counts: SourceCounts;
  totals: {
    hot: number;
    rising: number;
  };
  lastUpdated: number;
  dataVersion: number;
}

export type ContextPartKind = 'html' | 'text' | 'json';

export interface ContextPart {
  kind: ContextPartKind;
  url?: string;
  content: string;
  truncated?: boolean;
  /** 内容分区标签，例如 投稿原文 / HN 讨论 / 原推 / 外链原文。 */
  label?: string;
}

export interface ContextResponse {
  item: FeedItem;
  parts: ContextPart[];
  notes: string[];
  blocked: boolean;
}

export interface SourceStatus {
  ok: boolean;
  lastUpdated: number;
  lastError?: string;
  /** Publication timestamp of the newest visible item from this source. */
  latestItemAt?: number;
}

export interface MetaResponse {
  snapshotId?: string;
  lastUpdated: number;
  dataVersion: number;
  lastRefreshAt: number;
  sources: Partial<Record<SourceId, SourceStatus>>;
  ai: {
    workersAi: boolean;
    chatModel: string;
    translateModel: string;
  };
}

export interface IngestResponse {
  upserted: number;
  ids: string[];
  dataVersion: number;
  lastUpdated: number;
}

export interface ItemsResponse {
  items: FeedItem[];
  /** Only explicit visibility verdicts may remove a local favourite. */
  removedIds?: string[];
  /** Missing from this snapshot, including content outside its retention. */
  unavailableIds?: string[];
}

export interface AiMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface AiChatRequest {
  messages: AiMessage[];
  maxTokens?: number;
}

export interface IngestStatus {
  ok: boolean;
  count?: number;
  error?: string;
}

export interface IngestRequest {
  items: NormalizedItem[];
  partial?: boolean;
  sourceStatus?: Partial<Record<SourceId, IngestStatus>>;
}

export type ModerationReason = 'spam' | 'low_quality';

export interface ModerateRequest {
  limit?: number;
}

export interface ModerateResponse {
  checked: number;
  hidden: number;
  remaining: number;
  failed: number;
}

export interface AdminRecentItem {
  id: string;
  source: SourceId;
  externalId: string;
  title: string;
  body: string | null;
  url: string;
  images: string[];
  publishedAt: number;
  hidden: boolean;
  /** AI verdict: null = unchecked, 0 = keep, 1 = hide. */
  aiFlag: number | null;
  aiReason: string | null;
}

export interface MaintenancePatch {
  id: string;
  hidden?: boolean;
  images?: string[];
}

export type TranslateField = 'title' | 'brief' | 'body';

export interface TranslateRequest {
  ids: string[];
  field: TranslateField;
}

export interface AdminUntranslatedItem {
  id: string;
  needsTitle: boolean;
  needsBrief: boolean;
  needsBody: boolean;
}

export interface TranslateResponse {
  translations: Record<string, string>;
}

export interface BriefResponse {
  briefs: Record<string, string>;
}
