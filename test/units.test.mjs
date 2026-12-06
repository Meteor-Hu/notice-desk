import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTitle, cacheKeyOf, stripUtm } from '../src/text.js';
import { parseChineseTime } from '../src/time.js';
import { verifyField, findEvidence } from '../src/evidence.js';

test('T3 归一化：章节序号被去掉', () => {
  assert.equal(normalizeTitle('药理学第3章作业'), normalizeTitle('药理学作业'));
  assert.equal(cacheKeyOf('药理学第3章作业'), cacheKeyOf('药理学作业'));
  assert.equal(normalizeTitle('作业（3）'), '作业');
  // 「提交」是动作词，不参与缓存键
  assert.equal(normalizeTitle('实习 材料 提交'), '实习材料');
  // 时间修饰与敬语同样不参与，让同类任务共享卡片
  assert.equal(cacheKeyOf('在 12月8日 18:00 前完成医保参保材料'), cacheKeyOf('医保参保材料提交'));
});

test('T4 不同任务名 → 不同缓存键', () => {
  assert.notEqual(cacheKeyOf('医保参保材料'), cacheKeyOf('实验报告提交'));
});

test('stripUtm 去掉追踪参数', () => {
  assert.equal(
    stripUtm('https://zhuanlan.zhihu.com/p/1?utm_medium=openapi_platform&utm_source=x'),
    'https://zhuanlan.zhihu.com/p/1'
  );
});

test('T6 相对时间分档：有指代则推算，模糊则待设定', () => {
  // 规则已更新：有明确指代的相对时间按当前日期推算，参与排序
  const r = parseChineseTime('周五前交');
  assert.equal(r.prec, 'inferred');
  assert.ok(r.at > 0, '应推算出时间戳');
  assert.equal(r.text, '周五');
  assert.ok(r.basis, '应给出推算依据供用户核对');

  // 模糊或远期仍不推算，交给用户设日期
  const vague = parseChineseTime('月底前交');
  assert.equal(vague.prec, 'ask');
  assert.equal(vague.at, null);
});

test('绝对时间解析', () => {
  const a = parseChineseTime('2026-12-05 18:00');
  assert.equal(a.prec, 'datetime');
  assert.equal(new Date(a.at).getHours(), 18);

  const b = parseChineseTime('12月5日');
  assert.equal(b.prec, 'date');
  const bd = new Date(b.at);
  assert.equal(bd.getMonth() + 1, 12);
  assert.equal(bd.getDate(), 5);

  const c = parseChineseTime('12月5日 18点交');
  assert.equal(c.prec, 'datetime');
  assert.equal(new Date(c.at).getHours(), 18);
});

test('T5 编造依据 → 降级为待确认', () => {
  const raw = '下周把材料交到学院办公室。';
  const f = verifyField('time', '2026-12-05 18:00', '截止时间是周五18点', raw);
  assert.equal(f.state, 'unconfirmed');
  assert.equal(f.value, null);
  assert.ok(f.reason.includes('拒绝采信'));
});

test('有依据 → 已确认，并能给出原文偏移', () => {
  const raw = '请在 12月5日 18:00 前提交实验报告。';
  const f = verifyField('time', '12月5日 18:00', '12月5日 18:00', raw);
  assert.equal(f.state, 'confirmed');
  assert.equal(f.parsed.prec, 'datetime');
  assert.equal(raw.slice(f.span.start, f.span.end), '12月5日 18:00');
});

test('证据中的空白差异仍可定位', () => {
  const raw = '请 在 12月 5日 前提交';
  const span = findEvidence(raw, '12月5日');
  assert.ok(span, '去掉空白后应能匹配');
  assert.ok(raw.slice(span.start, span.end).replace(/\s/g, '') === '12月5日');
});

test('缺字段 → 待确认并给出追问话术', () => {
  const f = verifyField('material', null, null, '请尽快交材料');
  assert.equal(f.state, 'unconfirmed');
  assert.ok(f.ask_text.includes('材料'));
});

test('时间字段有值但无法解析 → 待确认', () => {
  const f = verifyField('time', '大概吧', '大概吧', '交个大概吧');
  assert.equal(f.state, 'unconfirmed');
});
