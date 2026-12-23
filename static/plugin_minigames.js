/* ============================================================================
 * PlotEditor · 内置插件 builtin:minigames
 * 让网页游玩通过 #(sgm,<游戏id>,<参数…>) 进入玩家自定义的 HTML 小游戏页面，
 * 小游戏结束后把结果写回剧情变量并继续当前节点。
 * 自定义游戏保存在浏览器本地；清单：static/games/manifest.json（默认为空）。
 * ========================================================================== */

(function (global) {
  'use strict';

  const kernel = global.PlotKernel;
  if (!kernel) {
    console.error('[PlotEditor] 插件内核未加载，无法注册 builtin:minigames');
    return;
  }

  const GAME_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const CHANNEL = 'plot-minigame';
  const GAME_BASE = (() => {
    try {
      if (typeof SCRIPT_BASE_URL !== 'undefined' && SCRIPT_BASE_URL) return SCRIPT_BASE_URL;
    } catch (e) { /* ignore */ }
    return new URL('static/', global.location.href).href;
  })();
  const DEFAULT_MANIFEST_URL = new URL('games/manifest.json', GAME_BASE).href;

  const CUSTOM_GAMES_KEY = 'customGames';
  const FALLBACK_MANIFEST = { version: 1, games: [] };
  const MINIGAME_TEMPLATE = [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<title>我的小游戏</title>',
    '<style>',
    '  html, body { margin: 0; height: 100%; background: #0d121c; color: #e8eefc; font-family: system-ui, sans-serif; }',
    '  body { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; }',
    '  h1 { margin: 0; font-size: 20px; }',
    '  p { margin: 0; color: #93a1bd; font-size: 13px; }',
    '  button { padding: 8px 18px; border: 1px solid #4da3ff; border-radius: 8px; background: #17304f; color: #e8eefc; cursor: pointer; }',
    '</style>',
    '</head>',
    '<body>',
    '<h1>我的小游戏</h1>',
    '<p id="hint">点击按钮通关，或退出返回剧情。</p>',
    '<button id="winBtn" type="button">通关</button>',
    '<script>',
    '  const params = window.__PLOT_MINIGAME_PARAMS__ || new URLSearchParams(location.search);',
    '  const session = params.get("session") || "";',
    '  const send = (message) => window.parent.postMessage({ source: "plot-minigame", session, ...message }, "*");',
    '  send({ type: "ready" });',
    '  document.getElementById("winBtn").addEventListener("click", () => {',
    '    send({ type: "result", result: { win: true, score: 100 } });',
    '  });',
    '</' + 'script>',
    '</body>',
    '</html>',
  ].join('\n');

  function clampInt(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, Math.round(n)));
  }

  const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

  function sanitizeVarName(value) {
    let name = String(value == null ? '' : value).trim().replace(/[^A-Za-z0-9_]/g, '_') || 'minigame';
    if (/^[0-9]/.test(name)) name = `_${name}`;
    return name;
  }

  function isValidVarName(value) {
    return VAR_NAME_RE.test(String(value == null ? '' : value).trim());
  }

  function normalizeResultVarName(value) {
    const name = String(value == null ? '' : value).trim();
    if (!name) return '';
    return isValidVarName(name) ? name : sanitizeVarName(name);
  }

  function validateParamNames(params, label = '参数名') {
    for (const raw of params || []) {
      const name = String(raw == null ? '' : raw).trim();
      if (!isValidVarName(name)) {
        throw new Error(`${label}「${name}」不合法：只能包含字母、数字、下划线，且不能以数字开头`);
      }
    }
  }

  function validateVarTemplate(tpl, label, params = []) {
    const raw = String(tpl == null ? '' : tpl).trim();
    if (!raw) return '';
    const allowed = new Set(['key', 'id', 'sgm', ...(params || [])]);
    const placeholder = /\{([^{}]*)\}/g;
    let match;
    while ((match = placeholder.exec(raw))) {
      const token = match[1];
      if (!/^[A-Za-z0-9_]+$/.test(token)) {
        throw new Error(`${label} 的占位符「{${token}}」不合法：只能包含字母、数字、下划线`);
      }
      if (!/^arg\d+$/.test(token) && !allowed.has(token)) {
        throw new Error(`${label} 使用了未声明的占位符「{${token}}」`);
      }
    }
    const literal = raw.replace(/\{[^{}]*\}/g, '');
    if (!/^[A-Za-z0-9_]*$/.test(literal)) {
      throw new Error(`${label} 只能包含字母、数字、下划线和占位符`);
    }
    return raw;
  }

  function expandTemplate(tpl, vars) {
    return String(tpl == null ? '' : tpl).replace(/\{([A-Za-z0-9_]+)\}/g, (match, key) => (
      Object.prototype.hasOwnProperty.call(vars, key) && vars[key] !== undefined && vars[key] !== null
        ? String(vars[key])
        : ''
    )).trim();
  }

  function getPath(obj, path) {
    if (!obj || !path) return undefined;
    const parts = String(path).split('.').filter(Boolean);
    let cur = obj;
    for (const part of parts) {
      if (cur === null || cur === undefined) return undefined;
      cur = cur[part];
    }
    return cur;
  }

  function normalizeResult(raw) {
    let result = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : {};
    if (raw !== undefined && raw !== null && (typeof raw !== 'object' || Array.isArray(raw))) result = { value: raw };
    if (result.win === undefined && result.success !== undefined) result.win = result.success;
    if (result.win === undefined && result.passed !== undefined) result.win = result.passed;
    const w = result.win;
    if (typeof w === 'string') {
      result.win = ['true', '1', 'win', 'yes', 'ok', 'pass', 'passed'].includes(w.trim().toLowerCase());
    } else {
      result.win = Boolean(w);
    }
    if (result.score !== undefined && result.score !== null && result.score !== '') {
      const n = Number(result.score);
      if (Number.isFinite(n)) result.score = n;
    }
    if (result.message !== undefined && result.message !== null) result.message = String(result.message);
    return result;
  }

  function formatDirective(key, params = []) {
    const k = String(key || '').trim();
    const list = Array.isArray(params)
      ? params.map(p => String(p == null ? '' : p).trim().replace(/,/g, '，')).filter(Boolean)
      : [];
    return `#(sgm,${k}${list.length ? `,${list.join(',')}` : ''})`;
  }

  function normalizeGame(raw, baseUrl, forcedUrl, source) {
    if (!raw || typeof raw !== 'object') return null;
    const id = String(raw.id || raw.slug || '').trim();
    if (!GAME_ID_RE.test(id)) return null;
    const aliases = [];
    const addAlias = (v) => {
      const s = String(v == null ? '' : v).trim();
      if (s && !aliases.some(a => a.toLowerCase() === s.toLowerCase())) aliases.push(s);
    };
    if (Array.isArray(raw.aliases)) raw.aliases.forEach(addAlias);
    if (raw.sgm !== undefined && raw.sgm !== null && raw.sgm !== '') addAlias(raw.sgm);
    const html = typeof raw.html === 'string' && raw.html.trim() ? raw.html : '';
    const rawParams = Array.isArray(raw.params)
      ? raw.params
      : String(raw.params == null ? '' : raw.params).split(/[,，]/);
    const paramCandidates = rawParams
      .map(v => String(v == null ? '' : v).trim())
      .filter(Boolean);
    const params = paramCandidates
      .filter(isValidVarName)
      .filter((v, i, a) => a.indexOf(v) === i);
    if (paramCandidates.some(v => !isValidVarName(v))) {
      console.warn('[minigames] 已忽略不合法的参数名（只能包含字母、数字、下划线，且不能以数字开头）：', paramCandidates.filter(v => !isValidVarName(v)));
    }
    const file = String(raw.url || raw.file || `${id}.html`).trim();
    let url = '';
    if (forcedUrl) {
      url = forcedUrl;
    } else if (!html || raw.url) {
      try {
        url = new URL(file, baseUrl).href;
      } catch (e) {
        return null;
      }
    }
    return {
      id,
      name: String(raw.name || id),
      description: String(raw.description || ''),
      file,
      url,
      html,
      source: source || 'manifest',
      aliases,
      params,
      tags: Array.isArray(raw.tags) ? raw.tags.map(String) : [],
      version: String(raw.version || ''),
      width: clampInt(raw.width, 320, 2400, 960),
      height: clampInt(raw.height, 240, 1600, 660),
      winVar: raw.winVar ? String(raw.winVar) : '',
      scoreVar: raw.scoreVar ? String(raw.scoreVar) : '',
      argWinVar: raw.argWinVar ? String(raw.argWinVar) : '',
      variables: raw.variables && typeof raw.variables === 'object' && !Array.isArray(raw.variables)
        ? { ...raw.variables }
        : {},
    };
  }

  function normalizeManifest(data, baseUrl) {
    const list = Array.isArray(data && data.games) ? data.games : [];
    const out = [];
    const seen = new Set();
    for (const raw of list) {
      const entry = normalizeGame(raw, baseUrl);
      if (!entry) {
        console.warn('[minigames] 跳过不合法的小游戏条目：', raw);
        continue;
      }
      const lower = entry.id.toLowerCase();
      if (seen.has(lower)) {
        console.warn(`[minigames] 小游戏 id 重复，已跳过：${entry.id}`);
        continue;
      }
      seen.add(lower);
      out.push(entry);
    }
    return out;
  }

  function buildResultVariables(game, sgmArgs, result) {
    const list = Array.isArray(sgmArgs) ? sgmArgs.map(v => String(v == null ? '' : v).trim()) : [];
    const key = list[0] || game.id;
    const keyVar = sanitizeVarName(key);
    const params = list.slice(1);
    const argVars = { id: sanitizeVarName(game.id), key: keyVar, sgm: keyVar };
    params.forEach((v, i) => { argVars[`arg${i}`] = v; });
    (Array.isArray(game.params) ? game.params : []).forEach((name, i) => {
      const paramName = String(name == null ? '' : name).trim();
      if (isValidVarName(paramName) && !Object.prototype.hasOwnProperty.call(argVars, paramName)) {
        argVars[paramName] = params[i] === undefined ? '' : params[i];
      }
    });
    const vars = {};
    const win = Boolean(result && result.win);
    const winVar = normalizeResultVarName(game.winVar ? expandTemplate(game.winVar, argVars) : `is_game_${keyVar}_win`);
    if (winVar) vars[winVar] = win;
    if (game.argWinVar && params.length && params[0] !== '') {
      const argWinVar = normalizeResultVarName(expandTemplate(game.argWinVar, argVars));
      if (argWinVar) vars[argWinVar] = win;
    }
    if (result && result.score !== undefined && result.score !== null && result.score !== '') {
      const scoreVar = normalizeResultVarName(game.scoreVar
        ? expandTemplate(game.scoreVar, argVars)
        : `minigame_${keyVar}_score`);
      if (scoreVar) vars[scoreVar] = result.score;
    }
    for (const [rawKey, path] of Object.entries(game.variables || {})) {
      const keyName = normalizeResultVarName(expandTemplate(rawKey, argVars));
      if (!keyName) continue;
      const value = getPath(result, path);
      if (value !== undefined) vars[keyName] = value;
    }
    if (result && result.variables && typeof result.variables === 'object' && !Array.isArray(result.variables)) {
      for (const [k, v] of Object.entries(result.variables)) {
        const name = normalizeResultVarName(k);
        if (name) vars[name] = v;
      }
    }
    return vars;
  }

  function buildQueryParams(game, params, sessionId, preview) {
    const sp = new URLSearchParams();
    sp.set('embedded', '1');
    sp.set('game', game.id);
    sp.set('session', sessionId);
    const isLight = typeof document !== 'undefined' && document.documentElement
      && document.documentElement.getAttribute('data-vs-theme') === 'light';
    sp.set('theme', isLight ? 'light' : 'dark');
    if (preview) sp.set('preview', '1');
    const list = Array.isArray(params) ? params.map(v => String(v == null ? '' : v).trim()) : [];
    if (list.length) {
      sp.set('args', list.join(','));
      list.forEach((v, i) => sp.set(`arg${i}`, v));
    }
    return sp;
  }

  function buildGameUrl(game, params, sessionId, preview) {
    const u = new URL(game.url);
    const sp = buildQueryParams(game, params, sessionId, preview);
    for (const [key, value] of sp.entries()) u.searchParams.set(key, value);
    return u.href;
  }

  function summarizeGameUrl(url) {
    const text = String(url || '');
    if (!text) return { url: '', urlOmitted: false, urlSize: 0 };
    if (text.length > 512 || /^data:/i.test(text)) {
      return { url: '', urlOmitted: true, urlSize: text.length };
    }
    return { url: text, urlOmitted: false, urlSize: text.length };
  }

  function buildSrcdoc(game, params, sessionId, preview) {
    const search = `?${buildQueryParams(game, params, sessionId, preview).toString()}`;
    const bootstrap = '<script>(function(){var s=' + JSON.stringify(search)
      + ';window.__PLOT_MINIGAME_SEARCH__=s;try{window.__PLOT_MINIGAME_PARAMS__=new URLSearchParams(s);}catch(e){}})();</'
      + 'script>';
    let html = String(game.html || '');
    html = html.replace(/\b(?:window\.)?location\.search\b/g, '(window.__PLOT_MINIGAME_SEARCH__||location.search)');
    if (/<head[^>]*>/i.test(html)) html = html.replace(/<head[^>]*>/i, m => m + bootstrap);
    else if (/<!doctype[^>]*>/i.test(html)) html = html.replace(/<!doctype[^>]*>/i, m => m + bootstrap);
    else html = bootstrap + html;
    return html;
  }

  kernel.registerBuiltin({
    id: 'builtin:minigames',
    name: '内置 · HTML 小游戏',
    description: '通过 #(sgm,<id>,<参数…>) 在网页游玩中进入玩家自定义的 HTML 小游戏；支持内置编辑器、浏览器本地保存、清单、别名、参数、结果变量、校验、Agent 工具与试玩。',
    version: '1.0.0',
    protected: false,
    dependencies: ['core:play', 'core:ui', 'core:tools', 'core:prompts', 'core:commands', 'core:editor', 'core:storage'],
    apply: async function (ctx) {
      const config = ctx.config && typeof ctx.config === 'object' ? ctx.config : {};
      let manifestUrl = '';
      let manifestLoaded = false;
      let manifestPromise = null;
      let loadError = '';
      let games = [];
      const customGames = [];
      const extraGames = [];
      const catalogActions = [];
      let sessionCounter = 0;
      let overlayEl = null;
      let overlayRefs = null;
      let overlayState = null;

      const resolveManifestUrl = () => {
        const raw = String(config.manifestUrl || config.manifest || 'games/manifest.json').trim();
        try {
          return new URL(raw || 'games/manifest.json', GAME_BASE).href;
        } catch (e) {
          return DEFAULT_MANIFEST_URL;
        }
      };

      const allGames = () => [...games, ...customGames, ...extraGames];

      const resolveGame = (key) => {
        const k = String(key == null ? '' : key).trim().toLowerCase();
        if (!k) return null;
        return allGames().find(g => g.id.toLowerCase() === k || g.aliases.some(a => a.toLowerCase() === k)) || null;
      };

      const resultVarNamesForGame = (g) => {
        const keyVar = sanitizeVarName(g.id);
        const argVars = { id: keyVar, key: keyVar, sgm: keyVar };
        (g.params || []).forEach((name, i) => {
          argVars[`arg${i}`] = name;
          if (isValidVarName(name)) argVars[name] = name;
        });
        const out = [];
        const add = (raw) => {
          if (!raw) return;
          const name = normalizeResultVarName(expandTemplate(String(raw), argVars));
          if (name && !out.includes(name)) out.push(name);
        };
        add(g.winVar || `is_game_${keyVar}_win`);
        add(g.scoreVar || `minigame_${keyVar}_score`);
        add(g.argWinVar || '');
        for (const rawKey of Object.keys(g.variables || {})) add(rawKey);
        return out;
      };

      const declareDynamicVars = () => {
        if (!ctx.editor || typeof ctx.editor.declareDynamicVars !== 'function') return [];
        const names = [];
        for (const g of allGames()) {
          for (const name of resultVarNamesForGame(g)) {
            if (!names.includes(name)) names.push(name);
          }
        }
        try {
          if (typeof ctx.editor.releaseDynamicVars === 'function') ctx.editor.releaseDynamicVars();
          return ctx.editor.declareDynamicVars(names);
        } catch (e) {
          return [];
        }
      };

      const listGames = () => allGames().map(g => {
        const copy = { ...g, aliases: g.aliases.slice(), tags: g.tags.slice(), variables: { ...g.variables } };
        delete copy.html;
        copy.inline = Boolean(g.html);
        copy.custom = g.source === 'custom';
        copy.editable = g.source === 'custom';
        copy.directive = formatDirective(g.id, g.params.map(() => '<参数>'));
        copy.resultVars = {
          winVar: g.winVar || `is_game_${sanitizeVarName(g.id)}_win`,
          scoreVar: g.scoreVar || `minigame_${sanitizeVarName(g.id)}_score`,
          argWinVar: g.argWinVar || '',
          variables: { ...g.variables },
        };
        copy.argMapping = '指令参数按顺序传入 arg0、arg1…，并按 params 顺序映射到同名变量';
        copy.htmlSize = typeof g.html === 'string' ? g.html.length : 0;
        const urlInfo = summarizeGameUrl(g.url);
        copy.url = urlInfo.url;
        copy.urlOmitted = urlInfo.urlOmitted;
        copy.urlSize = urlInfo.urlSize;
        const fileInfo = summarizeGameUrl(g.file);
        copy.file = fileInfo.url;
        copy.fileOmitted = fileInfo.urlOmitted;
        copy.fileSize = fileInfo.urlSize;
        copy.hasHtml = Boolean(g.html);
        return copy;
      });

      const readCustomDefs = () => {
        if (!ctx.storage || typeof ctx.storage.get !== 'function') return [];
        const raw = ctx.storage.get(CUSTOM_GAMES_KEY, []);
        return Array.isArray(raw) ? raw.filter(d => d && typeof d === 'object') : [];
      };

      const reloadCustomGames = () => {
        customGames.length = 0;
        const base = manifestUrl || DEFAULT_MANIFEST_URL;
        const seen = new Set(games.map(g => g.id.toLowerCase()));
        for (const raw of readCustomDefs()) {
          const entry = normalizeGame(raw, base, null, 'custom');
          if (!entry) {
            console.warn('[minigames] 跳过不合法的自定义小游戏：', raw);
            continue;
          }
          const lower = entry.id.toLowerCase();
          if (seen.has(lower)) {
            console.warn(`[minigames] 小游戏 id 重复，已跳过：${entry.id}`);
            continue;
          }
          seen.add(lower);
          customGames.push(entry);
        }
        declareDynamicVars();
      };

      const loadManifest = (force = false) => {
        if (manifestPromise && !force) return manifestPromise;
        const p = (async () => {
          manifestUrl = resolveManifestUrl();
          let data = null;
          let sourceUrl = manifestUrl;
          let error = '';
          try {
            const res = await fetch(manifestUrl, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            data = await res.json();
            if (!data || !Array.isArray(data.games)) throw new Error('清单缺少 games 数组');
          } catch (err) {
            error = err && err.message ? err.message : String(err);
            data = FALLBACK_MANIFEST;
            sourceUrl = DEFAULT_MANIFEST_URL;
            ctx.log('小游戏清单加载失败，使用空清单：', error);
          }
          loadError = error;
          games = normalizeManifest(data, sourceUrl);
          reloadCustomGames();
          manifestLoaded = true;
          return games;
        })();
        manifestPromise = p;
        return p.finally(() => { if (manifestPromise === p) manifestPromise = null; });
      };

      await loadManifest(false);

      const nextSessionId = () => {
        sessionCounter += 1;
        return `mg-${Date.now().toString(36)}-${sessionCounter}`;
      };

      const ensureOverlay = () => {
        if (overlayEl && overlayRefs) return overlayRefs;
        overlayEl = el('div', {
          id: 'playMinigameOverlay',
          class: 'play-minigame-overlay hidden',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-label': '小游戏',
        });
        const nameEl = el('strong', { id: 'playMinigameName', class: 'play-minigame-name' }, '小游戏');
        const directiveEl = el('code', { id: 'playMinigameDirective', class: 'play-minigame-directive' }, '');
        const statusEl = el('span', { id: 'playMinigameStatus', class: 'play-minigame-status' }, '加载中…');
        const exitBtn = el('button', { id: 'btnPlayMinigameExit', class: 'btn small ghost', type: 'button' }, '退出小游戏');
        const head = el('header', { class: 'play-minigame-head' },
          el('div', { class: 'play-minigame-title' },
            el('span', { class: 'play-minigame-badge' }, '小游戏'),
            nameEl,
            directiveEl,
          ),
          el('div', { class: 'play-minigame-head-actions' }, statusEl, exitBtn),
        );
        const loadingText = el('span', { id: 'playMinigameLoadingText' }, '正在加载小游戏页面…');
        const loading = el('div', { class: 'play-minigame-loading' },
          el('div', { class: 'play-minigame-spinner' }),
          loadingText,
        );
        const frame = el('iframe', {
          id: 'playMinigameFrame',
          class: 'play-minigame-frame',
          title: '小游戏页面',
          allow: 'fullscreen; autoplay; clipboard-write',
        });
        const frameWrap = el('div', { class: 'play-minigame-frame-wrap' }, loading, frame);
        const descEl = el('span', { id: 'playMinigameDesc', class: 'play-minigame-desc' }, '');
        const foot = el('footer', { class: 'play-minigame-foot' },
          descEl,
          el('span', { class: 'play-minigame-hint' }, '结果会写入剧情变量后自动返回'),
        );
        const shell = el('div', { class: 'play-minigame-shell' },
          head,
          el('div', { class: 'play-minigame-body' }, frameWrap),
          foot,
        );
        overlayEl.append(shell);
        document.body.append(overlayEl);
        overlayRefs = { overlay: overlayEl, nameEl, directiveEl, statusEl, exitBtn, loading, loadingText, frameWrap, frame, descEl };
        return overlayRefs;
      };

      const openGameOverlay = async (opts = {}) => {
        const game = opts.game;
        if (!game) return { aborted: true, win: false, message: '未找到小游戏' };
        if (overlayState && typeof overlayState.cancel === 'function') {
          try { overlayState.cancel('replaced'); } catch (e) { /* ignore */ }
        }
        const params = Array.isArray(opts.args) ? opts.args : [];
        const session = opts.sessionId || nextSessionId();
        const inline = Boolean(game.html);
        const url = inline ? '' : buildGameUrl(game, params, session, Boolean(opts.preview));
        const sameOrigin = (() => {
          try { return Boolean(url) && new URL(url).origin === global.location.origin; } catch (e) { return false; }
        })();
        if (!inline && sameOrigin && global.location && global.location.protocol !== 'file:' && !opts.skipPreflight) {
          try {
            const res = await fetch(url, { cache: 'no-store' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
          } catch (err) {
            const message = `无法加载小游戏页面：${err && err.message ? err.message : err}`;
            if (ctx.ui) ctx.ui.toast(message, 'err');
            return { aborted: true, win: false, error: message, message, reason: 'load_error' };
          }
        }
        const els = ensureOverlay();
        return await new Promise((resolve) => {
          let settled = false;
          let ready = false;
          let loadTimer = null;
          const stateObj = { session, game, args: params, settled: false, cancel: null, finish: null };
          const cleanup = () => {
            if (settled) return;
            settled = true;
            stateObj.settled = true;
            global.removeEventListener('message', onMessage);
            global.removeEventListener('keydown', onKeydown, true);
            if (loadTimer) clearTimeout(loadTimer);
            els.frame.removeEventListener('load', onFrameLoad);
            els.frame.removeAttribute('srcdoc');
            els.frame.src = 'about:blank';
            els.overlay.classList.add('hidden');
            els.frameWrap.classList.add('is-loading');
            els.loadingText.textContent = '正在加载小游戏页面…';
            els.statusEl.textContent = '加载中…';
            els.exitBtn.onclick = null;
            if (overlayState === stateObj) overlayState = null;
          };
          const finish = (rawResult, reason) => {
            if (settled) return;
            const payload = normalizeResult(rawResult);
            if (reason && !payload.reason) payload.reason = reason;
            cleanup();
            resolve(payload);
          };
          const cancel = (reason) => {
            const message = reason === 'replaced' ? '已被新的小游戏替换' : (reason || '已退出小游戏');
            finish({ aborted: true, win: false, message, reason: reason || 'aborted' }, reason || 'aborted');
          };
          stateObj.cancel = cancel;
          stateObj.finish = finish;
          overlayState = stateObj;

          const onMessage = (event) => {
            if (!event || event.source !== els.frame.contentWindow) return;
            const data = event.data;
            if (!data || typeof data !== 'object') return;
            const type = String(data.type || '');
            const isProtocol = data.source === CHANNEL || data.channel === CHANNEL
              || type === 'plot-minigame-ready' || type === 'plot-minigame-result';
            if (!isProtocol) return;
            if (data.session && session && String(data.session) !== session) return;
            if (type === 'ready' || type === 'plot-minigame-ready') {
              ready = true;
              els.frameWrap.classList.remove('is-loading');
              els.statusEl.textContent = '进行中';
              return;
            }
            if (type === 'progress' || type === 'status') {
              if (data.text) els.statusEl.textContent = String(data.text).slice(0, 80);
              return;
            }
            if (type === 'cancel' || type === 'close') {
              cancel(data.message ? String(data.message) : '玩家退出了小游戏');
              return;
            }
            if (type === 'result' || type === 'plot-minigame-result') {
              const payload = data.result !== undefined ? data.result
                : (data.payload !== undefined ? data.payload : data);
              finish(payload, 'result');
            }
          };

          const onKeydown = (event) => {
            if (!overlayState || overlayState.session !== session) return;
            if (event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              cancel('玩家退出了小游戏');
            }
          };

          const onFrameLoad = () => {
            if (settled) return;
            setTimeout(() => {
              if (settled || ready) return;
              els.frameWrap.classList.remove('is-loading');
              els.statusEl.textContent = '进行中';
              try { els.frame.focus(); } catch (e) { /* ignore */ }
            }, 120);
          };

          global.addEventListener('message', onMessage);
          global.addEventListener('keydown', onKeydown, true);
          els.overlay.classList.remove('hidden');
          els.frameWrap.classList.add('is-loading');
          els.nameEl.textContent = game.name;
          els.directiveEl.textContent = opts.raw || formatDirective(game.id, params);
          els.descEl.textContent = game.description || '';
          els.statusEl.textContent = '加载中…';
          els.loadingText.textContent = `正在加载「${game.name}」…`;
          els.frame.addEventListener('load', onFrameLoad);
          els.exitBtn.onclick = () => cancel('玩家退出了小游戏');
          if (inline) {
            els.frame.removeAttribute('src');
            els.frame.srcdoc = buildSrcdoc(game, params, session, Boolean(opts.preview));
          } else {
            els.frame.removeAttribute('srcdoc');
            els.frame.src = url;
          }
          loadTimer = setTimeout(() => {
            if (settled) return;
            els.loadingText.textContent = '小游戏页面加载较慢或无法访问，可点「退出小游戏」返回。';
            els.statusEl.textContent = '等待页面响应…';
          }, 12000);
        });
      };

      const previewGame = async (key, params = []) => {
        await loadManifest(false);
        const game = resolveGame(key);
        if (!game) {
          if (ctx.ui) ctx.ui.toast(`未找到小游戏「${key}」`, 'err');
          return null;
        }
        const list = Array.isArray(params) ? params.map(v => String(v == null ? '' : v)) : [];
        const result = await openGameOverlay({
          game,
          args: list,
          raw: formatDirective(key, list),
          preview: true,
        });
        const variables = buildResultVariables(game, [key, ...list], result);
        if (ctx.ui) {
          if (result.aborted) ctx.ui.toast('已退出小游戏试玩', 'warn');
          else {
            const scoreText = result.score !== undefined ? ` · 得分 ${result.score}` : '';
            ctx.ui.toast(`试玩结束：${result.win ? '通关' : '未通关'}${scoreText}`, result.win ? 'ok' : 'warn');
          }
        }
        return { game: game.id, name: game.name, result, variables };
      };

      const insertDirectiveToNode = async (nodeId, key, params = [], position = 'end') => {
        if (!ctx.editor.isReady()) throw new Error('编辑器尚未就绪');
        const id = String(nodeId || '').trim();
        if (!id) throw new Error('缺少节点 id');
        const node = ctx.editor.getNode(id);
        if (!node) throw new Error(`节点「${id}」不存在`);
        const cleanParams = Array.isArray(params) ? params.map(v => String(v == null ? '' : v).trim()) : [];
        for (const value of cleanParams) {
          if (!/^[A-Za-z0-9_]+$/.test(value)) {
            throw new Error(`小游戏参数「${value}」不合法：只能包含字母、数字、下划线`);
          }
        }
        const directive = formatDirective(key, cleanParams);
        const utils = ctx.editor.utils || {};
        const raw = typeof utils.combinedRawText === 'function' ? utils.combinedRawText(node.text || []) : '';
        const lines = raw ? raw.split(/\r?\n/) : [];
        if (position === 'start') lines.unshift(directive);
        else lines.push(directive);
        await ctx.editor.updateNode({ id, text: lines.join('\n') });
        return { node: id, directive };
      };

      const copyText = async (text) => {
        const value = String(text == null ? '' : text);
        try {
          if (global.navigator && global.navigator.clipboard && global.navigator.clipboard.writeText) {
            await global.navigator.clipboard.writeText(value);
            if (ctx.ui) ctx.ui.toast('已复制到剪贴板', 'ok');
            return true;
          }
        } catch (e) { /* fall through */ }
        try {
          const ta = el('textarea', { style: { position: 'fixed', left: '-9999px', top: '0' } }, value);
          document.body.append(ta);
          ta.select();
          const ok = document.execCommand && document.execCommand('copy');
          ta.remove();
          if (ctx.ui) ctx.ui.toast(ok ? '已复制到剪贴板' : '复制失败，请手动复制', ok ? 'ok' : 'warn');
          return Boolean(ok);
        } catch (e) {
          if (ctx.ui) ctx.ui.toast('复制失败，请手动复制', 'warn');
          return false;
        }
      };

      const sourceLabel = (source) => (source === 'custom' ? '自定义' : source === 'plugin' ? '插件' : '清单');
      const parseListInput = (text) => String(text || '')
        .split(/[,，]/)
        .map(s => s.trim())
        .filter(Boolean)
        .filter((v, i, a) => a.indexOf(v) === i);

      const validateGameDefFields = (def, params) => {
        validateParamNames(params, '参数名');
        validateVarTemplate(String(def.winVar || '').trim(), '通关变量 winVar', params);
        validateVarTemplate(String(def.scoreVar || '').trim(), '得分变量 scoreVar', params);
        validateVarTemplate(String(def.argWinVar || '').trim(), '参数通关变量 argWinVar', params);
        const variables = def.variables && typeof def.variables === 'object' && !Array.isArray(def.variables) ? def.variables : {};
        for (const name of Object.keys(variables)) {
          validateVarTemplate(name, '结果变量映射的变量名', params);
        }
      };

      const saveCustomGame = (def) => {
        if (!def || typeof def !== 'object') throw new Error('小游戏定义必须是对象');
        const id = String(def.id || '').trim();
        if (!GAME_ID_RE.test(id)) throw new Error('小游戏 id 只能包含字母、数字、点、下划线和连字符（1–64 位）');
        const lower = id.toLowerCase();
        if (games.some(g => g.id.toLowerCase() === lower) || extraGames.some(g => g.id.toLowerCase() === lower)) {
          throw new Error(`小游戏 id 与已有游戏冲突：${id}`);
        }
        const url = String(def.url || '').trim();
        const html = typeof def.html === 'string' ? def.html : '';
        if (!url && !html.trim()) throw new Error('请填写 HTML 页面代码或页面地址');
        if (url) {
          try { new URL(url, manifestUrl || DEFAULT_MANIFEST_URL); } catch (e) { throw new Error('页面地址不合法'); }
        }
        const aliases = Array.isArray(def.aliases) ? def.aliases : parseListInput(def.aliases);
        const tags = Array.isArray(def.tags) ? def.tags : parseListInput(def.tags);
        const params = Array.isArray(def.params) ? def.params.map(v => String(v == null ? '' : v).trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i) : parseListInput(def.params);
        validateGameDefFields(def, params);
        const record = {
          id,
          name: String(def.name || id).trim() || id,
          description: String(def.description || '').trim(),
          version: String(def.version || '1.0.0').trim() || '1.0.0',
          width: clampInt(def.width, 320, 2400, 960),
          height: clampInt(def.height, 240, 1600, 660),
          aliases,
          params,
          tags,
          winVar: String(def.winVar || '').trim(),
          scoreVar: String(def.scoreVar || '').trim(),
          argWinVar: String(def.argWinVar || '').trim(),
          variables: def.variables && typeof def.variables === 'object' && !Array.isArray(def.variables) ? def.variables : {},
          url: url || undefined,
          html: url ? undefined : html,
        };
        const defs = readCustomDefs();
        const idx = defs.findIndex(d => String(d.id || '').trim().toLowerCase() === lower);
        if (idx >= 0) defs[idx] = record; else defs.push(record);
        if (!ctx.storage || typeof ctx.storage.set !== 'function') throw new Error('插件存储服务不可用');
        ctx.storage.set(CUSTOM_GAMES_KEY, defs);
        reloadCustomGames();
        if (ctx.editor && typeof ctx.editor.validate === 'function' && ctx.editor.isReady()) {
          try { ctx.editor.validate(); } catch (e) { /* ignore */ }
        }
        return resolveGame(id);
      };

      const deleteCustomGame = (id) => {
        const lower = String(id || '').trim().toLowerCase();
        const defs = readCustomDefs();
        const next = defs.filter(d => String(d.id || '').trim().toLowerCase() !== lower);
        if (next.length === defs.length) throw new Error(`未找到自定义小游戏：${id}`);
        if (!ctx.storage || typeof ctx.storage.set !== 'function') throw new Error('插件存储服务不可用');
        ctx.storage.set(CUSTOM_GAMES_KEY, next);
        reloadCustomGames();
        if (ctx.editor && typeof ctx.editor.validate === 'function' && ctx.editor.isReady()) {
          try { ctx.editor.validate(); } catch (e) { /* ignore */ }
        }
      };

      const openCatalogModal = () => {
        const body = el('div', { class: 'minigame-catalog' });
        buildCatalogContent(body);
        if (!ctx.ui) return;
        ctx.ui.modal({
          title: '小游戏管理',
          body,
          wide: true,
          buttons: [
            el('button', {
              class: 'btn ghost',
              type: 'button',
              on: { click: () => { if (typeof global.closeModal === 'function') global.closeModal(); } },
            }, '关闭'),
          ],
        });
      };

      const openGameEditor = (existingGame) => {
        const existingDef = existingGame
          ? readCustomDefs().find(d => String(d.id || '').trim().toLowerCase() === existingGame.id.toLowerCase()) || {}
          : null;
        const idInput = el('input', { type: 'text', placeholder: '如 my-game', value: existingDef ? String(existingDef.id || '') : '' });
        if (existingDef) idInput.disabled = true;
        const nameInput = el('input', { type: 'text', placeholder: '显示名称', value: existingDef ? String(existingDef.name || '') : '' });
        const versionInput = el('input', { type: 'text', placeholder: '1.0.0', value: existingDef ? String(existingDef.version || '1.0.0') : '1.0.0' });
        const widthInput = el('input', { type: 'number', min: '320', max: '2400', value: String(existingDef && existingDef.width ? existingDef.width : 960) });
        const heightInput = el('input', { type: 'number', min: '240', max: '1600', value: String(existingDef && existingDef.height ? existingDef.height : 660) });
        const descInput = el('input', { type: 'text', placeholder: '一句话说明（可选）', value: existingDef ? String(existingDef.description || '') : '' });
        const aliasesInput = el('input', { type: 'text', placeholder: '用逗号分隔，如 1, 翻牌', value: existingDef && Array.isArray(existingDef.aliases) ? existingDef.aliases.join(', ') : '' });
        const paramsInput = el('input', { type: 'text', placeholder: '可选，逗号分隔，如 difficulty_mode, mode', value: existingDef && Array.isArray(existingDef.params) ? existingDef.params.join(', ') : '' });
        const tagsInput = el('input', { type: 'text', placeholder: '用逗号分隔，如 解谜, 休闲', value: existingDef && Array.isArray(existingDef.tags) ? existingDef.tags.join(', ') : '' });
        const urlInput = el('input', { type: 'text', placeholder: '留空则使用下面的 HTML 代码', value: existingDef ? String(existingDef.url || '') : '' });
        const htmlInput = el('textarea', { class: 'minigame-html-input', spellcheck: 'false', placeholder: '粘贴完整 HTML 页面代码' });
        htmlInput.value = existingDef ? String(existingDef.html || '') : MINIGAME_TEMPLATE;
        const keyForId = (value) => {
          const raw = String(value == null ? '' : value).trim();
          return raw ? sanitizeVarName(raw) : '';
        };
        const defaultWinVar = (key) => `is_game_${key}_win`;
        const defaultScoreVar = (key) => `minigame_${key}_score`;
        const fillKeyToken = (text, key) => (key ? String(text == null ? '' : text).replace(/\{key\}/g, key) : String(text == null ? '' : text));
        const initialId = existingDef ? String(existingDef.id || '').trim() : '';
        const initialKey = keyForId(initialId);
        const resolveVarMap = (vars, key) => {
          const out = {};
          for (const [name, value] of Object.entries(vars || {})) {
            const resolved = fillKeyToken(name, key);
            if (resolved) out[resolved] = value;
          }
          return out;
        };
        let winVarAuto = !existingDef;
        let scoreVarAuto = !existingDef;
        const winVarInput = el('input', {
          type: 'text',
          placeholder: initialKey ? defaultWinVar(initialKey) : 'is_game_<id>_win',
          value: existingDef ? (fillKeyToken(String(existingDef.winVar || '').trim(), initialKey) || defaultWinVar(initialKey)) : '',
        });
        const scoreVarInput = el('input', {
          type: 'text',
          placeholder: initialKey ? defaultScoreVar(initialKey) : 'minigame_<id>_score',
          value: existingDef ? (fillKeyToken(String(existingDef.scoreVar || '').trim(), initialKey) || defaultScoreVar(initialKey)) : '',
        });
        const argWinVarInput = el('input', {
          type: 'text',
          placeholder: `is_game_${initialKey || '<id>'}_{arg0}_win`,
          value: existingDef ? fillKeyToken(String(existingDef.argWinVar || '').trim(), initialKey) : '',
        });
        const varsInput = el('textarea', {
          class: 'minigame-vars-input',
          spellcheck: 'false',
          placeholder: `{"minigame_${initialKey || '<id>'}_moves": "moves"}`,
        });
        varsInput.value = existingDef && existingDef.variables && Object.keys(existingDef.variables).length
          ? JSON.stringify(resolveVarMap(existingDef.variables, initialKey), null, 2) : '';
        const syncKeyFields = () => {
          const key = keyForId(idInput.value);
          if (!existingDef) {
            if (winVarAuto) winVarInput.value = key ? defaultWinVar(key) : '';
            if (scoreVarAuto) scoreVarInput.value = key ? defaultScoreVar(key) : '';
          }
          if (key) {
            for (const input of [winVarInput, scoreVarInput, argWinVarInput, varsInput]) {
              if (input.value.includes('{key}')) input.value = input.value.replace(/\{key\}/g, key);
            }
          }
          const shown = key || '<id>';
          winVarInput.placeholder = defaultWinVar(shown);
          scoreVarInput.placeholder = defaultScoreVar(shown);
          argWinVarInput.placeholder = `is_game_${shown}_{arg0}_win`;
          varsInput.placeholder = `{"minigame_${shown}_moves": "moves"}`;
        };
        idInput.addEventListener('input', syncKeyFields);
        winVarInput.addEventListener('input', () => { winVarAuto = false; });
        scoreVarInput.addEventListener('input', () => { scoreVarAuto = false; });
        for (const input of [winVarInput, scoreVarInput, argWinVarInput, varsInput]) {
          input.addEventListener('change', syncKeyFields);
        }
        syncKeyFields();
        const errorEl = el('div', { class: 'plugin-error' });
        const field = (labelText, control, wide) => el('label', { class: `plugin-field${wide ? ' wide' : ''}` }, el('span', null, labelText), control);
        const form = el('div', { class: 'minigame-editor' },
          el('div', { class: 'minigame-editor-note' },
            '小游戏会保存在浏览器本地，可在网页游玩中用 #(sgm,<id>,<参数…>) 进入。页面通过 postMessage 与编辑器通信；结束时发送 ',
            el('code', null, '{ source: "plot-minigame", type: "result", session, result: { win: true, score: 100 } }'),
            '。通关变量 / 得分变量里的 {key} 会自动填成小游戏 id 对应的变量名（如 my-game → my_game）；模板还支持 {id}、{sgm}、{arg0}… 与声明的参数名（如 {difficulty_mode}）；参数名和结果变量名只能包含字母、数字、下划线，且不能以数字开头；留空使用默认值。'),
          el('div', { class: 'minigame-editor-grid' },
            field('小游戏 id', idInput),
            field('显示名称', nameInput),
            field('版本', versionInput),
            field('宽度（像素）', widthInput),
            field('高度（像素）', heightInput),
            field('别名（逗号分隔）', aliasesInput),
            field('参数（可选，逗号分隔；仅限字母、数字、下划线；声明后剧情里才显示参数输入）', paramsInput, true),
            field('标签（逗号分隔）', tagsInput),
            field('说明', descInput, true),
            field('页面地址（可选；填写后忽略下面的 HTML 代码）', urlInput, true),
            field('HTML 页面代码', htmlInput, true),
            field('通关变量（winVar）', winVarInput),
            field('得分变量（scoreVar）', scoreVarInput),
            field('参数通关变量（argWinVar，可选）', argWinVarInput),
            field('结果变量映射（JSON，可选）', varsInput, true),
          ),
          errorEl,
        );
        const showError = (message) => {
          errorEl.textContent = message || '';
          errorEl.classList.toggle('visible', Boolean(message));
        };
        const saveBtn = el('button', { class: 'btn primary', type: 'button' }, '保存小游戏');
        saveBtn.addEventListener('click', () => {
          try {
            showError('');
            syncKeyFields();
            const rawVars = varsInput.value.trim();
            let variables = {};
            if (rawVars) {
              try { variables = JSON.parse(rawVars); } catch (e) { throw new Error('结果变量映射不是合法 JSON'); }
              if (!variables || typeof variables !== 'object' || Array.isArray(variables)) throw new Error('结果变量映射必须是 JSON 对象');
            }
            const url = urlInput.value.trim();
            const idValue = idInput.value.trim();
            if (!existingDef && readCustomDefs().some(d => String(d.id || '').trim().toLowerCase() === idValue.toLowerCase())) {
              throw new Error(`小游戏 id 已存在：${idValue}`);
            }
            saveCustomGame({
              id: idInput.value,
              name: nameInput.value,
              description: descInput.value,
              version: versionInput.value,
              width: Number(widthInput.value),
              height: Number(heightInput.value),
              aliases: aliasesInput.value,
              params: paramsInput.value,
              tags: tagsInput.value,
              winVar: winVarInput.value,
              scoreVar: scoreVarInput.value,
              argWinVar: argWinVarInput.value,
              variables,
              url,
              html: url ? '' : htmlInput.value,
            });
            if (typeof global.closeModal === 'function') global.closeModal();
            if (ctx.ui) ctx.ui.toast(`已保存小游戏「${nameInput.value.trim() || idInput.value.trim()}」`, 'ok');
            openCatalogModal();
          } catch (err) {
            showError(String(err && err.message ? err.message : err));
          }
        });
        const cancelBtn = el('button', {
          class: 'btn ghost',
          type: 'button',
          on: { click: () => { if (typeof global.closeModal === 'function') global.closeModal(); openCatalogModal(); } },
        }, '取消');
        if (!ctx.ui) return;
        ctx.ui.modal({
          title: existingDef ? `编辑小游戏 · ${existingDef.id}` : '新建小游戏',
          body: form,
          wide: true,
          buttons: [cancelBtn, saveBtn],
        });
      };

      const buildCatalogContent = (container) => {
        container.textContent = '';
        const head = el('div', { class: 'minigame-catalog-head' },
          el('div', { class: 'minigame-catalog-info' },
            el('strong', null, `小游戏（${listGames().length}）`),
            el('span', { class: 'muted small' }, `自定义游戏保存在浏览器本地；文件清单：${manifestUrl}`),
          ),
          el('div', { class: 'minigame-catalog-actions' },
            el('button', {
              class: 'btn small primary',
              type: 'button',
              on: { click: () => openGameEditor(null) },
            }, '新建小游戏'),
            el('button', {
              class: 'btn small',
              type: 'button',
              on: {
                click: async () => {
                  await loadManifest(true);
                  buildCatalogContent(container);
                  if (ctx.ui) ctx.ui.toast(`小游戏清单已重载（${listGames().length} 个）`, 'ok');
                },
              },
            }, '重载清单'),
          ),
        );
        container.append(head);
        if (loadError) {
          container.append(el('div', { class: 'minigame-catalog-warn' },
            `清单读取失败，已使用空清单：${loadError}`));
        }
        const list = el('div', { class: 'minigame-catalog-list' });
        const gamesList = listGames();
        if (!gamesList.length) {
          list.append(el('div', { class: 'plugin-empty' },
            '还没有小游戏。点「新建小游戏」创建玩家自定义的 HTML 小游戏，然后在剧情正文写 #(sgm,<id>) 进入。'));
        }
        for (const game of gamesList) {
          const directive = formatDirective(game.id);
          const selectedId = ctx.editor.isReady() ? ctx.editor.getSelection() : null;
          const card = el('div', { class: 'minigame-card' });
          const title = el('div', { class: 'minigame-card-head' },
            el('strong', null, game.name),
            el('code', { class: 'minigame-id' }, game.id),
            el('span', { class: `minigame-source ${game.source}` }, sourceLabel(game.source)),
            game.inline ? el('span', { class: 'minigame-tag' }, '内联 HTML') : null,
            game.version ? el('span', { class: 'minigame-version' }, `v${game.version}`) : null,
          );
          for (const tag of game.tags) title.append(el('span', { class: 'minigame-tag' }, tag));
          card.append(title);
          if (game.description) card.append(el('div', { class: 'minigame-card-desc' }, game.description));
          const meta = el('div', { class: 'minigame-card-meta' },
            el('code', { class: 'minigame-directive-chip' }, directive),
          );
          if (game.aliases.length) meta.append(el('span', { class: 'muted small' }, `别名：${game.aliases.join(' / ')}`));
          card.append(meta);
          const actions = el('div', { class: 'minigame-card-actions' });
          const playBtn = el('button', { class: 'btn small', type: 'button' }, '试玩');
          playBtn.addEventListener('click', () => { previewGame(game.id).catch(err => ctx.ui && ctx.ui.toast(String(err.message || err), 'err')); });
          const copyBtn = el('button', { class: 'btn small ghost', type: 'button' }, '复制指令');
          copyBtn.addEventListener('click', () => { copyText(directive); });
          const insertBtn = el('button', { class: 'btn small ghost', type: 'button', disabled: !selectedId }, selectedId ? `插入到节点 ${selectedId}` : '先选中节点');
          insertBtn.addEventListener('click', async () => {
            const id = ctx.editor.isReady() ? ctx.editor.getSelection() : null;
            if (!id) { ctx.ui && ctx.ui.toast('请先在剧情树里选中一个节点', 'warn'); return; }
            try {
              const res = await insertDirectiveToNode(id, game.id, [], 'end');
              ctx.ui && ctx.ui.toast(`已插入 ${res.directive} 到节点 ${id}`, 'ok');
            } catch (err) {
              ctx.ui && ctx.ui.toast(String(err.message || err), 'err');
            }
          });
          actions.append(playBtn, copyBtn, insertBtn);
          if (game.source === 'custom') {
            const editBtn = el('button', { class: 'btn small ghost', type: 'button' }, '编辑');
            editBtn.addEventListener('click', () => openGameEditor(game));
            const deleteBtn = el('button', { class: 'btn small ghost danger', type: 'button' }, '删除');
            deleteBtn.addEventListener('click', () => {
              if (typeof global.confirm === 'function' && !global.confirm(`确定删除小游戏「${game.name}」？`)) return;
              try {
                deleteCustomGame(game.id);
                if (ctx.ui) ctx.ui.toast(`已删除小游戏「${game.name}」`, 'ok');
                buildCatalogContent(container);
              } catch (err) {
                if (ctx.ui) ctx.ui.toast(String(err.message || err), 'err');
              }
            });
            actions.append(editBtn, deleteBtn);
          }
          const reportActionError = (action, err) => {
            const msg = err && err.message ? err.message : String(err);
            try {
              if (global.PlotKernel && typeof global.PlotKernel.reportRuntimeError === 'function') {
                global.PlotKernel.reportRuntimeError('', err, `小游戏目录按钮 ${action.id}`);
              } else if (ctx.ui) {
                ctx.ui.toast(msg, 'err');
              }
            } catch (e) { /* ignore */ }
          };
          for (const action of catalogActions.slice()) {
            try {
              if (action.when && !action.when(game)) continue;
            } catch (err) {
              reportActionError(action, err);
              continue;
            }
            const actionBtn = el('button', {
              class: `btn small ghost${action.className ? ` ${action.className}` : ''}`,
              type: 'button',
              title: action.title,
            }, action.label);
            actionBtn.addEventListener('click', () => {
              const info = {
                game,
                directive,
                selectedNodeId: ctx.editor.isReady() ? ctx.editor.getSelection() : null,
                preview: (params = []) => previewGame(game.id, params),
                copyDirective: () => copyText(directive),
                insertDirective: (params = [], position = 'end') => {
                  const id = ctx.editor.isReady() ? ctx.editor.getSelection() : null;
                  if (!id) throw new Error('请先在剧情树里选中一个节点');
                  return insertDirectiveToNode(id, game.id, params, position);
                },
                insertDirectiveToNode: (nodeId, params = [], position = 'end') => insertDirectiveToNode(nodeId, game.id, params, position),
                refresh: () => buildCatalogContent(container),
                toast: (message, kind = '') => { if (ctx.ui) ctx.ui.toast(String(message), kind); },
              };
              try {
                const ret = action.onClick(info);
                if (ret && typeof ret.catch === 'function') ret.catch((err) => reportActionError(action, err));
              } catch (err) {
                reportActionError(action, err);
              }
            });
            actions.append(actionBtn);
          }
          card.append(actions);
          list.append(card);
        }
        container.append(list);
      };

      const scanSgmDirectives = (textArr, nodeId, section, baseExtra, push) => {
        if (!Array.isArray(textArr)) return;
        for (let i = 0; i < textArr.length; i += 2) {
          const raw = String(textArr[i] == null ? '' : textArr[i]);
          const re = /[#@]\(sgm(?:,([^)]*))?\)/gi;
          let m;
          while ((m = re.exec(raw))) {
            const full = m[0];
            const inside = m[1] !== undefined ? m[1] : '';
            const args = inside ? inside.split(',').map(s => s.trim()) : [];
            const key = args[0] || '';
            if (!key || !manifestLoaded) continue;
            if (resolveGame(key)) continue;
            const available = listGames().map(g => g.id).join(' / ') || '（还没有小游戏）';
            push('warning', nodeId, section,
              `小游戏指令 ${full} 引用了未定义的小游戏「${key}」；可用：${available}`,
              { ...baseExtra, pairIndex: Math.floor(i / 2), field: 'raw' });
          }
        }
      };

      ctx.on('editor/collect-issues', ({ push }) => {
        if (!ctx.editor.isReady()) return;
        let nodes = {};
        try { nodes = ctx.editor.getNodes(); } catch (e) { return; }
        for (const [id, node] of Object.entries(nodes || {})) {
          if (!node || typeof node !== 'object') continue;
          scanSgmDirectives(node.text, id, 'text', {}, push);
          const randoms = Array.isArray(node.random_texts) ? node.random_texts : [];
          randoms.forEach((rt, ri) => {
            if (rt && typeof rt === 'object') scanSgmDirectives(rt.text, id, 'random', { rtIndex: ri }, push);
          });
        }
      });

      ctx.on('play/closed', () => {
        if (overlayState && typeof overlayState.cancel === 'function') {
          try { overlayState.cancel('play_closed'); } catch (e) { /* ignore */ }
        }
      });

      const runSgmHandler = async (event, api) => {
        await loadManifest(false);
        const fullArgs = Array.isArray(event && event.args)
          ? event.args.map(v => String(v == null ? '' : v).trim())
          : [];
        const key = fullArgs[0] || '';
        if (!key) {
          api.addNote('warning', `小游戏指令 ${event && event.raw ? event.raw : '#(sgm,…)'} 缺少游戏 id。`);
          api.notify('小游戏指令缺少参数，已跳过', 'warn');
          return { handled: true, skipped: true, reason: 'missing_game' };
        }
        const game = resolveGame(key);
        if (!game) {
          const available = listGames().map(g => g.id).join(' / ') || '（还没有小游戏）';
          api.addNote('warning', `小游戏指令 ${event.raw || formatDirective(key)} 引用了未定义的小游戏「${key}」。`);
          api.notify(`未找到小游戏「${key}」，已跳过`, 'warn');
          return { handled: true, skipped: true, reason: 'unknown_game', key };
        }
        const params = fullArgs.slice(1);
        const result = await openGameOverlay({
          game,
          args: params,
          raw: event.raw || formatDirective(key, params),
        });
        if (api.isCancelled()) return { handled: true, aborted: true, gameId: game.id };
        const variables = buildResultVariables(game, fullArgs, result);
        api.mergeVars(variables);
        if (result.aborted) {
          const msg = result.error || result.message || '玩家退出了小游戏';
          api.addNote('warning', `小游戏「${game.name}」未完成（${msg}），按未通关处理。`);
          api.notify(`小游戏「${game.name}」已跳过`, 'warn');
        } else {
          const scoreText = result.score !== undefined ? ` · 得分 ${result.score}` : '';
          api.notify(`小游戏「${game.name}」：${result.win ? '通关' : '未通关'}${scoreText}`, result.win ? 'ok' : 'warn');
        }
        return {
          handled: true,
          gameId: game.id,
          game: game.name,
          win: Boolean(result.win),
          score: result.score,
          aborted: Boolean(result.aborted),
          variables,
          result,
        };
      };

      const unregisterSgmHandler = ctx.play.registerDirectiveHandler('sgm', runSgmHandler);

      const customDefOf = (game) => {
        if (!game || game.source !== 'custom') return null;
        const lower = String(game.id || '').toLowerCase();
        return readCustomDefs().find(d => String(d.id || '').trim().toLowerCase() === lower) || null;
      };

      const gameDetail = (game) => {
        const raw = customDefOf(game);
        const html = typeof game.html === 'string' && game.html ? game.html : (raw && typeof raw.html === 'string' ? raw.html : '');
        const url = typeof game.url === 'string' ? game.url : '';
        return {
          id: game.id,
          name: game.name,
          description: game.description,
          version: game.version,
          width: game.width,
          height: game.height,
          aliases: game.aliases.slice(),
          params: game.params.slice(),
          tags: game.tags.slice(),
          winVar: game.winVar,
          scoreVar: game.scoreVar,
          argWinVar: game.argWinVar,
          variables: { ...game.variables },
          url,
          html,
          htmlSize: html.length,
          source: game.source,
          custom: game.source === 'custom',
          editable: game.source === 'custom',
          directive: formatDirective(game.id, game.params.map(() => '<参数>')),
          argMapping: '指令参数按顺序传入 arg0、arg1…，并按 params 顺序映射到同名变量',
          resultVars: {
            winVar: game.winVar || `is_game_${sanitizeVarName(game.id)}_win`,
            scoreVar: game.scoreVar || `minigame_${sanitizeVarName(game.id)}_score`,
            argWinVar: game.argWinVar || '',
            variables: { ...game.variables },
          },
        };
      };

      const gameSummary = (game) => {
        const urlInfo = summarizeGameUrl(game.url);
        return {
          id: game.id,
          name: game.name,
          description: game.description,
          params: game.params.slice(),
          aliases: game.aliases.slice(),
          source: game.source,
          custom: game.source === 'custom',
          editable: game.source === 'custom',
          inline: Boolean(game.html),
          hasHtml: Boolean(game.html),
          url: urlInfo.url,
          urlOmitted: urlInfo.urlOmitted,
          urlSize: urlInfo.urlSize,
          winVar: game.winVar || `is_game_${sanitizeVarName(game.id)}_win`,
          scoreVar: game.scoreVar || `minigame_${sanitizeVarName(game.id)}_score`,
          argWinVar: game.argWinVar || '',
          variables: { ...game.variables },
          directive: formatDirective(game.id, game.params.map(() => '<参数>')),
          argMapping: '指令参数按顺序传入 arg0、arg1…，并按 params 顺序映射到同名变量',
          resultVars: {
            winVar: game.winVar || `is_game_${sanitizeVarName(game.id)}_win`,
            scoreVar: game.scoreVar || `minigame_${sanitizeVarName(game.id)}_score`,
            argWinVar: game.argWinVar || '',
            variables: { ...game.variables },
          },
          htmlSize: typeof game.html === 'string' ? game.html.length : 0,
        };
      };

      const pickDefFields = (args) => {
        const out = {};
        const keys = ['id', 'name', 'description', 'version', 'width', 'height', 'aliases', 'params', 'tags', 'winVar', 'scoreVar', 'argWinVar', 'variables', 'url', 'html'];
        for (const key of keys) {
          if (args && Object.prototype.hasOwnProperty.call(args, key) && args[key] !== undefined) out[key] = args[key];
        }
        for (const key of ['aliases', 'params', 'tags']) {
          if (Array.isArray(out[key])) out[key] = out[key].map(v => String(v == null ? '' : v).trim()).filter(Boolean);
          else if (out[key] !== undefined) out[key] = String(out[key] == null ? '' : out[key]);
        }
        if (typeof out.variables === 'string') {
          try { out.variables = JSON.parse(out.variables); } catch (e) { throw new Error('variables 必须是 JSON 对象'); }
        }
        if (out.variables !== undefined && (!out.variables || typeof out.variables !== 'object' || Array.isArray(out.variables))) {
          throw new Error('variables 必须是 JSON 对象（变量名 → 结果字段路径）');
        }
        return out;
      };

      ctx.registerTool({
        name: 'list_minigames',
        label: '列出小游戏',
        description: '列出 PlotEditor 中可用的 HTML 小游戏（id、别名、说明、参数、指令模板、结果变量、参数映射、来源、是否可编辑、HTML 大小）。description 为空或 params 为空说明创建时没有填写，可用 get_minigame 读取完整 HTML。',
        parameters: { type: 'object', properties: {}, required: [] },
        handler: async () => {
          await loadManifest(false);
          const list = listGames();
          return {
            summary: `共 ${list.length} 个小游戏`,
            result: {
              ok: true,
              manifestUrl,
              loadError,
              argMapping: '指令 #(sgm,<id>,<参数…>) 的参数按顺序传入 arg0、arg1…，并按 params 顺序映射到同名变量；参数值只能包含字母、数字、下划线。',
              hint: 'description / params 为空的条目通常是创建时未填写；用 get_minigame 读取完整定义与 HTML。',
              games: list,
            },
          };
        },
      });

      ctx.registerTool({
        name: 'get_minigame',
        label: '读取小游戏',
        description: '读取单个小游戏的完整定义：基本信息、参数、结果变量设置、页面地址与完整 HTML 代码。修改前先调用。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '小游戏 id 或别名' },
          },
          required: ['id'],
        },
        handler: async (args) => {
          await loadManifest(false);
          const key = String(args && args.id || '').trim();
          if (!key) throw new Error('缺少小游戏 id');
          const game = resolveGame(key);
          if (!game) {
            const available = listGames().map(g => g.id).join(' / ') || '（还没有小游戏）';
            throw new Error(`未找到小游戏「${key}」；可用：${available}`);
          }
          return {
            summary: `小游戏 ${game.id}「${game.name}」`,
            result: { ok: true, game: gameDetail(game) },
          };
        },
      });

      ctx.registerTool({
        name: 'get_minigame_template',
        label: '读取小游戏模板',
        description: '返回可直接用作 create_minigame html 的 HTML 模板（含 ready、通关计分与 result 提交示例）及 postMessage 协议说明。',
        parameters: { type: 'object', properties: {}, required: [] },
        handler: async () => ({
          summary: '小游戏 HTML 模板',
          result: {
            ok: true,
            template: MINIGAME_TEMPLATE,
            protocol: '页面通过 window.parent.postMessage({ source: "plot-minigame", session, type: "ready" | "progress" | "cancel" | "result", result: { win, score, variables } }, "*") 与编辑器通信；session 从 window.__PLOT_MINIGAME_PARAMS__ 或 location.search 读取。',
            argMapping: '指令 #(sgm,<id>,<参数…>) 的参数按顺序传入 arg0、arg1…，并按 params 顺序映射到同名变量；参数值只能包含字母、数字、下划线。',
          },
        }),
      });

      ctx.registerTool({
        name: 'create_minigame',
        label: '创建小游戏',
        description: '创建并保存一个自定义 HTML 小游戏（浏览器本地保存）。必须提供 html 或 url 之一；请同时填写 description 和 params，避免列表里出现空壳条目。指令 #(sgm,<id>,<参数…>) 的参数会按顺序作为 arg0、arg1… 传给页面，并按 params 顺序映射到同名变量；参数值只能包含字母、数字、下划线。页面通过 postMessage({ source: "plot-minigame", type: "ready" | "progress" | "cancel" | "result", session, result }) 与编辑器通信；结果 result 可含 win / score / variables。参数名和结果变量名只能包含字母、数字、下划线，且不能以数字开头。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '小游戏 id：字母、数字、点、下划线、连字符（1–64 位，不能以符号开头，不能与已有游戏重复）' },
            name: { type: 'string', description: '显示名称' },
            description: { type: 'string', description: '一句话说明' },
            version: { type: 'string', description: '版本号，默认 1.0.0' },
            width: { type: 'integer', description: '页面宽度像素（320–2400），默认 960' },
            height: { type: 'integer', description: '页面高度像素（240–1600），默认 660' },
            aliases: { type: 'array', items: { type: 'string' }, description: '别名列表，可在 #(sgm,…) 里代替 id' },
            params: { type: 'array', items: { type: 'string' }, description: '参数名列表（只能包含字母、数字、下划线，且不能以数字开头），声明后指令编辑器会显示对应输入框' },
            tags: { type: 'array', items: { type: 'string' }, description: '标签列表' },
            winVar: { type: 'string', description: '通关变量名，默认 is_game_{key}_win；支持 {key} {id} {arg0}…' },
            scoreVar: { type: 'string', description: '得分变量名，默认 minigame_{key}_score；支持模板占位符' },
            argWinVar: { type: 'string', description: '按第一个参数区分的通关变量名，如 is_game_{key}_{arg0}_win；支持模板占位符' },
            variables: { type: 'object', additionalProperties: { type: 'string' }, description: '结果字段映射：变量名 → result 字段路径，如 {"minigame_{key}_moves": "moves"}' },
            url: { type: 'string', description: '页面地址（与 html 二选一；填写 url 时忽略 html）' },
            html: { type: 'string', description: '完整 HTML 页面代码（与 url 二选一）。可用 window.__PLOT_MINIGAME_PARAMS__ 或 new URLSearchParams(location.search) 读取 session、args、arg0…' },
          },
          required: ['id'],
        },
        mutating: true,
        handler: async (args) => {
          await loadManifest(false);
          const id = String(args && args.id || '').trim();
          if (!id) throw new Error('缺少小游戏 id');
          if (resolveGame(id)) throw new Error(`小游戏 id 已存在：${id}；修改请用 update_minigame`);
          const def = pickDefFields(args);
          const url = String(def.url || '').trim();
          const html = typeof def.html === 'string' ? def.html : '';
          if (!url && !html.trim()) throw new Error('创建小游戏需要提供 html 或 url 之一');
          const saved = saveCustomGame(def);
          return {
            summary: `已创建小游戏 ${saved.id}「${saved.name}」`,
            result: { ok: true, game: gameSummary(saved), directive: formatDirective(saved.id, []) },
          };
        },
      });

      ctx.registerTool({
        name: 'update_minigame',
        label: '更新小游戏',
        description: '修改一个已有的自定义小游戏；只修改传入的字段，其余保留。可改名称、说明、尺寸、别名、参数、标签、结果变量设置、url 或完整 HTML。清单 / 插件注册的小游戏不可修改。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '要修改的自定义小游戏 id' },
            name: { type: 'string', description: '新的显示名称' },
            description: { type: 'string', description: '新的一句话说明' },
            version: { type: 'string', description: '新版本号' },
            width: { type: 'integer', description: '新的页面宽度像素（320–2400）' },
            height: { type: 'integer', description: '新的页面高度像素（240–1600）' },
            aliases: { type: 'array', items: { type: 'string' }, description: '新的别名列表（整体替换）' },
            params: { type: 'array', items: { type: 'string' }, description: '新的参数名列表（整体替换，只能包含字母、数字、下划线，且不能以数字开头）' },
            tags: { type: 'array', items: { type: 'string' }, description: '新的标签列表（整体替换）' },
            winVar: { type: 'string', description: '新的通关变量名模板' },
            scoreVar: { type: 'string', description: '新的得分变量名模板' },
            argWinVar: { type: 'string', description: '新的参数通关变量名模板' },
            variables: { type: 'object', additionalProperties: { type: 'string' }, description: '新的结果字段映射（整体替换；传 {} 清空）' },
            url: { type: 'string', description: '新的页面地址（会清掉内嵌 HTML）' },
            html: { type: 'string', description: '新的完整 HTML 页面代码（会清掉 url）' },
          },
          required: ['id'],
        },
        mutating: true,
        handler: async (args) => {
          await loadManifest(false);
          const key = String(args && args.id || '').trim();
          if (!key) throw new Error('缺少小游戏 id');
          const game = resolveGame(key);
          if (!game) {
            const available = listGames().map(g => g.id).join(' / ') || '（还没有小游戏）';
            throw new Error(`未找到小游戏「${key}」；可用：${available}`);
          }
          if (game.source !== 'custom') {
            throw new Error(`小游戏「${game.id}」来自${sourceLabel(game.source)}，不能通过 update_minigame 修改`);
          }
          const raw = customDefOf(game);
          if (!raw) throw new Error(`未找到自定义小游戏定义：${game.id}`);
          const def = { ...raw, id: game.id };
          const patch = pickDefFields(args);
          delete patch.id;
          for (const [field, value] of Object.entries(patch)) {
            if (value === undefined) continue;
            def[field] = value;
          }
          if (patch.html !== undefined && String(patch.html).trim()) delete def.url;
          if (patch.url !== undefined && String(patch.url).trim()) delete def.html;
          const saved = saveCustomGame(def);
          return {
            summary: `已更新小游戏 ${saved.id}「${saved.name}」`,
            result: { ok: true, game: gameSummary(saved), directive: formatDirective(saved.id, []) },
          };
        },
      });

      ctx.registerTool({
        name: 'delete_minigame',
        label: '删除小游戏',
        description: '删除一个自定义小游戏（浏览器本地保存）。清单 / 插件注册的小游戏不可删除；删除前应确认用户明确要求。',
        parameters: {
          type: 'object',
          properties: {
            id: { type: 'string', description: '要删除的自定义小游戏 id 或别名' },
          },
          required: ['id'],
        },
        mutating: true,
        handler: async (args) => {
          await loadManifest(false);
          const key = String(args && args.id || '').trim();
          if (!key) throw new Error('缺少小游戏 id');
          const game = resolveGame(key);
          if (game && game.source !== 'custom') {
            throw new Error(`小游戏「${game.id}」来自${sourceLabel(game.source)}，不能删除`);
          }
          const id = game ? game.id : key;
          deleteCustomGame(id);
          return {
            summary: `已删除小游戏 ${id}`,
            result: { ok: true, id, remaining: listGames().length },
          };
        },
      });

      ctx.registerTool({
        name: 'insert_minigame_directive',
        label: '插入小游戏指令',
        description: '在指定节点正文末尾或开头插入 #(sgm,<游戏id>,<参数…>) 指令；参数会作为 arg0/arg1… 传给小游戏页面，参数值只能包含字母、数字、下划线。',
        parameters: {
          type: 'object',
          properties: {
            node_id: { type: 'string', description: '目标节点 id' },
            game: { type: 'string', description: '小游戏 id 或别名，如 my-game' },
            args: { type: 'array', items: { type: 'string' }, description: '可选参数列表，每项只能包含字母、数字、下划线，如 ["hard_mode"]' },
            position: { type: 'string', enum: ['end', 'start'], description: '插入位置，默认 end' },
          },
          required: ['node_id', 'game'],
        },
        mutating: true,
        handler: async (args) => {
          await loadManifest(false);
          const key = String(args && args.game || '').trim();
          const game = resolveGame(key);
          if (!game) {
            const available = listGames().map(g => g.id).join(' / ') || '（还没有小游戏）';
            throw new Error(`未找到小游戏「${key}」；可用：${available}`);
          }
          const params = Array.isArray(args && args.args) ? args.args.map(v => String(v == null ? '' : v)) : [];
          const position = args && args.position === 'start' ? 'start' : 'end';
          const res = await insertDirectiveToNode(args.node_id, key, params, position);
          return {
            summary: `已在节点 ${res.node} 插入小游戏指令 ${res.directive}`,
            result: { ok: true, node: res.node, directive: res.directive, game: game.id },
            focusNode: res.node,
          };
        },
      });

      ctx.registerTool({
        name: 'reload_minigames',
        label: '重载小游戏清单',
        description: '重新读取 static/games/manifest.json 与浏览器本地自定义小游戏，并返回最新小游戏列表。',
        parameters: { type: 'object', properties: {}, required: [] },
        handler: async () => {
          await loadManifest(true);
          const list = listGames();
          return { summary: `已重载小游戏清单（${list.length} 个）`, result: { ok: true, count: list.length, manifestUrl, loadError, games: list } };
        },
      });

      ctx.registerPrompt({
        id: 'minigames',
        order: 70,
        content() {
          const list = listGames();
          const lines = list.map(g => {
            const alias = g.aliases.length ? `（别名：${g.aliases.join(' / ')}）` : '';
            return `- ${g.id}「${g.name}」${alias}：${g.description || '无说明'}`;
          });
          return [
            'HTML 小游戏（builtin:minigames）：在剧情节点正文里写 #(sgm,<游戏id>,<参数…>) 即可在网页游玩时进入玩家自定义的 HTML 小游戏；小游戏结束后自动把结果写入剧情变量并继续当前节点。',
            '可用小游戏（玩家在顶栏「小游戏」里创建，或来自 static/games/manifest.json）：',
            ...(lines.length ? lines : ['（还没有小游戏；你可以用 create_minigame 直接创建）']),
            '结果变量约定：默认写入 is_game_<key>_win（布尔）与 minigame_<key>_score；自定义小游戏可在「结果变量设置」里配置更多映射。参数名和变量名只能包含字母、数字、下划线（参数名不能以数字开头，如 mode、difficulty_mode），不能使用连字符；#(sgm,id,参数…) 里的参数值也只能包含字母、数字、下划线。',
            '常用工具：list_minigames、get_minigame、get_minigame_template、create_minigame、update_minigame、delete_minigame、insert_minigame_directive、reload_minigames。',
            '写自定义小游戏：create_minigame 必须提供 html 或 url；可先用 get_minigame_template 取可用 HTML 模板（含 ready、计分和 result 提交示例），或 get_minigame 参考已有小游戏。HTML 页面里用 window.__PLOT_MINIGAME_PARAMS__ 或 new URLSearchParams(location.search) 读取 session / args / arg0…；用 window.parent.postMessage({ source: "plot-minigame", session, type: "ready" | "progress" | "cancel" | "result", result: { win: true, score: 100, variables: {} } }, "*") 与编辑器通信。小游戏是浏览器本地保存的 HTML 页面。',
            '修改前先 get_minigame 读取完整定义；delete_minigame 只用于删除自定义小游戏，删除前先确认用户明确要求。',
          ].join('\n');
        },
      });

      ctx.registerCommand({
        id: 'minigames.catalog',
        title: '打开小游戏管理',
        description: '创建、编辑、试玩并插入自定义 HTML 小游戏指令',
        run: async () => {
          openCatalogModal();
          return { ok: true, count: listGames().length };
        },
      });

      ctx.registerCommand({
        id: 'minigames.reload',
        title: '重载小游戏清单',
        description: '重新读取 static/games/manifest.json 与本地自定义小游戏',
        run: async () => {
          await loadManifest(true);
          if (ctx.ui) ctx.ui.toast(`小游戏清单已重载（${listGames().length} 个）`, 'ok');
          return { ok: true, count: listGames().length };
        },
      });

      ctx.registerPanel({
        id: 'minigames.catalog',
        title: '小游戏管理',
        description: '创建、编辑、试玩并插入自定义 HTML 小游戏指令。',
        render(container) {
          const box = el('div', { class: 'minigame-catalog' });
          buildCatalogContent(box);
          if (container && typeof container.append === 'function') container.append(box);
          return () => { box.remove(); };
        },
      });

      const registerExtraGame = (def) => {
        if (!def || typeof def !== 'object') throw new Error('小游戏定义必须是对象');
        const id = String(def.id || '').trim();
        if (!GAME_ID_RE.test(id)) throw new Error('小游戏 id 只能包含字母、数字、点、下划线和连字符（1–64 位）');
        if (resolveGame(id)) throw new Error(`小游戏 id 已存在：${id}`);
        const rawUrl = String(def.url || def.file || '').trim();
        const html = typeof def.html === 'string' && def.html.trim() ? def.html : '';
        if (!rawUrl && !html) throw new Error('小游戏定义缺少 url、file 或 html');
        const params = Array.isArray(def.params) ? def.params.map(v => String(v == null ? '' : v).trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i) : parseListInput(def.params);
        validateGameDefFields(def, params);
        let url = '';
        if (rawUrl) {
          try { url = new URL(rawUrl, manifestUrl || DEFAULT_MANIFEST_URL).href; } catch (e) { throw new Error('小游戏地址不合法'); }
        }
        const entry = normalizeGame({ ...def, id, html: rawUrl ? '' : html }, manifestUrl || DEFAULT_MANIFEST_URL, url || null, 'plugin');
        if (!entry) throw new Error('小游戏定义不合法');
        if (allGames().some(g => g.id.toLowerCase() === entry.id.toLowerCase())) throw new Error(`小游戏 id 已存在：${entry.id}`);
        extraGames.push(entry);
        declareDynamicVars();
        return () => {
          const idx = extraGames.indexOf(entry);
          if (idx >= 0) extraGames.splice(idx, 1);
          declareDynamicVars();
        };
      };

      ctx.provide('minigames', {
        manifestUrl() { return manifestUrl; },
        reload(force = true) {
          return loadManifest(Boolean(force)).then(() => listGames());
        },
        list() { return listGames(); },
        listCustom() { return readCustomDefs(); },
        saveCustom(def) { return saveCustomGame(def); },
        deleteCustom(id) { return deleteCustomGame(id); },
        openManager() { openCatalogModal(); },
        get(key) {
          const game = resolveGame(key);
          return game ? { ...game, aliases: game.aliases.slice(), tags: game.tags.slice(), variables: { ...game.variables } } : null;
        },
        resolve(key) { return resolveGame(key); },
        openPreview(key, params = []) { return previewGame(key, params); },
        register(def) { return registerExtraGame(def); },
        registerAction(def) {
          if (!def || typeof def !== 'object') throw new Error('小游戏目录按钮定义必须是对象');
          const id = String(def.id || '').trim();
          if (!id) throw new Error('小游戏目录按钮 id 不能为空');
          if (typeof def.onClick !== 'function') throw new Error('小游戏目录按钮需要 onClick(info)');
          if (catalogActions.some(a => a.id === id)) throw new Error(`小游戏目录按钮 id 重复：${id}`);
          const entry = {
            id,
            label: String(def.label || def.title || id),
            title: String(def.title || def.label || id),
            className: String(def.className || ''),
            when: typeof def.when === 'function' ? def.when : null,
            onClick: def.onClick,
          };
          catalogActions.push(entry);
          return () => {
            const idx = catalogActions.indexOf(entry);
            if (idx >= 0) catalogActions.splice(idx, 1);
          };
        },
        resultVariables(key, params, result) {
          const game = resolveGame(key);
          if (!game) return {};
          let args = params;
          let res = result;
          const argsAreObject = args && !Array.isArray(args) && typeof args === 'object';
          if (argsAreObject && res === undefined) {
            if (Array.isArray(args.params) || ('result' in args && !('win' in args) && !('score' in args))) {
              res = args.result !== undefined ? args.result : args;
              args = Array.isArray(args.params) ? args.params : [];
            } else {
              res = args;
              args = [];
            }
          }
          return buildResultVariables(game, [key, ...(Array.isArray(args) ? args : [])], normalizeResult(res));
        },
      });

      const btnMinigames = document.getElementById('btnMinigames');
      const onMinigamesClick = () => openCatalogModal();
      if (btnMinigames) {
        btnMinigames.classList.remove('hidden');
        btnMinigames.addEventListener('click', onMinigamesClick);
      }
      if (global.PlotEditorFeatures && typeof global.PlotEditorFeatures.set === 'function') {
        global.PlotEditorFeatures.set('minigames', true);
      }

      ctx.effect(() => {
        try { unregisterSgmHandler(); } catch (e) { /* ignore */ }
        if (btnMinigames) {
          btnMinigames.removeEventListener('click', onMinigamesClick);
          btnMinigames.classList.add('hidden');
        }
        if (global.PlotEditorFeatures && typeof global.PlotEditorFeatures.set === 'function') {
          global.PlotEditorFeatures.set('minigames', false);
        }
        if (overlayState && typeof overlayState.cancel === 'function') {
          try { overlayState.cancel('plugin_unloaded'); } catch (e) { /* ignore */ }
        }
        if (overlayEl) {
          overlayEl.remove();
          overlayEl = null;
          overlayRefs = null;
        }
      });
    },
  });

  global.PlotMinigames = {
    get pluginId() { return 'builtin:minigames'; },
    get service() {
      return kernel.hasService('minigames') ? kernel.getService('minigames') : null;
    },
  };
})(window);

