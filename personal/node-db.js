import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

export function openDb(path = ':memory:') {
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec('PRAGMA journal_mode=WAL');
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  function query(method, sql, args) {
    const statement = db.prepare(sql);
    try { return statement[method](...args); }
    finally { statement.close(); }
  }
  return {
    async all(sql, ...args) { return query('all', sql, args); },
    async get(sql, ...args) { return query('get', sql, args); },
    async run(sql, ...args) { return query('run', sql, args); },
    async batch(entries) {
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = entries.map(([sql, ...args]) => query('run', sql, args));
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() { db.close(); }
  };
}
