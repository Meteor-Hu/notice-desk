import { spawnSync } from 'node:child_process';
import { consume } from './quota.js';

/**
 * 知乎开放平台调用封装。
 * 硬约束：必须用绝对路径调 CLI，不依赖 PATH 中的同名命令。
 */

const ALLOWED_BIN = /(zhihu-cli(\.exe)?|stub-cli\.mjs)$/i;

export function resolveBin() {
  const bin = process.env.ZHIHU_CLI_BIN;
  if (!bin) throw new Error('ZHIHU_CLI_BIN 未配置，无法定位 zhihu-cli');
  if (!ALLOWED_BIN.test(bin)) throw new Error(`拒绝执行非 zhihu-cli 二进制：${bin}`);
  return bin;
}

/**
 * 检索词 = 任务名 + 画像语境词 + 固定意图词。
 * 画像语境词（如「广东」「大学生」）紧跟任务名，让检索引擎优先匹配场景；
 * 地区为空时不注入地域词，避免瞎猜。
 */
export function buildQuery(task, terms = []) {
  const base = task.title || '任务';
  const ctx = (terms || []).filter(Boolean).join(' ');
  const q = ctx
    ? `${base} ${ctx} 怎么办理 需要什么材料`
    : `${base} 怎么办理 需要什么材料 注意事项`;
  return q.slice(0, 90);
}

function runOnce(sub, query) {
  const bin = resolveBin();
  const isNodeStub = bin.endsWith('.mjs');
  const cmd = isNodeStub ? process.execPath : bin;
  const argv = isNodeStub
    ? [bin, 'search', sub, '--query', query, '--count', '8']
    : ['search', sub, '--query', query, '--count', '8'];

  // 凭证传递：显式配置 ZHIHU_SECRET_SERVER 时注入；否则剥掉继承来的
  // ZHIHU_ACCESS_SECRET，让 CLI 自己去读系统凭据库。
  // 关键点：不能注入空字符串——那会让 CLI 认为"环境已设置但为空"，
  // 从而不再回落到凭据库。
  const childEnv = { ...process.env };
  if (process.env.ZHIHU_SECRET_SERVER) {
    childEnv.ZHIHU_ACCESS_SECRET = process.env.ZHIHU_SECRET_SERVER;
  } else {
    delete childEnv.ZHIHU_ACCESS_SECRET;
  }

  const t0 = Date.now();
  const r = spawnSync(cmd, argv, {
    timeout: Number(process.env.ZHIHU_TIMEOUT_MS || 20000),
    encoding: 'utf8',
    windowsHide: true,
    env: childEnv
  });

  const latency = Date.now() - t0;
  if (r.error) return { ok: false, latency, code: r.error.code || 'SPAWN_ERROR', items: [] };
  if (r.status !== 0) return { ok: false, latency, code: `EXIT_${r.status}`, items: [] };
  try {
    const data = JSON.parse(r.stdout);
    if (data.Code !== 0) return { ok: false, latency, code: `API_${data.Code}`, items: [] };
    return { ok: true, latency, items: data.Data?.Items || [] };
  } catch {
    return { ok: false, latency, code: 'BAD_JSON', items: [] };
  }
}

/** 带额度预检的调用：额度不足时不发请求，直接返回 quota 标记 */
export function search(db, sub, task) {
  const api = sub === 'zhihu' ? 'zhihu_search' : 'global_search';
  if (!consume(db, api)) return { ok: false, quota: true, code: 'QUOTA_EXHAUSTED', items: [] };
  const r = runOnce(sub, buildQuery(task, task.profileTerms || []));
  db.prepare(
    `INSERT INTO search_runs(cache_key,api,status,items,latency_ms,error_code,created_at)
     VALUES(?,?,?,?,?,?,?)`
  ).run(task.cacheKey || '', api, r.ok ? (r.items.length ? 'ok' : 'empty') : 'error', r.items.length, r.latency, r.code || null, Date.now());
  return r;
}
