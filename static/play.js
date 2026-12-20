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
    const held = Number(ctx.items[id] || 0) > 0;
    return item[1] ? !held : held;
  }
  const cmp = text.match(/^([^\s=!<>]+)\s*(==|!=|>=|<=|>|<)\s*([\s\S]+)$/);
  if (!cmp) {
    const negate = text.startsWith('!');
    const key = text.replace(/^!\s*/, '').trim();
    const value = Object.prototype.hasOwnProperty.call(ctx.vars, key) ? ctx.vars[key] : false;
    const truthy = typeof value === 'boolean' ? value : typeof value === 'number' ? value !== 0 : Boolean(value);
    return negate ? !truthy : truthy;
  }
  const [, key, op, rightRaw] = cmp;
  const right = playParseLiteral(rightRaw);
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
    if (op === 'get') {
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
  return applied;
}

function playCheckAchievements(ctx, isEnding) {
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
    let lineText = '';
    let lineDoc = docMode;
    const flushLine = () => {
      if (!lineText.trim()) {
        lineText = '';
        lineDoc = docMode;
        return;
      }
      const entry = { text: lineText, fg: style.fg, bg: style.bg, align: style.align };
      if (lineDoc) entry.doc = true;
      lines.push(entry);
      lineText = '';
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
          lines.length = 0;
          events.push({ type: 'clear_screen' });
        } else if (name === 'get') {
          const id = args[1] || '';
          if (!id) {
            events.push({ type: 'get_item', id: '', missing: true });
          } else {
            const def = playGrantItem(ctx, id);
            events.push({ type: 'get_item', id, name: def ? (def.name || id) : id, missing: !def });
          }
        } else if (name === 'ach') {
          const id = args[1] || '';
          const def = id ? playAchievementDef(ctx, id) : null;
          if (id && !ctx.achievements.includes(id)) {
            ctx.achievements.push(id);
            events.push({ type: 'achievement', id, name: def ? (def.name || id) : id, missing: !def, auto: false });
          } else if (!def) {
            events.push({ type: 'achievement', id, name: id || '（空）', missing: true, auto: false });
          }
        } else if (name === 'msc') {
          const n = Number(args[1]);
          if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) {
            events.push({ type: 'music', id: null, raw: full, missing: true });
          } else {
            ctx.music = n;
            const track = n > 0 ? playTrackDef(ctx, n) : null;
            events.push({
              type: 'music',
              id: n,
              name: n > 0 ? (track ? (track.name || String(n)) : String(n)) : '无音乐',
              missing: n > 0 && !track,
              raw: full,
            });
          }
        } else if (name === 'sgm') {
          events.push({ type: 'minigame', raw: full, args: args.slice(1) });
        } else if (name === 'fbk') {
          events.push({ type: 'rewind', raw: full });
        } else if (name === 'doc') {
          flushLine();
          const mode = (args[1] || '').toLowerCase();
          if (mode === 'b' || mode === 'begin') docMode = true;
          else if (mode === 'e' || mode === 'end') docMode = false;
          lineDoc = docMode;
          events.push({ type: 'doc', raw: full, mode: mode || '' });
        } else if (name === 'clk') {
          events.push({ type: 'clock', raw: full, arg: args[1] || '' });
        } else if (!KNOWN_DIRECTIVES.has(name)) {
          events.push({ type: 'unknown_directive', raw: full });
        }
        continue;
      }
      if (part.type !== 'text') continue;
      const tokens = textTokensInPart(part.raw);
      if (!tokens.length) continue;
      const text = tokens.map(token => {
        if (parameterName && token === 'parameter') {
          const value = ctx.vars[parameterName];
          return value === undefined || value === null ? '' : String(value);
        }
        return token;
      }).join('');
      if (!text.trim()) continue;
      if (lineText && docMode !== lineDoc) flushLine();
      lineDoc = docMode;
      lineText += text;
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
    if (!ev) continue;
    if (ev.type === 'get_item') {
      if (ev.missing) playAddNote(step, 'warning', `道具编号「${ev.id || '（空）'}」在 items.json 中不存在，仍已记入持有。`);
      playNotify(`获得道具：${ev.name || ev.id}`, ev.missing ? 'warn' : 'ok');
    } else if (ev.type === 'achievement') {
      if (ev.missing) playAddNote(step, 'warning', `成就编号「${ev.id || '（空）'}」在 achievements.json 中不存在。`);
      playNotify(`解锁成就：${ev.name || ev.id}`, ev.missing ? 'warn' : 'ok');
    } else if (ev.type === 'music') {
      if (ev.missing) playAddNote(step, 'warning', `音乐曲号 ${ev.id} 在 music.json 中不存在（指令 ${ev.raw || '#(msc,…)'}）。`);
    } else if (ev.type === 'minigame') {
      playAddNote(step, 'warning', `小游戏指令 ${ev.raw || '#(sgm,…)'} 在网页游玩中暂不支持，已跳过。`);
      playNotify('小游戏指令已跳过（网页游玩暂不支持）', 'warn');
    } else if (ev.type === 'rewind') {
      playAddNote(step, 'info', `回溯指令 ${ev.raw || '#(fbk)'} 在网页游玩中不重放历史段落。`);
    } else if (ev.type === 'doc') {
      if (!['b', 'begin', 'e', 'end', ''].includes(String(ev.mode || '').toLowerCase())) {
        playAddNote(step, 'warning', `文档指令 ${ev.raw || '#(doc,…)'} 的参数无法识别。`);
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
}

function playEnterNode(nodeId) {
  const play = state.play;
  if (!play || !play.open || play.finished) return;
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

  step.applied_effects = playApplyEffects(node.effects, play.ctx);

  let randomText = null;
  const randoms = Array.isArray(node.random_texts) ? node.random_texts : [];
  const availableRandoms = randoms
    .map((rt, index) => ({ rt, index }))
    .filter(({ rt }) => rt && typeof rt === 'object' && Array.isArray(rt.text)
      && (!rt.condition || !String(rt.condition).trim() || playEvalCondition(rt.condition, play.ctx)));
  if (availableRandoms.length) {
    const picked = availableRandoms[Math.floor(Math.random() * availableRandoms.length)];
    randomText = { index: picked.index, condition: picked.rt.condition || '', text: picked.rt.text };
    step.random_text = { index: picked.index, condition: picked.rt.condition || '' };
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

  const computed = playComputeChoices(node, play.ctx);
  step.choices = computed.choices;
  const newly = playCheckAchievements(play.ctx, computed.isEnding);
  for (const ach of newly) {
    step.events.push({ type: 'achievement', id: ach.id, name: ach.name, auto: true });
  }
  step.achievements = play.ctx.achievements.slice();

  play.visited.push(nodeKey);
  play.steps.push(step);
  play.current = {
    nodeId: nodeKey,
    node,
    step,
    lines,
    style: finalStyle,
    choices: computed.choices,
    autoChoice: computed.autoChoice,
    manualChoices: computed.manualChoices,
    isEnding: computed.isEnding,
    reason: computed.reason,
  };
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
  playRender({ scroll: 'top' });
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
  play.current.choices = computed.choices;
  play.current.autoChoice = computed.autoChoice;
  play.current.manualChoices = computed.manualChoices;
  play.current.isEnding = computed.isEnding;
  if (computed.isEnding) {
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
  const titles = {
    ending: '故事结束',
    no_available_choices: '故事结束',
    missing_node: '游玩中断',
    loop_guard: '游玩中断',
  };
  const messages = {
    ending: '已到达结局节点。',
    no_available_choices: '这个节点没有满足条件的可用选项，游玩到此结束。',
    missing_node: `目标节点「${ending.node || '（空）'}」不存在，游玩中断。`,
    loop_guard: '自动跳转节点过多，可能形成了死循环，游玩中断。',
  };
  const card = el('div', { class: 'play-ending' });
  card.append(el('h3', null, titles[ending.reason] || '游玩结束'));
  card.append(el('p', null, ending.message || messages[ending.reason] || ''));
  if (ending.node) card.append(el('p', { class: 'play-ending-node' }, `结局节点：${ending.node}`));
  const elapsed = Math.max(0, (play.finishedAtMs || Date.now()) - play.startedAtMs);
  card.append(el('div', { class: 'play-ending-stats' },
    el('span', null, `步数 ${play.steps.length}`),
    el('span', null, `访问节点 ${new Set(play.visited).size}`),
    el('span', null, `用时 ${playFormatDuration(elapsed)}`),
    el('span', null, `解锁成就 ${play.ctx.achievements.length}`),
  ));
  if (play.ctx.achievements.length) {
    const names = play.ctx.achievements.map(id => playAchievementDef(play.ctx, id)?.name || id);
    card.append(el('p', null, `已解锁：${names.join('、')}`));
  }
  const actions = el('div', { class: 'play-ending-actions' });
  const exportBtn = el('button', { class: 'btn primary', type: 'button' }, '导出游玩数据');
  exportBtn.addEventListener('click', playExportData);
  const restartBtn = el('button', { class: 'btn', type: 'button' }, '重新开始');
  restartBtn.addEventListener('click', playRestart);
  const exitBtn = el('button', { class: 'btn', type: 'button' }, '退出游玩');
  exitBtn.addEventListener('click', playRequestExit);
  actions.append(exportBtn, restartBtn, exitBtn);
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
  const style = cur?.style || { fg: null, bg: null, align: null };
  const bg = style.bg || '#121216';
  stage.style.backgroundColor = bg;
  const defaultFg = playIsLightColor(bg) ? '#16161a' : '#f2f2f2';
  stage.style.color = defaultFg;
  stage.style.setProperty('--play-fg', defaultFg);
  if (cur && Array.isArray(cur.lines)) {
    for (const line of cur.lines) {
      const p = el('p', { class: line.doc ? 'play-para play-para-doc' : 'play-para' }, line.text);
      p.style.color = line.fg || defaultFg;
      p.style.textAlign = line.align || 'left';
      story.append(p);
    }
  }
  if (play.finished) {
    choicesHost.append(playBuildEndingCard());
  } else if (cur) {
    if (cur.autoChoice) {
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
  const old = state.play;
  if (old && old.timer) clearInterval(old.timer);
  const overlay = $('#playOverlay');
  if (!overlay) return;
  const musicDefault = script.music && Number.isFinite(Number(script.music.default_track))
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
    askConfirm('重新开始', '当前游玩记录会被清空，确定重新开始吗？\n可以先点「导出游玩数据」保存记录。', '重新开始', true)
      .then(ok => { if (ok) doRestart(); });
  } else {
    doRestart();
  }
}

function playClose() {
  const play = state.play;
  if (!play) return;
  try { if (state.modalOpen) closeModal(); } catch (_) { /* ignore */ }
  if (play.timer) clearInterval(play.timer);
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
  askConfirm('退出游玩', '当前游玩还没有结束，退出后本次游玩记录将丢失。\n可以先点「导出游玩数据」保存记录。', '退出', true)
    .then(ok => { if (ok) playClose(); });
}

function playAdvanceKey() {
  const play = state.play;
  if (!play || play.finished || !play.current) return;
  const cur = play.current;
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

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', playBindEvents);
} else {
  playBindEvents();
}
