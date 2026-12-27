/* BestBlogs · 个人 AI 应用日报 — static reader
 * Classic script (no modules, no external requests). All dynamic text is
 * rendered with DOM APIs / textContent; user data is never injected as HTML.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * Constants
   * ------------------------------------------------------------------ */

  var TZ = 'Asia/Shanghai';
  var TOKEN_KEY = 'bestblogs.personal.token';
  var THEME_KEY = 'bestblogs.personal.theme';
  var OFFLINE_PROFILE_KEY = 'bestblogs.personal.offline.profile';
  var OFFLINE_FEEDBACK_PREFIX = 'bestblogs.personal.offline.feedback.';
  var DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var SECRET_REF_RE = /^MODEL_KEY_[A-Z0-9_]+$/;
  var MLX_BASE_URL = 'http://127.0.0.1:11234/v1';

  var TOPIC_ORDER = ['AI 编程', 'Agent', '办公自动化', '知识库', '本地部署', '模型研究', '行业观察', '其他'];
  var FEEDBACK_VERDICTS = [
    { value: 'useful', label: '有用' },
    { value: 'known', label: '已知' },
    { value: 'irrelevant', label: '无关' }
  ];
  var VERDICT_LABEL = { useful: '有用', known: '已知', irrelevant: '无关' };
  var CHANNELS = [
    { value: 'web', label: '网页日报' },
    { value: 'notify', label: '系统通知' },
    { value: 'email', label: '邮件' },
    { value: 'feishu', label: '飞书' }
  ];
  var TASKS = [
    { key: 'filter', label: '语义筛选', desc: '判断候选是否与你的关注相关，并给出是否建议保留；关闭时完全按规则评分。' },
    { key: 'summary', label: '摘要', desc: '把原文要点压缩成一段中文摘要；关闭时使用清洗后的来源摘要。' },
    { key: 'translate', label: '翻译', desc: '把外文标题或摘要译成中文；关闭时不生成译文。' }
  ];
  var PROTOCOLS = {
    'openai-chat': 'OpenAI 兼容 · Chat Completions',
    'workers-ai': 'Workers AI 原生绑定'
  };
  var RUNNERS = { direct: '服务端直连', mac: 'Mac 领取任务' };
  var CAPS = [
    { key: 'chat', label: '对话' },
    { key: 'json', label: '结构化 JSON' },
    { key: 'embeddings', label: '向量' },
    { key: 'rerank', label: '重排' }
  ];
  var MODE_LABELS = {
    rules: '规则版出报',
    trust: '规则版 · 信誉加权',
    model: '模型辅助'
  };
  var STATUS_LABEL = { passed: '测试通过', failed: '测试未通过', untested: '未测试', disabled: '已停用' };
  var LINK_STATUS = {
    '直达原文': { short: '原文', full: '阅读原文', badge: null, tone: 'ok' },
    '直达首发': { short: '原文', full: '阅读原文', badge: null, tone: 'ok' },
    '转载': { short: '转载', full: '查看转载', badge: '转载', tone: '' },
    '仅摘要': { short: 'BestBlogs 摘要', full: '查看 BestBlogs 摘要', badge: '仅摘要', tone: '' },
    '原帖待核实': { short: '待核实链接', full: '打开待核实链接', badge: '原帖待核实', tone: 'warn' },
    '需验证': { short: '待验证链接', full: '打开待验证链接', badge: '需验证', tone: 'warn' }
  };
  var EVIDENCE_STATUS = {
    success: { label: '成功', cls: 'success' },
    failure: { label: '失败', cls: 'failure' },
    pending: { label: '待验证', cls: 'pending' },
    conflict: { label: '结果冲突', cls: 'conflict' }
  };

  var state = {
    token: readSessionToken(),
    offline: location.protocol === 'file:',
    digest: null,
    loadError: null,
    loadSeq: 0,
    route: { name: 'digest', day: null, view: 'picks' },
    view: 'picks',
    filters: { query: '', author: '', pickedOnly: false },
    feedback: {},
    profile: null,
    profileDraft: null,
    profileOffline: false,
    settings: null,
    settingsError: null,
    settingsLoading: false,
    busy: {},
    lastTests: {},
    methodError: null
  };

  /* ------------------------------------------------------------------ *
   * Tiny DOM utilities
   * ------------------------------------------------------------------ */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  function appendChildren(node, children) {
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (Array.isArray(child)) { appendChildren(node, child); continue; }
      if (child === null || child === undefined || child === false) continue;
      node.append(child && child.nodeType ? child : document.createTextNode(String(child)));
    }
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      var keys = Object.keys(attrs);
      for (var i = 0; i < keys.length; i++) {
        var key = keys[i];
        var val = attrs[key];
        if (val === null || val === undefined || val === false) continue;
        if (key === 'class') node.className = val;
        else if (key === 'text') node.textContent = val;
        else if (key === 'dataset') {
          var dkeys = Object.keys(val);
          for (var j = 0; j < dkeys.length; j++) {
            if (val[dkeys[j]] !== null && val[dkeys[j]] !== undefined) node.dataset[dkeys[j]] = String(val[dkeys[j]]);
          }
        } else if (key.slice(0, 2) === 'on' && typeof val === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), val);
        } else if (val === true) node.setAttribute(key, '');
        else node.setAttribute(key, String(val));
      }
    }
    for (var k = 2; k < arguments.length; k++) appendChildren(node, [arguments[k]]);
    return node;
  }

  function icon(name, cls) {
    var svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'icon' + (cls ? ' ' + cls : ''));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    var use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
  }

  function str(v) { return typeof v === 'string' ? v : (v === null || v === undefined ? '' : String(v)); }
  function arr(v) { return Array.isArray(v) ? v : []; }
  function numOr(v, fallback) { var n = Number(v); return Number.isFinite(n) ? n : (fallback === undefined ? 0 : fallback); }
  function uniqueStrings(list) {
    var out = [];
    arr(list).forEach(function (x) {
      if (typeof x !== 'string') return;
      var s = x.trim();
      if (s && out.indexOf(s) === -1) out.push(s);
    });
    return out;
  }
  function truncate(s, max) {
    s = str(s);
    return s.length > max ? s.slice(0, Math.max(0, max - 1)) + '…' : s;
  }
  function formatScore(score) {
    if (typeof score !== 'number' || !Number.isFinite(score)) return '—';
    return String(Math.round(score * 10) / 10);
  }
  function formatMoney(n, maxDigits) {
    if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
    var digits = maxDigits === undefined ? 2 : maxDigits;
    return '¥' + Number(n.toFixed(digits)).toString();
  }

  function safeUrl(raw) {
    if (typeof raw !== 'string') return null;
    var s = raw.trim();
    if (!s) return null;
    try {
      var u = new URL(s);
      if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
    } catch (e) {}
    return null;
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch (e) { return url; }
  }

  function readSessionToken() {
    try { return sessionStorage.getItem(TOKEN_KEY) || ''; } catch (e) { return ''; }
  }
  function writeSessionToken(token) {
    try { if (token) sessionStorage.setItem(TOKEN_KEY, token); else sessionStorage.removeItem(TOKEN_KEY); } catch (e) {}
  }
  function readJsonStorage(key, fallback) {
    try { var raw = localStorage.getItem(key); return raw ? JSON.parse(raw) : fallback; } catch (e) { return fallback; }
  }
  function writeJsonStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; } catch (e) { return false; }
  }

  /* ------------------------------------------------------------------ *
   * Dates (all editorial dates are Beijing time)
   * ------------------------------------------------------------------ */

  function todayBeijing() {
    var parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date());
    var m = {};
    parts.forEach(function (p) { m[p.type] = p.value; });
    return m.year + '-' + m.month + '-' + m.day;
  }
  function dayDate(day) {
    if (!DAY_RE.test(str(day))) return null;
    var d = new Date(day + 'T00:00:00+08:00');
    return isNaN(d.getTime()) ? null : d;
  }
  function weekdayCN(day) {
    var d = dayDate(day);
    if (!d) return '';
    return new Intl.DateTimeFormat('zh-CN', { timeZone: TZ, weekday: 'long' }).format(d);
  }
  function dayYMD(day) {
    return { y: day.slice(0, 4), m: String(Number(day.slice(5, 7))), d: day.slice(8, 10) };
  }
  function fullDateCN(day) {
    if (!DAY_RE.test(str(day))) return str(day);
    var p = dayYMD(day);
    return p.y + '年' + p.m + '月' + p.d + '日';
  }
  function timeBeijing(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  }
  function dateTimeBeijing(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return new Intl.DateTimeFormat('zh-CN', { timeZone: TZ, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  }

  /* ------------------------------------------------------------------ *
   * Network
   * ------------------------------------------------------------------ */

  function ApiError(message, status, data) {
    this.name = 'ApiError';
    this.message = message;
    this.status = status || 0;
    this.data = data === undefined ? null : data;
  }
  ApiError.prototype = Object.create(Error.prototype);
  ApiError.prototype.constructor = ApiError;

  async function apiFetch(path, options) {
    options = options || {};
    var controller = new AbortController();
    var timer = setTimeout(function () { controller.abort(); }, options.timeout || 15000);
    var headers = { 'Accept': 'application/json' };
    var init = { method: options.method || 'GET', headers: headers, signal: controller.signal, credentials: 'same-origin', cache: 'no-store' };
    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    if (options.token) headers['Authorization'] = 'Bearer ' + options.token;
    try {
      var res = await fetch(path, init);
      var data = null;
      var text = await res.text();
      if (text) { try { data = JSON.parse(text); } catch (e) { data = text; } }
      if (!res.ok) {
        var message = '';
        if (data && typeof data === 'object') message = str(data.message) || str(data.error);
        if (!message) message = res.status === 401 ? '需要有效的管理口令' : res.status === 404 ? '接口不存在或数据不可用' : ('请求失败（' + res.status + '）');
        throw new ApiError(message, res.status, data);
      }
      if (data === null || typeof data !== 'object') throw new ApiError('服务返回了无法识别的内容', res.status, data);
      return data;
    } catch (err) {
      if (err && err.name === 'ApiError') throw err;
      if (err && err.name === 'AbortError') throw new ApiError('请求超时，请稍后再试', 0, null);
      throw new ApiError('无法连接服务', 0, null);
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadModelsFromServer() {
    var data = await apiFetch('/api/models', { token: state.token, timeout: 15000 });
    state.settings = normalizeSettings(data);
    return state.settings;
  }

  /* ------------------------------------------------------------------ *
   * Theme
   * ------------------------------------------------------------------ */

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme === 'dark' ? 'dark' : 'light';
    var btn = $('#theme-toggle');
    if (btn) {
      btn.setAttribute('aria-pressed', theme === 'dark' ? 'true' : 'false');
      btn.setAttribute('aria-label', '深色外观');
    }
  }
  function initTheme() {
    var saved = null;
    try { saved = localStorage.getItem(THEME_KEY); } catch (e) {}
    var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
    applyTheme(saved === 'dark' || saved === 'light' ? saved : (mq && mq.matches ? 'dark' : 'light'));
    if (mq && mq.addEventListener) {
      mq.addEventListener('change', function (e) {
        var cur = null;
        try { cur = localStorage.getItem(THEME_KEY); } catch (err) {}
        if (cur !== 'dark' && cur !== 'light') applyTheme(e.matches ? 'dark' : 'light');
      });
    }
  }
  function toggleTheme() {
    var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    try { localStorage.setItem(THEME_KEY, next); } catch (e) {}
    applyTheme(next);
  }

  /* ------------------------------------------------------------------ *
   * Toast, boot and error states
   * ------------------------------------------------------------------ */

  var toastTimer = null;
  function showToast(message, ms) {
    var t = $('#toast');
    if (!t) return;
    t.textContent = message;
    t.classList.add('is-visible');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('is-visible'); }, ms || 3200);
  }

  function setMain() {
    var main = $('#main');
    main.replaceChildren.apply(main, Array.prototype.slice.call(arguments));
  }

  function renderBoot(message) {
    var main = $('#main');
    main.setAttribute('aria-busy', 'true');
    setMain(el('div', { class: 'page' },
      el('div', { class: 'boot', role: 'status' },
        el('span', { class: 'boot-rule', 'aria-hidden': 'true' }),
        el('p', null, message || '正在展开今天的日报…')
      )
    ));
  }

  function renderErrorPage(opts) {
    var main = $('#main');
    main.setAttribute('aria-busy', 'false');
    var actions = el('div', { class: 'state-actions' });
    arr(opts.actions).forEach(function (a) {
      var attrs = { type: 'button', class: 'btn ' + (a.primary ? 'btn-primary' : 'btn-secondary') };
      if (a.action) attrs.dataset = { action: a.action };
      if (a.href) { attrs.href = a.href; attrs.class = 'btn btn-secondary'; }
      var node = el(a.href ? 'a' : 'button', attrs, a.label || '继续');
      actions.append(node);
    });
    setMain(el('div', { class: 'page' },
      el('section', { class: 'state-page', role: 'alert', 'aria-labelledby': 'state-title' },
        el('span', { class: 'state-icon', 'aria-hidden': 'true' }, icon(opts.icon || 'alert', 'icon-lg')),
        el('h1', { id: 'state-title', tabindex: '-1' }, opts.title || '暂时无法载入'),
        el('p', null, opts.message || ''),
        opts.detail ? el('p', { class: 'state-detail' }, opts.detail) : null,
        actions.childNodes.length ? actions : null
      )
    ));
  }

  /* ------------------------------------------------------------------ *
   * Auth (admin token, sessionStorage only)
   * ------------------------------------------------------------------ */

  var authResolve = null;

  function finishAuth(ok) {
    var r = authResolve;
    authResolve = null;
    var dlg = $('#auth-dialog');
    if (dlg && dlg.open) dlg.close();
    if (r) r(ok);
  }

  function openAuthDialog() {
    return new Promise(function (resolve) {
      authResolve = resolve;
      var dlg = $('#auth-dialog');
      var input = $('#auth-token');
      var err = $('#auth-error');
      input.value = '';
      input.setAttribute('aria-invalid', 'false');
      err.hidden = true;
      err.textContent = '';
      setReveal($('#auth-reveal'), input, false);
      dlg.showModal();
      input.focus();
    });
  }

  function setReveal(btn, input, show) {
    if (!btn || !input) return;
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', show ? 'true' : 'false');
    btn.setAttribute('aria-label', show ? '隐藏口令' : '显示口令');
    btn.textContent = show ? '隐藏' : '显示';
  }

  async function handleAuthSubmit(e) {
    e.preventDefault();
    var input = $('#auth-token');
    var err = $('#auth-error');
    var submit = $('#auth-submit');
    var token = input.value.trim();
    if (!token) {
      err.textContent = '请输入管理口令。';
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      return;
    }
    err.hidden = true;
    input.setAttribute('aria-invalid', 'false');
    submit.disabled = true;
    submit.textContent = '正在验证…';
    try {
      await apiFetch('/api/models', { token: token, timeout: 15000 });
      state.token = token;
      writeSessionToken(token);
      submit.disabled = false;
      submit.textContent = '验证口令';
      finishAuth(true);
      if (state.route.name === 'digest') {
        await loadFeedbackForCurrent();
        syncAllFeedbackButtons();
      }
      showToast('管理口令验证通过');
    } catch (error) {
      submit.disabled = false;
      submit.textContent = '验证口令';
      err.textContent = error.status === 401 ? '口令不正确，请检查 ADMIN_TOKEN。' : (error.message || '验证失败，请稍后再试');
      err.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.focus();
      input.select();
    }
  }

  function ensureAuth() {
    if (state.token) return Promise.resolve(true);
    return openAuthDialog();
  }

  function clearToken() {
    state.token = '';
    writeSessionToken('');
    state.feedback = {};
    state.settings = null;
    syncAllFeedbackButtons();
  }

  function handle401() {
    clearToken();
    if (state.route.name === 'settings') {
      state.settingsError = null;
      renderSettingsRoute();
    }
    showToast('口令已失效，请重新验证。', 4200);
  }

  /* ------------------------------------------------------------------ *
   * Router
   * ------------------------------------------------------------------ */

  function parseRoute() {
    var raw = location.hash.replace(/^#\/?/, '');
    var qIndex = raw.indexOf('?');
    var pathPart = qIndex === -1 ? raw : raw.slice(0, qIndex);
    var queryPart = qIndex === -1 ? '' : raw.slice(qIndex + 1);
    var segs = pathPart.split('/').filter(Boolean).map(function (s) { try { return decodeURIComponent(s); } catch (e) { return s; } });
    var q = new URLSearchParams(queryPart);
    if (!segs.length || segs[0] === 'digest') {
      return { name: 'digest', day: DAY_RE.test(segs[1] || '') ? segs[1] : null, view: q.get('view') === 'all' ? 'all' : 'picks' };
    }
    if (segs[0] === 'method') return { name: 'method', day: null, view: null };
    if (segs[0] === 'settings') return { name: 'settings', day: null, view: null };
    return { name: 'notfound', day: null, view: null };
  }

  function updateNav(name) {
    $$('#site-header a[data-nav]').forEach(function (a) {
      if (a.dataset.nav === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }

  function updateOfflineNav() {
    var hide = Boolean(state.offline);
    var ids = ['nav-settings', 'footer-settings'];
    ids.forEach(function (id) {
      var n = document.getElementById(id);
      if (n) n.hidden = hide;
    });
  }

  function handleRoute(initial) {
    var route = parseRoute();
    state.route = route;
    state.view = route.view || 'picks';
    updateNav(route.name);
    var main = $('#main');
    if (!initial) {
      try { window.scrollTo(0, 0); } catch (e) {}
      main.focus({ preventScroll: true });
    }
    if (route.name === 'digest') {
      state.filters = { query: '', author: '', pickedOnly: false };
      loadDigestRoute(route.day);
    } else if (route.name === 'method') {
      renderMethodRoute();
    } else if (route.name === 'settings') {
      renderSettingsRoute();
    } else {
      document.title = '找不到页面 · 个人 AI 应用日报';
      renderErrorPage({
        title: '这里没有内容',
        message: '这个地址不对应日报、方法或模型设置。回到今日日报继续阅读。',
        actions: [{ label: '回到今日日报', href: '#/digest', primary: false }]
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * Digest loading & normalization
   * ------------------------------------------------------------------ */

  function readOfflineDigest() {
    var raw = window.OFFLINE_DIGEST;
    if (typeof raw === 'string') {
      try { raw = JSON.parse(raw); } catch (e) { raw = null; }
    }
    if (raw && typeof raw === 'object' && typeof raw.day === 'string') return raw;
    return null;
  }

  function normalizeDigest(raw) {
    var items = arr(raw.items).filter(function (x) { return x && typeof x === 'object'; });
    var picks = arr(raw.picks).filter(function (x) { return x && typeof x === 'object'; });
    var coverage = arr(raw.coverage).filter(function (x) { return x && typeof x === 'object'; });
    var day = str(raw.day);
    var set = {};
    arr(raw.days).forEach(function (d) { if (typeof d === 'string' && DAY_RE.test(d)) set[d] = true; });
    if (DAY_RE.test(day)) set[day] = true;
    var days = Object.keys(set).sort().reverse();
    return {
      raw: raw,
      day: day,
      days: days,
      publishedAt: raw.publishedAt || null,
      items: items,
      picks: picks,
      coverage: coverage,
      edition: (raw.edition === null || raw.edition === undefined) ? null : raw.edition,
      mode: typeof raw.mode === 'string' ? raw.mode : null
    };
  }

  async function fetchDigestData(day) {
    var offlineObj = readOfflineDigest();
    var canApi = location.protocol !== 'file:' && typeof fetch === 'function';
    if (canApi) {
      try {
        var path = '/api/digest' + (day ? '?day=' + encodeURIComponent(day) : '');
        var data = await apiFetch(path, { timeout: 18000 });
        if (!data || typeof data !== 'object' || typeof data.day !== 'string') throw new ApiError('日报数据格式无法识别', 0, data);
        return { ok: true, digest: normalizeDigest(data), offline: false };
      } catch (err) {
        if (offlineObj && (!day || offlineObj.day === day)) return { ok: true, digest: normalizeDigest(offlineObj), offline: true };
        return { ok: false, error: err };
      }
    }
    if (offlineObj && (!day || offlineObj.day === day)) return { ok: true, digest: normalizeDigest(offlineObj), offline: true };
    return {
      ok: false,
      error: new ApiError(offlineObj ? ('离线样报只包含 ' + offlineObj.day + '，无法打开所选的日期。') : '当前是本地文件预览，但没有找到离线样报数据。', 0, null)
    };
  }

  async function loadDigestRoute(day, options) {
    options = options || {};
    var seq = ++state.loadSeq;
    renderBoot(day ? ('正在展开 ' + day + ' 的日报…') : '正在展开今天的日报…');
    var res = await fetchDigestData(day);
    if (seq !== state.loadSeq) return;
    var main = $('#main');
    if (!res.ok) {
      state.loadError = res.error;
      state.offline = location.protocol === 'file:';
      updateOfflineNav();
      document.title = '暂时无法载入 · 个人 AI 应用日报';
      var isOfflineFile = location.protocol === 'file:';
      renderErrorPage({
        title: '暂时无法载入日报',
        message: isOfflineFile
          ? '本地预览需要页面内预先打包的离线样报数据（window.OFFLINE_DIGEST）。请使用在线服务，或打开包含离线样报的版本。'
          : '无法连接日报服务，或这一天的日报暂时不可用。请确认服务正在运行，然后重试。',
        detail: res.error && res.error.message ? res.error.message : '',
        actions: isOfflineFile ? [] : [{ label: '重试', action: 'retry-digest', primary: true }]
      });
      return;
    }
    state.digest = res.digest;
    state.offline = Boolean(res.offline);
    state.loadError = null;
    state.view = state.route.view || 'picks';
    state.filters = { query: '', author: '', pickedOnly: false };
    state.lastTests = {};
    updateOfflineNav();
    if (state.offline) {
      state.feedback = readOfflineFeedback(state.digest.day);
    } else if (state.token) {
      await loadFeedbackForCurrent();
    } else {
      state.feedback = {};
    }
    if (seq !== state.loadSeq) return;
    renderDigest();
    main.setAttribute('aria-busy', 'false');
  }

  async function loadFeedbackForCurrent() {
    var d = state.digest;
    if (!d) return;
    if (state.offline) { state.feedback = readOfflineFeedback(d.day); return; }
    if (!state.token) { state.feedback = {}; return; }
    try {
      var res = await apiFetch('/api/feedback?day=' + encodeURIComponent(d.day), { token: state.token, timeout: 12000 });
      state.feedback = (res && res.feedback && typeof res.feedback === 'object') ? res.feedback : {};
    } catch (err) {
      state.feedback = {};
      if (err.status === 401) clearToken();
    }
  }

  function readOfflineFeedback(day) {
    var data = readJsonStorage(OFFLINE_FEEDBACK_PREFIX + day, {});
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  }
  function writeOfflineFeedback(day, feedback) {
    writeJsonStorage(OFFLINE_FEEDBACK_PREFIX + day, feedback);
  }

  /* ------------------------------------------------------------------ *
   * Shared content builders
   * ------------------------------------------------------------------ */

  function linkInfo(status) {
    if (!status) return LINK_STATUS['直达原文'];
    return LINK_STATUS[status] || { short: '原文链接', full: '查看原文链接', badge: String(status), tone: '' };
  }

  function externalAnchor(label, rawUrl, cls) {
    var href = safeUrl(rawUrl);
    if (!href) return el('span', { class: 'link-missing' }, str(label) + '（链接不可用）');
    return el('a', { class: cls || '', href: href, target: '_blank', rel: 'noopener noreferrer' },
      label, icon('external', 'icon-xs'), el('span', { class: 'visually-hidden' }, '（在新标签页打开）'));
  }

  function titleAnchor(item) {
    var text = str(item.title).trim() || '（无标题）';
    var href = safeUrl(item.url);
    if (!href) return el('span', { class: 'title-plain' }, text);
    return el('a', { href: href, target: '_blank', rel: 'noopener noreferrer' },
      text, icon('external'), el('span', { class: 'visually-hidden' }, '（在新标签页打开原文）'));
  }

  function trustView(item) {
    var t = item && item.trust;
    var unknown = { unknown: true, insufficient: true, success: 0, failure: 0, pending: 0, conflict: 0, verified: 0, score: null, links: [], label: '样本不足' };
    if (!t || typeof t !== 'object') return unknown;
    var has = ['success', 'failure', 'pending', 'verified', 'score'].some(function (k) { return typeof t[k] === 'number' && Number.isFinite(t[k]); });
    if (!has) return unknown;
    var success = numOr(t.success), failure = numOr(t.failure), pending = numOr(t.pending), conflict = numOr(t.conflict);
    var verified = typeof t.verified === 'number' ? t.verified : success + failure;
    var insufficient = typeof t.insufficient === 'boolean' ? t.insufficient : verified < 5;
    var score = (typeof t.score === 'number' && Number.isFinite(t.score)) ? t.score : null;
    if (score === null && !insufficient) score = 100 * (success + 2) / (success + failure + 4);
    return {
      unknown: false,
      insufficient: insufficient,
      success: success,
      failure: failure,
      pending: pending,
      conflict: conflict,
      verified: verified,
      score: score,
      links: arr(t.links).filter(function (x) { return typeof x === 'string' && x.trim(); }),
      label: insufficient ? '样本不足' : ('可信度 ' + formatScore(score))
    };
  }

  function credibilityText(tv) {
    if (tv.unknown) return '信誉数据待补充';
    var s = tv.label + ' · 成功 ' + tv.success + ' · 失败 ' + tv.failure + ' · 待验证 ' + tv.pending;
    if (tv.conflict > 0) s += ' · 冲突 ' + tv.conflict;
    return s;
  }

  function credibilityBadge(item) {
    var tv = trustView(item);
    var cls = 'cred';
    if (tv.unknown) cls += ' cred-unknown';
    else if (tv.insufficient) cls += ' cred-low';
    return el('span', { class: cls }, credibilityText(tv));
  }

  function buildAuthorButton(item) {
    var id = str(item.authorId).trim();
    var name = str(item.author).trim() || (id ? (id.indexOf('source:') === 0 ? '作者待核实（来源）' : id) : '作者待核实');
    if (!id && !name) return el('span', null, '作者待核实');
    return el('button', {
      type: 'button',
      class: 'author-link',
      dataset: { action: 'open-author', authorId: id },
      'aria-label': '查看作者 ' + name + ' 的领域信誉与依据'
    }, name, icon('chevron-right', 'icon-xs'));
  }

  function buildSourceLinks(item, opts) {
    opts = opts || {};
    var wrap = el('div', { class: 'source-links' });
    var seen = {};
    var li = linkInfo(item.linkStatus);
    var primaryHref = safeUrl(item.url);
    if (primaryHref) {
      seen[primaryHref] = true;
      wrap.append(el('a', {
        class: 'src-primary', href: primaryHref, target: '_blank', rel: 'noopener noreferrer'
      }, opts.compact ? li.short : li.full, icon('external', 'icon-xs'), el('span', { class: 'visually-hidden' }, '（在新标签页打开）')));
    }
    var translations = arr(item.translations);
    translations.forEach(function (tr, i) {
      if (!tr || typeof tr !== 'object') return;
      var href = safeUrl(tr.url);
      if (!href || seen[href]) return;
      seen[href] = true;
      var label = '中文译文' + (translations.length > 1 ? ' ' + (i + 1) : '');
      wrap.append(el('a', { class: 'src-link', href: href, target: '_blank', rel: 'noopener noreferrer' },
        label, icon('external', 'icon-xs'), el('span', { class: 'visually-hidden' }, '（在新标签页打开）')));
    });
    var agg = safeUrl(item.aggregateUrl);
    if (agg && !seen[agg]) {
      seen[agg] = true;
      wrap.append(el('a', { class: 'src-link', href: agg, target: '_blank', rel: 'noopener noreferrer' },
        'BestBlogs 摘要', icon('external', 'icon-xs'), el('span', { class: 'visually-hidden' }, '（在新标签页打开）')));
    }
    if (!wrap.childNodes.length) wrap.append(el('span', { class: 'link-missing' }, '原文链接暂不可用'));
    return wrap;
  }

  function feedbackGroup(item) {
    var shortTitle = truncate(str(item.title) || '这篇更新', 36);
    var wrap = el('div', { class: 'feedback', role: 'group', 'aria-label': '对《' + shortTitle + '》的反馈，只调整兴趣' });
    wrap.append(el('span', { class: 'feedback-label', 'aria-hidden': 'true' }, '对你来说'));
    FEEDBACK_VERDICTS.forEach(function (v) {
      var pressed = state.feedback[item.id] === v.value;
      wrap.append(el('button', {
        type: 'button', class: 'fb-btn', 'aria-pressed': pressed ? 'true' : 'false',
        dataset: { action: 'feedback', articleId: str(item.id), verdict: v.value },
        'aria-label': v.label + '：' + shortTitle
      }, icon('check'), el('span', null, v.label)));
    });
    return wrap;
  }

  function syncFeedbackButtons(articleId) {
    $$('.fb-btn[data-article-id]').forEach(function (btn) {
      if (articleId !== undefined && btn.dataset.articleId !== articleId) return;
      var id = btn.dataset.articleId;
      btn.setAttribute('aria-pressed', state.feedback[id] === btn.dataset.verdict ? 'true' : 'false');
    });
  }
  function syncAllFeedbackButtons() { syncFeedbackButtons(undefined); }

  function buildRelatedExtra(item) {
    var rel = arr(item.related).filter(function (r) { return r && typeof r === 'object'; });
    if (!rel.length) return null;
    var hasDissent = rel.some(function (r) { return r.dissenting === true; });
    var details = el('details', { class: 'extra' },
      el('summary', null, icon('copy'), '同一事件 · 另有 ' + rel.length + ' 篇来源' + (hasDissent ? '（含反方观点）' : '')));
    var body = el('div', { class: 'extra-body' },
      el('p', { class: 'extra-note' }, '相同事件合并展示，保留不同原文与观点。转载只算同一份证据；反方标记只来自标题或摘要中的明确批评或风险提示，未标记不代表来源赞同。'));
    var list = el('ul', { class: 'related-list' });
    rel.forEach(function (r) {
      var li = el('li', { class: 'related-item' + (r.dissenting ? ' is-dissent' : '') });
      li.append(el('p', { class: 'related-title' }, titleAnchor(r)));
      var meta = el('div', { class: 'related-meta' });
      if (str(r.source)) meta.append(el('span', null, str(r.source)));
      if (str(r.author)) meta.append(el('span', null, str(r.author)));
      var rl = linkInfo(r.linkStatus);
      if (rl.badge) meta.append(el('span', { class: 'tag ' + (rl.tone === 'warn' ? 'tag-warn' : 'tag-muted') }, rl.badge));
      if (str(r.relation)) meta.append(el('span', { class: 'tag tag-muted' }, str(r.relation)));
      if (r.dissenting === true) meta.append(el('span', { class: 'tag tag-warn' }, '反方观点'));
      li.append(meta);
      if (str(r.summary).trim()) li.append(el('p', null, truncate(str(r.summary).trim(), 200)));
      li.append(buildSourceLinks(r, { compact: true }));
      list.append(li);
    });
    body.append(list);
    details.append(body);
    return details;
  }

  function buildModelExtra(item) {
    var m = item.model;
    if (!m || typeof m !== 'object') return null;
    var parts = [];
    if (typeof m.filter === 'boolean') parts.push(el('p', null, el('span', { class: 'model-key' }, '语义筛选建议：'), m.filter ? '建议保留' : '建议跳过'));
    if (str(m.summary).trim()) parts.push(el('p', null, el('span', { class: 'model-key' }, '模型摘要：'), str(m.summary).trim()));
    if (str(m.translate).trim()) parts.push(el('p', null, el('span', { class: 'model-key' }, '模型译文：'), str(m.translate).trim()));
    if (!parts.length) return null;
    var details = el('details', { class: 'extra' }, el('summary', null, icon('spark'), '模型辅助结果（供参考）'));
    var body = el('div', { class: 'extra-body model-detail' },
      el('p', { class: 'extra-note' }, '模型输出只是阅读辅助，不是已验证证据，不影响作者信誉与精选依据。缓存按内容、任务、模型与提示词版本保存。'));
    parts.forEach(function (p) { body.append(p); });
    details.append(body);
    return details;
  }

  /* ------------------------------------------------------------------ *
   * Digest rendering
   * ------------------------------------------------------------------ */

  function buildDigestHead(d) {
    var day = DAY_RE.test(d.day) ? d.day : todayBeijing();
    var p = dayYMD(day);
    var today = todayBeijing();
    var monthLabel = Number(p.m) + '月';
    var editionLabel = d.edition !== null && d.edition !== '' ? ('第 ' + d.edition + ' 期') : '';
    var head = el('div', { class: 'digest-head' });

    var kicker = el('p', { class: 'masthead-kicker' },
      el('span', { class: 'kicker-accent' }, 'Personal AI Digest'),
      el('span', { class: 'dot', 'aria-hidden': 'true' }),
      el('span', null, '北京时间'),
      editionLabel ? el('span', { class: 'dot', 'aria-hidden': 'true' }) : null,
      editionLabel ? el('span', null, editionLabel) : null
    );
    var dateline = el('div', { class: 'dateline' },
      el('span', { class: 'dateline-weekday' }, weekdayCN(day)),
      el('span', { class: 'dateline-day', 'aria-hidden': 'true' }, p.d),
      el('span', { class: 'dateline-ym' }, p.y + '年' + monthLabel)
    );
    dateline.setAttribute('aria-label', fullDateCN(day) + ' ' + weekdayCN(day));
    var masthead = el('div', { class: 'masthead' },
      el('div', { class: 'masthead-main' },
        kicker,
        el('h1', { class: 'masthead-title', tabindex: '-1' }, '个人 AI 应用日报'),
        el('p', { class: 'masthead-dek' }, '忙时看三条精选，有空读今天全部更新。')
      ),
      dateline
    );
    head.append(masthead);

    var okCount = 0, errCount = 0, pendCount = 0;
    d.coverage.forEach(function (c) {
      if (c.status === 'ok') okCount++;
      else if (c.status === 'error') errCount++;
      else pendCount++;
    });
    var stats = el('div', { class: 'edition-stats' },
      el('span', { class: 'edition-stat' }, '精选 ', el('b', null, String(d.picks.length))),
      el('span', { class: 'edition-stat' }, '汇总 ', el('b', null, String(d.items.length))),
      d.coverage.length ? el('span', { class: 'edition-stat' }, '来源正常 ', el('b', null, okCount + '/' + d.coverage.length)) : null,
      errCount ? el('span', { class: 'edition-stat' }, '采集失败 ', el('b', null, String(errCount))) : null,
      pendCount ? el('span', { class: 'edition-stat' }, '未完成 ', el('b', null, String(pendCount))) : null
    );
    var modeLabel = d.mode && MODE_LABELS[d.mode] ? MODE_LABELS[d.mode] : '';
    if (modeLabel) stats.append(el('span', { class: 'mode-chip' }, modeLabel));

    var nav = el('nav', { class: 'edition-nav', 'aria-label': '日报日期与生成' });
    var asc = d.days.slice().sort();
    var idx = asc.indexOf(day);
    var older = idx > 0 ? asc[idx - 1] : null;
    var newer = (idx >= 0 && idx < asc.length - 1) ? asc[idx + 1] : null;
    var latest = asc[asc.length - 1] || day;
    nav.append(el('button', {
      type: 'button', class: 'day-btn', disabled: !older,
      dataset: { action: 'goto-day', day: older || '' },
      'aria-label': older ? ('上一期：' + older) : '没有更早的一期'
    }, icon('chevron-left', 'icon-xs'), '上一期'));

    var select = el('select', { class: 'day-select', id: 'day-select', 'aria-label': '选择日报日期' });
    d.days.slice().sort().reverse().forEach(function (dd) {
      select.append(el('option', { value: dd }, dd + ' · ' + weekdayCN(dd) + (dd === today ? '（今天）' : '')));
    });
    select.value = day;
    select.addEventListener('change', function () { navigateToDay(select.value); });
    nav.append(select);

    nav.append(el('button', {
      type: 'button', class: 'day-btn', disabled: !newer,
      dataset: { action: 'goto-day', day: newer || '' },
      'aria-label': newer ? ('下一期：' + newer) : '已经是最新一期'
    }, '下一期', icon('chevron-right', 'icon-xs')));

    if (!state.offline) {
      nav.append(el('button', {
        type: 'button', class: 'day-btn', dataset: { action: 'rerun' },
        'aria-label': '按当前偏好与证据重新生成 ' + day + ' 的日报'
      }, icon('refresh', 'icon-xs'), '重新生成'));
    }

    var bar = el('div', { class: 'edition-bar' }, stats, nav);
    head.append(bar);
    return head;
  }

  function navigateToDay(day) {
    if (!DAY_RE.test(day)) return;
    var target = '#/digest/' + day + (state.view === 'all' ? '?view=all' : '');
    if (location.hash === target) loadDigestRoute(day);
    else location.hash = target;
  }

  function buildReadingBar(d) {
    var bar = el('div', { class: 'reading-bar' });
    var tablist = el('div', { class: 'reading-tabs', role: 'tablist', 'aria-label': '阅读方式' });
    var tabs = [
      { view: 'picks', id: 'tab-picks', label: '今日精选', count: d.picks.length },
      { view: 'all', id: 'tab-all', label: '今日汇总', count: d.items.length }
    ];
    tabs.forEach(function (t) {
      var active = state.view === t.view;
      tablist.append(el('button', {
        type: 'button', class: 'reading-tab', role: 'tab', id: t.id, 'aria-controls': 'panel-' + t.view,
        'aria-selected': active ? 'true' : 'false', tabindex: active ? '0' : '-1', dataset: { view: t.view }
      }, el('span', null, t.label), el('span', { class: 'tab-count', 'aria-hidden': 'true' }, String(t.count))));
    });
    tablist.addEventListener('keydown', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(e.key) === -1) return;
      e.preventDefault();
      var order = ['picks', 'all'];
      var i = order.indexOf(state.view);
      if (e.key === 'ArrowLeft') i = (i + order.length - 1) % order.length;
      else if (e.key === 'ArrowRight') i = (i + 1) % order.length;
      else if (e.key === 'Home') i = 0;
      else if (e.key === 'End') i = order.length - 1;
      setView(order[i], { focus: true });
    });
    bar.append(tablist, el('span', { class: 'reading-hint' }, '一份日报，两种读法'));
    return bar;
  }

  function setView(view, opts) {
    opts = opts || {};
    state.view = view === 'all' ? 'all' : 'picks';
    if (state.route.name === 'digest') {
      var q = state.view === 'all' ? '?view=all' : '';
      var dayPart = state.route.day ? '/' + state.route.day : '';
      try { history.replaceState(null, '', '#/digest' + dayPart + q); } catch (e) {}
      state.route.view = state.view;
    }
    updatePanelsVisibility();
    if (opts.focus) {
      var t = document.getElementById('tab-' + state.view);
      if (t) t.focus();
    }
  }

  function updatePanelsVisibility() {
    var showPicks = state.view !== 'all';
    [['tab-picks', 'panel-picks', showPicks], ['tab-all', 'panel-all', !showPicks]].forEach(function (row) {
      var tab = document.getElementById(row[0]);
      var panel = document.getElementById(row[1]);
      if (tab) { tab.setAttribute('aria-selected', row[2] ? 'true' : 'false'); tab.tabIndex = row[2] ? 0 : -1; }
      if (panel) panel.hidden = !row[2];
    });
  }

  function pickIdSet(d) {
    var s = {};
    d.picks.forEach(function (p) { if (p && p.id !== undefined) s[p.id] = true; });
    return s;
  }

  function buildPickCard(pick, index, d) {
    var topic = str(pick.topic).trim() || '未分类';
    var meta = el('div', { class: 'pick-meta' }, el('span', { class: 'tag tag-topic' }, topic));
    var kind = str(pick.kind).trim();
    if (/汇编/.test(kind)) meta.append(el('span', { class: 'tag tag-compile' }, '汇编'));
    else if (kind && kind !== '文章') meta.append(el('span', { class: 'tag tag-muted' }, kind));
    var li = linkInfo(pick.linkStatus);
    if (li.badge) meta.append(el('span', { class: 'tag ' + (li.tone === 'warn' ? 'tag-warn' : 'tag-muted') }, li.badge));
    if (pick.modelSuggested === true) meta.append(el('span', { class: 'tag tag-muted' }, '模型建议'));
    if (pick.manualTrusted === true) meta.append(el('span', { class: 'tag tag-muted' }, '手动信任'));
    var t = timeBeijing(pick.publishedAt);
    if (t) meta.append(el('time', { datetime: str(pick.publishedAt) }, t + ' 北京时间'));

    var body = el('div', { class: 'pick-body' }, meta);
    body.append(el('h3', { class: 'pick-title' }, titleAnchor(pick)));

    var byline = el('p', { class: 'pick-byline' });
    byline.append(buildAuthorButton(pick));
    if (pick.authorRole && pick.authorRole !== '个人') byline.append(el('span', { class: 'tag tag-muted' }, str(pick.authorRole)));
    byline.append(el('span', { class: 'byline-sep', 'aria-hidden': 'true' }, '·'));
    byline.append(credibilityBadge(pick));
    if (str(pick.source).trim()) {
      byline.append(el('span', { class: 'byline-sep', 'aria-hidden': 'true' }, '·'));
      byline.append(el('span', { class: 'byline-source' }, str(pick.source)));
    }
    body.append(byline);

    if (str(pick.problem).trim()) {
      body.append(el('p', { class: 'pick-problem' }, el('span', { class: 'label' }, '解决什么问题'), str(pick.problem).trim()));
    }
    var notes = el('div', { class: 'pick-notes' },
      el('section', { class: 'note-block' }, el('h4', null, '为什么选它'), el('p', null, str(pick.reason).trim() || '选文理由暂缺，请以原文为准。')),
      el('section', { class: 'note-block note-block-limits' }, el('h4', null, '证据与限制'), el('p', null, str(pick.limits).trim() || '限制说明暂缺，请在阅读原文后自行判断。'))
    );
    body.append(notes);
    if (str(pick.action).trim()) {
      body.append(el('div', { class: 'pick-action' }, el('h4', { class: 'label' }, icon('check'), '今天可以试'), el('p', null, str(pick.action).trim())));
    }
    body.append(buildSourceLinks(pick, { compact: false }));
    body.append(el('div', { class: 'pick-foot' }, feedbackGroup(pick), el('span', { class: 'pick-foot-note' }, '反馈只调整兴趣，不改变证据判断')));

    return el('article', { class: 'pick-card' },
      el('div', { class: 'pick-rail', 'aria-hidden': 'true' },
        el('span', { class: 'pick-index' }, String(index + 1).padStart(2, '0')),
        el('span', { class: 'pick-label' }, '今日精选'),
        el('span', { class: 'pick-rail-rule' })
      ),
      body
    );
  }

  function buildEmptyPicks(d) {
    var box = el('div', { class: 'empty-picks' });
    var allErr = d.coverage.length > 0 && d.coverage.every(function (c) { return c.status === 'error'; });
    box.append(el('h3', null, allErr ? '本期来源采集全部失败' : '今日暂无值得尝试的新内容'));
    box.append(el('p', null, allErr
      ? '全部来源都没有成功返回，暂时无法形成精选；汇总也不会提供未经验证的内容。请查看下方覆盖记录里的失败原因，恢复后再试。'
      : (d.items.length ? '今天没有方法同时满足：有可执行动作、证据充分、与你的关注相关。没有精选不代表没有更新——下方汇总照常保留今天的全部相关更新。' : '今天已接入的来源没有抓到相关更新。下方列出了各来源的覆盖情况；没有内容时不会用旧闻凑数。')));
    var actions = el('div', { class: 'state-actions' });
    if (d.items.length) actions.append(el('button', { type: 'button', class: 'btn btn-primary btn-sm', dataset: { action: 'view-all' } }, '浏览今日汇总', icon('arrow-right')));
    if (!state.offline) actions.append(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { action: 'rerun' } }, icon('refresh'), '重新生成'));
    if (actions.childNodes.length) box.append(actions);
    return box;
  }

  function buildPicksPanel(d) {
    var panel = el('section', { class: 'tab-panel', role: 'tabpanel', id: 'panel-picks', 'aria-labelledby': 'tab-picks' });
    panel.append(el('div', { class: 'panel-head' },
      el('h2', { class: 'panel-title' }, '今日精选'),
      el('p', { class: 'panel-note' }, '最多三条 · 每条给出问题、证据与限制，以及今天可以试的动作')
    ));
    if (!d.picks.length) {
      panel.append(buildEmptyPicks(d));
      return panel;
    }
    var list = el('div', { class: 'pick-list' });
    d.picks.forEach(function (pick, i) { list.append(buildPickCard(pick, i, d)); });
    panel.append(list);
    var count = d.items.length;
    panel.append(el('div', { class: 'picks-summary' },
      el('p', null, '今日汇总共 ' + count + ' 条相关更新' + (count > d.picks.length ? '，没有进入精选的也全部保留。' : '。')),
      el('button', { type: 'button', class: 'btn btn-secondary btn-sm', dataset: { action: 'view-all' } }, '浏览今日全部汇总', icon('arrow-right'))
    ));
    return panel;
  }

  function peopleIndex() {
    var map = {};
    function touch(id, name) {
      id = str(id).trim();
      if (!id) return null;
      if (!map[id]) map[id] = { id: id, name: '', count: 0 };
      var nm = str(name).trim();
      if (nm && (nm !== '作者待核实' || !map[id].name)) map[id].name = nm;
      return map[id];
    }
    var d = state.digest;
    if (d) {
      d.items.concat(d.picks).forEach(function (it) {
        var person = touch(it.authorId, it.author);
        if (person) person.count++;
      });
    }
    var prefs = state.profile ? state.profile.preferences : null;
    if (prefs) {
      prefs.authors.concat(prefs.trusted).forEach(function (id) { touch(id, ''); });
    }
    if (state.profile) {
      state.profile.evidence.forEach(function (ev) { touch(ev.authorId, ''); });
    }
    // Names from related items help identify related-only authors.
    if (d) {
      d.items.forEach(function (it) {
        arr(it.related).forEach(function (r) { if (r && map[str(r.authorId).trim()] && !map[str(r.authorId).trim()].name) touch(r.authorId, r.author); });
      });
    }
    Object.keys(map).forEach(function (id) {
      if (!map[id].name) map[id].name = id.indexOf('source:') === 0 ? '作者待核实（来源）' : id;
    });
    return map;
  }

  function sortedPeople() {
    var map = peopleIndex();
    return Object.keys(map).map(function (id) { return map[id]; }).sort(function (a, b) {
      return (b.count - a.count) || a.name.localeCompare(b.name, 'zh-CN');
    });
  }

  function filteredItems(d) {
    var list = d.items.slice();
    var q = state.filters.query.trim().toLowerCase();
    if (q) {
      list = list.filter(function (it) {
        var fields = [it.title, it.author, it.authorId, it.source, it.topic, it.summary, it.kind];
        arr(it.translations).forEach(function (tr) { if (tr) fields.push(tr.title); });
        arr(it.related).forEach(function (r) { if (r) fields.push(r.title, r.author, r.source, r.summary); });
        return fields.map(str).join('\n').toLowerCase().indexOf(q) !== -1;
      });
    }
    if (state.filters.author) list = list.filter(function (it) { return str(it.authorId) === state.filters.author; });
    if (state.filters.pickedOnly) {
      var ids = pickIdSet(d);
      list = list.filter(function (it) { return ids[it.id] === true; });
    }
    return list;
  }

  function buildDigestItem(it, d, pickedIds) {
    var card = el('article', { class: 'digest-item' });
    var tags = el('div', { class: 'item-tags' });
    if (pickedIds[it.id]) tags.append(el('span', { class: 'tag tag-pick' }, '精选'));
    var kind = str(it.kind).trim();
    if (/汇编/.test(kind)) tags.append(el('span', { class: 'tag tag-compile' }, '汇编'));
    else if (kind && kind !== '文章') tags.append(el('span', { class: 'tag tag-muted' }, kind));
    var li = linkInfo(it.linkStatus);
    if (li.badge) tags.append(el('span', { class: 'tag ' + (li.tone === 'warn' ? 'tag-warn' : 'tag-muted') }, li.badge));
    var rel = arr(it.related).filter(function (r) { return r && typeof r === 'object'; });
    if (rel.length) tags.append(el('span', { class: 'tag tag-muted' }, '合并 ' + rel.length + ' 篇'));
    if (rel.some(function (r) { return r.dissenting === true; })) tags.append(el('span', { class: 'tag tag-warn' }, '含反方观点'));
    if (it.manualTrusted === true) tags.append(el('span', { class: 'tag tag-muted' }, '手动信任'));
    if (it.modelSuggested === true) tags.append(el('span', { class: 'tag tag-muted' }, '模型建议'));
    if (tags.childNodes.length) card.append(tags);

    card.append(el('h4', { class: 'item-title' }, titleAnchor(it)));
    if (str(it.summary).trim()) card.append(el('p', { class: 'item-body' }, str(it.summary).trim()));

    var meta = el('div', { class: 'item-meta' }, buildAuthorButton(it));
    if (it.authorRole && it.authorRole !== '个人') meta.append(el('span', { class: 'tag tag-muted' }, str(it.authorRole)));
    meta.append(credibilityBadge(it));
    if (str(it.source).trim()) meta.append(el('span', { class: 'item-source' }, str(it.source)));
    var t = timeBeijing(it.publishedAt);
    if (t) meta.append(el('time', { datetime: str(it.publishedAt) }, t));
    card.append(meta);

    card.append(el('div', { class: 'item-foot' }, buildSourceLinks(it, { compact: true }), feedbackGroup(it)));

    var extras = el('div', { class: 'item-extras' }, buildRelatedExtra(it), buildModelExtra(it));
    if (extras.childNodes.length) card.append(extras);

    return el('li', null, card);
  }

  function renderDigestResultsInto(container, d) {
    var list = filteredItems(d);
    var active = Boolean(state.filters.query.trim() || state.filters.author || state.filters.pickedOnly);
    var clearBtn = document.getElementById('clear-filters');
    if (clearBtn) clearBtn.hidden = !active;
    var countEl = document.getElementById('filter-count');
    if (!list.length) {
      if (countEl) countEl.textContent = '显示 0 / ' + d.items.length + ' 条' + (active ? '（已筛选）' : '');
      container.replaceChildren(el('div', { class: 'empty-filter' },
        el('h3', null, active ? '没有符合条件的更新' : '今天没有可展示的更新'),
        el('p', null, active ? '试试更短的关键词，或清除作者与“只看精选”筛选。' : '已接入的来源今天没有抓到相关更新；可以查看下方采集覆盖。'),
        active ? el('button', { type: 'button', class: 'btn btn-secondary btn-sm', dataset: { action: 'clear-filters' } }, '清除筛选') : null
      ));
      return;
    }
    var groups = {};
    var order = [];
    list.forEach(function (it) {
      var topic = str(it.topic).trim() || '其他';
      if (!groups[topic]) {
        groups[topic] = [];
        if (order.indexOf(topic) === -1) order.push(topic);
      }
      groups[topic].push(it);
    });
    order.sort(function (a, b) {
      var ia = TOPIC_ORDER.indexOf(a), ib = TOPIC_ORDER.indexOf(b);
      if (ia === -1 && ib === -1) return 0;
      if (ia === -1) return 1;
      if (ib === -1) return -1;
      return ia - ib;
    });
    var pickedIds = pickIdSet(d);
    var frag = document.createDocumentFragment();
    order.forEach(function (topic, gi) {
      var id = 'topic-' + gi;
      var head = el('header', { class: 'topic-head' },
        el('h3', { id: id }, el('span', { class: 'topic-index', 'aria-hidden': 'true' }, String(gi + 1).padStart(2, '0')), topic),
        el('span', { class: 'topic-count' }, groups[topic].length + ' 条')
      );
      var ol = el('ol', { class: 'item-list', role: 'list' });
      groups[topic].forEach(function (it) { ol.append(buildDigestItem(it, d, pickedIds)); });
      frag.append(el('section', { class: 'topic-group', 'aria-labelledby': id }, head, ol));
    });
    container.replaceChildren(frag);
    if (countEl) countEl.textContent = '显示 ' + list.length + ' / ' + d.items.length + ' 条 · ' + order.length + ' 个主题' + (active ? '（已筛选）' : '');
  }

  function renderDigestResults() {
    var d = state.digest;
    var box = document.getElementById('digest-results');
    if (!d || !box) return;
    renderDigestResultsInto(box, d);
  }

  function clearFilters() {
    state.filters = { query: '', author: '', pickedOnly: false };
    var q = document.getElementById('digest-q');
    var a = document.getElementById('digest-author');
    var p = document.getElementById('digest-picked');
    if (q) q.value = '';
    if (a) a.value = '';
    if (p) p.checked = false;
    renderDigestResults();
    if (q) q.focus();
  }

  function buildFilterToolbar(d) {
    var toolbar = el('div', { class: 'digest-toolbar' });
    var form = el('form', { class: 'filter-form', id: 'filter-form', novalidate: true });
    form.addEventListener('submit', function (e) { e.preventDefault(); renderDigestResults(); });

    var qInput = el('input', {
      type: 'search', id: 'digest-q', name: 'q', value: state.filters.query,
      placeholder: '标题、作者或要点', autocomplete: 'off', spellcheck: 'false', enterkeyhint: 'search'
    });
    qInput.addEventListener('input', function (e) {
      if (e.isComposing) return;
      state.filters.query = qInput.value;
      renderDigestResults();
    });
    form.append(el('div', { class: 'field field-grow' }, el('label', { for: 'digest-q' }, '搜索今日汇总'), qInput));

    var authorSelect = el('select', { id: 'digest-author', name: 'author' });
    authorSelect.append(el('option', { value: '' }, '全部作者'));
    sortedPeople().forEach(function (person) {
      if (!person.count) return;
      authorSelect.append(el('option', { value: person.id }, person.name));
    });
    if (state.filters.author && !Array.prototype.slice.call(authorSelect.options).some(function (o) { return o.value === state.filters.author; })) {
      var peopleMap = peopleIndex();
      var extraName = peopleMap[state.filters.author] ? peopleMap[state.filters.author].name : state.filters.author;
      authorSelect.append(el('option', { value: state.filters.author }, extraName));
    }
    authorSelect.value = state.filters.author || '';
    authorSelect.addEventListener('change', function () {
      state.filters.author = authorSelect.value;
      renderDigestResults();
    });
    form.append(el('div', { class: 'field field-author' }, el('label', { for: 'digest-author' }, '按作者查看'), authorSelect));

    var picked = el('input', { type: 'checkbox', id: 'digest-picked', name: 'picked' });
    picked.checked = state.filters.pickedOnly;
    picked.addEventListener('change', function () {
      state.filters.pickedOnly = picked.checked;
      renderDigestResults();
    });
    form.append(el('label', { class: 'check filter-check', for: 'digest-picked' }, picked, el('span', null, '只看精选')));

    toolbar.append(el('search', { 'aria-label': '筛选今日汇总' }, form));
    var active = Boolean(state.filters.query.trim() || state.filters.author || state.filters.pickedOnly);
    toolbar.append(el('div', { class: 'filter-bottom' },
      el('p', { class: 'filter-count', id: 'filter-count', role: 'status', 'aria-live': 'polite' }),
      el('button', { type: 'button', class: 'btn btn-ghost btn-sm', id: 'clear-filters', dataset: { action: 'clear-filters' }, hidden: !active }, '清除筛选')
    ));
    return toolbar;
  }

  function buildEmptyAll(d) {
    var allErr = d.coverage.length > 0 && d.coverage.every(function (c) { return c.status === 'error'; });
    var box = el('div', { class: 'empty-picks' });
    box.append(el('h3', null, allErr ? '采集失败，本期没有可用的汇总' : '今天没有抓到相关更新'));
    box.append(el('p', null, allErr
      ? '所有已接入来源都没有成功返回。请查看下方覆盖记录里的失败原因；恢复采集后再生成日报。'
      : '已接入的来源今天没有符合范围的更新。这不是筛选门槛造成的截断；下方覆盖记录列出了每个来源实际抓到的数量与时间。'));
    return box;
  }

  function buildAllPanel(d) {
    var panel = el('section', { class: 'tab-panel', role: 'tabpanel', id: 'panel-all', 'aria-labelledby': 'tab-all' });
    panel.append(el('div', { class: 'panel-head' },
      el('h2', { class: 'panel-title' }, '今日汇总'),
      el('p', { class: 'panel-note' }, '当天已接入来源的全部相关更新 · 按主题分组 · 同一事件合并展示')
    ));
    if (!d.items.length) {
      panel.append(buildEmptyAll(d));
      return panel;
    }
    panel.append(buildFilterToolbar(d));
    var results = el('div', { id: 'digest-results' });
    panel.append(results);
    renderDigestResultsInto(results, d);
    return panel;
  }

  function maxCoverageTime(d) {
    var latest = null;
    d.coverage.forEach(function (c) {
      [c.to, c.at, c.from].forEach(function (iso) {
        var t = iso ? new Date(iso).getTime() : NaN;
        if (Number.isFinite(t) && (latest === null || t > latest)) latest = t;
      });
    });
    return latest === null ? '' : new Date(latest).toISOString();
  }

  function buildCoverage(d) {
    var section = el('section', { class: 'coverage', 'aria-labelledby': 'coverage-title' });
    var ok = 0, err = 0, pend = 0;
    d.coverage.forEach(function (c) { if (c.status === 'ok') ok++; else if (c.status === 'error') err++; else pend++; });
    section.append(el('div', { class: 'coverage-head' },
      el('h2', { id: 'coverage-title' }, '本期采集覆盖'),
      el('p', null, '范围仅限已接入且实际抓到的内容 · 时间为北京时间')
    ));
    var summary = el('div', { class: 'cov-summary' },
      el('span', { class: 'cov-stat' }, el('span', { class: 'cov-dot ok', 'aria-hidden': 'true' }), '正常 ' + ok),
      el('span', { class: 'cov-stat' }, el('span', { class: 'cov-dot error', 'aria-hidden': 'true' }), '失败 ' + err)
    );
    if (pend) summary.append(el('span', { class: 'cov-stat' }, el('span', { class: 'cov-dot pending', 'aria-hidden': 'true' }), '未完成 ' + pend));
    var latest = maxCoverageTime(d);
    if (latest) summary.append(el('span', { class: 'cov-stat' }, '覆盖截至 ' + timeBeijing(latest)));
    section.append(summary);

    if (err > 0) {
      section.append(el('div', { class: 'notice ' + (ok === 0 ? 'notice-danger' : 'notice-warn') + ' offline-banner', role: 'note' },
        icon(ok === 0 ? 'alert' : 'info'),
        el('p', null, ok === 0 ? '本期全部来源采集失败，暂时无法形成可靠的日报内容。' : '部分来源采集失败（' + err + ' 个），本期内容可能不完整；未返回的来源不会计入今日范围。')
      ));
    }

    if (!d.coverage.length) {
      section.append(el('p', { class: 'coverage-empty' }, '服务端没有返回来源覆盖记录。'));
    } else {
      var ul = el('ul', { class: 'cov-list' });
      d.coverage.forEach(function (c) {
        var status = ['ok', 'error', 'pending'].indexOf(c.status) !== -1 ? c.status : 'pending';
        var statusText = status === 'ok' ? '正常' : status === 'error' ? '失败' : '未完成';
        var nameNode = safeUrl(c.url)
          ? el('a', { href: safeUrl(c.url), target: '_blank', rel: 'noopener noreferrer' }, str(c.name) || str(c.id) || '未命名来源')
          : el('span', null, str(c.name) || str(c.id) || '未命名来源');
        var metaBits = [];
        if (status === 'ok') metaBits.push(numOr(c.count, 0) + ' 条');
        else metaBits.push(statusText);
        var tt = timeBeijing(c.at || c.to || c.from);
        if (tt) metaBits.push(tt);
        var li = el('li', { class: 'cov-item' },
          el('div', { class: 'cov-item-main' },
            el('span', { class: 'cov-name' }, el('span', { class: 'cov-dot ' + status, 'aria-hidden': 'true' }), nameNode),
            el('span', { class: 'cov-meta' }, metaBits.join(' · '))
          )
        );
        if (status === 'error' && str(c.error).trim()) li.append(el('p', { class: 'cov-error' }, '错误：' + str(c.error).trim()));
        ul.append(li);
      });
      section.append(ul);
    }
    section.append(el('p', { class: 'cov-note' }, '采集失败的来源不会计入今日范围；失败不会被静默忽略。原文、译文与依据链接指向外部站点，内容可能随原站变动。'));
    return section;
  }

  function buildNoEdition(d) {
    var allErr = d.coverage.length > 0 && d.coverage.every(function (c) { return c.status === 'error'; });
    var box = el('div', { class: 'empty-picks' });
    box.append(el('h3', null, allErr ? '采集失败，暂时没有可用的日报' : '这一天的日报尚未生成'));
    box.append(el('p', null, allErr
      ? '本期全部来源采集失败。已有成功日报会继续保留，不被失败结果覆盖。查看下方覆盖记录中的失败原因，恢复后再生成。'
      : '服务端尚未生成这一天的日报。可以稍后刷新；有管理口令时，也可以立即生成一份。'));
    var actions = el('div', { class: 'state-actions' });
    actions.append(el('button', { type: 'button', class: 'btn btn-secondary btn-sm', dataset: { action: 'retry-digest' } }, icon('refresh'), '刷新'));
    if (!state.offline) actions.append(el('button', { type: 'button', class: 'btn btn-primary btn-sm', dataset: { action: 'rerun' } }, '立即生成'));
    box.append(actions);
    return box;
  }

  function renderDigest() {
    var d = state.digest;
    if (!d) return;
    document.title = (DAY_RE.test(d.day) ? fullDateCN(d.day) + ' · ' : '') + '个人 AI 应用日报';
    var page = el('div', { class: 'page digest-page' });
    page.append(buildDigestHead(d));
    if (state.offline) {
      page.append(el('div', { class: 'notice notice-warn offline-banner', role: 'note' },
        icon('info'),
        el('p', null, '离线样报：当前展示随文件一起打包的示例日报，可能不是最新内容；模型设置与需要服务端的操作已隐藏。反馈与偏好的修改只保存在这个浏览器里。')
      ));
    }
    var hasEdition = Boolean(d.publishedAt) || d.items.length > 0 || d.picks.length > 0;
    if (!hasEdition) {
      page.append(el('div', { class: 'tab-panel' }, buildNoEdition(d)));
    } else {
      page.append(buildReadingBar(d));
      page.append(buildPicksPanel(d));
      page.append(buildAllPanel(d));
    }
    page.append(buildCoverage(d));
    setMain(page);
    if (hasEdition) updatePanelsVisibility();
  }

  /* ------------------------------------------------------------------ *
   * Author credibility dialog
   * ------------------------------------------------------------------ */

  var authorDialogEl = null;
  var authorCtx = null;

  function ensureAuthorDialog() {
    if (authorDialogEl) return authorDialogEl;
    var dlg = el('dialog', { id: 'author-dialog', class: 'modal', 'aria-labelledby': 'author-dialog-title' },
      el('div', { class: 'modal-head' },
        el('div', null,
          el('p', { class: 'eyebrow eyebrow-muted' }, '作者信誉'),
          el('h2', { id: 'author-dialog-title' }, '作者')
        ),
        el('button', { type: 'button', class: 'icon-btn', 'data-close-dialog': '', 'aria-label': '关闭作者信誉对话框' }, icon('x'))
      ),
      el('div', { id: 'author-dialog-body', class: 'modal-body' }),
      el('div', { class: 'modal-actions' },
        el('button', { type: 'button', class: 'btn btn-ghost', 'data-close-dialog': '' }, '关闭'),
        el('button', { type: 'button', class: 'btn btn-primary', id: 'author-filter-btn' }, '只看这位作者的全部更新', icon('arrow-right'))
      )
    );
    document.body.append(dlg);
    dlg.addEventListener('click', function (e) {
      if (e.target.closest && e.target.closest('[data-close-dialog]')) { dlg.close(); return; }
      if (e.target === dlg) dlg.close();
    });
    dlg.addEventListener('close', function () { authorCtx = null; });
    $('#author-filter-btn', dlg).addEventListener('click', function () {
      if (!authorCtx) return;
      var id = authorCtx.authorId;
      authorCtx = null;
      dlg.close();
      if (id) applyAuthorFilter(id);
    });
    authorDialogEl = dlg;
    return dlg;
  }

  function openAuthorDialog(authorId) {
    var d = state.digest;
    if (!d) return;
    var id = str(authorId).trim();
    var entries = d.items.concat(d.picks, d.items.reduce(function (acc, it) { return acc.concat(arr(it.related)); }, []));
    var seen = {};
    var matches = [];
    entries.forEach(function (it) {
      if (!it || typeof it !== 'object') return;
      var key = str(it.url) + '|' + str(it.title);
      if (seen[key]) return;
      if (str(it.authorId).trim() === id) { seen[key] = 1; matches.push(it); }
    });
    var name = matches.length ? (str(matches[0].author).trim() || id) : (id || '作者待核实');
    var roles = uniqueStrings(matches.map(function (m) { return str(m.authorRole).trim(); }));
    var domains = {};
    matches.forEach(function (it) {
      var topic = str(it.topic).trim() || '其他';
      var tv = trustView(it);
      var prev = domains[topic];
      if (!prev) { domains[topic] = { topic: topic, tv: tv }; return; }
      var prevScore = prev.tv.unknown ? -1 : (prev.tv.insufficient ? 0 : prev.tv.score + 1);
      var curScore = tv.unknown ? -1 : (tv.insufficient ? 0 : tv.score + 1);
      if (curScore > prevScore || (curScore === prevScore && tv.verified > prev.tv.verified)) domains[topic] = { topic: topic, tv: tv };
    });
    var dlg = ensureAuthorDialog();
    var body = $('#author-dialog-body', dlg);
    $('#author-dialog-title', dlg).textContent = name;
    body.replaceChildren();
    var isUnidentified = !id || id.indexOf('source:') === 0 || name === '作者待核实';
    body.append(el('p', { class: 'author-role' }, isUnidentified
      ? '这条更新没有辨认出稳定的个人账号，只能按来源归类并标记“作者待核实”，因此不计算作者信誉分。'
      : '作者按稳定账号与领域分别记录。' + (roles.length ? '身份标记：' + roles.join('、') + '。' : '')));
    var idRow = el('div', { class: 'author-id-row' }, el('span', { class: 'hint' }, '作者 ID'));
    if (id) {
      idRow.append(el('code', null, id));
      idRow.append(el('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { action: 'copy-author', copy: id }, 'aria-label': '复制作者 ID ' + id }, icon('copy', 'icon-xs'), '复制 ID'));
    } else {
      idRow.append(el('code', null, '未提供'));
    }
    body.append(idRow);

    var topicList = Object.keys(domains);
    topicList.sort(function (a, b) {
      var ia = TOPIC_ORDER.indexOf(a), ib = TOPIC_ORDER.indexOf(b);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    var domainsWrap = el('div', { class: 'author-domains' });
    if (!topicList.length) {
      domainsWrap.append(el('div', { class: 'evidence-empty' }, '本期日报没有这位作者的领域信誉记录。'));
    } else {
      topicList.forEach(function (topic) {
        var tv = domains[topic].tv;
        var card = el('div', { class: 'cred-card' });
        card.append(el('div', { class: 'cred-card-head' },
          el('span', { class: 'cred-domain' }, topic),
          credibilityBadge({ trust: matches.filter(function (m) { return str(m.topic).trim() === topic && !trustView(m).unknown; })[0] ? matches.filter(function (m) { return str(m.topic).trim() === topic && !trustView(m).unknown; })[0].trust : null })
        ));
        if (tv.unknown) {
          card.append(el('p', { class: 'cred-formula' }, '本期没有可用的信誉数据；不显示分数。'));
        } else {
          card.append(el('div', { class: 'cred-counts' },
            el('span', null, '成功 ', el('b', null, String(tv.success))),
            el('span', null, '失败 ', el('b', null, String(tv.failure))),
            el('span', null, '待验证 ', el('b', null, String(tv.pending))),
            tv.conflict > 0 ? el('span', null, '结果冲突 ', el('b', null, String(tv.conflict))) : null
          ));
          card.append(el('p', { class: 'cred-formula' }, tv.insufficient
            ? '已验证方法 ' + tv.verified + ' 个，不足 5 个：只展示计数，显示“样本不足”，不加减分。'
            : '100 × (' + tv.success + ' + 2) ÷ (' + tv.success + ' + ' + tv.failure + ' + 4) = ' + formatScore(tv.score) + '。已验证方法 ' + tv.verified + ' 个。'));
          var linksWrap = el('div', { class: 'cred-links' });
          if (tv.links.length) {
            linksWrap.append(el('span', { class: 'hint' }, '依据：'));
            tv.links.forEach(function (u, i) { linksWrap.append(externalAnchor('依据 ' + (i + 1) + ' · ' + hostOf(u), u)); });
          } else {
            linksWrap.append(el('span', { class: 'hint' }, '暂无公开依据链接'));
          }
          card.append(linksWrap);
        }
        domainsWrap.append(card);
      });
    }
    body.append(domainsWrap);
    body.append(el('p', { class: 'author-disclaimer' }, '该分数只估计已核查方法的可靠性，不是作者所有说法的正确率。同一方法的多次转载只算一份证据；未验证、结果冲突或条件不明的单列。作者信誉只是有限的排序参考，新作者可凭本篇证据入选；点击、收藏与关注只调整兴趣，手动信任名单不等于复现证据。'));
    var filterBtn = $('#author-filter-btn', dlg);
    filterBtn.disabled = !id;
    authorCtx = { authorId: id, name: name };
    dlg.showModal();
    var closeBtn = dlg.querySelector('.icon-btn');
    if (closeBtn) closeBtn.focus();
  }

  function applyAuthorFilter(id) {
    if (!id) return;
    state.filters = { query: '', author: id, pickedOnly: false };
    state.view = 'all';
    state.route.view = 'all';
    try { history.replaceState(null, '', '#/digest' + (state.route.day ? '/' + state.route.day : '') + '?view=all'); } catch (e) {}
    renderDigest();
    var tab = document.getElementById('tab-all');
    if (tab) tab.focus({ preventScroll: true });
    var panel = document.getElementById('panel-all');
    if (panel && panel.scrollIntoView) panel.scrollIntoView({ block: 'start' });
  }

  /* ------------------------------------------------------------------ *
   * Feedback
   * ------------------------------------------------------------------ */

  async function handleFeedbackClick(articleId, verdict) {
    if (!articleId || !state.digest) return;
    if (state.offline) {
      var curOffline = state.feedback[articleId] || null;
      var nextOffline = curOffline === verdict ? null : verdict;
      if (nextOffline) state.feedback[articleId] = nextOffline; else delete state.feedback[articleId];
      writeOfflineFeedback(state.digest.day, state.feedback);
      syncFeedbackButtons(articleId);
      showToast(nextOffline ? ('已记录为「' + VERDICT_LABEL[nextOffline] + '」（仅保存在此浏览器）') : '已清除反馈');
      return;
    }
    if (!(await ensureAuth())) return;
    var cur = state.feedback[articleId] || null;
    var next = cur === verdict ? null : verdict;
    try {
      await apiFetch('/api/feedback', { method: 'POST', token: state.token, body: { day: state.digest.day, articleId: articleId, verdict: next } });
      if (next) state.feedback[articleId] = next; else delete state.feedback[articleId];
      syncFeedbackButtons(articleId);
      showToast(next ? ('已记录为「' + VERDICT_LABEL[next] + '」，只影响兴趣排序') : '已清除反馈');
    } catch (err) {
      if (err.status === 401) handle401();
      else showToast(err.message || '反馈保存失败', 4500);
    }
  }

  /* ------------------------------------------------------------------ *
   * Preferences & trust evidence (profile)
   * ------------------------------------------------------------------ */

  function defaultReading() { return { time: '08:00', timezone: TZ, channels: ['web'] }; }

  function normalizeProfile(raw) {
    var p = raw && typeof raw === 'object' ? raw : {};
    var pref = p.preferences && typeof p.preferences === 'object' ? p.preferences : {};
    var reading = pref.reading && typeof pref.reading === 'object' ? pref.reading : {};
    var time = /^([01]\d|2[0-3]):[0-5]\d$/.test(str(reading.time)) ? str(reading.time) : '08:00';
    var channels = uniqueStrings(reading.channels).filter(function (c) { return CHANNELS.some(function (x) { return x.value === c; }); });
    var evidence = arr(p.evidence).filter(function (e) { return e && typeof e === 'object'; }).map(function (e) {
      return {
        authorId: str(e.authorId).trim(), topic: str(e.topic).trim(), method: str(e.method).trim(),
        status: EVIDENCE_STATUS[e.status] ? e.status : 'pending', url: str(e.url).trim(), date: str(e.date).trim()
      };
    });
    return {
      preferences: {
        authors: uniqueStrings(pref.authors), topics: uniqueStrings(pref.topics), trusted: uniqueStrings(pref.trusted),
        reading: { time: time, timezone: TZ, channels: channels.length ? channels : ['web'] }
      },
      evidence: evidence
    };
  }

  function readOfflineProfile() {
    return normalizeProfile(readJsonStorage(OFFLINE_PROFILE_KEY, null) || {});
  }
  function writeOfflineProfile(profile) {
    return writeJsonStorage(OFFLINE_PROFILE_KEY, profile);
  }

  async function fetchProfileOnce() {
    var res = await apiFetch('/api/profile', { token: state.token, timeout: 15000 });
    state.profile = normalizeProfile(res);
    return state.profile;
  }

  async function openProfileDialog() {
    if (state.offline) {
      startProfileDialog(readOfflineProfile(), true);
      return;
    }
    if (!(await ensureAuth())) return;
    try {
      try { await fetchProfileOnce(); }
      catch (err) {
        if (err.status === 401) { clearToken(); if (!(await ensureAuth())) return; await fetchProfileOnce(); }
        else throw err;
      }
      startProfileDialog(state.profile, false);
    } catch (err) {
      showToast(err.message || '无法读取偏好与证据', 4500);
    }
  }

  function startProfileDialog(profile, offline) {
    state.profile = normalizeProfile(profile);
    state.profileOffline = offline;
    state.profileDraft = JSON.parse(JSON.stringify(state.profile.preferences));
    $('#profile-offline-note').hidden = !offline;
    var err = $('#profile-error'); err.hidden = true; err.textContent = '';
    resetEvidenceForm();
    renderProfileLists();
    renderEvidenceList();
    var dlg = $('#profile-dialog');
    if (!dlg.open) dlg.showModal();
    var closeBtn = dlg.querySelector('.modal-head .icon-btn');
    if (closeBtn) closeBtn.focus();
  }

  function availableTopics() {
    var set = {};
    TOPIC_ORDER.forEach(function (t) { set[t] = true; });
    var d = state.digest;
    if (d) d.items.concat(d.picks).forEach(function (it) { var t = str(it.topic).trim(); if (t) set[t] = true; });
    if (state.profileDraft) {
      state.profileDraft.topics.forEach(function (t) { set[t] = true; });
      state.profileDraft.authors.forEach(function () {});
    }
    if (state.profile) state.profile.evidence.forEach(function (e) { if (e.topic) set[e.topic] = true; });
    var list = Object.keys(set);
    list.sort(function (a, b) { var ia = TOPIC_ORDER.indexOf(a), ib = TOPIC_ORDER.indexOf(b); return (ia === -1 ? 98 : ia) - (ib === -1 ? 98 : ib) || a.localeCompare(b, 'zh-CN'); });
    return list;
  }

  function copyButtonFor(id, name) {
    return el('button', { type: 'button', class: 'author-copy', dataset: { action: 'copy-author', copy: id }, 'aria-label': '复制 ' + name + ' 的作者 ID' }, icon('copy', 'icon-xs'), '复制');
  }

  function renderProfileLists() {
    if (!state.profileDraft) return;
    var people = sortedPeople();
    var draft = state.profileDraft;

    var authorsWrap = $('#pref-authors');
    authorsWrap.replaceChildren();
    if (!people.length) authorsWrap.append(el('p', { class: 'check-empty' }, '还没有可用作者。载入日报或手动添加作者 ID 后即可关注。'));
    people.forEach(function (person) {
      var cb = el('input', { type: 'checkbox', dataset: { prefGroup: 'authors' }, value: person.id });
      cb.checked = draft.authors.indexOf(person.id) !== -1;
      var label = el('label', { class: 'check' }, cb, el('span', null, el('span', null, person.name), el('code', { class: 'author-id-code' }, person.id)));
      authorsWrap.append(el('div', { class: 'check-item' }, label, copyButtonFor(person.id, person.name)));
    });

    var topicsWrap = $('#pref-topics');
    topicsWrap.replaceChildren();
    availableTopics().forEach(function (topic) {
      var cb = el('input', { type: 'checkbox', dataset: { prefGroup: 'topics' }, value: topic });
      cb.checked = draft.topics.indexOf(topic) !== -1;
      topicsWrap.append(el('label', { class: 'check' }, cb, el('span', null, topic)));
    });

    var trustedWrap = $('#pref-trusted');
    trustedWrap.replaceChildren();
    if (!people.length) trustedWrap.append(el('p', { class: 'check-empty' }, '还没有可用作者。'));
    people.forEach(function (person) {
      var cb = el('input', { type: 'checkbox', dataset: { prefGroup: 'trusted' }, value: person.id });
      cb.checked = draft.trusted.indexOf(person.id) !== -1;
      trustedWrap.append(el('div', { class: 'check-item' },
        el('label', { class: 'check' }, cb, el('span', null, el('span', null, person.name), el('code', { class: 'author-id-code' }, person.id)))
      ));
    });

    var channelsWrap = $('#pref-channels');
    channelsWrap.replaceChildren();
    CHANNELS.forEach(function (ch) {
      var cb = el('input', { type: 'checkbox', dataset: { prefChannel: ch.value }, value: ch.value });
      cb.checked = draft.reading.channels.indexOf(ch.value) !== -1;
      channelsWrap.append(el('label', { class: 'check' }, cb, el('span', null, ch.label)));
    });
    var timeInput = $('#pref-reading-time');
    timeInput.value = draft.reading.time || '08:00';
  }

  function addOfflineDirectAuthor() {
    if (!state.profileDraft) return;
    var input = $('#pref-author-add');
    var id = input.value.trim();
    if (!id) { showToast('请输入作者 ID，例如 author:xxx'); input.focus(); return; }
    if (state.profileDraft.authors.indexOf(id) === -1) {
      state.profileDraft.authors.push(id);
      input.value = '';
      renderProfileLists();
      showToast('已加入关注列表，记得保存偏好');
      var authorsWrap = $('#pref-authors');
      var code = Array.prototype.slice.call(authorsWrap.querySelectorAll('.author-id-code')).filter(function (n) { return n.textContent === id; })[0];
      if (code && code.scrollIntoView) code.scrollIntoView({ block: 'nearest' });
    } else {
      showToast('这位作者已经在关注列表中');
    }
  }

  function evidenceStatusTag(status) {
    var info = EVIDENCE_STATUS[status] || EVIDENCE_STATUS.pending;
    return el('span', { class: 'tag tag-status-' + info.cls }, info.label);
  }

  function renderEvidenceList() {
    var wrap = $('#evidence-list');
    wrap.replaceChildren();
    var list = state.profile ? state.profile.evidence : [];
    var people = peopleIndex();
    if (!list.length) {
      wrap.append(el('div', { class: 'evidence-empty' }, '还没有信誉证据记录。添加后，作者可信度只按严格早于文章发布日期的记录计算；没有证据的作者显示“样本不足”，不加减分。'));
    } else {
      list.forEach(function (ev, i) {
        var person = people[ev.authorId];
        var top = el('div', { class: 'evidence-top' },
          evidenceStatusTag(ev.status),
          el('span', { class: 'evidence-method' }, ev.method || '未命名方法')
        );
        var meta = el('div', { class: 'evidence-meta' },
          el('span', null, '作者：' + (person ? person.name : ev.authorId)),
          el('code', null, ev.authorId),
          el('span', null, '领域：' + (ev.topic || '未分类')),
          el('span', null, '核验日期：' + (ev.date || '未填写'))
        );
        var item = el('div', { class: 'evidence-item' }, top, meta);
        var foot = el('div', { class: 'inline-actions' },
          el('button', { type: 'button', class: 'link-btn', dataset: { action: 'evidence-edit', index: String(i) } }, icon('edit', 'icon-xs'), '编辑这条记录')
        );
        if (ev.url) foot.append(externalAnchor('查看依据', ev.url));
        item.append(foot);
        wrap.append(item);
      });
    }
    var dl = $('#evidence-author-options');
    dl.replaceChildren();
    Object.keys(people).forEach(function (id) {
      dl.append(el('option', { value: id }, people[id].name));
    });

    var topicSelect = $('#evidence-topic');
    var current = topicSelect.value;
    topicSelect.replaceChildren();
    availableTopics().forEach(function (t) { topicSelect.append(el('option', { value: t }, t)); });
    if (current && availableTopics().indexOf(current) !== -1) topicSelect.value = current;
  }

  function clearEvidenceFieldErrors() {
    ['evidence-author', 'evidence-topic', 'evidence-method', 'evidence-status', 'evidence-date', 'evidence-url'].forEach(function (id) {
      var n = document.getElementById(id);
      if (n) n.removeAttribute('aria-invalid');
    });
    var err = $('#evidence-error'); err.hidden = true; err.textContent = '';
  }

  function setEvidenceKeyFieldsLocked(locked) {
    ['evidence-author', 'evidence-method', 'evidence-date', 'evidence-url'].forEach(function (id) {
      var node = document.getElementById(id);
      if (node) node.readOnly = Boolean(locked);
    });
    var topicSelect = $('#evidence-topic');
    if (topicSelect) topicSelect.disabled = Boolean(locked);
  }

  function resetEvidenceForm() {
    clearEvidenceFieldErrors();
    $('#evidence-editing').value = '';
    $('#evidence-form-legend').textContent = '添加证据记录';
    setEvidenceKeyFieldsLocked(false);
    $('#evidence-author').value = '';
    $('#evidence-method').value = '';
    $('#evidence-url').value = '';
    var topicSelect = $('#evidence-topic');
    if (topicSelect) {
      topicSelect.replaceChildren();
      availableTopics().forEach(function (t) { topicSelect.append(el('option', { value: t }, t)); });
    }
    var status = $('#evidence-status'); if (status) status.value = 'success';
    var date = $('#evidence-date'); if (date) { date.max = todayBeijing(); date.value = todayBeijing(); }
    $('#evidence-cancel').hidden = true;
    var st = document.getElementById('evidence-inline-status');
    if (st) st.textContent = '';
  }

  function loadEvidenceForEdit(index) {
    if (!state.profile) return;
    var ev = state.profile.evidence[index];
    if (!ev) return;
    clearEvidenceFieldErrors();
    $('#evidence-editing').value = String(index);
    $('#evidence-form-legend').textContent = '更正核验结果（记录键不可改）';
    setEvidenceKeyFieldsLocked(true);
    $('#evidence-author').value = ev.authorId;
    var topicSelect = $('#evidence-topic');
    if (availableTopics().indexOf(ev.topic) === -1 && ev.topic) topicSelect.append(el('option', { value: ev.topic }, ev.topic));
    topicSelect.value = ev.topic;
    $('#evidence-method').value = ev.method;
    $('#evidence-status').value = Object.prototype.hasOwnProperty.call(EVIDENCE_STATUS, ev.status) ? ev.status : 'pending';
    $('#evidence-date').value = ev.date;
    $('#evidence-url').value = ev.url;
    $('#evidence-cancel').hidden = false;
    var inlineStatus = document.getElementById('evidence-inline-status');
    if (inlineStatus) inlineStatus.textContent = '正在更正第 ' + (index + 1) + ' 条记录的核验结果；作者、领域、方法、日期与依据链接是记录键，如需更正请新建一条。';
    $('#evidence-status').focus();
    var editor = $('#evidence-editor');
    if (editor && editor.scrollIntoView) editor.scrollIntoView({ block: 'nearest' });
  }

  function validateEvidenceDraft() {
    clearEvidenceFieldErrors();
    var authorId = $('#evidence-author').value.trim();
    var topic = $('#evidence-topic').value;
    var method = $('#evidence-method').value.trim();
    var status = $('#evidence-status').value;
    var date = $('#evidence-date').value;
    var url = $('#evidence-url').value.trim();
    var errors = [];
    function fail(id, msg) {
      errors.push({ id: id, msg: msg });
      var node = document.getElementById(id);
      if (node) node.setAttribute('aria-invalid', 'true');
    }
    if (!authorId) fail('evidence-author', '请填写稳定作者 ID（例如 author:xxx）。');
    if (!topic) fail('evidence-topic', '请选择一个领域。');
    if (!method) fail('evidence-method', '请填写这条独立方法的名称。');
    if (!EVIDENCE_STATUS[status]) fail('evidence-status', '请选择核验结果。');
    if (!DAY_RE.test(date)) fail('evidence-date', '请选择核验日期（YYYY-MM-DD）。');
    else if (date > todayBeijing()) fail('evidence-date', '核验日期不能晚于今天。');
    if (!safeUrl(url)) fail('evidence-url', '请填写以 http:// 或 https:// 开头的公开依据链接。');
    var err = $('#evidence-error');
    if (errors.length) {
      err.textContent = errors[0].msg;
      err.hidden = false;
      var first = document.getElementById(errors[0].id);
      if (first) first.focus();
      return null;
    }
    return { authorId: authorId, topic: topic, method: method, status: status, url: url, date: date };
  }

  async function saveEvidence() {
    if (!state.profile) return;
    var record = validateEvidenceDraft();
    if (!record) return;
    var editing = $('#evidence-editing').value;
    var inline = document.getElementById('evidence-inline-status');
    var btn = $('[data-action="evidence-save"]');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      if (state.profileOffline) {
        if (editing !== '' && state.profile.evidence[Number(editing)]) state.profile.evidence[Number(editing)] = record;
        else state.profile.evidence.push(record);
        writeOfflineProfile(state.profile);
      } else {
        var res = await apiFetch('/api/profile', { method: 'PUT', token: state.token, body: { evidence: [record] } });
        if (res && (res.preferences || res.evidence)) state.profile = normalizeProfile(res);
        else await fetchProfileOnce();
      }
      resetEvidenceForm();
      renderEvidenceList();
      if (inline) inline.textContent = '';
      showToast(state.profileOffline ? '已保存到当前浏览器（离线预览）' : '证据记录已保存；重新生成日报后按新记录计算。', 3800);
    } catch (err) {
      if (err.status === 401) { handle401(); return; }
      var eb = $('#evidence-error'); eb.textContent = err.message || '证据保存失败'; eb.hidden = false;
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '保存证据记录'; }
    }
  }

  function syncDraftFromForm() {
    if (!state.profileDraft) return;
    var draft = state.profileDraft;
    ['authors', 'topics', 'trusted'].forEach(function (group) {
      var ids = $$('#profile-form [data-pref-group="' + group + '"]').filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
      draft[group] = uniqueStrings(ids);
    });
    var channels = $$('#profile-form [data-pref-channel]').filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
    draft.reading.channels = channels.length ? uniqueStrings(channels) : ['web'];
    var t = $('#pref-reading-time').value;
    draft.reading.time = /^([01]\d|2[0-3]):[0-5]\d$/.test(t) ? t : '08:00';
    draft.reading.timezone = TZ;
  }

  async function handleProfileSubmit(e) {
    e.preventDefault();
    if (!state.profileDraft) return;
    syncDraftFromForm();
    var errBox = $('#profile-error'); errBox.hidden = true; errBox.textContent = '';
    var btn = $('#profile-save');
    btn.disabled = true; btn.textContent = '保存中…';
    try {
      var payload = state.profileDraft;
      if (state.profileOffline) {
        writeOfflineProfile({ preferences: payload, evidence: state.profile.evidence });
        state.profile = normalizeProfile({ preferences: payload, evidence: state.profile.evidence });
        showToast('偏好已保存到当前浏览器（离线预览，不影响真实排序）', 3600);
      } else {
        var res = await apiFetch('/api/profile', { method: 'PUT', token: state.token, body: { preferences: payload } });
        state.profile = normalizeProfile(res && (res.preferences || res.evidence) ? res : { preferences: payload, evidence: state.profile.evidence });
        state.profileDraft = JSON.parse(JSON.stringify(state.profile.preferences));
        renderProfileLists();
        showToast('偏好已保存；重新生成日报后才会应用新的排序。', 3800);
      }
    } catch (err) {
      if (err.status === 401) {
        clearToken();
        errBox.textContent = '口令已失效。请关闭此窗口，重新点击“偏好与证据”验证后再保存。';
      } else errBox.textContent = err.message || '保存失败，请稍后重试。';
      errBox.hidden = false;
    } finally {
      btn.disabled = false; btn.textContent = '保存偏好';
    }
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); return true; }
    } catch (e) {}
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }

  async function onCopyAuthor(text) {
    var ok = await copyText(text);
    showToast(ok ? '已复制作者 ID：' + text : '浏览器未允许复制，请手动选择作者 ID 复制。', ok ? 2800 : 4200);
  }

  /* ------------------------------------------------------------------ *
   * Method & experiments page
   * ------------------------------------------------------------------ */

  function methodSection(num, title, aside, children) {
    var content = el('div', { class: 'method-content' });
    (children || []).forEach(function (c) { if (c) content.append(c); });
    return el('section', { class: 'method-section', 'aria-labelledby': 'method-h-' + num },
      el('div', { class: 'method-aside' },
        el('p', { class: 'eyebrow' }, '0' + num),
        el('h2', { id: 'method-h-' + num }, title),
        aside ? el('p', null, aside) : null
      ),
      content
    );
  }

  function buildScoreTable() {
    var d = state.digest;
    var wrap = el('div', { class: 'table-wrap' });
    if (!d) {
      wrap.append(el('p', { class: 'empty-note' }, state.methodError ? ('日报尚未载入，评分明细暂不可用：' + (state.methodError.message || '服务不可用')) : '日报尚未载入，评分明细暂不可用。'));
      return wrap;
    }
    var groups = {};
    var order = [];
    d.items.concat(d.picks).forEach(function (it) {
      var aid = str(it.authorId).trim();
      if (!aid) return;
      var topic = str(it.topic).trim() || '其他';
      var key = aid + '\u0001' + topic;
      var tv = trustView(it);
      if (!groups[key]) { groups[key] = { authorId: aid, author: str(it.author).trim() || aid, topic: topic, tv: tv }; order.push(key); return; }
      var prev = groups[key];
      if (tv.unknown) return;
      var prevScore = prev.tv.unknown ? -1 : (prev.tv.insufficient ? 0 : prev.tv.score + 1);
      var curScore = tv.insufficient ? 0 : tv.score + 1;
      if (curScore > prevScore || (curScore === prevScore && tv.verified > prev.tv.verified)) { prev.tv = tv; prev.author = str(it.author).trim() || prev.author; }
    });
    var rows = order.map(function (k) { return groups[k]; }).filter(function (row) { return !row.tv.unknown; });
    rows.sort(function (a, b) {
      var at = TOPIC_ORDER.indexOf(a.topic), bt = TOPIC_ORDER.indexOf(b.topic);
      return (at === -1 ? 99 : at) - (bt === -1 ? 99 : bt) || (b.tv.insufficient ? 0 : b.tv.score) - (a.tv.insufficient ? 0 : a.tv.score);
    });
    if (!rows.length) {
      wrap.append(el('p', { class: 'empty-note' }, '本期日报没有可展示的领域信誉记录。作者证据记录会显示在这里，并在下一篇符合条件的文章上生效。'));
      return wrap;
    }
    var table = el('table', { class: 'data-table' });
    table.append(el('caption', null, '本期日报中作者的领域信誉明细。只统计严格早于文章日期的核查记录；同一方法的多次转载只算一份证据。'));
    var thead = el('thead', null, el('tr', null,
      el('th', { scope: 'col' }, '作者'), el('th', { scope: 'col' }, '领域'),
      el('th', { scope: 'col', class: 'num' }, '成功'), el('th', { scope: 'col', class: 'num' }, '失败'), el('th', { scope: 'col', class: 'num' }, '待验证'),
      el('th', { scope: 'col' }, '可信度'), el('th', { scope: 'col' }, '依据链接')
    ));
    var tbody = el('tbody');
    rows.forEach(function (row) {
      var tv = row.tv;
      var authorCell = el('th', { scope: 'row' }, el('button', { type: 'button', class: 'author-link', dataset: { action: 'open-author', authorId: row.authorId }, 'aria-label': '查看作者 ' + row.author + ' 的领域信誉与依据' }, row.author, icon('chevron-right', 'icon-xs')));
      var scoreCell = tv.insufficient
        ? el('td', null, el('span', { class: 'tag tag-muted' }, '样本不足'))
        : el('td', null, el('span', { class: 'cred' }, '可信度 ' + formatScore(tv.score)));
      var pendingCell = el('td', { class: 'num' }, String(tv.pending) + (tv.conflict > 0 ? ' + 冲突 ' + tv.conflict : ''));
      var linksCell = el('td');
      var validLinks = tv.links.map(safeUrl).filter(Boolean);
      if (validLinks.length) {
        validLinks.forEach(function (u, i) {
          if (i) linksCell.append(' ');
          linksCell.append(el('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, '依据 ' + (i + 1), icon('external', 'icon-xs')));
        });
      } else linksCell.append(el('span', { class: 'hint' }, '暂无'));
      tbody.append(el('tr', null, authorCell, el('td', null, row.topic),
        el('td', { class: 'num' }, String(tv.success)), el('td', { class: 'num' }, String(tv.failure)), pendingCell, scoreCell, linksCell));
    });
    table.append(thead, tbody);
    wrap.append(table);
    return wrap;
  }

  function buildExperimentsTable() {
    var metrics = [
      ['精选中有独立证据的方法数', '越高越好：每个入选方法都要有独立核查依据，不以转载量替代。'],
      ['新作者漏选', '越低越好：比较未进入关注名单的新作者，凭本篇证据入选的情况。'],
      ['汇总缺失与重复', '同时看缺失与重复：全部候选进入汇总，同事件合并但保留不同原文。'],
      ['标题直达首发成功率', '抽检最终打开的页面，核对地址、标题、署名与正文后的成功率。'],
      ['新增月成本', '分别核算 Mac、自有服务器与 Workers 的实际资源与推理费用。']
    ];
    var table = el('table', { class: 'data-table' });
    table.append(el('caption', null, '计划比较口径；尚无真实回放结果。模拟数据只用于验证计算，不作为效果证明。同一批真实脱敏样本按时间切分，只用历史记录为后续文章打分。'));
    var thead = el('thead', null, el('tr', null,
      el('th', { scope: 'col' }, '指标'), el('th', { scope: 'col' }, '规则版'), el('th', { scope: 'col' }, '规则版 + 信誉破平'), el('th', { scope: 'col' }, '模型辅助'), el('th', { scope: 'col' }, '口径')
    ));
    var tbody = el('tbody');
    metrics.forEach(function (m) {
      tbody.append(el('tr', null,
        el('th', { scope: 'row' }, m[0]),
        el('td', { class: 'pending-cell' }, '待回放'),
        el('td', { class: 'pending-cell' }, '待回放'),
        el('td', { class: 'pending-cell' }, '待回放'),
        el('td', null, m[1])
      ));
    });
    table.append(thead, tbody);
    return el('div', { class: 'table-wrap' }, table);
  }

  function buildMethodPage() {
    var page = el('div', { class: 'page page-narrow method-page' });
    page.append(el('header', { class: 'page-head' },
      el('p', { class: 'eyebrow' }, 'Method & Evidence'),
      el('h1', { tabindex: '-1' }, '方法与实验'),
      el('p', { class: 'page-dek' }, '一份可核对的日报：怎样选、怎样验证、怎样解释作者信誉，以及哪些结论还需要真实部署来确认。')
    ));

    var s1 = methodSection(1, '先做三项专业判断', '作者信誉、本篇证据、个人兴趣，是三件不同的事。', [
      el('div', { class: 'principle-grid' },
        el('div', { class: 'principle-card' }, el('p', { class: 'principle-num' }, '01'), el('h3', null, '作者在某领域的历史可信度'), el('p', null, '按稳定账号与领域分别记录；原创作者、机构、翻译者与转载者分开。无法辨认时标记“作者待核实”。')),
        el('div', { class: 'principle-card' }, el('p', { class: 'principle-num' }, '02'), el('h3', null, '本篇方法的证据'), el('p', null, '今天入选的依据是这一篇有没有可复现的步骤、独立复现或勘误。缺少证据时，知名作者也不能自动入选。')),
        el('div', { class: 'principle-card' }, el('p', { class: 'principle-num' }, '03'), el('h3', null, '我个人的兴趣'), el('p', null, '点击、收藏、关注、反馈只调整兴趣；手动信任名单单列，不是复现证据，也不加分。'))
      ),
      el('p', null, '证据从博主首发文章、原帖、项目代码、版本记录、勘误和独立复现实验开始。保留原始 RSS 与转载路径供追溯；聚合摘要只用于发现线索，不当作独立来源。'),
      el('p', null, '出处核对使用 RSS 或 Atom、页面署名、结构化元数据与原文按钮。排序取舍用同一批脱敏样本回放：规则版、加入作者信誉破平、模型辅助排序分别跑同一批历史文章，比较精选质量、漏选、缺失、重复与直达成功率。')
    ]);

    var s2 = methodSection(2, '一份日报，两种读法', '忙时看精选，有空读当天全部更新。', [
      el('p', null, '先完整生成当天候选，再从中选精选；今日精选最多 3 条，每条说明解决什么问题、为什么选、证据与限制，以及今天可以试什么。没有合格内容时，精选留空并明确说明，汇总照常提供。'),
      el('p', null, '今日汇总覆盖当天从已接入来源采到的全部相关更新，按 AI 编程、Agent、办公自动化、知识库、本地部署等主题分组。博主发布的日报、周报与资源合集保留并标记为“汇编”。每一行都有可点击标题、作者或机构、领域信誉与样本量、一句话要点和时间。'),
      el('ul', { class: 'rule-list' },
        el('li', null, '取消汇总入口的 85 分硬门槛，也不按来源配额或前 45 条提前截断。'),
        el('li', null, '相同事件合并展示，保留不同原文与反方观点；只有转载标记“转载”，只有摘要标记“仅摘要”。'),
        el('li', null, '记录每个来源的抓取失败与覆盖时间。范围仅限已接入且实际抓到的内容；全部失败时明确显示采集失败，不用旧内容冒充今天。'),
        el('li', null, '默认取最近 48 小时并与此前已入报事件比对去重；有新结果才再次报道。')
      )
    ]);

    var s3 = methodSection(3, '标题链接到哪里', '优先直达首发，再提供中文译文与 BestBlogs 摘要。', [
      el('p', null, '每个标题的落点由最终打开的页面、标题、署名与正文核对决定。保留微信等平台定位文章所需的必要参数；外部链接始终在新标签页打开，且不向对方传递来源页信息。'),
      el('div', { class: 'source-chip-row' },
        el('span', { class: 'tag tag-ok' }, '直达原文：已核对的首发页面'),
        el('span', { class: 'tag tag-muted' }, '转载：明确转载，非首发'),
        el('span', { class: 'tag tag-muted' }, '仅摘要：只有 BestBlogs 摘要页'),
        el('span', { class: 'tag tag-warn' }, '原帖待核实：找到地址但正文未核实'),
        el('span', { class: 'tag tag-compile' }, '汇编：日报、周报、合集保留标记')
      ),
      el('p', null, '多层转载检查用例：', externalAnchor('Godot 复盘聚合页', 'https://www.bestblogs.dev/article/420e832e6b'), ' → ', externalAnchor('AIGAMEHOT 转载', 'https://aigamehot.com/items/aanasztt0fw9hoejqj66ax7m9'), ' → ', externalAnchor('转载页指向的 X 帖子', 'https://x.com/OldApeTalk/status/2136473815076966585'), '。另用', externalAnchor('多 Agent 协作文章', 'https://www.bestblogs.dev/article/5c0c72b798'), '检查微信验证页。这些是核对方法的检查用例，不代表本期样报已经验证了它们。'),
      el('p', null, '不编造作者分数，不为无法核实的正文背书：找不到首发就保留转载或摘要标记，原帖无法核实就写“原帖待核实”。')
    ]);

    var s4 = methodSection(4, '博主评分要能解释', '可核算的基线，而不是神秘权重。', [
      el('div', { class: 'formula-card' },
        el('span', { class: 'formula-label' }, '方法可信度基线'),
        el('p', { class: 'formula' }, '100 × (成功 + 2) ÷ (成功 + 失败 + 4)'),
        el('p', null, '每个独立方法只记一次：满足原文条件且经独立复现记成功；条件一致且有充分反证记失败；未验证、结果冲突或条件不明的单列，不混入成功或失败。')
      ),
      el('ul', { class: 'rule-list' },
        el('li', null, '已验证方法不足 5 个时只显示“样本不足”，不加减分；同时列出成功、失败、待验证数量与依据链接。'),
        el('li', null, '该分数只估计已核查方法的可靠性，不是作者所有说法的正确率。'),
        el('li', null, '作者信誉只作有限加权：先比较“同档文章用信誉破平”与“完全不用信誉”两种方案；新作者可凭本篇证据入选。'),
        el('li', null, '手动信任名单单列，不能伪装成复现证据；模型只能提取待核验线索，不能写入证据记录。')
      ),
      el('h3', null, '本期评分明细'),
      buildScoreTable(),
      el('p', { class: 'hint' }, '说明：表格只展示本期日报中出现的作者与领域。完整证据记录可在“偏好与证据”中查看与维护；修改后需要重新生成日报才会影响排序。')
    ]);

    var s5 = methodSection(5, '实验对照', '能靠实验决定的取舍，先用同一批真实数据回放。', [
      el('p', null, '按时间切分样本，只用历史记录为后续文章打分。下表是计划的比较口径：目前没有真实回放结果，单元格保持“待回放”，不用模拟结果冒充效果证明。'),
      buildExperimentsTable(),
      el('p', null, '实验报告需要同时给出分母与失败样例：每个指标对应多少篇文章、多少位作者、哪些来源失败；样本不足时明确保留结论。缺少复现历史时，只用模拟数据验证计算正确性。')
    ]);

    var s6 = methodSection(6, '分阶段改造清单', '每一步保留可复查的结果；真实部署另行验证。', [
      el('ol', { class: 'roadmap-list' },
        el('li', { class: 'roadmap-item' },
          el('span', { class: 'roadmap-tag' }, 'PR1'),
          el('div', null, el('h3', null, '采集与存储'), el('p', null, '从主分支开始，在没有 intel 目录的环境里采集并还原原文链接，确认重跑不重复；用同一批样本验证 SQLite 与 D1 的导入导出一致。'), el('p', { class: 'roadmap-status' }, '验收口径：脱离旧采集器可运行 · 重跑幂等 · 两端数据可迁移'))
        ),
        el('li', { class: 'roadmap-item' },
          el('span', { class: 'roadmap-tag' }, 'PR2'),
          el('div', null, el('h3', null, '作者与日报'), el('p', null, '禁用全部模型，验证评分依据、精选、汇总和可点击原文；样报经本人确认后再合并阅读体验的变更。'), el('p', { class: 'roadmap-status' }, '验收口径：模型关闭仍完整出报 · 评分可解释 · 链接可追溯'))
        ),
        el('li', { class: 'roadmap-item' },
          el('span', { class: 'roadmap-tag' }, 'PR3'),
          el('div', null, el('h3', null, '模型配置'), el('p', null, '分别测试 MLX-Serve、手填模型 ID 的兼容服务和自定义 Worker 地址；验证离线、错误密钥、超时、无效输出、预算耗尽与禁用外发，确认不会擅自切换到付费模型。'), el('p', { class: 'roadmap-status' }, '验收口径：切换模型不改代码 · 失败退回规则版 · 付费调用需显式授权'))
        ),
        el('li', { class: 'roadmap-item' },
          el('span', { class: 'roadmap-tag' }, 'PR4'),
          el('div', null, el('h3', null, '多端运行'), el('p', null, '用同一日样本在 Mac、服务器环境与 Workers 模拟环境回放；核对三端文章集合、评分、链接与日期。模拟 Mac 离线、重复触发、任务过期及分批中断，确认日报可用且不会重复发布。'), el('p', { class: 'roadmap-status' }, '验收口径：三端同日同文同分 · 重复触发不重复出报 · 真实云端配额与网络另行验证'))
        )
      ),
      el('p', null, '以上是实施顺序与每一步的验收口径；实际完成情况以对应验证记录为准。真实云端配额、订阅长期可用性、模型效果与定时送达仍需实测，本页不预判结果。')
    ]);

    var s7 = methodSection(7, '成本与边界', '默认不新增付费服务，不部署，不启用推送。', [
      el('ul', { class: 'rule-list' },
        el('li', null, '默认新增模型 API 与服务器租金为 0 元；已有 Mac 的电费、联网与可选模型下载另计。'),
        el('li', null, '模型默认关闭，远程调用必须由管理员显式开启并先设置预算与数据范围；默认只发送公开标题与必要摘要，不外发阅读记录、偏好或密钥。'),
        el('li', null, '价格未知且无法限制费用时禁用远程自动调用；不会擅自把任务转给收费模型。密钥只保存在服务端密钥存储或环境变量中，本页面只填写引用名。'),
        el('li', null, '未接入的来源、未验证的正文与没有证据的方法不会被写成结论；没有精选的日子照常提供汇总，全部来源失败时显示采集失败。')
      ),
      el('div', { class: 'state-actions' },
        el('a', { class: 'btn btn-primary btn-sm', href: '#/digest' }, '阅读今日日报'),
        el('button', { type: 'button', class: 'btn btn-secondary btn-sm', dataset: { action: 'open-profile' } }, icon('bookmark'), '调整偏好与信誉证据')
      )
    ]);

    page.append(s1, s2, s3, s4, s5, s6, s7);
    return page;
  }

  async function renderMethodRoute() {
    document.title = '方法与实验 · 个人 AI 应用日报';
    var main = $('#main');
    if (state.methodLoading) return;
    if (!state.digest) {
      state.methodLoading = true;
      renderBoot('正在整理方法与评分口径…');
      try {
        var res = await fetchDigestData(null);
        if (res.ok) {
          state.digest = res.digest;
          state.offline = Boolean(res.offline) || location.protocol === 'file:';
          state.methodError = null;
          updateOfflineNav();
        } else state.methodError = res.error;
      } finally {
        state.methodLoading = false;
      }
      if (state.route.name !== 'method') return;
    }
    main.setAttribute('aria-busy', 'false');
    setMain(buildMethodPage());
    main.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------ *
   * Model settings
   * ------------------------------------------------------------------ */

  function normalizeConn(c) {
    c = c && typeof c === 'object' ? c : {};
    var caps = c.capabilities && typeof c.capabilities === 'object' ? c.capabilities : {};
    var protocol = c.protocol === 'workers-ai' ? 'workers-ai' : 'openai-chat';
    return {
      id: str(c.id),
      name: str(c.name),
      protocol: protocol,
      runner: protocol === 'workers-ai' ? 'direct' : (c.runner === 'mac' ? 'mac' : 'direct'),
      baseUrl: str(c.baseUrl),
      binding: str(c.binding),
      secretRef: str(c.secretRef),
      modelId: str(c.modelId),
      enabled: Boolean(c.enabled),
      allowRemote: Boolean(c.allowRemote),
      capabilities: { chat: Boolean(caps.chat === undefined ? true : caps.chat), json: Boolean(caps.json), embeddings: Boolean(caps.embeddings), rerank: Boolean(caps.rerank) },
      timeoutMs: Number.isFinite(Number(c.timeoutMs)) && Number(c.timeoutMs) > 0 ? Number(c.timeoutMs) : 30000,
      concurrency: Number.isFinite(Number(c.concurrency)) && Number(c.concurrency) > 0 ? Number(c.concurrency) : 2,
      dailyBudget: (c.dailyBudget === null || c.dailyBudget === undefined || c.dailyBudget === '') ? null : Number(c.dailyBudget),
      pricePer1kTokens: (c.pricePer1kTokens === null || c.pricePer1kTokens === undefined || c.pricePer1kTokens === '') ? null : Number(c.pricePer1kTokens),
      dataScope: uniqueStrings(arr(c.dataScope).filter(function (x) { return x === 'title' || x === 'summary'; })),
      status: ['untested', 'passed', 'failed'].indexOf(c.status) !== -1 ? c.status : 'untested',
      lastTestAt: c.lastTestAt || null,
      lastTest: c.lastTest && typeof c.lastTest === 'object' ? c.lastTest : null,
      usageToday: c.usageToday && typeof c.usageToday === 'object' ? c.usageToday : null
    };
  }

  function normalizeSettings(raw) {
    raw = raw && typeof raw === 'object' ? raw : {};
    var a = raw.assignments && typeof raw.assignments === 'object' ? raw.assignments : {};
    return {
      connections: arr(raw.connections).filter(function (x) { return x && typeof x === 'object'; }).map(normalizeConn),
      assignments: { filter: a.filter || null, summary: a.summary || null, translate: a.translate || null },
      day: str(raw.day) || todayBeijing()
    };
  }

  function findConn(id) {
    if (!state.settings) return null;
    return state.settings.connections.filter(function (c) { return c.id === id; })[0] || null;
  }

  function isLoopbackHost(hostname) {
    var h = String(hostname || '').toLowerCase();
    return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
  }

  function isRemoteConn(c) {
    if (c.protocol === 'workers-ai') return true;
    try { return !isLoopbackHost(new URL(c.baseUrl).hostname); } catch (e) { return true; }
  }

  function missingRemoteRequirements(c) {
    var miss = [];
    if (!c.allowRemote) miss.push('勾选“允许向远程服务外发数据”');
    if (!(typeof c.dailyBudget === 'number' && c.dailyBudget > 0)) miss.push('设置大于 0 的每日预算');
    if (typeof c.pricePer1kTokens !== 'number' || !Number.isFinite(c.pricePer1kTokens)) miss.push('填写已知单价（价格未知时不能自动调用）');
    if (!arr(c.dataScope).length) miss.push('至少允许公开标题外发');
    return miss;
  }

  function tasksForConn(connId, settings) {
    settings = settings || state.settings;
    return TASKS.filter(function (t) { return settings.assignments[t.key] === connId; });
  }

  function renderAuthGate(expired) {
    document.title = '模型设置 · 个人 AI 应用日报';
    var err = el('p', { id: 'gate-error', class: 'field-error', role: 'alert', hidden: true });
    var input = el('input', { id: 'gate-token', name: 'token', type: 'password', autocomplete: 'current-password', required: true, spellcheck: 'false', 'aria-describedby': 'gate-help gate-error' });
    var reveal = el('button', { type: 'button', class: 'affix-btn', id: 'gate-reveal', 'aria-pressed': 'false', 'aria-label': '显示口令' }, '显示');
    reveal.addEventListener('click', function () { setReveal(reveal, input, reveal.getAttribute('aria-pressed') !== 'true'); });
    input.addEventListener('input', function () { err.hidden = true; input.removeAttribute('aria-invalid'); });
    var btn = el('button', { type: 'submit', class: 'btn btn-primary btn-block', id: 'gate-submit' }, '验证并查看模型设置');
    var form = el('form', { id: 'gate-form', novalidate: true },
      el('div', { class: 'field' },
        el('label', { for: 'gate-token' }, '管理口令'),
        el('div', { class: 'input-affix' }, input, reveal),
        el('p', { class: 'hint', id: 'gate-help' }, '对应服务端配置的 ADMIN_TOKEN。口令只保存在当前标签页，关闭标签页即失效。'),
        err
      ),
      btn
    );
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var token = input.value.trim();
      if (!token) {
        err.textContent = '请输入管理口令。'; err.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); return;
      }
      btn.disabled = true; btn.textContent = '正在验证…'; err.hidden = true;
      try {
        var res = await apiFetch('/api/models', { token: token, timeout: 15000 });
        state.token = token; writeSessionToken(token);
        state.settings = normalizeSettings(res);
        state.settingsError = null;
        renderSettingsRoute();
      } catch (error) {
        btn.disabled = false; btn.textContent = '验证并查看模型设置';
        err.textContent = error.status === 401 ? '口令不正确，请检查 ADMIN_TOKEN。' : (error.message || '验证失败，请稍后再试');
        err.hidden = false; input.setAttribute('aria-invalid', 'true'); input.focus(); input.select();
      }
    });
    var page = el('div', { class: 'page page-narrow' },
      el('section', { class: 'auth-gate', 'aria-labelledby': 'gate-title' },
        el('p', { class: 'eyebrow' }, 'Admin'),
        el('h1', { id: 'gate-title', tabindex: '-1' }, '模型设置需要管理口令'),
        el('p', null, '模型连接、任务分配和外发授权属于敏感配置。验证管理口令后，才能查看与修改它们。'),
        expired ? el('div', { class: 'notice notice-warn offline-banner', role: 'note' }, icon('info'), el('p', null, '之前的验证已失效，请重新输入管理口令。')) : null,
        form,
        el('div', { class: 'gate-rules' },
          el('p', null, icon('shield'), el('span', null, '口令只保存在当前标签页（sessionStorage），不写入日报文件，也不长期保存在浏览器里。')),
          el('p', null, icon('shield'), el('span', null, '连接只保存密钥引用名（MODEL_KEY_ 开头），密钥本身由服务端环境变量或密钥存储提供。')),
          el('p', null, icon('shield'), el('span', null, '默认不启用模型、不自动切换付费模型；模型关闭时规则版仍能完整出报。'))
        )
      )
    );
    setMain(page);
    var main = $('#main'); main.setAttribute('aria-busy', 'false');
    var h = $('#gate-title'); if (h) h.focus({ preventScroll: true });
  }

  async function renderSettingsRoute() {
    var main = $('#main');
    if (state.offline || location.protocol === 'file:') {
      document.title = '模型设置 · 个人 AI 应用日报';
      updateOfflineNav();
      renderErrorPage({
        title: '离线样报不包含模型设置',
        message: '模型连接需要服务端的密钥引用与鉴权，离线预览中已隐藏这些入口。联网并打开服务地址后，可从“模型设置”管理连接、任务分配与预算。',
        actions: [{ label: '回到今日日报', href: '#/digest' }]
      });
      return;
    }
    if (!state.token) { renderAuthGate(false); return; }
    if (state.settings) { renderSettings(); return; }
    if (state.settingsLoading) return;
    state.settingsLoading = true;
    renderBoot('正在读取模型连接与任务分配…');
    try {
      await loadModelsFromServer();
      state.settingsError = null;
    } catch (err) {
      if (err.status === 401) {
        clearToken();
        state.settingsLoading = false;
        renderAuthGate(true);
        return;
      }
      state.settingsError = err;
    }
    state.settingsLoading = false;
    if (state.route.name !== 'settings') return;
    if (state.settingsError) {
      renderErrorPage({
        title: '无法读取模型设置',
        message: '服务暂时不可用，或管理接口返回了错误。你的连接配置没有被改动。',
        detail: state.settingsError.message || '',
        actions: [{ label: '重试', action: 'retry-settings', primary: true }, { label: '退出管理', action: 'logout' }]
      });
      return;
    }
    renderSettings();
  }

  function renderTestResultBlock(result) {
    if (!result || typeof result !== 'object') return null;
    var checks = arr(result.checks).filter(function (x) { return x && typeof x === 'object'; });
    var ok = result.ok === true;
    var wrap = el('div', { class: 'test-result' });
    wrap.append(el('div', { class: 'test-result-head ' + (ok ? 'ok' : 'fail') },
      icon(ok ? 'check' : 'alert'),
      ok ? '测试完成' : '测试未通过',
      result.at ? el('span', { class: 'ms' }, dateTimeBeijing(result.at)) : null
    ));
    if (checks.length) {
      var ul = el('ul', { class: 'test-checks' });
      checks.forEach(function (ck) {
        var pass = ck.ok === true;
        var label = ck.id === 'chat' ? '短文本对话' : ck.id === 'json' ? '结构化 JSON 输出' : (str(ck.id) || '检查');
        var li = el('li', { class: 'test-check ' + (pass ? 'ok' : 'fail') },
          el('span', { class: 'tick', 'aria-hidden': 'true' }, pass ? '✓' : '✗'),
          el('span', null, label + '：' + (pass ? '通过' : '未通过')),
          typeof ck.ms === 'number' ? el('span', { class: 'ms' }, Math.round(ck.ms) + ' ms') : null
        );
        if (str(ck.detail).trim()) li.append(el('span', { class: 'detail' }, str(ck.detail).trim()));
        if (str(ck.error).trim()) li.append(el('span', { class: 'detail' }, str(ck.error).trim()));
        ul.append(li);
      });
      wrap.append(ul);
    } else if (str(result.error).trim()) {
      wrap.append(el('p', { class: 'test-note' }, str(result.error).trim()));
    }
    wrap.append(el('p', { class: 'test-note' }, '检查只使用固定短文本，不包含你的阅读记录或偏好；JSON 未通过时不会把连接标记为支持结构化输出。'));
    return wrap;
  }

  function capabilityChips(caps) {
    var row = el('div', { class: 'cap-row' });
    CAPS.forEach(function (cap) {
      var on = Boolean(caps && caps[cap.key]);
      row.append(el('span', { class: 'cap-chip' + (on ? ' is-on' : '') }, el('span', { class: 'cap-mark', 'aria-hidden': 'true' }, on ? '✓' : '—'), cap.label + '：' + (on ? '支持' : '未声明')));
    });
    row.append(el('span', { class: 'cap-caption' }, '当前任务仅使用对话与结构化输出'));
    return row;
  }

  function formatBudget(c) {
    if (c.dailyBudget === null || !Number.isFinite(c.dailyBudget)) return '未设置';
    return formatMoney(c.dailyBudget, 2) + ' / 天';
  }
  function formatPrice(c) {
    if (c.pricePer1kTokens === null || !Number.isFinite(c.pricePer1kTokens)) return '价格未知（禁止远程自动调用）';
    return formatMoney(c.pricePer1kTokens, 4) + ' / 千 tokens';
  }

  function buildConnCard(c, index, s) {
    var statusKey = !c.enabled ? 'disabled' : (c.status === 'passed' ? 'passed' : c.status === 'failed' ? 'failed' : 'untested');
    var remote = isRemoteConn(c);
    var assigned = tasksForConn(c.id, s);
    var card = el('article', { class: 'conn-card' + (c.enabled ? '' : ' is-disabled'), 'aria-labelledby': 'conn-name-' + index });

    var head = el('div', { class: 'conn-card-head' },
      el('h3', { class: 'conn-name', id: 'conn-name-' + index }, c.name || '未命名连接'),
      el('span', { class: 'tag tag-muted' }, PROTOCOLS[c.protocol] || c.protocol),
      el('span', { class: 'tag tag-muted' }, RUNNERS[c.runner] || c.runner),
      remote ? el('span', { class: 'tag tag-remote' }, '远程外发') : el('span', { class: 'tag tag-ok' }, '本机回环'),
      el('span', { class: 'status-chip ' + statusKey }, STATUS_LABEL[statusKey])
    );
    card.append(head);

    var endpoint = c.protocol === 'workers-ai' ? ('绑定 ' + (c.binding || '未设置')) : (c.baseUrl || '未设置地址');
    card.append(el('div', { class: 'conn-idline' },
      el('span', null, '模型'), el('code', null, c.modelId || '未填写'),
      el('span', { class: 'conn-url' }, endpoint),
      el('span', null, '密钥引用'), el('code', null, c.secretRef || '未设置')
    ));

    card.append(capabilityChips(c.capabilities));

    var meta = el('dl', { class: 'conn-meta' });
    function cell(term, value, mono) {
      meta.append(el('div', null, el('dt', null, term), el('dd', { class: mono ? 'mono' : null }, value)));
    }
    cell('超时', Math.round(c.timeoutMs / 1000) + ' 秒');
    cell('并发上限', String(c.concurrency));
    cell('每日预算', formatBudget(c));
    cell('单价', formatPrice(c));
    cell('外发数据范围', c.dataScope.length ? c.dataScope.map(function (x) { return x === 'title' ? '公开标题' : '必要摘要'; }).join('、') : '未允许任何数据');
    cell('远程外发', remote ? (c.allowRemote ? '已明确允许' : '未允许（不可启用）') : '不适用（本机回环）');
    cell('最近测试', c.lastTestAt ? dateTimeBeijing(c.lastTestAt) : '尚未测试');
    cell('执行方式', c.runner === 'mac' ? 'Mac 认证领取限时任务' : '当前运行环境直接调用');
    card.append(meta);

    if (c.usageToday && typeof c.usageToday === 'object') {
      var u = c.usageToday;
      var cost = typeof u.cost === 'number' && Number.isFinite(u.cost) ? u.cost : null;
      var line = el('div', { class: 'usage-line' },
        el('span', null, '今日调用 ' + numOr(u.calls, 0) + ' 次 · ' + numOr(u.tokens, 0) + ' tokens · 成本 ' + (cost === null ? '未知' : formatMoney(cost, 4)))
      );
      if (typeof c.dailyBudget === 'number' && c.dailyBudget > 0 && cost !== null) {
        var prog = el('progress', { max: String(c.dailyBudget), value: String(Math.min(cost, c.dailyBudget)), 'aria-label': '今日预算使用进度' });
        line.append(prog, el('span', null, '预算 ' + formatMoney(c.dailyBudget, 2)));
        if (cost >= c.dailyBudget) line.append(el('span', { class: 'tag tag-warn' }, '预算已用尽，自动调用已停止'));
      }
      card.append(line);
    }

    card.append(el('div', { class: 'conn-assign-row' },
      el('span', null, '任务分配'),
      assigned.length
        ? assigned.map(function (t) { return el('span', { class: 'tag tag-topic' }, t.label); })
        : el('span', { class: 'tag tag-muted' }, '尚未分配任务')
    ));
    if (assigned.length) {
      card.append(el('p', { class: 'hint' }, '停用或删除此连接前，会先列出受影响的任务：' + assigned.map(function (t) { return t.label; }).join('、') + '。'));
    }

    var actions = el('div', { class: 'conn-actions' });
    var testBusy = Boolean(state.busy['test:' + c.id]);
    var toggleBusy = Boolean(state.busy['toggle:' + c.id]);
    var macRunner = c.runner === 'mac' && c.protocol === 'openai-chat';
    var testBtn = el('button', { type: 'button', class: 'btn btn-secondary btn-sm', dataset: { action: 'test-conn', id: c.id } }, icon('play', 'icon-xs'), testBusy ? '测试中…' : '测试');
    testBtn.disabled = testBusy || macRunner;
    if (macRunner) testBtn.setAttribute('aria-label', '测试（Mac 领取连接请由 Mac 端验证，此处不发起测试）');
    actions.append(testBtn);
    var editBtn = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { action: 'edit-conn', id: c.id } }, icon('edit', 'icon-xs'), '编辑');
    actions.append(editBtn);
    var toggleBtn = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { action: 'toggle-conn', id: c.id } }, icon('power', 'icon-xs'), toggleBusy ? '处理中…' : (c.enabled ? '停用' : '启用'));
    toggleBtn.disabled = toggleBusy;
    if (!c.enabled) {
      var canEnable = !remote || missingRemoteRequirements(c).length === 0;
      toggleBtn.setAttribute('aria-label', c.enabled ? ('停用连接 ' + c.name) : ('启用连接 ' + c.name + (canEnable ? '' : '（需先补充远程外发授权与预算）')));
    }
    actions.append(toggleBtn);
    actions.append(el('button', { type: 'button', class: 'btn btn-ghost btn-sm btn-ghost-danger', dataset: { action: 'delete-conn', id: c.id } }, icon('trash', 'icon-xs'), '删除'));
    card.append(actions);

    var minReason = c.enabled ? '' : (!remote ? '' : (function () {
      var m = missingRemoteRequirements(c);
      return m.length ? '启用前还需：' + m.join('；') + '。' : '';
    })());
    if (minReason) card.append(el('p', { class: 'hint' }, minReason));
    if (macRunner) card.append(el('p', { class: 'hint' }, 'Mac 领取连接请由 Mac 端验证：服务端进程无法访问另一台 Mac 的回环地址，因此这里不发起测试。'));
    if (!c.enabled && c.status === 'failed') card.append(el('p', { class: 'conn-lasttest is-fail' }, '上次测试未通过：请编辑连接或查看测试详情后再启用。'));

    var slot = el('div', { class: 'conn-test-slot' });
    if (state.lastTests[c.id]) slot.append(renderTestResultBlock(state.lastTests[c.id]));
    if (slot.childNodes.length) card.append(slot);

    return card;
  }

  function buildTaskPanel(s) {
    var panel = el('section', { class: 'panel-card', 'aria-labelledby': 'task-panel-title' });
    panel.append(el('div', { class: 'panel-card-head' },
      el('div', null,
        el('h2', { id: 'task-panel-title' }, '按任务选择模型'),
        el('p', null, '语义筛选、摘要、翻译可以分别指定模型，也可以分别关闭。关闭后的环节退回规则版或来源摘要，日报仍完整生成。')
      )
    ));
    var form = el('form', { class: 'task-form', id: 'task-form', novalidate: true });
    TASKS.forEach(function (task) {
      var sel = el('select', { id: 'task-' + task.key, name: task.key, dataset: { taskKey: task.key } });
      sel.append(el('option', { value: '' }, '关闭（规则版）'));
      var current = s.assignments[task.key];
      s.connections.forEach(function (c) {
        var opt = el('option', { value: c.id }, c.name + ' · ' + c.modelId + (c.enabled ? '' : '（已停用）'));
        if (!c.enabled) opt.disabled = true;
        sel.append(opt);
      });
      if (current && !s.connections.some(function (c) { return c.id === current; })) {
        sel.append(el('option', { value: current }, '未知连接（' + current + '）'));
      }
      sel.value = current || '';
      sel.addEventListener('change', refreshTaskIndicators);
      form.append(el('div', { class: 'task-row' },
        el('div', null, el('label', { class: 'task-name', for: 'task-' + task.key }, task.label), el('p', { class: 'task-desc' }, task.desc)),
        el('div', { class: 'task-control' }, sel, el('p', { class: 'task-state', dataset: { taskState: task.key } }))
      ));
    });
    var err = el('p', { class: 'form-alert task-assign-error', id: 'task-error', role: 'alert', hidden: true });
    var foot = el('div', { class: 'task-form-foot' },
      el('p', { class: 'hint', id: 'task-hint' }, '修改后点击“保存任务分配”生效；保存不会自动重新生成日报。'),
      el('button', { type: 'submit', class: 'btn btn-primary btn-sm', id: 'task-save' }, '保存任务分配')
    );
    form.append(err, foot);
    form.addEventListener('submit', function (e) { e.preventDefault(); saveTaskAssignments(form); });
    panel.append(form);
    panel.append(el('div', { class: 'policy-strip' },
      el('p', { class: 'policy-line' }, icon('shield'), el('span', null, el('strong', null, '默认禁止自动转用收费模型。'), ' 远程调用须由管理员显式启用；先设预算与数据范围，价格未知且无法限制费用时保持禁用。')),
      el('p', { class: 'policy-line' }, icon('shield'), el('span', null, el('strong', null, '只发送必要内容。'), ' 默认只外发公开标题与必要摘要；阅读记录、偏好和密钥不会发送给模型，缓存按内容、任务、模型与提示词版本区分。')),
      el('p', { class: 'policy-line' }, icon('shield'), el('span', null, el('strong', null, '模型失败不阻塞出报。'), ' 超时、离线、无效输出或预算耗尽时，对应环节退回规则结果，不重复通知。Mac 离线时任务按截止时间放弃等待。'))
    ));
    return panel;
  }

  function refreshTaskIndicators() {
    if (!state.settings) return;
    var form = document.getElementById('task-form');
    if (!form) return;
    var dirty = false;
    TASKS.forEach(function (task) {
      var sel = document.getElementById('task-' + task.key);
      var stateEl = form.querySelector('[data-task-state="' + task.key + '"]');
      if (!sel || !stateEl) return;
      var val = sel.value || null;
      if (val !== state.settings.assignments[task.key]) dirty = true;
      var conn = val ? findConn(val) : null;
      var warn = '';
      if (val && (!conn || !conn.enabled)) warn = conn ? ('「' + conn.name + '」当前已停用，相关任务需要重新选择或重新启用后再保存。') : '所选连接已不存在，请改选或关闭该任务。';
      else if (val && conn && conn.capabilities && conn.capabilities.chat === false) warn = '该连接声明不支持对话，不能用于此任务。';
      stateEl.className = 'task-state' + (warn ? ' warn' : '');
      stateEl.textContent = warn;
    });
    var hint = document.getElementById('task-hint');
    if (hint) hint.textContent = dirty ? '有未保存的修改。保存后才会生效，并需重新生成日报。' : '修改后点击“保存任务分配”生效；保存不会自动重新生成日报。';
  }

  async function saveTaskAssignments(form) {
    var err = document.getElementById('task-error');
    if (err) { err.hidden = true; err.textContent = ''; }
    var values = {};
    var problems = [];
    TASKS.forEach(function (task) {
      var sel = document.getElementById('task-' + task.key);
      var val = sel && sel.value ? sel.value : null;
      values[task.key] = val;
      if (val) {
        var conn = findConn(val);
        if (!conn) problems.push(task.label + '：所选连接不存在。');
        else if (!conn.enabled) problems.push(task.label + '：连接「' + conn.name + '」已停用，请改选或重新启用。');
        else if (conn.capabilities && conn.capabilities.chat === false) problems.push(task.label + '：连接「' + conn.name + '」声明不支持对话。');
      }
    });
    if (problems.length) {
      if (err) { err.textContent = problems[0]; err.hidden = false; }
      refreshTaskIndicators();
      return;
    }
    var btn = document.getElementById('task-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      var res = await apiFetch('/api/assignments', { method: 'PUT', token: state.token, body: values });
      if (res && res.assignments) state.settings.assignments = { filter: res.assignments.filter || null, summary: res.assignments.summary || null, translate: res.assignments.translate || null };
      else state.settings.assignments = values;
      refreshSettings();
      showToast('任务分配已保存；重新生成日报后生效。', 3400);
    } catch (error) {
      if (error.status === 401) { handle401(); return; }
      if (err) { err.textContent = error.message || '任务分配保存失败'; err.hidden = false; }
      if (btn) { btn.disabled = false; btn.textContent = '保存任务分配'; }
      refreshTaskIndicators();
    }
  }

  function renderSettings() {
    var s = state.settings;
    if (!s) return;
    document.title = '模型设置 · 个人 AI 应用日报';
    var page = el('div', { class: 'page settings-page' });
    var enabled = s.connections.filter(function (c) { return c.enabled; }).length;
    var passed = s.connections.filter(function (c) { return c.status === 'passed'; }).length;
    var assignedCount = TASKS.filter(function (t) { return Boolean(s.assignments[t.key]); }).length;
    var logout = el('button', { type: 'button', class: 'btn btn-ghost btn-sm', dataset: { action: 'logout' } }, '退出管理');
    page.append(el('div', { class: 'settings-top' },
      el('header', { class: 'page-head' },
        el('p', { class: 'eyebrow' }, 'Models & Guardrails'),
        el('h1', { tabindex: '-1' }, '模型设置'),
        el('p', { class: 'page-dek' }, '日报运行位置与模型服务分别配置。为每个任务选择模型或关闭；关闭任何模型，规则版仍能完整出报。')
      ),
      logout
    ));
    page.append(el('div', { class: 'settings-summary' },
      el('span', { class: 'summary-chip' }, '连接 ', el('b', null, String(s.connections.length))),
      el('span', { class: 'summary-chip' }, '已启用 ', el('b', null, String(enabled))),
      el('span', { class: 'summary-chip' }, '测试通过 ', el('b', null, String(passed))),
      el('span', { class: 'summary-chip' }, '已分配任务 ', el('b', null, String(assignedCount) + ' / ' + TASKS.length)),
      el('span', { class: 'summary-chip' }, '服务日期 ', el('b', null, s.day))
    ));

    var guard = el('section', { class: 'panel-card', 'aria-labelledby': 'guard-title' });
    guard.append(el('div', { class: 'panel-card-head' }, el('div', null,
      el('h2', { id: 'guard-title' }, '四条不可绕过的护栏'),
      el('p', null, '这些规则由界面与服务端共同执行；即使某个模型失败，日报也会退回规则版并继续可用。')
    )));
    guard.append(el('div', { class: 'guardrails' },
      el('div', { class: 'guardrail' }, icon('shield'), el('h3', null, '默认关闭模型'), el('p', null, '不配置任何连接也能生成精选与完整汇总。新增连接默认不启用。')),
      el('div', { class: 'guardrail' }, icon('shield'), el('h3', null, '不自动转用付费模型'), el('p', null, '远程调用必须显式允许，并先设置每日预算、已知单价与数据范围；否则保持禁用。')),
      el('div', { class: 'guardrail' }, icon('shield'), el('h3', null, '只外发最小内容'), el('p', null, '默认只发送公开标题与必要摘要；阅读记录、个人偏好与密钥永不外发。')),
      el('div', { class: 'guardrail' }, icon('shield'), el('h3', null, '连接管理必须鉴权'), el('p', null, '管理接口要求管理口令；服务端限制目标地址与重定向，不让订阅内容指定模型地址。'))
    ));
    page.append(el('div', { class: 'settings-grid' }, guard, buildTaskPanel(s)));

    var connSection = el('section', { class: 'panel-card', 'aria-labelledby': 'conn-section-title' });
    connSection.append(el('div', { class: 'conn-toolbar' },
      el('div', null,
        el('h2', { id: 'conn-section-title' }, '模型连接'),
        el('p', null, '可添加多个连接，也可为同一服务添加多个模型。连接保存的是名称、协议、地址、密钥引用与限制，不保存密钥本身。')
      ),
      el('button', { type: 'button', class: 'btn btn-primary btn-sm', dataset: { action: 'new-conn' } }, icon('plus'), '新增连接')
    ));
    if (!s.connections.length) {
      var empty = el('div', { class: 'settings-empty' },
        el('p', null, '还没有模型连接。可以先用「新增连接」配置本机 MLX-Serve 或兼容服务；不配置也能正常阅读规则版日报。'),
        el('button', { type: 'button', class: 'btn btn-secondary btn-sm', dataset: { action: 'new-conn' } }, icon('plus'), '新增第一个连接')
      );
      connSection.append(empty);
    } else {
      var list = el('div', { class: 'conn-list' });
      s.connections.forEach(function (c, i) { list.append(buildConnCard(c, i, s)); });
      connSection.append(list);
    }
    page.append(el('div', { class: 'settings-grid' }, connSection));
    setMain(page);
    $('#main').setAttribute('aria-busy', 'false');
    refreshTaskIndicators();
  }

  function refreshSettings(opts) {
    opts = opts || {};
    if (state.route.name !== 'settings' || !state.settings || !state.token) return;
    var y = opts.scrollY !== undefined ? opts.scrollY : window.scrollY;
    renderSettings();
    var focus = opts.focus || null;
    requestAnimationFrame(function () {
      try { window.scrollTo(0, y); } catch (e) {}
      if (focus) {
        var btn = $$('[data-action]').filter(function (b) { return b.dataset.action === focus.action && b.dataset.id === focus.id; })[0];
        if (btn) btn.focus({ preventScroll: true });
      }
    });
  }

  /* --------------------------- Connection actions --------------------------- */

  async function patchConnection(id, body) {
    return apiFetch('/api/models/' + encodeURIComponent(id), { method: 'PATCH', token: state.token, body: body, timeout: 20000 });
  }

  async function toggleConnection(id) {
    var c = findConn(id);
    if (!c || state.busy['toggle:' + id]) return;
    if (!c.enabled) {
      if (c.status === 'failed') showToast('上次测试未通过；可以编辑后再启用，或先测试确认。', 3600);
      if (isRemoteConn(c)) {
        var miss = missingRemoteRequirements(c);
        if (miss.length) {
          showToast('启用前还需：' + miss.join('；'), 5600);
          openConnDialog(c);
          return;
        }
      }
    }
    var affected = tasksForConn(id).map(function (t) { return t.label; });
    var body = { enabled: !c.enabled };
    var unassign = false;
    if (c.enabled && affected.length) {
      var ok = await confirmDialog({
        eyebrow: '停用连接', title: '停用「' + c.name + '」？',
        paragraphs: ['下面这些任务正在使用此连接。停用后它们会退回规则版或来源摘要，直到你重新分配：'],
        list: affected, confirmLabel: '停用并退回规则版', danger: true
      });
      if (!ok) return;
      body.unassignTasks = true; unassign = true;
    }
    state.busy['toggle:' + id] = true;
    refreshSettings({ focus: { action: 'toggle-conn', id: id } });
    try {
      var res;
      try { res = await patchConnection(id, body); }
      catch (error) {
        if (error.status === 409 && error.data && error.data.error === 'connection_in_use' && !body.unassignTasks) {
          var list = arr(error.data.affectedTasks).map(function (k) { var t = TASKS.filter(function (x) { return x.key === k; })[0]; return t ? t.label : k; });
          var ok2 = await confirmDialog({
            eyebrow: '停用连接', title: '停用「' + c.name + '」？',
            paragraphs: ['服务端提示这些任务仍在使用此连接。停用后会解除分配并退回规则版：'], list: list,
            confirmLabel: '停用并退回规则版', danger: true
          });
          if (!ok2) return;
          unassign = true;
          res = await patchConnection(id, { enabled: false, unassignTasks: true });
        } else throw error;
      }
      var saved = res && res.connection ? normalizeConn(res.connection) : null;
      var idx = state.settings.connections.findIndex(function (x) { return x.id === id; });
      if (idx !== -1) {
        if (saved) state.settings.connections[idx] = Object.assign({}, state.settings.connections[idx], saved);
        else state.settings.connections[idx].enabled = body.enabled;
      }
      if (res && res.assignments) state.settings.assignments = { filter: res.assignments.filter || null, summary: res.assignments.summary || null, translate: res.assignments.translate || null };
      else if (unassign) {
        TASKS.forEach(function (t) { if (state.settings.assignments[t.key] === id) state.settings.assignments[t.key] = null; });
      }
      delete state.lastTests[id];
      showToast(body.enabled ? ('已启用「' + c.name + '」') : ('已停用「' + c.name + '」' + (unassign ? '，相关任务已退回规则版' : '')), 3200);
      // Quietly refresh authoritative state when possible.
      loadModelsFromServer().then(function () {
        if (state.route.name === 'settings') refreshSettings({ scrollY: window.scrollY });
      }).catch(function () {});
    } catch (error) {
      if (error.status === 401) { handle401(); return; }
      showToast(error.message || '连接状态更新失败', 4600);
    } finally {
      delete state.busy['toggle:' + id];
      refreshSettings({ scrollY: window.scrollY, focus: { action: 'toggle-conn', id: id } });
    }
  }

  async function deleteConnection(id) {
    var c = findConn(id);
    if (!c || state.busy['delete:' + id]) return;
    var assigned = tasksForConn(id);
    var paragraphs = assigned.length
      ? ['这些任务正在使用此连接。删除后会解除分配并退回规则版或来源摘要：']
      : ['删除后连接配置与密钥引用会从服务端移除，无法恢复；已经生成的日报不会改变。'];
    var ok = await confirmDialog({
      eyebrow: '删除连接', title: '删除「' + c.name + '」？',
      paragraphs: paragraphs, list: assigned.map(function (t) { return t.label; }),
      confirmLabel: assigned.length ? '删除并解除任务分配' : '确认删除', danger: true
    });
    if (!ok) return;
    state.busy['delete:' + id] = true;
    try {
      var url = '/api/models/' + encodeURIComponent(id) + (assigned.length ? '?unassignTasks=true' : '');
      await apiFetch(url, { method: 'DELETE', token: state.token });
      state.settings.connections = state.settings.connections.filter(function (x) { return x.id !== id; });
      if (assigned.length) TASKS.forEach(function (t) { if (state.settings.assignments[t.key] === id) state.settings.assignments[t.key] = null; });
      delete state.lastTests[id];
      showToast('已删除连接「' + c.name + '」');
      loadModelsFromServer().then(function () { if (state.route.name === 'settings') refreshSettings({ scrollY: window.scrollY }); }).catch(function () {});
    } catch (error) {
      if (error.status === 401) { handle401(); return; }
      showToast(error.message || '删除失败', 4600);
    } finally {
      delete state.busy['delete:' + id];
      refreshSettings({ scrollY: window.scrollY });
    }
  }

  function applyTestToConn(conn, result) {
    if (!conn || !result) return;
    if (result.capabilities && typeof result.capabilities === 'object') {
      conn.capabilities.chat = Boolean(result.capabilities.chat);
      conn.capabilities.json = Boolean(result.capabilities.json);
      if (typeof result.capabilities.embeddings === 'boolean') conn.capabilities.embeddings = result.capabilities.embeddings;
      if (typeof result.capabilities.rerank === 'boolean') conn.capabilities.rerank = result.capabilities.rerank;
    }
    conn.status = result.ok === true ? 'passed' : 'failed';
    conn.lastTestAt = result.at || new Date().toISOString();
    conn.lastTest = result;
  }

  async function runConnTest(id, opts) {
    opts = opts || {};
    var conn = findConn(id);
    if (!conn) return;
    var fromDialog = Boolean(opts.fromDialog);
    if (state.busy['test:' + id]) return;
    state.busy['test:' + id] = true;
    if (fromDialog) {
      setConnDialogBusy('test');
    } else {
      refreshSettings({ scrollY: window.scrollY, focus: { action: 'test-conn', id: id } });
    }
    var result = null;
    try {
      result = await apiFetch('/api/models/' + encodeURIComponent(id) + '/test', {
        method: 'POST', token: state.token, body: {}, timeout: Math.max(60000, (conn.timeoutMs || 30000) * 2 + 8000)
      });
    } catch (error) {
      if (error.status === 401) {
        delete state.busy['test:' + id];
        if (fromDialog) { setConnDialogBusy(null); }
        handle401();
        return;
      }
      result = { ok: false, at: new Date().toISOString(), checks: [{ id: 'chat', ok: false, error: error.message || '测试请求失败' }], error: error.message || '测试请求失败' };
    }
    delete state.busy['test:' + id];
    state.lastTests[id] = result;
    applyTestToConn(conn, result);
    if (connEditing && connEditing.id === id) applyTestToConn(connEditing, result);
    var checks = arr(result.checks);
    var chatOk = checks.filter(function (x) { return x.id === 'chat'; })[0];
    var jsonOk = checks.filter(function (x) { return x.id === 'json'; })[0];
    if (result.ok === true) {
      if (jsonOk && jsonOk.ok === true) showToast('测试通过：短文本对话与结构化 JSON 输出均通过。', 3600);
      else showToast('短文本对话通过；结构化 JSON 输出未通过，已标记不支持 JSON。', 4200);
    } else if (chatOk && chatOk.ok === false) {
      showToast('短文本对话测试未通过，请查看详情。', 4200);
    } else {
      showToast('连接测试未通过，请查看详情。', 4200);
    }
    if (fromDialog) {
      var box = $('#conn-test-result');
      if (box) {
        box.hidden = false;
        box.replaceChildren(renderTestResultBlock(result));
        if (box.scrollIntoView) box.scrollIntoView({ block: 'nearest' });
      }
      setConnDialogBusy(null);
    }
    if (state.route.name === 'settings' && state.settings) refreshSettings({ scrollY: window.scrollY, focus: { action: 'test-conn', id: id } });
  }

  /* --------------------------- Connection dialog --------------------------- */

  var connEditing = null;
  var connDiscovered = [];
  var discoveredSeq = 0;

  function connField(id) { return document.getElementById(id); }

  function clearConnFieldErrors() {
    var form = $('#conn-form');
    $$('[aria-invalid]', form).forEach(function (n) { n.removeAttribute('aria-invalid'); });
    $$('.field-error', form).forEach(function (n) { n.hidden = true; n.textContent = ''; });
    var box = $('#conn-error'); box.hidden = true; box.textContent = '';
  }
  function setConnFieldError(id, msg) {
    var input = document.getElementById(id);
    if (input) input.setAttribute('aria-invalid', 'true');
    var err = document.getElementById(id + '-error');
    if (err) { err.textContent = msg; err.hidden = false; }
  }
  function clearConnFieldError(id) {
    var input = document.getElementById(id);
    if (input) input.removeAttribute('aria-invalid');
    var err = document.getElementById(id + '-error');
    if (err) { err.hidden = true; err.textContent = ''; }
  }
  function showConnError(message) {
    var box = $('#conn-error'); box.textContent = message; box.hidden = false;
  }

  function resetDiscoverUi() {
    connDiscovered = [];
    var panel = $('#conn-discover-panel'); panel.hidden = true;
    var status = $('#conn-discover-status'); status.textContent = ''; status.className = 'discover-status';
    var wrap = $('#conn-discovered-wrap'); wrap.hidden = true;
    var select = $('#conn-discovered-select');
    select.replaceChildren(el('option', { value: '' }, '请选择模型…'));
    var dl = $('#conn-model-options'); dl.replaceChildren();
    var btn = $('#conn-discover-btn'); btn.disabled = false;
    var label = btn.querySelector('span'); if (label) label.textContent = '刷新模型列表';
  }

  function isRemoteDraft() {
    if ($('#conn-protocol').value === 'workers-ai') return true;
    var raw = $('#conn-base-url').value.trim();
    try { return !isLoopbackHost(new URL(raw).hostname); } catch (e) { return true; }
  }

  function updateRemoteHint() {
    var remote = isRemoteDraft();
    var box = $('#conn-remote-box'); box.classList.toggle('is-remote', remote);
    var note = $('#conn-remote-note');
    if (remote) note.textContent = '当前为远程调用：启用前必须先勾选“允许此连接向远程服务外发数据”，并设置大于 0 的每日预算、已知单价与至少一项允许外发的数据范围。地址还必须在服务端 MODEL_ORIGINS 允许列表内，重定向会被拒绝。';
    else note.textContent = '当前地址在本机回环，调用不会离开这台机器。若选择由 Mac 领取任务，Mac 会在自己的 http://127.0.0.1:11234/v1 访问 MLX，无需公开端口。';
  }

  function updateProtocolUi() {
    var protocol = $('#conn-protocol').value;
    var openai = protocol === 'openai-chat';
    $('#field-base-url').hidden = !openai;
    $('#field-binding').hidden = openai;
    var runner = $('#conn-runner');
    var macOpt = runner.querySelector('option[value="mac"]');
    if (macOpt) macOpt.disabled = !openai;
    if (!openai) runner.value = 'direct';
    $('#conn-runner-hint').textContent = openai
      ? '直接调用：服务器、Worker 或本机进程在自己的运行环境里访问服务地址。选择 Mac 领取任务时，由 Mac 通过出站 HTTPS 认证领取限时任务并访问本机 MLX；Mac 离线时等待在截止时间停止，不阻塞出报。'
      : 'Workers AI 原生绑定由 Worker 直接调用，属于远程推理，不支持由 Mac 领取任务。';
  }

  function connRunnerIsMac() {
    return $('#conn-protocol').value === 'openai-chat' && $('#conn-runner').value === 'mac';
  }

  function setConnDialogBusy(mode) {
    var save = $('#conn-save'); var saveTest = $('#conn-save-test');
    if (!save || !saveTest) return;
    if (mode === 'save') {
      save.disabled = true; save.textContent = '保存中…'; saveTest.disabled = true;
      save.setAttribute('aria-busy', 'true');
    } else if (mode === 'test') {
      save.disabled = true; saveTest.disabled = true; saveTest.textContent = '测试中…';
      saveTest.setAttribute('aria-busy', 'true');
    } else {
      save.disabled = false; save.removeAttribute('aria-busy');
      save.textContent = connEditing && connEditing.id ? '保存修改' : '保存连接';
      saveTest.disabled = false; saveTest.removeAttribute('aria-busy');
      saveTest.textContent = connRunnerIsMac() ? '保存（由 Mac 端验证）' : '保存并测试';
    }
  }

  function openConnDialog(existing) {
    clearConnFieldErrors();
    resetDiscoverUi();
    var res = $('#conn-test-result'); res.hidden = true; res.replaceChildren();
    connEditing = existing ? normalizeConn(JSON.parse(JSON.stringify(existing))) : null;
    var c = connEditing || {
      name: '', protocol: 'openai-chat', runner: 'direct', baseUrl: '', binding: '', secretRef: '', modelId: '',
      enabled: false, allowRemote: false, capabilities: { chat: true, json: false, embeddings: false, rerank: false },
      timeoutMs: 30000, concurrency: 2, dailyBudget: null, pricePer1kTokens: null, dataScope: ['title', 'summary']
    };
    $('#conn-name').value = c.name;
    $('#conn-protocol').value = c.protocol;
    $('#conn-runner').value = c.runner;
    $('#conn-base-url').value = c.baseUrl;
    $('#conn-binding').value = c.binding;
    $('#conn-secret-ref').value = c.secretRef;
    $('#conn-model-id').value = c.modelId;
    $('#conn-cap-chat').checked = Boolean(c.capabilities.chat);
    $('#conn-cap-json').checked = Boolean(c.capabilities.json);
    $('#conn-cap-embeddings').checked = Boolean(c.capabilities.embeddings);
    $('#conn-cap-rerank').checked = Boolean(c.capabilities.rerank);
    $('#conn-timeout').value = Math.round((c.timeoutMs || 30000) / 1000);
    $('#conn-concurrency').value = c.concurrency || 2;
    $('#conn-budget').value = c.dailyBudget === null ? '' : c.dailyBudget;
    $('#conn-price').value = c.pricePer1kTokens === null ? '' : c.pricePer1kTokens;
    $('#conn-scope-title').checked = c.dataScope.indexOf('title') !== -1;
    $('#conn-scope-summary').checked = c.dataScope.indexOf('summary') !== -1;
    $('#conn-allow-remote').checked = Boolean(c.allowRemote);
    $('#conn-enabled').checked = connEditing ? Boolean(c.enabled) : false;
    $('#conn-dialog-eyebrow').textContent = connEditing ? '编辑模型连接' : '模型连接';
    $('#conn-dialog-title').textContent = connEditing ? ('编辑「' + c.name + '」') : '新增模型连接';
    updateProtocolUi();
    updateRemoteHint();
    setConnDialogBusy(null);
    var dlg = $('#conn-dialog');
    if (!dlg.open) dlg.showModal();
    $('#conn-name').focus();
  }

  function collectConnDraft() {
    var protocol = $('#conn-protocol').value === 'workers-ai' ? 'workers-ai' : 'openai-chat';
    var timeoutRaw = $('#conn-timeout').value.trim();
    var concurrencyRaw = $('#conn-concurrency').value.trim();
    var budgetRaw = $('#conn-budget').value.trim();
    var priceRaw = $('#conn-price').value.trim();
    return {
      name: $('#conn-name').value.trim(),
      protocol: protocol,
      runner: protocol === 'workers-ai' ? 'direct' : ($('#conn-runner').value === 'mac' ? 'mac' : 'direct'),
      baseUrl: protocol === 'openai-chat' ? $('#conn-base-url').value.trim() : '',
      binding: protocol === 'workers-ai' ? $('#conn-binding').value.trim() : '',
      secretRef: $('#conn-secret-ref').value.trim(),
      modelId: $('#conn-model-id').value.trim(),
      capabilities: {
        chat: $('#conn-cap-chat').checked,
        json: $('#conn-cap-json').checked,
        embeddings: $('#conn-cap-embeddings').checked,
        rerank: $('#conn-cap-rerank').checked
      },
      timeoutMs: timeoutRaw === '' ? NaN : Math.round(Number(timeoutRaw) * 1000),
      concurrency: concurrencyRaw === '' ? NaN : Number(concurrencyRaw),
      dailyBudget: budgetRaw === '' ? null : Number(budgetRaw),
      pricePer1kTokens: priceRaw === '' ? null : Number(priceRaw),
      dataScope: [$('#conn-scope-title').checked ? 'title' : null, $('#conn-scope-summary').checked ? 'summary' : null].filter(Boolean),
      allowRemote: $('#conn-allow-remote').checked,
      enabled: $('#conn-enabled').checked
    };
  }

  function validateConnDraft() {
    clearConnFieldErrors();
    var v = collectConnDraft();
    var errors = [];
    var firstInput = null;
    function fail(id, msg) {
      errors.push(msg);
      setConnFieldError(id, msg);
      if (!firstInput) firstInput = document.getElementById(id) || document.querySelector('[data-field-target="' + id + '"]');
    }
    if (!v.name) fail('conn-name', '请填写连接名称，便于在任务分配中辨认。');
    if (v.secretRef && !SECRET_REF_RE.test(v.secretRef)) fail('conn-secret-ref', '密钥引用必须是环境变量名，并以 MODEL_KEY_ 开头（例如 MODEL_KEY_MLX）；不要填写密钥本身。');
    if (!v.modelId) fail('conn-model-id', '请手动输入模型 ID，或从服务返回的列表中选择一个。');
    var parsed = null;
    if (v.protocol === 'openai-chat') {
      if (!v.baseUrl) fail('conn-base-url', '请填写服务地址，例如 http://127.0.0.1:11234/v1。');
      else {
        try {
          parsed = new URL(v.baseUrl);
          if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') fail('conn-base-url', '服务地址必须以 http:// 或 https:// 开头。');
          else if (parsed.username || parsed.password) fail('conn-base-url', '服务地址中不能包含账号或密码；密钥请使用密钥引用。');
          else if (!parsed.hostname) fail('conn-base-url', '服务地址缺少主机名。');
        } catch (e) { fail('conn-base-url', '服务地址不是有效的 URL。'); }
      }
    } else {
      if (!v.binding) fail('conn-binding', '请填写 Workers AI 的绑定变量名，例如 AI。');
      else if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(v.binding)) fail('conn-binding', '绑定名只能包含字母、数字与下划线，且不能以数字开头。');
    }
    if (!Number.isFinite(v.timeoutMs) || v.timeoutMs < 1000 || v.timeoutMs > 600000) fail('conn-timeout', '超时请填写 1 到 600 之间的秒数。');
    if (!Number.isFinite(v.concurrency) || Math.floor(v.concurrency) !== v.concurrency || v.concurrency < 1 || v.concurrency > 32) fail('conn-concurrency', '并发上限请填写 1 到 32 之间的整数。');
    if (v.dailyBudget !== null && (!Number.isFinite(v.dailyBudget) || v.dailyBudget < 0)) fail('conn-budget', '每日预算不能为负数；留空表示未设置。');
    if (v.pricePer1kTokens !== null && (!Number.isFinite(v.pricePer1kTokens) || v.pricePer1kTokens < 0)) fail('conn-price', '单价不能为负数；留空表示价格未知。');
    if (!v.dataScope.length) {
      errors.push('至少允许“公开标题”或“必要摘要”之一外发。');
      var scopeErr = $('#conn-scope-error'); scopeErr.textContent = '至少允许“公开标题”或“必要摘要”之一外发。'; scopeErr.hidden = false;
      if (!firstInput) firstInput = $('#conn-scope-title');
    }
    var remote = v.protocol === 'workers-ai' || (parsed ? !isLoopbackHost(parsed.hostname) : true);
    if (parsed && remote && parsed.protocol !== 'https:') {
      errors.push('远程服务地址必须使用 HTTPS（本机回环可用 HTTP）。');
      setConnFieldError('conn-base-url', '远程服务地址必须使用 HTTPS（本机回环可用 HTTP）。');
      if (!firstInput) firstInput = $('#conn-base-url');
    }
    if (remote && v.enabled) {
      if (!v.allowRemote) fail('conn-allow-remote', '启用远程连接前，必须明确勾选允许向远程服务外发数据。');
      if (!(typeof v.dailyBudget === 'number' && v.dailyBudget > 0)) fail('conn-budget', '启用远程连接前，必须设置大于 0 的每日预算。');
      if (v.pricePer1kTokens === null) fail('conn-price', '价格未知且无法限制费用，不能启用远程自动调用；请填写已知单价（元 / 千 tokens）。');
      if (v.dailyBudget !== null && v.dailyBudget > 0 && v.pricePer1kTokens === 0) {
        // A zero price is valid only for services that are genuinely free.
      }
    }
    if (errors.length) {
      showConnError('请修正标出的字段后再保存。' + errors[0]);
      if (firstInput && firstInput.focus) {
        firstInput.focus();
        if (firstInput.scrollIntoView) firstInput.scrollIntoView({ block: 'center' });
      }
      return { ok: false };
    }
    return { ok: true, payload: v };
  }

  function upsertConnectionLocal(conn) {
    if (!state.settings) state.settings = { connections: [], assignments: { filter: null, summary: null, translate: null }, day: todayBeijing() };
    var i = state.settings.connections.findIndex(function (x) { return x.id === conn.id; });
    if (i === -1) state.settings.connections.push(conn);
    else state.settings.connections[i] = Object.assign({}, state.settings.connections[i], conn);
  }

  async function saveConnForm(opts) {
    opts = opts || {};
    if (state.busy.connSave) return;
    var v = validateConnDraft();
    if (!v.ok) return;
    state.busy.connSave = true;
    setConnDialogBusy(opts.thenTest ? 'test' : 'save');
    try {
      var editingId = connEditing && connEditing.id;
      var res;
      if (editingId) {
        res = await apiFetch('/api/models/' + encodeURIComponent(editingId), { method: 'PUT', token: state.token, body: v.payload, timeout: 20000 });
      } else {
        res = await apiFetch('/api/models', { method: 'POST', token: state.token, body: v.payload, timeout: 20000 });
      }
      var savedRaw = res && res.connection ? res.connection : (res && res.id ? res : null);
      if (!savedRaw || !savedRaw.id) throw new ApiError('服务没有返回已保存的连接', 0, null);
      var saved = normalizeConn(Object.assign({}, v.payload, savedRaw));
      if (state.lastTests[saved.id]) { applyTestToConn(saved, state.lastTests[saved.id]); }
      connEditing = saved;
      upsertConnectionLocal(saved);
      state.busy.connSave = false;
      setConnDialogBusy(null);
      $('#conn-dialog-eyebrow').textContent = '编辑模型连接';
      $('#conn-dialog-title').textContent = '编辑「' + saved.name + '」';
      $('#conn-enabled').checked = saved.enabled;
      // Quietly refresh authoritative settings; never block the user on it.
      loadModelsFromServer().catch(function () {});
      var macRunnerSaved = saved.runner === 'mac' && saved.protocol === 'openai-chat';
      if (opts.thenTest && !macRunnerSaved) {
        if (state.route.name === 'settings' && state.settings) refreshSettings({ scrollY: window.scrollY });
        await runConnTest(saved.id, { fromDialog: true });
      } else {
        var dlg = $('#conn-dialog');
        if (dlg.open) dlg.close();
        showToast(macRunnerSaved
          ? ('已保存连接「' + saved.name + '」；Mac 领取连接请由 Mac 端验证。')
          : ('已保存连接「' + saved.name + '」' + (saved.enabled ? '并启用' : '（未启用）')), 3600);
        refreshSettings({ scrollY: window.scrollY });
      }
    } catch (error) {
      state.busy.connSave = false;
      setConnDialogBusy(null);
      if (error.status === 401) { handle401(); var d = $('#conn-dialog'); if (d.open) d.close(); return; }
      showConnError(error.message || '保存失败，请稍后再试。');
      if (error.data && error.data.field) {
        var fieldMap = { name: 'conn-name', baseUrl: 'conn-base-url', binding: 'conn-binding', secretRef: 'conn-secret-ref', modelId: 'conn-model-id', timeoutMs: 'conn-timeout', concurrency: 'conn-concurrency', dailyBudget: 'conn-budget', pricePer1kTokens: 'conn-price', allowRemote: 'conn-allow-remote' };
        var mapped = fieldMap[error.data.field];
        if (mapped) { setConnFieldError(mapped, error.message || '该字段无效'); var target = document.getElementById(mapped); if (target) { target.focus(); if (target.scrollIntoView) target.scrollIntoView({ block: 'center' }); } }
      }
    }
  }

  async function discoverModels() {
    clearConnFieldError('conn-base-url'); clearConnFieldError('conn-binding'); clearConnFieldError('conn-secret-ref'); clearConnFieldError('conn-model-id'); clearConnFieldError('conn-budget');
    var protocol = $('#conn-protocol').value === 'workers-ai' ? 'workers-ai' : 'openai-chat';
    var baseUrl = $('#conn-base-url').value.trim();
    var binding = $('#conn-binding').value.trim();
    var secretRef = $('#conn-secret-ref').value.trim();
    if (secretRef && !SECRET_REF_RE.test(secretRef)) { setConnFieldError('conn-secret-ref', '密钥引用必须以 MODEL_KEY_ 开头，例如 MODEL_KEY_MLX。'); $('#conn-secret-ref').focus(); return; }
    if (protocol === 'openai-chat') {
      if (!safeUrl(baseUrl)) { setConnFieldError('conn-base-url', '请先填写有效的 http(s) 服务地址，再刷新模型列表。'); $('#conn-base-url').focus(); return; }
    } else if (!binding) { setConnFieldError('conn-binding', '请先填写 Workers AI 的绑定名。'); $('#conn-binding').focus(); return; }
    var timeoutSec = Number($('#conn-timeout').value);
    if (!Number.isFinite(timeoutSec) || timeoutSec < 1) timeoutSec = 30;
    var seq = ++discoveredSeq;
    var btn = $('#conn-discover-btn'); btn.disabled = true;
    var lbl = btn.querySelector('span'); if (lbl) lbl.textContent = '读取中…';
    var panel = $('#conn-discover-panel'); panel.hidden = false;
    var status = $('#conn-discover-status'); status.className = 'discover-status'; status.textContent = '正在由服务端读取模型列表…';
    var wrap = $('#conn-discovered-wrap'); wrap.hidden = true;
    var select = $('#conn-discovered-select'); select.replaceChildren(el('option', { value: '' }, '请选择模型…'));
    var dl = $('#conn-model-options'); dl.replaceChildren();
    connDiscovered = [];
    try {
      var payload = { protocol: protocol, baseUrl: protocol === 'openai-chat' ? baseUrl : '', binding: protocol === 'workers-ai' ? binding : '', secretRef: secretRef, timeoutMs: Math.round(timeoutSec * 1000) };
      var res = await apiFetch('/api/models/discover', { method: 'POST', token: state.token, body: payload, timeout: 45000 });
      if (seq !== discoveredSeq) return;
      if (res && res.manualOnly) {
        status.className = 'discover-status';
        status.textContent = '这个绑定不提供可选的模型列表，请直接在上方手动输入模型 ID。';
        return;
      }
      var models = arr(res && res.models).map(function (m) {
        if (typeof m === 'string') return { id: m, kind: 'unknown' };
        if (m && typeof m === 'object' && m.id) return { id: String(m.id), kind: str(m.kind) || 'unknown' };
        return null;
      }).filter(Boolean);
      if (!models.length) {
        status.className = 'discover-status';
        status.textContent = '服务没有返回模型；请手动输入模型 ID。列表为空不会阻止保存。';
        return;
      }
      var usable = 0;
      models.forEach(function (m) {
        var nonText = ['image', 'embedding', 'embeddings', 'rerank', 'audio', 'tts', 'moderation', 'video'].indexOf(m.kind) !== -1;
        var opt = el('option', { value: m.id }, m.id + (nonText ? ' · 不可用于文字任务（' + m.kind + '）' : ''));
        if (nonText) opt.disabled = true;
        else { usable++; connDiscovered.push(m.id); dl.append(el('option', { value: m.id })); }
        select.append(opt);
      });
      status.className = 'discover-status is-ok';
      status.textContent = '发现 ' + models.length + ' 个模型，其中 ' + usable + ' 个可用于文字任务。没有自动选择任何一项；请手动输入，或从下方列表里选择。';
      if (usable > 0) wrap.hidden = false;
    } catch (error) {
      if (seq !== discoveredSeq) return;
      if (error.status === 401) { handle401(); var d = $('#conn-dialog'); if (d.open) d.close(); return; }
      status.className = 'discover-status is-error';
      status.textContent = error.message || '读取模型列表失败，请检查服务地址与密钥引用；仍可手动输入模型 ID。';
    } finally {
      if (seq === discoveredSeq) {
        btn.disabled = false;
        if (lbl) lbl.textContent = '刷新模型列表';
      }
    }
  }

  /* ------------------------------------------------------------------ *
   * Re-run generation
   * ------------------------------------------------------------------ */

  async function rerunDigest() {
    if (state.offline) return;
    if (!(await ensureAuth())) return;
    var day = state.digest && DAY_RE.test(state.digest.day) ? state.digest.day : todayBeijing();
    var ok = await confirmDialog({
      eyebrow: '重新生成', title: '重新生成 ' + day + ' 的日报？',
      paragraphs: [
        '服务端会按当前偏好、信誉证据与已启用的模型，重新拉取已接入来源并排序。这一步可能需要一些时间。',
        '停用的模型不会被调用；远程模型必须已显式启用、允许外发并设置好预算。没有可用内容时不会用旧闻凑数。'
      ],
      confirmLabel: '重新生成', danger: false
    });
    if (!ok) return;
    showToast('正在重新生成日报，请稍候…', 30000);
    try {
      await apiFetch('/api/run', { method: 'POST', token: state.token, body: { day: day }, timeout: 240000 });
      await loadDigestRoute(state.route.day);
      showToast('日报已重新生成。', 3200);
    } catch (error) {
      if (error.status === 401) { handle401(); return; }
      showToast('重新生成失败：' + (error.message || '服务暂时不可用'), 5600);
    }
  }

  /* ------------------------------------------------------------------ *
   * Confirm dialog
   * ------------------------------------------------------------------ */

  var confirmResolve = null;
  function confirmDialog(opts) {
    return new Promise(function (resolve) {
      confirmResolve = resolve;
      $('#confirm-eyebrow').textContent = opts.eyebrow || '请确认';
      $('#confirm-title').textContent = opts.title || '确认操作';
      var body = $('#confirm-body');
      body.replaceChildren();
      arr(opts.paragraphs).forEach(function (t) { body.append(el('p', null, t)); });
      if (arr(opts.list).length) {
        var ul = el('ul');
        opts.list.forEach(function (t) { ul.append(el('li', null, t)); });
        body.append(ul);
      }
      var okBtn = $('#confirm-ok');
      okBtn.textContent = opts.confirmLabel || '确认';
      okBtn.className = 'btn ' + (opts.danger ? 'btn-danger' : 'btn-primary');
      $('#confirm-cancel').textContent = opts.cancelLabel || '取消';
      var dlg = $('#confirm-dialog');
      dlg.returnValue = '';
      dlg.showModal();
      $('#confirm-cancel').focus();
    });
  }

  /* ------------------------------------------------------------------ *
   * Event wiring
   * ------------------------------------------------------------------ */

  function handleStaticClose(elTarget) {
    var closer = elTarget.closest ? elTarget.closest('[data-close-dialog]') : null;
    if (!closer) return false;
    var dlg = closer.closest('dialog');
    if (dlg) dlg.close();
    return true;
  }

  async function onDocumentClick(e) {
    if (handleStaticClose(e.target)) return;
    var t = e.target.closest ? e.target.closest('[data-action]') : null;
    if (!t) return;
    if (t.disabled) return;
    var action = t.dataset.action;
    var id = t.dataset.id || '';
    switch (action) {
      case 'toggle-theme': toggleTheme(); break;
      case 'open-profile': openProfileDialog(); break;
      case 'open-author': openAuthorDialog(t.dataset.authorId || ''); break;
      case 'feedback': handleFeedbackClick(t.dataset.articleId || '', t.dataset.verdict || ''); break;
      case 'clear-filters': clearFilters(); break;
      case 'view-all': setView('all', { focus: true }); break;
      case 'goto-day': navigateToDay(t.dataset.day || ''); break;
      case 'goto-latest': if (state.digest && state.digest.days.length) navigateToDay(state.digest.days[0]); break;
      case 'rerun': rerunDigest(); break;
      case 'retry-digest': loadDigestRoute(state.route.day); break;
      case 'copy-author': onCopyAuthor(t.dataset.copy || ''); break;
      case 'add-author-id': addOfflineDirectAuthor(); break;
      case 'evidence-save': saveEvidence(); break;
      case 'evidence-cancel': resetEvidenceForm(); break;
      case 'evidence-edit': loadEvidenceForEdit(Number(t.dataset.index)); break;
      case 'logout': clearToken(); state.settingsError = null; renderSettingsRoute(); showToast('已退出管理，本标签页的口令已清除。'); break;
      case 'retry-settings': state.settings = null; state.settingsError = null; renderSettingsRoute(); break;
      case 'new-conn': if (state.token) openConnDialog(null); break;
      case 'edit-conn': if (state.token) openConnDialog(findConn(id)); break;
      case 'test-conn': if (state.token) runConnTest(id, { fromDialog: false }); break;
      case 'toggle-conn': if (state.token) toggleConnection(id); break;
      case 'delete-conn': if (state.token) deleteConnection(id); break;
      case 'fill-mlx':
        $('#conn-protocol').value = 'openai-chat';
        $('#conn-base-url').value = MLX_BASE_URL;
        clearConnFieldError('conn-base-url');
        updateProtocolUi(); updateRemoteHint();
        break;
      case 'discover-models': discoverModels(); break;
      case 'conn-save-test': saveConnForm({ thenTest: true }); break;
      default: break;
    }
  }

  function onTabClick(e) {
    var tab = e.target.closest ? e.target.closest('.reading-tab') : null;
    if (!tab || !tab.dataset.view) return;
    if (state.view === tab.dataset.view) return;
    setView(tab.dataset.view, { focus: false });
  }

  function bindStaticEvents() {
    // Auth dialog
    var authForm = $('#auth-form');
    authForm.addEventListener('submit', handleAuthSubmit);
    $('#auth-reveal').addEventListener('click', function () {
      var btn = $('#auth-reveal'); var input = $('#auth-token');
      setReveal(btn, input, btn.getAttribute('aria-pressed') !== 'true');
    });
    $('#auth-token').addEventListener('input', function () {
      var err = $('#auth-error'); err.hidden = true; $('#auth-token').removeAttribute('aria-invalid');
    });
    $('#auth-dialog').addEventListener('close', function () {
      if (authResolve) { var r = authResolve; authResolve = null; r(false); }
      var submit = $('#auth-submit'); submit.disabled = false; submit.textContent = '验证口令';
    });

    // Confirm dialog
    $('#confirm-dialog').addEventListener('close', function () {
      if (confirmResolve) { var r = confirmResolve; confirmResolve = null; r($('#confirm-dialog').returnValue === 'confirm'); }
    });

    // Profile dialog
    var profileForm = $('#profile-form');
    profileForm.addEventListener('submit', handleProfileSubmit);
    profileForm.addEventListener('change', function (e) {
      var t = e.target;
      if (!state.profileDraft || !t || !t.matches) return;
      if (t.matches('[data-pref-group]')) {
        var group = t.dataset.prefGroup;
        if (['authors', 'topics', 'trusted'].indexOf(group) === -1) return;
        var list = state.profileDraft[group];
        if (t.checked) { if (list.indexOf(t.value) === -1) list.push(t.value); }
        else state.profileDraft[group] = list.filter(function (x) { return x !== t.value; });
      } else if (t.matches('[data-pref-channel]')) {
        var chans = state.profileDraft.reading.channels;
        if (t.checked) { if (chans.indexOf(t.value) === -1) chans.push(t.value); }
        else state.profileDraft.reading.channels = chans.filter(function (x) { return x !== t.value; });
      }
    });
    profileForm.addEventListener('input', function (e) {
      if (!state.profileDraft) return;
      if (e.target.id === 'pref-reading-time') state.profileDraft.reading.time = /^([01]\d|2[0-3]):[0-5]\d$/.test(e.target.value) ? e.target.value : '08:00';
      if (e.target.closest && e.target.closest('#evidence-editor')) {
        if (e.target.removeAttribute) e.target.removeAttribute('aria-invalid');
        var eb = $('#evidence-error'); if (eb) { eb.hidden = true; eb.textContent = ''; }
      }
    });
    $('#evidence-editor').addEventListener('change', function () { var eb = $('#evidence-error'); if (eb) { eb.hidden = true; eb.textContent = ''; } });
    $('#profile-dialog').addEventListener('close', function () { state.profileDraft = null; });

    // Connection dialog
    var connForm = $('#conn-form');
    connForm.addEventListener('submit', function (e) { e.preventDefault(); saveConnForm({ thenTest: false }); });
    connForm.addEventListener('input', function (e) {
      var t = e.target;
      if (!t || !t.id) return;
      if (t.id === 'conn-base-url' || t.id === 'conn-binding') updateRemoteHint();
      if (t.getAttribute('aria-invalid') === 'true') clearConnFieldError(t.id);
      if (t.id === 'conn-protocol') updateProtocolUi();
      if (t.id === 'conn-discovered-select') { /* handled by change */ }
    });
    connForm.addEventListener('change', function (e) {
      var t = e.target;
      if (!t) return;
      if (t.id === 'conn-protocol') { updateProtocolUi(); updateRemoteHint(); setConnDialogBusy(null); }
      else if (t.id === 'conn-runner') { updateRemoteHint(); setConnDialogBusy(null); }
      else if (t.id === 'conn-allow-remote' || t.id === 'conn-enabled') updateRemoteHint();
      else if (t.id === 'conn-discovered-select') {
        if (t.value) {
          $('#conn-model-id').value = t.value;
          clearConnFieldError('conn-model-id');
        }
      }
    });
    $('#conn-dialog').addEventListener('close', function () {
      connEditing = null;
      state.busy.connSave = false;
      setConnDialogBusy(null);
    });

    // Main delegated handlers
    var main = $('#main');
    main.addEventListener('click', onTabClick);
    main.addEventListener('submit', function (e) {
      if (e.target.id === 'filter-form') { e.preventDefault(); renderDigestResults(); }
      else if (e.target.id === 'task-form') { e.preventDefault(); saveTaskAssignments(e.target); }
    });
    document.addEventListener('click', onDocumentClick);
  }

  /* ------------------------------------------------------------------ *
   * Init
   * ------------------------------------------------------------------ */

  function init() {
    initTheme();
    bindStaticEvents();
    if (location.protocol === 'file:') { state.offline = true; }
    updateOfflineNav();
    window.addEventListener('hashchange', function () { handleRoute(false); });
    var startRoute = parseRoute();
    if (state.offline && startRoute.name === 'settings') {
      // Offline previews hide settings; send the reader back to the digest.
      state.route = { name: 'digest', day: null, view: 'picks' };
      try { history.replaceState(null, '', '#/digest'); } catch (e) {}
    }
    handleRoute(true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
