import { verifyTask } from './evidence.js';
import { cleanTitle } from './text.js';
import { parseChineseTime } from './time.js';
import { extractSubDeadlines } from './subdeadlines.js';
import { segment } from './segment.js';

/**
 * 解析管线：通知原文 → 任务数组（字段带确认状态）。
 * 先尝试 LLM 结构化输出；未配置或失败时回落到规则抽取。
 * 无论走哪条路径，最终都要过 verifyTask 的证据闸门。
 */

const SYSTEM = `你是通知解析器。只输出 JSON，不要解释。
从用户的群通知中抽取可执行任务。规则：
1. 每个字段必须给出 evidence，且 evidence 必须是原文中连续出现的字符串。
2. 找不到依据时 value 与 evidence 同时为 null，禁止推测、禁止补全。
3. 相对时间（如"周五前""尽快"）原样写入，不要换算成具体日期。
4. 一条通知包含多个独立事项时输出多个 task，不要合并。
输出格式：
{"tasks":[{"title":"...","fields":{"time":{"value":null,"evidence":null},"method":{...},"material":{...},"place":{...},"target":{...}}}]}`;

function safeJson(text) {
  const a = text.indexOf('{');
  const b = text.lastIndexOf('}');
  if (a === -1 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch { return null; }
}

async function callLlm(rawText) {
  const key = process.env.LLM_API_KEY;
  const base = process.env.LLM_BASE_URL;
  if (!key || !base) return null;
  try {
    const r = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: process.env.LLM_MODEL || 'gpt-4o-mini',
        temperature: 0,
        messages: [
          { role: 'system', content: SYSTEM },
          { role: 'user', content: rawText }
        ]
      }),
      signal: AbortSignal.timeout(Number(process.env.LLM_TIMEOUT_MS || 15000))
    });
    if (!r.ok) return null;
    const j = await r.json();
    return safeJson(j.choices?.[0]?.message?.content || '');
  } catch {
    return null;
  }
}

/**
 * 规则抽取：先把通知分条（支持编号列表），再从每条里取字段。
 * 动作词只用于判断"这条是不是一件要做的事"，不再用来切标题——
 * 切标题改用"主体名词 + 动作"，否则会得到「到学习通」这种碎片。
 */
const ACTIONS = new RegExp(
  [
    '提交', '交到', '交上', '上交', '交', '填报', '填写', '报名', '上传', '领取',
    '办理', '回复', '确认', '打卡', '缴费', '打印', '准备', '完成', '签到',
    '开', '召开', '参加', '参会', '出席', '面试', '答辩', '考试', '体测', '测验',
    '答题', '测试', '讨论', '汇报', '排练', '培训', '讲座', '例会', '值班'
  ].join('|')
);

// 时间表达：绝对优先，相对兜底（相对时间不换算，见决策 3）
const TIME_PAT = new RegExp(
  [
    '\\d{4}\\s*[-/年]\\s*\\d{1,2}\\s*[-/月]\\s*\\d{1,2}\\s*[日号]?(?:\\s*\\d{1,2}\\s*[:：点时]\\s*\\d{0,2})?',
    '\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号](?:\\s*(?:上午|下午|中午|晚上|凌晨)?\\s*\\d{1,2}\\s*[:：点时]\\s*\\d{0,2})?',
    '(?:今天|今日|明天|明日|后天|大后天)(?:\\s*(?:上午|下午|中午|晚上)?\\s*\\d{1,2}\\s*[:：点时]\\s*\\d{0,2})?',
    '(?:本周|这周|下周|下个?星期)\\s*[一二三四五六日天]',
    '(?:周|星期)\\s*[一二三四五六日天]',
    '\\d{1,2}\\s*[:：]\\s*\\d{2}',
    '(?:尽快|尽早|近期|马上|月底|月初|学期末)'
  ].join('|'),
  'g'
);

const MATERIAL_PAT = /(身份证复印件|身份证|学生证|申请表|报名表|登记表|选题表|成绩单|获奖证书|证书|截图|照片|复印件|简历|证明|材料|作业|论文|报告)/;
const TARGET_PAT = /(学习通|超星|雨课堂|钉钉|企业微信|智慧树|中国大学MOOC|教务系统|问卷星|邮箱|班级群|微信群|小程序|辅导员办公室|学院办公室|教务处)/;
// 地点：只取「场所名词（+房号）」这一小段，不吞前面的状语。
// 否则「下午2点在三教301」会被整段当成地点，「前交到辅导员办公室」会带上「前交到」。
const PLACE_PAT = new RegExp(
  [
    '[\\u4e00-\\u9fa5]{1,4}(?:教学楼|实验楼|办公楼|宿舍楼|教)\\s*\\d{3,4}',
    '[\\u4e00-\\u9fa5]{2,6}(?:会议室|报告厅|办公室|实验室|体育馆|图书馆|服务中心|活动中心)',
    '\\d{3,4}\\s*(?:教室|室)'
  ].join('|')
);

// 标题里需要剔除的连接残渣：时间被挖掉后留下的「前」「截止时间为」等
const TITLE_NOISE = [
  /请\s*[在于到]\s*/g,                               // 「材料请在 交到…」
  /^[前后内]\s*/,                                    // 「前完成…」
  /^(?:之前|以前|截止|截至)\s*/,
  /\s*截止时间为?\s*/g,
  /\s*(?:截止|截至)\s*$/,
  /^\s*(?:在|于|到)\s*/,
  /\s*前\s*(?=交|提交|完成|报名|上传|办理)/g         // 「在 前交到…」
];

/**
 * 从一条文本里取「做什么」。
 * 策略：优先找「名词性主体 + 动作」的子句；时间状语与强调尾句都剔掉。
 * 不用整句，也不用最短片段——前者太长，后者会变成「到学习通」。
 */
export function titleOf(sentence = '') {
  let s = String(sentence).trim();
  s = s.replace(/[《》]/g, '');
  // 时间状语属于截止时间字段，不进标题
  s = s.replace(TIME_PAT, ' ').replace(/[（(]\s*[）)]/g, ' ');
  // 强调性尾句
  s = s.replace(
    /[，,]?\s*(?:逾期[^，,]*|请[^，,]{0,8}(?:抓紧|注意|知悉|提前[^，,]*)|没报的同学[^，,]*|全体(?:必须)?参加|务必[^，,]{0,8}参加|每[章节][^，,]*)\s*$/g,
    ''
  );

  const clauses = s.split(/[，,、；;]/).map((x) => x.trim()).filter(Boolean);
  const withAction = clauses.filter((c) => ACTIONS.test(c));

  // 含动作且带主体名词（≥2 个连续汉字在动作词之前）的子句最优
  const scored = (withAction.length ? withAction : clauses).map((c) => {
    const ai = c.search(ACTIONS);
    const head = ai > 0 ? c.slice(0, ai) : '';
    const hasSubject = /[\u4e00-\u9fa5]{2,}/.test(head);
    return { c, score: (hasSubject ? 100 : 0) + c.length };
  });
  let pick = scored.sort((a, b) => b.score - a.score)[0]?.c || s;

  // 若选中的子句没有主体（如「到学习通」），尝试拼上同句前文
  if (!/[\u4e00-\u9fa5]{2,}/.test(pick.slice(0, Math.max(0, pick.search(ACTIONS))))) {
    const idx = clauses.indexOf(pick);
    if (idx > 0) pick = `${clauses[idx - 1]}${pick}`;
  }

  pick = cleanTitle(pick);
  for (const re of TITLE_NOISE) pick = pick.replace(re, '');
  pick = pick.replace(/\s+/g, ' ').replace(/[。.、，,；;：:\s]+$/, '').trim();

  if (pick.length < 4) {
    let whole = cleanTitle(s);
    for (const re of TITLE_NOISE) whole = whole.replace(re, '');
    whole = whole.replace(/\s+/g, ' ').trim();
    if (whole.length > pick.length) pick = whole;
  }
  return pick.slice(0, 24) || '待处理事项';
}

function firstMatch(re, text) {
  const m = String(text).match(re instanceof RegExp && re.global ? new RegExp(re.source, '') : re);
  return m ? m[0] : null;
}

// 绝对日期（不含时刻）：优先于相对表述。
// 「周三（12月10日）下午2点」里相对词出现得更早，按位置取会丢掉确定日期。
const ABS_DATE_PAT = new RegExp(
  [
    '\\d{4}\\s*[-/年]\\s*\\d{1,2}\\s*[-/月]\\s*\\d{1,2}\\s*[日号]?',
    '\\d{1,2}\\s*月\\s*\\d{1,2}\\s*[日号]'
  ].join('|')
);

// 时刻可以和日期不相邻：「（12月10日）下午2点」中间隔着括号
const CLOCK_PAT = /(?:上午|下午|中午|晚上|凌晨)?\s*\d{1,2}\s*[:：点时]\s*\d{0,2}\s*分?/;

// 相对日期词（不含时刻部分），用于与时刻拼接
const REL_DAY_PAT = /(?:今天|今日|明天|明日|后天|大后天|下\s*个?\s*(?:周|星期)\s*[一二三四五六日天]?|(?:本|这)\s*(?:周|星期)\s*[一二三四五六日天]|(?:周|星期)\s*[一二三四五六日天])/;

/**
 * 时间抽取：日期与时刻分别找，再拼成一个可解析的串。
 * 这样「周三（12月10日）下午2点」能得到「12月10日下午2点」→ 14:00，
 * 而不是只拿到日期、被默认成当天 23:59。
 */
function pickTime(sent) {
  const s = String(sent);
  const clock = firstMatch(CLOCK_PAT, s);
  // 纯粹的「8章」「30分钟」之类不算时刻
  const validClock = clock && /[:：点时]/.test(clock) ? clock.trim() : null;

  const absDate = firstMatch(ABS_DATE_PAT, s);
  if (absDate) return validClock ? `${absDate}${validClock}` : absDate;

  const relDay = firstMatch(REL_DAY_PAT, s);
  if (relDay) return validClock ? `${relDay}${validClock}` : relDay;

  // 只有时刻没有日期（如「18:00 截止」），交给下游按今天解释
  if (validClock) return validClock;
  return firstMatch(TIME_PAT, s);
}

// 地点前常见的引导词，匹配到场所名后往左剥掉它们
const PLACE_LEAD = /(?:[前后内]?\s*(?:交到|提交到|送到|送至|交至|上交到|在|于|到|至|去)\s*)$/;

/**
 * 地点抽取：先在原文中定位场所名词，再向左剥掉引导词。
 * 直接用正则连带前缀会把「下午2点在」「前交到」一起吃进来，
 * 所以这里只信任场所名词本身，前缀逐个剥离。
 */
export function extractPlace(sentence = '') {
  const s = String(sentence);
  const m = s.match(PLACE_PAT);
  if (!m) return null;
  let cand = m[0].trim();
  // 场所名左侧若紧贴引导词或数字残留，逐字向右收缩
  for (let guard = 0; guard < 8; guard += 1) {
    const before = cand;
    cand = cand.replace(/^[\s，,。：:、]+/, '');
    cand = cand.replace(/^(?:交到|提交到|送到|送至|交至|上交到|在|于|到|至|去|前|后|内|点|分)/, '');
    if (cand === before) break;
  }
  cand = cand.trim();
  // 证据必须能在原文逐字定位（D 骨架要求），否则一律弃用
  if (cand.length < 3 || !s.includes(cand)) return null;
  return cand;
}

// 带明确截止时间的条目本身就是一件事，即使没写动作词。
// 「课程论文截止时间为12月12日23:59」没有「交」字，但显然是任务。
const DEADLINE_CUE = /(截止|截至|之前|前|逾期|限时|开始|开班|结束)/;

export function ruleExtract(rawText) {
  const text = String(rawText || '');
  const segs = segment(text);
  const candidates = segs.filter(
    (s) => ACTIONS.test(s.text) || (DEADLINE_CUE.test(s.text) && TIME_PAT.test(s.text))
  );
  const pool = candidates.length ? candidates : segs.length ? segs : [{ text: text.trim(), index: 0 }];

  return pool.slice(0, 12).map(({ text: sent }) => {
    const time = pickTime(sent);
    // 拼接出的「12月10日下午2点」不是原文连续子串（中间隔着括号），
    // 证据改用能在原文定位的日期/时刻片段，值仍用拼接结果供解析。
    const timeEvidence = time && sent.includes(time)
      ? time
      : firstMatch(ABS_DATE_PAT, sent) || firstMatch(REL_DAY_PAT, sent) || firstMatch(CLOCK_PAT, sent) || time;
    const material = firstMatch(MATERIAL_PAT, sent);
    const target = firstMatch(TARGET_PAT, sent);
    const place = extractPlace(sent);

    return {
      title: titleOf(sent),
      segText: sent,
      evidence_title: sent.slice(0, 8),
      fields: {
        time: time ? { value: time, evidence: timeEvidence } : { value: null, evidence: null },
        place: place ? { value: place, evidence: place } : { value: null, evidence: null },
        material: material ? { value: material, evidence: material } : { value: null, evidence: null },
        target: target ? { value: target, evidence: target } : { value: null, evidence: null },
        method: null
      }
    };
  });
}

/**
 * @returns {Promise<{tasks:Array, engine:'llm'|'rule'}>}
 */
export async function parseNotice(rawText) {
  const llm = await callLlm(rawText);
  const engine = llm && Array.isArray(llm.tasks) && llm.tasks.length ? 'llm' : 'rule';
  const rawTasks = engine === 'llm' ? llm.tasks : ruleExtract(rawText);

  const tasks = rawTasks.map((t) => {
    // 线索判断只看这一条的文本，否则整篇里任何一处「材料」都会让每条都提示
    const verified = verifyTask(t, rawText, t.segText || rawText);
    const timeField = verified.fields.find((f) => f.field === 'time');
    let deadline_at = null;
    let deadline_prec = null;
    let deadline_text = null;
    let deadline_basis = null;

    if (timeField && timeField.state === 'confirmed') {
      const parsed = timeField.parsed || parseChineseTime(timeField.value);
      deadline_at = parsed.at;
      deadline_prec = parsed.prec;
      deadline_text = parsed.text || timeField.value;
      deadline_basis = parsed.basis || null;
    }

    // 多截止点优先只看本条；本条没有再退回整篇（单句通知的场景）
    const ownSubs = t.segText ? extractSubDeadlines(t.segText) : [];
    const subs = ownSubs.length >= 2 ? ownSubs : extractSubDeadlines(rawText);

    return {
      title: t.title,
      fields: verified.fields,
      unconfirmed: verified.unconfirmed,
      deadline_at,
      deadline_basis,
      deadline_prec,
      deadline_text,
      sub_deadlines: subs
    };
  });

  return { tasks, engine };
}
