import assert from 'node:assert/strict';
import { parseNotice, ruleExtract } from '../src/extract.js';
import { extractSubDeadlines, shouldShowTimeline } from '../src/subdeadlines.js';
import { scoreTask, pickNext } from '../src/order.js';
import { verifyTask } from '../src/evidence.js';

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { results.push(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
}

const NOTICE_8 = `本周药理学作业已发布，共八章。
第一章 18:00 截止，第二章 18:02 截止，第三章 18:04 截止，第四章 18:06 截止，
第五章 18:08 截止，第六章 18:10 截止，第七章 18:12 截止，第八章 18:14 截止。
请在规定时间内完成并提交，逾期不予补交。`;

const NOTICE_VAGUE = '请大家尽快把材料交上来，具体时间和方式后面通知。';

await check('L1 8 章作业能还原多个截止点', () => {
  const subs = extractSubDeadlines(NOTICE_8);
  assert.ok(subs.length >= 8, `识别到 ${subs.length} 个，期望 >= 8`);
  assert.ok(shouldShowTimeline(subs));
  const sorted = [...subs].sort((a, b) => a.at - b.at);
  assert.deepEqual(subs.map((s) => s.at), sorted.map((s) => s.at), '应按时间升序');
  const hours = subs.map((s) => new Date(s.at).getHours());
  assert.ok(hours.every((h) => h === 18), '全部应落在 18 点');
});

await check('L2 单截止点不展示时间轴', () => {
  const subs = extractSubDeadlines('请周五前提交实验报告。');
  assert.equal(shouldShowTimeline(subs), false);
});

await check('L3 「尽快交材料」→ 落 ask 档，等用户设日期', async () => {
  const { tasks } = await parseNotice(NOTICE_VAGUE);
  assert.ok(tasks.length >= 1);
  const t = tasks[0];
  assert.equal(t.deadline_at, null, '模糊时间不得凭空推算');
  assert.equal(t.deadline_prec, 'ask');
});

await check('L4 有指代的相对时间被推算，并保留原文供核对', async () => {
  const { tasks } = await parseNotice('请在本周五前把报名表交到学院办公室。');
  const t = tasks[0];
  assert.equal(t.deadline_prec, 'inferred');
  assert.ok(t.deadline_at > 0, '应推算出具体日期以参与排序');
  assert.ok(String(t.deadline_text).includes('周'), `原文应保留：${t.deadline_text}`);
  assert.ok(t.deadline_basis, '应给出推算依据');
});

await check('L5 编造依据被拦截', () => {
  const raw = '请大家尽快交材料。';
  const v = verifyTask({
    title: '交材料',
    fields: { time: { value: '2026-12-05 18:00', evidence: '截止周五18点' } }
  }, raw);
  const time = v.fields.find((f) => f.field === 'time');
  assert.equal(time.state, 'unconfirmed');
  assert.ok(v.unconfirmed >= 1);
});

await check('L6 排序：逾期最优先', () => {
  const now = Date.now();
  const a = { id: 1, deadline_at: now - 3 * 3600e3, unconfirmed: 0 };
  const b = { id: 2, deadline_at: now + 48 * 3600e3, unconfirmed: 0 };
  const picked = pickNext([a, b], now);
  assert.equal(picked.t.id, 1);
  assert.equal(picked.s.why.length > 0, true);
});

await check('L7 排序：推算出的近期截止排在远期绝对时间之前', () => {
  const now = Date.now();
  const soonInferred = { id: 1, deadline_at: now + 2 * 24 * 3600e3, deadline_prec: 'inferred', unconfirmed: 0 };
  const far = { id: 2, deadline_at: now + 30 * 24 * 3600e3, deadline_prec: 'datetime', unconfirmed: 0 };
  assert.equal(pickNext([far, soonInferred], now).t.id, 1, '推算值也按紧迫度排序');

  // 说不清时间的不插队
  const vague = { id: 3, deadline_at: null, deadline_prec: 'ask', unconfirmed: 0 };
  assert.equal(pickNext([vague, far], now).t.id, 2, 'ask 档应排在已知时间之后');
});

await check('L8 规则抽取能识别动作句', () => {
  const out = ruleExtract('明天前在学习通提交实验报告。请把报名表发到指定邮箱。');
  assert.ok(out.length >= 1);
  assert.ok(out.every((t) => t.title && t.fields));
});

await check('L9 已完成任务不参与排序', () => {
  const picked = pickNext([{ id: 1, done_at: Date.now(), deadline_at: Date.now() }]);
  assert.equal(picked, null);
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n合计 ${results.length} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
