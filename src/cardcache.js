import { cacheKeyOf, stripUtm } from './text.js';
import { search } from './zhihu.js';
import { remaining, isSameDay } from './quota.js';
import { getProfile, profileKeyPart, profileTerms } from './profile.js';
import { classify } from './sources.js';

/**
 * 踩坑卡缓存层：踩坑卡的唯一出口。
 * 硬约束：命中缓存时不得调用任何搜索接口。
 * 决策 2：DEMO_MODE 默认开启（未设置时按 1 处理），未命中即返回空卡，绝不搜索。
 * 决策 1：status='quota_exhausted' 允许跨天重建一次；status='ok' 永不重建。
 */

const inflight = new Map();

export function isDemoMode() {
  const v = process.env.DEMO_MODE;
  return v === undefined ? true : v !== '0';
}

function cut(s, n = 200) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n)}…` : t;
}

export function renderGroup(items, limit = 3) {
  return (items || [])
    .filter((i) => i && i.Url && String(i.Url).startsWith('http'))
    .slice(0, limit)
    .map((i) => ({
      title: String(i.Title || '').trim() || '无标题',
      snippet: cut(i.ContentText),
      url: stripUtm(i.Url),
      host: (() => { try { return new URL(i.Url).hostname; } catch { return ''; } })(),
      author: i.AuthorName || '',
      votes: Number(i.VoteUpCount) || 0
    }));
}

/**
 * 卡片内容 = 官方口径 + 社区经验。
 * 官方组只认 .gov.cn / .edu.cn；律师引流站、文档售卖站等一律降级进社区经验。
 * 两组跨组按 url 去重，官方优先占位；组内按画像语境词命中数排序。
 */
export function renderCard(zhihuItems, webItems, terms = []) {
  const zhihu = renderGroup(zhihuItems, 10);
  const web = renderGroup(webItems, 10);
  const { official, community, dropped } = classify(zhihu, web, terms, 3);
  return {
    official,
    community,
    terms,
    dropped,
    builtAt: Date.now()
  };
}

export function getCardRow(db, key) {
  return db.prepare('SELECT * FROM card_cache WHERE cache_key=?').get(key);
}

export function parseRow(row) {
  if (!row) return null;
  let payload = {};
  try { payload = JSON.parse(row.payload); } catch {}
  return {
    key: row.cache_key,
    title: row.title,
    status: row.status,
    hits: row.hits,
    quotaCost: row.quota_cost,
    builtAt: row.built_at,
    ...payload
  };
}

function bumpHit(db, row) {
  db.prepare('UPDATE card_cache SET hits = hits + 1, last_hit_at=? WHERE cache_key=?').run(Date.now(), row.cache_key);
  return { card: parseRow({ ...row, hits: row.hits + 1 }), source: 'cache' };
}

function save(db, key, title, status, payload, quotaCost) {
  db.prepare(
    `INSERT INTO card_cache(cache_key,title,payload,status,hits,quota_cost,built_at,last_hit_at)
     VALUES(?,?,?,?,0,?,?,NULL)
     ON CONFLICT(cache_key) DO UPDATE SET title=excluded.title,payload=excluded.payload,
       status=excluded.status,quota_cost=excluded.quota_cost,built_at=excluded.built_at`
  ).run(key, title, JSON.stringify(payload), status, quotaCost, Date.now());
  return getCardRow(db, key);
}

function emptyCard(task, key, status, message) {
  return {
    card: {
      key,
      title: task.title,
      status,
      message,
      official: [],
      community: [],
      builtAt: Date.now()
    },
    source: 'none'
  };
}

function buildCard(db, task, key, terms) {
  const title = task.title;

  if (isDemoMode()) {
    return emptyCard(task, key, 'demo', '演示模式未包含该任务，未发起检索');
  }

  if (remaining(db, 'zhihu_search') <= 0 || remaining(db, 'global_search') <= 0) {
    const row = save(db, key, title, 'quota_exhausted', { message: '今日检索额度已用完，明天自动恢复' }, 0);
    return { card: parseRow(row), source: 'quota' };
  }

  const payloadTask = { ...task, cacheKey: key, profileTerms: terms };
  const z = search(db, 'zhihu', payloadTask);
  const g = search(db, 'global', payloadTask);
  const cost = (z.ok ? 1 : 0) + (g.ok ? 1 : 0);

  if (!z.ok && !g.ok) {
    const row = save(db, key, title, 'error', { message: '检索失败，可重试一次', code: z.code || g.code }, cost);
    return { card: parseRow(row), source: 'error' };
  }

  const payload = renderCard(z.ok ? z.items : [], g.ok ? g.items : [], terms);
  const partial = !z.ok || !g.ok;
  const empty = payload.official.length === 0 && payload.community.length === 0;
  const status = empty ? 'empty' : 'ok';
  payload.partial = partial;
  payload.missing = partial ? (!z.ok ? 'zhihu' : 'web') : null;

  const row = save(db, key, title, status, payload, cost);
  return { card: parseRow(row), source: 'live' };
}

/**
 * 唯一出卡入口。
 * @returns {Promise<{card:object, source:'cache'|'live'|'none'|'quota'|'error'}>}
 */
export function getOrCreateCard(db, task, profileOverride = null) {
  // 画像参与缓存键（决策 A）：同地区共享，跨地区各存各的
  const profile = profileOverride || getProfile(db);
  const terms = profileTerms(profile);
  const key = cacheKeyOf(task.title, profileKeyPart(profile));
  const row = getCardRow(db, key);

  if (row) {
    const quotaStale = row.status === 'quota_exhausted' && !isSameDay(row.built_at);
    if (!quotaStale) return Promise.resolve(bumpHit(db, row));
    // 跨天的额度占位：允许重建一次（决策 1）
  }

  if (inflight.has(key)) return inflight.get(key);

  // 注意：必须先把 promise 放进 map，再启动执行体。
  // 若用立即执行的 async 函数，同步完成的路径会在 inflight.set 之前就 delete，
  // 留下一个永不清理的已决 promise，后续请求会拿到过期卡片。
  const p = Promise.resolve()
    .then(() => {
      // double-check：并发竞争失败者直接复用结果
      const again = getCardRow(db, key);
      if (again && again.status !== 'quota_exhausted') return bumpHit(db, again);
      return buildCard(db, task, key, terms);
    })
    .finally(() => inflight.delete(key));

  inflight.set(key, p);
  return p;
}

/** 仅供测试观察 */
export function _inflightSize() {
  return inflight.size;
}
