import { sources, collect } from './feeds.js';
import { rank } from './ranking.js';
import { enqueue, processJobs, enrich } from './model.js';
import { chunks, documents, profile, shanghai, validDay, check } from './store.js';

function publicArticle(article) {
  const { raw, related, ...clean } = article;
  if (related) clean.related = related.map(publicArticle);
  return clean;
}

export function engine(db, env = {}, { feeds = sources, fetcher = fetch, now = Date.now, read = collect } = {}) {
  function windowFor(day) {
    check(validDay(day), '无效日期');
    const to = Math.min(now(), Date.parse(day + 'T23:59:59.999+08:00'));
    check(shanghai(to) === day, '不能生成未来日期的日报');
    return { from: new Date(to - 48 * 3600000).toISOString(), to: new Date(to).toISOString() };
  }

  async function coverage(day) {
    const rows = await db.all(`SELECT id,name,url,status,count,error,at,windowStart AS "from",windowEnd AS "to" FROM sources WHERE day=? ORDER BY id`, day);
    return feeds.map(({ id, name, url }) => rows.find(row => row.id === id) ?? { id, name, url, status: 'pending', count: 0 });
  }

  async function candidates(day) {
    const all = (await documents(db, day, false)).flat();
    const previous = await db.all('SELECT id FROM seen WHERE day>=? AND day<?', shanghai(Date.parse(day + 'T00:00:00+08:00') - 48 * 3600000), day);
    const used = new Set(previous.map(row => row.id));
    return all.filter(article => {
      if (used.has(article.id)) return false;
      used.add(article.id);
      return true;
    });
  }

  async function gather(day, { limit = Number(env.SOURCE_BATCH) || feeds.length, refresh = false } = {}) {
    const { from, to } = windowFor(day);
    const done = await coverage(day);
    // Unattempted sources first, then retry failures. A crashed owner loses its lease.
    const priority = { pending: 0, error: 1, ok: 2 };
    const queue = done.filter(row => refresh || row.status !== 'ok')
      .sort((a,b) => priority[a.status] - priority[b.status] || String(a.at).localeCompare(String(b.at)));
    let attempted = 0;
    for (const { id, name, url } of queue) {
      if (attempted >= limit) break;
      const token = crypto.randomUUID();
      const claim = await db.run(`INSERT INTO sources(day,id,name,url,status,token,lease) VALUES (?,?,?,?,'pending',?,?)
        ON CONFLICT(day,id) DO UPDATE SET token=excluded.token,lease=excluded.lease
        WHERE sources.lease<=? AND (sources.status!='ok' OR ?=1)`, day,id,name,url,token,now()+300000,now(),Number(refresh));
      if (!claim.changes) continue;
      attempted++;
      const source = feeds.find(feed => feed.id === id);
      let articles;
      try {
        const result = await read({ ...source, days: 3, from, to, pageLimit: db.usage ? 15 : 100 }, day, fetcher);
        articles = result.filter(a => Date.parse(a.publishedAt) > Date.parse(from) && Date.parse(a.publishedAt) <= Date.parse(to));
      } catch (error) {
        await db.run(`UPDATE sources SET status='error',error=?,at=?,token=NULL,lease=0 WHERE day=? AND id=? AND token=?`,
          String(error.message || '采集失败').slice(0,180),new Date(now()).toISOString(),day,id,token);
        continue;
      }
      const bucket = 'source:' + id;
      // Keep earlier discoveries even after they roll off a fast-moving feed.
      if (refresh) {
        const prior = await db.all('SELECT payload FROM chunks WHERE day=? AND bucket=? ORDER BY part',day,bucket);
        if (prior.length) {
          const old = JSON.parse(prior.map(r => r.payload).join(''));
          articles = [...new Map([...old,...articles].map(a => [a.id,a])).values()];
        }
      }
      const guard = 'EXISTS(SELECT 1 FROM sources WHERE day=? AND id=? AND token=?)';
      await db.batch([
        ...chunks(day,bucket,articles,guard,[day,id,token]),
        [`UPDATE sources SET status='ok',count=?,error=NULL,at=?,windowStart=coalesce(windowStart,?),windowEnd=?,token=NULL,lease=0 WHERE day=? AND id=? AND token=?`,
          articles.length,new Date(now()).toISOString(),from,to,day,id,token]
      ]);
    }
    const articles = await candidates(day);
    await enqueue(db,env,day,articles.map(publicArticle));
    return { day, attempted, count: articles.length, coverage: await coverage(day) };
  }

  async function compare(day) {
    windowFor(day);
    const { evidence, preferences } = await profile(db);
    const items = (await candidates(day)).map(publicArticle);
    const enriched = await enrich(db,day,items);
    const modes = {};
    for (const mode of ['rules','trust','model']) {
      const input = mode === 'model' ? enriched : items;
      modes[mode] = rank(structuredClone(input),evidence,preferences,day,mode);
    }
    return { day, count: items.length, ...modes };
  }

  async function publish(day, { refresh = false } = {}) {
    windowFor(day);
    if (!refresh && await db.get('SELECT 1 FROM editions WHERE day=?',day)) return digest(day);
    const status = await coverage(day);
    if (!status.some(source => source.status === 'ok')) {
      throw Object.assign(new Error('暂无采集成功的来源，请重试'), { status: 503 });
    }
    const { evidence, preferences } = await profile(db);
    const candidatesToday = (await candidates(day)).map(publicArticle);
    const enriched = await enrich(db,day,candidatesToday);
    const hasPreferences = [...preferences.authors, ...preferences.topics, ...preferences.trusted].length > 0;
    const mode = enriched.some(a => Object.keys(a.model || {}).length) ? 'model' : evidence.length || hasPreferences ? 'trust' : 'rules';
    const { items, picks } = rank(enriched,evidence,preferences,day,mode);
    const report = { day, edition: 1, mode, items, picks, coverage: status };
    // Recheck inside the batch so two simultaneous timers cannot replace each other.
    const guard = refresh ? '' : 'NOT EXISTS(SELECT 1 FROM editions WHERE day=?)';
    const params = refresh ? [] : [day];
    await db.batch([
      ...chunks(day,'report',report,guard,params),
      [`INSERT OR IGNORE INTO seen(day,id) SELECT ?,value FROM json_each(?) ${guard ? 'WHERE ' + guard : ''}`,
        day,JSON.stringify(candidatesToday.map(a => a.id)),...params],
      ['INSERT OR IGNORE INTO editions(day,publishedAt) VALUES (?,?)',day,new Date(now()).toISOString()]
    ]);
    return digest(day);
  }

  async function digest(day) {
    const editions = await db.all('SELECT * FROM editions ORDER BY day DESC');
    day ??= editions[0]?.day ?? shanghai(now());
    check(validDay(day), '无效日期');
    const publishedAt = editions.find(item => item.day === day)?.publishedAt ?? null;
    const [report] = await documents(db,day,true);
    const data = report ?? { day, edition: 1, mode: 'rules', items: [], picks: [], coverage: await coverage(day) };
    if (report) {
      // Late model results can annotate details without changing the frozen selection.
      const annotated = await enrich(db,day,data.items);
      const byId = new Map(annotated.map(item => [item.id,item.model]));
      for (const item of [...data.items,...data.picks]) if (byId.has(item.id)) item.model = byId.get(item.id) ?? item.model;
    }
    return { ...data, days: editions.map(row => row.day), publishedAt };
  }

  async function jobs(day) {
    windowFor(day);
    return processJobs(db,env,day,Number(env.JOB_BATCH) || 3);
  }
  async function run(day) {
    await gather(day,{ limit: feeds.length, refresh: true });
    await jobs(day);
    return publish(day,{ refresh: true });
  }
  return { collect: gather, publish, digest, compare, jobs, run };
}
