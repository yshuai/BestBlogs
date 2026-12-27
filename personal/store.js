export function shanghai(now = Date.now()) {
  return new Date(Number(now) + 8 * 3600000).toISOString().slice(0, 10);
}

export function check(condition, message = '参数错误') {
  if (!condition) throw Object.assign(new Error(message), { status: 400 });
}

export function validDay(day) {
  return typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) && new Date(day).toISOString().startsWith(day);
}

const emptyPreferences = { authors: [], topics: [], trusted: [] };
export async function profile(db) {
  const saved = await db.get('SELECT payload FROM preferences WHERE id=1');
  return { preferences: saved ? JSON.parse(saved.payload) : emptyPreferences,
    evidence: await db.all('SELECT * FROM evidence ORDER BY date,method,url') };
}

export async function updateProfile(db, { preferences, evidence }) {
  const writes = [];
  const text = v => typeof v === 'string' && v.trim().length && v.length <= 2048;
  if (preferences) {
    const clean = {};
    for (const key of Object.keys(emptyPreferences)) {
      const values = preferences[key];
      check(Array.isArray(values) && values.every(text), '偏好应为字符串列表');
      clean[key] = [...new Set(values)];
    }
    if (preferences.reading) {
      const { time, channels } = preferences.reading;
      check(/^([01]\d|2[0-3]):[0-5]\d$/.test(time) && Array.isArray(channels) && channels.every(text));
      clean.reading = { time, channels, timezone: 'Asia/Shanghai' };
    }
    writes.push(['INSERT OR REPLACE INTO preferences VALUES (1,?)', JSON.stringify(clean)]);
  }
  if (evidence) {
    check(Array.isArray(evidence) && evidence.length <= 1000);
    const rows = evidence.map(({ authorId, topic, method, status, url, date }) => {
      check([authorId, topic, method, url].every(text) && validDay(date) &&
        ['success','failure','pending','conflict'].includes(status) && URL.canParse(url) &&
        ['http:', 'https:'].includes(new URL(url).protocol), '核验记录格式错误');
      return { authorId, topic, method, status, url, date };
    });
    writes.push([`INSERT OR REPLACE INTO evidence SELECT json_extract(value,'$.authorId'),
      json_extract(value,'$.topic'),json_extract(value,'$.method'),json_extract(value,'$.status'),
      json_extract(value,'$.url'),json_extract(value,'$.date') FROM json_each(?)`, JSON.stringify(rows)]);
  }
  check(writes.length);
  await db.batch(writes);
  return profile(db);
}

// Split even a large RSS snapshot below D1's per-row size. Keep surrogate pairs together.
export function chunks(day, bucket, value, guard = '', params = []) {
  const data = JSON.stringify(value);
  const writes = [['DELETE FROM chunks WHERE day=? AND bucket=?' + (guard ? ' AND ' + guard : ''), day, bucket, ...params]];
  for (let start = 0, part = 0; start < data.length; part++) {
    let end = Math.min(data.length, start + 350000);
    if (/[\uD800-\uDBFF]/.test(data[end - 1])) end--;
    writes.push(['INSERT INTO chunks SELECT ?,?,?,?' + (guard ? ' WHERE ' + guard : ''),
      day, bucket, part, data.slice(start, end), ...params]);
    start = end;
  }
  return writes;
}

export async function documents(db, day, reports) {
  const rows = await db.all(`SELECT bucket,payload FROM chunks WHERE day=? AND bucket ${reports ? '=' : '<>'} 'report' ORDER BY bucket,part`, day);
  const docs = new Map();
  for (const { bucket, payload } of rows) docs.set(bucket, (docs.get(bucket) || '') + payload);
  return Array.from(docs.values(), value => JSON.parse(value));
}

// Only public source data and personal reading history migrate. Connections and leases stay local.
const tables = {
  sources: 'day id name url status count error at windowStart windowEnd',
  editions: 'day edition publishedAt', chunks: 'day bucket part payload',
  evidence: 'authorId topic method status url date', preferences: 'id payload',
  seen: 'day id', feedback: 'day articleId verdict'
};
export async function snapshot(db) {
  const data = { version: 1 };
  for (const [name, columns] of Object.entries(tables)) {
    data[name] = await db.all(`SELECT ${columns.replaceAll(' ', ',')} FROM ${name} ORDER BY 1,2`);
  }
  return data;
}

export async function restore(db, data) {
  check(data?.version === 1, '仅支持版本 1 备份');
  const writes = [];
  for (const [name, fields] of Object.entries(tables)) {
    const columns = fields.split(' ');
    check(Array.isArray(data[name]), '备份表不完整');
    for (const row of data[name]) {
      check(row && columns.every(key => Object.hasOwn(row, key)) && (!columns.includes('day') || validDay(row.day)), '无效的备份行');
      writes.push([`INSERT OR IGNORE INTO ${name} (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`,
        ...columns.map(key => row[key])]);
    }
  }
  // The complete import is atomic. Refuse conflicts that could splice two snapshots together.
  for (const name of Object.keys(tables)) check(!(await db.get(`SELECT 1 FROM ${name} LIMIT 1`)), '请将备份导入空库');
  await db.batch(writes);
  return { imported: writes.length };
}
