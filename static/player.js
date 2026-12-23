'use strict';

/* =========================================================================
 * PlotEditor · 发布版独立播放器宿主
 * 为 play.js 提供最小运行环境（DOM 辅助、模态框、功能开关、小游戏与资源指令），
 * 不依赖编辑器 app.js / 插件内核 / 网络资源。
 * ========================================================================= */

window.__PLOT_RELEASE_HOST__ = true;

const release = window.__PLOT_RELEASE__ || {};
const releaseMeta = release.meta || {};
const releaseScript = release.script || {
  plot: { nodes: {}, start_node: '' },
  items: { items: [] },
  music: { tracks: [], default_track: 0 },
  achievements: { achievements: [] },
};
const releaseFeatures = Object.assign({ items: true, music: true, achievements: true, minigames: true, pinyin: false }, release.features || {});
const releaseGames = Array.isArray(release.games) ? release.games.filter(g => g && g.id) : [];

const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k === 'style' && typeof v === 'object') Object.assign(node.style, v);
      else if (k === 'on') {
        for (const [ev, fn] of Object.entries(v)) node.addEventListener(ev, fn);
      } else if (k === 'value') node.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'readOnly' || k === 'selected') node[k] = Boolean(v);
      else node.setAttribute(k, v === true ? '' : String(v));
    }
  }
  const list = Array.isArray(children[0]) ? children[0] : children;
  for (const c of list) {
    if (c === undefined || c === null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(String(c)));
  }
  return node;
}

const state = {
  modalOpen: false,
  modalOnClose: null,
  play: null,
};

function rawParts(raw) {
  const parts = [];
  const re = /([#@]\([^)]*\))( ?)/g;
  let last = 0;
  let m;
  while ((m = re.exec(raw))) {
    if (m.index > last) parts.push({ type: 'text', raw: raw.slice(last, m.index) });
    parts.push({ type: 'dir', raw: m[0] });
    last = m.index + m[0].length;
  }
  if (last < raw.length) parts.push({ type: 'text', raw: raw.slice(last) });
  if (!parts.length) parts.push({ type: 'text', raw });
  return parts;
}

function textTokensInPart(rawPart) {
  if (!rawPart || !rawPart.trim()) return [];
  if (rawPart.trim() === "'") return [];
  let tokens = rawPart.split("'");
  if (rawPart.endsWith("'")) tokens = tokens.slice(0, -1);
  if (tokens.length === 1 && tokens[0] === '') return [];
  return tokens;
}

function toast(message, kind = '') {
  const host = $('#playToasts');
  if (!host) return;
  const node = el('div', { class: `play-toast ${kind}`.trim() }, message);
  host.append(node);
  setTimeout(() => node.remove(), 2600);
}

function openModal({ title, body, buttons = [], wide = false, onClose = null }) {
  state.modalOnClose = onClose;
  state.modalOpen = true;
  $('#modalTitle').textContent = title;
  const mb = $('#modalBody');
  mb.textContent = '';
  mb.append(body);
  const foot = $('#modalFoot');
  foot.textContent = '';
  for (const btn of buttons) foot.append(btn);
  $('#modal').classList.toggle('wide', Boolean(wide));
  $('#modalBackdrop').classList.remove('hidden');
}

function closeModal() {
  if (!state.modalOpen) return;
  state.modalOpen = false;
  $('#modalBackdrop').classList.add('hidden');
  const cb = state.modalOnClose;
  state.modalOnClose = null;
  if (cb) cb();
}

function askConfirm(title, message, okLabel = '确定', danger = false) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      closeModal();
      resolve(val);
    };
    const body = el('div');
    for (const line of String(message).split('\n')) {
      body.append(el('p', { style: { margin: '0 0 6px', whiteSpace: 'pre-wrap' } }, line || '\u00a0'));
    }
    openModal({
      title,
      body,
      onClose: () => { if (!settled) { settled = true; resolve(false); } },
      buttons: [
        el('button', { class: 'btn ghost', on: { click: () => finish(false) } }, '取消'),
        el('button', { class: `btn ${danger ? 'danger' : 'primary'}`, on: { click: () => finish(true) } }, okLabel),
      ],
    });
  });
}

window.PlotEditorFeatures = {
  isEnabled(name) {
    if (!name) return true;
    return releaseFeatures[name] !== false;
  },
};

/* ------------------------------------------------------------ 小游戏运行时 */

const MINIGAME_CHANNEL = 'plot-minigame';

const MINIGAME_VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function sanitizeVarName(value) {
  let name = String(value == null ? '' : value).trim().replace(/[^A-Za-z0-9_]/g, '_') || 'minigame';
  if (/^[0-9]/.test(name)) name = `_${name}`;
  return name;
}

function isValidMinigameVarName(value) {
  return MINIGAME_VAR_NAME_RE.test(String(value == null ? '' : value).trim());
}

function normalizeResultVarName(value) {
  const name = String(value == null ? '' : value).trim();
  if (!name) return '';
  return isValidMinigameVarName(name) ? name : sanitizeVarName(name);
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

function buildResultVariables(game, sgmArgs, result) {
  const list = Array.isArray(sgmArgs) ? sgmArgs.map(v => String(v == null ? '' : v).trim()) : [];
  const key = list[0] || game.id;
  const keyVar = sanitizeVarName(key);
  const params = list.slice(1);
  const argVars = { id: sanitizeVarName(game.id), key: keyVar, sgm: keyVar };
  params.forEach((v, i) => { argVars[`arg${i}`] = v; });
  (Array.isArray(game.params) ? game.params : []).forEach((name, i) => {
    const paramName = String(name == null ? '' : name).trim();
    if (isValidMinigameVarName(paramName) && !Object.prototype.hasOwnProperty.call(argVars, paramName)) {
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
  sp.set('theme', 'dark');
  if (preview) sp.set('preview', '1');
  const list = Array.isArray(params) ? params.map(v => String(v == null ? '' : v).trim()) : [];
  if (list.length) {
    sp.set('args', list.join(','));
    list.forEach((v, i) => sp.set(`arg${i}`, v));
  }
  return sp;
}

function buildGameUrl(game, params, sessionId, preview) {
  let u;
  try { u = new URL(game.url, location.href); } catch (_) { return String(game.url || ''); }
  const sp = buildQueryParams(game, params, sessionId, preview);
  for (const [key, value] of sp.entries()) u.searchParams.set(key, value);
  return u.href;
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

function resolveReleaseGame(key) {
  const k = String(key == null ? '' : key).trim().toLowerCase();
  if (!k) return null;
  return releaseGames.find((g) => {
    if (String(g.id || '').toLowerCase() === k) return true;
    return Array.isArray(g.aliases) && g.aliases.some(a => String(a || '').toLowerCase() === k);
  }) || null;
}

let releaseSessionCounter = 0;
let releaseOverlayEl = null;
let releaseOverlayRefs = null;
let releaseOverlayState = null;

function nextReleaseSessionId() {
  releaseSessionCounter += 1;
  return `mg-${Date.now().toString(36)}-${releaseSessionCounter}`;
}

function ensureReleaseOverlay() {
  if (releaseOverlayEl && releaseOverlayRefs) return releaseOverlayRefs;
  releaseOverlayEl = el('div', {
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
  releaseOverlayEl.append(shell);
  document.body.append(releaseOverlayEl);
  releaseOverlayRefs = { overlay: releaseOverlayEl, nameEl, directiveEl, statusEl, exitBtn, loading, loadingText, frameWrap, frame, descEl };
  return releaseOverlayRefs;
}

function cancelReleaseMinigame(reason) {
  if (releaseOverlayState && typeof releaseOverlayState.cancel === 'function') {
    try { releaseOverlayState.cancel(reason || 'play_closed'); } catch (_) { /* ignore */ }
  }
}

async function openReleaseGameOverlay(opts = {}) {
  const game = opts.game;
  if (!game) return { aborted: true, win: false, message: '未找到小游戏' };
  if (releaseOverlayState && typeof releaseOverlayState.cancel === 'function') {
    try { releaseOverlayState.cancel('replaced'); } catch (_) { /* ignore */ }
  }
  const params = Array.isArray(opts.args) ? opts.args : [];
  const session = opts.sessionId || nextReleaseSessionId();
  const inline = Boolean(game.html);
  const url = inline ? '' : buildGameUrl(game, params, session, false);
  const sameOrigin = (() => {
    try { return Boolean(url) && new URL(url).origin === location.origin; } catch (_) { return false; }
  })();
  if (!inline && sameOrigin && location.protocol !== 'file:') {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      const message = `无法加载小游戏页面：${err && err.message ? err.message : err}`;
      playNotify(message, 'warn');
      return { aborted: true, win: false, error: message, message, reason: 'load_error' };
    }
  }
  const els = ensureReleaseOverlay();
  return await new Promise((resolve) => {
    let settled = false;
    let ready = false;
    let loadTimer = null;
    const stateObj = { session, game, args: params, settled: false, cancel: null, finish: null };
    const cleanup = () => {
      if (settled) return;
      settled = true;
      stateObj.settled = true;
      globalThis.removeEventListener('message', onMessage);
      globalThis.removeEventListener('keydown', onKeydown, true);
      if (loadTimer) clearTimeout(loadTimer);
      els.frame.removeEventListener('load', onFrameLoad);
      els.frame.removeAttribute('srcdoc');
      els.frame.src = 'about:blank';
      els.overlay.classList.add('hidden');
      els.frameWrap.classList.add('is-loading');
      els.loadingText.textContent = '正在加载小游戏页面…';
      els.statusEl.textContent = '加载中…';
      els.exitBtn.onclick = null;
      if (releaseOverlayState === stateObj) releaseOverlayState = null;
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
    releaseOverlayState = stateObj;

    const onMessage = (event) => {
      if (!event || event.source !== els.frame.contentWindow) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      const type = String(data.type || '');
      const isProtocol = data.source === MINIGAME_CHANNEL || data.channel === MINIGAME_CHANNEL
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
      if (!releaseOverlayState || releaseOverlayState.session !== session) return;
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
        try { els.frame.focus(); } catch (_) { /* ignore */ }
      }, 120);
    };

    globalThis.addEventListener('message', onMessage);
    globalThis.addEventListener('keydown', onKeydown, true);
    els.overlay.classList.remove('hidden');
    els.frameWrap.classList.add('is-loading');
    els.nameEl.textContent = game.name || game.id;
    els.directiveEl.textContent = opts.raw || formatDirective(game.id, params);
    els.descEl.textContent = game.description || '';
    els.statusEl.textContent = '加载中…';
    els.loadingText.textContent = `正在加载「${game.name || game.id}」…`;
    els.frame.addEventListener('load', onFrameLoad);
    els.exitBtn.onclick = () => cancel('玩家退出了小游戏');
    if (inline) {
      els.frame.removeAttribute('src');
      els.frame.srcdoc = buildSrcdoc(game, params, session, false);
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
}

/* ------------------------------------------------------------ 指令处理器 */

function registerReleaseDirectiveHandlers() {
  if (releaseFeatures.items !== false) {
    playRegisterDirectiveHandler('get', (event, api) => {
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
      const def = playItemDef(playCtx, id);
      playGrantItem(playCtx, id);
      event.id = id;
      event.name = def ? (def.name || id) : id;
      event.missing = !def;
      if (!def) api.addNote('warning', `道具编号「${id}」在 items.json 中不存在，仍已记入持有。`);
      api.notify(`获得道具：${event.name}`, def ? 'ok' : 'warn');
      return { handled: true, id, missing: !def };
    });
  }

  if (releaseFeatures.music !== false) {
    playRegisterDirectiveHandler('msc', (event, api) => {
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
      const track = n > 0 ? playTrackDef(playCtx, n) : null;
      event.id = n;
      event.name = n > 0 ? (track ? (track.name || String(n)) : String(n)) : '无音乐';
      event.missing = n > 0 && !track;
      if (event.missing) api.addNote('warning', `音乐曲号 ${n} 在 music.json 中不存在（指令 ${raw}）。`);
      if (typeof playSyncMusic === 'function') playSyncMusic(api.play);
      return { handled: true, id: n };
    });
  }

  if (releaseFeatures.achievements !== false) {
    playRegisterDirectiveHandler('ach', (event, api) => {
      const playCtx = api.play && api.play.ctx;
      if (!playCtx) return { handled: true };
      const raw = event.raw || '#(ach,…)';
      const id = String((event.args && event.args[0]) || '').trim();
      const def = id ? playAchievementDef(playCtx, id) : null;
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
  }

  if (releaseFeatures.minigames !== false) {
    playRegisterDirectiveHandler('sgm', async (event, api) => {
      const fullArgs = Array.isArray(event && event.args)
        ? event.args.map(v => String(v == null ? '' : v).trim())
        : [];
      const key = fullArgs[0] || '';
      if (!key) {
        api.addNote('warning', `小游戏指令 ${event && event.raw ? event.raw : '#(sgm,…)'} 缺少游戏 id。`);
        api.notify('小游戏指令缺少参数，已跳过', 'warn');
        return { handled: true, skipped: true, reason: 'missing_game' };
      }
      const game = resolveReleaseGame(key);
      if (!game) {
        api.addNote('warning', `小游戏指令 ${event.raw || formatDirective(key)} 引用了未定义的小游戏「${key}」。`);
        api.notify(`未找到小游戏「${key}」，已跳过`, 'warn');
        return { handled: true, skipped: true, reason: 'unknown_game', key };
      }
      const params = fullArgs.slice(1);
      const result = await openReleaseGameOverlay({
        game,
        args: params,
        raw: event.raw || formatDirective(key, params),
      });
      if (api.isCancelled()) return { handled: true, aborted: true, gameId: game.id };
      const variables = buildResultVariables(game, fullArgs, result);
      api.mergeVars(variables);
      if (result.aborted) {
        const msg = result.error || result.message || '玩家退出了小游戏';
        api.addNote('warning', `小游戏「${game.name || game.id}」未完成（${msg}），按未通关处理。`);
        api.notify(`小游戏「${game.name || game.id}」已跳过`, 'warn');
      } else {
        const scoreText = result.score !== undefined ? ` · 得分 ${result.score}` : '';
        api.notify(`小游戏「${game.name || game.id}」：${result.win ? '通关' : '未通关'}${scoreText}`, result.win ? 'ok' : 'warn');
      }
      return {
        handled: true,
        gameId: game.id,
        game: game.name || game.id,
        win: Boolean(result.win),
        score: result.score,
        aborted: Boolean(result.aborted),
        variables,
        result,
      };
    });
  }
}

/* ------------------------------------------------------------ 启动 / 封面 */

let releaseStarted = false;

window.PlotKernel = {
  emitSync(name) {
    if (name === 'play/closed' || name === 'play/close') {
      cancelReleaseMinigame('play_closed');
      setTimeout(() => {
        if (!state.play) showReleaseCover();
      }, 0);
    }
  },
};

function showReleaseCover() {
  const cover = $('#releaseCover');
  if (!cover) return;
  cover.classList.remove('hidden');
  const startBtn = $('#releaseStart');
  if (startBtn) {
    startBtn.textContent = releaseStarted ? '重新开始' : '开始游戏';
    try { startBtn.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
  }
}

function hideReleaseCover() {
  const cover = $('#releaseCover');
  if (cover) cover.classList.add('hidden');
}

function resolveReleaseStartNode() {
  const plot = releaseScript.plot || {};
  const nodes = plot.nodes && typeof plot.nodes === 'object' ? plot.nodes : {};
  const ids = Object.keys(nodes);
  const rawStart = typeof releaseMeta.startNode === 'string' ? releaseMeta.startNode.trim()
    : (typeof plot.start_node === 'string' ? plot.start_node.trim() : '');
  const startId = rawStart || ids[0] || '';
  return { ids, startId, valid: Boolean(startId && nodes[startId]) };
}

function startReleasePlay() {
  const info = resolveReleaseStartNode();
  if (!info.valid) {
    toast('脚本没有可游玩的节点', 'err');
    return;
  }
  releaseStarted = true;
  hideReleaseCover();
  const meta = {
    id: releaseMeta.id || '',
    name: releaseMeta.title || releaseMeta.scriptName || '未命名作品',
    path: '',
    startNode: info.startId,
    originalStartNode: info.startId,
  };
  document.body.classList.add('play-open');
  playBegin(releaseScript, meta, info.startId);
}

function bootRelease() {
  if (typeof playBindEvents !== 'function' || typeof playRegisterDirectiveHandler !== 'function') {
    setTimeout(bootRelease, 0);
    return;
  }
  const title = releaseMeta.title || releaseMeta.scriptName || '未命名作品';
  document.title = title;
  const titleEl = $('#releaseTitle');
  if (titleEl) titleEl.textContent = title;
  const authorEl = $('#releaseAuthor');
  if (authorEl) {
    const author = String(releaseMeta.author || '').trim();
    authorEl.textContent = author ? `作者：${author}` : '';
    authorEl.classList.toggle('hidden', !author);
  }
  const descEl = $('#releaseDesc');
  if (descEl) {
    const desc = String(releaseMeta.description || '').trim();
    descEl.textContent = desc;
    descEl.classList.toggle('hidden', !desc);
  }
  const startBtn = $('#releaseStart');
  const info = resolveReleaseStartNode();
  if (startBtn) {
    startBtn.disabled = !info.valid;
    startBtn.textContent = info.valid ? '开始游戏' : '没有可游玩的节点';
    startBtn.addEventListener('click', startReleasePlay);
  }
  const hintEl = $('#releaseHint');
  if (hintEl && !info.valid) hintEl.textContent = '脚本中没有可游玩的节点，请重新发布。';

  const modalClose = $('#modalClose');
  if (modalClose) modalClose.addEventListener('click', closeModal);
  const backdrop = $('#modalBackdrop');
  if (backdrop) {
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) closeModal();
    });
  }

  registerReleaseDirectiveHandlers();
  playBindEvents();

  globalThis.addEventListener('keydown', (event) => {
    const cover = $('#releaseCover');
    if (!cover || cover.classList.contains('hidden')) return;
    if (state.modalOpen) return;
    if (event.key === 'Enter' || event.key === ' ' || event.key === 'Spacebar') {
      if (info.valid) {
        event.preventDefault();
        event.stopPropagation();
        startReleasePlay();
      }
    }
  }, true);

  showReleaseCover();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', bootRelease);
} else {
  bootRelease();
}
