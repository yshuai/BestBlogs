import test from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from './node-db.js';
import { engine } from './digest.js';
import { handle } from './api.js';
import { chunks, documents, profile, restore, shanghai, snapshot, updateProfile } from './store.js';

const day = '2026-04-01';
const now = () => Date.parse('2026-04-01T08:00:00+08:00');
const feeds = ['a','b'].map(id => ({ id, name: id, url: `https://example.org/${id}` }));
const article = (id, publishedAt = '2026-03-31T16:30:00Z') => ({
  id, title: `Agent 工程手册 ${id}`, author: '测试账号', authorId: 'a1', topic: 'Agent',
  url: `https://example.org/articles/${id}`, source: '测试源', publishedAt,
  summary: '通过开源代码对照测试 Agent 工作流，给出配置教程与复现步骤。',
  raw: 'private-raw', linkStatus: '直达原文', kind: '文章'
});
function setup(t, read, env = {}) {
  const db = openDb();
  t.after(() => db.close());
  const api = engine(db,env,{ feeds, now, read });
  return { db, api };
}

test('上海日界与滚动窗口，补收早期更新，按已刊记录跨日去重', async t => {
  assert.equal(shanghai(Date.parse('2026-03-31T16:00:00Z')), day);
  const { api, db } = setup(t, async () => [article('new'),article('old','2026-03-30T00:00:00Z'),
    article('late','2026-03-30T01:00:00Z'),article('future','2026-04-01T00:01:00Z')]);
  assert.equal((await api.collect(day)).count,2);
  const report = await api.publish(day);
  assert.equal(report.mode,'rules');
  assert.doesNotMatch(JSON.stringify(report),/private-raw/);
  assert.match(JSON.stringify(await snapshot(db)),/private-raw/);
  assert.equal((await api.compare(day)).count,2);
  const next = engine(db,{}, { feeds, now: () => now()+86400000, read: async () => [article('new')] });
  assert.equal((await next.collect('2026-04-02')).count,0);
  await assert.rejects(api.publish('2026-02-30'), /无效日期/);
  await assert.rejects(api.collect('2026-04-02'), /未来/);
});

test('分批进度、失败恢复、定稿冻结及显式重跑', async t => {
  let calls = 0;
  const { db, api } = setup(t, async () => {
    if (++calls === 1) throw new Error('timeout');
    return [article('item' + calls)];
  }, { SOURCE_BATCH: '1' });
  assert.deepEqual((await api.collect(day)).coverage.map(s => s.status),['error','pending']);
  await assert.rejects(api.publish(day),/暂无采集成功/);
  assert.equal((await api.collect(day)).count,1);
  const frozen = await api.publish(day);
  assert.equal((await api.collect(day)).count,2);
  assert.deepEqual(await api.publish(day),frozen);
  assert.equal((await api.collect(day)).attempted,0);
  assert.deepEqual((await api.run(day)).coverage.map(s => s.count),[2,2]);
  assert.equal((await db.get('SELECT count(*) AS n FROM editions')).n,1);
});

test('重叠触发仅领取一次，过期来源可以重试', async t => {
  let calls = 0;
  const { api,db } = setup(t, async () => { calls++; return [article('a')]; });
  await db.run(`INSERT INTO sources(day,id,name,url,status,token,lease) VALUES (?,?,?,?,'pending','stale',?)`,
    day,'a','a',feeds[0].url,now()-1);
  await Promise.all([api.collect(day),api.collect(day)]);
  assert.equal(calls,2);
  await Promise.all([api.publish(day),api.publish(day)]);
  assert.deepEqual((await api.digest()).days,[day]);
});

test('大字段分块保留 Unicode，事务出错回滚', async t => {
  const { db } = setup(t);
  const data = '汉'.repeat(349998)+'🍀'.repeat(300000);
  await db.batch(chunks(day,'source:test',data));
  assert.deepEqual(await documents(db,day,false),[data]);
  await assert.rejects(db.batch([['DELETE FROM chunks'],['INSERT INTO unknown_table VALUES (1)']]));
  assert.deepEqual(await documents(db,day,false),[data]);
});

test('仅管理员可改偏好和反馈，备份往返保留核验记录和日报，隔离模型密钥', async t => {
  const { db,api } = setup(t,async () => [article('a')]);
  const env = { ADMIN_TOKEN: 'test-admin', MAC_TOKEN: 'test-mac' };
  const request = (path, method='GET', data, token=env.ADMIN_TOKEN) => handle(new Request(`http://localhost/api/${path}`,
    { method, headers:{ authorization:`Bearer ${token}` },body:JSON.stringify(data) }),db,env);
  assert.equal((await request('health')).status,200);
  for (const route of ['export','profile','models','assignments','feedback','run']) {
    assert.equal((await request(route,'GET',undefined,env.MAC_TOKEN)).status,401);
  }
  assert.equal((await request('mac/claim','POST',{})).status,401);
  assert.equal((await request('profile','PUT',{ preferences:{} })).status,400);
  const preferences = { authors:['a1'], topics:[], trusted:[] };
  const entry = { authorId:'a1', topic:'Agent', method:'首次实验', date:'2026-03-30', status:'success', url:'https://example.org/test' };
  assert.equal((await request('profile','PUT',{ preferences,evidence:[entry] })).status,200);
  await assert.rejects(updateProfile(db,{evidence:[{...entry,url:'javascript:void(0)'}]}));
  const report = await api.run(day);
  assert.equal(report.mode,'trust');
  assert.equal(report.items[0].trust.success,1);
  assert.equal((await request('feedback','POST',{ day, articleId:'a', verdict:'useful' })).status,200);
  assert.equal((await (await request(`feedback?day=${day}`)).json()).feedback.a,'useful');
  const data = await (await request('export')).json();
  assert.doesNotMatch(JSON.stringify(data),/test-admin|test-mac|model_connections/);
  const copy = setup(t);
  await restore(copy.db,data);
  assert.deepEqual(await profile(copy.db),await profile(db));
  assert.deepEqual(await copy.api.digest(),report);
  await assert.rejects(restore(copy.db,data),/空库/);
});
