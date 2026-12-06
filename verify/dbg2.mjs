import { writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { getOrCreateCard } from '../src/cardcache.js';
const STUB = new URL('../test/stub-cli.mjs', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
function setup(){ const log = join(tmpdir(), `s-${Math.random().toString(36).slice(2)}.log`); writeFileSync(log,'');
  process.env.ZHIHU_CLI_BIN=STUB; process.env.STUB_LOG=log; process.env.DEMO_MODE='0';
  process.env.QUOTA_ZHIHU_SEARCH='10'; process.env.QUOTA_GLOBAL_SEARCH='10';
  return { db: openDb(':memory:'), log }; }
let {db,log} = setup();
await getOrCreateCard(db,{title:'医保参保材料提交'});
({db,log} = setup());
await getOrCreateCard(db,{title:'实验报告提交'}); for(let i=0;i<3;i++) await getOrCreateCard(db,{title:'实验报告提交'});
({db,log} = setup());
await getOrCreateCard(db,{title:'学科竞赛报名'});
({db,log} = setup());
await getOrCreateCard(db,{title:'药理学第3章作业'}); await getOrCreateCard(db,{title:'药理学作业'});
// K5
({db,log} = setup());
const a = await getOrCreateCard(db,{title:'医保参保材料'});
const n = readFileSync(log,'utf8').trim().split('\n').filter(Boolean).length;
const b = await getOrCreateCard(db,{title:'实验报告提交'});
const m = readFileSync(log,'utf8').trim().split('\n').filter(Boolean).length;
console.log('A',a.source,'calls',n);
console.log('B',b.source,'status',b.card.status,'calls',m);
console.log('keys', a.card.key.slice(0,8), b.card.key.slice(0,8));
