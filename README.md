# 尾灯 · 运行说明

把群里的通知变成「现在该做哪一件，以及这件事具体怎么做」。

对应 `../PRD.md`（v1.0）与 `../TDD.md`（v1.0）。本目录只放实现。

## 目录

```
notice-desk/
├── app.js              零依赖 HTTP 路由（node:http，未用 express）
├── server.js           启动入口
├── public/             单页界面（无框架、无 CDN）
├── src/
│   ├── db.js           SQLite schema（node:sqlite 内置，无原生依赖）
│   ├── text.js         归一化 / 缓存键 / 标题清洗
│   ├── time.js         中文时间解析（相对时间不换算）
│   ├── evidence.js     证据子串校验闸门（D 的骨架）
│   ├── subdeadlines.js 多截止点识别（C 的轻量版）
│   ├── order.js        排序与「为什么是现在」（A）
│   ├── extract.js      解析管线（LLM 优先，规则回落）
│   ├── quota.js        额度账本
│   ├── zhihu.js        zhihu-cli 封装
│   ├── cardcache.js    踩坑卡缓存层（唯一出口）
│   ├── store.js        任务持久化
│   └── ics.js          日历订阅
├── scripts/
│   ├── warm.js         预热缓存
│   └── rehearse.js     一键彩排（预热 + 全部验收）
├── test/               单元测试与 CLI 桩
└── verify/             验收脚本（对应 PRD 第 8 节）
```

## 环境变量

| 变量 | 必需 | 说明 |
|---|---|---|
| `ZHIHU_CLI_BIN` | 是 | zhihu-cli 的**绝对路径**，不依赖 PATH |
| `ZHIHU_SECRET_SERVER` | 是 | 服务端持有的 Access Secret，显式注入子进程 |
| `DEMO_MODE` | 否 | 默认 `1`（开启）。开启时未命中缓存不发检索；置 `0` 才允许真实调用 |
| `DB_PATH` | 否 | 默认 `data/app.db` |
| `ICS_TOKEN` | 否 | 日历订阅令牌，默认 `demo` |
| `LLM_API_KEY` / `LLM_BASE_URL` / `LLM_MODEL` | 否 | 配置后走 LLM 解析；不配则用规则抽取 |
| `QUOTA_ZHIHU_SEARCH` / `QUOTA_GLOBAL_SEARCH` | 否 | 覆盖每日额度上限，默认各 10 |

## 三条命令

```bash
# 1) 预热：开发期跑一次，把演示任务写进缓存
DEMO_MODE=0 ZHIHU_CLI_BIN=/abs/path/zhihu-cli node scripts/warm.js

# 2) 启动：DEMO_MODE 默认开启，现场不会发起检索
ZHIHU_CLI_BIN=/abs/path/zhihu-cli node server.js

# 3) 彩排：预热 + 全部 44 项验收，赛前跑一遍
node scripts/rehearse.js
```

## 验收覆盖（PRD 第 8 节）

| 编号 | 项 | 落在哪 |
|---|---|---|
| A1 | 同一任务 5 次请求，两接口各 1 次 | `verify/run-checks.mjs` K1 |
| A2 | 10 并发首次请求仍各 1 次 | K3 |
| A3 | 缓存命中 P95 < 300ms | `run-acceptance.mjs`（实测 0.1ms） |
| A4 | 无证据字段 100% 落待确认 | `test/units.test.mjs` T5 + `run-parse.mjs` L5 |
| A5 | 待确认任务不产生日历事件 | `run-acceptance.mjs` A5/A5b |
| A6 | 额度耗尽有可见降级 | A6 |
| A7 | 首屏仅一张卡 | 浏览器核对（DOM 断言 1 张） |
| A8 | 8 章作业还原 8 个截止点 | `run-parse.mjs` L1 |
| A9 | 每条要点带可点击链接 | A9（并校验 utm 已清理） |
| A10 | 密钥不入前端/源码/响应 | A10 / A10b / A10c |

## 缓存规则实现要点

规则是「命中即返回，禁止再搜」。实现上没有靠自觉，而是收成三层：

1. `getOrCreateCard()` 是踩坑卡**唯一出口**，搜索只在该函数「未命中且抢到锁」的分支内发生；
2. 进程内 `inflight` 单飞表，同键并发共用一个 Promise；
3. `card_cache` 以缓存键为主键，唯一约束兜底。

缓存键 = `sha256(归一化标题 | PROMPT_VERSION)`。归一化会剥掉时间修饰（`在 12月8日 18:00 前`）、章节序号（`第3章`）、敬语与动作词（`请/完成/提交`），所以「在 12月8日 18:00 前完成医保参保材料」与「医保参保材料提交」共享同一张卡——这是产品设定（同类任务共享经验），不是缺陷。

`status='quota_exhausted'` 是唯一允许跨天重建的情形（已确认决策 1）；`status='ok'` 永不重建。

## 预热列表

`data/demo-tasks.json` 控制预热哪些任务，当前为 2 条：

```json
["医保参保材料提交", "实验报告提交"]
```

每条任务预热消耗 **2 次额度**（知乎搜索 + 全网搜索各 1 次），所以 2 条共 4 次。
扩充这个列表前先确认当日余量够用：`zhihu-cli quota`。

## 演示日注意事项

1. **先跑 `scripts/rehearse.js`**，确认缓存已满且 44 项全绿。
2. 用彩排输出的库启动，`DEMO_MODE` 保持默认（开启）。评委自定义粘贴的冷门通知会显示「演示模式未包含该任务，未发起检索」——这是保险丝，不是 bug。
3. 额度条常驻右上角。若误把 `DEMO_MODE=0` 带上，两次点击就能把 10 次额度烧完。
4. 日历订阅地址：`/api/ics/<ICS_TOKEN>`。
