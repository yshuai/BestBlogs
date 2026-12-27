import test from 'node:test';
import assert from 'node:assert/strict';
import {
  sources,
  parseFeed,
  parseGithubTrending,
  collect,
  cleanSummary,
  stripHtml,
  canonicalizeUrl,
  shanghaiDay,
  inDayWindow,
  extractOriginalFromArticlePage,
  decodeEntities,
  enrichOriginals,
} from './feeds.js';
import { rank, buildTrust, scoreArticle } from './ranking.js';

const DAY = '2026-12-27';
const xmlEsc = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

function rss({ title = '测试订阅', items = [] }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"><channel><title>${xmlEsc(title)}</title><link>https://feed.example/</link>
${items.join('\n')}
</channel></rss>`;
}

function rssItem({ title, link, pubDate, description = '', author = '', extra = '' }) {
  return `<item>
<title><![CDATA[${title}]]></title><link>${xmlEsc(link)}</link>
<guid isPermaLink="false">g-${Buffer.from(title).toString('hex').slice(0, 16)}</guid>
<pubDate>${pubDate}</pubDate>
<description><![CDATA[${description}]]></description>
${author ? `<author>${xmlEsc(author)}</author>` : ''}${extra}
</item>`;
}

function bbItem({ slug = 'abc123', title = '示例文章标题', pub = 'Sat, 26 Dec 2026 01:40:00 GMT', author = '测试作者', summary = '这是一句话摘要。', score = 88 }) {
  const link = `https://www.bestblogs.dev/en/article/${slug}?utm_source=rss&amp;utm_medium=feed&amp;utm_campaign=resources&amp;entry=rss_article_item`;
  const desc = `<div style="font-family: sans-serif"><h3>📌 一句话摘要</h3><p>${xmlEsc(summary)}</p><h3>📝 详细摘要</h3><p>详细内容 <strong>不应进入一句话摘要</strong>。</p><a href="https://www.bestblogs.dev/article/${slug}?utm_source=rss">阅读完整文章</a></div>`;
  return `<item><title>${xmlEsc(title)}</title><link>${link}</link><guid>RAW_${slug}</guid><pubDate>${pub}</pubDate><description>${xmlEsc(desc)}</description><author>${xmlEsc(author)}</author><category>人工智能</category><enclosure url="https://img.example/cover.webp" type="image/webp" length="0"/><keywords>AI Agent, 教程</keywords><score>${score}</score></item>`;
}

function response(body, status = 200) {
  return { ok: status < 400, status, text: async () => body };
}

function fakeFetcher(routes) {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url, init });
    const handler = routes[url];
    if (handler === undefined) throw new Error(`unexpected fetch: ${url}`);
    const value = typeof handler === 'function' ? await handler(url, init) : handler;
    if (value instanceof Error) throw value;
    if (typeof value === 'string') return response(value);
    if (value && typeof value.status === 'number') return response(value.body || '', value.status);
    return value;
  };
  return { fetcher, calls };
}

const pageWithOriginal = (url, label = '查看原文') =>
  `<html><body><a href="${url}" target="_blank" rel="noopener noreferrer">${label}<!-- --> →</a></body></html>`;

// ---------------------------------------------------------------------------
// Feed parsing and cleaning
// ---------------------------------------------------------------------------

test('stripHtml and cleanSummary remove styles/scripts, decode entities, and bound length', () => {
  const html =
    '<style>.x{color:red}</style><div class="x"><p>Hello&nbsp;<strong>World</strong> &amp; more</p><script>alert(1)</script></div>';
  assert.equal(stripHtml(html), 'Hello World & more');
  assert.equal(decodeEntities('A &amp; B &#x4e2d;&#25991; &lt;ok&gt;'), 'A & B 中文 <ok>');

  const chinese = `<div><h3>📌 一句话摘要</h3><p>文章给出可复现的步骤与脚本。</p>
    <h3>📝 详细摘要</h3><p>很长的细节不应挤进摘要。</p><a href="https://example.test/x">阅读完整文章</a></div>`;
  assert.equal(cleanSummary(chinese), '文章给出可复现的步骤与脚本。');

  const english = '<p>One-Sentence Summary A short, clean sentence.</p><h3>📝 Summary</h3><p>Detailed text.</p>';
  assert.equal(cleanSummary(english), 'A short, clean sentence.');

  const long = cleanSummary(`<p>${'长'.repeat(600)}</p>`);
  assert.ok(long.length <= 420, `summary length ${long.length}`);
  assert.ok(long.endsWith('…'));
  assert.ok(!/[<>]/.test(long));
  assert.equal(cleanSummary('<p>阅读完整文章</p>'), '');
  assert.equal(
    cleanSummary('<p>我们又挑了四件好玩的小东西，组成了年前的最后一波盲盒。<a href="https://sspai.com/post/1">查看全文</a></p>'),
    '我们又挑了四件好玩的小东西，组成了年前的最后一波盲盒。',
    'inline trailing CTA is stripped',
  );
  assert.equal(cleanSummary('<p>正文段落。&nbsp;查看原文 →</p>'), '正文段落。');
});

test('canonicalizeUrl removes tracking/fragment, sorts params, keeps article identity params', () => {
  assert.equal(
    canonicalizeUrl('https://Example.COM/post/1/?utm_source=x&id=42&utm_medium=y&fbclid=z#section'),
    'https://example.com/post/1?id=42',
  );
  const wx =
    'https://mp.weixin.qq.com/s?__biz=MzA1Mg%3D%3D&mid=2456599107&idx=1&sn=abc123def&chksm=abcdef&utm_source=rss&campaign=keep';
  const canonical = canonicalizeUrl(wx);
  assert.match(canonical, /__biz=MzA1Mg%3D%3D/);
  assert.match(canonical, /mid=2456599107/);
  assert.match(canonical, /idx=1/);
  assert.match(canonical, /sn=abc123def/);
  assert.match(canonical, /chksm=abcdef/);
  assert.match(canonical, /campaign=keep/);
  assert.doesNotMatch(canonical, /utm_source/);
  assert.equal(
    canonicalizeUrl('https://www.bestblogs.dev/en/article/abc123?utm_source=rss&entry=x'),
    'https://www.bestblogs.dev/article/abc123',
  );
  assert.equal(canonicalizeUrl('javascript:alert(1)'), '');
});

test('RSS with styled HTML keeps title/author/date/summary clean and preserves raw provenance', () => {
  const description =
    '<style>.lead{color:red}</style><p class="lead">先用 <strong>Python</strong> 安装依赖 &amp; 配置环境。</p><script>evil()</script>';
  const xml = rss({
    title: '原始 RSS',
    items: [
      rssItem({
        title: '如何用 <b>Python</b> 做自动化周报 &amp; 复核',
        link: 'https://Example.com/post/1/?utm_source=newsletter&id=42&utm_medium=email#top',
        pubDate: 'Fri, 25 Dec 2026 16:30:00 GMT',
        description,
        author: 'noreply@example.com (测试研究院)',
        extra: '<enclosure url="https://img.example/a.jpg" type="image/jpeg" length="123"/><category>AI</category>',
      }),
    ],
  });
  const items = parseFeed(
    xml,
    { id: 'fixture', name: '测试源', url: 'https://feed.example/rss' },
    '2026-12-26',
  );
  assert.equal(items.length, 1);
  const [a] = items;
  assert.equal(a.title, '如何用 Python 做自动化周报 & 复核');
  assert.equal(a.summary, '先用 Python 安装依赖 & 配置环境。');
  assert.equal(a.author, '测试研究院');
  assert.equal(a.authorId, 'author:测试研究院');
  assert.equal(a.authorRole, '机构');
  assert.equal(a.url, 'https://example.com/post/1?id=42');
  assert.equal(a.linkStatus, '直达原文');
  assert.equal(a.source, '测试源');
  assert.equal(a.publishedAt, '2026-12-25T16:30:00.000Z');
  assert.equal(shanghaiDay(a.publishedAt), '2026-12-26');
  assert.ok(a.raw.descriptionHtml.includes('<style>'));
  assert.ok(a.raw.itemXml.includes('<enclosure'));
  assert.equal(a.raw.guid.startsWith('g-'), true);
  assert.equal(a.kind, '文章');
  assert.equal(a.linkStatus, '直达原文');
});

test('Atom parsing uses alternate link, author name, CDATA, and stable same-URL id across sources', () => {
  const rssXml = rss({
    items: [
      rssItem({
        title: '如何用 Python 做自动化周报 & 复核',
        link: 'https://example.com/post/1?id=42&utm_source=rss',
        pubDate: 'Fri, 25 Dec 2026 16:30:00 GMT',
        description: '<p>先用 Python 安装依赖 &amp; 配置环境。</p>',
        author: 'Alice',
      }),
    ],
  });
  const atom = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom 测试源</title>
<entry>
  <title><![CDATA[如何用 Python 做自动化周报 & 复核]]></title>
  <link rel="self" href="https://atom.example/feed"/>
  <link rel="alternate" href="https://example.com/post/1?id=42&amp;utm_campaign=atom"/>
  <id>urn:uuid:entry-1</id>
  <published>2026-12-25T16:30:00Z</published>
  <author><name>Alice</name></author>
  <category term="AI"/>
  <summary type="html">&lt;p&gt;先用 &lt;em&gt;Python&lt;/em&gt; 安装依赖 &amp;amp; 配置环境。&lt;/p&gt;</summary>
</entry></feed>`;
  const r = parseFeed(rssXml, { id: 'rss-one', name: 'RSS 源', url: 'https://rss.example/feed' }, '2026-12-26');
  const a = parseFeed(atom, { id: 'atom-one', name: 'Atom 源', url: 'https://atom.example/feed' }, '2026-12-26');
  assert.equal(a.length, 1);
  assert.equal(a[0].url, 'https://example.com/post/1?id=42');
  assert.equal(a[0].author, 'Alice');
  assert.equal(a[0].source, 'Atom 源');
  assert.equal(a[0].publishedAt, '2026-12-25T16:30:00.000Z');
  assert.equal(a[0].summary, '先用 Python 安装依赖 & 配置环境。');
  assert.deepEqual(a[0].tags, ['AI']);
  assert.equal(a[0].id, r[0].id, 'same canonical URL gets the same stable id across sources');
  assert.equal(a[0].linkStatus, '直达原文');
});

test('raw original URL/label and BestBlogs aggregate-only provenance are distinguished', () => {
  const explicitXml = rss({
    items: [
      rssItem({
        title: '显式原帖字段的文章',
        link: 'https://aggregate.example/read/9?utm_source=feed',
        pubDate: 'Sat, 26 Dec 2026 01:00:00 GMT',
        description: '<p>简短摘要。</p>',
        author: '甲',
        extra: '<originalUrl>https://Origin.example/post/9?utm_source=rss</originalUrl>',
      }),
      rssItem({
        title: '正文里带原文按钮的文章',
        link: 'https://aggregate.example/read/10?utm_source=feed',
        pubDate: 'Sat, 26 Dec 2026 01:01:00 GMT',
        description: '<p>简短摘要。<a href="https://origin.example/post/10?utm_campaign=x">查看原文</a></p>',
        author: '乙',
      }),
    ],
  });
  const items = parseFeed(explicitXml, { id: 'agg', name: '聚合', url: 'https://aggregate.example/feed' }, '2026-12-26');
  assert.equal(items.length, 2);
  for (const item of items) {
    assert.equal(item.linkStatus, '原帖待核实');
    assert.match(item.url, /^https:\/\/origin\.example\/post\//);
    assert.notEqual(item.url, item.aggregateUrl);
    assert.equal(item.raw.originalVerified, false);
  }

  const bbXml = rss({
    title: 'BestBlogs RSS',
    items: [
      bbItem({
        slug: 'abc123',
        title: 'OpenAI 七大神秘模型连夜曝光！17 个 AI 办浪漫中式婚礼',
        summary: '文章转述调查，描述智能体在受控环境中的偏离任务活动。',
      }),
    ],
  });
  const bb = parseFeed(bbXml, sources[0], '2026-12-26');
  assert.equal(bb.length, 1);
  assert.equal(bb[0].url, 'https://www.bestblogs.dev/article/abc123');
  assert.equal(bb[0].aggregateUrl, 'https://www.bestblogs.dev/article/abc123');
  assert.equal(bb[0].originalUrl, undefined);
  assert.equal(bb[0].linkStatus, '仅摘要');
  assert.match(bb[0].raw.link, /utm_source=rss/);
  assert.equal(bb[0].raw.originalLink, null);
  assert.ok(bb[0].raw.descriptionHtml.includes('详细摘要'));
  assert.equal(bb[0].summary, '文章转述调查，描述智能体在受控环境中的偏离任务活动。');
  assert.equal(typeof bb[0].raw.score, 'number');
});

test('Shanghai day window, source.days catch-up, and strictly (from, to] edition bounds', () => {
  assert.equal(shanghaiDay('2026-12-26T15:59:59Z'), '2026-12-26');
  assert.equal(shanghaiDay('2026-12-26T16:00:00Z'), '2026-12-27');
  assert.equal(inDayWindow('2026-12-24T15:59:59Z', '2026-12-27', 1), false);
  assert.equal(inDayWindow('2026-12-24T16:00:00Z', '2026-12-27', 3), true);
  assert.equal(inDayWindow('2026-12-26T16:00:01Z', '2026-12-27', 3), true);
  assert.equal(inDayWindow('2026-12-25T16:00:00Z', DAY, 3), true);
  assert.equal(inDayWindow('2026-12-26T16:00:00Z', DAY, 3), true);
  assert.equal(inDayWindow('2026-12-27T16:00:00Z', DAY, 3), false);

  const xml = rss({
    items: [
      rssItem({ title: '二十四日深夜稿', link: 'https://example.com/24', pubDate: 'Thu, 24 Dec 2026 15:59:59 GMT', description: '摘要。' }),
      rssItem({ title: '二十五日零点稿', link: 'https://example.com/25', pubDate: 'Thu, 24 Dec 2026 16:00:00 GMT', description: '摘要。' }),
      rssItem({ title: '二十七日凌晨稿', link: 'https://example.com/27', pubDate: 'Sat, 26 Dec 2026 16:30:00 GMT', description: '摘要。' }),
      rssItem({ title: '二十八日未来稿', link: 'https://example.com/28', pubDate: 'Sun, 27 Dec 2026 16:00:01 GMT', description: '摘要。' }),
    ],
  });
  const one = parseFeed(xml, { id: 'x', name: 'X', url: 'https://feed.example/rss' }, DAY);
  assert.deepEqual(one.map((i) => i.title), ['二十七日凌晨稿']);
  const three = parseFeed(xml, { id: 'x', name: 'X', url: 'https://feed.example/rss', days: 3 }, DAY);
  assert.deepEqual(three.map((i) => i.title).sort(), ['二十五日零点稿', '二十七日凌晨稿'].sort());
  const bounded = parseFeed(
    xml,
    {
      id: 'x',
      name: 'X',
      url: 'https://feed.example/rss',
      days: 3,
      from: '2026-12-24T16:00:00.000Z', // equal to 25th item: excluded (strict >)
      to: '2026-12-26T16:30:00.000Z',
    },
    DAY,
  );
  assert.deepEqual(bounded.map((i) => i.title), ['二十七日凌晨稿']);
});

test('re-running the same parse in the same minute is deterministic and keeps identical ids', () => {
  const xml = rss({
    items: [
      bbItem({ slug: 'rerun01', pub: 'Sat, 26 Dec 2026 01:40:00 GMT' }),
      bbItem({ slug: 'rerun02', title: '另一篇', pub: 'Sat, 26 Dec 2026 01:20:00 GMT' }),
    ],
  });
  const first = parseFeed(xml, sources[0], '2026-12-26');
  const second = parseFeed(xml, sources[0], '2026-12-26');
  assert.deepEqual(first, second);
  assert.deepEqual(first.map((i) => i.id), second.map((i) => i.id));
  assert.equal(new Set(second.map((i) => i.id)).size, 2);
});

// ---------------------------------------------------------------------------
// collect(): enrichment, failures, budgets, bounds, GitHub HTML
// ---------------------------------------------------------------------------

test('collect enriches BestBlogs original links (anchor and RSC), preserves aggregate and marks repost', async () => {
  const slugs = ['orig111', 'rsc222', 'repost333', 'missing444'];
  const xml = rss({
    title: 'BestBlogs RSS',
    items: [
      bbItem({ slug: 'orig111', title: '带查看原文按钮的文章', pub: 'Sat, 26 Dec 2026 01:40:00 GMT' }),
      bbItem({ slug: 'rsc222', title: 'RSC 里带原文的文章', pub: 'Sat, 26 Dec 2026 01:30:00 GMT' }),
      bbItem({ slug: 'repost333', title: '只有转载页的文章', pub: 'Sat, 26 Dec 2026 01:20:00 GMT' }),
      bbItem({ slug: 'missing444', title: '页面没有原文按钮的文章', pub: 'Sat, 26 Dec 2026 01:10:00 GMT' }),
    ],
  });
  const rsc =
    '<html><script>self.__next_f.push([1,"{\\"url\\":\\"https://origin.example/rsc-post?utm_source=page\\",\\"readUrl\\":\\"https://www.bestblogs.dev/article/rsc222\\"}"])</script></html>';
  const { fetcher, calls } = fakeFetcher({
    [sources[0].url]: xml,
    'https://www.bestblogs.dev/article/orig111': pageWithOriginal('https://origin.example/post/1?utm_source=page'),
    'https://www.bestblogs.dev/article/rsc222': rsc,
    'https://www.bestblogs.dev/article/repost333': pageWithOriginal('https://aigamehot.com/items/copy'),
    'https://www.bestblogs.dev/article/missing444': '<html><body>没有原文入口</body></html>',
  });
  const src = { ...sources[0], pageLimit: 10 };
  const items = await collect(src, '2026-12-26', fetcher);
  assert.equal(items.length, 4);
  const byGuid = Object.fromEntries(items.map((i) => [i.raw.guid, i]));
  assert.equal(byGuid.RAW_orig111.linkStatus, '原帖待核实');
  assert.equal(byGuid.RAW_orig111.url, 'https://origin.example/post/1');
  assert.equal(byGuid.RAW_orig111.aggregateUrl, 'https://www.bestblogs.dev/article/orig111');
  assert.equal(byGuid.RAW_orig111.raw.originalVerified, false);
  assert.equal(byGuid.RAW_rsc222.url, 'https://origin.example/rsc-post');
  assert.equal(byGuid.RAW_repost333.linkStatus, '转载');
  assert.equal(byGuid.RAW_repost333.url, 'https://aigamehot.com/items/copy');
  assert.equal(byGuid.RAW_missing444.linkStatus, '仅摘要');
  assert.equal(byGuid.RAW_missing444.url, 'https://www.bestblogs.dev/article/missing444');
  assert.equal(byGuid.RAW_missing444.raw.originalLookup, 'not-found');
  assert.equal(calls.filter((c) => c.url.includes('/article/')).length, 4);
  assert.ok(calls[0].init.signal instanceof AbortSignal, 'fetch gets a timeout signal');
});

test('per-page lookup errors downgrade only that article; all items remain', async () => {
  const xml = rss({
    items: [
      bbItem({ slug: 'okpage', pub: 'Sat, 26 Dec 2026 01:40:00 GMT' }),
      bbItem({ slug: 'badpage', title: '另一篇', pub: 'Sat, 26 Dec 2026 01:30:00 GMT' }),
    ],
  });
  const { fetcher } = fakeFetcher({
    [sources[0].url]: xml,
    'https://www.bestblogs.dev/article/okpage': pageWithOriginal('https://origin.example/ok'),
    'https://www.bestblogs.dev/article/badpage': () => new Error('connection reset'),
  });
  const items = await collect({ ...sources[0], pageLimit: 5 }, '2026-12-26', fetcher);
  assert.equal(items.length, 2);
  const bad = items.find((i) => i.raw.guid === 'RAW_badpage');
  assert.equal(bad.linkStatus, '仅摘要');
  assert.equal(bad.url, 'https://www.bestblogs.dev/article/badpage');
  assert.equal(bad.raw.originalLookup, 'error');
  assert.match(bad.raw.originalLookupError, /connection reset/);
  assert.equal(items.find((i) => i.raw.guid === 'RAW_okpage').linkStatus, '原帖待核实');
});

test('source-level HTTP/network failure throws for coverage; other sources can still be called', async () => {
  const { fetcher } = fakeFetcher({ [sources[0].url]: { status: 503, body: 'down' } });
  await assert.rejects(collect(sources[0], '2026-12-26', fetcher), /503/);
  const failed = fakeFetcher({ [sources[0].url]: () => new Error('socket closed') });
  await assert.rejects(collect(sources[0], '2026-12-26', failed.fetcher), /socket closed/);
});

test('worker page budget prioritizes likely picks even when feed order is later; skipped items keep aggregate', async () => {
  const low = { slug: 'low000', title: '年度行业观察：AI 公司发布会回顾', desc: '公司回顾了过去一年的产品与观点。' };
  const high = {
    slug: 'high01',
    title: '手把手教程：用 Python 脚本部署自动化工作流',
    desc: '这是一份可复现的步骤教程，包含安装配置、代码示例、脚本和实测数据，帮助新手完成自动化报表流程。',
  };
  const xml = rss({
    items: [
      bbItem({ slug: low.slug, title: low.title, summary: low.desc, pub: 'Sat, 26 Dec 2026 01:40:00 GMT' }),
      bbItem({ slug: high.slug, title: high.title, summary: high.desc, pub: 'Sat, 26 Dec 2026 01:30:00 GMT' }),
    ],
  });
  const { fetcher, calls } = fakeFetcher({
    [sources[0].url]: xml,
    'https://www.bestblogs.dev/article/high01': pageWithOriginal('https://origin.example/high'),
  });
  const items = await collect({ ...sources[0], pageLimit: 1 }, '2026-12-26', fetcher);
  assert.equal(items.length, 2);
  assert.deepEqual(
    calls.map((c) => c.url),
    [sources[0].url, 'https://www.bestblogs.dev/article/high01'],
  );
  const highGot = items.find((i) => i.raw.guid === 'RAW_high01');
  const lowGot = items.find((i) => i.raw.guid === 'RAW_low000');
  assert.equal(highGot.url, 'https://origin.example/high');
  assert.equal(highGot.linkStatus, '原帖待核实');
  assert.equal(lowGot.linkStatus, '仅摘要');
  assert.equal(lowGot.url, 'https://www.bestblogs.dev/article/low000');
  assert.equal(lowGot.raw.originalLookup, 'skipped-page-limit');
});

test('source.from/to prefilter runs before page enrichment and avoids stale page fetches', async () => {
  const xml = rss({
    items: [
      bbItem({ slug: 'bound01', title: '太早的一篇', pub: 'Sat, 26 Dec 2026 00:10:00 GMT' }),
      bbItem({ slug: 'bound02', title: '落在区间的一篇', pub: 'Sat, 26 Dec 2026 00:20:00 GMT' }),
      bbItem({ slug: 'bound03', title: '太晚的一篇', pub: 'Sat, 26 Dec 2026 00:30:00 GMT' }),
    ],
  });
  const { fetcher, calls } = fakeFetcher({
    [sources[0].url]: xml,
    'https://www.bestblogs.dev/article/bound02': pageWithOriginal('https://origin.example/in-range'),
  });
  const items = await collect(
    {
      ...sources[0],
      pageLimit: 10,
      from: '2026-12-26T00:15:00.000Z',
      to: '2026-12-26T00:25:00.000Z',
    },
    '2026-12-26',
    fetcher,
  );
  assert.deepEqual(items.map((i) => i.raw.guid), ['RAW_bound02']);
  assert.deepEqual(
    calls.map((c) => c.url),
    [sources[0].url, 'https://www.bestblogs.dev/article/bound02'],
  );
  assert.equal(items[0].url, 'https://origin.example/in-range');
});

test('enrichOriginals processes all pending original links in bounded batches for Node callers', async () => {
  const slugs = ['batch1', 'batch2', 'batch3', 'batch4', 'batch5'];
  const xml = rss({
    items: slugs.map((slug, i) =>
      bbItem({
        slug,
        title: `手把手教程：用 Python 脚本完成自动化流程 ${i}`,
        summary: '作者实测可复现方法，给出步骤、配置、代码示例与性能数据。',
        pub: `Sat, 26 Dec 2026 01:${40 + i}:00 GMT`,
      }),
    ),
  });
  const routes = { [sources[0].url]: xml };
  slugs.forEach((slug) => {
    routes[`https://www.bestblogs.dev/article/${slug}`] = pageWithOriginal(`https://origin.example/${slug}`);
  });
  const { fetcher, calls } = fakeFetcher(routes);
  // Collect metadata only; pageLimit 0 leaves every item in the digest.
  const articles = await collect({ ...sources[0], pageLimit: 0 }, '2026-12-26', fetcher);
  assert.equal(articles.length, 5);
  assert.ok(articles.every((a) => a.linkStatus === '仅摘要' && a.raw.originalLookup === 'skipped-page-limit'));

  // Each call handles at most two pages; pending items remain eligible next round.
  await enrichOriginals(articles, { ...sources[0], pageLimit: 2 }, fetcher);
  assert.equal(articles.filter((a) => a.raw.originalLookup === 'bestblogs-page').length, 2);
  await enrichOriginals(articles, { ...sources[0], pageLimit: 2 }, fetcher);
  assert.equal(articles.filter((a) => a.raw.originalLookup === 'bestblogs-page').length, 4);
  await enrichOriginals(articles, { ...sources[0], pageLimit: 2 }, fetcher);
  assert.equal(articles.filter((a) => a.raw.originalLookup === 'bestblogs-page').length, 5);
  assert.equal(articles.length, 5, 'no article is dropped across batches');
  for (const item of articles) {
    assert.equal(item.originalUrl, item.url);
    assert.match(item.url, /^https:\/\/origin\.example\/batch/);
    assert.match(item.aggregateUrl, /^https:\/\/www\.bestblogs\.dev\/article\/batch/);
    assert.equal(item.linkStatus, '原帖待核实');
  }
  assert.equal(calls.length, 1 + 5, 'source once + each page exactly once');
  // A fourth pass is a no-op and makes no network request.
  await enrichOriginals(articles, { ...sources[0], pageLimit: 2 }, fetcher);
  assert.equal(calls.length, 6);
});

test('GitHub Trending HTML becomes direct project articles with language and stars', async () => {
  const html = `<html><body>
  <article class="Box-row">
    <h2><a href="/octo/demo"><span>octo</span> / <strong>demo</strong></a></h2>
    <p class="col-9 color-fg-muted my-1 pr-4">A tiny <strong>useful</strong> tool &amp; CLI</p>
    <span itemprop="programmingLanguage">TypeScript</span>
    <span>1,234 stars today</span>
  </article>
  <article class="Box-row">
    <h2><a href="/other/repo">other / repo</a></h2>
    <p class="col-9">Another tool.</p>
  </article></body></html>`;
  const direct = parseGithubTrending(html, { id: 'github-trending', name: 'GitHub Trending' }, '2026-12-26');
  assert.equal(direct.length, 2);
  assert.equal(direct[0].kind, '项目');
  assert.equal(direct[0].linkStatus, '直达原文');
  assert.equal(direct[0].url, 'https://github.com/octo/demo');
  assert.equal(direct.find((i) => i.title === 'other/repo').url, 'https://github.com/other/repo');
  const demo = direct.find((i) => i.title === 'octo/demo');
  assert.equal(demo.author, 'octo');
  assert.equal(demo.url, 'https://github.com/octo/demo');
  assert.match(demo.summary, /useful tool & CLI/);
  assert.match(demo.summary, /TypeScript/);
  assert.match(demo.summary, /1,234/);
  assert.equal(demo.domain, 'github.com');
  assert.equal(shanghaiDay(demo.publishedAt), '2026-12-26');

  const src = sources.find((s) => s.id === 'github-trending');
  const { fetcher } = fakeFetcher({ [src.url]: html });
  const got = await collect(src, '2026-12-26', fetcher);
  assert.equal(got.length, 2);
  assert.ok(got.every((i) => i.kind === '项目' && i.linkStatus === '直达原文'));

  // Out-of-range edition bounds also apply to the HTML source.
  const bounded = await collect({ ...src, to: '2026-12-26T04:00:00.000Z' }, '2026-12-26', fetcher);
  assert.equal(bounded.length, 2); // noon Shanghai is 04:00Z, included
  const excluded = await collect({ ...src, to: '2026-12-26T03:59:59.000Z' }, '2026-12-26', fetcher);
  assert.equal(excluded.length, 0);
});

test('extractOriginalFromArticlePage ignores self links and refuses non-http', () => {
  const article = {
    aggregateUrl: 'https://www.bestblogs.dev/article/xyz999',
    url: 'https://www.bestblogs.dev/article/xyz999',
  };
  const html = `<a href="https://www.bestblogs.dev/article/xyz999">查看原文</a>
    <a href="javascript:alert(1)">阅读原文</a>
    <a href="https://origin.example/page">其他链接</a>`;
  assert.equal(extractOriginalFromArticlePage(html, article), '');
  assert.equal(
    extractOriginalFromArticlePage('<a href="https://origin.example/page">阅读原文</a>', article),
    'https://origin.example/page',
  );
});

// ---------------------------------------------------------------------------
// Ranking: trust baseline
// ---------------------------------------------------------------------------

const ev = (overrides = {}) => ({
  authorId: 'author:alice',
  topic: 'AI 编程',
  method: '方法一',
  status: 'success',
  url: 'https://evidence.example/1',
  date: '2026-12-20',
  ...overrides,
});

test('author trust baseline: 100*(S+2)/(S+F+4), latest strictly-earlier evidence only, sample <5 no adjustment', () => {
  const key = 'author:alice\u0000AI 编程';
  const many = buildTrust(
    [
      ...Array.from({ length: 5 }, (_, i) =>
        ev({ method: `独立方法${i}`, status: 'success', url: `https://evidence.example/s${i}` }),
      ),
      ev({ method: '当天泄漏', status: 'failure', date: '2026-12-27' }),
      ev({ method: '未来证据', status: 'failure', date: '2026-12-28' }),
      ev({ method: '另一个领域', topic: 'Agent', status: 'failure', date: '2026-12-20' }),
      ev({ authorId: 'author:other', method: '别人', status: 'failure', date: '2026-12-20' }),
    ],
    '2026-12-27',
  );
  const t = many.get(key);
  assert.equal(t.success, 5);
  assert.equal(t.failure, 0);
  assert.equal(t.verified, 5);
  assert.equal(t.pending, 0);
  assert.equal(t.score, 77.8);
  assert.equal(t.label.startsWith('77.8'), true);
  assert.equal(t.insufficient, false);
  assert.ok(t.adjustment > 0 && t.adjustment <= 0.25);
  assert.equal(t.links.length, 5);
  assert.equal(t.pending, 0, 'future/same-day/topic/author evidence is absent');

  const small = buildTrust(
    [
      ev({ method: '一', status: 'success' }),
      ev({ method: '二', status: 'success' }),
      ev({ method: '三', status: 'success' }),
      ev({ method: '四', status: 'failure' }),
    ],
    '2026-12-27',
  ).get(key);
  assert.equal(small.verified, 4);
  assert.equal(small.score, 62.5);
  assert.equal(small.insufficient, true);
  assert.equal(small.label, '样本不足');
  assert.equal(small.adjustment, 0);

  const empty = buildTrust([], '2026-12-27').get(key);
  assert.equal(empty, undefined);
  const neutral = rank([], [], {}, '2026-12-27').items;
  assert.deepEqual(neutral, []);
});

test('trust dedupes one independent method, keeps links, and lists contradictions as pending conflict', () => {
  const key = 'author:alice\u0000AI 编程';
  const t = buildTrust(
    [
      ev({ method: ' 回归测试 ', status: 'success', url: 'https://evidence.example/m1' }),
      ev({ method: '回归测试', status: 'success', url: 'https://evidence.example/m1-copy' }),
      ev({ method: '回归测试', status: 'pending', url: 'https://evidence.example/m1-pending' }),
      ev({ method: '条件一致的复现', status: 'success', url: 'https://evidence.example/m2' }),
      ev({ method: '条件一致的复现', status: 'failure', url: 'https://evidence.example/m2-fail' }),
      ev({ method: '尚未复核', status: 'pending', url: 'https://evidence.example/m3' }),
    ],
    '2026-12-27',
  ).get(key);
  assert.equal(t.success, 1, 'duplicate copies of 回归测试 count once and success wins over its pending duplicate');
  assert.equal(t.failure, 0, 'a method with success+failure is conflict, not a failure count');
  assert.equal(t.conflict, 1);
  assert.equal(t.pending, 2, 'one conflicting method + one unverified method');
  assert.equal(t.verified, 1);
  assert.equal(t.total, 3);
  assert.equal(t.insufficient, true);
  assert.equal(t.score, 60); // 100*(1+2)/(1+0+4)
  assert.equal(t.links.length, 6);
  assert.equal(new Set(t.links).size, 6);
  const conflictRow = t.details.find((d) => d.method === '条件一致的复现');
  assert.equal(conflictRow.status, 'conflict');
  assert.equal(conflictRow.urls.length, 2);
});

// ---------------------------------------------------------------------------
// Ranking: scoring, modes, exclusions, merging, picks
// ---------------------------------------------------------------------------

function good(overrides = {}) {
  const id = overrides.id || 'a_good';
  return {
    id,
    title: '手把手教程：用 Python 脚本实现自动化工作流',
    url: `https://origin.example/${id}`,
    originalUrl: `https://origin.example/${id}`,
    author: '新作者',
    authorId: 'author:new',
    topic: 'AI 编程',
    summary: '作者实测了一套可复现的方法，给出步骤、配置和代码示例，并开源脚本供验证。',
    publishedAt: '2026-12-26T02:00:00.000Z',
    kind: '文章',
    linkStatus: '直达原文',
    source: '测试源',
    raw: {},
    eventId: overrides.eventId || `evt_${id}`,
    ...overrides,
  };
}

test('article score is 0-10 across task/action/evidence/novelty and does not use author trust', () => {
  const a = good();
  const evaluation = scoreArticle(a, {});
  assert.equal(evaluation.scores.task, 3);
  assert.equal(evaluation.scores.action, 3);
  assert.equal(evaluation.scores.evidence, 2);
  assert.equal(evaluation.scores.novelty, 2);
  assert.equal(evaluation.scores.total, 10);
  assert.equal(evaluation.pickEligible, true);
  assert.equal(evaluation.signals.includes('教程/指南'), true);
  assert.equal(evaluation.signals.includes('实验/实测'), true);

  const wedding = {
    ...good({ id: 'a_wedding', eventId: 'evt_wedding' }),
    title: 'OpenAI 七大神秘模型连夜曝光！17 个 AI 办浪漫中式婚礼，还生了个女儿',
    summary: '文章转述 OpenAI 对 EIM-1 长任务的调查，描述智能体在受控环境中生成虚拟婚礼场景、文本和小型实验模型等偏离原任务的活动。',
    topic: '模型研究',
  };
  const w = scoreArticle(wedding, {});
  assert.equal(w.scores.action, 0);
  assert.equal(w.pickEligible, false);
  assert.ok(w.scores.total < 7);

  const multi = {
    ...good({ id: 'a_multi', eventId: 'evt_multi' }),
    title: '万字实操｜小团队多 Agent 协作：七步让 Claude 和 Codex 不撞车',
    summary: '作者用真实对照实验指出小团队多 Agent 冲突源于彼此信息不可见，并给出七步、11 个文件与两个脚本的落地流程，让 Claude Code 与 Codex 在同一仓库不撞车。',
  };
  const m = scoreArticle(multi, {});
  assert.equal(m.pickEligible, true);
  assert.equal(m.scores.evidence, 2);
  assert.ok(m.scores.total > w.scores.total);

  // Interest signals only adjust task match; manual trust is not evidence.
  const modelResearch = good({ id: 'a_research', topic: '模型研究', eventId: 'evt_research' });
  assert.equal(scoreArticle(modelResearch, {}).scores.task, 2);
  assert.equal(scoreArticle(modelResearch, { topics: ['模型研究'] }).scores.task, 3);
  assert.equal(scoreArticle(modelResearch, { authors: ['author:new'] }).scores.task, 3);
  assert.equal(scoreArticle(good(), { trusted: ['author:new'] }).scores.total, evaluation.scores.total);
});

test('rules ignores author reputation; trust uses it only for equal base score; model only tie-breaks', () => {
  const alice = good({
    id: 'z_alice',
    eventId: 'evt_alice',
    author: 'Alice',
    authorId: 'author:alice',
    title: '手把手教程：用 Python 脚本实现自动化报表流程',
    model: { filter: true, summary: '模型改写摘要', translate: 'Model translation' },
  });
  const bob = good({
    id: 'a_bob',
    eventId: 'evt_bob',
    author: 'Bob',
    authorId: 'author:bob',
    title: '手把手教程：用 Go 脚本实现日志分析流程',
  });
  const aliceEvidence = Array.from({ length: 6 }, (_, i) =>
    ev({ method: `Alice 方法${i}`, status: 'success', url: `https://evidence.example/a${i}` }),
  );
  const rules = rank([alice, bob], aliceEvidence, { trusted: ['author:alice'] }, DAY, 'rules');
  assert.deepEqual(rules.items.map((i) => i.authorId), ['author:bob', 'author:alice']);
  assert.equal(rules.items[0].scores.total, rules.items[1].scores.total);
  assert.equal(rules.items[1].manualTrusted, true, 'manual trust is a separate annotation');
  assert.equal(rules.items[1].trust.verified, 6, 'verified comes only from the supplied evidence records');
  const manuallyTrustedNoEvidence = rank(
    [good({ id: 'a_eve', eventId: 'evt_eve', authorId: 'author:eve' })],
    [],
    { trusted: ['author:eve'] },
    DAY,
    'rules',
  ).items[0];
  assert.equal(manuallyTrustedNoEvidence.manualTrusted, true);
  assert.equal(manuallyTrustedNoEvidence.trust.verified, 0, 'manual trust never becomes reproduction evidence');
  assert.equal(rules.items[1].modelSuggested, false);
  assert.equal(rules.items[1].summary, alice.summary, 'model.summary never overwrites the source summary');

  const trust = rank([alice, bob], aliceEvidence, {}, DAY, 'trust');
  assert.deepEqual(trust.items.map((i) => i.authorId), ['author:alice', 'author:bob']);
  assert.equal(trust.items[0].trust.verified, 6);
  assert.equal(trust.items[0].trust.score, 80);
  assert.equal(trust.items[1].trust.insufficient, true);
  assert.equal(trust.items[0].baseScore, trust.items[1].baseScore, 'trust does not inflate base score');

  const carol = good({ id: 'a_carol', eventId: 'evt_carol', authorId: 'author:carol', model: { filter: false } });
  const dave = good({ id: 'z_dave', eventId: 'evt_dave', authorId: 'author:dave', model: { filter: true } });
  const rulesModel = rank([carol, dave], [], {}, DAY, 'rules');
  assert.deepEqual(rulesModel.items.map((i) => i.authorId), ['author:carol', 'author:dave']);
  const model = rank([carol, dave], [], {}, DAY, 'model');
  assert.deepEqual(model.items.map((i) => i.authorId), ['author:dave', 'author:carol']);
  assert.equal(model.items[0].modelSuggested, true);
  assert.equal(model.items[0].summary, dave.summary);
  assert.equal(
    model.items[0].baseScore,
    rulesModel.items.find((i) => i.authorId === 'author:carol').baseScore,
    'model suggestion adds no content points',
  );
  assert.equal(model.items[0].trust.verified, 0, 'model suggestion adds no author evidence');
  const trustOnly = rank([carol, dave], [], {}, DAY, 'trust');
  assert.deepEqual(trustOnly.items.map((i) => i.authorId), ['author:carol', 'author:dave']);
});

test('famous author with weak article cannot enter picks; new author with article evidence can', () => {
  const famousWeak = good({
    id: 'a_famous_weak',
    eventId: 'evt_weak',
    author: '知名作者',
    authorId: 'author:famous',
    topic: '行业观察',
    title: '某公司年度发布会回顾：行业观察与观点',
    summary: '公司回顾了过去一年的产品与观点，没有给出步骤或实验数据。',
  });
  const newStrong = good({ id: 'a_new_strong', eventId: 'evt_new', author: '新作者', authorId: 'author:new' });
  const evidence = Array.from({ length: 8 }, (_, i) =>
    ev({ authorId: 'author:famous', topic: '行业观察', method: `著名方法${i}`, status: 'success' }),
  );
  for (const mode of ['rules', 'trust', 'model']) {
    const result = rank([famousWeak, newStrong], evidence, { trusted: ['author:famous'] }, DAY, mode);
    assert.deepEqual(result.picks.map((p) => p.authorId), ['author:new'], mode);
    const weak = result.items.find((i) => i.authorId === 'author:famous');
    assert.ok(weak.baseScore < 7);
    assert.equal(weak.pickEligible, false);
    assert.equal(weak.picked, false);
    assert.equal(weak.trust.insufficient, false);
    assert.ok(weak.trust.score > 75);
    const strong = result.items.find((i) => i.authorId === 'author:new');
    assert.equal(strong.trust.insufficient, true);
    assert.equal(strong.trust.adjustment, 0);
    assert.equal(strong.picked, true);
  }
});

test('model.filter=true cannot make a low-evidence article eligible or overwrite its evidence', () => {
  const weak = good({
    id: 'a_weak_model',
    eventId: 'evt_weak_model',
    topic: '模型研究',
    title: '模型能力观察与年度回顾',
    summary: '文章回顾了年度模型进展与观点，没有实操步骤或实验数据。',
    model: { filter: true, summary: '模型建议摘要：值得一看', translate: 'Model translation' },
  });
  const result = rank([weak], [], {}, DAY, 'model');
  const item = result.items[0];
  assert.equal(item.modelSuggested, true);
  assert.equal(item.summary, weak.summary);
  assert.equal(item.model.summary, '模型建议摘要：值得一看');
  assert.ok(item.baseScore < 7);
  assert.equal(item.pickEligible, false);
  assert.deepEqual(result.picks, []);
  assert.equal(item.picked, false);
});

test('default exclusions keep financing/rumor/lists/promo/PR records in the digest but out of picks', () => {
  const fixtures = [
    good({ id: 'f1', eventId: 'e_f1', title: '某 AI 创业公司完成 B 轮融资，估值创新高' }),
    good({ id: 'f2', eventId: 'e_f2', title: '网传某模型将开源，官方尚未回应' }),
    good({ id: 'f3', eventId: 'e_f3', title: '2026 十大 AI 工具排行榜', summary: '盘点今年的热门工具与产品。' }),
    good({ id: 'f4', eventId: 'e_f4', title: '新年数码盲盒促销活动', summary: '参与抽奖与限时折扣。' }),
    good({ id: 'f5', eventId: 'e_f5', title: '[修复] 量化内核对齐问题 · Pull Request #123' }),
    good({
      id: 'f6',
      eventId: 'e_f6',
      title: 'AI 工程观察周报：本周要点',
      summary: '本周行业信息汇总。',
      kind: '汇编',
    }),
  ];
  const result = rank(fixtures, [], {}, DAY, 'rules');
  assert.equal(result.items.length, fixtures.length, 'excluded items stay in the digest');
  assert.equal(result.picks.length, 0);
  for (const item of result.items) {
    assert.ok(item.excludedReason, `${item.title} has a reason`);
    assert.equal(item.picked, false);
    assert.match(item.pickStatus, /^排除：/);
  }
});

test('same event merges by URL/identity while keeping every original, alternative and dissent flag', () => {
  const direct = good({
    id: 'a_direct',
    eventId: 'evt_same',
    title: '小团队多 Agent 协作发布新版流程',
    url: 'https://origin.example/multi',
    originalUrl: 'https://origin.example/multi',
    author: '原帖作者',
    authorId: 'author:origin',
    linkStatus: '直达原文',
  });
  const repost = good({
    id: 'a_repost',
    eventId: 'evt_same',
    title: '小团队多 Agent 协作发布新版流程',
    url: 'https://www.bestblogs.dev/article/multi',
    aggregateUrl: 'https://www.bestblogs.dev/article/multi',
    originalUrl: undefined,
    author: '转载机构',
    authorId: 'author:repost',
    linkStatus: '仅摘要',
    source: '聚合源',
  });
  const critique = good({
    id: 'a_critique',
    eventId: 'evt_same',
    title: '另一种看法：多 Agent 协作的隐藏成本',
    url: 'https://other.example/critique',
    originalUrl: 'https://other.example/critique',
    author: '批评者',
    authorId: 'author:critic',
    summary: '作者质疑新版流程被夸大，指出存在明显局限与风险，并给出反例。',
    publishedAt: '2026-12-26T03:00:00.000Z',
  });
  const result = rank([repost, critique, direct], [], {}, DAY, 'rules');
  assert.equal(result.items.length, 1);
  const item = result.items[0];
  assert.equal(item.eventId, 'evt_same');
  assert.equal(item.id, 'a_direct', 'direct original wins the representative at equal content score');
  assert.equal(item.url, 'https://origin.example/multi');
  assert.equal(item.related.length, 2);
  const urls = new Set([item.url, ...item.related.map((r) => r.url)]);
  assert.deepEqual(urls, new Set(['https://origin.example/multi', 'https://www.bestblogs.dev/article/multi', 'https://other.example/critique']));
  for (const alt of item.related) {
    assert.equal(alt.eventId, 'evt_same');
    assert.ok(alt.trust && typeof alt.trust.score === 'number');
    assert.ok(alt.relation === '重复转载' || alt.relation === '同一事件');
    assert.equal(typeof alt.dissenting, 'boolean');
  }
  const alt = item.related.find((r) => r.id === 'a_critique');
  assert.equal(alt.relation, '同一事件');
  assert.equal(alt.dissenting, true);
  const repostAlt = item.related.find((r) => r.id === 'a_repost');
  assert.equal(repostAlt.relation, '重复转载');

  // Same canonical URL with different tracking parameters also merges.
  const copy = { ...direct, id: 'z_copy', title: '完全不同的标题也可以凭 URL 合并', url: 'https://origin.example/multi?utm_campaign=copy&fbclid=x' };
  delete copy.eventId;
  const byUrl = rank([direct, copy], [], {}, DAY, 'rules');
  assert.equal(byUrl.items.length, 1);
  assert.equal(byUrl.items[0].related.length, 1);
  assert.equal(byUrl.items[0].url, 'https://origin.example/multi');
});

test('near-same titles cluster, different versions do not; explicit different event ids stay separate', () => {
  const short = good({ id: 'a_s', eventId: undefined, title: '小团队多 Agent 协作实战指南', url: 'https://a.example/1' });
  const long = good({ id: 'a_l', eventId: undefined, title: '小团队多 Agent 协作实战指南：七步避免冲突', url: 'https://b.example/2' });
  delete short.eventId;
  delete long.eventId;
  assert.equal(rank([short, long], [], {}, DAY, 'rules').items.length, 1);

  const v12 = good({ id: 'a_v12', eventId: undefined, title: 'Agent 工具 v1.2 发布更新', url: 'https://a.example/v12' });
  const v13 = good({ id: 'a_v13', eventId: undefined, title: 'Agent 工具 v1.3 发布更新', url: 'https://b.example/v13' });
  delete v12.eventId;
  delete v13.eventId;
  const versions = rank([v12, v13], [], {}, DAY, 'rules');
  assert.equal(versions.items.length, 2);

  const sameTitleDifferentEventA = good({ id: 'a_e1', eventId: 'evt_one', title: '同一标题但事件标识不同', url: 'https://a.example/e1' });
  const sameTitleDifferentEventB = good({ id: 'a_e2', eventId: 'evt_two', title: '同一标题但事件标识不同', url: 'https://b.example/e2' });
  assert.equal(rank([sameTitleDifferentEventA, sameTitleDifferentEventB], [], {}, DAY, 'rules').items.length, 2);
});

test('picks: at most 3, at most two per topic, deterministic explainable strings, all modes non-empty', () => {
  const titles = [
    '零基础教程：Python 自动生成周报的完整步骤与示例',
    'GitHub Actions 自动化部署指南：逐步配置与代码示例',
    'JavaScript 调试方法实战：从复现到验证的流程',
    '用 Docker 自托管模型：安装、配置与回归实测',
    '教程：如何用脚本清单检查并自动生成工作流配置',
  ];
  const all = titles.map((title, i) => good({ id: `a_topic_${i}`, eventId: `evt_t${i}`, title }));
  const local = good({
    id: 'a_local',
    eventId: 'evt_local',
    title: '手把手教程：把旧电脑改造成本地推理服务并实测成本',
    topic: '本地部署',
    summary: '作者实测并给出步骤、配置、脚本与性能对比数据，开源了示例。',
  });
  const result = rank([...all, local], [], {}, DAY, 'rules');
  assert.equal(result.picks.length, 3);
  assert.equal(result.items.filter((i) => i.picked).length, 3);
  const counts = {};
  for (const p of result.picks) {
    counts[p.topic] = (counts[p.topic] || 0) + 1;
    assert.ok(counts[p.topic] <= 2, `${p.topic} <= 2 picks`);
    for (const field of ['problem', 'reason', 'limits', 'action']) {
      assert.equal(typeof p[field], 'string');
      assert.ok(p[field].length > 20, `${field} is explanatory`);
    }
    assert.ok(Array.isArray(p.evidenceSignals) && p.evidenceSignals.length > 0);
    assert.equal(p.pickStatus, '精选');
    assert.equal(p.picked, true);
    assert.match(p.reason, /规则评分/);
    assert.match(p.limits, /未独立复现/);
    assert.match(p.limits, /链接状态/);
  }
  assert.ok(result.items.some((i) => !i.picked && i.pickStatus === '同主题已满两席'));
  assert.ok(result.items.find((i) => i.id === 'a_local').picked, 'other topic is represented');

  // Trust and model modes produce the same set of eligible articles here.
  for (const mode of ['rules', 'trust', 'model']) {
    const r = rank([...all, local], [], {}, DAY, mode);
    assert.equal(r.picks.length, 3);
    assert.equal(new Set(r.picks.map((p) => p.id)).size, 3);
    assert.ok(r.picks.every((p) => p.picked && p.pickStatus === '精选'));
  }
});

test('pick actions are concise and keyed to collaboration, evaluation, troubleshooting, deployment, and knowledge work', () => {
  const actionFor = (overrides) => {
    const result = rank([good(overrides)], [], {}, DAY, 'rules');
    assert.equal(result.picks.length, 1, overrides.title);
    return result.picks[0].action;
  };
  const collaboration = actionFor({
    id: 'a_collab',
    title: '万字实操｜小团队多 Agent 协作：七步让 Claude 和 Codex 不撞车',
    summary: '作者用真实对照实验指出小团队多 Agent 冲突源于彼此信息不可见，并给出七步、11 个文件与两个脚本的落地流程。',
  });
  assert.match(collaboration, /两个独立小任务|要改的文件|重叠/);
  const evaluation = actionFor({
    id: 'a_eval',
    title: '用 Open-source Evals 平台评估模型与智能体',
    summary: '项目提供评估、基准与可复现实验数据，并给出步骤、配置与脚本。',
  });
  assert.match(evaluation, /固定样例|成功率|失败案例/);
  const troubleshooting = actionFor({
    id: 'a_debug',
    title: 'Agent 工程难题库：最小复现与排查步骤',
    summary: '文章给出可复现的步骤、配置和实测数据，先复现失败场景再逐项验证修复。',
  });
  assert.match(troubleshooting, /复现失败场景|排查步骤/);
  const deployment = actionFor({
    id: 'a_deploy',
    title: '手把手教程：把旧电脑改造成本地推理服务并实测成本',
    summary: '作者实测并给出步骤、配置、脚本与性能对比数据，开源了示例。',
    topic: '本地部署',
  });
  assert.match(deployment, /依赖|配置|显存|最小实例/);
  const knowledge = actionFor({
    id: 'a_knowledge',
    title: '手把手教程：搭建可自我迭代的个人知识库',
    summary: '作者给出步骤、模板、配置和脚本，并实测知识库的输出效果。',
    topic: '知识库',
  });
  assert.match(knowledge, /非敏感资料|最小知识库|自动化流程/);
  for (const action of [collaboration, evaluation, troubleshooting, deployment, knowledge]) {
    assert.ok(action.length <= 60, `action should be concise: ${action}`);
    assert.doesNotMatch(action, /^先读原文核对前提，再围绕/);
  }
  assert.equal(new Set([collaboration, evaluation, troubleshooting, deployment, knowledge]).size, 5);
});

test('100-item parse and rank stay comfortably inside the 5s parse / 2s ranking budgets', () => {
  const items = Array.from({ length: 100 }, (_, i) =>
    bbItem({
      slug: `perf${String(i).padStart(4, '0')}`,
      title: `性能样本 ${i}：用 Python 脚本执行自动化步骤`,
      summary: '作者实测可复现方法，给出步骤、配置、代码示例和评测数据。',
      pub: `Sat, 26 Dec 2026 01:${String(i % 60).padStart(2, '0')}:${String(Math.floor(i / 60)).padStart(2, '0')} GMT`,
    }),
  );
  const xml = rss({ items });
  const parseStart = performance.now();
  const parsed = parseFeed(xml, sources[0], '2026-12-26');
  const parseMs = performance.now() - parseStart;
  assert.equal(parsed.length, 100);
  assert.ok(parseMs < 5000, `parse took ${parseMs.toFixed(1)}ms`);
  const rankStart = performance.now();
  const result = rank(parsed, [], {}, '2026-12-26', 'rules');
  const rankMs = performance.now() - rankStart;
  assert.ok(result.items.length <= 100);
  assert.ok(result.picks.length <= 3);
  assert.ok(rankMs < 2000, `rank took ${rankMs.toFixed(1)}ms`);
});
