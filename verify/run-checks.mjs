import assert from 'node:assert/strict';
import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { getOrCreateCard, isDemoMode } from '../src/cardcache.js';
import { remaining } from '../src/quota.js';

const STUB = new URL('../test/stub-cli.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
let log;
const results = [];

function setup(env = {}) {
  log = join(tmpdir(), `stub-${Math.random().toString(36).slice(2)}.log`);
  writeFileSync(log, '');
  process.env.ZHIHU_CLI_BIN = STUB;
  process.env.STUB_LOG = log;
  process.env.DEMO_MODE = '0';
  process.env.QUOTA_ZHIHU_SEARCH = '10';
  process.env.QUOTA_GLOBAL_SEARCH = '10';
  delete process.env.STUB_MODE;
  Object.assign(process.env, env);
  const db = openDb(':memory:');
  curDb = db;
  return db;
}

let curDb = null;
const spawned = () => (curDb ? curDb.prepare('SELECT COUNT(*) c FROM search_runs').get().c : 0);

async function check(name, fn) {
  try {
    await fn();
    results.push(`PASS  ${name}`);
  } catch (e) {
    results.push(`FAIL  ${name}\n      ${e.message.split('\n')[0]}`);
  }
}

await check('K1 同一任务请求 5 次 → 两个接口各只调用 1 次', async () => {
  const db = setup();
  const task = { title: '医保参保材料提交' };
  const s0 = spawned();
  assert.equal((await getOrCreateCard(db, task)).source, 'live');
  assert.equal(spawned() - s0, 2, '首次应各调一次');
  for (let i = 0; i < 4; i++) {
    assert.equal((await getOrCreateCard(db, task)).source, 'cache');
  }
  assert.equal(spawned() - s0, 2, '后续请求不得再调用搜索');
});

await check('K2 缓存命中计数递增', async () => {
  const db = setup();
  const task = { title: '实验报告提交' };
  await getOrCreateCard(db, task);
  for (let i = 0; i < 3; i++) await getOrCreateCard(db, task);
  assert.equal(db.prepare('SELECT hits FROM card_cache').get().hits, 3);
});

await check('K3 10 个并发首次请求 → 仍只调用一次', async () => {
  const db = setup();
  const s0 = spawned();
  const all = await Promise.all(Array.from({ length: 10 }, () => getOrCreateCard(db, { title: '学科竞赛报名' })));
  assert.equal(spawned() - s0, 2, '并发必须单飞');
  assert.equal(new Set(all.map((x) => x.card.key)).size, 1);
});

await check('K4 归一化后同键共享缓存，第二次零调用', async () => {
  const db = setup();
  await getOrCreateCard(db, { title: '药理学第3章作业' });
  const s0 = spawned();
  assert.equal((await getOrCreateCard(db, { title: '药理学作业' })).source, 'cache');
  assert.equal(spawned() - s0, 0);
});

await check('K5 不同任务各自调用一次', async () => {
  const db = setup();
  const s0 = spawned();
  await getOrCreateCard(db, { title: '医保参保材料' });
  const d1 = spawned() - s0;
  await getOrCreateCard(db, { title: '实验报告提交' });
  const d2 = spawned() - s0;
  assert.equal(d1, 2);
  assert.equal(d2, 4);
});

await check('K6 额度为 0 → 不调用搜索，返回降级', async () => {
  const db = setup({ QUOTA_ZHIHU_SEARCH: '0' });
  const s0 = spawned();
  const r = await getOrCreateCard(db, { title: '新任务A' });
  assert.equal(r.source, 'quota');
  assert.equal(spawned() - s0, 0, '额度不足不得发起请求');
  assert.equal(remaining(db, 'zhihu_search'), 0);
});

await check('K7 DEMO_MODE 默认开启且未预热 → 空卡、零调用', async () => {
  const db = setup();
  delete process.env.DEMO_MODE;
  assert.equal(isDemoMode(), true, '未设置时应默认开启');
  const s0 = spawned();
  const r = await getOrCreateCard(db, { title: '未预热的任务' });
  assert.equal(r.card.status, 'demo');
  assert.equal(spawned() - s0, 0);
});

await check('K8 无 url 的结果被丢弃', async () => {
  const db = setup();
  const r = await getOrCreateCard(db, { title: '材料办理' });
  // 分组已改为 official / community（白名单分级）
  const all = [...(r.card.official || []), ...(r.card.community || [])];
  assert.ok(all.length > 0 && all.length <= 6);
  assert.ok(all.every((x) => /^https?:\/\//.test(x.url)));
  assert.ok(!all.some((x) => x.title.includes('无链接')));
});

await check('K9 检索失败不写 ok 卡片', async () => {
  const db = setup({ STUB_MODE: 'fail' });
  const r = await getOrCreateCard(db, { title: '失败任务' });
  assert.equal(r.card.status, 'error');
  assert.equal(db.prepare('SELECT status FROM card_cache').get().status, 'error');
});

await check('K10 每次真实检索都留下一条 search_runs 审计', async () => {
  const db = setup();
  await getOrCreateCard(db, { title: '审计任务' });
  await getOrCreateCard(db, { title: '审计任务' });
  const n = db.prepare('SELECT COUNT(*) c FROM search_runs').get().c;
  assert.equal(n, 2, '两次请求只应产生两条运行记录');
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
console.log(`\n合计 ${results.length} 项，失败 ${failed} 项；累计 spawn ${spawned()} 次`);
process.exit(failed ? 1 : 0);
