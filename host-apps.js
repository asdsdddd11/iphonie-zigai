import {readStoryLines} from './story-exact.js';
// 论坛 and 查手机, tavern side. Like 朋友圈, they are generated apart from the story with the tavern's connected model (or
// the phone's own text model) and nothing is written into the story. One model request per app at a time.
import {currentDm} from './core/chats.js';
import {buildForumRequest, parseForum, postLines, screenName, forumBringText} from './core/forum.js';
import {buildPeekRequest, parsePeek, peekId, mergePeek, sharedPeekChats, keepSharedPeek} from './core/peek.js';
import {findRoute, roleStore} from './core/routes.js';
import {pickCrowd, activityNames} from './core/moments.js';
import {inSpace, activeChatPreset, cleanTagged} from './core/chat.js';
import {worldInfoFor, loreOptions} from './host-lore.js';
import {pictureInputs, sizeFor, photoPicture, tagTextRequest, tagTextAnswer, photoCast} from './core/draw.js';

const PEOPLE = 12;

export function createAppsHost({context, settings, backend, memory = null, notice = () => {}}) {
  const busy = {forum: null, peek: null}, pending = new Map();
  const userName = () => context()?.name1 || '我';
  const userPersona = () => String(context()?.powerUserSettings?.persona_description || '').slice(0, 1500);
  function card(name) {
    const c = context()?.characters?.find(ch => ch?.name === name);
    if (!c) return '';
    return [c.description, c.personality && '性格：' + c.personality].filter(Boolean).join('\n')
      .replaceAll('{{char}}', name).replaceAll('{{user}}', userName()).slice(0, 1500);
  }
  /** Everyone who can post here; a forum request names at most PEOPLE of them (pick). */
  const people = () => backend.crowd().map(c => ({name: c.name, persona: c.persona, card: c.persona ? '' : card(c.name)}));
  /** The forum's posts here, newest first. */
  const feed = async () => (await backend.apps.list('forum')).filter(p => inSpace(p, backend.here()));
  /** Who this request names: everyone when they fit, else a turn of them (core/moments.js pickCrowd). */
  const pick = (everyone, story, posts, must = []) => pickCrowd(everyone, {limit: PEOPLE, must: must.filter(n => n && n !== 'me'), story, active: activityNames(posts.slice(0, 40))});
  const lore = (preset, crowd, story, texts) => preset.lore === false ? Promise.resolve('') : worldInfoFor(context, {...loreOptions(preset), report: (...args) => backend.reportDiagnostic?.(...args), persona: userPersona(), characters: crowd.map(p => p.persona || p.card).join('\n'),
    texts: [...story.map(r => `${r.name}: ${r.text}`), ...texts], always: [crowd.map(p => p.name).join('、')]});
  async function ask(ctx, prompt, preset, use) {
    return cleanTagged(String(await backend.generateText(ctx, {prompt, trimNames: false, use}) || ''), preset.cleanTags);
  }
  /** One request per app at a time; the phone shows it as busy. */
  function run(app, key, task) {
    if (pending.has(key)) return pending.get(key);
    const previous = busy[app], ctx = context(), valid = backend.spaceGuard?.() || (() => true);
    const result = (previous ? previous.catch(() => {}) : Promise.resolve()).then(() => {
      if (!valid()) throw Error('酒馆聊天已切换，请回原聊天重试');
      return task(ctx);
    });
    const next = result.finally(() => { pending.delete(key); if (busy[app] === next) busy[app] = null; backend.emit(app, {busy: !!busy[app]}); });
    pending.set(key, next); busy[app] = next; backend.emit(app, {busy: true});
    return next;
  }
  const base = () => {
    const s = settings(), preset = activeChatPreset(s.chat);
    return {s, preset, everyone: people(), user: userName()};
  };

  // ---------- 论坛 ----------
  /** 网名 on the forum: {me: the user's, name: a character's}. */
  const netNames = () => ({...(settings().chat?.netNames || {})});
  /** Screen names the model made up for characters who had none: kept, so they stay the same. */
  async function keepNames(names, crowd) {
    const have = netNames(), fresh = Object.fromEntries(Object.entries(names || {}).filter(([name]) => name !== 'me' && !have[name] && crowd.some(c => c.name === name)));
    if (Object.keys(fresh).length) try { backend.saveChatOptions({netNames: fresh}); } catch { /* made up again next time */ }
  }
  function drawNewForum(posts) {
    if (settings().forum?.images !== false) {
      for (const post of posts || []) if (post.imageTags && !post.photoId) forumDrawImage(post.id).catch(() => {});
    }
  }
  /** 对这次转出来的 tag 不满意：用原中文描述重新转一次，再重画。 */
  async function forumRetag(postId) {
    const post = await backend.apps.get(postId);
    if (!post || post.kind !== 'forum') throw Error('这个帖子已经不在了');
    if (!post.imageDesc) throw Error('这条帖子没有中文配图描述，没法重新生成');
    await backend.setForumImage(postId, {imageTags: ''});
    return forumDrawImage(postId, {allowPaid: true});
  }
  // ---------- 论坛评论带到正文（和聊天 bring 同一套路，独立槽位） ----------
  const FORUM_BRING_KEY = 'sttts.bring.forum';
  let forumPending = null;
  try { const p = JSON.parse(globalThis.localStorage?.getItem(FORUM_BRING_KEY) || 'null'); forumPending = p?.postId && p?.text ? p : null; } catch { forumPending = null; }
  const keepForumBring = () => { try { if (forumPending) globalThis.localStorage?.setItem(FORUM_BRING_KEY, JSON.stringify(forumPending)); else globalThis.localStorage?.removeItem(FORUM_BRING_KEY); } catch { /* this visit only */ } };
  /** 把用户的一条论坛回复（连同帖子与被回复的评论）挂给下一次正文。 */
  async function forumBring(postId, replyId) {
    const post = await backend.apps.get(postId);
    if (!post || post.kind !== 'forum') throw Error('这个帖子已经不在了');
    const reply = (post.replies || []).find(r => r.id === replyId && r.from === 'me');
    if (!reply) throw Error('这条回复已经不在了');
    const before = forumPending;
    forumPending = { postId, replyId, count: 1, text: forumBringText({user: userName(), post, reply, handles: netNames()}) };
    keepForumBring();
    backend.emit?.('forum', { bring: true });
    return { ...forumPending, replaced: before ? before.count : 0 };
  }
  function pendingForumBring() {
    return forumPending && { postId: forumPending.postId, replyId: forumPending.replyId, count: forumPending.count };
  }
  function cancelForumBring() {
    const p = forumPending; forumPending = null; keepForumBring();
    if (p) backend.emit?.('forum', { bring: false });
    return true;
  }
  /** 给 inject() 的扩展提示。真回复用一次就清（和聊天 bring 一样）。 */
  function forumBringPlan(type, dryRun) {
    if (!forumPending) return [];
    const i = activeChatPreset(settings().chat).injection, inChat = i.position === 'in_chat';
    const entry = { key: 'sttts.entry.bring.forum', text: forumPending.text, position: {in_chat: 1, in_prompt: 0, before_prompt: 2}[i.position], depth: inChat ? i.depth : 0, role: inChat ? {system: 0, user: 1, assistant: 2}[i.role] : 0 };
    if (type && !['quiet', 'impersonate'].includes(type) && !dryRun) {
      forumPending = null; keepForumBring();
      notice('论坛评论已带进这次正文');
      backend.emit?.('forum', { bring: false });
    }
    return [entry];
  }
  /** 帖子和回复被删时，让挂着的论坛 bring 自动失效（和聊天 bring 的 checkPending 一样）。 */
  async function checkForumPending() {
    const p = forumPending;
    if (!p) return;
    try {
      const post = await backend.apps.get(p.postId);
      if (forumPending !== p) return;
      const ok = !!post && post.kind === 'forum' && (post.replies || []).some(r => r.id === p.replyId && r.from === 'me');
      if (ok) return;
      forumPending = null; keepForumBring();
      notice('这条论坛回复已经不在了，不会带进正文');
      backend.emit?.('forum', { bring: false });
    } catch { /* 读取失败先不动 */ }
  }
  backend.subscribe?.(event => {
    if (event?.type === 'forum' && event.bring === undefined && forumPending) checkForumPending().catch(() => {});
  });
  /** New posts and the 热搜. */
  function forumRefresh({auto=false, wish=''}={}) {
    return run('forum', 'forum:refresh', async ctx => {
      backend.assertSpaceReady();const valid=auto?backend.spaceGuard():()=>true;
      // The card asked for: the tavern may move to another one while the model writes.
      const space = backend.cardKey(), save = backend.saveKey(), hotId = backend.hotId(), {s, preset, everyone, user} = base(), handles = netNames();
      const imagesOn = s.forum?.images !== false;
      const posts = await feed(), recent = posts.slice(0, 8), hot = (await backend.apps.get(hotId))?.topics || [];
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), crowd = pick(everyone, story, posts);
      const prompt = buildForumRequest({prompts: settings().promptRules, preset, handles, images: imagesOn, earlier: memory?.storyMemory() || '', mode: 'posts', people: crowd, story, user, userPersona: userPersona(), recent, hot, lore: await lore(preset, crowd, story, [...hot, ...recent.map(p => p.title)]), wish: String(wish || '').slice(0, 300)});
      const found = parseForum(await ask(ctx, prompt, preset, 'forum'), {user, mode: 'posts', handles});
      if(!valid())throw Error('酒馆聊天已切换，这次论坛刷新没有写入');
      await keepNames(found.names, crowd);
      if(!valid())throw Error('酒馆聊天已切换，这次论坛刷新没有写入');
      if (!found.posts.length) throw Error('这次没有刷出新帖子，可以再刷新一次');
      if (found.hot.length) await backend.setForumHot(found.hot, hotId);
      if(!valid())throw Error('酒馆聊天已切换，这次论坛刷新没有写入');
      const withState = found.posts.map(p => ({...p, ...(p.imageTags && imagesOn ? {imageState: 'waiting'} : {})}));
      const saved = await backend.addForumPosts(withState, {space, save,source:'auto',autoBatch:auto?crypto.randomUUID():''});
      drawNewForum(saved);
      return saved;
    });
  }
  /**
   * Draws a forum post's picture. Without allowPaid, only free-tier images draw automatically; paid engines wait for
   * user confirmation. Supports custom `tags` (改提示词再画 / 手动给旧帖配图) and keeps prior versions for swiping.
   */
  async function forumDrawImage(postId, {allowPaid = false, tags = ''} = {}) {
    const cleanTags = String(tags || '').trim();
    if (cleanTags) await backend.setForumImage(postId, {imageTags: cleanTags});
    const post = await backend.apps.get(postId);
    if (!post || post.kind !== 'forum') throw Error('这个帖子已经不在了');
    // B 模式：只有中文描述（imageDesc），画之前先转成英文 tag，存回去下次不再转
    if (!post.imageTags && post.imageDesc) {
      if (!allowPaid && backend.drawQuote?.()?.free === false) throw Object.assign(Error('要花钱'), {code: 'PAID'});
      const names = [...settings().routes.map(r => r.name), userName()];
      const owner = post.author === 'me' || settings().routes.some(r => r.name === post.author) ? post.author : '';
      const text0 = [post.title, post.text].filter(Boolean).join('：');
      const looks = photoCast({text: text0, tags: '', owner, names, roles: settings().routes}).map(n => settings().routes.find(r => r.name === n)?.appearance).filter(Boolean);
      const desc = looks.length ? `${post.imageDesc}\n\n画面里的人都是已登记角色，固定外貌：${looks.join('；')}。写 tag 时不要写发色、瞳色、发型、体型和服装款式，这些由插件补；只写动作、姿势、表情、场景、光线、构图。` : post.imageDesc;
      const made = tagTextAnswer(await backend.generateText(context(), {use: 'picture', prompt: tagTextRequest(settings(), desc, 'tags'), plainText: true, trimNames: false, responseLength: 1500})).replace(/\s+/g, ' ').trim().slice(0, 6000);
      if (!made) throw Error('没把配图描述写成画图用的 tag，再点一次试试');
      await backend.setForumImage(postId, {imageTags: made});
      post.imageTags = made;
    }
    if (!post.imageTags) throw Error('这条帖子还没有配图描述');
    if (!backend.drawReady()) { await backend.setForumImage(postId, {imageState: 'failed', imageNote: backend.drawMissing()}); return null; }
    try {
      const routeNames = settings().routes.map(r => r.name);
      const names = [...routeNames, userName()];
      const owner = post.author === 'me' || routeNames.includes(post.author) ? post.author : '';
      const text = [post.title, post.text].filter(Boolean).join('：');
      const input = pictureInputs(settings(), photoPicture(settings(), {text, tags: post.imageTags, owner, names}), '');
      await backend.setForumImage(postId, {imageState: 'waiting', imageNote: ''});
      const shortTitle = (post.title || post.author || '帖子').replace(/[\\/:*?"<>|\s]+/g, '').slice(0, 18) || '帖子';
      const result = await backend.generateImage({...input, allowPaid, name: `论坛-${shortTitle}`, key: `forum:${postId}`, label: `论坛 · ${shortTitle}`});
      const now = await backend.apps.get(postId);
      await backend.setForumImage(postId, {
        photoId: result.photoId,
        imageVersions: [...(now?.imageVersions || []), now?.photoId, result.photoId].filter(Boolean),
        imageState: 'done',
        imageNote: '',
      });
      return result.photoId;
    } catch (error) {
      await backend.setForumImage(postId, {imageState: 'failed', imageNote: error.code === 'PAID' ? backend.paidPrompt().note : error.message}).catch(() => {});
      throw error;
    }
  }
  /** Replies to the user's new post. */
  function forumReact(postId) {
    return run('forum', `forum:react:${postId}`, async ctx => {
      const {preset, everyone, user} = base(), handles = netNames();
      const post = await backend.apps.get(postId);
      if (!post) throw Error('这个帖子已经不在了');
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), crowd = pick(everyone, story, await feed());
      const prompt = buildForumRequest({prompts: settings().promptRules, preset, handles, earlier: memory?.storyMemory() || '', mode: 'react', people: crowd, story, user, userPersona: userPersona(), post, lore: await lore(preset, crowd, story, [postLines(post, user)])});
      const found = parseForum(await ask(ctx, prompt, preset, 'forum'), {user, mode: 'react', handles});
      await keepNames(found.names, crowd);
      if (!found.replies.length) throw Error('这次没有人回复，可以再试一次');
      return backend.addForumReplies(postId, found.replies);
    });
  }
  /** Answers to the user's reply. */
  function forumReply(postId, replyId) {
    return run('forum', `forum:reply:${postId}:${replyId}`, async ctx => {
      const {preset, everyone, user} = base(), handles = netNames();
      const post = await backend.apps.get(postId), mine = post?.replies.find(r => r.id === replyId);
      if (!post || !mine) throw Error('这条回复已经不在了');
      // The post's author, whom the reply answers and who already spoke under it are in the answer's list.
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration), crowd = pick(everyone, story, await feed(), [post.author, mine.to, ...post.replies.map(r => r.from)]);
      // Keep the topic in one scan unit: even a shallow scan needs the original question and recent discussion.
      const discussion = postLines(post, user) + `\n本次回复${mine.to ? '（回复 ' + mine.to + '）' : ''}：${mine.text}`;
      const prompt = buildForumRequest({prompts: settings().promptRules, preset, handles, earlier: memory?.storyMemory() || '', mode: 'reply', people: crowd, story, user, userPersona: userPersona(), post, reply: mine, lore: await lore(preset, crowd, story, [discussion])});
      const found = parseForum(await ask(ctx, prompt, preset, 'forum'), {user, mode: 'reply', handles});
      await keepNames(found.names, crowd);
      if (!found.replies.length) throw Error('这次没有人接话，点这条回帖的 ⋯ → 重试');
      return backend.addForumReplies(postId, found.replies);
    });
  }

  // ---------- 查手机 ----------
  /** Looks into a character's phone: a new snapshot, or (keep) what is new since last time put onto the old one. */
  function peekLook(name, {keep = false} = {}) {
    return run('peek', `peek:${name}:${keep}`, async ctx => {
      const key = backend.spaceKey(), {preset, user} = base(), contact = backend.contacts().find(c => c.name === name);
      if (!contact) throw Error(`联系人里没有「${name}」`);
      const person = {name, persona: contact.persona, card: contact.persona ? '' : card(name)};
      const thread = currentDm(await backend.threads(), name);
      const history = thread ? (await backend.chats.get(thread.id)).messages.filter(m => m.kind !== 'system').slice(-20) : [];
      const story = await readStoryLines(ctx.chat, preset, user, settings().narration);
      const remembered = memory ? await memory.aboutPeople([name]).catch(() => '') : '';
      let before = keep ? (await backend.apps.get(peekId(name, key))) || (key ? await backend.apps.get(peekId(name)) : null) : null;
      const routes = backend.seen?.routes || settings().routes;
      if (before?.ownerKey && before.ownerKey !== (roleStore(findRoute(routes, name)) || name)) before = null;
      const snapshots = (await backend.apps.list('peek')).filter(p => (p.space || '') === key);
      const shared = sharedPeekChats(name, snapshots, routes);
      const prompt = buildPeekRequest({prompts: settings().promptRules, preset, before, earlier: memory?.storyMemory() || '', person, story, user, userPersona: userPersona(), history, memory: remembered, images: !!backend.drawReady(), lore: await lore(preset, [person], story, history.map(m => m.text || ''))});
      if (shared.length) prompt[0].content += '\n【双方已看到的共同聊天，保持原样，不要重写】\n' + shared.map(c => `【聊天】${c.with}\n${c.lines.map(l => `${l.from}：${l.text}`).join('\n')}`).join('\n');
      const found = parsePeek(await ask(ctx, prompt, preset, 'peek'), {name, user});
      for (const c of found.chats) {
        c.with = findRoute(routes, c.with)?.name || c.with;
        c.withKey = roleStore(findRoute(routes, c.with)) || c.with;
      }
      return backend.savePeek({name, ...keepSharedPeek(mergePeek(before, found), shared), ownerKey: roleStore(findRoute(routes, name)) || name}, key);
    });
  }

  /** Draws one photo of a character's album (index 'wallpaper': their wallpaper, upright). Without allowPaid, only when
   *  the free tier covers it. */
  const drawing = new Map();
  async function peekDraw(name, index, {allowPaid = false, prompt, version, replacement, expected} = {}) {
    const valid=backend.spaceGuard?.() || (()=>true),space=backend.spaceKey();
    const snap=(await backend.apps.get(peekId(name,space))) || (space ? await backend.apps.get(peekId(name)) : null),id=snap?.id;
    const wall=index==='wallpaper',pick=doc=>wall?doc.wallpaper:doc.photos?.[index],photo=snap && structuredClone(pick(snap));
    if(!photo || !valid())throw Error('这张照片已经不在当前手机里');
    if(expected && (expected.id!==id || expected.at!==snap.at || expected.text!==photo.text || expected.tags!==photo.tags))throw Error('手机内容已变化，请重新打开图片');
    const key=id+':'+snap.at+':'+index;
    const set=patch=>backend.appsMutate('peek',()=>backend.apps.change(id,doc=>{
      const target=pick(doc);
      if(!valid() || doc.at!==snap.at || !target || target.tags!==photo.tags || target.text!==photo.text || target.photoId!==photo.photoId)throw Error('手机内容已经更新，生成的图片保留在相册，没有覆盖原图');
      Object.assign(target,patch);
    }));
    const versions=[...new Set([...(photo.imageVersions||[]),photo.photoId].filter(Boolean))];
    if(replacement!==undefined){
      if(drawing.has(key) || !await backend.library.getPhoto(replacement)) throw Error('图片不可用或正在重画');
      await set({photoId:replacement,imageVersions:[...new Set([...versions,replacement])].slice(-100),state:'done'});return replacement;
    }
    if(version!==undefined){
      if(drawing.has(key))throw Error('正在重画，请稍后再选版本');
      if(!versions.includes(version))throw Error('这版图片已经不在了');
      await set({photoId:version});return version;
    }
    if(drawing.has(key))return drawing.get(key);
    let tags=prompt===undefined?photo.tags:String(prompt).trim().slice(0,6000);
    // B 模式：只有中文描述（text），画之前先转成英文 tag，存回去下次不再转
    if(!tags && prompt===undefined && photo.text){
      if(!allowPaid && backend.drawQuote?.()?.free===false)throw Object.assign(Error('要花钱'),{code:'PAID'});
      const made=tagTextAnswer(await backend.generateText(context(),{use:'picture',prompt:tagTextRequest(settings(),photo.text,'tags'),plainText:true,trimNames:false,responseLength:1500})).replace(/\s+/g,' ').trim().slice(0,6000);
      if(!made)throw Error('没把照片的描述写成画图用的 tag，再点一次试试');
      await set({tags:made});photo.tags=made;tags=made;
    }
    if(!tags)throw Error('这张照片还没有画图用的描述');
    if(!backend.drawReady())throw Error(backend.drawMissing()+'，相册只能看文字');
    const work=(async()=>{
      try {
        await set({state:'waiting',note:''});
        const names=[...settings().routes.map(r=>r.name),userName()],picture=photoPicture(settings(),{text:photo.text,tags,owner:name,names});
        const input=pictureInputs(settings(),picture,'');
        if(wall){const up=sizeFor(input.params,'竖'),side=up.width,snap64=n=>Math.max(64,Math.round(n/64)*64);input.params={...input.params,...(up.width===up.height?{width:snap64(side*.8125),height:snap64(side*1.1875)}:up)};}
        if(!valid())throw Error('聊天已切换，旧的重绘任务已停止');
        const result=await backend.generateImage({...input,allowPaid,name:'查手机-'+name,key:'peek:'+name+':'+index,label:'查手机 · '+name+(wall?' · 壁纸':'')});
        await set({photoId:result.photoId,imageVersions:[...new Set([...versions,result.photoId])].slice(-100),tags,state:'done',note:''});
        return result.photoId;
      }catch(error){await set({state:'failed',note:error.code==='PAID'?backend.paidPrompt().note:String(error.message).slice(0,200)}).catch(()=>{});throw error;}
    })();
    drawing.set(key,work);try{return await work;}finally{if(drawing.get(key)===work)drawing.delete(key);}
  }

  let autoChecking=false;
  const counters=new Map();
  async function storyReplied(id) {
    const opts=settings().forum||{};
    if(!opts.auto){counters.clear();return;}
    const ctx=context(),message=ctx?.chat?.[id];
    if(!Number.isInteger(id)||!message||message.is_user||message.is_system||!String(message.mes||'').trim()||backend.here()?.pending)return;
    const key=JSON.stringify([backend.cardKey(),backend.saveKey()]),count=counters.get(key)||{since:0,seen:new Set()};
    counters.set(key,count);if(counters.size>50)counters.delete(counters.keys().next().value);
    if(count.seen.has(message))return;count.seen.add(message);if(count.seen.size>200)count.seen.delete(count.seen.values().next().value);
    count.since++;if(count.since<opts.every||busy.forum||autoChecking)return;
    autoChecking=true;const valid=backend.spaceGuard();
    try{
      if(await backend.forumAutoToday()>=opts.dailyMax||!valid()||busy.forum)return;
      count.since=0;const posts=await forumRefresh({auto:true});
      if(posts?.length&&valid())notice('论坛有了 '+posts.length+' 个新帖子');
    }catch(error){backend.reportDiagnostic?.('论坛自动刷新',error.message||String(error),'warn');}
    finally{autoChecking=false;}
  }
  return {forumRefresh, forumReact, forumReply, forumDrawImage, forumRetag, forumBring, pendingForumBring, cancelForumBring, bringPlan: forumBringPlan, storyReplied, peekLook, peekDraw, busy: app => !!busy[app]};
}
