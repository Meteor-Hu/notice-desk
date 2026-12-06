#!/usr/bin/env node
/**
 * 一键彩排：从空库开始，预热 → 演示模式启动校验 → 打印验收摘要。
 * 用途是赛前跑一遍，确认「现场零检索」这条命还在。
 *
 *   node scripts/rehearse.js
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DB = join(ROOT, 'data', `rehearsal-${Date.now()}.db`);
mkdirSync(join(ROOT, 'data'), { recursive: true });

function run(label, cmd, args, env) {
  process.stdout.write(`\n▸ ${label}\n`);
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 180000
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`.trim();
  if (out) console.log(out.split('\n').slice(-6).join('\n'));
  if (r.status !== 0) {
    console.error(`✗ ${label} 失败（exit ${r.status}）`);
    process.exit(1);
  }
}

const stub = join(ROOT, 'test', 'stub-cli.mjs');
const base = {
  DB_PATH: DB,
  ZHIHU_CLI_BIN: stub,
  STUB_LOG: join(ROOT, 'data', '.rehearse-stub.log'),
  QUOTA_ZHIHU_SEARCH: '20',
  QUOTA_GLOBAL_SEARCH: '20'
};

run('预热缓存（DEMO_MODE=0，真实走一遍链路）', process.execPath, ['scripts/warm.js'], { ...base, DEMO_MODE: '0' });
run('单元测试', process.execPath, ['--test', 'test/units.test.mjs'], base);
for (const f of ['run-checks', 'run-parse', 'run-store', 'run-acceptance', 'run-profile', 'run-notice', 'run-time', 'run-clock']) {
  run(`验收：${f}`, process.execPath, [`verify/${f}.mjs`], base);
}

console.log(`\n✓ 彩排完成。演示用库：${DB}`);
console.log('  启动：DB_PATH=' + DB + ' node server.js（DEMO_MODE 默认开启，现场零检索）');
