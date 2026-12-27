// ranking.js — synchronous, deterministic author trust, event merging and
// rule-based picks. No model, network or Node-only API is used here.

import {
  articleSignals,
  canonicalizeUrl,
  classifyTopic,
  clipChars,
  normalizeTitleKey,
  shanghaiDay,
  stableHash,
} from './feeds.js';

export const DEFAULT_FOCUS_TOPICS = ['AI 编程', 'Agent', '办公自动化', '知识库', '本地部署'];
export const SUFFICIENT_SAMPLE = 5;

function round(value, digits = 1) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeMethod(method) {
  return String(method ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/**
 * Baseline: 100 * (success + 2) / (success + failure + 4).
 * One independent method counts once. A method with both success and failure,
 * or an explicit conflict, is listed as pending conflict, not as either side.
 * Only evidence dated strictly before `day` is eligible.
 */
export function buildTrust(evidence, day) {
  const groups = new Map();
  asArray(evidence).forEach((entry, index) => {
    if (!entry || typeof entry !== 'object') return;
    const date = String(entry.date ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date >= day) return; // no future / same-day leakage
    if (!entry.authorId || !entry.topic) return;
    const status = String(entry.status || '').toLowerCase();
    if (!['success', 'failure', 'pending', 'conflict'].includes(status)) return;
    const key = `${entry.authorId}\u0000${entry.topic}`;
    if (!groups.has(key)) groups.set(key, new Map());
    const methods = groups.get(key);
    const normalized = normalizeMethod(entry.method);
    const methodKey = normalized || `__row_${entry.url || index}`;
    if (!methods.has(methodKey)) {
      methods.set(methodKey, {
        method: String(entry.method || entry.url || `row-${index}`),
        statuses: new Set(),
        urls: new Set(),
        dates: new Set(),
      });
    }
    const row = methods.get(methodKey);
    row.statuses.add(status);
    if (entry.url) row.urls.add(String(entry.url));
    row.dates.add(date);
  });

  const out = new Map();
  for (const [key, methods] of groups) {
    let success = 0;
    let failure = 0;
    let pending = 0;
    let conflict = 0;
    const links = new Set();
    const evidenceIds = new Set();
    const details = [];
    for (const row of methods.values()) {
      const hasSuccess = row.statuses.has('success');
      const hasFailure = row.statuses.has('failure');
      const hasConflict = row.statuses.has('conflict') || (hasSuccess && hasFailure);
      let status;
      if (hasConflict) {
        status = 'conflict';
        pending++;
        conflict++;
      } else if (hasSuccess) {
        status = 'success';
        success++;
      } else if (hasFailure) {
        status = 'failure';
        failure++;
      } else {
        status = 'pending';
        pending++;
      }
      const urls = [...row.urls];
      for (const url of urls) links.add(url);
      details.push({
        method: row.method,
        status,
        urls,
        dates: [...row.dates].sort(),
      });
    }
    // Stable evidence IDs are useful to the audit UI even though the required
    // contract only depends on links/counts.
    details.forEach((row, i) => evidenceIds.add(`${key.split('\u0000')[0]}:${i}`));
    const verified = success + failure;
    const score = round((100 * (success + 2)) / (success + failure + 4), 1);
    const insufficient = verified < SUFFICIENT_SAMPLE;
    // Bounded symbolic contribution: at most +/- 0.25 point and only on ties.
    const adjustment = insufficient ? 0 : round(((score - 50) / 50) * 0.25, 3);
    out.set(key, {
      success,
      failure,
      pending,
      conflict,
      verified,
      total: success + failure + pending,
      score,
      insufficient,
      adjustment,
      label: insufficient ? '样本不足' : `${score.toFixed(1)}（历史核查基线）`,
      links: [...links].sort(),
      evidenceIds: [...evidenceIds],
      details: details.sort((a, b) => a.method.localeCompare(b.method)),
    });
  }
  return out;
}

function neutralTrust() {
  return {
    success: 0,
    failure: 0,
    pending: 0,
    conflict: 0,
    verified: 0,
    total: 0,
    score: 50,
    insufficient: true,
    adjustment: 0,
    label: '样本不足',
    links: [],
    evidenceIds: [],
    details: [],
  };
}

function excludedReason(article, signals) {
  const title = String(article.title || '');
  const text = `${title} ${article.summary || ''}`;
  if (
    /\[(?:Bugfix|修复|文档|功能|模型|Kernel|Feature|Docs?|Tests?|Refactor|CI|Build)\]/i.test(title) ||
    /Pull Request\s*#\d+|拉取请求\s*#\d+|·\s*(?:vllm|transformers|llama\.cpp|sglang|pytorch)[\w.-]*\/[\w.-]+/i.test(title)
  ) {
    return '代码仓库维护/PR 记录（保留汇总，不直接作为精选方法）';
  }
  if (
    /(?:完成|获得|获|进行|计划|拟).{0,10}(?:融资|增资)|(?:天使|种子|pre-?A|A|B|C|D|E)\s*轮|融资|估值|IPO\b|(?:被|拟)收购|收购.{0,10}(?:公司|股权)|\braises?\s+\$|\bfunding round\b|\bvaluation\b|\bacquisition\b/i.test(
      text,
    )
  ) {
    return '融资/资本新闻（默认不入选精选）';
  }
  if (/传闻|网传|据传|未经证实|小道消息|\brumou?r\b|\bunconfirmed\b|疑似曝光/i.test(text)) {
    return '传闻/未核实消息（默认不入选精选）';
  }
  if (
    /^(?:盘点|榜单|排行榜|TOP\s*\d+|十大|\d+\s*[大个款])|排行榜|年度榜单|热度榜|热搜榜/i.test(
      title,
    ) &&
    signals.howto.length === 0
  ) {
    return '纯榜单（默认不入选精选）';
  }
  if (/盲盒|抽奖|团购|好价|限时折扣|领券|促销|优惠活动/i.test(text)) {
    return '推广/消费资讯（不入选精选）';
  }
  if (article.kind === '汇编') return '汇编/资讯（标记保留，不直接作为精选方法）';
  return '';
}

/**
 * 0-10 explainable article score: task 0-3, action 0-3, evidence 0-2,
 * novelty 0-2. Author trust is deliberately NOT part of this score.
 */
export function scoreArticle(article, preferences = {}) {
  const prefs = {
    authors: asArray(preferences?.authors),
    topics: asArray(preferences?.topics),
    trusted: asArray(preferences?.trusted),
  };
  const signals = articleSignals(article);
  const topic = article.topic || classifyTopic(article.title, article.summary, article.tags);
  const text = `${article.title || ''} ${article.summary || ''}`.toLowerCase();
  let task = 0;
  if (topic !== '其他') task++;
  const targetTopics = prefs.topics.length ? new Set(prefs.topics) : new Set(DEFAULT_FOCUS_TOPICS);
  if (targetTopics.has(topic)) task++;
  if (signals.howto.length) task++;
  if (prefs.authors.includes(article.authorId) || prefs.authors.includes(article.author)) task++;
  task = Math.min(3, task);

  let action = signals.howto.length ? 1 : 0;
  if (signals.practical.length) action++;
  if (signals.procedure && signals.practical.length) action++;
  action = Math.min(3, action);

  const evidenceRows = signals.evidence.length + (signals.experience.length ? 1 : 0);
  const evidence = Math.min(2, (evidenceRows >= 1 ? 1 : 0) + (evidenceRows >= 2 ? 1 : 0));

  const novelty = Math.min(
    2,
    (signals.novelty.length >= 1 ? 1 : 0) +
      (signals.experience.length >= 1 ||
      signals.evidence.some((label) => label === '基准/评测' || label === '实验/实测')
        ? 1
        : 0),
  );
  const total = task + action + evidence + novelty;
  const actionable = action >= 2;
  const excluded = excludedReason(article, signals);
  const labels = [
    ...new Set([
      ...signals.howto,
      ...signals.practical,
      ...signals.evidence,
      ...signals.experience,
      ...signals.novelty,
    ]),
  ];
  return {
    scores: { task, action, evidence, novelty, total },
    actionable,
    excludedReason: excluded,
    pickEligible: !excluded && total >= 7 && actionable && evidence >= 1,
    signals: labels,
    rawSignals: signals,
    _text: text,
  };
}

function titleTokens(title) {
  const key = normalizeTitleKey(title);
  const tokens = new Set();
  // Latin/digit words and CJK bigrams. This only proposes event clusters; it
  // never deletes an alternative.
  for (const match of key.matchAll(/[a-z0-9]{2,}/g)) tokens.add(match[0]);
  for (const run of key.match(/[\u3400-\u9fff]+/g) || []) {
    if (run.length === 1) tokens.add(run);
    for (let i = 0; i < run.length - 1; i++) tokens.add(run.slice(i, i + 2));
  }
  return tokens;
}

function versionSignature(title) {
  return (String(title || '').match(/v?\d+(?:\.\d+){1,3}/gi) || [])
    .map((v) => v.toLowerCase())
    .sort()
    .join('|');
}

function similarTitle(a, b) {
  const ka = normalizeTitleKey(a.title);
  const kb = normalizeTitleKey(b.title);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  // Different explicit versions are different updates even when wording is close.
  const va = versionSignature(a.title);
  const vb = versionSignature(b.title);
  if (va && vb && va !== vb) return false;
  if (Math.min(ka.length, kb.length) >= 12 && (ka.includes(kb) || kb.includes(ka))) return true;
  const ta = titleTokens(a.title);
  const tb = titleTokens(b.title);
  if (ta.size < 4 || tb.size < 4) return false;
  let shared = 0;
  for (const token of ta) if (tb.has(token)) shared++;
  if (shared < 4) return false;
  return (2 * shared) / (ta.size + tb.size) >= 0.78;
}

function directRank(article) {
  if (article.linkStatus === '直达原文') return 2;
  if (article.linkStatus === '原帖待核实') return 1;
  return 0;
}

function detectDissent(article) {
  const text = `${article.title || ''} ${article.summary || ''}`;
  return /质疑|反驳|不同意|反对意见|批评|唱反调|有保留|争议|反例|并不成立|未必|夸大|警告|隐忧|担忧|风险|踩坑|翻车|失败|局限|缺陷|flaw|criticis|disagree|counterpoint|skeptic|sceptic|however\b|\brisk\b/i.test(
    text,
  );
}

function sameOriginal(a, b) {
  const keysA = [a.originalUrl || a.url, a.aggregateUrl].map((u) => canonicalizeUrl(u)).filter(Boolean);
  const keysB = [b.originalUrl || b.url, b.aggregateUrl].map((u) => canonicalizeUrl(u)).filter(Boolean);
  return keysA.some((key) => keysB.includes(key));
}

function eventKey(article) {
  return normalizeTitleKey(article.title) || canonicalizeUrl(article.originalUrl || article.url);
}

function clusterArticles(articles) {
  const n = articles.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x) => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a, b) => {
    // Caller-supplied event identities are authoritative; never fuzzy-merge
    // two articles that explicitly declare different events.
    if (articles[a].eventId && articles[b].eventId && articles[a].eventId !== articles[b].eventId) return;
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };
  const buckets = new Map();
  const bucket = (key, index) => {
    if (!key) return;
    if (!buckets.has(key)) buckets.set(key, index);
    else union(buckets.get(key), index);
  };
  articles.forEach((article, i) => {
    if (article.eventId) bucket(`event\u0000${article.eventId}`, i);
    const urls = [article.originalUrl || article.url, article.aggregateUrl];
    for (const raw of urls) {
      const canonical = canonicalizeUrl(raw);
      if (canonical) bucket(`url\u0000${canonical}`, i);
    }
    const titleKey = normalizeTitleKey(article.title);
    if (titleKey.length >= 6) bucket(`title\u0000${titleKey}`, i);
  });
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      if (find(i) === find(j)) continue;
      if (similarTitle(articles[i], articles[j])) union(i, j);
    }
  }
  const groups = new Map();
  articles.forEach((article, i) => {
    const root = find(i);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root).push(article);
  });
  return [...groups.values()];
}

function firstSentence(text, max = 92) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const match = clean.match(/^(.{8,}?[。！？!?])(?:\s|$)/);
  return clipChars(match ? match[1] : clean, max);
}

function conciseAction(item) {
  const text = `${item.title || ''} ${item.summary || ''}`;
  if (/多\s*Agent|多代理|multi[- ]agent/i.test(text) && /协作|冲突|不撞车|共享|文件|工作流/i.test(text)) {
    return '挑两个独立小任务，开工前让两个助手分别列出要改的文件，检查重叠后再并行执行。';
  }
  if (/评测|评估|基准|benchmark|\bevals?\b|evaluat|测试框架|回归检查|对照组|A\/B/i.test(text)) {
    return '挑同一组固定样例，在改动前后各跑一次，对照成功率、成本和失败案例。';
  }
  if (/复现|排查|调试|故障|失败|踩坑|翻车|修复|漏洞|报错|问题库|解决方案|troubleshoot|debug|incident/i.test(text)) {
    return '先复现失败场景并记下环境，再按文中的最小复现或排查步骤逐项验证修复。';
  }
  if (/知识库|笔记|办公|表格|周报|文档|会议|邮件|知识管理/i.test(text) || ['知识库', '办公自动化'].includes(item.topic)) {
    return '选一份非敏感资料或重复性小任务，按文中步骤搭一个最小知识库或自动化流程并核对输出。';
  }
  if (/部署|自托管|self[- ]host|显存|GPU|ComfyUI|本地推理|本地服务|容器|Docker/i.test(text) || item.topic === '本地部署') {
    return '按原文的依赖、配置与显存要求部署一个最小实例，跑一组对照并记录成本。';
  }
  if (item.kind === '项目' || item.topic === 'Agent') {
    return '选一个非关键的小任务，用项目或文中的 Agent 流程试跑一遍，并核对输出与限制。';
  }
  if (item.topic === 'AI 编程' || /脚本|插件|代码|CLI|框架|仓库|编程|coding/i.test(text)) {
    return '用一个小仓库或最小示例按文中步骤试跑，记录实际结果与限制。';
  }
  return '从原文中选一个最小步骤，在今天的一个真实任务上试行并记录结果。';
}

function pickCopy(item, day) {
  const title = clipChars(item.title, 42);
  const lead = firstSentence(item.summary, 90);
  const s = item.scores;
  const trustLine = item.trust.insufficient
    ? '作者在该领域已验证样本不足 5 个，信誉未加减分。'
    : `作者领域基线 ${item.trust.score.toFixed(1)}（成功 ${item.trust.success} / 失败 ${item.trust.failure}，已验证 ${item.trust.verified} 个独立方法），仅在基础分相同时用于排序。`;
  const extra = [
    item.manualTrusted ? '作者在手动信任名单中（仅作兴趣标注，不计入复现证据）。' : '',
    item.modelSuggested && item.model?.filter === true
      ? '模型相关性建议为正向，仅为同分参考，未计入方法证据。'
      : '',
  ]
    .filter(Boolean)
    .join('');
  const problem = lead
    ? `“${title}”要解决的问题：${lead}`
    : `“${title}”所讨论的${item.topic}实践问题：请以原文为准核对具体场景。`;
  const reason = `规则评分 ${s.total}/10（任务 ${s.task}、可操作步骤 ${s.action}、证据 ${s.evidence}、新增 ${s.novelty}）。${trustLine}${extra}`;
  const limits = `仅依据订阅标题和摘要做规则判断，未独立复现原文；作者信誉只统计 ${day} 之前已核查的方法证据。链接状态为“${item.linkStatus}”，原文署名、正文与适用条件仍需打开后核对。`;
  return { problem, reason, limits, action: conciseAction(item) };
}

/**
 * Rank articles synchronously.
 * modes:
 *   rules — content score only; author reputation ignored.
 *   trust — within equal content scores, compare verified domain baselines.
 *   model — additionally put positive model.filter suggestions first on ties.
 * Author trust / model suggestions never change pick eligibility or add proof.
 */
export function rank(articles, evidence = [], preferences = {}, day, mode = 'model') {
  if (!['rules', 'trust', 'model'].includes(mode)) throw new TypeError(`unknown ranking mode: ${mode}`);
  const anchorDay = day || shanghaiDay(new Date());
  const prefs = {
    authors: asArray(preferences?.authors),
    topics: asArray(preferences?.topics),
    trusted: asArray(preferences?.trusted),
  };
  const trustIndex = buildTrust(evidence, anchorDay);
  const sourceArticles = asArray(articles);

  const scored = sourceArticles.map((article) => {
    const evaluation = scoreArticle(article, prefs);
    const trustKey = `${article.authorId}\u0000${article.topic}`;
    const baseTrust = trustIndex.get(trustKey) || neutralTrust();
    const trust = { ...baseTrust, links: [...baseTrust.links], evidenceIds: [...baseTrust.evidenceIds] };
    return {
      ...article,
      scores: evaluation.scores,
      baseScore: evaluation.scores.total,
      actionable: evaluation.actionable,
      pickEligible: evaluation.pickEligible,
      excludedReason: evaluation.excludedReason || null,
      evidenceSignals: evaluation.signals,
      trust,
      manualTrusted: prefs.trusted.includes(article.authorId) || prefs.trusted.includes(article.author),
      modelSuggested: mode === 'model' && article.model?.filter === true,
      related: [],
      picked: false,
      pickStatus: '',
    };
  });

  const compare = (a, b) => {
    if (b.baseScore !== a.baseScore) return b.baseScore - a.baseScore;
    if (mode !== 'rules') {
      if (mode === 'model') {
        const ma = a.model?.filter === true ? 1 : a.model?.filter === false ? -1 : 0;
        const mb = b.model?.filter === true ? 1 : b.model?.filter === false ? -1 : 0;
        if (mb !== ma) return mb - ma;
      }
      const ta = a.trust.insufficient ? 50 : a.trust.score;
      const tb = b.trust.insufficient ? 50 : b.trust.score;
      if (tb !== ta) return tb - ta;
    }
    // Same content score: prefer a direct original over an aggregate/unknown
    // original, then stronger evidence and more concrete steps. This only
    // orders equal-score articles; it never changes the score or eligibility.
    if (directRank(b) !== directRank(a)) return directRank(b) - directRank(a);
    if (b.scores.evidence !== a.scores.evidence) return b.scores.evidence - a.scores.evidence;
    if (b.scores.action !== a.scores.action) return b.scores.action - a.scores.action;
    return (
      String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')) ||
      String(a.id || '').localeCompare(String(b.id || ''))
    );
  };
  const representativeOrder = (a, b) =>
    b.baseScore - a.baseScore ||
    directRank(b) - directRank(a) ||
    String(a.publishedAt || '').localeCompare(String(b.publishedAt || '')) ||
    String(a.id || '').localeCompare(String(b.id || ''));

  let items = [];
  for (const group of clusterArticles(scored)) {
    const sorted = [...group].sort(representativeOrder);
    const representative = sorted[0];
    const members = sorted.slice(1);
    const explicit = group.map((a) => a.eventId).find(Boolean);
    const stableKey = explicit || [...group].map(eventKey).sort()[0] || representative.id;
    const eventId = explicit || `evt_${stableHash(stableKey)}`;
    representative.eventId = eventId;
    representative.dissenting = detectDissent(representative);
    representative.related = members.map((article) => {
      const duplicate =
        sameOriginal(representative, article) ||
        normalizeTitleKey(representative.title) === normalizeTitleKey(article.title);
      return {
        ...article,
        eventId,
        relation: duplicate ? '重复转载' : '同一事件',
        dissenting: detectDissent(article),
      };
    });
    representative.alternativesCount = representative.related.length;
    items.push(representative);
  }

  items.sort(compare);

  const picks = [];
  const perTopic = new Map();
  for (const item of items) {
    if (item.excludedReason) {
      item.pickStatus = `排除：${item.excludedReason}`;
      continue;
    }
    if (item.baseScore < 7) {
      item.pickStatus = '评分不足 7 分';
      continue;
    }
    if (!item.actionable) {
      item.pickStatus = '缺少可执行动作';
      continue;
    }
    if (item.scores.evidence < 1) {
      item.pickStatus = '缺少方法证据';
      continue;
    }
    const used = perTopic.get(item.topic) || 0;
    if (used >= 2) {
      item.pickStatus = '同主题已满两席';
      continue;
    }
    if (picks.length >= 3) {
      item.pickStatus = '精选名额已满';
      continue;
    }
    item.pickStatus = '精选';
    item.picked = true;
    Object.assign(item, pickCopy(item, anchorDay));
    perTopic.set(item.topic, used + 1);
    picks.push(item);
  }
  return { items, picks };
}
