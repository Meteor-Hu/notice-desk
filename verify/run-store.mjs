import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { parseNotice } from '../src/extract.js';
import { getOrCreateCard, parseRow, renderCard } from '../src/cardcache.js';
import { cacheKeyOf } from '../src/text.js';
import { saveParsed, getTask, nextTask, listOpenTasks, markDone } from '../src/store.js';
import { buildIcs } from '../src/ics.js';
import { quotaSnapshot } from '../src/quota.js';

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { results.push(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
}

const NOTICE = `下周课程的实验报告要在 12月8日 18:00 前提交到学习通。
同时请把选题表发到老师邮箱。`;

process.env.DEMO_MODE = '0';
process.env.QUOTA_ZHIHU_SEARCH = '10';
process.env.QUOTA_GLOBAL_SEARCH = '10';

await check('S1 解析 → 入库 → 能按优先级取出下一件事', async () => {
  const db = openDb(':memory:');
  const { tasks } = await parseNotice(NOTICE);
  const ids = saveParsed(db, NOTICE, tasks);
  assert.ok(ids.length >= 1);
  const next = nextTask(db);
  assert.ok(next && next.id);
  assert.ok(next.why, '应给出为什么是现在');
});

await check('S2 待确认字段随任务一起存取', async () => {
  const db = openDb(':memory:');
  const raw = '请大家尽快把材料交上来。';
  const { tasks } = await parseNotice(raw);
  const ids = saveParsed(db, raw, tasks);
  const t = getTask(db, ids[0]);
  // 必填字段已精简为仅「截止时间」，没线索的字段不再占位
  assert.ok(t.fields.length >= 1, '至少应有截止时间一项');
  assert.ok(t.fields.some((f) => f.field === 'time'), '截止时间必须存在');
  const pend = t.fields.filter((f) => f.state === 'unconfirmed');
  assert.ok(pend.every((f) => f.ask_text), '待确认项应有追问话术');
});

await check('S3 ICS 跳过待确认任务，正常任务带两个提醒', async () => {
  const db = openDb(':memory:');
  const t1 = { id: 1, title: '确定截止的任务', deadline_at: Date.now() + 864e5, why: '明天截止', fields: [] };
  const t2 = { id: 2, title: '没有截止时间的任务', deadline_at: null, why: '', fields: [] };
  const ics = buildIcs([t1, t2]);
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('UID:task-1@notice-desk'));
  assert.ok(!ics.includes('UID:task-2@notice-desk'), '待确认任务不得出现在日历里');
  assert.equal((ics.match(/BEGIN:VALARM/g) || []).length, 2);
});

await check('S4 打勾后从待办中消失', async () => {
  const db = openDb(':memory:');
  const { tasks } = await parseNotice(NOTICE);
  const ids = saveParsed(db, NOTICE, tasks);
  assert.ok(listOpenTasks(db).length >= 1);
  markDone(db, ids[0], '回执号 A123');
  const open = listOpenTasks(db);
  assert.ok(!open.some((t) => t.id === ids[0]));
});

await check('S5 同一任务二次取卡命中缓存，不触发检索', async () => {
  const db = openDb(':memory:');
  const task = { id: 1, title: '医保参保材料' };
  const a = await getOrCreateCard(db, task);
  assert.equal(a.source, 'live');
  const b = await getOrCreateCard(db, task);
  assert.equal(b.source, 'cache');
  const runs = db.prepare('SELECT COUNT(*) c FROM search_runs').get().c;
  assert.equal(runs, 2, '两次请求共 2 条运行记录');
});

await check('S6 卡片结构完整且每条都有链接', async () => {
  const db = openDb(':memory:');
  const { card } = await getOrCreateCard(db, { title: '材料办理' });
  assert.ok(Array.isArray(card.official) && Array.isArray(card.community));
  for (const g of [...card.official, ...card.community]) {
    assert.ok(/^https?:\/\//.test(g.url), `缺链接：${g.title}`);
    assert.ok(g.title && g.snippet !== undefined);
  }
});

await check('S7 额度快照可读', async () => {
  const db = openDb(':memory:');
  const q = quotaSnapshot(db);
  assert.ok(q.zhihu_search.limit > 0);
  assert.ok(typeof q.day === 'string');
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n合计 ${results.length} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
