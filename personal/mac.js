#!/usr/bin/env node
// Outbound-only Mac task consumer. It never opens a listening port and never receives secrets in tasks.
import { hostname } from 'node:os';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModelCallError, executeModelTask } from './model.js';

export class MacConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MacConfigError';
    this.code = 'config';
  }
}

export class MacClientError extends Error {
  constructor(message, { status = 0, code = 'network', retryable = false } = {}) {
    super(message);
    this.name = 'MacClientError';
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

function isLoopbackHost(host) {
  const h = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) && h.split('.').every(part => Number(part) <= 255);
}

export function normalizeServerUrl(raw, { allowInsecure = false } = {}) {
  let url;
  try { url = new URL(String(raw || '').trim()); } catch { throw new MacConfigError('MAC_SERVER_URL 不是合法 URL'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new MacConfigError('MAC_SERVER_URL 仅支持 http 或 https');
  if (url.username || url.password) throw new MacConfigError('MAC_SERVER_URL 不能内嵌用户名或密码');
  if (url.search || url.hash) throw new MacConfigError('MAC_SERVER_URL 不能包含查询参数或片段');
  if (url.protocol === 'http:' && !isLoopbackHost(url.hostname) && !allowInsecure) {
    throw new MacConfigError('远程 MAC_SERVER_URL 必须使用 HTTPS（本机调试可显式设置 MAC_ALLOW_INSECURE_HTTP=1）');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function positiveInteger(value, fallback, min, max) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function sanitizeWorkerId(value) {
  const cleaned = String(value || '').trim().replace(/[^A-Za-z0-9._:-]/g, '-').replace(/^[^A-Za-z0-9]+/, '');
  return (cleaned || 'mac-worker').slice(0, 80);
}

export function parseMacConfig(env = process.env, argv = []) {
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--help' || flag === '-h') flags.help = true;
    else if (flag === '--once') flags.once = true;
    else if (flag === '--allow-insecure-http') flags.allowInsecure = true;
    else if (['--url', '--interval-ms', '--worker-id', '--lease-ms', '--limit'].includes(flag)) {
      const value = argv[++i];
      if (value === undefined || value.startsWith('--')) throw new MacConfigError(`参数 ${flag} 缺少值`);
      flags[flag.slice(2)] = value;
    } else throw new MacConfigError(`未知参数：${flag}`);
  }
  if (flags.help) return { help: true };
  const allowInsecure = flags.allowInsecure || env.MAC_ALLOW_INSECURE_HTTP === '1';
  const rawUrl = flags.url || env.MAC_SERVER_URL || 'http://127.0.0.1:8787';
  const serverUrl = normalizeServerUrl(rawUrl, { allowInsecure });
  const token = env.MAC_TOKEN;
  if (typeof token !== 'string' || !token.trim()) throw new MacConfigError('缺少 MAC_TOKEN（请在 Mac 的环境或 launchd 配置中提供）');
  return {
    serverUrl,
    token,
    workerId: sanitizeWorkerId(flags['worker-id'] || env.MAC_WORKER_ID || hostname()),
    pollIntervalMs: positiveInteger(flags['interval-ms'] ?? env.MAC_POLL_INTERVAL_MS, 15000, 500, 3600000),
    leaseMs: positiveInteger(flags['lease-ms'] ?? env.MAC_LEASE_MS, 120000, 5000, 600000),
    claimLimit: positiveInteger(flags.limit ?? env.MAC_CLAIM_LIMIT, 4, 1, 16),
    httpTimeoutMs: positiveInteger(env.MAC_HTTP_TIMEOUT_MS, 30000, 1000, 300000),
    once: Boolean(flags.once) || env.MAC_ONCE === '1' || env.MAC_ONCE === 'true',
    allowInsecure
  };
}

async function requestJson(config, fetchImpl, path, body) {
  if (typeof fetchImpl !== 'function') throw new MacConfigError('当前环境没有可用的 fetch');
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => { controller.abort(); reject(new MacClientError('BestBlogs 服务请求超时', { code: 'timeout', retryable: true })); }, config.httpTimeoutMs);
  });
  let response;
  try {
    response = await Promise.race([
      fetchImpl(`${config.serverUrl}${path}`, {
        method: 'POST', redirect: 'manual', signal: controller.signal,
        headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(body)
      }),
      timeout
    ]);
  } catch (error) {
    if (error instanceof MacClientError) throw error;
    throw new MacClientError('无法连接 BestBlogs 服务', { code: 'network', retryable: true });
  } finally {
    clearTimeout(timer);
  }
  if (response?.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
    throw new MacClientError('BestBlogs 服务返回重定向，已拒绝跟随', { code: 'redirect_blocked' });
  }
  let data = null;
  try { data = await response.json(); } catch { /* Classified below by HTTP status. */ }
  if (!response?.ok) {
    const status = Number(response?.status) || 0;
    const code = typeof data?.error === 'string' ? data.error : status === 401 ? 'unauthorized' : status >= 500 ? 'server_error' : 'request_failed';
    const message = status === 401 ? 'MAC_TOKEN 未被 BestBlogs 服务接受'
      : typeof data?.message === 'string' ? data.message
      : typeof data?.error === 'string' ? data.error : `BestBlogs 服务返回 HTTP ${status}`;
    throw new MacClientError(message, { status, code, retryable: status === 429 || status >= 500 });
  }
  if (!data || typeof data !== 'object') throw new MacClientError('BestBlogs 服务响应格式无效', { code: 'invalid_response' });
  return data;
}

const asyncSleep = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms));

async function submitWithRetry(config, fetchImpl, payload, { sleep = asyncSleep, attempts = 3 } = {}) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await requestJson(config, fetchImpl, '/api/mac/result', payload);
    } catch (error) {
      lastError = error;
      if (!(error instanceof MacClientError) || !error.retryable || attempt === attempts) break;
      await sleep(250 * attempt);
    }
  }
  throw lastError;
}

export async function processMacTask(task, env = process.env, { fetchImpl } = {}) {
  try {
    if (!task || typeof task !== 'object' || !task.model || !task.task) {
      throw new ModelCallError('invalid_task', '任务格式无效', { retryable: false, billable: false });
    }
    const execution = await executeModelTask(task.model, task.task, task.input || {}, env, { fetchImpl });
    return { ok: true, result: execution.result, usage: execution.usage };
  } catch (error) {
    const safe = error instanceof ModelCallError ? error : new ModelCallError('worker_error', 'Mac 任务执行失败', { retryable: false, billable: false });
    return {
      ok: false, error: safe.safeMessage || 'Mac 任务执行失败', errorCode: safe.code || 'worker_error',
      retryable: Boolean(safe.retryable), billable: Boolean(safe.billable), usage: safe.usage || null
    };
  }
}

export async function pollOnce(config, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const env = deps.env || process.env;
  const sleep = deps.sleep || asyncSleep;
  const log = deps.log || (() => {});
  const claimed = await requestJson(config, fetchImpl, '/api/mac/claim', {
    workerId: config.workerId, limit: config.claimLimit, leaseMs: config.leaseMs
  });
  const tasks = Array.isArray(claimed.tasks) ? claimed.tasks : [];
  let processed = 0;
  let submitted = 0;
  let failedSubmissions = 0;
  for (const task of tasks) {
    const report = await processMacTask(task, env, { fetchImpl });
    if (!report.ok) log(`[mac] 推理失败 task=${task.taskId} code=${report.errorCode}`);
    const payload = { taskId: task.taskId, leaseToken: task.leaseToken, ...report };
    try {
      const answer = await submitWithRetry(config, fetchImpl, payload, { sleep });
      submitted++;
      if (report.ok && answer.late) log(`[mac] 迟到结果已补充缓存 task=${task.taskId}`);
    } catch (error) {
      failedSubmissions++;
      log(`[mac] 结果提交失败 task=${task.taskId}: ${error?.message || '未知错误'}`);
    }
    processed++;
  }
  return { claimed: tasks.length, processed, submitted, failedSubmissions, serverTime: claimed.serverTime || null };
}

async function sleepInterruptible(ms, signal) {
  if (signal?.aborted) return;
  await new Promise(resolvePromise => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener?.('abort', done); resolvePromise(); }
    signal?.addEventListener?.('abort', done, { once: true });
  });
}

export async function runConsumer(config, deps = {}) {
  const signal = deps.signal;
  const log = deps.log || (() => {});
  let last = { claimed: 0, processed: 0, submitted: 0, failedSubmissions: 0 };
  while (!signal?.aborted) {
    try {
      last = await pollOnce(config, deps);
      if (last.claimed) log(`[mac] 领取 ${last.claimed}，提交 ${last.submitted}，提交失败 ${last.failedSubmissions}`);
      if (config.once) return last;
      if (last.claimed >= config.claimLimit) continue;
    } catch (error) {
      if (config.once) throw error;
      log(`[mac] 本轮轮询失败：${error?.message || '未知错误'}`);
    }
    if (config.once) return last;
    await sleepInterruptible(config.pollIntervalMs, signal);
  }
  return last;
}

function isMain() {
  if (!process.argv[1]) return false;
  try { return import.meta.url === pathToFileURL(resolve(process.argv[1])).href; } catch { return false; }
}

if (isMain()) {
  let config;
  try {
    config = parseMacConfig(process.env, process.argv.slice(2));
    if (config.help) {
      console.log('用法：node mac.js [--once] [--url URL] [--interval-ms N] [--worker-id ID]\n环境：MAC_SERVER_URL, MAC_TOKEN, MODEL_KEY_*；可选 MAC_POLL_INTERVAL_MS, MAC_LEASE_MS, MAC_CLAIM_LIMIT, MAC_ALLOW_INSECURE_HTTP=1');
      process.exit(0);
    }
  } catch (error) {
    console.error(`[mac] 配置错误：${error.message}`);
    process.exit(2);
  }
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  console.log(`[mac] worker=${config.workerId} server=${config.serverUrl} interval=${config.pollIntervalMs}ms once=${config.once}`);
  try {
    await runConsumer(config, { signal: controller.signal, log: message => console.log(message) });
  } catch (error) {
    console.error(`[mac] 退出：${error?.message || '未知错误'}`);
    process.exitCode = 1;
  } finally {
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
  }
}
