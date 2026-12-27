import { fromD1 } from './d1.js';
import { engine } from './digest.js';
import { handle, security } from './api.js';
import { shanghai } from './store.js';

export default {
  async fetch(request, env) {
    if (new URL(request.url).pathname.startsWith('/api/')) return handle(request, fromD1(env.DB), env);
    const asset = await env.ASSETS.fetch(request);
    const response = new Response(asset.body, asset);
    for (const [name, value] of Object.entries(security)) response.headers.set(name, value);
    return response;
  },
  async scheduled(event, env) {
    const day = shanghai(event.scheduledTime);
    const db = fromD1(env.DB);
    const api = engine(db, { ...env, SOURCE_BATCH: env.SOURCE_BATCH || 1 });
    try {
      if (event.cron === '0 0 * * *') await api.publish(day);
      else if (event.cron === '*/5 23 * * *') await api.collect(day);
      else await api.jobs(day);
    } finally {
      console.log(JSON.stringify({ day, cron: event.cron, ...db.usage }));
    }
  }
};
