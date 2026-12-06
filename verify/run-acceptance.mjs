/**
 * PRD 第 8 节验收清单的自动化部分（A3 / A6 / A9 / A10）。
 * A1/A2 在 run-checks.mjs，A4/A5/A8 在 run-parse.mjs 与 run-store.mjs，A7 走浏览器目视。
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { openDb } from '../src/db.js';
import { getOrCreateCard } from '../src/cardcache.js';
import { saveParsed, getTask, listOpenTasks } from '../src/store.js';
import { parseNotice } from '../src/extract.js';
import { buildIcs } from '../src/ics.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const STUB = fileURLToPath(new URL('../test/stub-cli.mjs', import.meta.url));
const results = [];

function setup(env = {}) {
  const log = join(tmpdir(), `acc-${Math.random().toString(36).slice(2)}.log`);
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

function pct(arr, p) {
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(s.length * p))];
}

await check('A3 缓存命中 P95 < 300ms', async () => {
  const db = setup();
  const task = { title: '医保参保材料' };
  await getOrCreateCard(db, task);                    // 建卡（不计入统计）
  const lat = [];
  for (let i = 0; i < 60; i++) {
    const t0 = performance.now();
    const r = await getOrCreateCard(db, task);
    lat.push(performance.now() - t0);
    assert.equal(r.source, 'cache');
  }
  const p95 = pct(lat, 0.95);
  assert.ok(p95 < 300, `P95=${p95.toFixed(1)}ms 超过 300ms`);
  results.push(`      → P95 ${p95.toFixed(1)}ms / 中位 ${pct(lat, 0.5).toFixed(1)}ms（60 次命中）`);
});

await check('A6 额度耗尽有可见降级，且不静默空白', async () => {
  const db = setup({ QUOTA_ZHIHU_SEARCH: '0' });
  const r = await getOrCreateCard(db, { title: '额度耗尽任务' });
  assert.equal(r.source, 'quota');
  assert.equal(r.card.status, 'quota_exhausted');
  assert.ok(r.card.message && r.card.message.length > 4, '必须给出面向用户的说明文案');
  assert.ok(/额度/.test(r.card.message), `文案应说明额度原因：${r.card.message}`);
  // 降级也要落缓存，避免反复点击重复走预检
  const row = db.prepare('SELECT status FROM card_cache').get();
  assert.equal(row.status, 'quota_exhausted');
});

await check('A9 踩坑卡每条要点都有可点击原文链接', async () => {
  const db = setup();
  const { card } = await getOrCreateCard(db, { title: '材料办理' });
  const all = [...(card.official || []), ...(card.community || [])];
  assert.ok(all.length > 0, '应至少有一条要点');
  for (const it of all) {
    assert.ok(/^https?:\/\//.test(it.url), `缺少可点击链接：${it.title}`);
    assert.ok(!/utm_(medium|source)/.test(it.url), `链接未清理追踪参数：${it.url}`);
    assert.ok(it.title && it.title.length > 0);
  }
  results.push(`      → ${all.length} 条要点全部带干净链接`);
});

const SECRET_PAT = [
  /ZHIHU_ACCESS_SECRET\s*[:=]\s*["'][^"']{8,}/,
  /ZHIHU_SECRET_SERVER\s*[:=]\s*["'][^"']{8,}/,
  /LLM_API_KEY\s*[:=]\s*["'][^"']{8,}/,
  /\b536e363db345fde394aa6c06954e42eb9dbd896a\b/,
  /\bM3NRAA[A-Za-z0-9+/=]{10,}/
];

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === 'node_modules' || n === 'data' || n.startsWith('.')) continue;
    const p = join(dir, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (['.js', '.mjs', '.json', '.html', '.css', '.md'].includes(extname(n))) out.push(p);
  }
  return out;
}

await check('A10 源码中不含任何明文密钥', async () => {
  const files = walk(ROOT);
  const hits = [];
  for (const f of files) {
    const txt = readFileSync(f, 'utf8');
    for (const re of SECRET_PAT) {
      if (re.test(txt)) hits.push(`${f.replace(ROOT, '')} ← ${re}`);
    }
  }
  assert.equal(hits.length, 0, `发现疑似明文密钥：${hits.join('; ')}`);
  results.push(`      → 扫描 ${files.length} 个文件，无明文密钥`);
});

await check('A10b 前端产物不含密钥读取逻辑', async () => {
  const pub = readFileSync(join(ROOT, 'public', 'app.js'), 'utf8');
  // 只查真正的凭证标识；zhihu_search / card.zhihu 是额度字段与分组名，属正常业务词
  const banned = [
    /ACCESS_SECRET/i, /SECRET_SERVER/i, /API_KEY/i, /ACCESS_TOKEN/i,
    /\bBearer\b/, /authorization/i, /process\.env/
  ];
  const hits = banned.filter((re) => re.test(pub)).map(String);
  assert.equal(hits.length, 0, `前端出现凭证相关标识：${hits.join(', ')}`);
  results.push('      → 前端无凭证标识，也不读 process.env');
});

await check('A10c 接口响应不回传密钥字段', async () => {
  const db = setup();
  const raw = '请在 12月9日 10:00 前提交实验报告到学习通。';
  const { tasks } = await parseNotice(raw);
  const ids = saveParsed(db, raw, tasks);
  const t = getTask(db, ids[0]);
  const { card } = await getOrCreateCard(db, t);
  const blob = JSON.stringify({ task: t, card, ics: buildIcs([t]) });
  for (const re of SECRET_PAT) assert.ok(!re.test(blob), `响应中出现疑似密钥：${re}`);
  assert.ok(!/secret|access_token/i.test(blob), '响应不应含 secret/token 字样');
});

await check('A5 复核：待确认截止时间的任务不进日历', async () => {
  const db = setup();
  const raw = '请大家尽快把材料交上来，具体时间后面通知。';
  const { tasks } = await parseNotice(raw);
  const ids = saveParsed(db, raw, tasks);
  const all = listOpenTasks(db).map((x) => getTask(db, x.id));
  const ics = buildIcs(all);
  assert.ok(!/BEGIN:VEVENT/.test(ics), '没有绝对截止时间时不应产生任何事件');
  assert.ok(!/VALARM/.test(ics), '不应产生提醒');
  results.push(`      → ${ids.length} 个任务均为待确认，日历为空壳`);
});

await check('A5b 复核：有绝对截止时间则产生 2 条提醒', async () => {
  const db = setup();
  const raw = '请在 12月9日 10:00 前提交实验报告到学习通。';
  const { tasks } = await parseNotice(raw);
  saveParsed(db, raw, tasks);
  const all = listOpenTasks(db).map((x) => getTask(db, x.id));
  const ics = buildIcs(all);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  assert.equal((ics.match(/BEGIN:VALARM/g) || []).length, 2);
  assert.ok(/TRIGGER:-PT24H/.test(ics) && /TRIGGER:-PT2H/.test(ics));
});

console.log(results.join('\n'));
const failed = results.filter((r) => r.startsWith('FAIL')).length;
const total = results.filter((r) => /^(PASS|FAIL)/.test(r)).length;
console.log(`\n合计 ${total} 项，失败 ${failed} 项`);
process.exit(failed ? 1 : 0);
