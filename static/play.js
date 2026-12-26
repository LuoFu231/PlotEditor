'use strict';

/* =========================================================================
 * PlotEditor · 游玩模式
 * 直接运行当前脚本，并导出本次游玩数据（JSON）。
 * ========================================================================= */

function playClone(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
}

function playFormatDuration(ms) {
  const total = Math.max(0, Math.floor(Number(ms || 0) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = n => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function playFormatValue(value) {
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value === '' ? '""' : value;
  if (value === null || value === undefined) return '—';
  try { return JSON.stringify(value); } catch (_) { return String(value); }
}

function playClampInt(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(255, Math.round(n)));
}

function playFeatureEnabled(name) {
  try {
    if (typeof window !== 'undefined' && window.PlotEditorFeatures && typeof window.PlotEditorFeatures.isEnabled === 'function') {
      return window.PlotEditorFeatures.isEnabled(name) !== false;
    }
  } catch (_) { /* ignore */ }
  return true;
}

function playPinyinEnabled() {
  try {
    if (typeof window !== 'undefined' && window.PlotEditorFeatures && typeof window.PlotEditorFeatures.isEnabled === 'function') {
      return window.PlotEditorFeatures.isEnabled('pinyin') === true;
    }
  } catch (_) { /* ignore */ }
  return false;
}

function playItemDef(ctx, id) {
  const list = Array.isArray(ctx.script?.items?.items) ? ctx.script.items.items : [];
  return list.find(item => item && item.id === id) || null;
}

function playAchievementDef(ctx, id) {
  const list = Array.isArray(ctx.script?.achievements?.achievements) ? ctx.script.achievements.achievements : [];
  return list.find(ach => ach && ach.id === id) || null;
}

function playTrackDef(ctx, id) {
  const list = Array.isArray(ctx.script?.music?.tracks) ? ctx.script.music.tracks : [];
  return list.find(track => track && Number(track.id) === Number(id)) || null;
}

/* --------------------------------------------------------- music playback */

let playMusicAudio = null;
let playMusicKey = '';
let playMusicToken = 0;
let playMusicRetryBound = false;

function playIsReleaseHost() {
  try { return Boolean(window.__PLOT_RELEASE_HOST__); } catch (_) { return false; }
}

function playAudioCandidates(track) {
  if (!track || typeof track !== 'object') return [];
  if (playIsReleaseHost()) {
    try {
      const map = window.__PLOT_RELEASE__ && window.__PLOT_RELEASE__.audio;
      const embedded = map && map[String(track.id)];
      if (embedded) return [String(embedded)];
    } catch (_) { /* ignore */ }
  }
  const raw = String(track.audioUrl || track.file || '').trim();
  if (!raw) return [];
  if (/^(?:data:|blob:|https?:)/i.test(raw)) return [raw];
  if (raw.startsWith('/')) return [raw];
  if (playIsReleaseHost()) {
    try { return [new URL(raw, location.href).href]; } catch (_) { return []; }
  }
  const out = [];
  const push = (url) => { if (url && !out.includes(url)) out.push(url); };
  if (typeof state !== 'undefined' && state && state.staticMode) {
    if (typeof SCRIPT_BASE_URL !== 'undefined' && SCRIPT_BASE_URL) {
      try { push(new URL(raw, SCRIPT_BASE_URL).href); } catch (_) { /* ignore */ }
    }
    try { push(new URL(raw, location.href).href); } catch (_) { /* ignore */ }
  } else {
    try { push(`${location.origin}/api/music-file?path=${encodeURIComponent(raw)}`); } catch (_) { /* ignore */ }
    try { push(new URL(raw, location.href).href); } catch (_) { /* ignore */ }
  }
  return out;
}

function playStopMusic() {
  playMusicToken += 1;
  playMusicKey = '';
  const audio = playMusicAudio;
  playMusicAudio = null;
  if (!audio) return;
  try { audio.pause(); } catch (_) { /* ignore */ }
  try {
    audio.removeAttribute('src');
    audio.load();
  } catch (_) { /* ignore */ }
}

function playRetryBlockedMusic() {
  if (playMusicRetryBound) return;
  playMusicRetryBound = true;
  const retry = () => {
    window.removeEventListener('pointerdown', retry, true);
    window.removeEventListener('keydown', retry, true);
    playMusicRetryBound = false;
    const audio = playMusicAudio;
    if (!audio || !audio.paused) return;
    try {
      const promise = audio.play();
      if (promise && typeof promise.catch === 'function') promise.catch(() => {});
    } catch (_) { /* ignore */ }
  };
  window.addEventListener('pointerdown', retry, true);
  window.addEventListener('keydown', retry, true);
}

function playSyncMusic(play) {
  if (!play || state.play !== play) return;
  if (!playFeatureEnabled('music')) {
    playStopMusic();
    return;
  }
  const id = Number(play.ctx && play.ctx.music) || 0;
  if (id <= 0) {
    playStopMusic();
    return;
  }
  const track = playTrackDef(play.ctx, id);
  if (!track) {
    playStopMusic();
    return;
  }
  const candidates = playAudioCandidates(track);
  if (!candidates.length) {
    playStopMusic();
    return;
  }
  const key = `${id}|${candidates[0]}`;
  if (playMusicAudio && playMusicKey === key) {
    if (playMusicAudio.paused) {
      try {
        const promise = playMusicAudio.play();
        if (promise && typeof promise.catch === 'function') promise.catch(() => {});
      } catch (_) { /* ignore */ }
    }
    return;
  }
  playStopMusic();
  playMusicKey = key;
  const token = playMusicToken;
  const audio = new Audio();
  audio.preload = 'auto';
  audio.loop = true;
  audio.volume = 0.7;
  playMusicAudio = audio;
  let index = 0;
  let failed = false;
  const tryPlay = () => {
    if (token !== playMusicToken || playMusicAudio !== audio) return;
    const url = candidates[index];
    if (!url) return;
    audio.src = url;
    const promise = audio.play();
    if (promise && typeof promise.catch === 'function') {
      promise.catch((err) => {
        if (token !== playMusicToken || playMusicAudio !== audio) return;
        if (err && err.name === 'NotAllowedError') playRetryBlockedMusic();
      });
    }
  };
  audio.addEventListener('error', () => {
    if (token !== playMusicToken || playMusicAudio !== audio) return;
    index += 1;
    if (index < candidates.length) {
      tryPlay();
      return;
    }
    if (failed) return;
    failed = true;
    const label = track.name || String(id);
    playNotify(`无法播放音乐「${label}」：找不到可用的音频文件`, 'warn');
  });
  tryPlay();
}

/* ------------------------------------------------- directive extensions */

const playDirectiveHandlers = new Map();

function playRegisterDirectiveHandler(name, handler) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) throw new Error('指令名不能为空');
  if (typeof handler !== 'function') throw new Error('指令处理函数必须是函数');
  playDirectiveHandlers.set(key, handler);
  return () => {
    if (playDirectiveHandlers.get(key) === handler) playDirectiveHandlers.delete(key);
  };
}

function playUnregisterDirectiveHandler(name, handler) {
  const key = String(name || '').trim().toLowerCase();
  if (!key) return false;
  const cur = playDirectiveHandlers.get(key);
  if (!cur) return false;
  if (handler && cur !== handler) return false;
  playDirectiveHandlers.delete(key);
  return true;
}

function playHasDirectiveHandler(name) {
  const key = String(name || '').trim().toLowerCase();
  return Boolean(key && playDirectiveHandlers.has(key));
}

function playListDirectiveHandlers() {
  return Array.from(playDirectiveHandlers.keys());
}

function playEmitEvent(name, payload) {
  try {
    if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.emitSync === 'function') {
      window.PlotKernel.emitSync(name, payload || {});
    }
  } catch (_) { /* 插件事件失败不影响游玩 */ }
}

function playEmitVars(play, changed) {
  const p = play || state.play;
  if (!p || !p.ctx) return;
  playEmitEvent('play/vars', {
    play: p,
    vars: { ...(p.ctx.vars || {}) },
    changed: Array.isArray(changed) ? changed.slice() : [],
  });
}

function playEmitClosed(play, reason) {
  const payload = { reason, play };
  playEmitEvent('play/closed', payload);
  playEmitEvent('play/close', payload);
}

/* --------------------------------------------------------- condition eval */

function playSplitTop(source, op) {
  const out = [];
  let cur = '';
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quote) {
      cur += ch;
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') { depth++; cur += ch; continue; }
    if (ch === ')') { depth--; cur += ch; continue; }
    if (depth === 0 && source.startsWith(op, i)) {
      out.push(cur.trim());
      cur = '';
      i += op.length - 1;
      continue;
    }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

function playStripOuterParens(source) {
  let text = String(source || '').trim();
  while (text.length >= 2 && text[0] === '(' && text[text.length - 1] === ')') {
    let depth = 0;
    let quote = '';
    let escaped = false;
    let wrapped = true;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quote) {
        if (escaped) escaped = false;
        else if (ch === '\\') escaped = true;
        else if (ch === quote) quote = '';
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0 && i < text.length - 1) { wrapped = false; break; }
      }
    }
    if (!wrapped || depth !== 0) break;
    text = text.slice(1, -1).trim();
  }
  return text;
}

function playParseLiteral(raw) {
  const text = String(raw ?? '').trim();
  if (!text) return '';
  if (text[0] === '"' && text[text.length - 1] === '"' && text.length >= 2) {
    try { return JSON.parse(text); } catch (_) { /* fall through */ }
    return text.slice(1, -1).replace(/\\(["'\\nrt])/g, (m, c) => ({ n: '\n', r: '\r', t: '\t' }[c] || c));
  }
  if (text[0] === "'" && text[text.length - 1] === "'" && text.length >= 2) {
    return text.slice(1, -1).replace(/\\(["'\\nrt])/g, (m, c) => ({ n: '\n', r: '\r', t: '\t' }[c] || c));
  }
  if (/^true$/i.test(text)) return true;
  if (/^false$/i.test(text)) return false;
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function playDefaultFor(right) {
  if (typeof right === 'number') return 0;
  if (typeof right === 'boolean') return false;
  return '';
}

function playIsNumeric(value) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'string' && value.trim() !== '') return Number.isFinite(Number(value));
  return false;
}

function playLooseEqual(left, right) {
  if (typeof left === typeof right) return left === right;
  if (left === null || left === undefined || right === null || right === undefined) {
    return (left ?? '') === (right ?? '');
  }
  if (typeof left === 'boolean' || typeof right === 'boolean') {
    const toBool = (v) => {
      if (typeof v === 'boolean') return v;
      const s = String(v).trim().toLowerCase();
      if (s === 'true' || s === '1') return true;
      if (s === 'false' || s === '0' || s === '') return false;
      return null;
    };
    const bl = toBool(left);
    const br = toBool(right);
    if (bl !== null && br !== null) return bl === br;
  }
  if (playIsNumeric(left) && playIsNumeric(right)) return Number(left) === Number(right);
  return String(left) === String(right);
}

function playCompare(left, right, op) {
  if (op === '==') return playLooseEqual(left, right);
  if (op === '!=') return !playLooseEqual(left, right);
  let a = left;
  let b = right;
  if (playIsNumeric(a) && playIsNumeric(b)) {
    a = Number(a);
    b = Number(b);
  } else {
    a = String(a);
    b = String(b);
  }
  if (op === '>') return a > b;
  if (op === '<') return a < b;
  if (op === '>=') return a >= b;
  if (op === '<=') return a <= b;
  return false;
}

function playEvalCondition(expr, ctx) {
  const source = String(expr ?? '').trim();
  if (!source) return true;
  try {
    return playEvalOr(source, ctx);
  } catch (_) {
    return false;
  }
}

function playEvalOr(source, ctx) {
  const terms = playSplitTop(source, '||');
  if (terms.length > 1) return terms.some(term => playEvalAnd(term, ctx));
  return playEvalAnd(source, ctx);
}

function playEvalAnd(source, ctx) {
  const terms = playSplitTop(source, '&&');
  if (terms.length > 1) return terms.every(term => playEvalOr(term, ctx));
  return playEvalAtom(source, ctx);
}

function playEvalAtom(raw, ctx) {
  let text = String(raw ?? '').trim();
  if (!text) return true;
  text = playStripOuterParens(text);
  if (!text) return true;
  if (playSplitTop(text, '||').length > 1 || playSplitTop(text, '&&').length > 1) {
    return playEvalCondition(text, ctx);
  }
  if (text.startsWith('!') && text.slice(1).trim().startsWith('(')) {
    return !playEvalAtom(text.slice(1).trim(), ctx);
  }
  const item = text.match(/^(!?)\s*has_item\s*\(\s*(?:"([A-Za-z0-9_-]+)"|'([A-Za-z0-9_-]+)'|([A-Za-z0-9_-]+))\s*\)$/);
  if (item) {
    const id = item[2] || item[3] || item[4];
    const held = playFeatureEnabled('items') && Number(ctx.items[id] || 0) > 0;
    return item[1] ? !held : held;
  }
  const cmp = text.match(/^([^\s=!<>]+)\s*(==|!=|>=|<=|>|<)\s*([\s\S]+)$/);
  if (!cmp) {
    const negate = text.startsWith('!');
    const key = text.replace(/^!\s*/, '').trim();
    if (key === 'random_text') {
      if (ctx.randomText == null) return false;
      const truthy = Boolean(ctx.randomText);
      return negate ? !truthy : truthy;
    }
    const value = Object.prototype.hasOwnProperty.call(ctx.vars, key) ? ctx.vars[key] : false;
    const truthy = typeof value === 'boolean' ? value : typeof value === 'number' ? value !== 0 : Boolean(value);
    return negate ? !truthy : truthy;
  }
  const [, key, op, rightRaw] = cmp;
  const right = playParseLiteral(rightRaw);
  if (key === 'random_text') {
    if (ctx.randomText == null) return false;
    return playCompare(ctx.randomText, right, op);
  }
  const left = Object.prototype.hasOwnProperty.call(ctx.vars, key) ? ctx.vars[key] : playDefaultFor(right);
  return playCompare(left, right, op);
}

/* --------------------------------------------------------- effects / items */

function playGrantItem(ctx, id) {
  const def = playItemDef(ctx, id);
  const consumable = Boolean(def && def.type === '消耗品');
  const cur = Number(ctx.items[id]) || 0;
  ctx.items[id] = consumable ? cur + 1 : Math.max(1, cur);
  return def;
}

function playApplyEffects(effects, ctx) {
  const applied = [];
  if (!Array.isArray(effects)) return applied;
  for (const eff of effects) {
    if (!eff || typeof eff !== 'object') continue;
    const cond = typeof eff.condition === 'string' ? eff.condition.trim() : '';
    if (cond && !playEvalCondition(cond, ctx)) {
      applied.push({ op: eff.op || 'set', key: eff.key || '', condition: cond, applied: false, reason: 'condition_false' });
      continue;
    }
    const op = eff.op || 'set';
    const key = typeof eff.key === 'string' ? eff.key.trim() : '';
    if (!key) {
      applied.push({ op, key: '', applied: false, reason: 'missing_key' });
      continue;
    }
    if (op !== 'get' && !playIsValidVarName(key)) {
      applied.push({ op, key, applied: false, reason: 'bad_key' });
      continue;
    }
    if (op === 'get') {
      if (!playFeatureEnabled('items')) {
        applied.push({ op: 'get', key, applied: false, reason: 'plugin_disabled' });
        continue;
      }
      const def = playGrantItem(ctx, key);
      applied.push({ op: 'get', key, name: def ? (def.name || key) : key, applied: true });
      continue;
    }
    if (op === 'set') {
      let value = eff.value;
      if (typeof value === 'string' && Object.prototype.hasOwnProperty.call(ctx.vars, value)) {
        value = ctx.vars[value];
      }
      ctx.vars[key] = value;
      applied.push({ op, key, value, applied: true });
      continue;
    }
    if (op === 'toggle') {
      ctx.vars[key] = !Boolean(ctx.vars[key]);
      applied.push({ op, key, value: ctx.vars[key], applied: true });
      continue;
    }
    if (op === 'add') {
      if (typeof eff.value === 'number') {
        ctx.vars[key] = (Number(ctx.vars[key]) || 0) + eff.value;
      } else if (typeof eff.value === 'string') {
        const cur = ctx.vars[key] === undefined || ctx.vars[key] === null ? '' : String(ctx.vars[key]);
        ctx.vars[key] = cur + eff.value;
      } else {
        applied.push({ op, key, value: eff.value, applied: false, reason: 'bad_value' });
        continue;
      }
      applied.push({ op, key, value: ctx.vars[key], applied: true });
      continue;
    }
    if (op === 'sub') {
      if (typeof eff.value !== 'number') {
        applied.push({ op, key, value: eff.value, applied: false, reason: 'bad_value' });
        continue;
      }
      ctx.vars[key] = (Number(ctx.vars[key]) || 0) - eff.value;
      applied.push({ op, key, value: ctx.vars[key], applied: true });
      continue;
    }
    applied.push({ op, key, applied: false, reason: 'unknown_op' });
  }
  if (state.play && state.play.ctx === ctx) {
    const changed = applied.filter(item => item && item.applied && item.key).map(item => item.key);
    if (changed.length) playEmitVars(state.play, changed);
  }
  return applied;
}

function playCheckAchievements(ctx, isEnding) {
  if (!playFeatureEnabled('achievements')) return [];
  const list = Array.isArray(ctx.script?.achievements?.achievements) ? ctx.script.achievements.achievements : [];
  const unlocked = [];
  for (const ach of list) {
    if (!ach || typeof ach !== 'object' || !ach.id) continue;
    if (ctx.achievements.includes(ach.id)) continue;
    const cond = typeof ach.condition === 'string' ? ach.condition.trim() : '';
    let hit = false;
    if (cond) {
      try { hit = playEvalCondition(cond, ctx); } catch (_) { hit = false; }
    }
    if (isEnding && ach.ending === true) hit = true;
    if (hit) {
      ctx.achievements.push(ach.id);
      unlocked.push({ id: ach.id, name: ach.name || ach.id, desc: ach.desc || '' });
    }
  }
  return unlocked;
}

/* --------------------------------------------------------- text processing */

const PLAY_TYPE_STC_DEFAULT = 31;
const PLAY_TYPE_STS_DEFAULT = 186;

function playLineEndsSentence(token) {
  return /[。！？!?…；;]/.test(String(token || ''));
}

function playLineTokenList(line) {
  if (line && Array.isArray(line.tokens)) return line.tokens;
  return line && line.text ? [String(line.text)] : [];
}

function playLineCodeList(line) {
  return line && Array.isArray(line.codes) ? line.codes : [];
}

function playCodeTokenList(code) {
  const s = String(code ?? '');
  return s === '' ? [] : s.split("'");
}

function playProcessText(textArr, ctx, opts = {}) {
  const lines = [];
  const directives = [];
  const events = [];
  const style = {
    fg: opts.style?.fg ?? null,
    bg: opts.style?.bg ?? null,
    align: opts.style?.align ?? null,
    stc: opts.style?.stc ?? null,
    sts: opts.style?.sts ?? null,
  };
  if (!Array.isArray(textArr)) return { lines, directives, events, style };
  const ignoreActions = Boolean(opts.ignoreActions);
  const parameterName = typeof opts.parameterName === 'string' ? opts.parameterName.trim() : '';
  let docMode = false;
  for (let i = 0; i + 1 < textArr.length; i += 2) {
    const raw = String(textArr[i] ?? '');
    const codeTokens = playCodeTokenList(textArr[i + 1]);
    let codeCursor = 0;
    let lineText = '';
    let lineTokens = [];
    let lineCodes = [];
    let lineDoc = docMode;
    const flushLine = () => {
      if (!lineText.trim()) {
        lineText = '';
        lineTokens = [];
        lineCodes = [];
        lineDoc = docMode;
        return;
      }
      const entry = {
        text: lineText,
        tokens: lineTokens.slice(),
        codes: lineCodes.slice(),
        fg: style.fg,
        bg: style.bg,
        align: style.align,
        stc: style.stc,
        sts: style.sts,
      };
      if (lineDoc) entry.doc = true;
      lines.push(entry);
      lineText = '';
      lineTokens = [];
      lineCodes = [];
      lineDoc = docMode;
    };
    for (const part of rawParts(raw)) {
      if (part.type === 'dir') {
        const m = String(part.raw || '').match(/^[#@]\(([^)]*)\)/);
        if (!m) continue;
        const full = m[0];
        directives.push(full);
        const args = m[1].split(',').map(s => s.trim());
        const name = args[0];
        if (name === 'fcl' && args.length >= 4) {
          flushLine();
          style.fg = `rgb(${playClampInt(args[1])},${playClampInt(args[2])},${playClampInt(args[3])})`;
        } else if (name === 'bcl' && args.length >= 4) {
          flushLine();
          style.bg = `rgb(${playClampInt(args[1])},${playClampInt(args[2])},${playClampInt(args[3])})`;
        } else if (name === 'stl' && args.length >= 2) {
          flushLine();
          style.align = args[1] === 'l' ? 'left' : args[1] === 'm' ? 'center' : args[1] === 'r' ? 'right' : style.align;
        } else if (name === 'stc' && args.length >= 2) {
          style.stc = Number(args[1]) || 0;
        } else if (name === 'sts' && args.length >= 2) {
          style.sts = Number(args[1]) || 0;
        }
        if (ignoreActions) continue;
        if (name === 'cls') {
          lineText = '';
          lineTokens = [];
          lineCodes = [];
          lines.length = 0;
          events.push({ type: 'clear_screen', lineIndex: 0 });
        } else if (name === 'get') {
          events.push({ type: 'get_item', directive: 'get', raw: full, args: args.slice(1), id: args[1] || '', lineIndex: lines.length });
        } else if (name === 'ach') {
          events.push({ type: 'achievement', directive: 'ach', raw: full, args: args.slice(1), id: args[1] || '', lineIndex: lines.length });
        } else if (name === 'msc') {
          events.push({ type: 'music', directive: 'msc', raw: full, args: args.slice(1), lineIndex: lines.length });
        } else if (name === 'sgm') {
          flushLine();
          events.push({ type: 'minigame', directive: 'sgm', raw: full, args: args.slice(1), lineIndex: lines.length });
        } else if (name === 'doc') {
          flushLine();
          const mode = (args[1] || '').toLowerCase();
          if (mode === 'b' || mode === 'begin') docMode = true;
          else if (mode === 'e' || mode === 'end') docMode = false;
          lineDoc = docMode;
          events.push({ type: 'doc', raw: full, mode: mode || '', lineIndex: lines.length });
        } else if (!KNOWN_DIRECTIVES.has(name)) {
          if (name) {
            flushLine();
            events.push({ type: 'directive', directive: name.toLowerCase(), raw: full, args: args.slice(1), lineIndex: lines.length });
          } else {
            events.push({ type: 'unknown_directive', raw: full, lineIndex: lines.length });
          }
        }
        continue;
      }
      if (part.type !== 'text') continue;
      const tokens = textTokensInPart(part.raw);
      if (!tokens.length) continue;
      for (const rawToken of tokens) {
        const code = codeCursor < codeTokens.length ? String(codeTokens[codeCursor] ?? '') : '';
        codeCursor += 1;
        let text = rawToken;
        const parVar = parDirectiveVarName(rawToken);
        if (parVar !== null) {
          // #(par,变量名)：显示时整块换成这个变量的当前值
          const value = ctx.vars[parVar];
          text = value === undefined || value === null ? '' : String(value);
        } else if (rawToken === 'parameter') {
          const value = parameterName ? ctx.vars[parameterName] : '';
          text = value === undefined || value === null ? '' : String(value);
        }
        if (!text || !text.trim()) continue;
        if (lineText && docMode !== lineDoc) flushLine();
        lineDoc = docMode;
        lineText += text;
        lineTokens.push(text);
        lineCodes.push(code);
      }
    }
    flushLine();
  }
  return { lines, directives, events, style };
}

function playComputeChoices(node, ctx) {
  const raw = Array.isArray(node?.choices) ? node.choices : [];
  const choices = raw.map((choice, index) => {
    const text = choice && typeof choice.text === 'string' ? choice.text : '';
    const toId = choice && typeof choice.to_id === 'string' ? choice.to_id.trim() : '';
    const condition = choice && typeof choice.condition === 'string' ? choice.condition : '';
    const available = !condition.trim() || playEvalCondition(condition, ctx);
    return {
      index,
      text,
      to_id: toId,
      condition,
      available,
      auto: !text.trim() && Boolean(toId),
    };
  });
  const withTarget = choices.filter(choice => choice.to_id);
  const visible = choices.filter(choice => choice.available && choice.to_id);
  const autoChoice = visible.find(choice => choice.auto) || null;
  const manualChoices = visible.filter(choice => !choice.auto);
  let isEnding = false;
  let reason = 'ending';
  if (!choices.length || !withTarget.length) {
    isEnding = true;
    reason = 'ending';
  } else if (!visible.length) {
    isEnding = true;
    reason = 'no_available_choices';
  }
  return { choices, visible, autoChoice, manualChoices, isEnding, reason };
}

/* --------------------------------------------------------- runtime state */

function playAddNote(step, kind, message) {
  const play = state.play;
  if (!play) return;
  const note = {
    step: step ? step.index : Math.max(0, play.steps.length - 1),
    node: step ? step.node : '',
    kind: kind || 'info',
    message,
  };
  if (!play.notes.some(n => n.step === note.step && n.node === note.node && n.message === note.message)) {
    play.notes.push(note);
  }
}

function playHandleEvents(step, events) {
  const play = state.play;
  if (!play) return;
  for (const ev of events) {
    if (!ev || ev.handled) continue;
    if (ev.type === 'get_item') {
      if (!playHasDirectiveHandler('get')) {
        playAddNote(step, 'warning', `道具指令 ${ev.raw || '#(get,…)'} 未执行（道具插件未启用），已跳过。`);
        playNotify('道具指令已跳过（道具插件未启用）', 'warn');
      } else if (ev.missing) {
        playAddNote(step, 'warning', `道具编号「${ev.id || '（空）'}」在 items.json 中不存在，仍已记入持有。`);
      }
    } else if (ev.type === 'achievement') {
      if (!playHasDirectiveHandler('ach')) {
        playAddNote(step, 'warning', `成就指令 ${ev.raw || '#(ach,…)'} 未执行（成就插件未启用），已跳过。`);
        playNotify('成就指令已跳过（成就插件未启用）', 'warn');
      } else if (ev.missing) {
        playAddNote(step, 'warning', `成就编号「${ev.id || '（空）'}」在 achievements.json 中不存在。`);
      }
    } else if (ev.type === 'music') {
      if (!playHasDirectiveHandler('msc')) {
        playAddNote(step, 'warning', `音乐指令 ${ev.raw || '#(msc,…)'} 未执行（音乐插件未启用），已跳过。`);
        playNotify('音乐指令已跳过（音乐插件未启用）', 'warn');
      } else if (ev.missing) {
        playAddNote(step, 'warning', `音乐曲号 ${ev.id} 在 music.json 中不存在（指令 ${ev.raw || '#(msc,…)'}）。`);
      }
    } else if (ev.type === 'minigame') {
      if (ev.handled) continue;
      if (playHasDirectiveHandler(ev.directive || 'sgm')) continue;
      playAddNote(step, 'warning', `小游戏指令 ${ev.raw || '#(sgm,…)'} 未执行（小游戏插件未启用），已跳过。`);
      playNotify('小游戏指令已跳过（小游戏插件未启用）', 'warn');
    } else if (ev.type === 'doc') {
      if (!['b', 'begin', 'e', 'end', ''].includes(String(ev.mode || '').toLowerCase())) {
        playAddNote(step, 'warning', `文档指令 ${ev.raw || '#(doc,…)'} 的参数无法识别。`);
      }
    } else if (ev.type === 'directive') {
      if (!playHasDirectiveHandler(ev.directive)) {
        playAddNote(step, 'warning', `指令 ${ev.raw || `#(${ev.directive || ''},…)`} 没有已启用的处理器，已忽略。`);
      }
    } else if (ev.type === 'unknown_directive') {
      playAddNote(step, 'warning', `未知指令 ${ev.raw || ''} 已忽略。`);
    }
  }
}

function playUpdateMeta() {
  const play = state.play;
  if (!play) return;
  const meta = $('#playMeta');
  if (!meta) return;
  const now = play.finishedAtMs || Date.now();
  meta.textContent = `第 ${play.steps.length} 步 · 用时 ${playFormatDuration(now - play.startedAtMs)}`;
}

function playIsLightColor(color) {
  const text = String(color || '').trim();
  let r = 0;
  let g = 0;
  let b = 0;
  const rgb = text.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)/i);
  if (rgb) {
    r = Number(rgb[1]);
    g = Number(rgb[2]);
    b = Number(rgb[3]);
  } else if (text[0] === '#' && (text.length === 7 || text.length === 4)) {
    if (text.length === 4) {
      r = parseInt(text[1] + text[1], 16);
      g = parseInt(text[2] + text[2], 16);
      b = parseInt(text[3] + text[3], 16);
    } else {
      r = parseInt(text.slice(1, 3), 16);
      g = parseInt(text.slice(3, 5), 16);
      b = parseInt(text.slice(5, 7), 16);
    }
  } else {
    return false;
  }
  if (![r, g, b].every(Number.isFinite)) return false;
  return (0.299 * r + 0.587 * g + 0.114 * b) > 140;
}

function playNotify(message, kind = '') {
  const host = $('#playToasts');
  if (!host) return;
  const node = el('div', { class: `play-toast ${kind}`.trim() }, message);
  host.append(node);
  setTimeout(() => { node.remove(); }, 2600);
}

function playFinish(reason, message = '', opts = {}) {
  const play = state.play;
  if (!play || play.finished) return;
  playCancelTyping(play);
  play.finished = true;
  play.finishedAtMs = Date.now();
  play.finishedAt = new Date(play.finishedAtMs).toISOString();
  play.ending = {
    node: opts.node !== undefined ? opts.node : (play.current ? play.current.nodeId : null),
    reason: reason || 'ending',
    message: message || '',
    ending: Boolean(opts.ending),
  };
  if (play.timer) {
    clearInterval(play.timer);
    play.timer = null;
  }
  playUpdateMeta();
  playEmitEvent('play/finished', { play, ending: play.ending });
}

function playApplyDirectiveResult(play, step, result) {
  if (!play || !result || typeof result !== 'object') return;
  const changed = [];
  if (result.variables && typeof result.variables === 'object' && !Array.isArray(result.variables)) {
    for (const [key, value] of Object.entries(result.variables)) {
      const k = String(key || '').trim();
      if (k && playIsValidVarName(k)) {
        play.ctx.vars[k] = value;
        changed.push(k);
      }
    }
  }
  if (changed.length) playEmitVars(play, changed);
  if (result.note && typeof result.note === 'object' && result.note.message) {
    playAddNote(step, result.note.kind || 'info', String(result.note.message));
  } else if (typeof result.note === 'string' && result.note) {
    playAddNote(step, 'info', result.note);
  }
}

function playIsValidVarName(name) {
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name == null ? '' : name).trim());
}

function playCheckVarName(name) {
  const k = String(name == null ? '' : name).trim();
  if (!k) throw new Error('变量名不能为空');
  if (!playIsValidVarName(k)) throw new Error(`变量名「${k}」不合法：只能包含字母、数字、下划线，且不能以数字开头`);
  return k;
}

function playCreateDirectiveApi(play, step, cur, nodeKey) {
  const ensureOpen = () => Boolean(state.play && state.play === play && play.open && !play.finished);
  return {
    play,
    step,
    nodeId: nodeKey,
    getVars() { return { ...play.ctx.vars }; },
    getVar(key) { return play.ctx.vars[String(key)]; },
    setVar(key, value) {
      if (!ensureOpen()) return value;
      const k = playCheckVarName(key);
      play.ctx.vars[k] = value;
      playEmitVars(play, [k]);
      return value;
    },
    mergeVars(vars) {
      if (!ensureOpen()) return;
      if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return;
      const changed = [];
      for (const [key, value] of Object.entries(vars)) {
        const k = playCheckVarName(key);
        play.ctx.vars[k] = value;
        changed.push(k);
      }
      if (changed.length) playEmitVars(play, changed);
    },
    addNote(kind, message) { playAddNote(step, kind || 'info', String(message || '')); },
    notify(message, kind = '') { playNotify(String(message || ''), kind); },
    render(opts) { if (ensureOpen()) playRender(opts || {}); },
    isCancelled() { return !ensureOpen(); },
  };
}

function playCancelTyping(play) {
  if (!play) return;
  const session = play.typing;
  if (!session) return;
  play.typing = null;
  session.cancelled = true;
  if (session.cur && session.cur.typing === session) session.cur.typing = null;
  if (session.timer) {
    clearTimeout(session.timer);
    session.timer = null;
  }
  const wake = session.wake;
  session.wake = null;
  if (typeof wake === 'function') wake(false);
}

function playWaitTyping(play, session, ms) {
  return new Promise((resolve) => {
    const alive = () => !session.cancelled && state.play === play && play.open && !play.finished;
    if (!alive()) { resolve(false); return; }
    if (session.fast || ms <= 0) { resolve(true); return; }
    let settled = false;
    let wake = null;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      if (session.timer) {
        clearTimeout(session.timer);
        session.timer = null;
      }
      if (session.wake === wake) session.wake = null;
      resolve(ok);
    };
    wake = (ok) => finish(ok !== false);
    session.wake = wake;
    session.timer = setTimeout(() => finish(true), ms);
  });
}

function playSkipTyping(play) {
  const session = play && play.typing;
  if (!session || session.cancelled || session.done) return false;
  session.fast = true;
  const wake = session.wake;
  if (typeof wake === 'function') {
    session.wake = null;
    wake(true);
  }
  return true;
}

function playRevealText(play, cur, lineIndex, text) {
  const story = $('#playStory');
  if (!story || !cur || !Array.isArray(cur.lines)) return;
  const line = cur.lines[lineIndex];
  if (!line) return;
  const stage = $('#playStage');
  const defaultFg = stage ? (stage.style.color || '#f2f2f2') : '#f2f2f2';
  let p = story.querySelector(`[data-play-line="${lineIndex}"]`);
  if (!p) {
    p = el('p', { class: line.doc ? 'play-para play-para-doc' : 'play-para' });
    p.dataset.playLine = String(lineIndex);
    p.style.color = line.fg || defaultFg;
    p.style.textAlign = line.align || 'left';
    story.append(p);
  }
  p.textContent = (p.textContent || '') + String(text || '');
  if (stage) stage.scrollTop = stage.scrollHeight;
}

function playUpdatePinyinLine(play, cur, lineIndex, pendingCode) {
  const story = $('#playStory');
  if (!story || !cur || !Array.isArray(cur.lines)) return;
  const line = cur.lines[lineIndex];
  if (!line) return;
  const stage = $('#playStage');
  const defaultFg = stage ? (stage.style.color || '#f2f2f2') : '#f2f2f2';
  let p = story.querySelector(`[data-play-line="${lineIndex}"]`);
  if (!p) {
    p = el('p', { class: line.doc ? 'play-para play-para-doc' : 'play-para' });
    p.dataset.playLine = String(lineIndex);
    p.style.color = line.fg || defaultFg;
    p.style.textAlign = line.align || 'left';
    story.append(p);
  }
  const tokens = playLineTokenList(line);
  const count = Math.max(0, Math.min(tokens.length, Number(cur.revealed?.[lineIndex]) || 0));
  const pending = String(pendingCode || '');
  if (Array.isArray(cur.pendingCodes)) cur.pendingCodes[lineIndex] = pending;
  p.textContent = tokens.slice(0, count).join('') + pending;
  if (stage) stage.scrollTop = stage.scrollHeight;
}

async function playRunNodeSequence(play, nodeKey, node, step, cur, lines, directiveEvents) {
  const session = { cancelled: false, done: false, fast: false, timer: null, wake: null, cur, play };
  cur.typing = session;
  play.typing = session;
  cur.revealed = Array.isArray(lines) ? lines.map(() => 0) : [];
  cur.pendingCodes = Array.isArray(lines) ? lines.map(() => '') : [];
  playRender({ scroll: 'top' });
  const pendingEvents = Array.isArray(directiveEvents) ? directiveEvents.slice() : [];
  const isAlive = () => !session.cancelled && state.play === play && play.open && !play.finished;
  const runEvent = async (ev) => {
    if (!ev || !isAlive()) return false;
    const handler = playDirectiveHandlers.get(String(ev.directive || '').trim().toLowerCase());
    if (!handler) return true;
    const api = playCreateDirectiveApi(play, step, cur, nodeKey);
    cur.pendingDirective = true;
    try {
      const result = await handler(ev, api);
      ev.handled = true;
      if (result !== undefined) {
        ev.result = result;
        if (result && typeof result === 'object') playApplyDirectiveResult(play, step, result);
      }
    } catch (err) {
      ev.handled = true;
      ev.error = err && err.message ? err.message : String(err);
      playAddNote(step, 'warning', `指令 ${ev.raw || ''} 执行失败：${ev.error}`);
      playNotify(`指令执行失败：${ev.error}`, 'warn');
    } finally {
      cur.pendingDirective = false;
    }
    return isAlive();
  };
  const pinyinMode = playPinyinEnabled();
  try {
    let evIndex = 0;
    for (let li = 0; li < lines.length; li++) {
      if (!isAlive()) return;
      while (evIndex < pendingEvents.length) {
        const ev = pendingEvents[evIndex];
        const evLine = Number.isFinite(Number(ev.lineIndex)) ? Number(ev.lineIndex) : 0;
        if (evLine > li) break;
        evIndex += 1;
        if (!(await runEvent(ev))) return;
      }
      const line = lines[li];
      const tokens = playLineTokenList(line);
      if (!tokens.length) continue;
      const hasStc = line.stc !== null && line.stc !== undefined && Number.isFinite(Number(line.stc));
      const hasSts = line.sts !== null && line.sts !== undefined && Number.isFinite(Number(line.sts));
      const stc = hasStc ? Math.max(0, Number(line.stc)) : PLAY_TYPE_STC_DEFAULT;
      const sts = hasSts ? Math.max(0, Number(line.sts)) : PLAY_TYPE_STS_DEFAULT;
      if (pinyinMode) {
        const codes = playLineCodeList(line);
        let firstStep = true;
        let fastLine = false;
        const finishLineNow = () => {
          cur.revealed[li] = tokens.length;
          playUpdatePinyinLine(play, cur, li, '');
          fastLine = true;
        };
        for (let ti = 0; ti < tokens.length && !fastLine; ti++) {
          if (!isAlive()) return;
          const content = String(tokens[ti] ?? '');
          const rawCode = String(codes[ti] ?? '');
          const code = rawCode && rawCode.trim() && rawCode !== content ? rawCode : '';
          if (session.fast) { finishLineNow(); break; }
          if (code) {
            let pending = '';
            for (let k = 0; k < code.length; k++) {
              if (!isAlive()) return;
              if (session.fast) { finishLineNow(); break; }
              if (firstStep) firstStep = false;
              else if (stc > 0) {
                const ok = await playWaitTyping(play, session, stc);
                if (!ok) return;
                if (session.fast) { finishLineNow(); break; }
              }
              pending += code[k];
              playUpdatePinyinLine(play, cur, li, pending);
            }
            if (fastLine) break;
            if (!firstStep && stc > 0) {
              const ok = await playWaitTyping(play, session, stc);
              if (!ok) return;
              if (session.fast) { finishLineNow(); break; }
            } else {
              firstStep = false;
            }
          } else if (firstStep) {
            firstStep = false;
          } else if (stc > 0) {
            const ok = await playWaitTyping(play, session, stc);
            if (!ok) return;
            if (session.fast) { finishLineNow(); break; }
          }
          if (!isAlive()) return;
          cur.revealed[li] = ti + 1;
          playUpdatePinyinLine(play, cur, li, '');
          const sentenceEnd = playLineEndsSentence(content) || ti === tokens.length - 1;
          if (sentenceEnd && sts > 0 && !session.fast) {
            const ok = await playWaitTyping(play, session, sts);
            if (!ok) return;
          }
        }
        continue;
      }
      const chars = Array.from(tokens.join(''));
      if (session.fast) {
        cur.revealed[li] = chars.length;
        playRevealText(play, cur, li, chars.join(''));
        continue;
      }
      for (let ci = 0; ci < chars.length; ci++) {
        if (!isAlive()) return;
        if (session.fast) {
          playRevealText(play, cur, li, chars.slice(ci).join(''));
          cur.revealed[li] = chars.length;
          break;
        }
        if (stc > 0 && ci > 0) {
          const ok = await playWaitTyping(play, session, stc);
          if (!ok) return;
          if (session.fast) {
            playRevealText(play, cur, li, chars.slice(ci).join(''));
            cur.revealed[li] = chars.length;
            break;
          }
        }
        if (!isAlive()) return;
        playRevealText(play, cur, li, chars[ci]);
        cur.revealed[li] = ci + 1;
        const sentenceEnd = playLineEndsSentence(chars[ci]) || ci === chars.length - 1;
        if (sentenceEnd && sts > 0 && !session.fast) {
          const ok = await playWaitTyping(play, session, sts);
          if (!ok) return;
        }
      }
    }
    while (evIndex < pendingEvents.length) {
      if (!isAlive()) return;
      const ev = pendingEvents[evIndex];
      evIndex += 1;
      if (!(await runEvent(ev))) return;
    }
    if (!isAlive()) return;
    session.done = true;
    if (play.typing === session) play.typing = null;
    if (cur.typing === session) cur.typing = null;
    playFinalizeEnteredNode(play, nodeKey, node, step, cur, lines);
  } finally {
    if (session.timer) {
      clearTimeout(session.timer);
      session.timer = null;
    }
    session.wake = null;
    if (play.typing === session) play.typing = null;
    if (cur.typing === session) cur.typing = null;
  }
}

function playFinalizeEnteredNode(play, nodeKey, node, step, cur, lines) {
  if (!play || state.play !== play || !play.open || play.finished) return;
  const computed = playComputeChoices(node, play.ctx);
  step.choices = computed.choices;
  const newly = playCheckAchievements(play.ctx, computed.isEnding);
  for (const ach of newly) {
    step.events.push({ type: 'achievement', id: ach.id, name: ach.name, auto: true });
  }
  step.achievements = play.ctx.achievements.slice();
  step.variables = { ...play.ctx.vars };
  step.items = { ...play.ctx.items };
  step.music = play.ctx.music;
  cur.choices = computed.choices;
  cur.autoChoice = computed.autoChoice;
  cur.manualChoices = computed.manualChoices;
  cur.isEnding = computed.isEnding;
  cur.reason = computed.reason;
  cur.pendingDirective = false;
  cur.typing = null;
  if (play.typing && play.typing.cur === cur) play.typing = null;
  playHandleEvents(step, step.events);
  if (computed.isEnding) {
    playFinish(computed.reason, '', { node: nodeKey, ending: true });
    playRender({ scroll: 'bottom' });
    return;
  }
  if (computed.autoChoice && !lines.length) {
    const chosen = { index: computed.autoChoice.index, text: '', to_id: computed.autoChoice.to_id, auto: true };
    step.chosen = chosen;
    play.choicePath.push({
      step: step.index,
      node: nodeKey,
      choice_index: chosen.index,
      text: '',
      to_id: chosen.to_id,
      auto: true,
    });
    play.autoChain += 1;
    if (play.autoChain > 100) {
      playFinish('loop_guard', '自动跳转节点过多（可能形成了死循环），游玩已中断。', { node: nodeKey, ending: false });
      playRender({ scroll: 'bottom' });
      return;
    }
    playEnterNode(computed.autoChoice.to_id);
    return;
  }
  play.autoChain = 0;
  playRender({ scroll: 'bottom' });
}

function playEnterNode(nodeId) {
  const play = state.play;
  if (!play || !play.open || play.finished) return;
  playCancelTyping(play);
  const nodeKey = String(nodeId ?? '').trim();
  const nodes = play.script?.plot?.nodes && typeof play.script.plot.nodes === 'object' ? play.script.plot.nodes : {};
  const node = nodes[nodeKey];
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    playFinish('missing_node', `目标节点「${nodeKey || '（空）'}」不存在，游玩中断。`, { node: nodeKey, ending: false });
    playRender({ scroll: 'bottom' });
    return;
  }
  const enteredAtMs = Date.now();
  const step = {
    index: play.steps.length,
    node: nodeKey,
    entered_at: new Date(enteredAtMs).toISOString(),
    elapsed_ms: Math.max(0, enteredAtMs - play.startedAtMs),
    text: [],
    random_text: null,
    directives: [],
    applied_effects: [],
    choices: [],
    chosen: null,
    variables: {},
    items: {},
    achievements: [],
    music: play.ctx.music,
    events: [],
  };

  play.ctx.randomText = null;
  step.applied_effects = playApplyEffects(node.effects, play.ctx);

  let randomText = null;
  const randoms = Array.isArray(node.random_texts) ? node.random_texts : [];
  const availableRandoms = randoms
    .map((rt, index) => ({ rt, index }))
    .filter(({ rt }) => rt && typeof rt === 'object' && Array.isArray(rt.text)
      && (!rt.condition || !String(rt.condition).trim() || playEvalCondition(rt.condition, play.ctx)));
  if (availableRandoms.length) {
    const weights = availableRandoms.map(({ rt }) => (
      typeof rt.weight === 'number'
        ? (Number.isFinite(rt.weight) && rt.weight > 0 ? rt.weight : 0)
        : 1
    ));
    const totalWeight = weights.reduce((sum, w) => sum + w, 0);
    let picked;
    if (totalWeight > 0) {
      let roll = Math.random() * totalWeight;
      picked = availableRandoms[availableRandoms.length - 1];
      for (let i = 0; i < availableRandoms.length; i++) {
        roll -= weights[i];
        if (roll < 0) { picked = availableRandoms[i]; break; }
      }
    } else {
      picked = availableRandoms[Math.floor(Math.random() * availableRandoms.length)];
    }
    randomText = { index: picked.index, condition: picked.rt.condition || '', text: picked.rt.text };
    step.random_text = { index: picked.index, condition: picked.rt.condition || '' };
    play.ctx.randomText = picked.index + 1;
  }

  const style = { fg: null, bg: null, align: null, stc: null, sts: null };
  const lines = [];
  const directives = [];
  const events = [];
  const parameterName = typeof node.parameter === 'string' ? node.parameter.trim() : '';
  const mainRes = playProcessText(node.text, play.ctx, { style, parameterName });
  lines.push(...mainRes.lines);
  directives.push(...mainRes.directives);
  events.push(...mainRes.events);
  let finalStyle = mainRes.style;
  if (randomText) {
    const rndRes = playProcessText(randomText.text, play.ctx, { style: mainRes.style, parameterName });
    const lineOffset = lines.length;
    for (const ev of rndRes.events) {
      if (ev && Number.isFinite(Number(ev.lineIndex))) ev.lineIndex = Number(ev.lineIndex) + lineOffset;
    }
    lines.push(...rndRes.lines);
    directives.push(...rndRes.directives);
    events.push(...rndRes.events);
    finalStyle = rndRes.style;
    step.random_text.lines = rndRes.lines.map(line => line.text);
  }

  step.text = lines.map(line => line.text);
  const docLines = lines.filter(line => line.doc).map(line => line.text);
  if (docLines.length) step.document_lines = docLines;
  step.directives = directives;
  step.events = events;
  step.variables = { ...play.ctx.vars };
  step.items = { ...play.ctx.items };
  step.music = play.ctx.music;

  play.visited.push(nodeKey);
  play.steps.push(step);
  const cur = {
    nodeId: nodeKey,
    node,
    step,
    lines,
    style: finalStyle,
    choices: [],
    autoChoice: null,
    manualChoices: [],
    isEnding: false,
    reason: '',
    pendingDirective: false,
    typing: null,
    revealed: lines.map(() => 0),
    pendingCodes: lines.map(() => ''),
  };
  play.current = cur;
  playEmitEvent('play/node', {
    play,
    nodeId: nodeKey,
    node,
    step,
    vars: { ...(play.ctx.vars || {}) },
  });
  playEmitVars(play, []);
  const directiveEvents = step.events.filter(ev => ev && ev.directive && playHasDirectiveHandler(ev.directive));
  if (!lines.length && !directiveEvents.length) {
    playFinalizeEnteredNode(play, nodeKey, node, step, cur, lines);
    return;
  }
  playRunNodeSequence(play, nodeKey, node, step, cur, lines, directiveEvents);
}

function playChoose(choice, step, forceAuto = false) {
  const play = state.play;
  if (!play || play.finished || !choice) return;
  if (!choice.to_id || !String(choice.to_id).trim()) {
    playNotify('这个选项没有目标节点', 'warn');
    return;
  }
  const auto = forceAuto || Boolean(choice.auto);
  const chosen = {
    index: choice.index,
    text: auto ? '' : (choice.text || ''),
    to_id: choice.to_id,
    auto,
  };
  if (step) step.chosen = chosen;
  play.choicePath.push({
    step: step ? step.index : Math.max(0, play.steps.length - 1),
    node: step ? step.node : '',
    choice_index: chosen.index,
    text: chosen.text,
    to_id: chosen.to_id,
    auto: chosen.auto,
  });
  play.autoChain = 0;
  playEnterNode(choice.to_id);
}

function playChooseAuto(choice, step) {
  if (!choice) return;
  playChoose(choice, step, true);
}

function playRefreshAfterItemUse() {
  const play = state.play;
  if (!play || play.finished || !play.current) return;
  const { node, step } = play.current;
  const computed = playComputeChoices(node, play.ctx);
  const newly = playCheckAchievements(play.ctx, computed.isEnding);
  for (const ach of newly) {
    step.events.push({ type: 'achievement', id: ach.id, name: ach.name, auto: true });
    playNotify(`解锁成就：${ach.name}`, 'ok');
  }
  step.choices = computed.choices;
  step.variables = { ...play.ctx.vars };
  step.items = { ...play.ctx.items };
  step.achievements = play.ctx.achievements.slice();
  step.music = play.ctx.music;
  playEmitVars(play, []);
  play.current.choices = computed.choices;
  play.current.autoChoice = computed.autoChoice;
  play.current.manualChoices = computed.manualChoices;
  play.current.isEnding = computed.isEnding;
  if (computed.isEnding) {
    if (play.current.typing && !play.current.typing.done) {
      playRender();
      return;
    }
    playFinish(computed.reason, '', { node: play.current.nodeId, ending: true });
    playRender({ scroll: 'bottom' });
    return;
  }
  playRender();
}

function playUseItem(id) {
  const play = state.play;
  if (!play || play.finished || !play.current) return;
  const def = playItemDef(play.ctx, id);
  if (!def || def.type !== '消耗品') return;
  if (Number(play.ctx.items[id] || 0) <= 0) return;
  const applied = playApplyEffects(def.effects, play.ctx);
  play.ctx.items[id] = Number(play.ctx.items[id] || 0) - 1;
  if (play.ctx.items[id] <= 0) delete play.ctx.items[id];
  play.itemUses.push({
    at_step: play.current.step.index,
    node: play.current.nodeId,
    item: id,
    name: def.name || id,
    applied_effects: applied,
  });
  playNotify(`使用了 ${def.name || id}`);
  playRefreshAfterItemUse();
}

function playShowDoc(id) {
  const play = state.play;
  if (!play) return;
  const def = playItemDef(play.ctx, id);
  if (!def || !Array.isArray(def.doc)) {
    playNotify('这个道具没有文档内容', 'warn');
    return;
  }
  const pairs = [];
  for (const line of def.doc) pairs.push(String(line ?? ''), '');
  const res = playProcessText(pairs, play.ctx, { ignoreActions: true });
  const body = el('div', { class: 'play-doc' });
  if (!res.lines.length) body.append(el('p', { class: 'play-side-empty' }, '文档内容为空。'));
  for (const line of res.lines) {
    const p = el('p', null, line.text);
    if (line.fg) p.style.color = line.fg;
    if (line.align) p.style.textAlign = line.align;
    body.append(p);
  }
  openModal({
    title: `文档 · ${def.name || id}`,
    body,
    buttons: [el('button', { class: 'btn primary', on: { click: closeModal } }, '关闭')],
  });
}

function playBuildEndingCard() {
  const play = state.play;
  const ending = play.ending || {};
  const releaseHost = playIsReleaseHost();
  const titles = {
    ending: '故事结束',
    no_available_choices: '故事结束',
    missing_node: releaseHost ? '剧情中断' : '游玩中断',
    loop_guard: releaseHost ? '剧情中断' : '游玩中断',
  };
  const messages = {
    ending: releaseHost ? '故事到此结束。' : '已到达结局节点。',
    no_available_choices: releaseHost ? '故事到此结束。' : '这个节点没有满足条件的可用选项，游玩到此结束。',
    missing_node: releaseHost ? '剧情暂时无法继续。' : `目标节点「${ending.node || '（空）'}」不存在，游玩中断。`,
    loop_guard: releaseHost ? '剧情暂时无法继续。' : '自动跳转节点过多，可能形成了死循环，游玩中断。',
  };
  let message = ending.message || messages[ending.reason] || '';
  if (releaseHost && (ending.reason === 'missing_node' || ending.reason === 'loop_guard')) {
    message = messages[ending.reason];
  }
  const card = el('div', { class: 'play-ending' });
  card.append(el('h3', null, titles[ending.reason] || '游玩结束'));
  card.append(el('p', null, message));
  if (!releaseHost && ending.node) card.append(el('p', { class: 'play-ending-node' }, `结局节点：${ending.node}`));
  const elapsed = Math.max(0, (play.finishedAtMs || Date.now()) - play.startedAtMs);
  const stats = [el('span', null, `用时 ${playFormatDuration(elapsed)}`)];
  if (!releaseHost) {
    stats.unshift(
      el('span', null, `步数 ${play.steps.length}`),
      el('span', null, `访问节点 ${new Set(play.visited).size}`),
    );
  }
  stats.push(el('span', null, `解锁成就 ${play.ctx.achievements.length}`));
  card.append(el('div', { class: 'play-ending-stats' }, ...stats));
  if (play.ctx.achievements.length) {
    const names = play.ctx.achievements.map(id => playAchievementDef(play.ctx, id)?.name || id);
    card.append(el('p', null, `已解锁：${names.join('、')}`));
  }
  const actions = el('div', { class: 'play-ending-actions' });
  if (!releaseHost) {
    const exportBtn = el('button', { class: 'btn primary', type: 'button' }, '导出游玩数据');
    exportBtn.addEventListener('click', playExportData);
    actions.append(exportBtn);
  }
  const restartBtn = el('button', { class: releaseHost ? 'btn primary' : 'btn', type: 'button' }, '重新开始');
  restartBtn.addEventListener('click', playRestart);
  const exitBtn = el('button', { class: 'btn', type: 'button' }, releaseHost ? '返回封面' : '退出游玩');
  exitBtn.addEventListener('click', playRequestExit);
  actions.append(restartBtn, exitBtn);
  card.append(actions);
  return card;
}

function playRender(opts = {}) {
  const play = state.play;
  if (!play) return;
  const overlay = $('#playOverlay');
  if (!overlay) return;
  overlay.classList.remove('hidden');
  const nameEl = $('#playScriptName');
  if (nameEl) nameEl.textContent = play.scriptMeta.name || '未命名脚本';
  playUpdateMeta();
  const stage = $('#playStage');
  const story = $('#playStory');
  const choicesHost = $('#playChoices');
  if (!stage || !story || !choicesHost) return;
  story.textContent = '';
  choicesHost.textContent = '';
  const cur = play.current;
  const typing = cur && cur.typing && !cur.typing.done ? cur.typing : null;
  const style = cur?.style || { fg: null, bg: null, align: null };
  const bg = style.bg || '#121216';
  stage.style.backgroundColor = bg;
  const defaultFg = playIsLightColor(bg) ? '#16161a' : '#f2f2f2';
  stage.style.color = defaultFg;
  stage.style.setProperty('--play-fg', defaultFg);
  if (cur && Array.isArray(cur.lines)) {
    const pinyinMode = playPinyinEnabled();
    for (let li = 0; li < cur.lines.length; li++) {
      const line = cur.lines[li];
      const tokens = playLineTokenList(line);
      let text = line.text;
      if (typing) {
        const revealed = Number(cur.revealed?.[li]) || 0;
        if (pinyinMode) {
          const count = Math.max(0, Math.min(tokens.length, revealed));
          const pending = String(cur.pendingCodes?.[li] || '');
          if (count <= 0 && !pending) continue;
          text = tokens.slice(0, count).join('') + pending;
        } else {
          const chars = Array.from(tokens.join(''));
          const count = Math.max(0, Math.min(chars.length, revealed));
          if (count <= 0) continue;
          text = chars.slice(0, count).join('');
        }
      }
      if (!text) continue;
      const p = el('p', { class: line.doc ? 'play-para play-para-doc' : 'play-para' }, text);
      p.dataset.playLine = String(li);
      p.style.color = line.fg || defaultFg;
      p.style.textAlign = line.align || 'left';
      story.append(p);
    }
  }
  if (typing) {
    /* 剧情正在逐字输出，选项等输出完成后再显示 */
  } else if (play.finished) {
    choicesHost.append(playBuildEndingCard());
  } else if (cur) {
    if (cur.pendingDirective) {
      choicesHost.append(el('div', { class: 'play-choice play-choice-pending' }, '指令执行中…'));
    } else if (cur.autoChoice) {
      const btn = el('button', { class: 'play-choice play-choice-auto', type: 'button' }, '继续 →');
      btn.addEventListener('click', () => playChooseAuto(cur.autoChoice, cur.step));
      choicesHost.append(btn);
    } else if (cur.manualChoices && cur.manualChoices.length) {
      cur.manualChoices.forEach((choice, index) => {
        const btn = el('button', { class: 'play-choice', type: 'button' },
          el('span', { class: 'play-choice-index' }, String(index + 1)),
          el('span', { class: 'play-choice-text' }, choice.text || '（空选项）'),
        );
        btn.addEventListener('click', () => playChoose(choice, cur.step));
        choicesHost.append(btn);
      });
    }
  }
  playRenderSide();
  if (opts.scroll === 'top') stage.scrollTop = 0;
  else if (opts.scroll === 'bottom') stage.scrollTop = stage.scrollHeight;
  if (document.activeElement !== stage) {
    try { stage.focus({ preventScroll: true }); } catch (_) { stage.focus(); }
  }
}

function playRenderSide() {
  const play = state.play;
  const host = $('#playSide');
  if (!play || !host) return;
  host.textContent = '';
  const makeSection = (title, count, build) => {
    const sec = el('section', { class: 'play-side-section' });
    const head = el('div', { class: 'play-side-title' });
    head.append(el('span', null, title));
    if (count !== null && count !== undefined) head.append(el('span', { class: 'play-side-count' }, String(count)));
    const body = el('div', { class: 'play-side-body' });
    build(body);
    sec.append(head, body);
    return sec;
  };

  const vars = Object.entries(play.ctx.vars).sort(([a], [b]) => a.localeCompare(b));
  host.append(makeSection('变量', vars.length, body => {
    if (!vars.length) {
      body.append(el('div', { class: 'play-side-empty' }, '还没有变量'));
      return;
    }
    for (const [key, value] of vars) {
      body.append(el('div', { class: 'play-kv' },
        el('span', { class: 'play-kv-key', title: key }, key),
        el('span', { class: 'play-kv-val' }, playFormatValue(value)),
      ));
    }
  }));

  if (playFeatureEnabled('items')) {
    const items = Object.entries(play.ctx.items).filter(([, count]) => Number(count) > 0);
    host.append(makeSection('道具', items.length, body => {
      if (!items.length) {
        body.append(el('div', { class: 'play-side-empty' }, '还没有道具'));
        return;
      }
      for (const [id, count] of items) {
        const def = playItemDef(play.ctx, id);
        const name = def ? (def.name || id) : id;
        const type = def ? (def.type || '') : '';
        const row = el('div', { class: 'play-item-row' });
        row.append(el('span', { class: 'play-item-name', title: `${name} [${id}]` }, name));
        if (type) row.append(el('span', { class: 'play-item-type' }, type));
        if (Number(count) > 1 || type === '消耗品') row.append(el('span', { class: 'play-item-count' }, `×${count}`));
        const actions = el('span', { class: 'play-item-actions' });
        if (!play.finished && def && type === '消耗品' && Array.isArray(def.effects) && def.effects.length) {
          const useBtn = el('button', { class: 'play-item-btn', type: 'button', title: `使用 ${name}` }, '使用');
          useBtn.addEventListener('click', () => playUseItem(id));
          actions.append(useBtn);
        }
        if (def && Array.isArray(def.doc) && def.doc.length) {
          const docBtn = el('button', { class: 'play-item-btn', type: 'button', title: `查看 ${name}` }, '查看');
          docBtn.addEventListener('click', () => playShowDoc(id));
          actions.append(docBtn);
        }
        if (actions.childNodes.length) row.append(actions);
        body.append(row);
      }
    }));
  }

  if (playFeatureEnabled('achievements')) {
    const achDefs = Array.isArray(play.ctx.script?.achievements?.achievements) ? play.ctx.script.achievements.achievements : [];
    const unlocked = play.ctx.achievements.slice();
    host.append(makeSection('成就', `${unlocked.length}/${achDefs.length}`, body => {
      if (!unlocked.length) {
        body.append(el('div', { class: 'play-side-empty' }, '尚未解锁成就'));
        return;
      }
      for (const id of unlocked) {
        const def = playAchievementDef(play.ctx, id);
        body.append(el('div', { class: 'play-item-row' },
          el('span', { class: 'play-item-name', title: def && def.desc ? def.desc : id }, def ? (def.name || id) : id),
        ));
      }
    }));
  }

  if (playFeatureEnabled('music')) {
    const track = play.ctx.music > 0 ? playTrackDef(play.ctx, play.ctx.music) : null;
    const musicText = play.ctx.music > 0
      ? (track ? (track.name || `曲目 ${play.ctx.music}`) : `曲目 ${play.ctx.music}（未定义）`)
      : '无音乐';
    host.append(makeSection('音乐', null, body => {
      body.append(el('div', { class: 'play-kv' },
        el('span', { class: 'play-kv-key' }, '当前'),
        el('span', { class: 'play-kv-val' }, musicText),
      ));
    }));
  }

  host.append(makeSection('路径', play.visited.length, body => {
    if (!play.visited.length) {
      body.append(el('div', { class: 'play-side-empty' }, '还没有走过任何节点'));
      return;
    }
    const path = el('div', { class: 'play-path' });
    play.visited.forEach((node, index) => {
      if (index) path.append(document.createTextNode(' → '));
      path.append(el('span', null, node));
    });
    body.append(path);
  }));

  if (play.notes.length) {
    host.append(makeSection('提示', play.notes.length, body => {
      for (const note of play.notes) {
        const cls = `play-note ${note.kind === 'warning' ? 'play-note-warn' : 'play-note-info'}`;
        body.append(el('div', {
          class: cls,
          title: note.node ? `节点 ${note.node}（第 ${note.step + 1} 步）` : '',
        }, note.message));
      }
    }));
  }

  host.append(el('div', { class: 'play-side-hint' }, '空格 / 回车：继续 · 数字键：选择选项 · Esc：退出游玩'));
}

function playBuildData() {
  const play = state.play;
  if (!play) return null;
  const ctx = play.ctx;
  const nowMs = play.finishedAtMs || Date.now();
  const itemDefs = Array.isArray(ctx.script?.items?.items) ? ctx.script.items.items : [];
  const achDefs = Array.isArray(ctx.script?.achievements?.achievements) ? ctx.script.achievements.achievements : [];
  const finalItems = Object.entries(ctx.items)
    .filter(([, count]) => Number(count) > 0)
    .map(([id, count]) => {
      const def = itemDefs.find(item => item && item.id === id);
      return {
        id,
        name: def ? (def.name || id) : id,
        type: def ? (def.type || '') : '',
        count: Number(count),
      };
    });
  const unlockedAchievements = ctx.achievements.map(id => {
    const def = achDefs.find(ach => ach && ach.id === id);
    return { id, name: def ? (def.name || id) : id, desc: def ? (def.desc || '') : '' };
  });
  const steps = play.steps.map(step => ({
    index: step.index,
    node: step.node,
    entered_at: step.entered_at,
    elapsed_ms: step.elapsed_ms,
    text: step.text.slice(),
    random_text: step.random_text,
    directives: step.directives.slice(),
    applied_effects: step.applied_effects,
    choices: step.choices.map(choice => ({
      index: choice.index,
      text: choice.text,
      to_id: choice.to_id,
      condition: choice.condition,
      available: choice.available,
      auto: choice.auto,
      chosen: Boolean(step.chosen
        && step.chosen.index === choice.index
        && Boolean(step.chosen.auto) === Boolean(choice.auto)),
    })),
    chosen: step.chosen,
    variables: step.variables,
    items: step.items,
    achievements: step.achievements.slice(),
    music: step.music,
    events: step.events,
  }));
  return {
    format: 'plot-editor-playdata',
    version: 1,
    exported_at: new Date().toISOString(),
    script: {
      id: play.scriptMeta.id || '',
      name: play.scriptMeta.name || '',
      path: play.scriptMeta.path || '',
      start_node: play.scriptMeta.originalStartNode || '',
      start_node_used: play.startNode,
      node_count: Object.keys(ctx.script?.plot?.nodes || {}).length,
    },
    play: {
      started_at: play.startedAt,
      finished_at: play.finishedAt,
      duration_ms: Math.max(0, nowMs - play.startedAtMs),
      finished: play.finished,
      ending: play.ending,
      start_node: play.startNode,
      steps,
      final_variables: { ...ctx.vars },
      final_items: finalItems,
      unlocked_achievements: unlockedAchievements,
      music: ctx.music,
      visited_nodes: play.visited.slice(),
      unique_visited_nodes: [...new Set(play.visited)],
      choice_path: play.choicePath.slice(),
      item_uses: play.itemUses.slice(),
      notes: play.notes.slice(),
    },
  };
}

function playExportData() {
  const play = state.play;
  if (!play) return;
  try {
    const data = playBuildData();
    const safeName = String(play.scriptMeta.name || 'playdata').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'playdata';
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
    const filename = `playdata-${safeName}-${stamp}.json`;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: filename });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    playNotify(`已导出 ${filename}`, 'ok');
  } catch (err) {
    playNotify(`导出游玩数据失败：${err.message}`, 'warn');
  }
}

function playBegin(script, meta, startId) {
  playStopMusic();
  const old = state.play;
  if (old && old.timer) clearInterval(old.timer);
  if (old) playCancelTyping(old);
  if (old && old.open) playEmitClosed(old, 'restart');
  const overlay = $('#playOverlay');
  if (!overlay) return;
  const musicDefault = playFeatureEnabled('music') && script.music && Number.isFinite(Number(script.music.default_track))
    ? Number(script.music.default_track) : 0;
  state.play = {
    open: true,
    script,
    scriptMeta: meta,
    startNode: startId,
    startedAtMs: Date.now(),
    startedAt: new Date().toISOString(),
    finishedAtMs: null,
    finishedAt: null,
    finished: false,
    ending: null,
    ctx: {
      vars: {},
      items: {},
      achievements: [],
      music: musicDefault,
      script,
      randomText: null,
    },
    steps: [],
    visited: [],
    choicePath: [],
    itemUses: [],
    notes: [],
    current: null,
    autoChain: 0,
    timer: null,
  };
  const nameEl = $('#playScriptName');
  if (nameEl) nameEl.textContent = meta.name || '未命名脚本';
  const story = $('#playStory');
  if (story) story.textContent = '';
  const choices = $('#playChoices');
  if (choices) choices.textContent = '';
  const side = $('#playSide');
  if (side) side.textContent = '';
  const toasts = $('#playToasts');
  if (toasts) toasts.textContent = '';
  overlay.classList.remove('hidden');
  document.body.classList.add('play-open');
  state.play.timer = setInterval(playUpdateMeta, 1000);
  playUpdateMeta();
  playEmitEvent('play/started', { play: state.play });
  playEmitEvent('play/open', { play: state.play });
  playEmitVars(state.play, []);
  playSyncMusic(state.play);
  playEnterNode(startId);
}

function playOpen() {
  if (!state.loaded) {
    toast('请先打开一个脚本', 'err');
    return;
  }
  const plot = state.data || {};
  const nodes = plot.nodes && typeof plot.nodes === 'object' ? plot.nodes : {};
  const ids = Object.keys(nodes);
  if (!ids.length) {
    toast('当前脚本还没有节点，无法游玩', 'err');
    return;
  }
  const rawStart = typeof plot.start_node === 'string' ? plot.start_node.trim() : '';
  let startId = rawStart;
  if (!startId) startId = ids[0];
  else if (!nodes[startId]) {
    toast(`起点节点「${startId}」不存在，请先在剧情树里设置起点`, 'err');
    return;
  }
  try { if (state.modalOpen) closeModal(); } catch (_) { /* ignore */ }
  try { if (typeof closeMenus === 'function') closeMenus(); } catch (_) { /* ignore */ }
  try { if (typeof closeFind === 'function') closeFind(); } catch (_) { /* ignore */ }
  try { if (typeof vsClosePopup === 'function') vsClosePopup(); } catch (_) { /* ignore */ }
  const script = {
    plot: playClone(state.data || { nodes: {}, start_node: '' }),
    items: playClone(state.itemsData || { items: [] }),
    music: playClone(state.musicData || { tracks: [] }),
    achievements: playClone(state.achData || { achievements: [] }),
  };
  const meta = {
    id: state.currentScriptId || '',
    name: state.scriptName || (state.path ? String(state.path).split(/[\\/]/).pop() : '未命名脚本'),
    path: state.path || '',
    startNode: startId,
    originalStartNode: rawStart,
  };
  playBegin(script, meta, startId);
}

function playRestart() {
  const play = state.play;
  if (!play) return;
  const doRestart = () => {
    const cur = state.play;
    if (!cur) return;
    try { if (state.modalOpen) closeModal(); } catch (_) { /* ignore */ }
    playBegin(cur.script, cur.scriptMeta, cur.startNode);
  };
  if (!play.finished && play.steps.length) {
    const releaseHost = playIsReleaseHost();
    const message = releaseHost
      ? '当前进度会被清空，确定重新开始吗？'
      : '当前游玩记录会被清空，确定重新开始吗？\n可以先点「导出游玩数据」保存记录。';
    askConfirm('重新开始', message, '重新开始', true)
      .then(ok => { if (ok) doRestart(); });
  } else {
    doRestart();
  }
}

function playClose() {
  const play = state.play;
  if (!play) {
    playStopMusic();
    return;
  }
  try { if (state.modalOpen) closeModal(); } catch (_) { /* ignore */ }
  playCancelTyping(play);
  playStopMusic();
  if (play.timer) clearInterval(play.timer);
  playEmitClosed(play, 'close');
  state.play = null;
  const overlay = $('#playOverlay');
  if (overlay) overlay.classList.add('hidden');
  const story = $('#playStory');
  if (story) story.textContent = '';
  const choices = $('#playChoices');
  if (choices) choices.textContent = '';
  const side = $('#playSide');
  if (side) side.textContent = '';
  const toasts = $('#playToasts');
  if (toasts) toasts.textContent = '';
  document.body.classList.remove('play-open');
}

function playRequestExit() {
  const play = state.play;
  if (!play) return;
  if (play.finished || !play.steps.length) {
    playClose();
    return;
  }
  const releaseHost = playIsReleaseHost();
  if (releaseHost) {
    askConfirm('返回封面', '当前进度会丢失，确定返回封面吗？', '返回封面', true)
      .then(ok => { if (ok) playClose(); });
    return;
  }
  askConfirm('退出游玩', '当前游玩还没有结束，退出后本次游玩记录将丢失。\n可以先点「导出游玩数据」保存记录。', '退出', true)
    .then(ok => { if (ok) playClose(); });
}

function playAdvanceKey() {
  const play = state.play;
  if (!play || play.finished || !play.current) return;
  const cur = play.current;
  if (cur.typing && !cur.typing.done) {
    playSkipTyping(play);
    return;
  }
  if (cur.autoChoice) {
    playChooseAuto(cur.autoChoice, cur.step);
    return;
  }
}

function playPickIndex(index) {
  const play = state.play;
  if (!play || play.finished || !play.current) return;
  const cur = play.current;
  if (cur.manualChoices && cur.manualChoices[index]) {
    playChoose(cur.manualChoices[index], cur.step);
  }
}

/* --------------------------------------------------------- events / init */

function playHandleKeydown(event) {
  const play = state.play;
  if (!play || !play.open) return;
  const overlay = $('#playOverlay');
  if (!overlay || overlay.classList.contains('hidden')) return;
  if (state.modalOpen) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
    }
    event.stopPropagation();
    return;
  }
  if (play.current && play.current.pendingDirective) {
    if (event.key !== 'Escape') event.preventDefault();
    event.stopPropagation();
    return;
  }
  const key = event.key;
  if (key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    playRequestExit();
    return;
  }
  if (event.ctrlKey || event.metaKey || event.altKey) {
    if ((event.ctrlKey || event.metaKey) && String(key).toLowerCase() === 's') event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (key === ' ' || key === 'Spacebar' || key === 'Enter') {
    const target = event.target;
    if (target && target.closest && target.closest('.play-choice, .play-ending .btn, .play-topbar .btn')) {
      event.stopPropagation();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    playAdvanceKey();
    return;
  }
  if (/^[1-9]$/.test(key)) {
    event.preventDefault();
    event.stopPropagation();
    playPickIndex(Number(key) - 1);
    return;
  }
  event.stopPropagation();
}

function playHandleKeyup(event) {
  const play = state.play;
  if (!play || !play.open) return;
  event.stopPropagation();
}

function playBindEvents() {
  const playBtn = $('#btnPlay');
  if (playBtn) playBtn.addEventListener('click', playOpen);
  const exportBtn = $('#btnPlayExport');
  if (exportBtn) exportBtn.addEventListener('click', playExportData);
  const restartBtn = $('#btnPlayRestart');
  if (restartBtn) restartBtn.addEventListener('click', playRestart);
  const exitBtn = $('#btnPlayExit');
  if (exitBtn) exitBtn.addEventListener('click', playRequestExit);
  window.addEventListener('keydown', playHandleKeydown, true);
  window.addEventListener('keyup', playHandleKeyup, true);
}

if (!window.__PLOT_RELEASE_HOST__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', playBindEvents);
  } else {
    playBindEvents();
  }
}
