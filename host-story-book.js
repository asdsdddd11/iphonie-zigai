// 柏宝书（ST-BaiBai-Book）桥接 —— 只通过公开 API（globalThis.STBaiBaiBook，apiVersion 1）读取，
// 不碰 chatMetadata / baiBaiBook 内部存储。
//
// 两个用途：
//  1. 剧情 App「柏宝书托管」：snapshot() 给 UI 只读展示（概览 / 总结 / 事实）。
//  2. 小手机各 App 的剧情上下文：textForApps() 拼成一段文本，由 host-memory 的 storyMemory() 读取。

const API_VERSION = 1;
const clean = v => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');

function bookApi() {
  const api = globalThis.STBaiBaiBook;
  return api && api.apiVersion === API_VERSION ? api : null;
}

function npcLine(n) {
  if (!n) return '';
  const name = clean(n.name);
  if (!name) return '';
  const bracket = [clean(n.gender), clean(n.age), clean(n.title)].filter(Boolean).join('·');
  let line = name + (bracket ? `（${bracket}）` : '');
  const rel = clean(n.relation);
  if (rel) line += ` —— 与主角：${rel}`;
  const tail = [];
  if (n.important) tail.push('主要角色');
  if (n.follow) tail.push('随行');
  else if (clean(n.location)) tail.push(`在：${clean(n.location)}`);
  if (clean(n.desc)) tail.push(`外貌：${clean(n.desc)}`);
  if (clean(n.outfit)) tail.push(`着装：${clean(n.outfit)}`);
  if (clean(n.condition)) tail.push(`状态：${clean(n.condition)}`);
  if (clean(n.personality)) tail.push(`性格：${clean(n.personality)}`);
  return tail.length ? `${line} 〔${tail.join('；')}〕` : line;
}

function itemLine(it) {
  if (!it) return '';
  const name = clean(it.name);
  if (!name) return '';
  let line = name;
  if (it.qty !== undefined && it.qty !== null && it.qty !== '') line += ` ×${it.qty}`;
  if (clean(it.desc)) line += `（${clean(it.desc)}）`;
  if (it.carried === false) line += ` · 存放：${clean(it.location) || '未记录'}`;
  return line;
}

function planLine(p) {
  if (!p) return '';
  const content = clean(p.content);
  if (!content) return '';
  const kind = p.kind === 'suspense' ? '悬念' : '计划';
  const status = p.status === 'resolved' ? '已了结' : '进行中';
  const extra = [p.targetTime && `目标时间：${clean(p.targetTime)}`, p.resolvedReason && `原因：${clean(p.resolvedReason)}`].filter(Boolean).join('；');
  return `[${kind}·${status}] ${content}${extra ? '（' + extra + '）' : ''}`;
}

function sceneLine(s) {
  if (!s) return '';
  const path = Array.isArray(s.path) && s.path.length ? s.path.map(clean).filter(Boolean).join(' / ') : clean(s.name);
  if (!path) return '';
  return clean(s.desc) ? `${path}（${clean(s.desc)}）` : path;
}

function lifeLine(l) {
  if (!l) return '';
  const who = l.subject === 'user' ? '我' : clean(l.subject);
  const text = clean(l.text);
  if (!text) return '';
  return `${who}：${text}`;
}

export function formatBookState(snap) {
  if (!snap) return '';
  const out = [];
  const st = snap.state || {};
  const where = [clean(st.time), clean(st.location)].filter(Boolean).join('，');
  if (where) out.push(`时间地点：${where}`);
  const p = snap.protagonist || {};
  const pLine = [clean(p.gender), clean(p.age), clean(p.identity)].filter(Boolean).join('·');
  const pTail = [
    clean(p.appearance) && `外貌：${clean(p.appearance)}`,
    clean(p.outfit) && `着装：${clean(p.outfit)}`,
    clean(p.condition) && `状态：${clean(p.condition)}`,
  ].filter(Boolean).join('；');
  if (pLine || pTail) out.push(`主角${pLine ? '（' + pLine + '）' : ''}${pTail ? '：' + pTail : ''}`);
  const npcs = (snap.npcs || []).slice(0, 20).map(npcLine).filter(Boolean);
  if (npcs.length) out.push('人物：\n' + npcs.map(l => '-' + l).join('\n'));
  const items = (snap.items || []).slice(0, 20).map(itemLine).filter(Boolean);
  if (items.length) out.push('物品：\n' + items.map(l => '-' + l).join('\n'));
  const plans = (snap.plans || []).slice(0, 12).map(planLine).filter(Boolean);
  if (plans.length) out.push('计划与悬念：\n' + plans.map(l => '-' + l).join('\n'));
  const scenes = (snap.scenes || []).slice(0, 12).map(sceneLine).filter(Boolean);
  if (scenes.length) out.push('场景：\n' + scenes.map(l => '-' + l).join('\n'));
  const life = (snap.lifeDetails || []).slice(0, 12).map(lifeLine).filter(Boolean);
  if (life.length) out.push('生活档案：\n' + life.map(l => '-' + l).join('\n'));
  return out.join('\n');
}

/** 给小手机各 App 的剧情上下文：历史摘要（柏宝书注入同口径）+ 当前状态。 */
export function storyBookText(cap = 0) {
  const api = bookApi();
  if (!api) return '';
  const out = [];
  try {
    const hist = api.getInjectedHistory?.();
    const t = clean(hist?.relativeText) || clean(hist?.text) || '';
    if (t) out.push('【柏宝书 · 历史剧情】\n' + (hist?.relativeText || t));
  } catch { /* none */ }
  try {
    const st = formatBookState(api.getSnapshot?.());
    if (st) out.push('【柏宝书 · 当前状态】\n' + st);
  } catch { /* none */ }
  const joined = out.join('\n\n');
  return cap > 0 ? joined.slice(0, cap) : joined;
}

export function createStoryBook({ context, settings, backend, notice = () => {} } = {}) {
  let wired = false;
  const changed = () => backend?.emit?.('story', { book: true });
  const watch = () => {
    if (wired || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
    wired = true;
    window.addEventListener('st-baibai-book:ready', changed);
    window.addEventListener('st-baibai-book:changed', changed);
  };
  watch();

  const readSettings = () => (typeof settings === 'function' ? settings() : settings) || {};
  const enabled = () => readSettings()?.general?.storySource === 'book';
  const available = () => !!bookApi();

  function snapshot() {
    const ctx = (typeof context === 'function' ? context() : context) || {};
    const chatOpen = Array.isArray(ctx.chat) && ctx.chat.length > 0;
    const chatName = clean(ctx.name2 || (ctx.groupId ? '群聊' : '')) || '';
    const api = bookApi();
    if (!api) {
      return { book: true, available: false, chatOpen, chatName, reason: '没有检测到柏宝书（ST-BaiBai-Book）的接口，请确认已安装并启用柏宝书' };
    }
    try {
      const snap = api.getSnapshot();
      let history = null;
      try { history = api.getHistory({}); } catch { /* none */ }
      let injected = null;
      try { injected = api.getInjectedHistory?.() || null; } catch { /* none */ }
      return {
        book: true,
        available: true,
        pluginVersion: api.pluginVersion || '',
        revision: snap?.revision ?? 0,
        chatOpen,
        chatName: snap?.chat?.characterName || chatName,
        chat: snap?.chat || null,
        coverage: snap?.coverage || null,
        state: snap?.state || {},
        protagonist: snap?.protagonist || {},
        npcs: Array.isArray(snap?.npcs) ? snap.npcs : [],
        items: Array.isArray(snap?.items) ? snap.items : [],
        plans: Array.isArray(snap?.plans) ? snap.plans : [],
        scenes: Array.isArray(snap?.scenes) ? snap.scenes : [],
        lifeDetails: Array.isArray(snap?.lifeDetails) ? snap.lifeDetails : [],
        itemLog: Array.isArray(snap?.itemLog) ? snap.itemLog : [],
        vars: snap?.vars || {},
        lines: {
          npcs: (snap?.npcs || []).map(npcLine).filter(Boolean),
          items: (snap?.items || []).map(itemLine).filter(Boolean),
          plans: (snap?.plans || []).map(planLine).filter(Boolean),
          scenes: (snap?.scenes || []).map(sceneLine).filter(Boolean),
          lifeDetails: (snap?.lifeDetails || []).map(lifeLine).filter(Boolean),
        },
        history: history ? {
          revision: history.revision,
          coverage: history.coverage || null,
          text: history.text || '',
          relativeText: history.relativeText || '',
          nodes: Array.isArray(history.nodes) ? history.nodes : [],
        } : null,
        injected: injected ? {
          coverage: injected.coverage || null,
          text: injected.text || '',
          relativeText: injected.relativeText || '',
          nodes: Array.isArray(injected.nodes) ? injected.nodes : [],
        } : null,
      };
    } catch (error) {
      return { book: true, available: false, chatOpen, chatName, reason: error?.message || String(error) };
    }
  }

  return { enabled, available, snapshot, text: storyBookText };
}
