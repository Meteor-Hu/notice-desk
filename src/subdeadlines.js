/**
 * 多截止点识别（C 轻量版）。
 * 只做识别与排序：命中不足 2 个点时退回单截止点，不做取舍建议。
 */

const CHAP = /第([一二三四五六七八九十\d]+)[章节讲次题][^。；\n]{0,20}?(\d{1,2})\s*[:：点时]\s*(\d{2})?/g;
const CLOCK_BEFORE = /(\d{1,2})\s*[:：]\s*(\d{2})\s*(?:前|截止|之前)/g;
const CLOCK_AFTER = /(?:截止|截至)\s*(?:时间)?\s*(\d{1,2})\s*[:：]\s*(\d{2})/g;

function toMinutes(h, m) {
  const hh = Number(h);
  const mm = m == null ? 59 : Number(m);
  if (!Number.isFinite(hh) || hh > 23 || !Number.isFinite(mm) || mm > 59) return null;
  return hh * 60 + mm;
}

/**
 * 以「分钟数」为主键合并三种匹配，避免同一时刻被重复计数。
 * @returns {{label:string, raw:string, at:number, seq:number}[]}
 */
export function extractSubDeadlines(text, baseDate = new Date()) {
  const src = String(text || '');
  const byMinute = new Map();

  const put = (mins, label, raw) => {
    if (mins == null) return;
    const prev = byMinute.get(mins);
    // 章节标签优先于裸时刻
    if (!prev || (label.startsWith('第') && !prev.label.startsWith('第'))) {
      byMinute.set(mins, { mins, label, raw });
    }
  };

  for (const [re, kind] of [[CHAP, 'chap'], [CLOCK_BEFORE, 'clock'], [CLOCK_AFTER, 'clock']]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(src)) !== null) {
      if (kind === 'chap') {
        put(toMinutes(m[2], m[3]), `第${m[1]}章`, m[0].trim());
      } else {
        put(toMinutes(m[1], m[2]), m[0].trim(), m[0].trim());
      }
    }
  }

  const out = [...byMinute.values()]
    .sort((a, b) => a.mins - b.mins)
    .map((x, i) => ({
      label: x.label,
      raw: x.raw,
      at: new Date(baseDate.getFullYear(), baseDate.getMonth(), baseDate.getDate(), Math.floor(x.mins / 60), x.mins % 60, 0, 0).getTime(),
      seq: i + 1
    }));

  return out;
}

/** 只有 ≥2 个才值得展示时间轴 */
export function shouldShowTimeline(subs) {
  return Array.isArray(subs) && subs.length >= 2;
}
