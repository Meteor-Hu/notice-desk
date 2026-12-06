import { parseChineseTime } from './time.js';

/**
 * 证据校验闸门（D 骨架的核心）。
 * 原则：字段值的依据必须在原文中逐字存在，否则降级为待确认。
 * 允许忽略空白差异（原文常有全角空格/换行），但不允许改写或补全。
 */
export function findEvidence(rawText, evidence) {
  if (!evidence) return null;
  const direct = rawText.indexOf(evidence);
  if (direct !== -1) return { start: direct, end: direct + evidence.length };

  // 忽略空白的宽松匹配，同时把偏移映射回原文
  const stripped = [];
  const map = [];
  for (let i = 0; i < rawText.length; i++) {
    if (/\s/.test(rawText[i])) continue;
    stripped.push(rawText[i]);
    map.push(i);
  }
  const needle = evidence.replace(/\s+/g, '');
  if (!needle) return null;
  const at = stripped.join('').indexOf(needle);
  if (at === -1) return null;
  return { start: map[at], end: map[at + needle.length - 1] + 1 };
}

const ASK = {
  time: '请问这个任务的截止时间是？',
  method: '请问提交方式是线上还是线下、要交到哪里？',
  material: '请问需要准备哪些材料？',
  place: '请问在哪里办理或提交？',
  target: '请问具体交给谁或提交到哪个平台？'
};

export const FIELDS = ['time', 'method', 'material', 'place', 'target'];

/**
 * 只有截止时间是默认必填项。
 * 其余字段在通知里没提就不显示——「提交方式」几乎每条都缺，
 * 反复提示会稀释真正缺失的信息。
 */
export const REQUIRED_FIELDS = ['time'];

/**
 * 线索词：通知里出现这些词说明「这件事涉及该字段」，
 * 但抽取未必准确，此时才值得提示用户确认。
 */
const HINTS = {
  method: /(线上|线下|当面|邮寄|快递|扫码|上传|提交方式|交到|送到|纸质|电子版|打印)/,
  material: /(材料|资料|证件|证明|表格|表单|复印件|截图|照片|证书|成绩单|报告|论文|作业)/,
  place: /(教室|办公室|会议室|报告厅|实验室|体育馆|图书馆|中心|地点|地址|几号|楼|\d{3,4}室?|[一二三四五六七八九十\d]教)/,
  target: /(交给|提交到|发到|上传到|平台|系统|小程序|邮箱|群|老师|辅导员|班长|学院|教务)/
};

/** 通知里是否出现了该字段的线索 */
export function hasHint(field, rawText) {
  const re = HINTS[field];
  return re ? re.test(String(rawText || '')) : false;
}

/**
 * 校验单个字段：不通过则落 pending，并生成可复制的追问话术。
 * @returns {{field,state,value,evidence,span,reason,ask_text}}
 */
export function verifyField(field, value, evidence, rawText) {
  const base = { field, ask_text: null, reason: null, evidence: null, span: null, value: null };
  if (!value) {
    return { ...base, state: 'unconfirmed', reason: '原文未提及', ask_text: ASK[field] || `请问「${field}」是什么？` };
  }
  const span = findEvidence(rawText, evidence);
  if (!span) {
    return {
      ...base,
      state: 'unconfirmed',
      reason: '依据无法在原文中定位，已拒绝采信',
      ask_text: ASK[field] || `请问「${field}」是什么？`
    };
  }
  const out = {
    field,
    state: 'confirmed',
    value: String(value),
    evidence: String(evidence),
    span,
    reason: null,
    ask_text: null
  };

  if (field === 'time') {
    const t = parseChineseTime(String(value));
    if (!t.prec) {
      return { ...base, state: 'unconfirmed', reason: '原文有时间描述，但无法确认具体时刻', ask_text: ASK.time };
    }
    return { ...out, parsed: t };
  }
  return out;
}

/**
 * 统计并落库前的整理。
 * 字段保留规则：
 *   1. 已确认的一律保留
 *   2. 截止时间是必填项，缺了也要保留并提示
 *   3. 其余字段只有在通知里出现线索时才保留为待确认；没线索就不进卡片
 * @param {string} scopeText 判断线索的文本范围，默认用整条原文
 */
export function verifyTask(rawTask, rawText, scopeText = null) {
  const titleSpan = findEvidence(rawText, rawTask.evidence_title || rawTask.title);
  const hintScope = scopeText || rawText;
  const fields = [];
  const src = rawTask.fields || {};

  for (const f of FIELDS) {
    const v = src[f] || {};
    const r = verifyField(f, v.value, v.evidence, rawText);
    if (r.state === 'confirmed') { fields.push(r); continue; }
    if (REQUIRED_FIELDS.includes(f)) { fields.push(r); continue; }
    // 非必填且无线索 → 不显示，避免「提交方式」这类噪声
    if (hasHint(f, hintScope)) {
      fields.push({ ...r, reason: r.reason || '通知里提到了，但没写清楚' });
    }
  }

  return {
    title: rawTask.title,
    title_confirmed: Boolean(titleSpan),
    fields,
    unconfirmed: fields.filter((x) => x.state === 'unconfirmed').length
  };
}
