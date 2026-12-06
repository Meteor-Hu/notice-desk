/**
 * 通知分条：把一整段群通知切成若干候选事项。
 *
 * 真实群通知的形态是「@全体成员 + 编号列表」，而不是单句。
 * 原来只按句号切分，导致编号条目被切碎、标题带序号前缀、整条漏抽。
 * 这里优先识别显式编号，退化时才按句切。
 */

// 1. / 1、/ 1） / （1） / ① / 一、
const NUM_HEAD = /^\s*(?:[（(]\s*\d{1,2}\s*[)）]|\d{1,2}\s*[.、．)）]|[①②③④⑤⑥⑦⑧⑨⑩]|[一二三四五六七八九十]\s*[、.．])\s*/;
const NUM_SPLIT = /(?=(?:^|\n)\s*(?:[（(]\s*\d{1,2}\s*[)）]|\d{1,2}\s*[.、．)）]|[①②③④⑤⑥⑦⑧⑨⑩]|[一二三四五六七八九十]\s*[、.．])\s*)/g;

const MENTION = /^\s*@\S+\s*/;
const PREAMBLE = /^(各位|同学们|全体成员|大家|通知|重要通知|紧急通知)[：:，,]?\s*/;

export function stripNumberHead(line = '') {
  return String(line).replace(NUM_HEAD, '').trim();
}

/** 是否存在显式编号列表（至少两条，避免把「1.」开头的单句误判） */
export function hasNumberedList(text = '') {
  const m = String(text).match(
    /(?:^|\n)\s*(?:[（(]\s*\d{1,2}\s*[)）]|\d{1,2}\s*[.、．)）]|[①②③④⑤⑥⑦⑧⑨⑩]|[一二三四五六七八九十]\s*[、.．])\s*\S/g
  );
  return Boolean(m && m.length >= 2);
}

/**
 * @returns {{text:string, index:number}[]} 候选事项，index 为在原文中的起始偏移
 */
export function segment(rawText = '') {
  const text = String(rawText || '');
  if (!text.trim()) return [];

  if (hasNumberedList(text)) {
    const parts = [];
    let cursor = 0;
    for (const chunk of text.split(NUM_SPLIT)) {
      const idx = text.indexOf(chunk, cursor);
      cursor = idx >= 0 ? idx + chunk.length : cursor;
      const body = chunk.replace(MENTION, '').trim();
      if (!body) continue;
      // 前言行（如「本周事项汇总，请仔细阅读：」）不含编号，跳过
      if (!NUM_HEAD.test(chunk) && parts.length === 0) continue;
      if (!NUM_HEAD.test(chunk)) continue;
      parts.push({ text: stripNumberHead(body), index: idx >= 0 ? idx : 0 });
    }
    if (parts.length >= 2) return parts;
  }

  // 回落：按行与句号切
  const out = [];
  let pos = 0;
  for (const line of text.split(/\n+/)) {
    const lineIdx = text.indexOf(line, pos);
    pos = lineIdx >= 0 ? lineIdx + line.length : pos;
    const clean = line.replace(MENTION, '').replace(PREAMBLE, '').trim();
    if (!clean) continue;
    let sub = 0;
    for (const sentence of clean.split(/[。；;]+/)) {
      const s = sentence.trim();
      if (!s) continue;
      const sIdx = text.indexOf(s, lineIdx >= 0 ? lineIdx + sub : 0);
      sub += sentence.length;
      out.push({ text: stripNumberHead(s), index: sIdx >= 0 ? sIdx : 0 });
    }
  }
  return out;
}
