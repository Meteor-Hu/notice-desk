/**
 * 本轮改进的验收：
 *  H 组 — 具体时刻必须落到时刻，不能被吞成 23:59
 *  K 组 — 只有日期且当天有其他任务时，立即提示排序
 */
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { parseChineseTime } from '../src/time.js';
import { parseNotice } from '../src/extract.js';
import { saveParsed, listOpenTasks, dateOnlyConflicts, isDateOnly } from '../src/store.js';

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { results.push(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
}

const at = (ts) => new Date(ts);
const hm = (ts) => `${String(at(ts).getHours()).padStart(2, '0')}:${String(at(ts).getMinutes()).padStart(2, '0')}`;

/* ---------- H 组：时刻提取 ---------- */

await check('H1 日期与时刻被括号隔开时仍取到时刻', async () => {
  const { tasks } = await parseNotice('1. 周三（12月10日）下午2点在三教301开班会。');
  const t = tasks[0];
  assert.equal(t.deadline_prec, 'datetime');
  const d = at(t.deadline_at);
  assert.equal(d.getDate(), 10);
  assert.equal(d.getHours(), 14, `应为 14:00，实际 ${hm(t.deadline_at)}`);
});

await check('H2 只给了日期才用 23:59', async () => {
  const { tasks } = await parseNotice('1. 12月15日前交奖学金材料。');
  const t = tasks[0];
  assert.equal(t.deadline_prec, 'date');
  assert.equal(hm(t.deadline_at), '23:59');
});

await check('H3 相对日期 + 时刻正确拼接', async () => {
  const { tasks } = await parseNotice('1. 下周一上午10点交实验报告。');
  const t = tasks[0];
  assert.equal(t.deadline_prec, 'inferred');
  assert.equal(hm(t.deadline_at), '10:00');
  const d = at(t.deadline_at);
  assert.equal(d.getDay(), 1, '应落在周一');
});

await check('H4 明天中午12点 → 12:00 不是 23:59', async () => {
  const { tasks } = await parseNotice('1. 体测补测报名表明天中午12点截止。');
  assert.equal(hm(tasks[0].deadline_at), '12:00');
});

await check('H5 只有时刻没有日期 → 按今天解释，且需确认', async () => {
  const { tasks } = await parseNotice('1. 答辩18:30开始。');
  const t = tasks[0];
  assert.equal(t.deadline_prec, 'inferred');
  assert.ok(t.deadline_at > 0);
  assert.ok(t.deadline_basis, '应说明推算依据');
});

await check('H6 「8章」「30分钟」这类数字不算时刻', async () => {
  const { tasks } = await parseNotice('1. 下周一前完成形势与政策的在线答题，共8章，每章限时30分钟。');
  const t = tasks[0];
  assert.equal(hm(t.deadline_at), '23:59', `不该被 8/30 误导，实际 ${hm(t.deadline_at)}`);
});

await check('H7 parseChineseTime 直接验证各形态', () => {
  assert.equal(hm(parseChineseTime('12月10日下午2点').at), '14:00');
  assert.equal(hm(parseChineseTime('12月10日 14:00').at), '14:00');
  assert.equal(hm(parseChineseTime('12月10日').at), '23:59');
  assert.equal(hm(parseChineseTime('明天中午12点').at), '12:00');
  assert.equal(hm(parseChineseTime('下周一下午3点').at), '15:00');
  assert.equal(parseChineseTime('12月10日').prec, 'date');
});

await check('H8 时刻证据仍能在原文逐字定位', async () => {
  const raw = '1. 周三（12月10日）下午2点在三教301开班会。';
  const { tasks } = await parseNotice(raw);
  const timeField = tasks[0].fields.find((f) => f.field === 'time');
  assert.equal(timeField.state, 'confirmed');
  assert.ok(raw.includes(timeField.evidence), `证据不在原文：${timeField.evidence}`);
});

/* ---------- K 组：同日冲突 ---------- */

await check('K1 只有日期且当天有别的任务 → 报冲突', async () => {
  const db = openDb(':memory:');
  const raw = '1. 12月15日前交奖学金材料。\n2. 12月15日下午3点在二号会议室面试。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  const cf = dateOnlyConflicts(db);
  assert.equal(cf.length, 1, `应报 1 组冲突，实际 ${cf.length}`);
  assert.ok(cf[0].task.title.includes('奖学金'));
  assert.equal(cf[0].sameDay.length, 1);
  assert.equal(hm(cf[0].sameDay[0].deadline_at), '15:00');
});

await check('K2 只有日期但当天没有别的任务 → 不报冲突', async () => {
  const db = openDb(':memory:');
  const raw = '1. 12月15日前交奖学金材料。\n2. 12月20日交实习报告。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  assert.equal(dateOnlyConflicts(db).length, 0, '不同天不该报冲突');
});

await check('K3 时刻明确的不会被误报', async () => {
  const db = openDb(':memory:');
  const raw = '1. 12月15日下午3点面试。\n2. 12月15日晚上7点聚餐。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  assert.equal(dateOnlyConflicts(db).length, 0, '两条都有时刻，无需提示');
});

await check('K4 isDateOnly 判定正确', () => {
  assert.equal(isDateOnly({ deadline_at: new Date(2026, 11, 15, 23, 59).getTime(), deadline_prec: 'date' }), true);
  assert.equal(isDateOnly({ deadline_at: new Date(2026, 11, 15, 15, 0).getTime(), deadline_prec: 'datetime' }), false);
  assert.equal(isDateOnly({ deadline_at: null, deadline_prec: 'ask' }), false);
});

await check('K5 冲突只在本次贴入的任务中报（其它天的不打扰）', async () => {
  const db = openDb(':memory:');
  const first = '1. 12月15日前交奖学金材料。\n2. 12月15日下午3点面试。';
  const r1 = await parseNotice(first);
  const ids1 = saveParsed(db, first, r1.tasks);
  // 新贴一条与 12月15日无关的通知，不应该再弹旧的冲突
  const second = '1. 12月20日上午9点体检。';
  const r2 = await parseNotice(second);
  const ids2 = saveParsed(db, second, r2.tasks);
  const cf = dateOnlyConflicts(db, ids2);
  assert.equal(cf.length, 0, '不该重复提示旧冲突');
  // 但全量查询仍能看到
  assert.equal(dateOnlyConflicts(db).length, 1);
});

await check('K6 已完成的任务不参与冲突计算', async () => {
  const db = openDb(':memory:');
  const raw = '1. 12月15日前交奖学金材料。\n2. 12月15日下午3点面试。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  const all = listOpenTasks(db);
  const interview = all.find((t) => t.title.includes('面试'));
  db.prepare('UPDATE tasks SET done_at=? WHERE id=?').run(Date.now(), interview.id);
  assert.equal(dateOnlyConflicts(db).length, 0, '同天另一件已完成，就不算冲突');
});

await check('K7 同一天三件：只给日期的那件配对全部兄弟任务', async () => {
  const db = openDb(':memory:');
  const raw = '1. 12月15日交材料。\n2. 12月15日下午2点开会。\n3. 12月15日下午4点面试。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  const cf = dateOnlyConflicts(db);
  assert.equal(cf.length, 1);
  assert.equal(cf[0].sameDay.length, 2, `应带上两个同天任务，实际 ${cf[0].sameDay.length}`);
  // 兄弟任务按时间升序，方便用户判断先后
  assert.ok(cf[0].sameDay[0].deadline_at < cf[0].sameDay[1].deadline_at);
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
const total = results.filter((r) => /^(PASS|FAIL)/.test(r)).length;
console.log(`\n合计 ${total} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
