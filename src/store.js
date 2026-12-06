import { tx } from './db.js';
import { scoreTask, pickNext } from './order.js';

export function insertNotice(db, rawText, source = 'paste') {
  const r = db.prepare('INSERT INTO notices(raw_text,source,created_at) VALUES(?,?,?)').run(rawText, source, Date.now());
  return Number(r.lastInsertRowid);
}

export function insertTask(db, noticeId, task) {
  const { score, why } = scoreTask(task);
  const r = db.prepare(
    `INSERT INTO tasks(notice_id,title,norm_key,deadline_at,deadline_prec,deadline_text,deadline_basis,deadline_confirmed,sort_score,why,created_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    noticeId,
    task.title,
    task.norm_key || task.title,
    task.deadline_at ?? null,
    task.deadline_prec ?? null,
    task.deadline_text ?? null,
    task.deadline_basis ?? null,
    // 原文写了绝对时间即视为已确认；推算值与 ask 档需用户点一下
    ['datetime', 'date'].includes(task.deadline_prec) ? 1 : 0,
    score,
    why,
    Date.now()
  );
  const id = Number(r.lastInsertRowid);

  for (const f of task.fields || []) {
    db.prepare(
      `INSERT OR REPLACE INTO task_fields(task_id,field,value,state,evidence,span_start,span_end,reason,ask_text)
       VALUES(?,?,?,?,?,?,?,?,?)`
    ).run(id, f.field, f.value ?? null, f.state, f.evidence ?? null, f.span?.start ?? null, f.span?.end ?? null, f.reason ?? null, f.ask_text ?? null);
  }
  for (const s of task.sub_deadlines || []) {
    db.prepare('INSERT INTO sub_deadlines(task_id,label,at,raw,seq) VALUES(?,?,?,?,?)').run(id, s.label, s.at ?? null, s.raw ?? null, s.seq);
  }
  return id;
}

export function saveParsed(db, rawText, tasks) {
  return tx(db, () => {
    const noticeId = insertNotice(db, rawText);
    return tasks.map((t) => insertTask(db, noticeId, t));
  });
}

export function getTask(db, id) {
  const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  if (!t) return null;
  const fields = db.prepare('SELECT * FROM task_fields WHERE task_id=?').all(id);
  const subs = db.prepare('SELECT * FROM sub_deadlines WHERE task_id=? ORDER BY at').all(id);
  return {
    ...t,
    unconfirmed: fields.filter((f) => f.state === 'unconfirmed').length,
    fields,
    sub_deadlines: subs
  };
}

export function listOpenTasks(db) {
  const rows = db.prepare('SELECT * FROM tasks WHERE done_at IS NULL').all();
  return rows.map((t) => {
    const fields = db.prepare('SELECT state FROM task_fields WHERE task_id=?').all(t.id);
    return { ...t, unconfirmed: fields.filter((f) => f.state === 'unconfirmed').length };
  });
}

export function nextTask(db) {
  const picked = pickNext(listOpenTasks(db));
  return picked ? getTask(db, picked.t.id) : null;
}

/**
 * 确认或改写截止时间。
 * mode='accept' 采纳推算值；mode='set' 用用户给的时间戳覆盖。
 * 确认后 prec 升级为 datetime，即可进日历、可触发提醒。
 */
export function confirmDeadline(db, id, { mode, at } = {}) {
  const t = db.prepare('SELECT * FROM tasks WHERE id=?').get(id);
  if (!t) return null;
  const next = mode === 'set' ? Number(at) : t.deadline_at;
  if (!Number.isFinite(next) || !next) return null;
  db.prepare(
    `UPDATE tasks SET deadline_at=?, deadline_prec='datetime', deadline_confirmed=1,
       deadline_basis=COALESCE(deadline_basis, ?) WHERE id=?`
  ).run(next, t.deadline_basis, id);
  const fresh = getTask(db, id);
  const { score, why } = scoreTask(fresh);
  db.prepare('UPDATE tasks SET sort_score=?, why=? WHERE id=?').run(score, why, id);
  return getTask(db, id);
}

/** 同一日历日的起止时间戳 */
function dayRange(ts) {
  const d = new Date(ts);
  const start = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  return { start, end: start + 864e5 - 1 };
}

/** 该任务是否只给了日期、没给具体时刻（落在 23:59 且 prec 为 date） */
export function isDateOnly(t) {
  if (!t || !t.deadline_at) return false;
  if (t.deadline_prec === 'ask') return false;
  const d = new Date(t.deadline_at);
  return d.getHours() === 23 && d.getMinutes() === 59;
}

/**
 * 找出「只有日期、没有时刻」且当天还有别的任务的情况。
 * 这种任务默认落在 23:59，会排到当天所有事情之后，顺序其实是错的，
 * 所以要立即请用户给个时刻，或者自己决定先后。
 * @returns {{task, sameDay:Array}[]}
 */
export function dateOnlyConflicts(db, ids = null) {
  const open = db.prepare('SELECT * FROM tasks WHERE done_at IS NULL AND deadline_at IS NOT NULL').all();
  const out = [];
  for (const t of open) {
    if (ids && !ids.includes(t.id)) continue;
    if (!isDateOnly(t)) continue;
    const { start, end } = dayRange(t.deadline_at);
    const sameDay = open.filter(
      (o) => o.id !== t.id && o.deadline_at >= start && o.deadline_at <= end
    );
    if (sameDay.length) {
      out.push({
        task: t,
        sameDay: sameDay.sort((a, b) => a.deadline_at - b.deadline_at)
      });
    }
  }
  return out;
}

/** 需要用户定日期或确认推算值的任务（贴完后的汇总卡用） */
export function pendingTimeTasks(db) {
  return db
    .prepare(
      `SELECT * FROM tasks WHERE done_at IS NULL AND deadline_confirmed=0
         AND (deadline_prec IN ('inferred','ask') OR deadline_prec IS NULL)
       ORDER BY CASE deadline_prec WHEN 'inferred' THEN 0 ELSE 1 END, id`
    )
    .all();
}

export function markDone(db, id, evidence = null) {
  db.prepare('UPDATE tasks SET done_at=?, evidence=? WHERE id=?').run(Date.now(), evidence, id);
}
