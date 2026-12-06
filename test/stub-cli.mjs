#!/usr/bin/env node
// 测试用 CLI 桩：模拟 zhihu-cli 的 search 子命令。
// 每次调用追加写入 STUB_LOG 指定的日志文件，用于断言「到底调了几次」。
// 行为由 STUB_MODE 控制：ok | empty | fail | quota
import { appendFileSync } from 'node:fs';

const args = process.argv.slice(2);
const log = process.env.STUB_LOG;
const mode = process.env.STUB_MODE || 'ok';
const query = args[args.indexOf('--query') + 1] || '';
const sub = args[1]; // args = ['search', 'zhihu'|'global', '--query', ...]

if (log) {
  appendFileSync(log, JSON.stringify({ ts: Date.now(), args, sub, query }) + '\n');
}

if (mode === 'fail') {
  process.stderr.write('stub: simulated network failure\n');
  process.exit(1);
}

if (mode === 'empty') {
  process.stdout.write(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: [], HasMore: false } }));
  process.exit(0);
}

const isZhihu = sub === 'zhihu';
const items = isZhihu
  ? [
      { Title: `${query} 的实操经验：先看这三件事`, ContentText: '很多人卡在材料不齐。建议提前一天把身份证、学生证和申请表拍照存档，现场只核验原件，缺一份就要重跑一次。'.repeat(2), Url: 'https://zhuanlan.zhihu.com/p/111?utm_medium=openapi_platform&utm_source=x', AuthorName: '同学A', VoteUpCount: 320, ContentType: 'Article' },
      { Title: '我踩过的坑：别等到最后一小时', ContentText: '系统在截止前两小时最容易拥堵。提交后务必回看状态页，出现"待确认"说明没成功。', Url: 'https://www.zhihu.com/question/222/answer/333', AuthorName: '同学B', VoteUpCount: 88, ContentType: 'Answer' },
      { Title: '无链接的坏数据（应被丢弃）', ContentText: '这条没有 url，渲染时应当被丢掉。', Url: '', AuthorName: 'unknown', VoteUpCount: 1, ContentType: 'Article' },
      { Title: '第四条（超出展示上限）', ContentText: '只展示前三条。', Url: 'https://zhuanlan.zhihu.com/p/444', AuthorName: '同学C', VoteUpCount: 5, ContentType: 'Article' }
    ]
  : [
      { Title: '官方办理指南', ContentText: '办理时间为工作日 9:00-17:00，需携带本人证件到指定窗口办理，不接受代办。', Url: 'https://example.edu.cn/notice/1', AuthorName: '', VoteUpCount: 0, ContentType: '' },
      { Title: '关于材料提交的说明', ContentText: '材料需为原件扫描件，PDF 格式，单个文件不超过 10MB。', Url: 'https://example.edu.cn/notice/2', AuthorName: '', VoteUpCount: 0, ContentType: '' }
    ];

process.stdout.write(JSON.stringify({ Code: 0, Message: 'success', Data: { Items: items, HasMore: false } }));
