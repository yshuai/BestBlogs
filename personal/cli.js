import { readFileSync } from 'node:fs';
import { openDb } from './node-db.js';
import { engine } from './digest.js';
import { restore, snapshot, shanghai } from './store.js';

function literal(value) {
  if (value == null) return 'NULL';
  if (typeof value === 'number') return String(value);
  return `CAST(X'${Buffer.from(value).toString('hex')}' AS TEXT)`;
}

function emitRow(name, row) {
  // D1 caps SQL text at 100 KB. Each hex-encoded payload fragment is <= 78 KB.
  const parts = row.payload?.match(/.{1,9750}/gsu) ?? [];
  if (parts.length) row.payload = parts.shift();
  const values = Object.values(row).map(literal);
  console.log(`INSERT INTO ${name} (${Object.keys(row).join(',')}) VALUES (${values.join(',')});`);
  for (const part of parts) {
    const where = name === 'preferences' ? 'id=1' :
      `day=${literal(row.day)} AND bucket=${literal(row.bucket)} AND part=${literal(row.part)}`;
    console.log(`UPDATE ${name} SET payload=payload||${literal(part)} WHERE ${where};`);
  }
}

function html(digest) {
  const asset = name => readFileSync(new URL('./public/' + name, import.meta.url), 'utf8');
  const data = JSON.stringify({ ...digest, days: [digest.day] }).replace(/[<\u2028\u2029]/g,
    char => '\\u' + char.charCodeAt(0).toString(16).padStart(4, '0'));
  return asset('index.html')
    .replace('./favicon.svg', () => 'data:image/svg+xml,' + encodeURIComponent(asset('favicon.svg')))
    .replace('<link rel="stylesheet" href="./styles.css">', () => `<style>${asset('styles.css')}</style>`)
    .replace('<script defer src="./app.js"></script>', () => `<script>window.OFFLINE_DIGEST=${data};</script>\n<script>${asset('app.js').replace(/<\/script/gi,'<\\/script')}</script>`);
}

const [command, date] = process.argv.slice(2);
const db = openDb(command === 'sql' ? ':memory:' : process.env.DB_PATH || 'digest.sqlite');
try {
  const api = engine(db, process.env);
  let result;
  if (command === 'export') result = await snapshot(db);
  else if (command === 'import' || command === 'sql') {
    const backup = JSON.parse(readFileSync(0,'utf8'));
    result = await restore(db, backup);
    if (command === 'sql') {
      // Emit safe, single-line migration statements from the validated tables only.
      const rows = await snapshot(db);
      for (const [name, records] of Object.entries(rows)) {
        if (name === 'version') continue;
        for (const row of records) emitRow(name, row);
      }
      result = undefined;
    }
  } else if (command === 'html') console.log(html(await api.digest(date)));
  else if (Object.hasOwn(api, command)) result = await api[command](date ?? (command === 'digest' ? undefined : shanghai()));
  else throw new Error('node cli.js run|collect|jobs|publish|digest|compare|html [YYYY-MM-DD] | export | import | sql');
  if (result !== undefined) console.log(JSON.stringify(result));
} finally { db.close(); }
