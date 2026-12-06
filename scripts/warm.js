/**
 * 预热缓存：开发期跑一次，把演示用到的任务卡片写满。
 * DEMO_MODE 默认开启，演示现场不会发起检索，所以这一步是必需的。
 *
 * 用法：
 *   DEMO_MODE=0 ZHIHU_CLI_BIN=<绝对路径> node scripts/warm.js
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { openDb } from '../src/db.js';
import { getOrCreateCard } from '../src/cardcache.js';
import { quotaSnapshot, remaining } from '../src/quota.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const listPath = process.env.WARM_LIST || join(__dirname, '..', 'data', 'demo-tasks.json');

if (process.env.DEMO_MODE !== '0') {
  console.error('预热必须关闭演示模式：请用 DEMO_MODE=0 运行，否则不会真正发起检索。');
  process.exit(2);
}
if (!process.env.ZHIHU_CLI_BIN) {
  console.error('缺少 ZHIHU_CLI_BIN（zhihu-cli 的绝对路径）。');
  process.exit(2);
}

const titles = JSON.parse(readFileSync(listPath, 'utf8'));
const db = openDb();

const { describeProfile } = await import('../src/profile.js');
const prof = describeProfile(db);
console.log(`画像：${prof.identityLabel}${prof.region ? ' · ' + prof.region : '（未填地区）'}  检索词注入：${prof.terms.join(' ') || '（无）'}`);
console.log(`预热 ${titles.length} 个任务，当前额度：`, JSON.stringify(quotaSnapshot(db)));

let built = 0;
let hit = 0;
let skipped = 0;

for (const title of titles) {
  if (remaining(db, 'zhihu_search') < 1 || remaining(db, 'global_search') < 1) {
    console.warn(`额度不足，剩余 ${titles.length - built - hit - skipped} 个未预热`);
    skipped = titles.length - built - hit;
    break;
  }
  const r = await getOrCreateCard(db, { title });
  if (r.source === 'cache') { hit++; console.log(`  = 已有缓存：${title}`); }
  else if (r.source === 'live') { built++; console.log(`  + 新建卡片：${title}（官方 ${r.card.official?.length || 0} 条 / 社区 ${r.card.community?.length || 0} 条）`); }
  else { skipped++; console.warn(`  ! 未能建卡：${title}（${r.source}）`); }
}

console.log(`\n新建 ${built}，已有 ${hit}，失败/跳过 ${skipped}`);
console.log('剩余额度：', JSON.stringify(quotaSnapshot(db)));
console.log('现在可以用默认的 DEMO_MODE 启动服务，现场不会再发起检索。');
