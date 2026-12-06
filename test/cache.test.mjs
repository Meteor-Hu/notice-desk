import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { getOrCreateCard, isDemoMode } from '../src/cardcache.js';
import { remaining } from '../src/quota.js';

const STUB = new URL('./stub-cli.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let db;
let log;

function callCount() {
  if (!existsSync(log)) return 0;
  return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).length;
}
function resetLog() { writeFileSync(log, ''); }

beforeEach(() => {
  process.env.ZHIHU_CLI_BIN = STUB;
  process.env.STUB_LOG = join(tmpdir(), `stub-${Math.random().toString(36).slice(2)}.log`);
  process.env.DEMO_MODE = '0';
  process.env.QUOTA_ZHIHU_SEARCH = '10';
  process.env.QUOTA_GLOBAL_SEARCH = '10';
  delete process.env.STUB_MODE;
  log = process.env.STUB_LOG;
  writeFileSync(log, '');
  db = openDb(':memory:');
});

afterEach(() => {
  delete process.env.DEMO_MODE;
  if (existsSync(log)) rmSync(log, { force: true });
});

test('T1 同一任务请求 5 次 → 两个接口各只调用 1 次', async () => {
  const task = { title: '医保参保材料提交' };
  const first = await getOrCreateCard(db, task);
  assert.equal(first.source, 'live');
  assert.equal(callCount(), 2, '首次应各调一次');

  for (let i = 0; i < 4; i++) {
    const again = await getOrCreateCard(db, task);
    assert.equal(again.source, 'cache');
  }
  assert.equal(callCount(), 2, '后续请求不得再调用搜索');
});

test('T1b 缓存命中计数递增', async () => {
  const task = { title: '实验报告提交' };
  await getOrCreateCard(db, task);
  for (let i = 0; i < 3; i++) await getOrCreateCard(db, task);
  const r = db.prepare('SELECT hits FROM card_cache').get();
  assert.equal(r.hits, 3);
});

test('T2 10 个并发首次请求 → 仍只调用一次', async () => {
  const task = { title: '学科竞赛报名' };
  const all = await Promise.all(Array.from({ length: 10 }, () => getOrCreateCard(db, task)));
  assert.equal(callCount(), 2, '并发必须单飞');
  assert.equal(new Set(all.map((x) => x.card.key)).size, 1);
  const liveCount = all.filter((x) => x.source === 'live').length;
  assert.ok(liveCount >= 1);
});

test('T3 归一化后同键共享缓存，第二次零调用', async () => {
  await getOrCreateCard(db, { title: '药理学第3章作业' });
  const n = callCount();
  const second = await getOrCreateCard(db, { title: '药理学作业' });
  assert.equal(second.source, 'cache');
  assert.equal(callCount(), n);
});

test('T4 不同任务各自调用一次', async () => {
  await getOrCreateCard(db, { title: '医保参保材料' });
  const n1 = callCount();
  await getOrCreateCard(db, { title: '实验报告提交' });
  assert.equal(callCount(), n1 + 2);
});

test('T7 额度为 0 → 不调用搜索，返回 quota 降级', async () => {
  process.env.QUOTA_ZHIHU_SEARCH = '0';
  const r = await getOrCreateCard(db, { title: '新任务A' });
  assert.equal(r.source, 'quota');
  assert.equal(callCount(), 0, '额度不足不得发起请求');
  assert.equal(remaining(db, 'zhihu_search'), 0);
});

test('T10 DEMO_MODE 默认开启且未预热 → 空卡、零调用', async () => {
  delete process.env.DEMO_MODE;
  assert.equal(isDemoMode(), true, '未设置时应默认开启');
  const r = await getOrCreateCard(db, { title: '未预热的任务' });
  assert.equal(r.card.status, 'demo');
  assert.equal(callCount(), 0);
});

test('T9 无 url 的结果被丢弃，其余均有链接', async () => {
  const r = await getOrCreateCard(db, { title: '材料办理' });
  assert.ok(r.card.zhihu.length <= 3);
  assert.ok(r.card.zhihu.every((x) => /^https?:\/\//.test(x.url)));
  assert.ok(!r.card.zhihu.some((x) => x.title.includes('无链接')));
});

test('失败不写 ok 缓存；重试口径受额度约束', async () => {
  process.env.STUB_MODE = 'fail';
  const r = await getOrCreateCard(db, { title: '失败任务' });
  assert.equal(r.card.status, 'error');
  const row = db.prepare('SELECT status FROM card_cache').get();
  assert.equal(row.status, 'error');
});
