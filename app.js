import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, normalize } from 'node:path';
import { openDb } from './src/db.js';
import { parseNotice } from './src/extract.js';
import { getOrCreateCard } from './src/cardcache.js';
import { saveParsed, getTask, nextTask, listOpenTasks, markDone, confirmDeadline, pendingTimeTasks, dateOnlyConflicts } from './src/store.js';
import { buildIcs } from './src/ics.js';
import { quotaSnapshot } from './src/quota.js';
import { describeProfile, setProfile } from './src/profile.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(__dirname, 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.ico': 'image/x-icon'
};

function send(res, code, body, type = 'application/json; charset=utf-8') {
  const payload = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(payload);
}

function readBody(req, limit = 1_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('BODY_TOO_LARGE')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); }
      catch { resolve({}); }
    });
    req.on('error', reject);
  });
}

export function createApp(db = openDb()) {
  const routes = [];

  async function staticFile(res, urlPath) {
    const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
    const p = normalize(join(PUBLIC, rel));
    if (!p.startsWith(PUBLIC)) return send(res, 403, { error: 'FORBIDDEN' });
    try {
      const buf = await readFile(p);
      const ext = p.slice(p.lastIndexOf('.'));
      res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(buf);
      return true;
    } catch {
      return false;
    }
  }

  const app = {
    get(path, h) { routes.push({ method: 'GET', path, h }); },
    post(path, h) { routes.push({ method: 'POST', path, h }); },
    listen(port, cb) {
      const server = createServer((req, res) => handle(req, res));
      return server.listen(port, cb);
    }
  };

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = match(r.path, path);
      if (m) {
        try {
          const body = req.method === 'POST' ? await readBody(req) : {};
          return await r.h({ params: m, query: url.searchParams, body, res });
        } catch (e) {
          return send(res, 500, { error: 'INTERNAL', message: e.message });
        }
      }
    }

    if (req.method === 'GET') {
      const ok = await staticFile(res, path);
      if (ok) return;
    }
    send(res, 404, { error: 'NOT_FOUND' });
  }

  function match(pattern, path) {
    const a = pattern.split('/').filter(Boolean);
    const b = path.split('/').filter(Boolean);
    if (a.length !== b.length) return null;
    const params = {};
    for (let i = 0; i < a.length; i++) {
      if (a[i].startsWith(':')) params[a[i].slice(1)] = decodeURIComponent(b[i]);
      else if (a[i] !== b[i]) return null;
    }
    return params;
  }

  app.post('/api/ingest', async ({ body, res }) => {
    const text = String(body?.text || '').trim();
    if (!text) return send(res, 400, { error: 'EMPTY_TEXT', message: '请粘贴通知内容' });
    if (text.length > 8000) return send(res, 413, { error: 'TOO_LONG', message: '通知过长，请分批粘贴' });
    try {
      const { tasks, engine } = await parseNotice(text);
      const ids = saveParsed(db, text, tasks);
      // 贴完立即回传需要定时间的任务，由前端一次性汇总确认，而不是让它们占着首位
      const pending = pendingTimeTasks(db).filter((t) => ids.includes(t.id));
      // 只给日期没给时刻、且当天已有别的任务 → 默认落 23:59 会排到最后，需立即让用户定
      const clashes = dateOnlyConflicts(db, ids);
      send(res, 200, { ok: true, engine, ids, count: ids.length, pending, clashes });
    } catch (e) {
      send(res, 500, { error: 'PARSE_FAILED', message: e.message });
    }
  });

  app.get('/api/tasks/next', ({ res }) => {
    const t = nextTask(db);
    send(res, 200, { ok: true, task: t, quota: quotaSnapshot(db) });
  });

  app.get('/api/tasks', ({ res }) => {
    send(res, 200, { ok: true, tasks: listOpenTasks(db) });
  });

  app.post('/api/tasks/:id/done', ({ params, body, res }) => {
    const id = Number(params.id);
    if (!getTask(db, id)) return send(res, 404, { error: 'NOT_FOUND' });
    markDone(db, id, body?.evidence || null);
    send(res, 200, { ok: true });
  });

  // 踩坑卡唯一出口
  app.get('/api/cards/:taskId', async ({ params, res }) => {
    const t = getTask(db, Number(params.taskId));
    if (!t) return send(res, 404, { error: 'NOT_FOUND' });
    const r = await getOrCreateCard(db, t);
    send(res, 200, { ok: true, source: r.source, card: r.card, quota: quotaSnapshot(db) });
  });

  app.post('/api/tasks/:id/deadline', ({ params, body, res }) => {
    const id = Number(params.id);
    if (!getTask(db, id)) return send(res, 404, { error: 'NOT_FOUND' });
    const mode = body?.mode === 'set' ? 'set' : 'accept';
    const t = confirmDeadline(db, id, { mode, at: body?.at });
    if (!t) return send(res, 400, { error: 'BAD_DEADLINE', message: '需要一个有效的时间' });
    send(res, 200, { ok: true, task: t });
  });

  app.get('/api/tasks/date-only-conflicts', ({ res }) => {
    send(res, 200, { ok: true, clashes: dateOnlyConflicts(db) });
  });

  app.get('/api/tasks/pending-time', ({ res }) => {
    send(res, 200, { ok: true, tasks: pendingTimeTasks(db) });
  });

  app.get('/api/profile', ({ res }) => {
    send(res, 200, { ok: true, profile: describeProfile(db) });
  });

  app.post('/api/profile', ({ body, res }) => {
    const saved = setProfile(db, { identity: body?.identity, region: body?.region });
    // 画像参与缓存键，改动后同一任务会按新地区重新检索；已有卡片不删除，切回即命中
    send(res, 200, { ok: true, profile: describeProfile(db), saved });
  });

  app.get('/api/metrics', ({ res }) => {
    const runs = db.prepare('SELECT api,status,COUNT(*) c FROM search_runs GROUP BY api,status').all();
    const cards = db.prepare('SELECT status,COUNT(*) c,COALESCE(SUM(hits),0) h FROM card_cache GROUP BY status').all();
    send(res, 200, { ok: true, quota: quotaSnapshot(db), runs, cards, demo: process.env.DEMO_MODE !== '0' });
  });

  app.get('/api/ics/:token', ({ params, res }) => {
    const token = process.env.ICS_TOKEN || 'demo';
    if (params.token !== token) return send(res, 403, 'forbidden', 'text/plain; charset=utf-8');
    const tasks = listOpenTasks(db).map((t) => getTask(db, t.id));
    send(res, 200, buildIcs(tasks), 'text/calendar; charset=utf-8');
  });

  app.get('/api/health', ({ res }) => send(res, 200, { ok: true, demo: process.env.DEMO_MODE !== '0' }));

  return app;
}
