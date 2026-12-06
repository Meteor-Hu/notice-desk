import { createHash } from 'node:crypto';

export const PROMPT_VERSION = 'v1';

// 时间修饰不参与缓存键：让「在 12月8日 18:00 前完成X」与「X」落到同一张卡
const TIME_EXPR =
  /(在|于)?\s*(\d{4}\s*[-/年]\s*)?\d{1,2}\s*[-/月]\s*\d{1,2}\s*[日号]?\s*(\d{1,2}\s*[:：点时]\s*\d{0,2})?\s*(之前|以前|前|截止)?/g;

// 动作词与敬语不参与缓存键：让「完成医保参保材料」与「医保参保材料提交」共享经验
const NOISE_VERBS =
  /(请|务必|大家|各位同学|各位|同学们|需要|抓紧|尽快|及时|完成|提交|填写|填报|办理|参加|准备|上传|报名|确认|回复)/g;

/**
 * 归一化任务名，用于踩坑卡缓存键。
 * 目的：同一种任务共享同一张卡，而不是同一句话才共享。
 */
export function normalizeTitle(raw = '') {
  return String(raw)
    .normalize('NFKC')
    .replace(TIME_EXPR, '')
    .replace(/[（(]\s*\d+\s*[)）]/g, '')
    .replace(/第[一二三四五六七八九十百零\d]+[章节讲次周课]/g, '')
    .replace(NOISE_VERBS, '')
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。、；：！？,.;:!?·~—–\-_"'“”‘’《》〈〉()（）\[\]【】]/g, '')
    .toLowerCase();
}

/**
 * 缓存键 = sha256(归一化任务名 | 画像片段 | 版本)。
 * 画像进键（决策 A）：同地区共享一张卡，跨地区各存各的，
 * 避免把别的地区的规定发给用户。画像为空时退化为旧键形态。
 */
export function cacheKeyOf(title, profilePart = '') {
  const norm = normalizeTitle(title);
  const scope = profilePart ? `${norm}|${profilePart}` : norm;
  return createHash('sha256').update(`${scope}|${PROMPT_VERSION}`).digest('hex');
}

/** 展示用标题清洗：反复剥离「请/务必」「在…前」前缀与前置动词，直到稳定 */
const LEAD_TIME =
  /^\s*(在|于)?\s*(\d{4}\s*[-/年]\s*)?\d{1,2}\s*[-/月]\s*\d{1,2}\s*[日号]?\s*(\d{1,2}\s*[:：点时]\s*\d{0,2})?\s*(之前|以前|前|截止)?\s*/;
const LEAD_POLITE = /^\s*(请|务必|大家|各位同学|各位|同学们|需要|抓紧|尽快|及时)\s*/;
const LEAD_CONN = /^\s*(在|于)\s*/;
const LEAD_VERB = /^\s*(完成|提交|填写|填报|办理|准备|上传)\s*/;

export function cleanTitle(raw = '') {
  let s = String(raw).trim();
  for (let i = 0; i < 4; i++) {
    const before = s;
    s = s.replace(LEAD_POLITE, '').replace(LEAD_CONN, '').replace(LEAD_TIME, '').replace(LEAD_VERB, '');
    if (s === before) break;
  }
  const out = s.trim();
  return out || String(raw).trim();
}

/** 去掉知乎结果里的追踪参数，便于展示干净链接 */
export function stripUtm(url = '') {
  try {
    const u = new URL(url);
    for (const k of ['utm_medium', 'utm_source', 'utm_campaign', 'utm_term', 'utm_content']) {
      u.searchParams.delete(k);
    }
    return u.toString();
  } catch {
    return url;
  }
}
