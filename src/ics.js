/**
 * ICS 日历订阅。
 * 只输出有绝对截止时间的任务（待确认的不生成事件），每条事件带 24h / 2h 两个提醒。
 */

const p2 = (n) => String(n).padStart(2, '0');

function dt(ts) {
  const d = new Date(ts);
  return `${d.getUTCFullYear()}${p2(d.getUTCMonth() + 1)}${p2(d.getUTCDate())}T${p2(d.getUTCHours())}${p2(d.getUTCMinutes())}00Z`;
}

function esc(s = '') {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

function fold(line) {
  // RFC5545 建议每行不超过 75 字节，按字节折叠
  const out = [];
  let buf = '';
  let bytes = 0;
  for (const ch of line) {
    const b = Buffer.byteLength(ch, 'utf8');
    if (bytes + b > 73) { out.push(buf); buf = ''; bytes = 0; }
    buf += ch; bytes += b;
  }
  out.push(buf);
  return out.join('\r\n ');
}

export function buildIcs(tasks, now = Date.now()) {
  const head = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//weideng//notice-desk//CN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'X-WR-CALNAME:尾灯 · 待办',
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H'
  ];

  const body = [];
  for (const t of tasks) {
    if (!t.deadline_at) continue;              // 没有截止时间 → 不生成事件
    // 推算值未经用户确认不进日历，沿用决策 3 的防误报底线
    if (t.deadline_prec === 'inferred' && !t.deadline_confirmed) continue;
    if (t.deadline_prec === 'ask') continue;
    body.push(
      'BEGIN:VEVENT',
      `UID:task-${t.id}@notice-desk`,
      `DTSTAMP:${dt(now)}`,
      `DTSTART:${dt(now)}`,
      `DTEND:${dt(t.deadline_at)}`,
      fold(`SUMMARY:${esc(t.title)}`),
      fold(`DESCRIPTION:${esc(describe(t))}`),
      'BEGIN:VALARM',
      'TRIGGER:-PT24H',
      'ACTION:DISPLAY',
      fold(`DESCRIPTION:${esc(t.title)} 明天截止`),
      'END:VALARM',
      'BEGIN:VALARM',
      'TRIGGER:-PT2H',
      'ACTION:DISPLAY',
      fold(`DESCRIPTION:${esc(t.title)} 2 小时后截止`),
      'END:VALARM',
      'END:VEVENT'
    );
  }

  return [...head, ...body, 'END:VCALENDAR'].join('\r\n') + '\r\n';
}

function describe(t) {
  const lines = [];
  const time = t.fields?.find((f) => f.field === 'time');
  if (time?.evidence) lines.push(`截止依据：${time.evidence}`);
  if (t.why) lines.push(`为什么是现在：${t.why}`);
  const missing = (t.fields || []).filter((f) => f.state === 'unconfirmed');
  if (missing.length) lines.push(`待确认：${missing.map((m) => m.reason || m.field).join('、')}`);
  return lines.join('\n') || t.title;
}
