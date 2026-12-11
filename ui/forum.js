// 论坛: a public board next to 朋友圈. The feed (热搜 on top, then posts), a post with its replies as floors, and the
// user's own posts and replies. New posts, replies and the 热搜 are generated in the tavern page (host-apps.js).
import {rowWindow} from './row-window.js';
import {createView, esc, btn, field, input, textArea, heading, avatar, empty, menu} from './common.js';
import {icon} from './icons.js';
import {shareToChat} from './share-to-chat.js';
import {previewBlob} from './thumbs.js';
import {openImageViewer} from '../image-viewer.js';
import {viewerHeart} from './photo-heart.js';
import {downloadAction, shareAction} from '../download.js';
import {editTags} from '../host-ask.js';
import {pictureInputs, photoTags, photoPicture} from '../core/draw.js';

function ago(at) {
  const s = (Date.now() - at) / 1000;
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  const d = new Date(at);
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}
const count = n => n >= 10000 ? (n / 10000).toFixed(1).replace(/\.0$/, '') + '万' : String(n);

export function forumApp(ctx) {
  const {api} = ctx, v = createView(ctx, 'forum');
  let open = '', epoch = 0, posts = [], roles = new Set();
  const myName = () => api.readState().chat.profile?.name || api.userName?.() || '我';
  // 网名: everyone shows by their screen name on the board (the user's, set in 论坛 → … → 网名; characters' given or made up once).
  const net = () => api.readState().chat.netNames || {};
  const nameOf = who => who === 'me' ? net().me || myName() : net()[who] || who;
  const characters = () => new Set((api.chatContacts?.() || []).map(c => c.name));
  const face = (who, size) => who === 'me' ? avatar(myName(), 'none', size, 'me') : avatar(who, ctx.engineOf(who), size);
  const badge = (who, roles) => who === 'me' ? '<span class="forum-tag me">我</span>' : roles.has(who) ? '<span class="forum-tag">角色</span>' : '';
  const busy = () => api.forumBusy?.();
  // 帖子配图：懒加载中间尺寸的图，避免一次解码整页大图。
  const urls = new Map();
  const urlFor = async id => {
    if (urls.has(id)) return urls.get(id);
    const photo = await api.getPhoto(id);
    if (!photo?.blob) throw Error('这张配图找不到了');
    const url = ctx.win.URL.createObjectURL(photo.blob);
    urls.set(id, url);
    return url;
  };
  async function loadPhotos(root = v.root) {
    for (const img of root.querySelectorAll('img[data-photo]')) {
      const id = img.dataset.photo;
      if (!id || img.src || urls.has(id)) continue;
      try {
        const blob = await previewBlob(api, id);
        const src = blob ? ctx.win.URL.createObjectURL(blob) : await urlFor(id);
        urls.set(id, src);
        if (img.isConnected) img.src = src;
      } catch {}
    }
  }
  function picture(p) {
    if (p.photoId) {
      const url = urls.get(p.photoId);
      return `<button type="button" class="forum-photo" data-action="forum-view-photo" data-id="${esc(p.id)}"><img data-photo="${esc(p.photoId)}"${url ? ` src="${esc(url)}"` : ''} alt="${esc(nameOf(p.author))} 的配图" style="max-width:100%;max-height:340px;object-fit:contain;border-radius:10px;display:block"></button>`;
    }
    if (!p.imageTags && !p.imageDesc) return '';
    if (p.imageState === 'waiting') return '<p class="moment-note">配图正在画……</p>';
    if (p.imageState === 'failed') return `<button type="button" class="moment-note" data-action="forum-draw" data-id="${esc(p.id)}">${esc(p.imageNote || '配图没画出来')} · 点一下重画</button>`;
    return `<button type="button" class="moment-media" data-action="forum-draw" data-id="${esc(p.id)}">${esc(p.imageDesc || '这条帖子有配图')}<span class="moment-draw-hint">点一下画出来</span></button>`;
  }
  /** 帖子配图，点开看大图：多版左右滑、看参数、下载、分享、收藏、重画、改提示词、删除，和朋友圈一样。 */
  async function viewPhoto(p, img) {
    const versions = [];
    for (const photoId of [...new Set([...(p.imageVersions || []), p.photoId].filter(Boolean))]) {
      try {
        const photo = await api.getPhoto(photoId);
        if (photo) versions.push({photoId, photo, src: await urlFor(photoId)});
      } catch {}
    }
    if (v.disposed || !versions.length) return;
    const name = '论坛 · ' + (nameOf(p.author) || ''), drawn = !!(p.imageTags || p.imageDesc) && p.author !== 'me';
    const current = async () => { const now = await api.getForumPost?.(p.id); if (!now) throw Error('这条帖子已经不在了'); return now; };
    const redraw = async tags => {
      const paid = api.drawQuote?.().free === false, ask = api.paidPrompt?.();
      if (paid && ask && !await ctx.confirm(ask.title, ask.text)) return false;
      background(api.forumDrawImage(p.id, paid, tags));
    };
    const rewrite = async () => {
      const now = await current();
      const tags = await editTags({doc: ctx.doc, text: now.imageTags || '', ask: (text, mode, wish) => api.tagText ? api.tagText(text, mode, wish) : Promise.reject(Error('看中文和改要在酒馆里用')),
        about: '这张配图用的英文 tag。改了以后重画也用它；之前画的几版还在，可以左右滑着比。'});
      if (!tags?.trim()) return false;
      return redraw(tags.trim());
    };
    const inDraw = async i => {
      const now = await current(), names = [...api.getState().routes.map(r => r.name), api.userName?.() || '我'];
      const tags = photoTags({text: now.text, tags: now.imageTags, owner: now.author, names});
      ctx.openDraw({...pictureInputs(api.getState(), photoPicture(api.getState(), {text: now.text, tags: now.imageTags, owner: now.author, names})), tag: tags, seed: Number(versions[i].photo.info?.find(row => row[0] === '种子')?.[1])});
    };
    let viewer;
    const safe = fn => async i => { viewer?.close(); try { return await fn(i); } catch (error) { ctx.notify(error.message, {error: true}); return false; } };
    const heart = await viewerHeart(api, i => versions[i].photoId, ctx.notify);
    if (v.disposed) return;
    viewer = openImageViewer({doc: ctx.doc, from: img, caption: p.imageDesc || p.text || '',
      gallery: {items: versions.map(x => ({src: x.src, alt: p.imageDesc || p.text || '', info: x.photo.info})), index: Math.max(0, versions.findIndex(x => x.photoId === p.photoId)),
        onIndex: i => { const fn = api.forumPickImage; if (fn) fn(p.id, versions[i].photoId).then(() => render(), () => {}); }},
      actions: [heart, downloadAction(ctx.doc, i => ({source: versions[i].photo.blob, name}), ctx.notify), shareAction(ctx.doc, i => ({source: versions[i].photo.blob, name}), ctx.notify),
        ...(drawn ? [
          {label: '重画', run: safe(() => redraw())},
          {label: '改提示词再画', run: safe(rewrite)},
          ...(ctx.openDraw ? [{label: '在绘图中打开', run: safe(inDraw)}] : []),
          {label: '删除这版', danger: true, run: safe(async i => { if (!await ctx.confirm('删除这版配图？', versions.length > 1 ? '这条帖子换成别的一版。' : '这条帖子就没有配图了，之后可以再画。')) return false; await api.deletePhoto(versions[i].photoId); await render(); })}
        ] : [])].filter(Boolean)});
  }

  function thumb(p) {
    if (!p.photoId) return '';
    const url = urls.get(p.photoId);
    return `<img class="forum-thumb" data-photo="${esc(p.photoId)}"${url ? ` src="${esc(url)}"` : ''} alt="${esc(nameOf(p.author))} 的配图" style="max-width:100%;max-height:260px;object-fit:cover;border-radius:10px;display:block;margin:8px 0">`;
  }

  function card(p, roles) {
    return `<button type="button" class="forum-card" data-action="open-post" data-id="${esc(p.id)}">
      <span class="forum-author">${face(p.author, 28)}<b>${esc(nameOf(p.author))}</b>${badge(p.author, roles)}<time>${ago(p.at)}</time></span>
      ${p.title ? `<strong class="forum-title">${esc(p.title)}</strong>` : ''}<span class="forum-excerpt">${esc(p.text)}</span>
      ${thumb(p)}
      <span class="forum-meta"><span>${icon('eye')}${count(p.heat)}</span><span>${icon('bubble')}${p.replies.length}</span><span${p.liked ? ' class="on"' : ''}>${icon('heart', p.liked)}${count(p.likes)}</span></span></button>`;
  }
  // Up to a couple of hundred posts: only those near the screen are on the page.
  const feed = rowWindow({win: ctx.win, id: p => p.id, row: p => card(p, roles), filled: el => { loadPhotos(el).catch(() => {}); }});
  async function renderList(ticket) {
    const [all, hot] = await Promise.all([api.listForum(), api.forumHot()]);
    if (v.disposed || ticket !== epoch) return;
    posts = all;
    roles = characters();
    const tools = btn('forum-refresh', icon('refresh'), 'round-button', `aria-label="刷新：看看论坛上的新帖子" ${busy() ? 'disabled' : ''}`) + btn('forum-new', icon('add'), 'round-button', 'aria-label="发帖"') + btn('forum-options', icon('more'), 'round-button', 'aria-label="论坛设置"');
    v.draw(heading('论坛', tools, `Forum · ${posts.length}`)
      + (hot.length ? `<div class="forum-hot"><strong>${icon('star')}热搜</strong><ol>${hot.map((t, i) => `<li><span class="rank${i < 3 ? ' top' : ''}">${i + 1}</span>${esc(t)}</li>`).join('')}</ol></div>` : '')
      + (busy() ? '<p class="moments-busy" role="status">论坛正在刷新……</p>' : '')
      + (posts.length ? `<div class="forum-feed">${feed.html(posts)}</div>`
        : empty('论坛还没有帖子', '点右上角的刷新，角色和路人网友就会发帖、上热搜；也可以自己先发一个。每次刷新会调用一次模型。', 'bubble')));
    const box = v.root.querySelector('.forum-feed');
    if (box) feed.mount(box, v.root); else feed.stop();
  }
  async function renderPost(ticket) {
    const p = await api.getForumPost(open);
    if (v.disposed || ticket !== epoch) return;
    if (!p) { open = ''; return renderList(ticket); }
    feed.stop();
    const roles = characters();
    v.draw(heading('帖子', '', 'Forum')
      + `<article class="forum-post"><div class="forum-author">${face(p.author, 36)}<b>${esc(nameOf(p.author))}</b>${badge(p.author, roles)}<time>${ago(p.at)}</time></div>
        ${p.title ? `<h3 class="forum-title">${esc(p.title)}</h3>` : ''}<p class="forum-text">${esc(p.text)}</p>${picture(p)}
        <div class="forum-meta"><span>${icon('eye')}${count(p.heat)} 热度</span>${btn('forum-like', icon('heart', p.liked) + count(p.likes), 'text-button' + (p.liked ? ' on' : ''), `aria-pressed="${p.liked}" aria-label="${p.liked ? '取消点赞' : '点赞'}"`)}${btn('forum-reply', icon('bubble') + '回复', 'text-button', `data-to=""`)}${btn('forum-more', icon('more'), 'text-button', 'aria-label="转发或删除"')}</div></article>`
      + (busy() ? '<p class="moments-busy" role="status">大家正在回复……</p>' : '')
      + `<div class="forum-floors">${p.replies.map((r, i) => `<button type="button" class="forum-floor" data-action="${r.from === 'me' ? 'forum-my-reply' : 'forum-reply'}" data-to="${esc(r.from)}" data-reply="${esc(r.id)}">
          ${face(r.from, 30)}<span class="floor-body"><span class="floor-head"><b>${esc(nameOf(r.from))}</b>${badge(r.from, roles)}${r.from === p.author ? '<span class="forum-tag op">楼主</span>' : ''}<span class="floor-no">${i + 1}楼</span></span>
          <span class="floor-text">${r.to ? `回复 <b>${esc(nameOf(r.to))}</b>：` : ''}${esc(r.text)}</span></span></button>`).join('') || '<p class="hint">还没有回复。</p>'}</div>`);
  }
  async function render() {
    const ticket = ++epoch;
    await (open ? renderPost(ticket) : renderList(ticket));
    if (v.disposed || ticket !== epoch) return;
    loadPhotos();
  }

  /** Runs a model request in the background; the app shows it as busy and redraws when it ends. */
  function background(job, done) {
    render();
    job.then(result => { if (done) ctx.notify(done(result)); }).catch(error => ctx.notify(error.message, {error: true})).finally(() => render());
  }
  function sheet(title, html, action, run) {
    const d = ctx.dialog(title, html);
    d.body.addEventListener('click', e => {
      if (!e.target.closest(`[data-action="${action}"]`)) return;
      e.preventDefault();
      Promise.resolve().then(() => run(d)).catch(error => ctx.notify(error.message, {error: true}));
    });
    d.body.querySelector('input,textarea')?.focus();
    return d;
  }
  /** 网名: the user's and the characters' screen names on the board; empty ones are made up on the next refresh. */
  function netNames() {
    const names = net(), people = (api.chatContacts?.() || []).map(c => c.name);
    const d = ctx.dialog('网名', `<p class="help-copy">论坛上大家都用网名，路人和角色只看得到网名，不知道背后是谁。角色的网名空着的话，下次刷新论坛时会按人设起一个，之后一直用它。</p>
      <div class="group pad">${field('我的网名', input('net-me', names.me || '', 'text', `maxlength="30" placeholder="空着就显示「${esc(myName())}」"`))}
      ${people.map(n => field(n, input('net-' + n, names[n] || '', 'text', 'maxlength="30" placeholder="空着就让它起一个"'))).join('')}</div>
      <div class="actions">${btn('net-save', '保存', 'primary')}</div>`);
    d.body.addEventListener('click', e => {
      if (!e.target.closest('[data-action=net-save]')) return;
      const patch = {};
      for (const el of d.body.querySelectorAll('[data-field^="net-"]')) patch[el.dataset.field.slice(4)] = el.value.trim() || null;
      try { api.saveChatOptions({netNames: patch}); d.close(); ctx.notify('网名已保存'); render(); } catch (error) { ctx.notify(error.message, {error: true}); }
    });
  }
  function newPost() {
    const d = sheet('发帖', `<p class="hint forum-as">以「${esc(nameOf('me'))}」发帖 ${btn('net-names', '改网名', 'text-button')}</p>${field('标题', input('title', '', 'text', 'maxlength="60" placeholder="一句话说清楚想聊什么"'))}${field('正文', textArea('text', '', 'rows="5" maxlength="2000" placeholder="写点什么…"'))}
      <div class="actions">${btn('send-post', icon('send') + '发布', 'primary')}</div>`, 'send-post', async d => {
      const title = d.body.querySelector('[data-field=title]').value.trim(), text = d.body.querySelector('[data-field=text]').value.trim();
      if (!text) throw Error('正文写点什么再发');
      const post = await api.postForum({title, text});
      d.close(); open = post.id;
      if (api.forumReact) background(api.forumReact(post.id), () => '有人回复了你的帖子'); else render();
    });
    d.body.addEventListener('click', e => { if (e.target.closest('[data-action=net-names]')) { e.preventDefault(); d.close(); netNames(); } });
  }
  function replyTo(to = '') {
    const named = to && to !== 'me';
    sheet(named ? `回复 ${to}` : '回复', `${field('回复', textArea('text', '', `rows="3" maxlength="500" placeholder="${named ? '回复 ' + esc(to) : '说点什么…'}"`))}<div class="actions">${btn('send-reply', icon('send') + '发送', 'primary')}</div>`, 'send-reply', async d => {
      const text = d.body.querySelector('[data-field=text]').value.trim();
      if (!text) throw Error('写点什么再发送');
      const {reply} = await api.replyForum(open, {text, ...(named ? {to} : {})});
      d.close();
      if (api.forumReply) background(api.forumReply(open, reply.id)); else render();
    });
  }
  async function options() {
    const picked = await menu(ctx, '论坛', [
      {key: 'net-names', icon: 'edit', label: '网名', note: '你和角色在论坛上用的名字'},
      {key: 'edit-prompt', icon: 'edit', label: '帖子怎么写', note: '聊天预设里勾了「论坛」的规则（默认是「论坛口吻」）'},
      {key: 'clear-forum', icon: 'trash', label: '清空论坛', note: '所有帖子、回复和热搜', danger: true}]);
    if (picked === 'edit-prompt') { ctx.open('presets'); ctx.showPresetKind?.('chat'); }
    if (picked === 'net-names') netNames();
    if (picked === 'clear-forum' && await ctx.confirm('清空论坛？', '所有帖子、回复和热搜都会删除。')) { await api.clearForum(); open = ''; await render(); ctx.notify('论坛已清空'); }
  }

  v.back = () => { if (!open) return false; open = ''; render(); return true; };
  /** A post shared into a chat, opened from there (gone since: the list). */
  v.openPost = id => { open = String(id || ''); render().then(() => { v.root.scrollTop = 0; }).catch(() => {}); };
  v.refresh = () => render();
  v.on('click', '[data-action]', async el => {
    const post = posts.find(p => p.id === open);
    switch (el.dataset.action) {
      case 'forum-refresh': {
        const wish = ctx.ask ? await ctx.ask('刷新论坛', '这次想刷出什么内容？可以留空，留空就按默认的来。', '', '比如：多写几个人、写点吵架的、写某个角色') : '';
        if (wish === null) break;
        background(api.forumRefresh(wish), made => `刷出了 ${made.length} 个新帖子`);
        break;
      }
      case 'forum-new': newPost(); break;
      case 'forum-options': options(); break;
      case 'net-names': netNames(); break;
      case 'open-post': open = el.dataset.id; await render(); v.root.scrollTop = 0; break;
      case 'forum-like': { const p = post || await api.getForumPost(open); if (p) { await api.likeForum(open, !p.liked); await render(); } break; }
      case 'forum-draw': { const p = post || await api.getForumPost(open); if (p) background(api.forumDrawImage(open)); break; }
      case 'forum-view-photo': { const p = post || await api.getForumPost(open); if (p) viewPhoto(p, el.querySelector('img') || el); break; }
      case 'forum-reply': replyTo(el.dataset.to || ''); break;
      case 'forum-my-reply': if (await ctx.confirm('删除这条回复？')) { await api.deleteForumReply(open, el.dataset.reply); await render(); } break;
      // 0.9.35: 转发 to a chat (论坛 × 聊天) and 删除 live under ⋯.
      case 'forum-more': {
        const p = post || await api.getForumPost(open);
        if (!p) break;
        const picked = await menu(ctx, p.title || '帖子', [{key: 'share', icon: 'share', label: '转发', note: '发给联系人或群，TA 读得到帖子'}, {key: 'delete', icon: 'trash', label: '删除', note: '帖子和下面的回复', danger: true}]);
        if (picked === 'share') await shareToChat(ctx, {title: '转发给…', what: '帖子', message: {kind: 'post', post: {id: p.id, title: p.title || '', author: p.author, text: String(p.text || '').slice(0, 600)}}});
        if (picked === 'delete' && await ctx.confirm('删除这个帖子？', '帖子和下面的回复会一起删除。')) { await api.deleteForum(open); open = ''; await render(); }
        break;
      }
    }
  });
  render().catch(error => ctx.notify(error.message));
  return v;
}
