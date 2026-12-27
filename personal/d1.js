export function fromD1(database) {
  const prepare = (sql, ...args) => args.length ? database.prepare(sql).bind(...args) : database.prepare(sql);
  const usage = { queries: 0, rowsRead: 0, rowsWritten: 0 };
  function track({ meta, results }) {
    usage.queries++;
    usage.rowsRead += meta.rows_read;
    usage.rowsWritten += meta.rows_written;
    return { changes: meta.changes, results };
  }
  return {
    usage,
    async all(...args) { return track(await prepare(...args).all()).results; },
    async get(...args) { return track(await prepare(...args).all()).results[0]; },
    async run(...args) { return track(await prepare(...args).run()); },
    async batch(entries) {
      if (!entries.length) return [];
      return (await database.batch(entries.map(args => prepare(...args)))).map(track);
    }
  };
}
