/**
 * 相对时间推算（改写决策 3）。
 *
 * 原决策 3：相对时间一律不换算。改为三档，理由是「下周一」有明确指代，
 * 不换算就无法参与优先级排序；但推算值不能伪装成原文确认的事实。
 *
 *   inferred — 有明确指代，可按当前日期推算。展示带「？」+ 确认/自填按钮。
 *   ask      — 模糊或远期（月底 / 尽快 / 学期末），不推算，直接让用户设日期。
 *   none     — 没有任何时间线索。
 *
 * 推算结果写入 deadline_at 并参与排序，但 deadline_prec='inferred'，
 * 未经用户确认不生成日历事件、不触发倒计时提醒（沿用决策 3 的防误报底线）。
 */

const WEEK = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

function atEnd(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 0, 0).getTime();
}

function withClock(base, hhmm) {
  if (!hhmm) return atEnd(base);
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), hhmm.h, hhmm.m, 0, 0).getTime();
}

/** 从「下午2点」「中午12点」「18:30」里取时刻 */
export function parseClock(text = '') {
  const s = String(text);
  let m = s.match(/(上午|下午|中午|晚上|凌晨)?\s*(\d{1,2})\s*[:：点时]\s*(\d{1,2})?/);
  if (!m) return null;
  let h = Number(m[2]);
  const min = m[3] ? Number(m[3]) : 0;
  const ap = m[1] || '';
  if (/下午|晚上/.test(ap) && h < 12) h += 12;
  if (/中午/.test(ap) && h < 12) h = 12;
  if (/凌晨/.test(ap) && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  return { h, m: min };
}

function dayOffset(base, days) {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate() + days);
}

/**
 * 推算「周X」。
 * 规则：
 *   本周X / 这周X → 当前周内的那天；已过去则落到下周（避免给出过去的截止）
 *   下周X        → 下一周的那天
 *   裸写「周X」   → 取最近的将来那天；若今天就是周X，视为今天
 */
/** 本周（含今天）内最近的周 wd；今天就是周 wd 时返回今天 */
function thisWeekday(base, wd) {
  const delta = (wd - base.getDay() + 7) % 7;
  return dayOffset(base, delta);
}

/** 下周的周 wd：先落到本周同一天，再加 7 天 */
function nextWeekday(base, wd) {
  return dayOffset(thisWeekday(base, wd), 7);
}

/**
 * @returns {{at:number|null, kind:'inferred'|'ask'|'none', text:string|null, basis:string|null}}
 *   at    推算出的时间戳（kind='inferred' 时有值）
 *   kind  处理档位
 *   text  原文短语
 *   basis 推算依据，展示给用户核对
 */
export function resolveRelative(input, now = new Date()) {
  const s = String(input || '');
  if (!s.trim()) return { at: null, kind: 'none', text: null, basis: null };

  const clock = parseClock(s);

  // ---- 第一档：有明确指代，可推算 ----

  let m = s.match(/(今天|今日)/);
  if (m) {
    return { at: withClock(now, clock), kind: 'inferred', text: m[0], basis: `今天 ${fmtDay(now)}` };
  }
  m = s.match(/(明天|明日)/);
  if (m) {
    const d = dayOffset(now, 1);
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `明天 ${fmtDay(d)}` };
  }
  m = s.match(/(大后天)/);
  if (m) {
    const d = dayOffset(now, 3);
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `大后天 ${fmtDay(d)}` };
  }
  m = s.match(/(后天)/);
  if (m) {
    const d = dayOffset(now, 2);
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `后天 ${fmtDay(d)}` };
  }

  // 下周X / 下个星期X
  m = s.match(/下\s*个?\s*(?:周|星期)\s*([一二三四五六日天])/);
  if (m) {
    const d = nextWeekday(now, WEEK[m[1]]);
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `下周${m[1]} ${fmtDay(d)}` };
  }

  // 本周X / 这周X
  m = s.match(/(?:本|这)\s*(?:周|星期)\s*([一二三四五六日天])/);
  if (m) {
    const wd = WEEK[m[1]];
    let d = thisWeekday(now, wd);
    // 本周该日已过（含今天更早时刻无法判断，按整日处理）则顺延一周
    if (d.getTime() < new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()) {
      d = dayOffset(d, 7);
    }
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `本周${m[1]} ${fmtDay(d)}` };
  }

  // 裸写 周X / 星期X → 最近的将来那天
  m = s.match(/(?:周|星期)\s*([一二三四五六日天])/);
  if (m) {
    const d = thisWeekday(now, WEEK[m[1]]);
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `最近的周${m[1]} ${fmtDay(d)}` };
  }

  // 下周（未指定星期）→ 下周一
  m = s.match(/下\s*个?\s*(?:周|星期)(?![一二三四五六日天])/);
  if (m) {
    const d = nextWeekday(now, 1);
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `下周（按周一算）${fmtDay(d)}` };
  }

  // N 天内 / N 天后
  m = s.match(/(\d{1,2})\s*天\s*(?:内|后|之内)/);
  if (m) {
    const d = dayOffset(now, Number(m[1]));
    return { at: withClock(d, clock), kind: 'inferred', text: m[0], basis: `${m[1]} 天后 ${fmtDay(d)}` };
  }

  // ---- 第二档：模糊或远期，交给用户设日期 ----
  m = s.match(/(月底|月末|本月底|月初|学期末|期末|学期初|开学前|近期|尽快|尽早|马上|稍后|随后|有空|抽空|过段时间)/);
  if (m) {
    return { at: null, kind: 'ask', text: m[0], basis: null };
  }

  return { at: null, kind: 'none', text: null, basis: null };
}

export function fmtDay(d) {
  const names = ['日', '一', '二', '三', '四', '五', '六'];
  return `${d.getMonth() + 1}月${d.getDate()}日(周${names[d.getDay()]})`;
}
