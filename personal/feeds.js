// feeds.js — zero-dependency RSS/Atom collection for the personal digest.
// Portable core: no node:* imports and no local files. Node and Workers both
// provide fetch, URL, TextDecoder-compatible strings and AbortSignal.timeout.

/** Configured feeds. `days` is optional; absent means only the requested day. */
export const sources = [
  {
    id: 'bestblogs-ai',
    name: 'BestBlogs · 中文 AI',
    url: 'https://www.bestblogs.dev/zh/feeds/rss?category=ai&type=article',
    // The public feed has no original-URL field. Its article pages do. Worker
    // runs keep this bounded; Node callers may pass {pageLimit: 100}.
    pageLimit: 15,
    days: 3,
  },
  {
    id: 'simonw',
    name: 'Simon Willison',
    url: 'https://simonwillison.net/atom/everything/',
  },
  { id: 'sspai', name: '少数派', url: 'https://sspai.com/feed' },
  {
    id: 'github-trending',
    name: 'GitHub Trending',
    url: 'https://github.com/trending?since=daily',
    type: 'html',
  },
];

const SUMMARY_LIMIT = 420;
const DEFAULT_PAGE_LIMIT = 15;
const FETCH_TIMEOUT_MS = 20_000;
const PAGE_TIMEOUT_MS = 12_000;
const REPOST_HOSTS = new Set(['aigamehot.com', 'www.aigamehot.com']);
export const TOPICS = [
  'AI 编程',
  'Agent',
  '办公自动化',
  '知识库',
  '本地部署',
  '模型研究',
  '行业观察',
  '其他',
];

const NAMED_ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  middot: '·',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”',
};

export function decodeEntities(value = '') {
  return String(value)
    .replace(/&#x([0-9a-f]+);/gi, (m, hex) => {
      const cp = Number.parseInt(hex, 16);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, dec) => {
      const cp = Number(dec);
      return Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&([a-z]+);/gi, (m, name) => NAMED_ENTITIES[name.toLowerCase()] ?? m);
}

function normalizeSpace(value = '') {
  return String(value)
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** HTML to readable plain text. Block boundaries become newlines. */
export function stripHtml(value = '') {
  let text = String(value ?? '');
  text = text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(
      /<\/?(?:p|div|br|li|ul|ol|h[1-6]|tr|td|th|section|article|blockquote|pre|figure|figcaption|table|header|footer)\b[^>]*>/gi,
      '\n',
    )
    .replace(/<[^>]*>/g, ' ');
  text = decodeEntities(text);
  return normalizeSpace(
    text
      .split('\n')
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .join('\n'),
  );
}

function clipChars(value, max = SUMMARY_LIMIT) {
  const chars = Array.from(String(value ?? ''));
  if (chars.length <= max) return chars.join('');
  return chars.slice(0, Math.max(0, max - 1)).join('').trimEnd() + '…';
}

function splitLines(value = '') {
  return String(value ?? '')
    .split(/\n+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
}

const BOILERPLATE_LINE =
  /^(?:阅读完整文章|阅读全文|查看全文|查看原文|继续阅读|展开全文|read more|continue reading|view original|original(?: article)?)[.。!！→>\s]*$/i;
const SUMMARY_HEADING = /(?:一句话摘要|内容摘要|摘要|one[- ]sentence summary|summary)[:：]?\s*/i;
const TRAILING_CTA =
  /\s*(?:阅读完整文章|阅读全文|查看全文|查看原文|继续阅读|展开全文|read more|continue reading|view original|original article)\s*[.。!！→>]*\s*$/i;

function stripTrailingCta(value) {
  let text = String(value || '').trim();
  for (let i = 0; i < 2 && TRAILING_CTA.test(text); i++) text = text.replace(TRAILING_CTA, '').trim();
  return text;
}

/** Clean an RSS/Atom HTML fragment into a short, readable plain-text summary. */
export function cleanSummary(html = '') {
  const lines = splitLines(stripHtml(html));
  if (!lines.length) return '';
  // BestBlogs descriptions begin with "一句话摘要". Prefer that sentence over
  // the much longer detail/opinion sections; keep provenance in raw.
  for (let i = 0; i < lines.length; i++) {
    if (!/一句话摘要|one[- ]sentence summary/i.test(lines[i])) continue;
    const inline = lines[i]
      .replace(/^.*?(?:一句话摘要|one[- ]sentence summary)[：:]?\s*/i, '')
      .split(/\s*(?:[📝💡📌🔗]|详细摘要|主要观点|key points|detailed summary|full summary)\s*/i)[0]
      .trim();
    const chosen = inline && !/^[📌📝💡🔗\s]*$/.test(inline)
      ? inline
      : lines.slice(i + 1).find((line) => !BOILERPLATE_LINE.test(line) && !SUMMARY_HEADING.test(line));
    if (chosen) {
      const cleaned = stripTrailingCta(chosen.replace(/^[📌📝💡·\-\s]+/, ''));
      if (cleaned) return clipChars(cleaned);
    }
  }
  const body = lines
    .filter((line) => !BOILERPLATE_LINE.test(line))
    .map((line) => line.replace(SUMMARY_HEADING, '').replace(/^[📌📝💡🔗·\-\s]+/, '').trim())
    .filter((line) => !/^(?:详细摘要|主要观点|key points|detailed summary)$/i.test(line))
    .filter(Boolean);
  if (body.length) {
    const first = stripTrailingCta(body[0].split(/\s*[📝💡📌🔗]\s*/)[0].trim());
    if (first && first !== body[0]) return clipChars(first);
  }
  return clipChars(stripTrailingCta(body.join(' ')));
}

/** Strip feed-level HTML decoration from a title without rewriting its words. */
export function cleanTitle(value = '') {
  return normalizeSpace(stripHtml(value).replace(/\s+-\s+BestBlogs(?:\.dev)?\s*$/i, ''));
}

function parseAuthor(raw = '') {
  let value = normalizeSpace(stripHtml(raw));
  if (!value) return '';
  // "noreply@example.com (Publication Name)" is common in RSS.
  const emailThenName = value.match(/^[^\s()]+@[^\s()]+\s*\(([^()]+)\)\s*$/);
  if (emailThenName) value = emailThenName[1].trim();
  // "Publication Name <noreply@example.com>"
  const nameThenEmail = value.match(/^(.+?)\s*<[^<>\s]+@[^<>\s]+>\s*$/);
  if (nameThenEmail) value = nameThenEmail[1].trim();
  value = value.replace(/^by\s+/i, '').replace(/\s+/g, ' ').trim();
  return value;
}

function isInstitution(author = '') {
  return /(?:官方|实验室|研究院|研究所|大学|学院|出版社|社区|杂志|周刊|日报|晚报|新闻|媒体|集团|公司|中心|协会|组织|Labs?\b|Research\b|Foundation\b|University\b|Institute\b|News\b|Times\b|Google\b|OpenAI\b|Anthropic\b|Microsoft\b|Meta\b|NVIDIA\b|AWS\b|Hugging Face\b|LangChain\b|量子位|机器之心|新智元|智源|少数派|IT之家|InfoQ|36氪|开源中国)/i.test(
    author,
  );
}

function authorRole(author, title = '') {
  if (/转载|reposted\b|repost\b/i.test(`${author} ${title}`)) return '转载者';
  if (/(?:译|翻译)(?:者|：|:|\b)|translator\b/i.test(author)) return '译者';
  if (!author) return '待核实';
  if (isInstitution(author)) return '机构';
  return '待核实';
}

/** Tiny deterministic 64-bit FNV-1a hash (UTF-16 code units), hex encoded. */
export function stableHash(value = '') {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const text = String(value);
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

const TRACKING_PARAMS = new Set([
  'entry',
  'ref',
  'ref_src',
  'ref_url',
  'fbclid',
  'gclid',
  'yclid',
  'msclkid',
  'mc_cid',
  'mc_eid',
  'mkt_tok',
  'igshid',
  'spm',
  'scm',
  'share_source',
  'share_medium',
  'share_from',
  'share_token',
  'share_token_id',
  '_hsenc',
  '_hsmi',
]);

function isTrackingParam(name) {
  const key = name.toLowerCase();
  return key.startsWith('utm_') || TRACKING_PARAMS.has(key);
}

/**
 * Normalize a clickable URL: drop fragments and known tracking params, keep
 * identity parameters (notably WeChat __biz/mid/idx/sn/chksm and friends).
 */
export function canonicalizeUrl(raw = '', base) {
  const decoded = decodeEntities(normalizeSpace(raw));
  if (!decoded) return '';
  try {
    const parsed = new URL(decoded, base);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    parsed.hash = '';
    // BestBlogs uses /en/article or /zh/article for the same article id.
    if (parsed.hostname === 'bestblogs.dev' || parsed.hostname === 'www.bestblogs.dev') {
      parsed.pathname = parsed.pathname.replace(/^\/(?:en|zh)(?=\/article\/)/i, '');
    }
    const keep = [];
    for (const [key, value] of parsed.searchParams.entries()) {
      if (!isTrackingParam(key)) keep.push([key, value]);
    }
    keep.sort((a, b) => (a[0] === b[0] ? (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0) : a[0] < b[0] ? -1 : 1));
    parsed.search = '';
    for (const [key, value] of keep) parsed.searchParams.append(key, value);
    if (parsed.pathname.length > 1) parsed.pathname = parsed.pathname.replace(/\/+$/, '');
    return parsed.toString().replace(/\/$/, (m, offset, full) => (full.endsWith('/') && parsed.pathname === '/' ? '/' : ''));
  } catch {
    return '';
  }
}

function urlHost(raw) {
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return '';
  }
}

function isBestblogsUrl(raw) {
  const host = urlHost(raw);
  return host === 'bestblogs.dev' || host === 'www.bestblogs.dev';
}

function isArticleUrl(raw) {
  try {
    return isBestblogsUrl(raw) && /^\/(?:(?:zh|en)\/)?article\/[^/]+/i.test(new URL(raw).pathname);
  } catch {
    return false;
  }
}

function isRepostHost(raw) {
  const host = urlHost(raw);
  return REPOST_HOSTS.has(host) || [...REPOST_HOSTS].some((h) => host.endsWith(`.${h}`));
}

/** YYYY-MM-DD in Asia/Shanghai (fixed UTC+8, no daylight saving). */
export function shanghaiDay(value) {
  const ms = value instanceof Date ? value.valueOf() : new Date(value).valueOf();
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 8 * 3600_000).toISOString().slice(0, 10);
}

function dayNumber(day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || ''))) return NaN;
  return Date.UTC(+day.slice(0, 4), +day.slice(5, 7) - 1, +day.slice(8, 10)) / 86_400_000;
}

/** days=1 means [day]; days=3 means [day-2, day-1, day], never future items. */
export function inDayWindow(publishedAt, day, days = 1) {
  const anchor = dayNumber(day);
  const actual = dayNumber(shanghaiDay(publishedAt));
  const span = Number.isFinite(Number(days)) ? Math.max(1, Math.trunc(Number(days))) : 1;
  if (!Number.isFinite(anchor) || !Number.isFinite(actual)) return false;
  const delta = anchor - actual;
  return delta >= 0 && delta < span;
}

function xmlDecode(value = '') {
  return decodeEntities(String(value).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1'));
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function pickTag(block, name) {
  const re = new RegExp(`<${escapeRegex(name)}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escapeRegex(name)}>`, 'i');
  const match = block.match(re);
  return match ? match[1] : '';
}

function attr(attrs = '', name) {
  const re = new RegExp(`(?:^|\\s)${escapeRegex(name)}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const match = attrs.match(re);
  return match ? decodeEntities(match[1] ?? match[2] ?? match[3] ?? '') : '';
}

function rawTagAttrs(block, name) {
  const out = [];
  const re = new RegExp(`<${escapeRegex(name)}\\b([^>]*?)\\/?>`, 'gi');
  for (const match of block.matchAll(re)) out.push(match[1] || '');
  return out;
}

function pickText(block, names) {
  for (const name of names) {
    const raw = pickTag(block, name);
    if (raw) return xmlDecode(raw).trim();
  }
  return '';
}

function extractLink(block) {
  // Atom may list <link rel="self">, image, etc. Prefer alternate HTML links.
  const linkAttrs = rawTagAttrs(block, 'link');
  const candidates = [];
  for (const attrs of linkAttrs) {
    const href = attr(attrs, 'href');
    if (!href) continue;
    const rel = attr(attrs, 'rel').toLowerCase();
    const type = attr(attrs, 'type').toLowerCase();
    if (rel === 'self' || rel === 'replies' || rel === 'enclosure' || rel === 'hub') continue;
    candidates.push({ href, score: rel === 'alternate' || !rel ? 3 : 1, type });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (candidates[0]?.href) return xmlDecode(candidates[0].href);
  const rssLink = pickText(block, ['link']);
  if (rssLink && /^https?:\/\//i.test(rssLink)) return rssLink;
  const guid = pickText(block, ['guid', 'id']);
  if (/^https?:\/\//i.test(guid)) return guid;
  return '';
}

function originalFromRawItem(block, selfCanonical) {
  for (const name of [
    'originalUrl',
    'original_url',
    'origLink',
    'orig_link',
    'sourceUrl',
    'source_url',
    'articleUrl',
    'article_url',
  ]) {
    const candidate = pickText(block, [name]);
    if (candidate && /^https?:\/\//i.test(candidate)) return candidate;
  }
  for (const attrs of rawTagAttrs(block, 'originalUrl')) {
    const candidate = attr(attrs, 'url') || attr(attrs, 'href');
    if (candidate) return candidate;
  }
  // Atom <link rel="original"> or <link rel="canonical"> when it differs from self.
  for (const attrs of rawTagAttrs(block, 'link')) {
    const rel = attr(attrs, 'rel').toLowerCase();
    if (rel !== 'original' && rel !== 'canonical') continue;
    const candidate = attr(attrs, 'href');
    if (candidate && canonicalizeUrl(candidate) !== selfCanonical) return candidate;
  }
  return '';
}

const ORIGINAL_LABEL = /查看原文|阅读原文|原文链接|查看原始|original article|view original|read original/i;
const REPOST_LABEL = /^\s*(?:转载|授权转载|repost(?:ed)?\s*[:：])/i;

function labeledOriginalLinks(html = '', selfCanonical = '') {
  const out = [];
  for (const match of String(html).matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const href = attr(match[1], 'href');
    const label = normalizeSpace(stripHtml(match[2]));
    if (!href || !ORIGINAL_LABEL.test(label)) continue;
    const canonical = canonicalizeUrl(href);
    if (!canonical || canonical === selfCanonical) continue;
    out.push(canonical);
  }
  return out;
}

function normalizeTitleKey(title = '') {
  return normalizeSpace(title)
    .toLowerCase()
    .replace(/[\s\u3000]/g, '')
    .replace(/[!"#$%&'()*+,./:;<=>?@[\\\]^_`{|}~，。！？：；、“”‘’（）【】《》—–·…\-_]/g, '');
}

const MATCH_GROUPS = {
  howto: [
    ['教程/指南', /教程|指南|手把手|how\s+to|tutorial|walkthrough|playbook|cookbook/i],
    ['实操/复盘', /实操|实战|落地|hands[- ]on|case study|案例|复盘|踩坑|翻车|postmortem|lessons? learned/i],
    ['步骤/方法', /步骤|方法论|step[- ]by[- ]step|\bsteps?\b|工作流|workflow|pipeline|如何|怎么|怎样/i],
    [
      '部署/配置',
      /自托管|部署(?:教程|指南|步骤|配置)|如何部署|怎么部署|配置(?:教程|指南|步骤|方法)|安装(?:并|与|教程|步骤|配置)|self[- ]host|deploy(?:ing)?\s+(?:a|an|your|the)\b|configure\s+(?:your|a|an|the)\b|installation|setup|set up/i,
    ],
  ],
  practical: [
    ['代码/命令', /代码(?!库)|脚本|命令行|\b(?:pip|npm|npx|curl|docker|git|python|javascript|typescript|ffmpeg|cli)\b|```/i],
    ['模板/配置', /提示词|模板|配置文件|prompt|template|yaml|json|\.env\b/i],
    ['步骤/清单', /步骤|第一步|先.{1,24}再|清单|列出|检查|尝试|建议|示例|复现|experiment|reproduc|first step|start by|try\b/i],
    ['仓库/项目', /github\.com\/[\w.-]+\/[\w.-]+|\brepo(?:sitory)?\b|开源项目/i],
  ],
  evidence: [
    ['基准/评测', /基准|评测|benchmark|\bevals?\b|评估/i],
    ['实验/实测', /实验|实测|复现|测试|对照|消融|experiment|reproduc|measured|ablation|a\/b|回归/i],
    ['数据/指标', /数据|指标|\d+(?:\.\d+)?\s*%|dataset|metric|accuracy|延迟|吞吐|显存|速度/i],
    ['源码/论文/报告', /源码|源代码|论文|技术报告|\breport\b|\bpaper\b|开源|open[- ]source|pull request|changelog|release notes/i],
  ],
  experience: [
    ['复盘/案例', /复盘|踩坑|翻车|教训|经验|案例|实践|production|实战|真实|postmortem|case study|lesson/i],
  ],
  novelty: [
    ['发布/更新', /发布|推出|开源|更新|升级|新版|新增|首次|新方法|changelog|release|launch|open[- ]source|update|\bnew\b|introduc|v\d+\.\d+/i],
    ['新结果/做法', /实测|复现|新方法|改进|突破|首次|发现|报告|研究|教程|指南|复盘|案例|lesson|finding|study|tutorial|guide/i],
  ],
};

function matches(text, patterns) {
  const labels = [];
  for (const [label, re] of patterns) if (re.test(text)) labels.push(label);
  return labels;
}

/**
 * Deterministic, inspectable text cues shared by ranking and by page-lookup
 * prioritization. These are discovery heuristics, never verified facts.
 */
export function articleSignals(article = {}) {
  const tags = Array.isArray(article.tags) ? article.tags.join(' ') : '';
  const rawText = normalizeSpace(`${article.title || ''} ${article.summary || ''} ${tags}`);
  // A sentence saying "没有给出步骤或实验数据" is evidence of absence, not a
  // how-to/data signal. Drop common negated clauses before lexical cues fire.
  const text = normalizeSpace(
    rawText.replace(
      /(?:没有|并未|未|无|不含|缺乏|缺少)(?:给出|提供|包含|涉及|使用|提出)?[^。；;，,\n]{0,28}/g,
      ' ',
    ),
  );
  const practical = matches(text, MATCH_GROUPS.practical);
  const howto = matches(text, MATCH_GROUPS.howto);
  const evidence = matches(text, MATCH_GROUPS.evidence);
  const experience = matches(text, MATCH_GROUPS.experience);
  const novelty = matches(text, MATCH_GROUPS.novelty);
  const procedure = /步骤|第一步|先.{1,24}再|清单|模板|示例|复现|experiment|reproduc|first step|start by|\btry\b/i.test(text);
  if (article.kind === '项目') evidence.push('项目源码');
  return { howto, practical, evidence, experience, novelty, procedure };
}

/** Classify an article into one of the reader's stable topics. */
export function classifyTopic(...parts) {
  const text = normalizeSpace(
    parts
      .flat()
      .filter(Boolean)
      .map((part) => String(part))
      .join(' '),
  );
  if (
    /AI\s*编程|AI\s*编码|coding agent|claude code|codex|cursor|copilot|编程助手|编程|程序员|开发者|开发工具|代码|代码库|软件工程|IDE\b|prompt engineering|提示词工程|frontend|backend|full[- ]stack/i.test(
      text,
    )
  ) {
    return 'AI 编程';
  }
  if (
    /知识库|RAG\b|检索增强|向量数据库|向量检索|embedding|语义搜索|知识管理|笔记|second brain|retrieval/i.test(
      text,
    )
  ) {
    return '知识库';
  }
  if (
    /本地部署|私有化|自托管|self[- ]host|本地运行|本地模型|端侧|on[- ]device|ollama|llama\.cpp|vllm|MLX|llama|推理服务|显存|GPU\b|模型服务|量化|部署/i.test(
      text,
    )
  ) {
    return '本地部署';
  }
  if (
    /\bagent(?:s|ic)?\b|智能体|多代理|multi[- ]agent|工具调用|MCP\b|computer use|autonomous|自主代理|编排/i.test(
      text,
    )
  ) {
    return 'Agent';
  }
  if (
    /论文|研究|基准|评测|benchmark|模型训练|预训练|微调|fine[- ]tun|强化学习|RLHF|对齐|蒸馏|架构|算法|多模态|大模型|大语言模型|LLM\b|推理能力|数据集|embedding|图像模型|视频模型|语音模型|世界模型/i.test(
      text,
    )
  ) {
    return '模型研究';
  }
  if (
    /办公自动化|办公|office|PPT\b|Excel\b|表格|文档|邮件|会议|飞书|Notion\b|Obsidian|自动化|工作流|效率工具|生产力|productivity|workflow/i.test(
      text,
    )
  ) {
    return '办公自动化';
  }
  if (
    /融资|估值|收购|IPO|财报|市场|商业|公司|创业|政策|监管|芯片|行业|新闻|发布|产品|价格|订阅|战略|投资|裁员/i.test(
      text,
    )
  ) {
    return '行业观察';
  }
  return '其他';
}

export function classifyKind(article = {}) {
  if (article.kind === '项目') return '项目';
  const title = String(article.title || '');
  // "如何做自动化周报" is a how-to article, not a weekly digest.
  if (/如何|怎么|怎样|手把手|教程|指南|从零|入门|踩坑|复盘|实测/.test(title)) return '文章';
  if (
    /(?:日报|周报|早报|晚报|周刊|月刊|周选|合集|汇总|盘点|速览|简报|newsletter|roundup|weekly|daily digest)/i.test(
      title,
    )
  ) {
    return '汇编';
  }
  return '文章';
}

function feedTitle(xml) {
  const channel = xml.match(/<channel\b[^>]*>([\s\S]*?)<\/channel>/i)?.[1];
  const feed = xml.match(/<feed\b[^>]*>([\s\S]*?)<\/feed>/i)?.[1];
  const root = channel || feed || '';
  return normalizeSpace(stripHtml(xmlDecode(pickTag(root, 'title'))));
}

function articleId(url) {
  return `a_${stableHash(canonicalizeUrl(url))}`;
}

function scoreHint(article) {
  // Prefer potentially useful methods when the page budget is smaller than
  // the catch-up window. This mirrors ranking's cue groups, without trust.
  const signals = articleSignals(article);
  const focus = ['AI 编程', 'Agent', '办公自动化', '知识库', '本地部署'].includes(article.topic);
  const rawScore = Number(article.raw?.score);
  return (
    signals.howto.length * 3 +
    signals.practical.length * 2 +
    (signals.evidence.length ? 2 : 0) +
    (signals.experience.length ? 1 : 0) +
    (focus ? 3 : 0) +
    (Number.isFinite(rawScore) ? rawScore / 100 : 0)
  );
}

function buildArticle(fields, source, day) {
  const title = cleanTitle(fields.titleRaw);
  if (!title) return null;
  const selfCanonical = canonicalizeUrl(fields.linkRaw);
  if (!selfCanonical) return null;
  const publishedMs = new Date(fields.dateRaw).valueOf();
  if (!Number.isFinite(publishedMs)) return null;
  const publishedAt = new Date(publishedMs).toISOString();
  const days = source.days ?? 1;
  if (day && !inDayWindow(publishedAt, day, days)) return null;
  // Optional caller-supplied edition bounds: strictly after `from` and
  // inclusive of `to` (ISO timestamps). Applied before any page lookup.
  const fromMs = source.from ? Date.parse(source.from) : NaN;
  const toMs = source.to ? Date.parse(source.to) : NaN;
  if (Number.isFinite(fromMs) && publishedMs <= fromMs) return null;
  if (Number.isFinite(toMs) && publishedMs > toMs) return null;

  const aggregate = isArticleUrl(selfCanonical) ? selfCanonical : '';
  let originalRaw = fields.originalRaw ? canonicalizeUrl(fields.originalRaw) : '';
  if (originalRaw === selfCanonical) originalRaw = '';
  const originalKnown = Boolean(originalRaw);
  const explicitRepost =
    fields.explicitRepost ||
    REPOST_LABEL.test(title) ||
    (/转载|repost/i.test(fields.authorRaw || '') && !/原创/.test(fields.authorRaw || ''));

  let url;
  let linkStatus;
  let originalUrl;
  let aggregateUrl;
  if (aggregate) {
    aggregateUrl = aggregate;
    if (originalKnown) {
      url = originalRaw;
      originalUrl = originalRaw;
      linkStatus = explicitRepost ? '转载' : '原帖待核实';
    } else {
      url = aggregate;
      linkStatus = explicitRepost ? '转载' : '仅摘要';
    }
  } else {
    url = originalKnown ? originalRaw : selfCanonical;
    originalUrl = url;
    // An explicit original URL discovered in a non-direct feed is still only a
    // pointer until the destination body/signature is verified.
    linkStatus = explicitRepost ? '转载' : originalKnown ? '原帖待核实' : '直达原文';
  }

  const author = parseAuthor(fields.authorRaw);
  const authorId = author
    ? `author:${author.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')}`
    : `source:${source.id}`;
  const summary = cleanSummary(fields.descriptionRaw);
  const tags = [...new Set([...(fields.categories || []), ...(fields.keywords || [])].map(normalizeSpace).filter(Boolean))];
  const topic = classifyTopic(title, summary, tags, fields.feedTitle);
  const numericScore = Number(fields.scoreRaw);
  const article = {
    id: articleId(originalUrl || url),
    title,
    url,
    author: author || source.name || source.id,
    authorId,
    authorRole: authorRole(author, title),
    topic,
    summary,
    publishedAt,
    kind: '文章',
    linkStatus,
    source: source.name || fields.feedTitle || source.id,
    sourceId: source.id,
    domain: urlHost(url),
    tags,
    raw: {
      sourceId: source.id,
      sourceName: source.name || fields.feedTitle || source.id,
      feedTitle: fields.feedTitle,
      guid: fields.guidRaw,
      link: fields.linkRaw,
      originalLink: fields.originalRaw || null,
      title: fields.titleRaw,
      author: fields.authorRaw || '',
      publishedAtRaw: fields.dateRaw,
      descriptionHtml: fields.descriptionRaw,
      categories: fields.categories || [],
      keywords: fields.keywords || [],
      enclosureUrl: fields.enclosureUrl || '',
      score: Number.isFinite(numericScore) ? numericScore : null,
      itemXml: fields.itemXml || '',
    },
  };
  if (originalUrl) article.originalUrl = originalUrl;
  if (aggregateUrl) article.aggregateUrl = aggregateUrl;
  if (aggregate) {
    article.raw.aggregateUrl = aggregateUrl || null;
    article.raw.originalLookup = originalKnown ? 'feed-raw' : 'pending-page';
  }
  if (originalKnown) {
    article.raw.originalVerified = false;
    article.raw.originalLookup = 'feed-raw';
  }
  if (explicitRepost) article.raw.explicitRepost = true;
  article.kind = classifyKind(article);
  article._lookupPriority = scoreHint(article);
  return article;
}

/**
 * Parse RSS 2.0 / Atom offline. Returns every item whose Asia/Shanghai date is
 * inside the inclusive window: source.days=1 -> [day], source.days=3 -> last
 * three calendar days ending at day. Never drops an item for relevance.
 */
export function parseFeed(xml, source = {}, day) {
  if (typeof xml !== 'string') throw new TypeError('parseFeed expects XML text');
  const src = {
    id: source.id || `feed-${stableHash(source.url || 'unknown')}`,
    name: source.name || '',
    url: source.url || '',
    days: source.days,
    from: source.from,
    to: source.to,
  };
  const title = feedTitle(xml);
  const blocks = xml.match(/<(item|entry)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi) || [];
  const out = [];
  for (const block of blocks) {
    const linkRaw = extractLink(block);
    const canonicalSelf = canonicalizeUrl(linkRaw);
    const descriptionRaw = pickText(block, ['description', 'summary', 'content:encoded', 'content']);
    const categories = rawTagAttrs(block, 'category')
      .map((attrs) => attr(attrs, 'term') || attr(attrs, 'label'))
      .filter(Boolean);
    const catTexts = [...block.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)]
      .map((m) => normalizeSpace(stripHtml(xmlDecode(m[1]))))
      .filter(Boolean);
    const keywords = pickText(block, ['keywords', 'subject'])
      .split(/[,，;；]/)
      .map(normalizeSpace)
      .filter(Boolean);
    const explicitOriginal =
      originalFromRawItem(block, canonicalSelf) ||
      labeledOriginalLinks(descriptionRaw, canonicalSelf)[0] ||
      '';
    const enclosureAttrs = rawTagAttrs(block, 'enclosure')[0] || '';
    const isRepostAttr = rawTagAttrs(block, 'isRepost').length > 0;
    const article = buildArticle(
      {
        itemXml: block,
        titleRaw: pickText(block, ['title']),
        linkRaw,
        guidRaw: pickText(block, ['guid', 'id']),
        dateRaw: pickText(block, ['pubDate', 'published', 'updated', 'dc:date', 'date']),
        descriptionRaw,
        authorRaw: pickText(block, ['author', 'dc:creator', 'creator', 'itunes:author']),
        categories: [...new Set([...categories, ...catTexts])],
        keywords,
        originalRaw: explicitOriginal,
        explicitRepost: isRepostAttr,
        enclosureUrl: attr(enclosureAttrs, 'url'),
        scoreRaw: pickText(block, ['score']),
        feedTitle: title,
      },
      src,
      day,
    );
    if (article) {
      delete article._lookupPriority;
      out.push(article);
    }
  }
  return out.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
}

/** Extract repos from GitHub's Trending HTML. No third-party parser needed. */
export function parseGithubTrending(html, source = {}, day = shanghaiDay(new Date())) {
  if (typeof html !== 'string') return [];
  const observedAt = new Date(`${day}T04:00:00.000Z`).toISOString(); // 12:00 Shanghai
  const out = [];
  for (const block of html.split(/<article\b/i).slice(1)) {
    const end = block.search(/<\/article>/i);
    const row = end >= 0 ? block.slice(0, end) : block;
    const repoMatch = row.match(/href="\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)"/);
    if (!repoMatch) continue;
    const repo = repoMatch[1];
    const repoLink = `https://github.com/${repo}`;
    const rawDescription = row.match(/<p\b[^>]*class="[^"]*col-9[^"]*"[^>]*>([\s\S]*?)<\/p>/i)?.[1] || '';
    const language = normalizeSpace(stripHtml(row.match(/itemprop="programmingLanguage"[^>]*>([^<]+)</i)?.[1] || ''));
    const starsToday = row.match(/([\d,]+)\s+stars today/i)?.[1] || '';
    const description = cleanSummary(rawDescription);
    const summaryParts = [description, language ? `语言：${language}` : '', starsToday ? `今日新增 ${starsToday} stars` : ''].filter(Boolean);
    const owner = repo.split('/')[0];
    const article = {
      id: articleId(repoLink),
      title: repo,
      url: repoLink,
      originalUrl: repoLink,
      author: owner,
      authorId: `author:${owner.normalize('NFKC').toLowerCase()}`,
      authorRole: '待核实',
      topic: classifyTopic(repo, description, language),
      summary: clipChars(summaryParts.join(' · ')),
      publishedAt: observedAt,
      kind: '项目',
      linkStatus: '直达原文',
      source: source.name || 'GitHub Trending',
      sourceId: source.id || 'github-trending',
      domain: 'github.com',
      tags: ['GitHub Trending', language].filter(Boolean),
      raw: {
        sourceId: source.id || 'github-trending',
        sourceName: source.name || 'GitHub Trending',
        repo,
        link: repoLink,
        descriptionHtml: rawDescription,
        language,
        starsToday,
        observedDay: day,
      },
    };
    out.push(article);
  }
  return out.sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Extract the "查看原文"/RSC original link from a BestBlogs article page.
 * This confirms only where BestBlogs points; it does not verify the body.
 */
export function extractOriginalFromArticlePage(html, article) {
  if (typeof html !== 'string' || !html) return '';
  const aggregate = canonicalizeUrl(article.aggregateUrl || article.url || '');
  const aggregateId = (() => {
    try {
      return new URL(aggregate).pathname.split('/').filter(Boolean).pop() || '';
    } catch {
      return '';
    }
  })();
  const external = (raw) => {
    const canonical = canonicalizeUrl(raw, aggregate);
    if (!canonical || canonical === aggregate || isBestblogsUrl(canonical)) return '';
    return canonical;
  };
  for (const match of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const label = normalizeSpace(stripHtml(match[2]));
    if (!ORIGINAL_LABEL.test(label)) continue;
    const found = external(attr(match[1], 'href'));
    if (found) return found;
  }
  // Next.js RSC flight data contains: \"url\":\"<original>\",\"readUrl\":\"<aggregate>\".
  const unescaped = html
    .replace(/\\"/g, '"')
    .replace(/\\u0026/gi, '&')
    .replace(/\\\//g, '/');
  for (const match of unescaped.matchAll(/"url":"([^"\\]+)","readUrl":"([^"\\]+)"/g)) {
    const candidate = match[1].replace(/\\\\u0026/gi, '&');
    const read = canonicalizeUrl(match[2].replace(/\\\\u0026/gi, '&'));
    if (!read) continue;
    if (read !== aggregate && !(aggregateId && read.includes(aggregateId))) continue;
    const found = external(candidate);
    if (found) return found;
  }
  return '';
}

async function readResponse(response) {
  if (typeof response === 'string') return response;
  if (!response) throw new Error('empty response');
  if (response.ok === false || (typeof response.status === 'number' && response.status >= 400)) {
    throw new Error(`HTTP ${response.status || 'error'}`);
  }
  if (typeof response.text !== 'function') throw new Error('response has no text()');
  return await response.text();
}

async function fetchText(fetcher, url, timeoutMs, headers) {
  const init = { headers, redirect: 'follow' };
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    init.signal = AbortSignal.timeout(timeoutMs);
  }
  let response;
  try {
    response = await fetcher(url, init);
  } catch (error) {
    const message = String(error?.message || error);
    throw new Error(/abort|timeout/i.test(message) ? `请求超时（${timeoutMs}ms）` : `请求失败：${message}`);
  }
  try {
    return await readResponse(response);
  } catch (error) {
    throw new Error(String(error?.message || error));
  }
}

async function mapLimit(items, limit, fn) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await fn(items[index], index);
    }
  });
  await Promise.all(workers);
}

function attachOriginal(article, original) {
  const canonical = canonicalizeUrl(original);
  if (!canonical) return false;
  article.originalUrl = canonical;
  article.url = canonical;
  article.id = articleId(canonical);
  article.domain = urlHost(canonical);
  article.linkStatus = isRepostHost(canonical) ? '转载' : '原帖待核实';
  article.raw.originalLink = original;
  article.raw.originalLookup = 'bestblogs-page';
  article.raw.originalEvidence = 'BestBlogs 文章页“查看原文”或内嵌 readUrl/url';
  article.raw.originalVerified = false;
  if (!article.raw.aggregateUrl) article.raw.aggregateUrl = article.aggregateUrl;
  return true;
}

/**
 * Bounded original-link lookup. Call repeatedly to process all pending pages
 * in Node: each call handles at most source.pageLimit (default 15, max 100),
 * prioritizes likely methods, and never removes articles. Already resolved or
 * not-found pages are skipped; skipped-limit and transient-error pages are
 * eligible for the next call.
 */
export async function enrichOriginals(articles, source = {}, fetcher = globalThis.fetch) {
  if (!Array.isArray(articles)) throw new TypeError('enrichOriginals expects an article array');
  if (typeof fetcher !== 'function') throw new TypeError('enrichOriginals requires a fetch function');
  const items = articles;
  const retryable = new Set(['pending-page', 'skipped-page-limit', 'error']);
  const pending = items.filter(
    (item) =>
      item.aggregateUrl &&
      !item.originalUrl &&
      item.raw &&
      retryable.has(item.raw.originalLookup),
  );
  const configured = source.pageLimit === 'all' ? 100 : source.pageLimit ?? DEFAULT_PAGE_LIMIT;
  const limit = Math.max(0, Math.min(100, Math.trunc(Number(configured)) || 0));
  // Worker budget goes to likely useful methods first, not merely feed order.
  pending.sort(
    (a, b) =>
      scoreHint(b) - scoreHint(a) ||
      b.publishedAt.localeCompare(a.publishedAt) ||
      a.id.localeCompare(b.id),
  );
  const selected = pending.slice(0, limit);
  for (const item of pending.slice(limit)) {
    if (item.raw.originalLookup === 'pending-page') {
      item.raw.originalLookup = 'skipped-page-limit';
      item.linkStatus = item.raw.explicitRepost ? '转载' : '仅摘要';
    }
  }
  for (const item of items) {
    if (item.raw) delete item.raw._lookupPriority;
    delete item._lookupPriority;
  }
  const headers = {
    'user-agent': 'BestBlogsPersonalDigest/2.0 (+personal RSS reader)',
    accept: 'text/html,application/xhtml+xml',
  };
  await mapLimit(selected, 5, async (item) => {
    delete item.raw.originalLookupError;
    try {
      const html = await fetchText(fetcher, item.aggregateUrl, PAGE_TIMEOUT_MS, headers);
      const original = extractOriginalFromArticlePage(html, item);
      if (original && attachOriginal(item, original)) {
        item.raw.originalLookup = 'bestblogs-page';
      } else {
        item.raw.originalLookup = 'not-found';
        item.linkStatus = item.raw.explicitRepost ? '转载' : '仅摘要';
      }
    } catch (error) {
      item.raw.originalLookup = 'error';
      item.raw.originalLookupError = String(error?.message || error).slice(0, 200);
      item.linkStatus = item.raw.explicitRepost ? '转载' : '仅摘要';
    }
  });
  return items;
}

/**
 * Fetch and parse one source. All items in the day window are returned; a
 * source-level failure throws so the caller can record coverage.error. Per
 * article original-link lookup failures only downgrade that article's status.
 */
export async function collect(source, day, fetcher = globalThis.fetch) {
  if (!source || !source.url) throw new TypeError('collect requires a source with url');
  if (typeof fetcher !== 'function') throw new TypeError('collect requires a fetch function');
  const anchorDay = day || shanghaiDay(new Date());
  if (!dayNumber(anchorDay) && Number.isNaN(dayNumber(anchorDay))) {
    throw new TypeError(`invalid day: ${day}`);
  }
  const isHtml = source.type === 'html' || /github\.com\/trending/i.test(source.url);
  const headers = {
    'user-agent': 'BestBlogsPersonalDigest/2.0 (+personal RSS reader)',
    accept: isHtml
      ? 'text/html,application/xhtml+xml'
      : 'application/atom+xml,application/rss+xml,application/xml;q=0.9,*/*;q=0.8',
  };
  let text;
  try {
    text = await fetchText(fetcher, source.url, source.timeoutMs || FETCH_TIMEOUT_MS, headers);
  } catch (error) {
    throw new Error(`${source.name || source.id}: ${error?.message || error}`);
  }
  if (!text || text.length < 20) throw new Error(`${source.name || source.id}: 响应为空`);
  let items;
  if (isHtml) {
    items = parseGithubTrending(text, source, anchorDay);
  } else {
    items = parseFeed(text, source, anchorDay);
    if (/bestblogs\.dev/i.test(source.url)) items = await enrichOriginals(items, source, fetcher);
  }
  // Source-wide edition bounds also cover the HTML project source.
  if (isHtml && (source.from || source.to)) {
    const fromMs = source.from ? Date.parse(source.from) : NaN;
    const toMs = source.to ? Date.parse(source.to) : NaN;
    items = items.filter((item) => {
      const ms = Date.parse(item.publishedAt);
      return !(Number.isFinite(fromMs) && ms <= fromMs) && !(Number.isFinite(toMs) && ms > toMs);
    });
  }
  return items.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt) || a.id.localeCompare(b.id));
}

export { normalizeTitleKey, clipChars };
