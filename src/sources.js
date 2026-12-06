/**
 * 来源分级：决定一条结果算「官方口径」还是「社区经验」。
 *
 * 只有真正的政府与教育域名算官方。像 lawtime.cn / findlaw.cn（律师引流站）、
 * max.book118.com（付费文档站）这类，真实检索里会混进 search global 的结果，
 * 挂上「官方口径」标签会误导用户，因此一律降级为社区经验。
 */

const OFFICIAL_SUFFIX = ['.gov.cn', '.edu.cn'];
const OFFICIAL_EXACT = ['gov.cn', 'edu.cn'];

/**
 * 低质域名黑名单：直接丢弃，不进任何分组。
 * 分三类：
 *   付费/下载墙  — 正文被截断，点进去要钱或要积分
 *   律师/机构引流 — 内容是获客话术，不是办事依据
 *   聚合/采集站   — 转载拼接，无原始出处
 */
const DROP_HOSTS = [
  // 付费文档与下载墙
  'book118.com', 'max.book118.com', 'doc88.com', 'docin.com', 'renrendoc.com',
  'mbalib.com', 'wenku.baidu.com', 'doc.mbalib.com', 'taodocs.com', 'zhuangpeitu.com',
  // 律师与机构引流
  'lawtime.cn', 'findlaw.cn', '66law.cn', 'lawpa.cn', 'hualv.com',
  'lvlin.com', 'kuaily.com', 'dlssrq.com',
  // 内容聚合与采集站
  'xuexila.com', 'oh100.com', 'zixuekaoshi.net', 'liuxue86.com',
  'baijiahao.baidu.com', 'sohu.com'
];

export function isDroppedHost(host = '') {
  const h = String(host).toLowerCase().replace(/^www\.|^m\./, '').replace(/\.$/, '');
  if (!h) return true;
  return DROP_HOSTS.some((d) => h === d || h.endsWith(`.${d}`));
}

export function isDroppedUrl(url = '') {
  return isDroppedHost(hostOf(url));
}

export function isOfficialHost(host = '') {
  const h = String(host).toLowerCase().replace(/^www\./, '').replace(/\.$/, '');
  if (!h) return false;
  if (OFFICIAL_EXACT.includes(h)) return true;
  return OFFICIAL_SUFFIX.some((s) => h.endsWith(s));
}

export function hostOf(url = '') {
  try { return new URL(url).hostname; } catch { return ''; }
}

export function isOfficialUrl(url = '') {
  return isOfficialHost(hostOf(url));
}

/**
 * 把两路检索结果重排为「官方口径」+「社区经验」。
 * - 官方组：仅白名单域名，来源可以是任意一路检索
 * - 社区组：知乎结果 + 未通过白名单的全网结果
 * - 跨组按 url 去重，官方优先占位
 * - 与用户画像语境词命中更多的条目排在前面（稳定排序，命中数相同保持原序）
 */
export function classify(zhihuItems = [], webItems = [], terms = [], limit = 3) {
  const seen = new Set();
  const official = [];
  const community = [];

  let dropped = 0;
  const take = (list, fromZhihu) => {
    for (const it of list) {
      if (!it || !it.url || seen.has(it.url)) continue;
      seen.add(it.url);
      // 付费墙与引流站直接丢弃，不进任何分组
      if (isDroppedUrl(it.url)) { dropped += 1; continue; }
      const entry = { ...it, origin: fromZhihu ? 'zhihu' : 'web' };
      if (isOfficialUrl(it.url)) official.push(entry);
      else community.push(entry);
    }
  };

  // 先吃全网结果，让官方域名优先占位；再吃知乎结果补社区组
  take(webItems, false);
  take(zhihuItems, true);

  return {
    official: rank(official, terms).slice(0, limit),
    community: rank(community, terms).slice(0, limit),
    dropped
  };
}

/** 画像语境词命中越多越靠前；命中数相同则保持调用方给的原始顺序 */
export function rank(items, terms = []) {
  if (!terms.length) return items;
  return items
    .map((x, i) => ({ x, i, s: relevance(x, terms) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((r) => r.x);
}

export function relevance(item, terms = []) {
  const hay = `${item.title || ''} ${item.snippet || ''}`;
  let hit = 0;
  for (const t of terms) {
    if (!t) continue;
    if (hay.includes(t)) hit += 1;
  }
  return hit;
}
