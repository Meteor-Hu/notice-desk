const $ = (id) => document.getElementById(id);
const api = (p, o) => fetch(p, o).then((r) => r.json());

let current = null;
let lastSource = null;

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove('on'), 1800);
}

function hourText() {
  const d = new Date();
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function fmtClockDate(ts) {
  const d = new Date(ts);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function isoDate(ts) {
  const d = new Date(ts);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fmtDeadline(t) {
  if (t.deadline_at) {
    const base = fmtClockDate(t.deadline_at);
    // 推算值未确认时带「？」，提醒用户这是算出来的，不是原文写的
    if (t.deadline_prec === 'inferred' && !t.deadline_confirmed) return `${base} <span class="qmark">？</span>`;
    return base;
  }
  if (t.deadline_prec === 'ask') return `原文只写「${t.deadline_text || '模糊时间'}」，待定日期`;
  return null;
}

/** 推算值的行内确认条：就是它 / 自己填 */
function inlineConfirm(t) {
  if (t.deadline_confirmed) return '';
  if (t.deadline_prec === 'inferred' && t.deadline_at) {
    return `<div class="confirm-inline">
      <span style="font-size:12px;color:var(--amber)">${t.deadline_basis || `按「${t.deadline_text}」推算`}</span>
      <button class="ok" data-acc="${t.id}">就是它</button>
      <input type="date" data-set="${t.id}" value="${isoDate(t.deadline_at)}">
    </div>`;
  }
  if (t.deadline_prec === 'ask') {
    return `<div class="confirm-inline">
      <span style="font-size:12px;color:var(--amber)">给它定个日期</span>
      <input type="date" data-set="${t.id}">
    </div>`;
  }
  return '';
}

function renderQuota(q) {
  if (!q) return;
  const low = (x) => x.used >= x.limit;
  $('quota').innerHTML = `
    <span class="pill ${low(q.zhihu_search) ? 'low' : ''}">知乎检索 ${Math.max(0, q.zhihu_search.limit - q.zhihu_search.used)}/${q.zhihu_search.limit}</span>
    <span class="pill ${low(q.global_search) ? 'low' : ''}">全网检索 ${Math.max(0, q.global_search.limit - q.global_search.used)}/${q.global_search.limit}</span>`;
}

function tagFor(source, card) {
  if (source === 'cache') return `<span class="tag cache">来源：缓存 · 命中 ${card.hits || 1} 次</span>`;
  if (source === 'live') return '<span class="tag live">来源：实时检索</span>';
  if (source === 'quota') return '<span class="tag">额度已用完</span>';
  if (source === 'error') return '<span class="tag">检索失败</span>';
  return '';
}

function pitSection(card, source) {
  const official = card?.official || [];
  const community = card?.community || [];
  if (!official.length && !community.length) {
    const msg = card?.message || '暂无可用经验，先只给你任务本身。';
    return `<div class="pit"><h2>踩坑卡</h2><div class="empty">${msg}</div></div>`;
  }
  // 整组为空时不渲染标题，避免出现空标签
  const grp = (label, list, note) => {
    if (!list.length) return '';
    const items = list.map((i) => `
      <div class="item">
        <a href="${i.url}" target="_blank" rel="noopener">${i.title}</a>
        <p>${i.snippet || ''}</p>
        <div class="src">${i.host || ''}${i.votes ? ` · 赞 ${i.votes}` : ''}${i.author ? ` · ${i.author}` : ''}</div>
      </div>`).join('');
    return `<div class="grp"><div class="lbl"><b>${label}</b>${note ? ` <span>${note}</span>` : ''}</div>${items}</div>`;
  };
  const missNote = card.partial
    ? `<div class="empty">${card.missing === 'web' ? '全网来源暂缺' : '知乎来源暂缺'}</div>`
    : '';
  const ctx = (card.terms || []).filter(Boolean).join(' / ');
  return `<div class="pit">
    <h2>踩坑卡 <small>${source === 'cache' ? '来自缓存，未重复检索' : '本次实时检索'}${ctx ? ` · 按「${ctx}」检索` : ''}</small></h2>
    ${grp('官方口径', official, '仅 gov.cn / edu.cn')}
    ${grp('社区经验', community)}
    ${missNote}
  </div>`;
}

function timeline(t) {
  if (!t.sub_deadlines || t.sub_deadlines.length < 2) return '';
  const chips = t.sub_deadlines.map((s, i) => {
    const d = new Date(s.at);
    const hh = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return `<i class="${i === 0 ? 'now' : ''}">${s.label} ${hh}</i>`;
  }).join('');
  return `<div class="timeline"><h2>这条通知里有 ${t.sub_deadlines.length} 个截止点，按时间顺序</h2><div class="tl">${chips}</div></div>`;
}

const FIELD_LABEL = {
  time: '截止时间', method: '提交方式', material: '所需材料',
  place: '办理地点', target: '提交对象'
};

function unconfirmedBlock(t) {
  const miss = (t.fields || []).filter((f) => f.state === 'unconfirmed');
  if (!miss.length) return '';
  const names = miss.map((f) => FIELD_LABEL[f.field] || f.field);
  const rows = miss.slice(0, 3).map((f) => `
    <div class="ask">
      <span>${f.ask_text || `请问「${f.field}」是什么？`}</span>
      <button data-ask="${encodeURIComponent(f.ask_text || '')}">复制</button>
    </div>`).join('');
  return `<div class="warn">
    <b>${miss.length} 项原文没说清，先别猜</b>
    ${names.join('、')}
    ${rows}
  </div>`;
}

function renderCard(t, card, source) {
  const dl = fmtDeadline(t);
  document.querySelectorAll('.toast').forEach(() => {});
  $('stack').querySelectorAll('.card').forEach((el) => {});
  const el = document.createElement('div');
  el.className = 'card enter';
  el.innerHTML = `
    <div class="meta">
      <span class="tag">任务 ${t.id}</span>
      ${tagFor(source, card)}
      <span>${hourText()} 更新</span>
    </div>
    <h1>${t.title}</h1>
    <p class="why">为什么是现在：${t.why || '还没有其他待办'}</p>
    ${dl ? `<span class="deadline ${t.deadline_at ? (t.deadline_prec === 'inferred' && !t.deadline_confirmed ? 'inferred' : '') : 'ok'}">${dl}</span>` : `<span class="deadline ok">还没有截止时间</span>`}
    ${inlineConfirm(t)}
    ${unconfirmedBlock(t)}
    ${timeline(t)}
    ${pitSection(card, source)}
    <div class="actions">
      <button class="main" id="doneBtn">完成了</button>
      <button class="ghost" id="pasteBtn2">再贴一条</button>
    </div>`;

  $('cardView').classList.remove('hidden');
  $('cardView').innerHTML = '';
  $('cardView').appendChild(el);
  $('pasteView').classList.add('hidden');
  $('allWrap').classList.remove('hidden');

  el.querySelector('#doneBtn').onclick = () => finish(el, t.id);
  el.querySelector('#pasteBtn2').onclick = () => showPaste();
  el.querySelectorAll('[data-acc]').forEach((b) => {
    b.onclick = () => setDeadline(b.dataset.acc, { mode: 'accept' });
  });
  el.querySelectorAll('[data-set]').forEach((inp) => {
    inp.onchange = () => {
      if (!inp.value) return;
      const at = new Date(`${inp.value}T23:59:00`).getTime();
      setDeadline(inp.dataset.set, { mode: 'set', at });
    };
  });
  el.querySelectorAll('[data-ask]').forEach((b) => {
    b.onclick = () => {
      navigator.clipboard?.writeText(decodeURIComponent(b.dataset.ask));
      toast('追问话术已复制');
    };
  });
}

async function finish(el, id) {
  el.classList.add('leaving');
  await api(`/api/tasks/${id}/done`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({})
  });
  setTimeout(loadNext, 380);
}

async function loadNext() {
  $('cardView').innerHTML = '';
  const r = await api('/api/tasks/next');
  renderQuota(r.quota);
  if (!r.task) {
    $('cardView').classList.remove('hidden');
    $('cardView').innerHTML = '<div class="done-note">今天清空了。明天见。</div>';
    $('pasteView').classList.add('hidden');
    return;
  }
  current = r.task;
  const c = await api(`/api/cards/${r.task.id}`);
  renderQuota(c.quota);
  lastSource = c.source;
  renderCard(r.task, c.card, c.source);
  loadAll();
}

async function loadAll() {
  const r = await api('/api/tasks');
  const box = $('allList');
  box.innerHTML = (r.tasks || []).map((t) => {
    const d = t.deadline_at
      ? new Date(t.deadline_at).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      : (t.deadline_prec === 'relative' ? '待确认' : '未定');
    return `<div><span>${t.title}</span><span>${d}</span></div>`;
  }).join('') || '<div><span>没有待办</span><span></span></div>';
}

function showPaste() {
  $('pasteView').classList.remove('hidden');
  $('cardView').classList.add('hidden');
  $('allWrap').classList.add('hidden');
  $('pasteText').focus();
}

$('pasteBtn').onclick = async () => {
  const text = $('pasteText').value.trim();
  if (!text) return toast('先粘贴一条通知');
  $('pasteBtn').disabled = true;
  $('pasteBtn').textContent = '解析中…';
  try {
    const r = await api('/api/ingest', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text })
    });
    if (r.error) return toast(r.message || '解析失败');
    $('pasteText').value = '';
    toast(`抽出 ${r.count} 件事`);
    // 先处理时间说不清的，再处理同天撞车的；都没有就直接进单卡
    if (openTimeSheet(r.pending)) return;
    if (openClashSheet(r.clashes)) return;
    await loadNext();
  } finally {
    $('pasteBtn').disabled = false;
    $('pasteBtn').textContent = '解析';
  }
};

$('allBtn').onclick = () => {
  $('allList').classList.toggle('hidden');
  if (!$('allList').classList.contains('hidden')) loadAll();
};

loadNext();

/* ---------- 我的情况（身份 + 地区） ---------- */

let profile = { identity: 'college', region: '', options: [], terms: [] };
let pendingIdentity = 'college';

function renderProfBtn() {
  const label = profile.identityLabel || '大学生';
  const rg = profile.region ? ` · ${profile.region}` : '';
  $('profBtn').textContent = `${label}${rg}`;
}

function renderChips() {
  $('identChips').innerHTML = (profile.options || [])
    .map((o) => `<button type="button" data-id="${o.id}" aria-pressed="${o.id === pendingIdentity}">${o.label}</button>`)
    .join('');
  $('identChips').querySelectorAll('button').forEach((b) => {
    b.onclick = () => { pendingIdentity = b.dataset.id; renderChips(); renderPreview(); };
  });
}

function renderPreview() {
  const rg = $('regionInput').value.trim();
  const opt = (profile.options || []).find((o) => o.id === pendingIdentity);
  const parts = [rg, opt?.label].filter(Boolean);
  $('termPreview').textContent = parts.length
    ? `检索时会带上：${parts.join(' / ')}`
    : '未填地区时，只按身份检索，不猜地域。';
}

async function loadProfile() {
  const r = await api('/api/profile');
  profile = r.profile || profile;
  pendingIdentity = profile.identity;
  renderProfBtn();
}

function openSheet() {
  pendingIdentity = profile.identity;
  $('regionInput').value = profile.region || '';
  renderChips();
  renderPreview();
  $('profSheet').classList.remove('hidden');
  $('regionInput').focus();
}

$('profBtn').onclick = openSheet;
$('profCancel').onclick = () => $('profSheet').classList.add('hidden');
$('regionInput').oninput = renderPreview;
$('regionInput').onkeydown = (e) => { if (e.key === 'Enter') $('profSave').click(); };
$('profSheet').onclick = (e) => { if (e.target === $('profSheet')) $('profSheet').classList.add('hidden'); };

$('profSave').onclick = async () => {
  const prev = `${profile.identity}|${profile.region}`;
  const r = await api('/api/profile', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ identity: pendingIdentity, region: $('regionInput').value.trim() })
  });
  profile = r.profile || profile;
  pendingIdentity = profile.identity;
  renderProfBtn();
  $('profSheet').classList.add('hidden');
  const changed = `${profile.identity}|${profile.region}` !== prev;
  toast(changed ? '已保存，这件事会按新场景重新查' : '已保存');
  if (changed) loadNext();
};

loadProfile();

/* ---------- 截止时间确认 ---------- */

async function setDeadline(id, payload) {
  const r = await api(`/api/tasks/${id}/deadline`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
  if (r.error) return toast(r.message || '时间无效');
  toast(payload.mode === 'accept' ? '时间已确认' : '已按你填的日期设定');
  return r.task;
}

/* ---------- 贴完后的时间汇总卡 ---------- */

function timeRow(t) {
  const guess = t.deadline_at
    ? `<div class="guess">推算：<b>${fmtClockDate(t.deadline_at)}</b> <span class="qmark">？</span></div>`
    : '<div class="guess" style="color:var(--amber)">算不出具体日期，需要你填</div>';
  const ops = t.deadline_at
    ? `<button class="ok" data-acc="${t.id}">就是它</button>
       <span style="font-size:12px;color:var(--ink3)">或</span>
       <input type="date" data-set="${t.id}" value="${isoDate(t.deadline_at)}">`
    : `<input type="date" data-set="${t.id}">
       <button data-later="${t.id}">先放最后</button>`;
  return `<div class="trow" data-row="${t.id}">
    <div class="tt">${t.title}</div>
    <div class="orig">原文：「${t.deadline_text || '未提及时间'}」${t.deadline_basis ? ` · ${t.deadline_basis}` : ''}</div>
    ${guess}
    <div class="ops">${ops}</div>
  </div>`;
}

function settleRow(id, label) {
  const row = document.querySelector(`[data-row="${id}"]`);
  if (!row) return;
  row.classList.add('settled');
  row.insertAdjacentHTML('beforeend', `<div class="done-tag">${label}</div>`);
  if (!document.querySelectorAll('.trow:not(.settled)').length) {
    setTimeout(() => { $('timeSheet').classList.add('hidden'); loadNext(); }, 420);
  }
}

function openTimeSheet(pending) {
  if (!pending || !pending.length) return false;
  $('timeHead').textContent = `有 ${pending.length} 项时间需要你定一下`;
  $('timeList').innerHTML = pending.map(timeRow).join('');
  $('timeSheet').classList.remove('hidden');

  $('timeList').querySelectorAll('[data-acc]').forEach((b) => {
    b.onclick = async () => {
      await setDeadline(b.dataset.acc, { mode: 'accept' });
      settleRow(b.dataset.acc, '已确认');
    };
  });
  $('timeList').querySelectorAll('[data-set]').forEach((inp) => {
    inp.onchange = async () => {
      if (!inp.value) return;
      const at = new Date(`${inp.value}T23:59:00`).getTime();
      await setDeadline(inp.dataset.set, { mode: 'set', at });
      settleRow(inp.dataset.set, `已设为 ${inp.value}`);
    };
  });
  $('timeList').querySelectorAll('[data-later]').forEach((b) => {
    b.onclick = () => settleRow(b.dataset.later, '先放最后，之后可在卡片上改');
  });
  return true;
}

$('timeLater').onclick = () => { $('timeSheet').classList.add('hidden'); loadNext(); };
$('timeSheet').onclick = (e) => {
  if (e.target === $('timeSheet')) { $('timeSheet').classList.add('hidden'); loadNext(); }
};

/* ---------- 同一天多件事：定时刻或定先后 ---------- */

function hhmm(ts) {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

function clashRow(c) {
  const t = c.task;
  const day = new Date(t.deadline_at);
  const dayLabel = `${day.getMonth() + 1}月${day.getDate()}日`;
  const sibs = c.sameDay
    .map((o) => `<div>· ${o.title} —— <b>${hhmm(o.deadline_at)}</b></div>`)
    .join('');
  return `<div class="crow" data-crow="${t.id}">
    <div class="ct">${t.title}</div>
    <div class="cd">原文只给了日期：${dayLabel}（默认排到 23:59）</div>
    <div class="sib"><div style="margin-bottom:4px">当天还有：</div>${sibs}</div>
    <div class="cop">
      <input type="time" data-time="${t.id}" step="300">
      <button class="ok" data-settime="${t.id}">就用这个时刻</button>
      <button data-before="${t.id}">排在这几件之前</button>
      <button data-after="${t.id}">维持最后</button>
    </div>
  </div>`;
}

function settleClash(id, label) {
  const row = document.querySelector(`[data-crow="${id}"]`);
  if (!row) return;
  row.classList.add('settled');
  row.insertAdjacentHTML('beforeend', `<div class="done-tag">${label}</div>`);
  if (!document.querySelectorAll('.crow:not(.settled)').length) {
    setTimeout(() => { $('clashSheet').classList.add('hidden'); loadNext(); }, 420);
  }
}

async function setTimeOfDay(id, hhmmStr) {
  const row = document.querySelector(`[data-crow="${id}"]`);
  const base = new Date(Number(row?.dataset.at || Date.now()));
  const [h, m] = hhmmStr.split(':').map(Number);
  const at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), h, m, 0, 0).getTime();
  return setDeadline(id, { mode: 'set', at });
}

function openClashSheet(clashes) {
  if (!clashes || !clashes.length) return false;
  // 记录每行对应的日期，供设时刻时复用
  $('clashList').innerHTML = clashes.map(clashRow).join('');
  clashes.forEach((c) => {
    const row = document.querySelector(`[data-crow="${c.task.id}"]`);
    if (row) row.dataset.at = String(c.task.deadline_at);
  });
  $('clashSheet').classList.remove('hidden');

  $('clashList').querySelectorAll('[data-settime]').forEach((b) => {
    b.onclick = async () => {
      const id = b.dataset.settime;
      const inp = document.querySelector(`[data-time="${id}"]`);
      if (!inp.value) return toast('先选一个时刻');
      await setTimeOfDay(id, inp.value);
      settleClash(id, `已设为 ${inp.value}`);
    };
  });

  // 「排在这几件之前」：把该任务时刻提到同天最早一件之前 30 分钟
  $('clashList').querySelectorAll('[data-before]').forEach((b) => {
    b.onclick = async () => {
      const id = b.dataset.before;
      const c = clashes.find((x) => String(x.task.id) === id);
      const row = document.querySelector(`[data-crow="${id}"]`);
      const base = new Date(Number(row.dataset.at));
      const earliest = Math.min(...c.sameDay.map((o) => o.deadline_at));
      const e = new Date(earliest);
      const at = new Date(base.getFullYear(), base.getMonth(), base.getDate(), e.getHours(), e.getMinutes(), 0, 0).getTime() - 30 * 60000;
      await setDeadline(id, { mode: 'set', at });
      settleClash(id, `已排到 ${hhmm(at)}（最早一件之前）`);
    };
  });

  $('clashList').querySelectorAll('[data-after]').forEach((b) => {
    b.onclick = () => settleClash(b.dataset.after, '维持 23:59，排最后');
  });
  return true;
}

$('clashLater').onclick = () => { $('clashSheet').classList.add('hidden'); loadNext(); };
$('clashSheet').onclick = (e) => {
  if (e.target === $('clashSheet')) { $('clashSheet').classList.add('hidden'); loadNext(); }
};
