import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { openDb } from './node-db.js';
import { handle, security } from './api.js';

const db = openDb(process.env.DB_PATH || 'digest.sqlite');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 8787);
const files = new Map([['/index.html','text/html'], ['/app.js','text/javascript'],
  ['/styles.css','text/css'], ['/favicon.svg','image/svg+xml'], ['/offline-digest.js','text/javascript']]);
const server = createServer(async (req, res) => {
  try {
    const url = new URL('http://localhost' + req.url);
    const path = url.pathname === '/' ? '/index.html' : url.pathname;
    if (path.startsWith('/api/')) {
      const parts = [];
      let size = 0;
      for await (const chunk of req) {
        if ((size += chunk.length) > 1048576) return res.writeHead(413).end();
        parts.push(chunk);
      }
      const request = new Request(url, { method: req.method, headers: req.headers,
        body: size ? Buffer.concat(parts) : undefined });
      const response = await handle(request, db, process.env);
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(new Uint8Array(await response.arrayBuffer()));
    } else if (files.has(path) && ['GET','HEAD'].includes(req.method)) {
      const data = await readFile(new URL('./public' + path, import.meta.url));
      res.writeHead(200, { ...security, 'content-type': files.get(path) + '; charset=utf-8' });
      res.end(data);
    } else res.writeHead(404).end();
  } catch (error) {
    if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 400);
    res.end();
  }
});
server.listen(port, host, () => console.log(`BestBlogs http://${host}:${server.address().port}`));
