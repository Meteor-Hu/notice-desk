/**
 * 本轮改进的验收：
 *  D 组 — 低质域名黑名单（付费墙 / 引流站直接丢弃）
 *  N 组 — 整条群通知的分条、任务抽取与截止日期识别
 */
import assert from 'node:assert/strict';
import { isDroppedHost, isDroppedUrl, classify } from '../src/sources.js';
import { segment, hasNumberedList, stripNumberHead } from '../src/segment.js';
import { parseNotice, ruleExtract, titleOf, extractPlace } from '../src/extract.js';

const results = [];
async function check(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { results.push(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
}

/* ---------- D 组：黑名单 ---------- */

await check('D1 付费文档站判为丢弃', () => {
  for (const h of ['max.book118.com', 'book118.com', 'wenku.baidu.com', 'doc88.com', 'renrendoc.com']) {
    assert.ok(isDroppedHost(h), `应丢弃：${h}`);
  }
});

await check('D2 律师引流站判为丢弃', () => {
  for (const h of ['www.lawtime.cn', 'www.findlaw.cn', 'm.66law.cn', '66law.cn', 'hualv.com']) {
    assert.ok(isDroppedHost(h), `应丢弃：${h}`);
  }
});

await check('D3 正常来源不被误杀', () => {
  for (const h of ['zhuanlan.zhihu.com', 'www.zhihu.com', 'ggy.scnu.edu.cn',
                   'ylbz.yn.gov.cn', 'gdut.edu.cn', 'm.163.com']) {
    assert.equal(isDroppedHost(h), false, `不应丢弃：${h}`);
  }
});

await check('D4 黑名单条目不进任何分组，并计入 dropped', () => {
  const web = [
    { title: '付费文档', snippet: 'x', url: 'https://max.book118.com/html/a.shtm' },
    { title: '律师站', snippet: 'y', url: 'https://www.lawtime.cn/q/1' },
    { title: '华南师大通知', snippet: 'z', url: 'https://ggy.scnu.edu.cn/info/1' }
  ];
  const zh = [{ title: '知乎经验', snippet: 'w', url: 'https://zhuanlan.zhihu.com/p/1' }];
  const { official, community, dropped } = classify(zh, web);
  assert.equal(dropped, 2, `应丢弃 2 条，实际 ${dropped}`);
  const all = [...official, ...community].map((x) => x.url).join(' ');
  assert.ok(!all.includes('book118'), '付费站不得出现');
  assert.ok(!all.includes('lawtime'), '引流站不得出现');
  assert.equal(official.length, 1);
  assert.equal(community.length, 1);
});

await check('D5 子域名也受黑名单约束', () => {
  assert.ok(isDroppedUrl('https://doc.mbalib.com/view/x.html'));
  assert.ok(isDroppedUrl('https://m.66law.cn/a/b.html'));
});

/* ---------- N 组：整条通知解析 ---------- */

const NOTICE = `@全体成员 本周事项汇总，请仔细阅读：
1. 周三（12月10日）下午2点在三教301开班会，全体必须参加，请提前10分钟到场。
2. 《马克思主义基本原理》课程论文截止时间为12月12日23:59，提交到学习通，逾期系统关闭。
3. 奖学金申请材料请在12月15日前交到辅导员办公室，需要身份证复印件、成绩单和获奖证书。
4. 下周一前完成形势与政策的在线答题，共8章，每章限时30分钟。
5. 体测补测报名表明天中午12点截止，没报的同学抓紧。`;

await check('N1 识别编号列表并切出 5 条', () => {
  assert.ok(hasNumberedList(NOTICE));
  const segs = segment(NOTICE);
  assert.equal(segs.length, 5, `应切出 5 条，实际 ${segs.length}`);
  assert.ok(!segs[0].text.startsWith('1.'), '序号前缀应被剥掉');
});

await check('N2 五条任务全部抽出，一条不漏', async () => {
  const { tasks } = await parseNotice(NOTICE);
  assert.equal(tasks.length, 5, `应抽出 5 个任务，实际 ${tasks.length}`);
});

await check('N3 标题可读：不含序号、时间与碎片', async () => {
  const { tasks } = await parseNotice(NOTICE);
  for (const t of tasks) {
    assert.ok(t.title.length >= 4, `标题过短：${t.title}`);
    assert.ok(!/^\d+[.、]/.test(t.title), `标题含序号：${t.title}`);
    assert.ok(!/^\s*(?:到|在|前|交到)/.test(t.title), `标题是碎片：${t.title}`);
    assert.ok(!/截止时间为/.test(t.title), `标题含残渣：${t.title}`);
  }
  // 课程论文那条必须带上主体，不能只剩「到学习通」
  const paper = tasks.find((t) => t.title.includes('论文'));
  assert.ok(paper, '应有论文任务');
  assert.ok(paper.title.length > 6, `论文标题过碎：${paper.title}`);
});

await check('N4 绝对截止日期被正确识别', async () => {
  const { tasks } = await parseNotice(NOTICE);
  const paper = tasks.find((t) => t.title.includes('论文'));
  assert.equal(paper.deadline_prec, 'datetime');
  const d = new Date(paper.deadline_at);
  assert.equal(d.getMonth() + 1, 12);
  assert.equal(d.getDate(), 12);
  assert.equal(d.getHours(), 23);
  assert.equal(d.getMinutes(), 59);

  const schol = tasks.find((t) => t.title.includes('奖学金'));
  assert.ok(['date', 'datetime'].includes(schol.deadline_prec));
  assert.equal(new Date(schol.deadline_at).getDate(), 15);
});

await check('N5 「下周一」被推算成具体日期并保留原文', async () => {
  const { tasks } = await parseNotice(NOTICE);
  const quiz = tasks.find((t) => t.title.includes('答题'));
  assert.equal(quiz.deadline_prec, 'inferred', '有明确指代应推算');
  assert.ok(quiz.deadline_at > 0, '应得到具体时间戳，才能参与排序');
  assert.ok(String(quiz.deadline_text).includes('周'), `原文应保留：${quiz.deadline_text}`);
  assert.ok(quiz.deadline_basis && quiz.deadline_basis.includes('周一'), `应给出推算依据：${quiz.deadline_basis}`);
});

await check('N6 关键字段被抽出：平台 / 材料 / 地点', async () => {
  const { tasks } = await parseNotice(NOTICE);
  const val = (t, f) => t.fields.find((x) => x.field === f && x.state === 'confirmed')?.value;

  const paper = tasks.find((t) => t.title.includes('论文'));
  assert.equal(val(paper, 'target'), '学习通');

  const meeting = tasks.find((t) => t.title.includes('班会'));
  assert.equal(val(meeting, 'place'), '三教301', `地点应为三教301，实际 ${val(meeting, 'place')}`);

  const schol = tasks.find((t) => t.title.includes('奖学金'));
  assert.equal(val(schol, 'place'), '辅导员办公室');
});

await check('N7 地点抽取不吞时间状语与引导词', () => {
  assert.equal(extractPlace('周三（12月10日）下午2点在三教301开班会'), '三教301');
  assert.equal(extractPlace('奖学金申请材料请在12月15日前交到辅导员办公室'), '辅导员办公室');
  assert.equal(extractPlace('在二号会议室开会'), '二号会议室');
  assert.equal(extractPlace('提交到学习通'), null, '平台不是地点');
});

await check('N8 所有已确认字段的证据都能在原文逐字定位', async () => {
  const { tasks } = await parseNotice(NOTICE);
  for (const t of tasks) {
    for (const f of t.fields) {
      if (f.state !== 'confirmed') continue;
      assert.ok(f.evidence, `${t.title}/${f.field} 缺证据`);
      assert.ok(NOTICE.includes(f.evidence), `证据不在原文：${f.field}=${f.evidence}`);
    }
  }
});

await check('N9 无编号的多行通知也能分条', async () => {
  const plain = `各位同学：\n明天下午交体检表到医务室。\n本周五前完成在线答题。`;
  const { tasks } = await parseNotice(plain);
  assert.ok(tasks.length >= 2, `应至少抽出 2 条，实际 ${tasks.length}`);
  assert.ok(tasks.some((t) => t.title.includes('体检表')), '应识别体检表任务');
});

await check('N10 单句通知仍然可用（不回归）', async () => {
  const { tasks } = await parseNotice('请在 12月9日 10:00 前完成实验报告提交，交到学习通。');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].deadline_prec, 'datetime');
  assert.ok(tasks[0].title.includes('实验报告'));
});

await check('N11 八章作业的多截止点仍然成立（C 不回归）', async () => {
  const eight = `本周药理学作业共八章。第一章 18:00 截止，第二章 18:02 截止，第三章 18:04 截止，第四章 18:06 截止，第五章 18:08 截止，第六章 18:10 截止，第七章 18:12 截止，第八章 18:14 截止。`;
  const { tasks } = await parseNotice(eight);
  assert.ok(tasks.some((t) => t.sub_deadlines.length >= 8), '应还原 8 个子截止点');
});

await check('N12 纯噪声通知不产生幻觉任务', async () => {
  const { tasks } = await parseNotice('大家周末愉快，记得多喝热水。');
  for (const t of tasks) {
    assert.equal(t.deadline_at, null, '不得凭空造出截止时间');
  }
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
const total = results.filter((r) => /^(PASS|FAIL)/.test(r)).length;
console.log(`\n合计 ${total} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
