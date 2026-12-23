'use strict';

/* =========================================================================
 * PlotEditor · 可禁用的内置功能插件（道具 / 音乐 / 成就）
 * 每个插件都只通过内核提供的 ctx 接口接入编辑器与游玩运行时：
 * - ctx.provide 提供服务（插件卸载时自动移除）
 * - ctx.play.registerDirectiveHandler 接管剧情指令
 * - ctx.registerTool 注册 Agent / 统一工具注册表中的资源编辑工具
 * - ctx.effect 在禁用 / 卸载时还原编辑器界面开关并注销指令
 * ========================================================================= */

(function (global) {
  const kernel = global.PlotKernel;
  if (!kernel) return;

  const FEATURE_TOOL_NAMES = {
    items: ['create_item', 'update_item', 'delete_item'],
    achievements: ['create_achievement', 'update_achievement', 'delete_achievement'],
    music: ['create_music_track', 'update_music_track', 'delete_music_track'],
  };

  const FEATURE_TOOL_IMPLS = {
    create_item: 'agentToolCreateItem',
    update_item: 'agentToolUpdateItem',
    delete_item: 'agentToolDeleteItem',
    create_achievement: 'agentToolCreateAchievement',
    update_achievement: 'agentToolUpdateAchievement',
    delete_achievement: 'agentToolDeleteAchievement',
    create_music_track: 'agentToolCreateMusicTrack',
    update_music_track: 'agentToolUpdateMusicTrack',
    delete_music_track: 'agentToolDeleteMusicTrack',
  };

  function setFeature(name, enabled) {
    try {
      if (global.PlotEditorFeatures && typeof global.PlotEditorFeatures.set === 'function') {
        global.PlotEditorFeatures.set(name, enabled);
      }
    } catch (err) {
      console.warn(`[plugin:features] 切换功能 ${name} 失败：`, err);
    }
  }

  function agentToolDefs() {
    if (typeof AGENT_TOOLS !== 'undefined' && Array.isArray(AGENT_TOOLS)) return AGENT_TOOLS;
    return Array.isArray(global.AGENT_TOOLS) ? global.AGENT_TOOLS : [];
  }

  function registerAgentTools(ctx, names) {
    const defs = agentToolDefs();
    for (const def of defs) {
      const fn = def && def.function;
      if (!fn || !fn.name || !names.includes(fn.name)) continue;
      const name = fn.name;
      const implName = FEATURE_TOOL_IMPLS[name];
      if (!implName) continue;
      const label = (typeof AGENT_TOOL_LABELS !== 'undefined' && AGENT_TOOL_LABELS[name]) || name;
      const mutating = typeof AGENT_MUTATING_TOOLS !== 'undefined' && AGENT_MUTATING_TOOLS.includes(name);
      ctx.registerTool({
        name,
        label,
        description: fn.description || '',
        parameters: fn.parameters || { type: 'object', properties: {} },
        mutating,
        handler: async (args, signal) => {
          const impl = global[implName];
          if (typeof impl !== 'function') throw new Error(`内置工具实现缺失：${implName}`);
          return await impl(args || {}, signal);
        },
      });
    }
  }

  function cloneData(value) {
    if (value === undefined) return undefined;
    try { return JSON.parse(JSON.stringify(value)); } catch (err) { return value; }
  }

  function readItems() {
    try {
      if (typeof itemList === 'function') return cloneData(itemList()) || [];
      if (typeof state !== 'undefined' && state && state.itemsData && Array.isArray(state.itemsData.items)) {
        return cloneData(state.itemsData.items) || [];
      }
    } catch (err) { /* ignore */ }
    return [];
  }

  function readMusic() {
    try {
      if (typeof state !== 'undefined' && state && state.musicData) {
        return {
          tracks: cloneData(Array.isArray(state.musicData.tracks) ? state.musicData.tracks : []) || [],
          default_track: Number(state.musicData.default_track) || 0,
        };
      }
      if (typeof musicTracks === 'function') {
        return { tracks: cloneData(musicTracks()) || [], default_track: 0 };
      }
    } catch (err) { /* ignore */ }
    return { tracks: [], default_track: 0 };
  }

  function readAchievements() {
    try {
      if (typeof achievementsList === 'function') return cloneData(achievementsList()) || [];
      if (typeof state !== 'undefined' && state && state.achData && Array.isArray(state.achData.achievements)) {
        return cloneData(state.achData.achievements) || [];
      }
    } catch (err) { /* ignore */ }
    return [];
  }

  function callTool(implName, args) {
    const impl = global[implName];
    if (typeof impl !== 'function') throw new Error(`编辑器函数不可用：${implName}`);
    return impl(args || {});
  }

  /* --------------------------------------------------------------- 道具 */

  kernel.registerBuiltin({
    id: 'builtin:items',
    name: '内置 · 道具',
    description: '道具 / 文档 / 卡牌盒 / 消耗品的编辑页、ctx.items 服务、Agent 工具与提示词，以及 #(get,id)、get 效果与 has_item 条件。禁用后隐藏道具页，服务、工具、提示词、校验与游玩指令一并停用。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:editor', 'core:play', 'core:tools'],
    apply(ctx) {
      setFeature('items', true);
      ctx.effect(() => setFeature('items', false));

      const getItem = (id) => readItems().find(item => item && item.id === id) || null;
      ctx.provide('items', {
        list() { return readItems(); },
        get(id) { return getItem(id); },
        exists(id) { return Boolean(getItem(id)); },
        dirty() { return typeof state !== 'undefined' && Boolean(state && state.itemsDirty); },
        create(args) { return callTool('agentToolCreateItem', args); },
        update(args) { return callTool('agentToolUpdateItem', args); },
        delete(id) { return callTool('agentToolDeleteItem', { id }); },
        grant(playCtx, id, count) {
          if (!playCtx || typeof playCtx !== 'object') throw new Error('缺少游玩上下文');
          const itemId = String(id || '').trim();
          if (!itemId) throw new Error('道具编号不能为空');
          if (count === undefined) {
            return global.playGrantItem ? global.playGrantItem(playCtx, itemId) : null;
          }
          const n = Number(count);
          if (!Number.isFinite(n) || n <= 0) throw new Error('道具数量不合法');
          playCtx.items[itemId] = Math.floor((Number(playCtx.items[itemId]) || 0) + n);
          return getItem(itemId);
        },
        held(playCtx) {
          return playCtx && playCtx.items && typeof playCtx.items === 'object' ? { ...playCtx.items } : {};
        },
      });

      ctx.on('agent/collect-script', (payload) => {
        if (!payload || !payload.data) return;
        const list = readItems();
        payload.data.items = list;
        if (Array.isArray(payload.summary)) payload.summary.push(`${list.length} 个道具`);
      });

      ctx.registerPrompt({
        id: 'items',
        order: 10,
        content: [
          '道具（builtin:items）：使用 create_item / update_item / delete_item 管理道具，当前道具可在 get_script 的 items 中查看。',
          '- 道具 id 只能用字母、数字、下划线、连字符，创建后固定；type 为 物品 / 文档 / 卡牌盒 / 消耗品；文档用 doc 数组（每行一段）；消耗品必须至少有一条 effects；卡牌盒设 box=true（type=卡牌盒 会自动设）。',
          '- 正文指令 #(get,道具id) 获得道具。',
          '- 效果 effects 额外支持 op=get：发放道具，key 必须是已创建的道具 id（不需要 value）。',
          '- 条件 condition 额外支持 has_item(道具id) 或 !has_item(道具id)；条件 / 效果里用到的道具 id 必须先用 create_item 创建。',
        ].join('\n'),
      });

      registerAgentTools(ctx, FEATURE_TOOL_NAMES.items);

      const off = ctx.play.registerDirectiveHandler('get', (event, api) => {
        const playCtx = api.play && api.play.ctx;
        if (!playCtx) return { handled: true };
        const raw = event.raw || '#(get,…)';
        const id = String((event.args && event.args[0]) || '').trim();
        if (!id) {
          event.missing = true;
          api.addNote('warning', `道具指令 ${raw} 缺少道具编号。`);
          api.notify('道具指令缺少参数，已跳过', 'warn');
          return { handled: true, skipped: true, reason: 'missing_item' };
        }
        const def = global.playItemDef ? global.playItemDef(playCtx, id) : null;
        if (global.playGrantItem) {
          global.playGrantItem(playCtx, id);
        } else {
          const cur = Number(playCtx.items[id]) || 0;
          playCtx.items[id] = def && def.type === '消耗品' ? cur + 1 : Math.max(1, cur);
        }
        event.id = id;
        event.name = def ? (def.name || id) : id;
        event.missing = !def;
        if (!def) api.addNote('warning', `道具编号「${id}」在 items.json 中不存在，仍已记入持有。`);
        api.notify(`获得道具：${event.name}`, def ? 'ok' : 'warn');
        return { handled: true, id, missing: !def };
      });
      ctx.effect(() => { try { off(); } catch (err) { /* ignore */ } });
    },
  });

  /* --------------------------------------------------------------- 音乐 */

  kernel.registerBuiltin({
    id: 'builtin:music',
    name: '内置 · 音乐',
    description: '音乐曲库编辑页、ctx.music 服务、Agent 工具与提示词，以及 #(msc,编号) 指令与开局默认曲目。禁用后隐藏音乐页，服务、工具、提示词、校验与游玩指令一并停用。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:editor', 'core:play', 'core:tools'],
    apply(ctx) {
      setFeature('music', true);
      ctx.effect(() => setFeature('music', false));

      ctx.provide('music', {
        list() {
          const tracks = readMusic().tracks;
          return Array.isArray(tracks) ? tracks : [];
        },
        get(id) {
          const tracks = readMusic().tracks;
          return (Array.isArray(tracks) ? tracks : []).find(track => track && Number(track.id) === Number(id)) || null;
        },
        defaultTrack() { return Number(readMusic().default_track) || 0; },
        dirty() { return typeof state !== 'undefined' && Boolean(state && state.musicDirty); },
        create(args) { return callTool('agentToolCreateMusicTrack', args); },
        update(args) { return callTool('agentToolUpdateMusicTrack', args); },
        delete(id) { return callTool('agentToolDeleteMusicTrack', { id }); },
        set(playCtx, id) {
          if (!playCtx || typeof playCtx !== 'object') throw new Error('缺少游玩上下文');
          const n = Number(id);
          if (!Number.isFinite(n)) throw new Error('音乐曲号不合法');
          playCtx.music = n;
          return n;
        },
        current(playCtx) { return playCtx ? Number(playCtx.music) || 0 : 0; },
      });

      ctx.on('agent/collect-script', (payload) => {
        if (!payload || !payload.data) return;
        const data = readMusic();
        payload.data.music = data;
        if (Array.isArray(payload.summary)) payload.summary.push(`${data.tracks.length} 首曲目`);
      });

      ctx.registerPrompt({
        id: 'music',
        order: 12,
        content: [
          '音乐（builtin:music）：使用 create_music_track / update_music_track / delete_music_track 管理曲目，当前曲目可在 get_script 的 music 中查看。',
          '- 曲目 id 为正整数（0 保留为停止音乐）、name、file（相对路径或 http(s) / data 音频地址，如 assets/sounds/theme.ogg）；default_track 是开局默认曲目。',
          '- 正文指令 #(msc,曲目编号) 切换背景音乐（0 = 停止音乐）。',
        ].join('\n'),
      });

      registerAgentTools(ctx, FEATURE_TOOL_NAMES.music);

      const off = ctx.play.registerDirectiveHandler('msc', (event, api) => {
        const playCtx = api.play && api.play.ctx;
        if (!playCtx) return { handled: true };
        const raw = event.raw || '#(msc,…)';
        const rawArg = event.args && event.args.length ? event.args[0] : '';
        const n = rawArg === '' || rawArg === undefined ? NaN : Number(rawArg);
        if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
          event.id = null;
          event.missing = true;
          api.addNote('warning', `音乐指令 ${raw} 的曲号无效（应为 0 或正整数）。`);
          return { handled: true, skipped: true, reason: 'bad_track' };
        }
        playCtx.music = n;
        const track = n > 0 && global.playTrackDef ? global.playTrackDef(playCtx, n) : null;
        event.id = n;
        event.name = n > 0 ? (track ? (track.name || String(n)) : String(n)) : '无音乐';
        event.missing = n > 0 && !track;
        if (event.missing) api.addNote('warning', `音乐曲号 ${n} 在 music.json 中不存在（指令 ${raw}）。`);
        if (global.playSyncMusic) global.playSyncMusic(api.play);
        return { handled: true, id: n };
      });
      ctx.effect(() => { try { off(); } catch (err) { /* ignore */ } });
    },
  });

  /* --------------------------------------------------------------- 成就 */

  kernel.registerBuiltin({
    id: 'builtin:achievements',
    name: '内置 · 成就',
    description: '成就编辑页、ctx.achievements 服务、Agent 工具与提示词，以及 #(ach,id) 指令与条件 / 结局自动解锁。禁用后隐藏成就页，服务、工具、提示词、校验与游玩指令一并停用。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:editor', 'core:play', 'core:tools'],
    apply(ctx) {
      setFeature('achievements', true);
      ctx.effect(() => setFeature('achievements', false));

      const getAchievement = (id) => readAchievements().find(ach => ach && ach.id === id) || null;
      ctx.provide('achievements', {
        list() { return readAchievements(); },
        get(id) { return getAchievement(id); },
        exists(id) { return Boolean(getAchievement(id)); },
        dirty() { return typeof state !== 'undefined' && Boolean(state && state.achDirty); },
        create(args) { return callTool('agentToolCreateAchievement', args); },
        update(args) { return callTool('agentToolUpdateAchievement', args); },
        delete(id) { return callTool('agentToolDeleteAchievement', { id }); },
        unlock(playCtx, id) {
          if (!playCtx || !Array.isArray(playCtx.achievements)) throw new Error('缺少游玩上下文');
          const achId = String(id || '').trim();
          if (!achId) throw new Error('成就编号不能为空');
          if (!playCtx.achievements.includes(achId)) playCtx.achievements.push(achId);
          return getAchievement(achId);
        },
        unlocked(playCtx) {
          return playCtx && Array.isArray(playCtx.achievements) ? playCtx.achievements.slice() : [];
        },
      });

      ctx.on('agent/collect-script', (payload) => {
        if (!payload || !payload.data) return;
        const list = readAchievements();
        payload.data.achievements = list;
        if (Array.isArray(payload.summary)) payload.summary.push(`${list.length} 个成就`);
      });

      ctx.registerPrompt({
        id: 'achievements',
        order: 14,
        content: [
          '成就（builtin:achievements）：使用 create_achievement / update_achievement / delete_achievement 管理成就，当前成就可在 get_script 的 achievements 中查看。',
          '- 成就字段：id（字母、数字、下划线、连字符，创建后固定）、name、desc、icon（仓库内相对路径）、condition（条件表达式，留空表示不自动解锁，只能用 #(ach,id) 解锁）、ending（达成任意结局自动解锁）。',
          '- 正文指令 #(ach,成就id) 解锁成就。',
        ].join('\n'),
      });

      registerAgentTools(ctx, FEATURE_TOOL_NAMES.achievements);

      const off = ctx.play.registerDirectiveHandler('ach', (event, api) => {
        const playCtx = api.play && api.play.ctx;
        if (!playCtx) return { handled: true };
        const raw = event.raw || '#(ach,…)';
        const id = String((event.args && event.args[0]) || '').trim();
        const def = id && global.playAchievementDef ? global.playAchievementDef(playCtx, id) : null;
        if (id && !playCtx.achievements.includes(id)) {
          playCtx.achievements.push(id);
          event.id = id;
          event.name = def ? (def.name || id) : id;
          event.missing = !def;
          event.auto = false;
          if (!def) api.addNote('warning', `成就编号「${id}」在 achievements.json 中不存在。`);
          api.notify(`解锁成就：${event.name}`, def ? 'ok' : 'warn');
        } else if (!def) {
          event.id = id;
          event.name = id || '（空）';
          event.missing = true;
          event.auto = false;
          if (!id) api.addNote('warning', `成就指令 ${raw} 缺少成就编号。`);
          else api.addNote('warning', `成就编号「${id}」在 achievements.json 中不存在。`);
          api.notify(`解锁成就：${event.name}`, 'warn');
        }
        return { handled: true, id };
      });
      ctx.effect(() => { try { off(); } catch (err) { /* ignore */ } });
    },
  });

  /* --------------------------------------------------------------- 拼音与分词 */

  kernel.registerBuiltin({
    id: 'builtin:pinyin',
    name: '内置 · 拼音与分词',
    description: '启用后在正文编辑中提供逐句分词与拼音编辑，并让预览 / 游玩按「先逐字敲出拼音，再显示对应分词」输出；禁用时使用纯文本编辑与普通逐字打字机输出。',
    version: '1.0.0',
    protected: false,
    enabled: false,
    dependencies: ['core:play'],
    apply(ctx) {
      setFeature('pinyin', true);
      ctx.effect(() => setFeature('pinyin', false));
    },
  });

  global.PlotFeaturePlugins = {
    ids: ['builtin:items', 'builtin:music', 'builtin:achievements', 'builtin:pinyin'],
  };
})(window);
