/**
 * 用户画像：身份 + 地区。
 * 用途有两个，且两处必须一致：
 *   1. 注入检索词的语境词（「大学生」「广东」）
 *   2. 参与踩坑卡缓存键（决策 A：地区进键）
 * 缓存键包含地区，所以跨地区不会互相串用结果；同地区共享同一张卡。
 */

export const IDENTITIES = {
  college: { label: '大学生', terms: ['大学生', '高校'] },
  grad: { label: '研究生', terms: ['研究生', '高校'] },
  highschool: { label: '中学生', terms: ['中学生', '学校'] },
  fresh: { label: '职场新人', terms: ['职场新人', '员工'] },
  other: { label: '其他', terms: [] }
};

export const DEFAULT_PROFILE = { identity: 'college', region: '' };

function tableReady(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS profile (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    identity TEXT NOT NULL,
    region TEXT NOT NULL DEFAULT '',
    updated_at INTEGER NOT NULL
  )`);
}

export function getProfile(db) {
  tableReady(db);
  const row = db.prepare('SELECT identity,region FROM profile WHERE id=1').get();
  if (!row) return { ...DEFAULT_PROFILE };
  return {
    identity: IDENTITIES[row.identity] ? row.identity : DEFAULT_PROFILE.identity,
    region: String(row.region || '')
  };
}

export function setProfile(db, { identity, region } = {}) {
  tableReady(db);
  const id = IDENTITIES[identity] ? identity : DEFAULT_PROFILE.identity;
  // 地区只做长度与空白清理，不做地名校验：用户写「广东」「广州市天河区」都应该被接受
  const rg = String(region ?? '').replace(/\s+/g, '').slice(0, 20);
  db.prepare(
    `INSERT INTO profile(id,identity,region,updated_at) VALUES(1,?,?,?)
     ON CONFLICT(id) DO UPDATE SET identity=excluded.identity,region=excluded.region,updated_at=excluded.updated_at`
  ).run(id, rg, Date.now());
  return { identity: id, region: rg };
}

/** 画像在缓存键里的稳定片段；地区为空时不产生占位，保持旧键可复用 */
export function profileKeyPart(profile = DEFAULT_PROFILE) {
  const id = IDENTITIES[profile.identity] ? profile.identity : DEFAULT_PROFILE.identity;
  const rg = String(profile.region || '').trim();
  return rg ? `${id}@${rg}` : id;
}

/** 注入检索词的语境词；地区为空就不塞地域词，避免瞎猜 */
export function profileTerms(profile = DEFAULT_PROFILE) {
  const def = IDENTITIES[profile.identity] || IDENTITIES[DEFAULT_PROFILE.identity];
  const terms = [...def.terms];
  const rg = String(profile.region || '').trim();
  if (rg) terms.unshift(rg);
  return terms;
}

export function describeProfile(db) {
  const p = getProfile(db);
  return {
    ...p,
    identityLabel: (IDENTITIES[p.identity] || IDENTITIES.college).label,
    terms: profileTerms(p),
    options: Object.entries(IDENTITIES).map(([k, v]) => ({ id: k, label: v.label }))
  };
}
