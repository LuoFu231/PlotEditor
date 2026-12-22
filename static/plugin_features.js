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

  function readItems(ctx) {
    try {
      return ctx.editor && typeof ctx.editor.getItems === 'function' ? ctx.editor.getItems() : [];
    } catch (err) {
      return [];
    }
  }

  function readMusic(ctx) {
    try {
      const data = ctx.editor && typeof ctx.editor.getMusic === 'function'
        ? ctx.editor.getMusic()
        : { tracks: [], default_track: 0 };
      return data && typeof data === 'object' ? data : { tracks: [], default_track: 0 };
    } catch (err) {
      return { tracks: [], default_track: 0 };
    }
  }

  function readAchievements(ctx) {
    try {
      return ctx.editor && typeof ctx.editor.getAchievements === 'function'
        ? ctx.editor.getAchievements()
        : [];
    } catch (err) {
      return [];
    }
  }

  /* --------------------------------------------------------------- 道具 */

  kernel.registerBuiltin({
    id: 'builtin:items',
    name: '内置 · 道具',
    description: '道具 / 文档 / 卡牌盒 / 消耗品的编辑页、Agent 工具，以及 #(get,id)、get 效果与 has_item 条件。禁用后隐藏道具页，游玩时跳过相关指令与效果。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:editor', 'core:play', 'core:tools'],
    apply(ctx) {
      setFeature('items', true);
      ctx.effect(() => setFeature('items', false));

      ctx.provide('items', {
        list() { return readItems(ctx); },
        get(id) { return readItems(ctx).find(item => item && item.id === id) || null; },
        exists(id) { return readItems(ctx).some(item => item && item.id === id); },
        grant(playCtx, id) {
          return global.playGrantItem ? global.playGrantItem(playCtx, id) : null;
        },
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
    description: '音乐曲库编辑页、Agent 工具，以及 #(msc,编号) 指令与开局默认曲目。禁用后隐藏音乐页，游玩时跳过音乐指令。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:editor', 'core:play', 'core:tools'],
    apply(ctx) {
      setFeature('music', true);
      ctx.effect(() => setFeature('music', false));

      ctx.provide('music', {
        list() {
          const tracks = readMusic(ctx).tracks;
          return Array.isArray(tracks) ? tracks : [];
        },
        get(id) {
          const tracks = readMusic(ctx).tracks;
          return (Array.isArray(tracks) ? tracks : []).find(track => track && Number(track.id) === Number(id)) || null;
        },
        defaultTrack() { return Number(readMusic(ctx).default_track) || 0; },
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
        return { handled: true, id: n };
      });
      ctx.effect(() => { try { off(); } catch (err) { /* ignore */ } });
    },
  });

  /* --------------------------------------------------------------- 成就 */

  kernel.registerBuiltin({
    id: 'builtin:achievements',
    name: '内置 · 成就',
    description: '成就编辑页、Agent 工具，以及 #(ach,id) 指令与条件 / 结局自动解锁。禁用后隐藏成就页，游玩时跳过成就指令与自动解锁。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:editor', 'core:play', 'core:tools'],
    apply(ctx) {
      setFeature('achievements', true);
      ctx.effect(() => setFeature('achievements', false));

      ctx.provide('achievements', {
        list() { return readAchievements(ctx); },
        get(id) { return readAchievements(ctx).find(ach => ach && ach.id === id) || null; },
        exists(id) { return readAchievements(ctx).some(ach => ach && ach.id === id); },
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

  global.PlotFeaturePlugins = {
    ids: ['builtin:items', 'builtin:music', 'builtin:achievements'],
  };
})(window);
