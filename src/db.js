import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export const DDL = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS notices (
  id INTEGER PRIMARY KEY, raw_text TEXT NOT NULL, source TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, notice_id INTEGER NOT NULL REFERENCES notices(id),
  title TEXT NOT NULL, norm_key TEXT NOT NULL,
  deadline_at INTEGER, deadline_prec TEXT, deadline_text TEXT,
  deadline_basis TEXT, deadline_confirmed INTEGER NOT NULL DEFAULT 0,
  sort_score REAL NOT NULL DEFAULT 0, why TEXT,
  done_at INTEGER, evidence TEXT, created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tasks_open ON tasks(done_at, deadline_at);
CREATE TABLE IF NOT EXISTS task_fields (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  field TEXT NOT NULL, value TEXT, state TEXT NOT NULL, evidence TEXT,
  span_start INTEGER, span_end INTEGER, reason TEXT, ask_text TEXT,
  UNIQUE(task_id, field)
);
CREATE TABLE IF NOT EXISTS search_runs (
  id INTEGER PRIMARY KEY, cache_key TEXT NOT NULL, api TEXT NOT NULL,
  status TEXT NOT NULL, items INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER, error_code TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS card_cache (
  cache_key TEXT PRIMARY KEY, title TEXT NOT NULL, payload TEXT NOT NULL,
  status TEXT NOT NULL, hits INTEGER NOT NULL DEFAULT 0,
  quota_cost INTEGER NOT NULL DEFAULT 0, built_at INTEGER NOT NULL, last_hit_at INTEGER
);
CREATE TABLE IF NOT EXISTS quota_ledger (
  day TEXT NOT NULL, api TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, api)
);
CREATE TABLE IF NOT EXISTS sub_deadlines (
  id INTEGER PRIMARY KEY, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  label TEXT NOT NULL, at INTEGER, raw TEXT, seq INTEGER NOT NULL
);
`;

export function openDb(path = process.env.DB_PATH || 'data/app.db') {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(DDL);
  return db;
}

/** 支持回调式事务，异常自动回滚 */
export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch {}
    throw e;
  }
}
