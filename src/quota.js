const LIMITS = { zhihu_search: 10, global_search: 10 };

export function todayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function isSameDay(ts, now = Date.now()) {
  if (!ts) return false;
  return todayKey(new Date(ts)) === todayKey(new Date(now));
}

export function limitOf(api) {
  const raw = process.env[`QUOTA_${api.toUpperCase()}`];
  if (raw !== undefined && raw !== '') {
    const v = Number(raw);
    if (Number.isFinite(v) && v >= 0) return v;   // 允许显式配置为 0（测试与熔断用）
  }
  return LIMITS[api];
}

export function used(db, api, day = todayKey()) {
  const r = db.prepare('SELECT used FROM quota_ledger WHERE day=? AND api=?').get(day, api);
  return r ? r.used : 0;
}

export function remaining(db, api, day = todayKey()) {
  return Math.max(0, limitOf(api) - used(db, api, day));
}

/** 预扣一次额度；返回 false 表示余额不足，调用方不得发起请求 */
export function consume(db, api, day = todayKey()) {
  if (remaining(db, api, day) <= 0) return false;
  db.prepare(
    `INSERT INTO quota_ledger(day,api,used) VALUES(?,?,1)
     ON CONFLICT(day,api) DO UPDATE SET used = used + 1`
  ).run(day, api);
  return true;
}

export function quotaSnapshot(db) {
  return {
    zhihu_search: { used: used(db, 'zhihu_search'), limit: limitOf('zhihu_search') },
    global_search: { used: used(db, 'global_search'), limit: limitOf('global_search') },
    day: todayKey()
  };
}
