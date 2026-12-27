// npm install --prefix .wrangler/test miniflare@4 && node check-d1.js
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { openDb } from './node-db.js';
import { fromD1 } from './d1.js';
import { engine } from './digest.js';
import { snapshot, restore, updateProfile } from './store.js';

const { Miniflare } = createRequire(new URL('./.wrangler/test/package.json',import.meta.url))('miniflare');
const emulator = new Miniflare({
  modules: true, modulesRules: [{ type: 'ESModule', include: ['**/*.js'] }], scriptPath: 'worker.js', compatibilityDate: '2026-01-01',
  d1Databases: ['DB','COPY'], bindings: { ADMIN_TOKEN: 'offline-test' },
  outboundService: () => { throw new Error('Unexpected external request'); }
});
const local = openDb();
const day = '2026-04-01';
const options = {
  now: () => Date.parse(day + 'T08:00:00+08:00'),
  feeds: [{ id:'mock', name:'离线回放', url:'https://example.org/feed' }],
  fetcher: async () => new Response(`<rss version="2.0"><channel><item><title>Agent 实战教程</title>
    <pubDate>Tue, 31 Mar 2026 18:10:00 GMT</pubDate><author>示例作者</author>
    <description>如何用开源代码测试 Agent，含实验步骤和完整配置。</description>
    <link>https://example.org/agent</link></item></channel></rss>`)
};
try {
  const schema = readFileSync('schema.sql','utf8').split(';').map(s=>s.trim()).filter(Boolean);
  async function init(binding) {
    const raw = await emulator.getD1Database(binding);
    await raw.batch(schema.map(sql => raw.prepare(sql)));
    return fromD1(raw);
  }
  const remote = await init('DB');
  const copy = await init('COPY');
  async function replay(db) {
    await updateProfile(db,{preferences:{authors:[],topics:['Agent'],trusted:[]}});
    const app = engine(db,{},options);
    const first = await app.run(day);
    assert.equal(first.items.length,1);
    assert.deepEqual(await app.publish(day),first);
    return first;
  }
  const reference = await replay(local);
  assert.deepEqual(await replay(remote),reference);
  await restore(copy,await snapshot(local));
  assert.deepEqual(await engine(copy,{},options).digest(day),reference);
  const response = await emulator.dispatchFetch('http://localhost/api/digest');
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),JSON.parse(JSON.stringify(reference)));
  const roundtrip = openDb();
  await restore(roundtrip,await snapshot(remote));
  assert.deepEqual(await engine(roundtrip,{},options).digest(day),reference);
  roundtrip.close();
  console.log('SQLite ↔ local D1, Worker HTTP, replay and duplicate trigger passed',remote.usage);
} finally {
  local.close();
  await emulator.dispose();
}
