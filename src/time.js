/**
 * 中文时间解析。
 * 相对时间分三档（改写原决策 3）：
 *   datetime/date — 原文写了绝对时间
 *   inferred      — 有明确指代（明天/下周一），按当前日期推算，需用户确认
 *   ask           — 模糊或远期（月底/尽快），请用户设日期
 * 推算值参与排序，但未确认前不生成日历事件、不触发倒计时提醒。
 */
import { resolveRelative, parseClock } from './relative.js';

const CN_NUM = { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };

function cnToInt(s) {
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  if (s.length === 1) return CN_NUM[s] ?? NaN;
  if (s[0] === '十') return 10 + (CN_NUM[s[1]] ?? 0);
  if (s[1] === '十') return (CN_NUM[s[0]] ?? 0) * 10 + (s.length > 2 ? CN_NUM[s[2]] ?? 0 : 0);
  return NaN;
}

/** 相对表述：只识别、不换算 */
const RELATIVE = /(今天|今日|明天|明日|后天|大后天|本周[一二三四五六日天]?|这周[一二三四五六日天]?|下周[一二三四五六日天]?|周[一二三四五六日天]|星期[一二三四五六日天]|本月底|月底|月初|年初|年底|年前|尽快|尽早|稍后|近期|马上|截止前)/;

function atNoon(y, m, d) {
  const t = new Date(y, m - 1, d, 23, 59, 0, 0); // 仅日期时按当天 23:59
  return t.getTime();
}

function startOfToday() {
  const n = new Date();
  return new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
}

/**
 * @returns {{at:number|null, prec:'datetime'|'date'|'relative'|null, text:string|null}}
 */
export function parseChineseTime(input) {
  const s = String(input || '');
  if (!s.trim()) return { at: null, prec: null, text: null };

  // 1) ISO：2026-12-05 18:00
  let m = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (m) {
    const [, Y, M, D, hh, mm] = m;
    const at = hh != null
      ? new Date(+Y, +M - 1, +D, +hh, +mm, 0, 0).getTime()
      : atNoon(+Y, +M, +D);
    return { at, prec: hh != null ? 'datetime' : 'date', text: m[0] };
  }

  // 2) 中文日期：12月5日 / 十二月五日 + 可选时刻
  m = s.match(/([一二三四五六七八九十\d]{1,3})月([一二三四五六七八九十\d]{1,3})[日号]/);
  if (m) {
    const mo = cnToInt(m[1]);
    const da = cnToInt(m[2]);
    if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
      const after = s.slice(m.index + m[0].length, m.index + m[0].length + 14);
      const tm = after.match(/(?:上午|下午|晚上|中午|凌晨)?\s*(\d{1,2})[:：点时](\d{2})?/);
      let at, prec = 'date';
      if (tm) {
        let h = +tm[1];
        if (/下午|晚上|中午/.test(tm[0]) && h < 12) h += 12;
        if (/凌晨/.test(tm[0]) && h === 12) h = 0;
        const mi = tm[2] ? +tm[2] : 0;
        if (h <= 23 && mi <= 59) { at = new Date(new Date().getFullYear(), mo - 1, da, h, mi, 0, 0).getTime(); prec = 'datetime'; }
      }
      if (at == null) {
        const y = new Date().getFullYear();
        at = atNoon(y, mo, da);
        // 超过 6 个月以前，视为明年
        if (at < startOfToday() - 183 * 864e5) at = atNoon(y + 1, mo, da);
      }
      return { at, prec, text: m[0] + (tm ? tm[0] : '') };
    }
  }

  // 3) 只有时刻、没有日期（如「18:30 开始」）：按今天解释，归入待确认档。
  //    若该时刻今天已过，按明天算——通知里说「18:30」通常指最近的那次。
  const bare = s.match(/(?:上午|下午|中午|晚上|凌晨)?\s*(\d{1,2})\s*[:：]\s*(\d{2})/);
  if (bare && !/[年月日号]/.test(s)) {
    const c = parseClock(bare[0]);
    if (c) {
      const now = new Date();
      let at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), c.h, c.m, 0, 0).getTime();
      let basis = `今天 ${String(c.h).padStart(2, '0')}:${String(c.m).padStart(2, '0')}`;
      if (at < now.getTime()) {
        at += 864e5;
        const d = new Date(at);
        basis = `${d.getMonth() + 1}月${d.getDate()}日 ${String(c.h).padStart(2, '0')}:${String(c.m).padStart(2, '0')}（今天该时刻已过）`;
      }
      return { at, prec: 'inferred', text: bare[0].trim(), basis };
    }
  }

  // 4) 相对表述：分三档（改写决策 3）
  //    inferred — 有明确指代，按当前日期推算，展示带「？」待用户确认
  //    ask      — 模糊或远期，不推算，请用户设日期
  const rel = resolveRelative(s);
  if (rel.kind === 'inferred') {
    return { at: rel.at, prec: 'inferred', text: rel.text, basis: rel.basis };
  }
  if (rel.kind === 'ask') {
    return { at: null, prec: 'ask', text: rel.text };
  }

  return { at: null, prec: null, text: null };
}

/** 展示用：绝对时间转「12月5日 18:00」 */
export function fmtDeadline(at) {
  if (!at) return null;
  const d = new Date(at);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}月${d.getDate()}日 ${p(d.getHours())}:${p(d.getMinutes())}`;
}
