import { createApp } from './app.js';
import { openDb } from './src/db.js';

const port = Number(process.env.PORT || 8787);
const db = openDb();
const app = createApp(db);

app.listen(port, () => {
  const demo = process.env.DEMO_MODE !== '0';
  const cached = db.prepare('SELECT COUNT(*) c FROM card_cache').get().c;
  console.log(`尾灯 listening on http://127.0.0.1:${port}`);
  console.log(`  DEMO_MODE=${demo ? '1（默认开启，只读缓存）' : '0（可发起真实检索）'}`);
  console.log(`  已缓存卡片：${cached} 张`);
  if (demo && cached === 0) {
    console.warn('  ⚠ DEMO_MODE 开启但缓存为空：所有任务都会显示为空卡。先运行 npm run warm');
  }
});
