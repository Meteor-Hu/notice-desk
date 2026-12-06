/**
 * 本轮改进的验收：
 *  T 组 — 相对时间三档推算（改写决策 3）
 *  F 组 — 必填字段只保留截止时间
 *  C 组 — 确认 / 自填与排序
 */
import assert from 'node:assert/strict';
import { openDb } from '../src/db.js';
import { resolveRelative, parseClock, fmtDay } from '../src/relative.js';
import { parseChineseTime } from '../src/time.js';
import { parseNotice } from '../src/extract.js';
import { verifyTask, hasHint, REQUIRED_FIELDS } from '../src/evidence.js';
import { scoreTask, pickNext } from '../src/order.js';
import { saveParsed, getTask, pendingTimeTasks, confirmDeadline, nextTask } from '../src/store.js';
import { buildIcs } from '../src/ics.js';

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { results.push(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
}

// 固定基准：2026-12-05 为周六，避免测试随真实日期漂移
const SAT = new Date(2026, 11, 5, 10, 0, 0);
const MON = new Date(2026, 11, 7, 10, 0, 0);

/* ---------- T 组：三档推算 ---------- */

await check('T1 今天/明天/后天 正确推算', () => {
  assert.equal(fmtDay(new Date(resolveRelative('今天', SAT).at)), '12月5日(周六)');
  assert.equal(fmtDay(new Date(resolveRelative('明天', SAT).at)), '12月6日(周日)');
  assert.equal(fmtDay(new Date(resolveRelative('后天', SAT).at)), '12月7日(周一)');
  assert.equal(fmtDay(new Date(resolveRelative('大后天', SAT).at)), '12月8日(周二)');
});

await check('T2 下周X 落到下一周', () => {
  assert.equal(fmtDay(new Date(resolveRelative('下周一', SAT).at)), '12月14日(周一)');
  assert.equal(fmtDay(new Date(resolveRelative('下周三', SAT).at)), '12月16日(周三)');
  // 今天是周一时，下周一必须是 7 天后，不能是今天
  assert.equal(fmtDay(new Date(resolveRelative('下周一', MON).at)), '12月14日(周一)');
});

await check('T3 本周X / 裸写周X 取最近的将来', () => {
  assert.equal(fmtDay(new Date(resolveRelative('本周三', SAT).at)), '12月9日(周三)');
  assert.equal(fmtDay(new Date(resolveRelative('周一', SAT).at)), '12月7日(周一)');
  // 今天就是周六，裸写「周六」视为今天
  assert.equal(fmtDay(new Date(resolveRelative('周六', SAT).at)), '12月5日(周六)');
});

await check('T4 带时刻的相对时间保留时刻', () => {
  const r = resolveRelative('明天中午12点', SAT);
  const d = new Date(r.at);
  assert.equal(d.getDate(), 6);
  assert.equal(d.getHours(), 12);
  const r2 = resolveRelative('下周一下午3点', SAT);
  assert.equal(new Date(r2.at).getHours(), 15);
});

await check('T5 不带时刻默认当天 23:59', () => {
  const d = new Date(resolveRelative('明天', SAT).at);
  assert.equal(d.getHours(), 23);
  assert.equal(d.getMinutes(), 59);
});

await check('T6 模糊/远期落 ask 档，不推算', () => {
  for (const x of ['月底', '月末', '尽快', '尽早', '近期', '学期末', '期末']) {
    const r = resolveRelative(x, SAT);
    assert.equal(r.kind, 'ask', `${x} 应为 ask，实际 ${r.kind}`);
    assert.equal(r.at, null, `${x} 不应推算出时间`);
  }
});

await check('T7 无时间线索返回 none', () => {
  assert.equal(resolveRelative('记得多喝热水', SAT).kind, 'none');
  assert.equal(resolveRelative('', SAT).kind, 'none');
});

await check('T8 推算值带 basis 供用户核对', () => {
  const r = resolveRelative('下周一', SAT);
  assert.ok(r.basis && r.basis.includes('12月14日'), `basis 缺失：${r.basis}`);
});

await check('T9 parseChineseTime 输出三档 prec', () => {
  assert.equal(parseChineseTime('2026-12-05 18:00').prec, 'datetime');
  assert.equal(parseChineseTime('12月15日').prec, 'date');
  assert.equal(parseChineseTime('下周一').prec, 'inferred');
  assert.equal(parseChineseTime('月底').prec, 'ask');
  assert.equal(parseChineseTime('无关文字').prec, null);
});

await check('T10 parseClock 处理上下午', () => {
  assert.deepEqual(parseClock('下午2点'), { h: 14, m: 0 });
  assert.deepEqual(parseClock('中午12点'), { h: 12, m: 0 });
  assert.deepEqual(parseClock('18:30'), { h: 18, m: 30 });
  assert.equal(parseClock('没有时刻'), null);
});

/* ---------- F 组：必填字段精简 ---------- */

await check('F1 只有截止时间是必填项', () => {
  assert.deepEqual(REQUIRED_FIELDS, ['time']);
});

await check('F2 没线索的字段完全不出现', () => {
  const raw = '下周一前完成形势与政策的在线答题。';
  const v = verifyTask({ title: '完成在线答题', fields: {} }, raw, raw);
  const names = v.fields.map((f) => f.field);
  assert.ok(names.includes('time'), '截止时间必须保留');
  assert.ok(!names.includes('method'), `提交方式无线索不应出现：${names}`);
  assert.ok(!names.includes('place'), `地点无线索不应出现：${names}`);
});

await check('F3 有线索但抽取不准 → 保留并提示', () => {
  const raw = '请把材料交到辅导员办公室。';
  const v = verifyTask({ title: '交材料', fields: {} }, raw, raw);
  const names = v.fields.map((f) => f.field);
  assert.ok(names.includes('material'), '提到材料应保留该项');
  assert.ok(names.includes('place'), '提到办公室应保留该项');
  const mat = v.fields.find((f) => f.field === 'material');
  assert.equal(mat.state, 'unconfirmed');
  assert.ok(mat.ask_text, '应给出追问话术');
});

await check('F4 hasHint 判断正确', () => {
  assert.ok(hasHint('material', '需要身份证复印件'));
  assert.ok(hasHint('target', '提交到学习通'));
  assert.ok(hasHint('place', '在三教301开会'));
  assert.equal(hasHint('method', '明天交作业'), false);
});

await check('F5 整条通知：待确认项大幅减少', async () => {
  const notice = `1. 周三（12月10日）下午2点在三教301开班会。
2. 课程论文截止时间为12月12日23:59，提交到学习通。
3. 下周一前完成形势与政策的在线答题。`;
  const { tasks } = await parseNotice(notice);
  const quiz = tasks.find((t) => t.title.includes('答题'));
  assert.equal(quiz.unconfirmed, 0, `在线答题不应有待确认项，实际 ${quiz.unconfirmed}`);
  const meeting = tasks.find((t) => t.title.includes('班会'));
  assert.ok(meeting.unconfirmed <= 1, `班会待确认过多：${meeting.unconfirmed}`);
});

/* ---------- C 组：确认、自填与排序 ---------- */

await check('C1 绝对日期优先于同句中的相对词', async () => {
  const { tasks } = await parseNotice('周三（12月10日）下午2点在三教301开班会。');
  const t = tasks[0];
  const d = new Date(t.deadline_at);
  assert.equal(d.getDate(), 10, `应取 12月10日，实际 ${d.getDate()} 日`);
  assert.ok(['date', 'datetime'].includes(t.deadline_prec));
});

await check('C2 推算值参与排序，不再是待确认', async () => {
  const { tasks } = await parseNotice('下周一前完成在线答题。');
  const t = tasks[0];
  assert.equal(t.deadline_prec, 'inferred');
  assert.ok(t.deadline_at > 0, '推算值必须有时间戳');
  const s = scoreTask({ ...t });
  assert.ok(s.why.includes('推算'), `理由应说明是推算：${s.why}`);
});

await check('C3 ask 档不再霸占首位', () => {
  const now = Date.now();
  const vague = { id: 1, deadline_at: null, deadline_prec: 'ask', deadline_text: '月底', unconfirmed: 0 };
  const known = { id: 2, deadline_at: now + 8 * 24 * 3600e3, deadline_prec: 'datetime', unconfirmed: 0 };
  const picked = pickNext([vague, known], now);
  assert.equal(picked.t.id, 2, '已知时间的任务应排在前面');
});

await check('C4 逾期仍然最优先', () => {
  const now = Date.now();
  const over = { id: 1, deadline_at: now - 3600e3, deadline_prec: 'datetime', unconfirmed: 0 };
  const soon = { id: 2, deadline_at: now + 3600e3, deadline_prec: 'datetime', unconfirmed: 0 };
  assert.equal(pickNext([soon, over], now).t.id, 1);
});

await check('C5 pendingTimeTasks 列出需要定时间的任务', async () => {
  const db = openDb(':memory:');
  const raw = '1. 课程论文截止时间为12月12日23:59。\n2. 下周一前完成在线答题。\n3. 实习材料月底前交给辅导员。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  const pending = pendingTimeTasks(db);
  assert.equal(pending.length, 2, `应有 2 项待定，实际 ${pending.length}`);
  assert.equal(pending[0].deadline_prec, 'inferred', 'inferred 应排在 ask 之前');
  assert.equal(pending[1].deadline_prec, 'ask');
  // 绝对时间的那条不该出现
  assert.ok(!pending.some((t) => t.title.includes('论文')));
});

await check('C6 确认推算值 → 升级为 datetime 并可进日历', async () => {
  const db = openDb(':memory:');
  const raw = '下周一前完成在线答题。';
  const { tasks } = await parseNotice(raw);
  const ids = saveParsed(db, raw, tasks);
  const before = getTask(db, ids[0]);
  assert.equal(before.deadline_confirmed, 0);
  assert.ok(!buildIcs([before]).includes('BEGIN:VEVENT'), '未确认的推算值不得进日历');

  confirmDeadline(db, ids[0], { mode: 'accept' });
  const after = getTask(db, ids[0]);
  assert.equal(after.deadline_prec, 'datetime');
  assert.equal(after.deadline_confirmed, 1);
  assert.ok(buildIcs([after]).includes('BEGIN:VEVENT'), '确认后应可进日历');
});

await check('C7 自填日期覆盖推算值', async () => {
  const db = openDb(':memory:');
  const raw = '实习材料月底前交给辅导员。';
  const { tasks } = await parseNotice(raw);
  const ids = saveParsed(db, raw, tasks);
  assert.equal(getTask(db, ids[0]).deadline_at, null);

  const custom = new Date(2026, 11, 20, 18, 0, 0).getTime();
  confirmDeadline(db, ids[0], { mode: 'set', at: custom });
  const t = getTask(db, ids[0]);
  assert.equal(t.deadline_at, custom);
  assert.equal(t.deadline_prec, 'datetime');
  assert.equal(t.deadline_confirmed, 1);
});

await check('C8 非法时间被拒，不写坏数据', async () => {
  const db = openDb(':memory:');
  const raw = '实习材料月底前交给辅导员。';
  const { tasks } = await parseNotice(raw);
  const ids = saveParsed(db, raw, tasks);
  assert.equal(confirmDeadline(db, ids[0], { mode: 'set', at: NaN }), null);
  assert.equal(confirmDeadline(db, ids[0], { mode: 'accept' }), null, 'ask 档无推算值，accept 应失败');
  assert.equal(getTask(db, ids[0]).deadline_at, null, '失败后不得留下脏数据');
});

await check('C9 确认后排序与理由同步刷新', async () => {
  const db = openDb(':memory:');
  const raw = '下周一前完成在线答题。';
  const { tasks } = await parseNotice(raw);
  const ids = saveParsed(db, raw, tasks);
  const before = getTask(db, ids[0]).why;
  confirmDeadline(db, ids[0], { mode: 'accept' });
  const after = getTask(db, ids[0]).why;
  assert.notEqual(before, after, '理由应更新');
  assert.ok(!after.includes('推算'), `确认后不该再说是推算：${after}`);
});

await check('C10 首位任务是时间确定的那条', async () => {
  const db = openDb(':memory:');
  const raw = '1. 课程论文截止时间为12月12日23:59。\n2. 实习材料月底前交给辅导员。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  const next = nextTask(db);
  assert.ok(next.title.includes('论文'), `首位应是论文，实际 ${next.title}`);
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
const total = results.filter((r) => /^(PASS|FAIL)/.test(r)).length;
console.log(`\n合计 ${total} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
