/**
 * 本轮改进的验收：
 *  P 组 — 域名白名单与分组顺序
 *  Q 组 — 检索词注入画像语境词
 *  R 组 — 画像进缓存键（决策 A）
 */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from '../src/db.js';
import { cacheKeyOf } from '../src/text.js';
import { buildQuery } from '../src/zhihu.js';
import { isOfficialHost, isOfficialUrl, classify, relevance } from '../src/sources.js';
import { getProfile, setProfile, profileKeyPart, profileTerms, DEFAULT_PROFILE } from '../src/profile.js';
import { getOrCreateCard, renderCard } from '../src/cardcache.js';

const STUB = fileURLToPath(new URL('../test/stub-cli.mjs', import.meta.url));
const results = [];

function setup(env = {}) {
  const log = join(tmpdir(), `prof-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(log, '');
  process.env.ZHIHU_CLI_BIN = STUB;
  process.env.STUB_LOG = log;
  process.env.DEMO_MODE = '0';
  process.env.QUOTA_ZHIHU_SEARCH = '10';
  process.env.QUOTA_GLOBAL_SEARCH = '10';
  delete process.env.STUB_MODE;
  Object.assign(process.env, env);
  return openDb(':memory:');
}

async function check(name, fn) {
  try { await fn(); results.push(`PASS  ${name}`); }
  catch (e) { results.push(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`); }
}

/* ---------- P 组：白名单 ---------- */

await check('P1 只认 .gov.cn / .edu.cn 为官方', () => {
  for (const h of ['gzjkq.ganzhou.gov.cn', 'ai.wzu.edu.cn', 'gov.cn', 'edu.cn', 'www.moe.gov.cn']) {
    assert.ok(isOfficialHost(h), `应判为官方：${h}`);
  }
});

await check('P2 律师引流站与文档站不算官方', () => {
  for (const h of ['www.lawtime.cn', 'www.findlaw.cn', 'max.book118.com', 'zhuanlan.zhihu.com',
                   'fake-gov.cn.evil.com', 'notgov.cn.example.net', 'xxgov.cn']) {
    assert.equal(isOfficialHost(h), false, `不应判为官方：${h}`);
  }
});

await check('P3 真实抓到的 6 个域名分级正确', () => {
  const real = {
    'https://gzjkq.ganzhou.gov.cn/a': true,
    'https://ai.wzu.edu.cn/info/1': true,
    'https://i.wzbc.edu.cn/Art/1': true,
    'https://www.lawtime.cn/wenda/q_1.html': false,
    'https://www.findlaw.cn/wenda/q_2.html': false,
    'https://max.book118.com/html/x.shtm': false
  };
  for (const [u, want] of Object.entries(real)) {
    assert.equal(isOfficialUrl(u), want, `${u} 期望 official=${want}`);
  }
});

await check('P4 非白名单的普通站点降级进社区经验（黑名单站除外）', () => {
  const web = [
    // 律师引流站已进黑名单，由 run-notice.mjs 的 D 组负责；这里用普通资讯站
    { title: '资讯站说明', snippet: 'x', url: 'https://m.163.com/news/1.html' },
    { title: '赣州经开区指南', snippet: 'y', url: 'https://gzjkq.ganzhou.gov.cn/a' }
  ];
  const zh = [{ title: '知乎经验', snippet: 'z', url: 'https://zhuanlan.zhihu.com/p/1' }];
  const { official, community } = classify(zh, web);
  assert.deepEqual(official.map((x) => x.url), ['https://gzjkq.ganzhou.gov.cn/a']);
  assert.ok(community.some((x) => x.url.includes('163.com')), '普通资讯站应落社区经验');
  assert.ok(community.some((x) => x.url.includes('zhihu')), '知乎结果应落社区经验');
});

await check('P5 跨组按 url 去重，官方优先占位', () => {
  const dup = 'https://ai.wzu.edu.cn/info/1';
  const { official, community } = classify(
    [{ title: 'A', snippet: '', url: dup }],
    [{ title: 'B', snippet: '', url: dup }]
  );
  assert.equal(official.length, 1);
  assert.equal(community.filter((x) => x.url === dup).length, 0, '同一 url 不应两组都出现');
});

await check('P6 卡片结构：official 在 community 之前，且字段齐全', () => {
  const payload = renderCard(
    [{ Title: '知乎', ContentText: 'aaa', Url: 'https://zhuanlan.zhihu.com/p/9', AuthorName: 'u', VoteUpCount: 3 }],
    [{ Title: '教务处', ContentText: 'bbb', Url: 'https://ai.wzu.edu.cn/info/2' }]
  );
  const keys = Object.keys(payload);
  assert.ok(keys.indexOf('official') < keys.indexOf('community'), 'official 字段应排在 community 之前');
  assert.equal(payload.official.length, 1);
  assert.equal(payload.community.length, 1);
  assert.ok(payload.official[0].url.includes('wzu.edu.cn'));
});

/* ---------- Q 组：检索词 ---------- */

await check('Q1 画像语境词注入检索词，紧跟任务名', () => {
  const q = buildQuery({ title: '医保参保材料提交' }, ['广东', '大学生', '高校']);
  assert.ok(q.startsWith('医保参保材料提交 广东 大学生 高校'), `实际：${q}`);
  assert.ok(q.includes('怎么办理'));
});

await check('Q2 地区为空时不注入地域词', () => {
  const q = buildQuery({ title: '实验报告提交' }, profileTerms({ identity: 'college', region: '' }));
  assert.ok(q.includes('大学生'), '身份词应注入');
  assert.ok(!/广东|北京|上海/.test(q), '不应出现任何地名');
});

await check('Q3 画像为空也能拼出可用检索词', () => {
  const q = buildQuery({ title: '某任务' }, []);
  assert.equal(q, '某任务 怎么办理 需要什么材料 注意事项');
});

await check('Q4 检索词长度受限', () => {
  const q = buildQuery({ title: '任'.repeat(80) }, ['广东省广州市天河区', '大学生']);
  assert.ok(q.length <= 90, `长度 ${q.length}`);
});

await check('Q5 语境词命中更多的条目排在前面', () => {
  const terms = ['广东', '大学生'];
  const items = [
    { title: '北京参保流程', snippet: '北京市', url: 'https://a' },
    { title: '广东大学生医保参保', snippet: '广东高校', url: 'https://b' },
    { title: '广东参保', snippet: '', url: 'https://c' }
  ];
  const { community } = classify(items.map((x) => ({ ...x })), [], terms, 3);
  assert.equal(community[0].url, 'https://b', '命中两个词的应排第一');
  assert.equal(relevance(items[1], terms), 2);
  assert.equal(relevance(items[0], terms), 0);
});

/* ---------- R 组：画像进缓存键 ---------- */

await check('R1 地区不同 → 缓存键不同', () => {
  const a = cacheKeyOf('医保参保材料提交', profileKeyPart({ identity: 'college', region: '广东' }));
  const b = cacheKeyOf('医保参保材料提交', profileKeyPart({ identity: 'college', region: '北京' }));
  assert.notEqual(a, b, '跨地区必须分开存，避免错配');
});

await check('R2 同地区同身份 → 缓存键相同', () => {
  const a = cacheKeyOf('医保参保材料提交', profileKeyPart({ identity: 'college', region: '广东' }));
  const b = cacheKeyOf('在 12月8日 18:00 前完成医保参保材料', profileKeyPart({ identity: 'college', region: '广东' }));
  assert.equal(a, b, '同类任务同地区应共享');
});

await check('R3 身份不同 → 缓存键不同', () => {
  const a = cacheKeyOf('实验报告提交', profileKeyPart({ identity: 'college', region: '' }));
  const b = cacheKeyOf('实验报告提交', profileKeyPart({ identity: 'fresh', region: '' }));
  assert.notEqual(a, b);
});

await check('R4 画像读写往返，地区可后续改动', () => {
  const db = setup();
  assert.deepEqual(getProfile(db), DEFAULT_PROFILE);
  setProfile(db, { identity: 'grad', region: '广东' });
  assert.deepEqual(getProfile(db), { identity: 'grad', region: '广东' });
  setProfile(db, { identity: 'grad', region: '上海' });
  assert.equal(getProfile(db).region, '上海', '地区应可随时修改');
  setProfile(db, { identity: '不存在的身份', region: 'x' });
  assert.equal(getProfile(db).identity, 'college', '非法身份回落默认值');
});

await check('R5 改地区后同一任务重新检索，不串用旧卡', async () => {
  const db = setup();
  setProfile(db, { identity: 'college', region: '广东' });
  const a = await getOrCreateCard(db, { title: '医保参保材料提交' });
  assert.equal(a.source, 'live');

  setProfile(db, { identity: 'college', region: '北京' });
  const b = await getOrCreateCard(db, { title: '医保参保材料提交' });
  assert.equal(b.source, 'live', '换地区后应重新检索');
  assert.notEqual(a.card.key, b.card.key);

  // 切回广东应命中最早那张卡，不再消耗额度
  setProfile(db, { identity: 'college', region: '广东' });
  const c = await getOrCreateCard(db, { title: '医保参保材料提交' });
  assert.equal(c.source, 'cache');
  assert.equal(c.card.key, a.card.key);
  const runs = db.prepare('SELECT COUNT(*) c FROM search_runs').get().c;
  assert.equal(runs, 4, `两地区各 2 次，共 4 次；实际 ${runs}`);
});

await check('R6 同地区重复请求仍然零检索（缓存硬约束未被破坏）', async () => {
  const db = setup();
  setProfile(db, { identity: 'college', region: '广东' });
  await getOrCreateCard(db, { title: '实验报告提交' });
  const base = db.prepare('SELECT COUNT(*) c FROM search_runs').get().c;
  for (let i = 0; i < 5; i++) {
    const r = await getOrCreateCard(db, { title: '实验报告提交' });
    assert.equal(r.source, 'cache');
  }
  const after = db.prepare('SELECT COUNT(*) c FROM search_runs').get().c;
  assert.equal(after, base, '命中缓存不得新增检索');
});

await check('R7 检索词真的带上了画像词（看桩日志）', async () => {
  const db = setup();
  setProfile(db, { identity: 'college', region: '广东' });
  await getOrCreateCard(db, { title: '医保参保材料提交' });
  const { readFileSync } = await import('node:fs');
  const lines = readFileSync(process.env.STUB_LOG, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.ok(l.query.includes('广东'), `检索词缺地区：${l.query}`);
    assert.ok(l.query.includes('大学生'), `检索词缺身份：${l.query}`);
  }
  results.push(`      → 实际检索词：${lines[0].query}`);
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
const total = results.filter((r) => /^(PASS|FAIL)/.test(r)).length;
console.log(`\n合计 ${total} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
