/**
 * 排序与「为什么是现在」（A）。
 * 决策 3 的连带：相对时间不换算，无法比较紧迫度，给固定权重并排在绝对时间之前——
 * 理由是不知何时截止的事，最该现在去问清楚。
 */

const MIN = 60 * 1000;

/**
 * 排序。
 * 推算出的截止时间（prec='inferred'）与绝对时间一样参与紧迫度计算，
 * 只在文案上标明是推算值。
 * 无法推算的（prec='ask'）不再霸占首位——它们要等用户设日期，
 * 排在已知时间的任务之后，由贴完后的汇总卡统一处理。
 */
export function scoreTask(task, now = Date.now()) {
  let score = 0;
  const why = [];

  if (task.deadline_at) {
    const hours = (task.deadline_at - now) / 36e5;
    const inferred = task.deadline_prec === 'inferred';
    if (hours < 0) {
      score += 1500 + Math.min(240, Math.abs(hours));
      why.push(`已逾期 ${Math.max(1, Math.round(Math.abs(hours)))} 小时`);
    } else {
      score += Math.max(300, 1000 - hours);
      if (hours < 1) why.push('还有不到 1 小时截止');
      else if (hours < 24) {
        // 24 小时内不等于「今天」——19 小时后可能已经跨到明天，按日历日判断
        const d = new Date(task.deadline_at);
        const n = new Date(now);
        const sameDay = d.toDateString() === n.toDateString();
        const dayWord = sameDay ? '今天' : `${d.getMonth() + 1}月${d.getDate()}日`;
        why.push(`${dayWord} ${fmtClock(task.deadline_at)} 截止，还剩 ${Math.round(hours)} 小时`);
      }
      else why.push(`${Math.ceil(hours / 24)} 天内截止`);
    }
    if (inferred) {
      why.push(`按「${task.deadline_text || '相对时间'}」推算，待你确认`);
    }
  } else if (task.deadline_prec === 'ask') {
    // 时间说不清的任务不插队，等用户设日期
    score += 200;
    why.push(`原文只写了「${task.deadline_text || '模糊时间'}」，需要你定个日期`);
  } else {
    score += 150;
    why.push('还没有截止时间');
  }

  const unconfirmed = Number(task.unconfirmed || 0);
  if (unconfirmed > 0) {
    score += 20 * unconfirmed;
    why.push(`有 ${unconfirmed} 项信息待确认`);
  }

  return { score, why: why.join('；') };
}

function fmtClock(at) {
  const d = new Date(at);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** 逾期优先，其次分数高者；同分用创建时间稳序 */
export function pickNext(tasks, now = Date.now()) {
  const open = tasks.filter((t) => !t.done_at);
  if (!open.length) return null;
  return open
    .map((t) => ({ t, s: scoreTask(t, now) }))
    .sort((a, b) => b.s.score - a.s.score || a.t.id - b.t.id)[0];
}
