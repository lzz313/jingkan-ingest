# 静看抓取任务

静看（JingKan）的统一抓取与发布仓库。每 5 分钟读取 R2 生成状态及待处理输入，按时段抓取来源，完成过滤、审核、翻译、热度计算并发布不可变快照。Worker、Web 界面及存储配置在私有仓库中，运行时不依赖 D1。

## 抓取来源

- X（`X 榜单` 收录 xbangdan 的 `ai_coding` 内容，`Tech Twitter` 补充近期 AI / 开发趋势）
- V2EX
- NodeSeek
- LINUX DO
- Hacker News（卡片链接使用 YC 讨论页，历史条目保留原链接）
- GitHub Trending
- Lobsters（公开 hottest JSON，保留分数、评论数与标签）
- Reddit（已停用：官方于 2026-11-13 终止 RSS，并于 2026-10-31 停止受理新的公开 API 申请；历史条目保留，来源由 Lobsters 接替）
- Hugging Face Daily Papers（官方 JSON）
- Simon Willison（Atom，只保留 AI 相关标签）
- Google AI Blog（官方 RSS）
- Product Hunt（公开 Atom，收录全部新品）

新增的 AI 与产品来源只回填最近 48 小时内容。Hugging Face 使用赞同 / 评论参与热点；
Simon Willison、Google AI 和 Product Hunt 没有可靠的互动指标，因此只进入最新视图。

X 在页面上仍是一个频道，内部由两个公开入口互补：`X 榜单` 优先提供中文 AI 编程热榜与曝光数据；
`Tech Twitter` 补充最近 48 小时的英文 AI、开发工具和创业讨论，并通过 X syndication
补齐原帖、作者、点赞、回复和媒体。两路按 X 状态 ID 去重；任一入口失败时，另一入口仍会继续入库。

## 新增官方博客来源

- **Cloudflare Blog**：官方 RSS，收录最近 7 天全部文章，翻译标题和摘要。
- **Hugging Face Blog**：官方 RSS，仅收录单层 `/blog/<slug>` 官方英文编辑文章，排除用户、组织和翻译目录；补读详情生成摘要。
- **OpenAI News**：官方 RSS，收录最近 7 天官方发布、研究、产品及工程文章。
- **Anthropic**：合并 News 与 Engineering 官网列表，按文章 URL 去重；工程文章可能位于 `/research/`，单栏目失败不阻塞另一栏目。

四个官方博客频道固定回看最近 7 天，稳定 ID 去重更新，历史仍保留 35 天。四源均提供中文标题和摘要，只进入最新视图，不参与热点及上升；原文读取失败时使用已保存的内容。

## 定时安排

每次正常发布完成后，会把可见条目按北京时间的发布日期整理为每日精选，保存到独立 R2 归档。最多 12 条、每来源最多 2 条，保留来源分布、标题、短摘要、入选依据和原文链接。首次补建当前时间线中可用的历史日期；以后只更新今天、昨天及尚未归档的日期，完成的历史页面不随时间线 35 天窗口清理。内容 hash 未变时跳过写入，保持真实的归档更新时间。

归档通过 Worker 的鉴权接口发布，使用同一个发布租约，并校验已激活的快照 ID。手动 Snapshot 重打包不更新归档。公开入口为 `/daily`，sitemap 从 `/sitemap.xml` 自动发现年度归档。

按北京时间（UTC+8），每天在这些时段运行：

| 时间 | 频率 |
| --- | --- |
| 08:30–11:50 | 每 10 分钟 |
| 12:30 | 一次 |
| 13:00–17:50 | 每 10 分钟 |
| 18:30 | 一次 |
| 19:00–23:30 | 每 10 分钟 |

其余时间不抓取。GitHub Actions 的 schedule 是尽力而为，实际执行可能晚几分钟。

`Ingest` 每 5 分钟检查事件、翻译/审核积压与排名，来源在上述时段且距上次尝试至少 10 分钟时抓取。手动运行默认强制抓取。`Snapshot` 只手动重打包，不自动运行；两个 workflow 共用 `jingkan-publisher` concurrency。上传或校验失败时线上继续使用旧版本。

## 配置

在仓库的 **Settings → Secrets and variables → Actions** 中设置：

| 名称 | 类型 | 说明 |
| --- | --- | --- |
| `INGEST_TOKEN` | Secret | 与 Worker 的 `INGEST_TOKEN` secret 相同 |
| `PREWARM_TRANSLATIONS` | Variable | 可选，设为 `0` 可关闭翻译预热与回填（HN 标题/正文、GitHub 简介、AI 来源标题/摘要；Product Hunt 保留产品名并翻译简介） |

Worker 地址直接写在 `.github/workflows/ingest.yml` 里（目前是 `https://jing.show`）；换自定义域名时同步修改即可。

`INGEST_TOKEN` 只保存在 GitHub Actions Secrets 中，不会随仓库公开。fork 的 Pull Request 默认拿不到该 secret。

## 本地运行

```bash
npm ci
npm run typecheck
npm test
JINGKAN_BASE_URL=http://127.0.0.1:8787 INGEST_TOKEN=<local-dev-token> npm run ingest
JINGKAN_BASE_URL=http://127.0.0.1:8787 INGEST_TOKEN=<local-dev-token> npm run backfill
JINGKAN_BASE_URL=http://127.0.0.1:8787 INGEST_TOKEN=<local-dev-token> npm run moderate
JINGKAN_BASE_URL=http://127.0.0.1:8787 INGEST_TOKEN=<local-dev-token> npm run snapshot
```

`npm run ingest` 运行统一发布器；`FORCE_FETCH=1` 强制立即抓取。`backfill` 和 `moderate` 保留为统一发布器的兼容命令，均获取同一发布租约，不再调用旧 SQL 管理接口。

每轮最多审核 60 个待审核的社区记录，默认最多翻译 60 个标题、30 个简介和 20 个正文。审核预算为 4 分钟，翻译预算为 2 分钟，每日和每周归档的 AI 导读共用 90 秒预算。AI 请求超时后，发布器继续发布已处理的条目，未完成的审核和翻译留待后续运行。待审核的社区条目在通过审核后才会公开。品牌和产品标题保留原文。

`npm run snapshot` 只重打包已有 R2 数据，保留来源更新时间，跳过新输入、抓取及 AI。构建在 GitHub runner 上完成。

## 维护提示

- 公开发布仓库的定时 workflow 在 60 天没有仓库活动后可能被 GitHub 自动禁用；仓库已内置 `Keepalive` workflow，每月 1 日自动提交一次来重置计时。
- 建议开启分支保护，并要求外部贡献者的 Actions 运行需人工批准。

## R2 状态与发布

首次从当前 R2 公开快照启动，保留既有可见内容；以后从 `generatorStateParts` 恢复完整状态，包括被隐藏/待审核条目、verdict/hash 与观察时间。文章保留 35 天，X 的两个提供方、HN 旧链接和原发表时间规则保持不变；互动指标每小时更新，热度跨门槛和内容修改立即更新。

公开 canonical、ID 索引、目录和预序列化响应只含通过规则与审核的内容。私有生成状态与公开数据在同一不可变包中，但只能通过鉴权管理接口下载。v2 按目标 8 MiB 拆包、最多 32 包，读取基础包和上传时均校验 SHA-256；兼容 v1。

控制 DO 保存 180 秒发布租约、每 60 秒续租。激活必须同时持有有效租约、匹配前一版本，并通过 R2 条件写；失去锁或版本冲突立即停止激活。只有发布成功后才确认输入日志；崩溃重试可幂等回放，超 35 天的事件与 enrichment 缓存分批清理。全来源失败/仅重算排名不会伪造内容更新时间。

仅重打包现有数据：

```bash
gh workflow run snapshot.yml --repo lzz313/jingkan-ingest
```

发布器要求已有合法 R2 基础快照；空 bucket 需先导入基础快照，损坏或缺失时停止以保护线上内容。
