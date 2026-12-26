'use strict';

/* =========================================================================
 * PlotEditor · 剧情编辑器前端
 * ========================================================================= */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const CARD_W = 248;
const SVG_OFFSET = 5000;
const NS = 'http://www.w3.org/2000/svg';

const SCRIPT_BASE_URL = (() => {
  try {
    if (document.currentScript && document.currentScript.src) return new URL('./', document.currentScript.src);
  } catch (e) { /* ignore */ }
  return new URL('static/', location.href);
})();
const STATIC_PLOT_KEY = 'plotEditorStaticPlot';
const STATIC_ITEMS_KEY = 'plotEditorStaticItems';
const STATIC_MUSIC_KEY = 'plotEditorStaticMusic';
const STATIC_ACH_KEY = 'plotEditorStaticAchievements';
const STATIC_WORKSPACE_KEY = 'plotEditorStaticWorkspace';
const SCRIPTS_KEY = 'plotEditorScripts';
const SCRIPT_TRASH_KEY = 'plotEditorScriptsTrash';
const OPEN_SCRIPTS_KEY = 'plotEditorOpenScripts';
const PYODIDE_VERSION = '0.27.7';
const PYODIDE_CDN = `https://cdn.jsdelivr.net/pyodide/v${PYODIDE_VERSION}/full/`;
const PYODIDE_WHEELS = [
  'vendor/pypinyin-0.53.0-py2.py3-none-any.whl',
  'vendor/jieba-0.42.1-py3-none-any.whl',
];

const KNOWN_DIRECTIVES = new Set([
  'fcl', 'bcl', 'stc', 'sts', 'stl', 'cls', 'sgm', 'doc', 'get', 'msc', 'ach', 'par',
]);
// #(par,变量名)：变量占位函数（留一个占位块在正文里，打印前整块换成变量当前值）
function parDirectiveVarName(raw) {
  const m = String(raw == null ? '' : raw).match(/^[#@]\(\s*par\s*,([^)]*)\)$/);
  return m ? m[1].trim() : null;
}
function isParDirectiveRaw(raw) {
  return parDirectiveVarName(raw) !== null;
}
function collectParDirectiveVars(texts) {
  const out = [];
  const list = Array.isArray(texts) ? texts : [texts];
  for (const raw of list) {
    const re = /[#@]\(\s*par\s*,[^)]*\)/g;
    let m;
    while ((m = re.exec(String(raw == null ? '' : raw)))) {
      const name = parDirectiveVarName(m[0]);
      if (name && !out.includes(name)) out.push(name);
    }
  }
  return out;
}
function nodeTextSnippets(node) {
  const out = [];
  if (Array.isArray(node.text)) out.push(...node.text.map(String));
  if (Array.isArray(node.random_texts)) {
    for (const rt of node.random_texts) if (rt && Array.isArray(rt.text)) out.push(...rt.text.map(String));
  }
  return out;
}
// 剧情函数（剥走的那种）匹配；#(par,变量) 是正文占位块，不算在内
function directiveRawMatches(text) {
  return [...String(text == null ? '' : text).matchAll(/([#@])\(([^)]*)\)/g)];
}
function directiveChipList(editor) {
  if (!editor) return [];
  return [...editor.querySelectorAll('.dir-chip')].filter(node => !node.dataset.paramToken || node.dataset.paramDirective === '1');
}
const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
function isValidVarName(name) {
  return VAR_NAME_RE.test(String(name == null ? '' : name).trim());
}
const BUILTIN_VARS = {
  random_text: { type: 'int', desc: '当前这一节抽中的随机正文序号（从 1 开始，对应检查器里的「随机正文 1 / 2 / …」）；只在选项的 condition 里有效，这一节没抽随机正文时条件不成立' },
};
function isKnownDirective(name) {
  const n = String(name == null ? '' : name).trim();
  if (!n) return false;
  if (KNOWN_DIRECTIVES.has(n)) return true;
  try {
    const play = window.PlotKernel && typeof window.PlotKernel.getService === 'function'
      ? window.PlotKernel.getService('play')
      : null;
    return Boolean(play && typeof play.hasDirectiveHandler === 'function' && play.hasDirectiveHandler(n));
  } catch (e) {
    return false;
  }
}
function getDynamicVarNames() {
  try {
    const editor = window.PlotKernel && typeof window.PlotKernel.getService === 'function'
      ? window.PlotKernel.getService('editor')
      : null;
    const list = editor && typeof editor.getDynamicVars === 'function' ? editor.getDynamicVars() : [];
    return new Set(Array.isArray(list) ? list.map(String) : []);
  } catch (e) {
    return new Set();
  }
}
const ITEM_TYPES = ['物品', '文档', '卡牌盒', '消耗品'];
const PANEL_FEATURE = { items: 'items', music: 'music', achievements: 'achievements' };

const state = {
  data: { nodes: {}, start_node: '' },
  itemsData: { items: [] },
  musicData: { tracks: [] },
  achData: { achievements: [] },
  itemsDirty: false,
  musicDirty: false,
  achDirty: false,
  selectedItemIndex: -1,
  selectedMusicIndex: -1,
  selectedAchIndex: -1,
  path: '',
  absPath: '',
  savedAt: '',
  loaded: false,
  staticMode: false,
  scriptMode: false,
  scriptName: '',
  currentScriptId: null,
  scripts: [],
  openScripts: [],
  tabSnapshots: new Map(),
  dirty: false,
  layout: {},
  varMeta: {},
  selectedId: null,
  selectedIds: new Set(),
  nodeFilter: { text: '', type: 'all', issue: 'all' },
  view: { x: 60, y: 40, k: 0.9 },
  cardEls: new Map(),
  cardRects: new Map(),
  portOffsets: new Map(),
  edgeEls: new Map(),
  reachable: null,
  collapsedNodes: new Set(),
  visibleIds: new Set(),
  hiddenIds: new Set(),
  issues: [],
  nodeIssues: new Map(),
  activeIssue: null,
  issueFilter: 'all',
  textView: 'sentence',
  randomTextView: 'sentence',
  splitMode: 'sentence',
  splitMaxLen: 40,
  wholeDrafts: {},
  activeTab: 'tree',
  activePanel: 'tree',
  tabDragGuard: false,
  spaceDown: false,
  connect: null,
  drag: null,
  pan: null,
  collapsedSections: new Set(['random', 'links']),
  inspDirActive: null,
  inspNodeId: null,
  inspectorScrollLock: false,
  history: [],
  historyIndex: -1,
  historyMergeKey: '',
  historyTime: 0,
  historySeq: 0,
  savedHistoryIndex: -1,
  savedPlotJson: '',
  savedItemsJson: '',
  savedMusicJson: '',
  savedAchJson: '',
  dock: null,
  panelZoom: {},
  features: { items: true, music: true, achievements: true, minigames: true, pinyin: false },
  rowOpen: new Set(),
  randomOpen: new Set(),
  searchHits: new Set(),
  segmentEdit: null,
  varsSelected: null,
  preview: { timer: null },
  play: null,
  modalOnClose: null,
  modalOpen: false,
  workspaceTimer: null,
  treeTimer: null,
  validateTimer: null,
};

const wholeDraftMeta = new Map();
let nodeClipboard = null;
let treeCtxMenu = null;
let treePanMoved = false;

function featureEnabled(name) {
  return !state.features || state.features[name] !== false;
}

function panelAvailable(id) {
  const feature = PANEL_FEATURE[id];
  return !feature || featureEnabled(feature);
}

/* ------------------------------------------------------------------ utils */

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

function opts(values, selected, placeholder) {
  const select = document.createElement('select');
  if (placeholder !== undefined) {
    select.append(el('option', { value: '' }, placeholder));
  }
  for (const v of values) {
    const value = typeof v === 'object' ? v.value : v;
    const label = typeof v === 'object' ? v.label : v;
    const o = el('option', { value }, label);
    if (value === selected) o.selected = true;
    select.append(o);
  }
  if (selected !== undefined && selected !== null && !values.some(v => (typeof v === 'object' ? v.value : v) === selected) && placeholder === undefined) {
    // 保留数据里不在列表中的旧值，避免静默改掉
    const o = el('option', { value: selected }, String(selected));
    o.selected = true;
    select.append(o);
  }
  return select;
}

function cssEscape(value) {
  const text = String(value || '');
  if (window.CSS && typeof CSS.escape === 'function') return CSS.escape(text);
  return text.replace(/[^A-Za-z0-9_-]/g, ch => `\\${ch}`);
}

function selectorForElement(node) {
  if (!node || node.nodeType !== 1) return '';
  if (node.id) return `#${cssEscape(node.id)}`;
  const parts = [];
  let cur = node;
  while (cur && cur.nodeType === 1 && cur !== document.body) {
    if (cur.id) {
      parts.unshift(`#${cssEscape(cur.id)}`);
      break;
    }
    let part = cur.tagName.toLowerCase();
    if (cur.classList && cur.classList.length) {
      part += '.' + Array.from(cur.classList).map(cssEscape).join('.');
    }
    const parent = cur.parentElement;
    if (parent) {
      let index = 1;
      let sibling = cur;
      while ((sibling = sibling.previousElementSibling)) {
        if (sibling.tagName === cur.tagName) index++;
      }
      part += `:nth-of-type(${index})`;
    }
    parts.unshift(part);
    cur = parent;
  }
  return parts.join(' > ');
}

let lastRichSelection = null;
let richSelectionTrackerBound = false;

function ensureRichSelectionTracker() {
  if (richSelectionTrackerBound) return;
  richSelectionTrackerBound = true;
  document.addEventListener('selectionchange', () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    const range = sel.getRangeAt(0);
    const startNode = range.startContainer;
    const startEl = startNode.nodeType === 1 ? startNode : startNode.parentElement;
    const editor = startEl && startEl.closest ? startEl.closest('.rich-editor') : null;
    if (!editor || !editor.contains(range.endContainer)) return;
    lastRichSelection = { editor, range: range.cloneRange() };
  });
}

function getRichSelectionOffsets(editor) {
  if (!editor) return null;
  ensureRichSelectionTracker();
  const ranges = [];
  const sel = window.getSelection();
  if (sel && sel.rangeCount) {
    const current = sel.getRangeAt(0);
    if (editor.contains(current.startContainer) && editor.contains(current.endContainer)) {
      ranges.push(current);
    }
  }
  if (!ranges.length && lastRichSelection && lastRichSelection.editor === editor && editor.isConnected) {
    const saved = lastRichSelection.range;
    if (editor.contains(saved.startContainer) && editor.contains(saved.endContainer)) ranges.push(saved);
  }
  if (!ranges.length) return null;
  const range = ranges[0];
  const beforeStart = document.createRange();
  beforeStart.selectNodeContents(editor);
  beforeStart.setEnd(range.startContainer, range.startOffset);
  const beforeEnd = document.createRange();
  beforeEnd.selectNodeContents(editor);
  beforeEnd.setEnd(range.endContainer, range.endOffset);
  const start = serializeRichFragment(beforeStart.cloneContents()).length;
  const end = serializeRichFragment(beforeEnd.cloneContents()).length;
  return { start: Math.min(start, end), end: Math.max(start, end) };
}

function captureEditorFocus() {
  const active = document.activeElement;
  if (!active || active === document.body) return null;
  if (!active.matches || !active.matches('input, textarea, select, [contenteditable="true"], .vs-select-trigger')) return null;
  if (active.closest && active.closest('.modal-backdrop')) return null;
  const selector = selectorForElement(active);
  if (!selector) return null;
  let start = null;
  let end = null;
  let direction = 'none';
  let richStart = null;
  let richEnd = null;
  try {
    if (typeof active.selectionStart === 'number') {
      start = active.selectionStart;
      end = active.selectionEnd;
      direction = active.selectionDirection || 'none';
    } else if (active.isContentEditable && active.classList.contains('rich-editor')) {
      const offsets = getRichSelectionOffsets(active);
      if (offsets) {
        richStart = offsets.start;
        richEnd = offsets.end;
      }
    }
  } catch (e) { /* ignore non-text controls */ }
  const scrollSelectors = {
    inspContent: '#inspContent',
    inspDir: '#inspDir',
    itemMain: '#itemMain',
    itemList: '#itemList',
    musicMain: '#musicMain',
    musicList: '#musicList',
    varsMain: '#varsMain',
    varsList: '#varsList',
    issuesWrap: '.issues-wrap',
  };
  const scrolls = {};
  for (const [key, sel] of Object.entries(scrollSelectors)) {
    const node = document.querySelector(sel);
    if (node) scrolls[sel] = { top: node.scrollTop, left: node.scrollLeft };
  }
  return { selector, start, end, direction, richStart, richEnd, activeScrollTop: active.scrollTop || 0, scrolls };
}

function restoreEditorFocus(desc) {
  if (!desc) return;
  const applyScrolls = () => {
    for (const [sel, pos] of Object.entries(desc.scrolls || {})) {
      const node = document.querySelector(sel);
      if (node) {
        node.scrollTop = pos.top;
        node.scrollLeft = pos.left;
      }
    }
  };
  const fitFocus = () => {
    const target = document.querySelector(desc.selector);
    if (!target) return false;
    try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
    if (desc.start !== null && typeof target.setSelectionRange === 'function') {
      const len = typeof target.value === 'string' ? target.value.length : 0;
      try {
        target.setSelectionRange(Math.min(desc.start, len), Math.min(desc.end ?? desc.start, len), desc.direction || 'none');
      } catch (e) { /* ignore */ }
    } else if (desc.richStart !== null && target.classList && target.classList.contains('rich-editor')) {
      setRichSelectionByRawOffsets(target, desc.richStart, desc.richEnd ?? desc.richStart);
    }
    if (desc.activeScrollTop) target.scrollTop = desc.activeScrollTop;
    return true;
  };
  if (!fitFocus()) requestAnimationFrame(fitFocus);
  applyScrolls();
  requestAnimationFrame(applyScrolls);
}

function debounce(fn, ms) {
  let timer = 0;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

const cssVarCache = new Map();
function cssVar(name, fallback = '') {
  let v = cssVarCache.get(name);
  if (v === undefined) {
    v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    cssVarCache.set(name, v);
  }
  return v || fallback;
}

function clearCssVarCache() {
  cssVarCache.clear();
}

function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
function deepClone(v) { return JSON.parse(JSON.stringify(v)); }
function collapsedSectionsSet() { return state.collapsedSections; }
function isSectionCollapsed(key) { return collapsedSectionsSet().has(key); }
function inspectorSectionKeys() {
  return ['basic', 'text', 'random', 'choices', 'effects', 'links'];
}
function focusInspectorSection(key) {
  const keys = inspectorSectionKeys();
  if (!keys.includes(key)) return false;
  const collapsed = collapsedSectionsSet();
  keys.forEach(section => {
    if (section === key) collapsed.delete(section);
    else collapsed.add(section);
  });
  state.inspDirActive = key;
  return true;
}

function nodeIds() { return Object.keys(state.data.nodes || {}); }
function getNode(id) { return state.data.nodes ? state.data.nodes[id] : undefined; }
function ensureNode(id) {
  const nodes = state.data.nodes;
  if (!nodes[id] || typeof nodes[id] !== 'object') nodes[id] = {};
  return nodes[id];
}

function snapshotHistory(label) {
  return {
    dataJson: JSON.stringify(state.data),
    layoutJson: JSON.stringify(state.layout),
    itemsJson: JSON.stringify(state.itemsData),
    musicJson: JSON.stringify(state.musicData),
    achJson: JSON.stringify(state.achData),
    varMetaJson: JSON.stringify(state.varMeta),
    wholeDraftsJson: JSON.stringify(state.wholeDrafts),
    wholeDraftMetaJson: JSON.stringify([...wholeDraftMeta.entries()]),
    selectedId: state.selectedId,
    selectedIds: [...state.selectedIds],
    selectedItemIndex: state.selectedItemIndex,
    selectedMusicIndex: state.selectedMusicIndex,
    selectedAchIndex: state.selectedAchIndex,
    varsSelected: state.varsSelected,
    label: label || '编辑',
  };
}

function resetHistory(label = '加载') {
  state.history = [snapshotHistory(label)];
  state.historyIndex = 0;
  state.savedHistoryIndex = 0;
  state.historyMergeKey = '';
  state.historyTime = 0;
  updateHistoryButtons();
}

function recordHistory(label, opts = {}) {
  if (!state.loaded) return;
  const active = document.activeElement;
  const tag = (active && active.tagName || '').toLowerCase();
  const fieldish = tag === 'input' || tag === 'textarea' || tag === 'select' || (active && active.isContentEditable);
  const fieldKey = fieldish
    ? (active.getAttribute('data-history-key') || selectorForElement(active) || active.id || active.className || '')
    : '';
  if (active && typeof active.value === 'string' && (tag === 'input' || tag === 'textarea')) {
    active.dataset.historyBase = active.value;
  }
  const mergeKey = opts.mergeKey !== undefined
    ? opts.mergeKey
    : (opts.forceNew ? '' : (fieldish ? `field:${state.selectedId || ''}:${fieldKey}` : ''));
  const now = Date.now();
  const snap = snapshotHistory(label);
  const last = state.history[state.historyIndex];
  if (last
    && last.dataJson === snap.dataJson
    && last.layoutJson === snap.layoutJson
    && last.itemsJson === snap.itemsJson
    && last.musicJson === snap.musicJson
    && last.achJson === snap.achJson
    && last.varMetaJson === snap.varMetaJson
    && last.wholeDraftsJson === snap.wholeDraftsJson
    && last.wholeDraftMetaJson === snap.wholeDraftMetaJson) return;
  const canMerge = !opts.forceNew && mergeKey && mergeKey === state.historyMergeKey
    && state.historyIndex === state.history.length - 1
    && now - state.historyTime < (opts.mergeWindow || 700);
  if (canMerge) {
    snap.label = label || last.label;
    state.history[state.historyIndex] = snap;
    state.historyTime = now;
  } else {
    if (state.historyIndex < state.history.length - 1) {
      state.history = state.history.slice(0, state.historyIndex + 1);
    }
    state.history.push(snap);
    if (state.history.length > 80) {
      state.history.shift();
      if (state.savedHistoryIndex > 0) state.savedHistoryIndex--;
      else state.savedHistoryIndex = -1;
    }
    state.historyIndex = state.history.length - 1;
    state.historyMergeKey = mergeKey;
    state.historyTime = now;
  }
  updateHistoryButtons();
}

function updateHistoryButtons() {
  const undoBtn = $('#btnUndo');
  const redoBtn = $('#btnRedo');
  const canUndo = state.historyIndex > 0;
  const canRedo = state.historyIndex >= 0 && state.historyIndex < state.history.length - 1;
  if (undoBtn) {
    undoBtn.disabled = !canUndo;
    const label = canUndo ? (state.history[state.historyIndex] || {}).label || '编辑' : '';
    undoBtn.title = canUndo ? `撤回：${label} (Ctrl+Z)` : '撤回 (Ctrl+Z)';
    undoBtn.setAttribute('aria-label', canUndo ? `撤回：${label}` : '撤回');
  }
  if (redoBtn) {
    redoBtn.disabled = !canRedo;
    const label = canRedo ? (state.history[state.historyIndex + 1] || {}).label || '编辑' : '';
    redoBtn.title = canRedo ? `回退：${label} (Ctrl+Y)` : '回退 (Ctrl+Y)';
    redoBtn.setAttribute('aria-label', canRedo ? `回退：${label}` : '回退');
  }
}

function applyHistorySnapshot(snap, focusDesc = null) {
  const prevSelected = state.selectedId;
  state.data = JSON.parse(snap.dataJson);
  state.layout = JSON.parse(snap.layoutJson);
  state.itemsData = JSON.parse(snap.itemsJson || '{"items":[]}');
  state.musicData = JSON.parse(snap.musicJson || '{"tracks":[]}');
  state.achData = JSON.parse(snap.achJson || '{"achievements":[]}');
  state.varMeta = JSON.parse(snap.varMetaJson || '{}');
  state.wholeDrafts = JSON.parse(snap.wholeDraftsJson || '{}');
  wholeDraftMeta.clear();
  try {
    for (const [k, v] of JSON.parse(snap.wholeDraftMetaJson || '[]')) wholeDraftMeta.set(k, v);
  } catch (_) { /* 旧快照没有草稿元信息 */ }
  pruneWholeDrafts();
  const snapIds = (Array.isArray(snap.selectedIds) ? snap.selectedIds : (snap.selectedId ? [snap.selectedId] : []))
    .filter(id => getNode(id));
  const primary = prevSelected && getNode(prevSelected)
    ? prevSelected
    : (snap.selectedId && getNode(snap.selectedId) ? snap.selectedId : (snapIds[0] || null));
  state.selectedIds = new Set(snapIds);
  if (primary) state.selectedIds.add(primary);
  state.selectedId = primary;
  const itemCount = itemList().length;
  state.selectedItemIndex = itemCount
    ? clamp(Number.isFinite(snap.selectedItemIndex) ? snap.selectedItemIndex : 0, 0, itemCount - 1)
    : -1;
  const trackCount = musicTracks().length;
  state.selectedMusicIndex = trackCount
    ? clamp(Number.isFinite(snap.selectedMusicIndex) ? snap.selectedMusicIndex : 0, 0, trackCount - 1)
    : -1;
  const achCount = achievementsList().length;
  state.selectedAchIndex = achCount
    ? clamp(Number.isFinite(snap.selectedAchIndex) ? snap.selectedAchIndex : 0, 0, achCount - 1)
    : -1;
  if (snap.varsSelected) state.varsSelected = snap.varsSelected;
  state.dirty = snap.dataJson !== (state.savedPlotJson || snap.dataJson);
  state.itemsDirty = snap.itemsJson !== (state.savedItemsJson || snap.itemsJson);
  state.musicDirty = snap.musicJson !== (state.savedMusicJson || snap.musicJson);
  state.achDirty = snap.achJson !== (state.savedAchJson || snap.achJson);
  state.issues = [];
  ensurePositions(false);
  validateAll();
  renderAllDerived();
  renderTree();
  renderInspector();
  updateSelInfo();
  if (panelShown('variables')) refreshVarsView();
  if (panelShown('issues')) renderIssues();
  updateChrome();
  updateHistoryButtons();
  restoreEditorFocus(focusDesc);
  scheduleWorkspaceSave();
  notifyTodoChanged();
}

function undo() {
  if (state.historyIndex <= 0) return;
  const focusDesc = captureEditorFocus();
  const label = (state.history[state.historyIndex] || {}).label || '编辑';
  state.historyIndex--;
  state.historyMergeKey = '';
  applyHistorySnapshot(state.history[state.historyIndex], focusDesc);
  setStatus(`已撤回：${label}`);
}

function redo() {
  if (state.historyIndex >= state.history.length - 1) return;
  const focusDesc = captureEditorFocus();
  state.historyIndex++;
  const label = (state.history[state.historyIndex] || {}).label || '编辑';
  state.historyMergeKey = '';
  applyHistorySnapshot(state.history[state.historyIndex], focusDesc);
  setStatus(`已回退：${label}`);
}

function markDirty(label) {
  state.dirty = true;
  recordHistory(label);
  updateChrome();
}

function markLayoutChange(label) {
  recordHistory(label || '调整布局');
  scheduleWorkspaceSave();
}

function setTextIfChanged(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

let statusNoticeState = null;
function clearStatusNotice() {
  const node = $('#statusText');
  const bar = $('#statusbar');
  if (statusNoticeState) {
    clearTimeout(statusNoticeState.timer);
    statusNoticeState = null;
  }
  if (bar) bar.classList.remove('is-notice-err');
}
function setStatus(text) {
  clearStatusNotice();
  setTextIfChanged($('#statusText'), text);
}
function statusNotice(message, kind = '', duration = 2600) {
  const node = $('#statusText');
  const bar = $('#statusbar');
  if (!node) return;
  if (statusNoticeState) {
    clearTimeout(statusNoticeState.timer);
    if (node.textContent !== statusNoticeState.shown) statusNoticeState.prev = node.textContent;
  } else {
    statusNoticeState = { prev: node.textContent, shown: '', timer: null };
  }
  if (bar) bar.classList.remove('is-notice-err');
  node.textContent = message;
  if (kind === 'err' && bar) bar.classList.add('is-notice-err');
  const notice = statusNoticeState;
  notice.shown = message;
  notice.timer = setTimeout(() => {
    if (statusNoticeState !== notice) return;
    statusNoticeState = null;
    if (bar) bar.classList.remove('is-notice-err');
    if (node.textContent === notice.shown) node.textContent = notice.prev;
  }, duration);
}

let statusActivityCount = 0;
function updateStatusActivity() {
  const bar = $('#statusbar');
  if (bar) bar.classList.toggle('is-busy', statusActivityCount > 0);
}
function beginActivity(text) {
  statusActivityCount++;
  updateStatusActivity();
  if (text) setStatus(text);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    statusActivityCount = Math.max(0, statusActivityCount - 1);
    updateStatusActivity();
  };
}

function toast(message, kind = '') {
  statusNotice(message, kind);
}

function updateChrome() {
  const count = Object.keys(state.data.nodes || {}).length;
  setTextIfChanged($('#nodeCount'), `${count} 节点`);
  $('#dirtyBadge').classList.toggle('hidden', !state.dirty && !state.itemsDirty && !state.musicDirty && !state.achDirty && !hasPendingWholeDrafts());
  setTextIfChanged($('#saveAt'), state.savedAt ? `上次保存 ${state.savedAt}` : '');
  let errors = 0, warnings = 0;
  for (const it of state.issues) {
    if (it.severity === 'error') errors++;
    else if (it.severity === 'warning') warnings++;
  }
  const total = errors + warnings;
  const cls = 'pill' + (errors ? ' err' : warnings ? ' warn' : ' ok');
  const issueCount = $('#issueCount');
  setTextIfChanged(issueCount, String(total));
  if (issueCount.className !== cls) issueCount.className = cls;
  const tabCount = $('#tabIssueCount');
  setTextIfChanged(tabCount, String(total));
  if (tabCount.className !== cls) tabCount.className = cls;
  $('#btnItemSave')?.classList.toggle('primary', state.itemsDirty);
  $('#btnMusicSave')?.classList.toggle('primary', state.musicDirty);
  $('#btnAchSave')?.classList.toggle('primary', state.achDirty);
  updateHistoryButtons();
  updateScriptTabDirtyUI();
  const btnPlay = $('#btnPlay');
  if (btnPlay) btnPlay.disabled = !state.loaded || !Object.keys(state.data?.nodes || {}).length;
  const btnPublish = $('#btnPublish');
  if (btnPublish) btnPublish.disabled = !state.loaded || !Object.keys(state.data?.nodes || {}).length;
}

function updateSelInfo() {
  const ids = getSelectedNodeIds();
  const id = state.selectedId;
  if (!ids.length || !id) setTextIfChanged($('#selInfo'), '未选中节点');
  else if (ids.length > 1) setTextIfChanged($('#selInfo'), `选中：${ids.length} 个节点（主：${id}）`);
  else setTextIfChanged($('#selInfo'), `选中：${id}`);
  updateBulkButtons();
}

/* --------------------------------------------------------- condition utils */

function splitTopJS(s, op) {
  const out = [];
  let cur = '';
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (depth === 0 && c === op[0] && i + 1 < s.length && s[i + 1] === op[1]) {
      out.push(cur.trim());
      cur = '';
      i++;
      continue;
    }
    cur += c;
  }
  out.push(cur.trim());
  return out;
}

function stripOuterParensJS(t) {
  let s = t.trim();
  while (s.length >= 2 && s[0] === '(' && s[s.length - 1] === ')') {
    let depth = 0;
    let wrapped = true;
    for (let i = 0; i + 1 < s.length; i++) {
      if (s[i] === '(') depth++;
      else if (s[i] === ')') depth--;
      if (depth === 0) { wrapped = false; break; }
    }
    if (!wrapped) break;
    s = s.slice(1, -1).trim();
  }
  return s;
}

const COND_OPS = ['==', '!=', '>=', '<=', '>', '<'];

function conditionSyntaxError(expr) {
  const s = String(expr || '').trim();
  if (!s) return null;
  let depth = 0;
  for (const c of s) {
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth < 0) return '右括号多了一个';
    }
  }
  return conditionSyntaxErrorAfterBalance(s, depth);
}

function musicTracks() {
  return Array.isArray(state.musicData?.tracks) ? state.musicData.tracks : [];
}

function musicTrackExists(id) {
  return Number.isInteger(Number(id)) && Number(id) > 0 && musicTracks().some(track => track.id === Number(id));
}

function isMusicFileRef(file) {
  const text = String(file || '').trim();
  if (!text) return false;
  if (/^https?:\/\//i.test(text)) {
    try {
      const url = new URL(text);
      return url.protocol === 'http:' || url.protocol === 'https:';
    } catch (_) { return false; }
  }
  if (/^data:audio\//i.test(text)) return true;
  if (/^(?:[a-z]+:|[\\/])/i.test(text) || text.split(/[\\/]/).includes('..')) return false;
  return true;
}

function validateMusicData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.tracks)) {
    throw new Error('music.json 顶层需要包含 tracks 数组');
  }
  const ids = new Set();
  for (const [index, track] of data.tracks.entries()) {
    if (!track || typeof track !== 'object' || Array.isArray(track)) throw new Error(`tracks[${index}] 必须是对象`);
    if (!Number.isInteger(track.id) || track.id < 1) throw new Error(`tracks[${index}].id 必须是大于 0 的整数（0 保留为停止音乐）`);
    if (ids.has(track.id)) throw new Error(`曲目编号重复：${track.id}`);
    ids.add(track.id);
    for (const field of ['name', 'file']) {
      if (typeof track[field] !== 'string' || !track[field].trim()) throw new Error(`tracks[${index}].${field} 不能为空`);
    }
    if (!isMusicFileRef(track.file)) {
      throw new Error(`tracks[${index}].file 必须是相对路径（不能包含 ..）或 http(s) / data 音频地址`);
    }
  }
  if (data.default_track === undefined) data.default_track = data.tracks[0]?.id || 0;
  if (data.default_track !== undefined && (!Number.isInteger(data.default_track) || (data.default_track !== 0 && !ids.has(data.default_track)))) {
    throw new Error('default_track 必须是 0 或曲目表中存在的编号');
  }
  return data;
}

function markMusicDirty(label) {
  state.musicDirty = true;
  recordHistory(label || '编辑曲库');
  updateChrome();
  $('#btnMusicSave')?.classList.add('primary');
  scheduleValidate();
}

function renderMusicView() {
  const list = $('#musicList');
  const main = $('#musicMain');
  if (!list || !main) return;
  const tracks = musicTracks();
  setTextIfChanged($('#musicCount'), String(tracks.length));
  list.textContent = '';
  const filter = ($('#musicFilter')?.value || '').trim().toLowerCase();
  const visible = tracks.map((track, index) => ({ track, index })).filter(({ track }) =>
    !filter || [track.id, track.name, track.file].some(value => String(value ?? '').toLowerCase().includes(filter)));
  if (!visible.length) list.append(el('div', { class: 'empty-list' }, tracks.length ? '没有匹配的曲目。' : '曲库为空；新增曲目或导入 music.json。'));
  for (const { track, index } of visible) {
    const row = el('button', { class: 'item-list-row' + (state.selectedMusicIndex === index ? ' active' : ''), type: 'button', dataset: { musicIndex: String(index) } },
      el('span', { class: 'item-list-id' }, String(track.id)),
      el('span', { class: 'item-list-name' }, track.name),
      track.id === state.musicData.default_track ? el('span', { class: 'pill' }, '默认') : null,
    );
    row.addEventListener('click', () => {
      state.selectedMusicIndex = index;
      renderMusicView();
    });
    list.append(row);
  }

  main.textContent = '';
  const selected = tracks[state.selectedMusicIndex];
  if (!selected) {
    main.append(el('div', { class: 'empty-panel' }, '选择曲目查看和编辑属性，或新增曲目。曲目文件需位于游戏目录内，或填写可直接访问的音频地址。'));
    return;
  }
  const head = el('div', { class: 'item-edit-head' },
    el('h2', null, selected.name),
    el('span', { class: 'pill' }, `编号 ${selected.id}`),
    el('span', { class: 'spacer' }),
    el('button', { class: 'btn small danger' }, '删除曲目'),
  );
  head.querySelector('button').addEventListener('click', async () => {
    if (!await askConfirm('删除曲目', `删除「${selected.name}」后，使用 #(msc,${selected.id}) 的剧情将无法切换到该曲目。确定删除？`, '删除曲目', true)) return;
    tracks.splice(state.selectedMusicIndex, 1);
    if (state.musicData.default_track === selected.id) state.musicData.default_track = tracks[0]?.id || 0;
    state.selectedMusicIndex = Math.min(state.selectedMusicIndex, tracks.length - 1);
    markMusicDirty('删除曲目');
    renderMusicView();
  });
  main.append(head);
  const grid = el('div', { class: 'item-edit-grid' });
  const addInput = (label, key, value, options = {}) => {
    const control = el('input', { type: 'text', value: value ?? '' });
    if (options.readOnly) {
      control.readOnly = true;
      control.title = '曲目编号创建后固定，避免破坏 #(msc,编号) 指令。';
    }
    control.addEventListener('input', () => {
      selected[key] = key === 'file' ? control.value.trim() : control.value;
      if (key === 'name') {
        head.querySelector('h2').textContent = selected.name || '(未命名)';
        const rowName = list.querySelector(`[data-music-index="${state.selectedMusicIndex}"] .item-list-name`);
        if (rowName) rowName.textContent = selected.name || '(未命名)';
      }
      markMusicDirty();
      scheduleValidate();
    });
    grid.append(el('div', { class: 'field full' }, el('label', null, label), control));
  };
  addInput('曲目编号（固定；剧情指令使用 #(msc,编号)）', 'id', String(selected.id), { readOnly: true });
  addInput('曲名', 'name', selected.name);
  addInput('音频文件（相对路径或 http(s) / data 音频地址）', 'file', selected.file);
  const defaultCheck = el('input', { type: 'checkbox', checked: state.musicData.default_track === selected.id });
  defaultCheck.addEventListener('change', () => {
    state.musicData.default_track = defaultCheck.checked ? selected.id : 0;
    markMusicDirty('设置默认曲目');
    renderMusicView();
  });
  grid.append(el('div', { class: 'field full' }, el('label', null, '开局默认曲目'), el('label', { class: 'item-check' }, defaultCheck, '将此曲设为默认剧情音乐')));
  const directive = el('code', { class: 'music-directive' }, `#(msc,${selected.id})`);
  grid.append(el('div', { class: 'field full' }, el('label', null, '剧情中切换到此曲'), directive));
  main.append(grid);
}

function addMusicTrack() {
  const used = new Set(musicTracks().map(track => track.id));
  let id = 1;
  while (used.has(id)) id++;
  musicTracks().push({ id, name: '新曲目', file: 'audio/' });
  state.selectedMusicIndex = musicTracks().length - 1;
  markMusicDirty('新增曲目');
  renderMusicView();
}

async function saveMusic() {
  if (!state.loaded || !state.musicDirty) return true;
  const endActivity = beginActivity('保存曲库…');
  try {
    validateMusicData(state.musicData);
    let result = null;
    if (state.staticMode) {
      if (state.currentScriptId) updateStaticScript(state.currentScriptId, { music: state.musicData });
      else localStorage.setItem(STATIC_MUSIC_KEY, JSON.stringify({ data: state.musicData, savedAt: new Date().toISOString() }));
      setStatus('曲库已保存到浏览器本地');
    } else {
      result = await fetchJSON('/api/music', { method: 'POST', body: { data: state.musicData } });
      setStatus(`已保存到 ${result.path}`);
    }
    state.musicDirty = false;
    state.savedMusicJson = JSON.stringify(state.musicData);
    updateChrome();
    $('#btnMusicSave')?.classList.remove('primary');
    toast(state.staticMode ? '曲库已保存到浏览器本地；导出可下载 music.json' : `已保存 ${result?.path || 'music.json'}`, 'ok');
    return true;
  } catch (err) {
    setStatus('曲库保存失败');
    toast(`保存曲库失败：${err.message}`, 'err');
    return false;
  } finally {
    endActivity();
  }
}

async function importMusicFile(file) {
  if (!file) return;
  try {
    let text = await file.text();
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    state.musicData = validateMusicData(JSON.parse(text));
    state.selectedMusicIndex = state.musicData.tracks.length ? 0 : -1;
    markMusicDirty('导入 music.json');
    renderMusicView();
    toast(`已导入 ${state.musicData.tracks.length} 首曲目`, 'ok');
  } catch (err) {
    toast(`导入 music.json 失败：${err.message}`, 'err');
  }
}

function exportMusic() {
  try {
    const text = serializeForExport(state.musicData);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const link = el('a', { href: url, download: 'music.json' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已下载 music.json', 'ok');
  } catch (err) {
    toast(`导出 music.json 失败：${err.message}`, 'err');
  }
}

function achievementsList() {
  return Array.isArray(state.achData?.achievements) ? state.achData.achievements : [];
}

function achievementExists(id) {
  return achievementsList().some(ach => ach && ach.id === id);
}

function validateAchievementsData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.achievements)) {
    throw new Error('achievements.json 顶层需要包含 achievements 数组');
  }
  const ids = new Set();
  for (const [index, ach] of data.achievements.entries()) {
    if (!ach || typeof ach !== 'object' || Array.isArray(ach)) throw new Error(`achievements[${index}] 必须是对象`);
    if (typeof ach.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(ach.id)) throw new Error(`achievements[${index}].id 必须由字母、数字、下划线或连字符组成`);
    if (ids.has(ach.id)) throw new Error(`成就编号重复：${ach.id}`);
    ids.add(ach.id);
    for (const field of ['name', 'desc', 'icon', 'condition']) {
      if (ach[field] !== undefined && typeof ach[field] !== 'string') throw new Error(`achievements[${index}].${field} 必须是字符串`);
    }
    if (typeof ach.name !== 'string' || !ach.name.trim()) throw new Error(`achievements[${index}].name 不能为空`);
    if (ach.ending !== undefined && typeof ach.ending !== 'boolean') throw new Error(`achievements[${index}].ending 必须是布尔值`);
    const icon = typeof ach.icon === 'string' ? ach.icon.trim() : '';
    if (icon) {
      const iconPath = icon.replace(/\\/g, '/');
      if (iconPath.startsWith('/') || /^[A-Za-z]:/.test(iconPath) || iconPath.split('/').includes('..')) {
        throw new Error(`achievements[${index}].icon 必须是仓库内的相对路径，不能包含 ..`);
      }
    }
  }
  return data;
}

function markAchDirty(label) {
  state.achDirty = true;
  recordHistory(label || '编辑成就');
  updateChrome();
  $('#btnAchSave')?.classList.add('primary');
  scheduleValidate();
}

function renderAchievementsView() {
  const list = $('#achList');
  const main = $('#achMain');
  if (!list || !main) return;
  const listData = achievementsList();
  setTextIfChanged($('#achCount'), String(listData.length));
  list.textContent = '';
  const filter = ($('#achFilter')?.value || '').trim().toLowerCase();
  const visible = listData.map((ach, index) => ({ ach, index })).filter(({ ach }) =>
    !filter || [ach.id, ach.name, ach.desc, ach.condition].some(value => String(value ?? '').toLowerCase().includes(filter)));
  if (!visible.length) list.append(el('div', { class: 'empty-list' }, listData.length ? '没有匹配的成就。' : '成就表为空；导入 achievements.json 或新增成就。'));
  for (const { ach, index } of visible) {
    const row = el('button', { class: 'item-list-row' + (state.selectedAchIndex === index ? ' active' : ''), type: 'button', dataset: { achIndex: String(index) } },
      el('span', { class: 'item-list-id' }, ach.id),
      el('span', { class: 'item-list-name' }, ach.name || '(未命名)'),
      ach.ending ? el('span', { class: 'pill' }, '结局') : null,
      el('span', { class: 'pill ach-cond-pill' + (ach.condition && String(ach.condition).trim() ? '' : ' hidden') }, '条件'),
    );
    row.addEventListener('click', () => {
      state.selectedAchIndex = index;
      renderAchievementsView();
    });
    list.append(row);
  }

  main.textContent = '';
  const selected = listData[state.selectedAchIndex];
  if (!selected) {
    main.append(el('div', { class: 'empty-panel' }, '选择成就查看和编辑属性，或新增成就。'));
    return;
  }
  const head = el('div', { class: 'item-edit-head' },
    el('h2', null, selected.name || '未命名成就'),
    el('span', { class: 'pill' }, `编号 ${selected.id}`),
    el('span', { class: 'spacer' }),
    el('button', { class: 'btn small danger' }, '删除成就'),
  );
  head.querySelector('button').addEventListener('click', async () => {
    if (!await askConfirm('删除成就', `删除「${selected.name || selected.id}」后，使用 #(ach,${selected.id}) 的剧情将无法解锁它（已有进度中已解锁的记录不受影响）。确定删除？`, '删除成就', true)) return;
    listData.splice(state.selectedAchIndex, 1);
    state.selectedAchIndex = Math.min(state.selectedAchIndex, listData.length - 1);
    markAchDirty('删除成就');
    renderAchievementsView();
  });
  main.append(head);
  const grid = el('div', { class: 'item-edit-grid' });
  const addInput = (label, key, value, options = {}) => {
    const control = options.multiline ? el('textarea', { class: options.class || '', rows: options.rows || 3 }) : el('input', { type: 'text', value: value ?? '' });
    if (options.multiline) control.value = value ?? '';
    if (options.placeholder) control.placeholder = options.placeholder;
    if (options.readOnly) {
      control.readOnly = true;
      control.title = '成就编号创建后固定，避免破坏 #(ach,id) 指令。';
    }
    control.addEventListener('input', () => {
      if (key === 'icon') {
        selected[key] = control.value.trim();
      } else if (key === 'condition') {
        if (control.value.trim()) selected.condition = control.value;
        else delete selected.condition;
        const condPill = list.querySelector(`[data-ach-index="${state.selectedAchIndex}"] .ach-cond-pill`);
        if (condPill) condPill.classList.toggle('hidden', !control.value.trim());
      } else {
        selected[key] = control.value;
      }
      if (key === 'name') {
        head.querySelector('h2').textContent = selected.name || '未命名成就';
        const rowName = list.querySelector(`[data-ach-index="${state.selectedAchIndex}"] .item-list-name`);
        if (rowName) rowName.textContent = selected.name || '(未命名)';
      }
      markAchDirty();
    });
    control.dataset.achField = key;
    grid.append(el('div', { class: `field${options.full ? ' full' : ''}` }, el('label', null, label), control));
  };
  addInput('编号（固定；剧情指令使用 #(ach,编号)）', 'id', selected.id, { readOnly: true, full: true });
  addInput('名称', 'name', selected.name || '', { full: true });
  addInput('描述', 'desc', selected.desc || '', { multiline: true, rows: 3, full: true });
  addInput('图标相对路径（如 images/ach/first_ending.png；留空用内置徽章）', 'icon', selected.icon || '', { full: true, placeholder: 'images/ach/first_ending.png' });
  main.append(grid);

  const conditionInput = el('input', {
    type: 'text', value: selected.condition || '',
    placeholder: '例如 is_game_1_win == true（留空 = 只能由 #(ach) 或结局解锁）',
  });
  conditionInput.dataset.achField = 'condition';
  const conditionMessage = el('div', { class: 'token-mismatch' });
  const conditionWrap = makeConditionTools(conditionInput);
  conditionWrap.classList.add('effect-condition');
  const syncCondition = () => {
    const error = conditionSyntaxError(conditionInput.value);
    conditionMessage.textContent = error ? `条件语法错误：${error}` : '';
    if (conditionInput.value.trim()) selected.condition = conditionInput.value;
    else delete selected.condition;
    const condPill = list.querySelector(`[data-ach-index="${state.selectedAchIndex}"] .ach-cond-pill`);
    if (condPill) condPill.classList.toggle('hidden', !conditionInput.value.trim());
  };
  conditionInput.addEventListener('input', () => {
    syncCondition();
    markAchDirty();
  });
  syncCondition();
  main.append(el('div', { class: 'field full' }, el('label', null, '自动解锁条件（每次节点效果 / 小游戏结果写回后检查，满足即解锁）'), conditionWrap, conditionMessage));

  const endingCheck = el('input', { type: 'checkbox', checked: Boolean(selected.ending) });
  endingCheck.addEventListener('change', () => {
    if (endingCheck.checked) selected.ending = true;
    else delete selected.ending;
    markAchDirty('修改成就结局标记');
    renderAchievementsView();
  });
  main.append(el('div', { class: 'field full' }, el('label', null, '解锁方式'),
    el('label', { class: 'item-check' }, endingCheck, '达成任意结局时解锁（ending = true）')));

  const directive = el('code', { class: 'music-directive' }, `#(ach,${selected.id})`);
  main.append(el('div', { class: 'field full' }, el('label', null, '剧情中解锁此成就'), directive));
}

function addAchievement() {
  const used = new Set(achievementsList().map(ach => ach.id));
  let n = 1;
  while (used.has(`ach${n}`)) n++;
  achievementsList().push({ id: `ach${n}`, name: '新成就', desc: '', icon: '', condition: '', ending: false });
  state.selectedAchIndex = achievementsList().length - 1;
  markAchDirty('新增成就');
  renderAchievementsView();
}

async function saveAchievements() {
  if (!state.loaded || !state.achDirty) return true;
  const endActivity = beginActivity('保存成就表…');
  try {
    validateAchievementsData(state.achData);
    let result = null;
    if (state.staticMode) {
      if (state.currentScriptId) updateStaticScript(state.currentScriptId, { achievements: state.achData });
      else localStorage.setItem(STATIC_ACH_KEY, JSON.stringify({ data: state.achData, savedAt: new Date().toISOString() }));
      setStatus('成就表已保存到浏览器本地');
    } else {
      result = await fetchJSON('/api/achievements', { method: 'POST', body: { data: state.achData } });
      setStatus(`已保存到 ${result.path}`);
    }
    state.achDirty = false;
    state.savedAchJson = JSON.stringify(state.achData);
    updateChrome();
    $('#btnAchSave')?.classList.remove('primary');
    toast(state.staticMode ? '成就表已保存到浏览器本地；导出可下载 achievements.json' : `已保存 ${result?.path || 'achievements.json'}`, 'ok');
    return true;
  } catch (err) {
    setStatus('成就表保存失败');
    toast(`保存成就表失败：${err.message}`, 'err');
    return false;
  } finally {
    endActivity();
  }
}

async function importAchievementsFile(file) {
  if (!file) return;
  try {
    let text = await file.text();
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    state.achData = validateAchievementsData(JSON.parse(text));
    state.selectedAchIndex = state.achData.achievements.length ? 0 : -1;
    markAchDirty('导入 achievements.json');
    renderAchievementsView();
    toast(`已导入 ${state.achData.achievements.length} 个成就`, 'ok');
  } catch (err) {
    toast(`导入 achievements.json 失败：${err.message}`, 'err');
  }
}

function exportAchievements() {
  try {
    const text = serializeForExport(state.achData);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const link = el('a', { href: url, download: 'achievements.json' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已下载 achievements.json', 'ok');
  } catch (err) {
    toast(`导出 achievements.json 失败：${err.message}`, 'err');
  }
}

function conditionSyntaxErrorAfterBalance(s, depth) {
  if (depth !== 0) return '括号没有配对';
  for (const orTerm of splitTopJS(s, '||')) {
    if (!orTerm) return '|| 有一边是空的';
    for (const andTerm of splitTopJS(orTerm, '&&')) {
      if (!andTerm) return '&& 有一边是空的';
      const t = stripOuterParensJS(andTerm);
      if (t.includes('||') || t.includes('&&')) {
        const inner = conditionSyntaxError(t);
        if (inner) return inner;
        continue;
      }
      if (/^!?has_item\s*\(\s*(?:"[A-Za-z0-9_-]+"|[A-Za-z0-9_-]+)\s*\)$/.test(t)) continue;
      if (t.includes('has_item')) return '道具条件格式应为 has_item(编号) 或 !has_item(编号)';
      const m = t.match(/^(\S+)\s+(\S+)\s*(.*)$/);
      if (!m) {
        if (!t.trim()) return '缺少变量名';
        // 只有一个 token：缺少运算符
        return '缺少运算符（比较要写 ==，不是 =）';
      }
      const [, name, op, rightRaw] = m;
      const right = rightRaw.trim();
      if (!name) return '缺少变量名';
      if (!isValidVarName(name)) return `变量名 "${name}" 不合法（只能包含字母、数字、下划线，且不能以数字开头）`;
      if (!op) return '缺少运算符（比较要写 ==，不是 =）';
      if (!COND_OPS.includes(op)) return `运算符 "${op}" 不认识（比较要写 ==，不是 =）`;
      if (!right) return `运算符 ${op} 后面没有值`;
    }
  }
  return null;
}

function conditionItemIds(expr) {
  return [...String(expr || '').matchAll(/!?has_item\s*\(\s*(?:"([A-Za-z0-9_-]+)"|([A-Za-z0-9_-]+))\s*\)/g)].map(m => m[1] || m[2]);
}

function itemList() {
  return Array.isArray(state.itemsData?.items) ? state.itemsData.items : [];
}

function hasItemDefinition(id) {
  return itemList().some(item => item && item.id === id);
}

const INVERSE_CONDITION_OP = { '==': '!=', '!=': '==', '>': '<=', '<=': '>', '<': '>=', '>=': '<' };

function splitConditionExpression(expr) {
  const terms = [];
  const joins = [];
  let start = 0;
  let depth = 0;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i];
    if (quote) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === quote) quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(') { depth++; continue; }
    if (ch === ')') { depth--; continue; }
    if (depth === 0 && (expr.startsWith('&&', i) || expr.startsWith('||', i))) {
      terms.push(expr.slice(start, i).trim());
      joins.push(expr.slice(i, i + 2));
      start = i + 2;
      i++;
    }
  }
  terms.push(expr.slice(start).trim());
  return { terms, joins };
}

function parseConditionForBuilder(expression, nested = false) {
  const source = String(expression || '').trim();
  if (!source) return nested ? { rows: [], error: '分组条件不能为空。' } : { rows: [], error: '' };
  const { terms, joins } = splitConditionExpression(source);
  if (joins.length !== terms.length - 1) return { rows: [], error: '条件连接符不完整；原文不会被修改。' };
  const rows = [];
  for (let index = 0; index < terms.length; index++) {
    const term = terms[index].trim();
    if (!term) return { rows: [], error: '条件中包含空项；原文不会被修改。' };
    const atom = stripOuterParensJS(term);
    if (splitConditionExpression(atom).joins.length) {
      if (atom === term) return { rows: [], error: '条件连接符不完整；原文不会被修改。' };
      const sub = parseConditionForBuilder(atom, true);
      if (sub.error) return { rows: [], error: sub.error };
      rows.push({ type: 'group', rows: sub.rows, join: joins[index - 1] || '&&' });
      continue;
    }
    const item = atom.match(/^(!?)has_item\s*\(\s*(?:"([A-Za-z0-9_-]+)"|([A-Za-z0-9_-]+))\s*\)$/);
    if (item) {
      rows.push({ type: 'item', id: item[2] || item[3], negate: Boolean(item[1]), join: joins[index - 1] || '&&' });
      continue;
    }
    const comparison = atom.match(/^(\S+)\s+(==|!=|>=|<=|>|<)\s+([\s\S]+)$/);
    if (!comparison) return { rows: [], error: '此条件包含暂不支持图形化编辑的写法；原文不会被修改。' };
    const [, key, sourceOp, value] = comparison;
    const negate = sourceOp in INVERSE_CONDITION_OP && ['!=', '<=', '>='].includes(sourceOp);
    rows.push({
      type: 'variable', key, op: negate ? INVERSE_CONDITION_OP[sourceOp] : sourceOp,
      value: value.trim(), negate, join: joins[index - 1] || '&&',
    });
  }
  if (joins.length !== rows.length - 1) return { rows: [], error: '条件连接符不完整；原文不会被修改。' };
  return { rows, error: '' };
}

function conditionBuilderExpression(rows) {
  return rows.map((row, index) => {
    let atom;
    if (row.type === 'group') {
      const inner = conditionBuilderExpression(Array.isArray(row.rows) ? row.rows : []);
      if (!inner) throw new Error('请完成分组内的条件');
      atom = `( ${inner} )`;
    } else if (row.type === 'item') {
      if (!row.id) throw new Error('请选择道具');
      atom = `${row.negate ? '!' : ''}has_item(${row.id})`;
    } else {
      const key = String(row.key || '').trim();
      const value = String(row.value ?? '').trim();
      if (!key) throw new Error('请填写变量名');
      if (!isValidVarName(key)) throw new Error('变量名只能包含字母、数字、下划线，且不能以数字开头');
      if (!value) throw new Error('请填写比较值');
      const op = row.negate ? INVERSE_CONDITION_OP[row.op] : row.op;
      if (!op) throw new Error('请选择有效的比较方式');
      atom = `${key} ${op} ${value}`;
    }
    if (index === 0) return atom;
    return `${row.join || '&&'} ${atom}`;
  }).join(' ');
}

let scratchMenuState = null;
function closeScratchMenu() {
  if (!scratchMenuState) return;
  const current = scratchMenuState;
  scratchMenuState = null;
  if (typeof current.cleanup === 'function') current.cleanup();
  current.menu.remove();
  current.anchor.classList.remove('is-open');
}

function openScratchMenu(anchor, options, current, onPick) {
  if (scratchMenuState && scratchMenuState.anchor === anchor) {
    closeScratchMenu();
    return;
  }
  closeScratchMenu();
  const menu = el('div', { class: 'scratch-menu', role: 'listbox' });
  for (const option of options) {
    const item = el('button', {
      class: 'scratch-menu-item' + (String(option.value) === String(current) ? ' is-selected' : ''),
      type: 'button', role: 'option',
    }, option.label);
    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeScratchMenu();
      onPick(option.value);
    });
    menu.append(item);
  }
  document.body.append(menu);
  anchor.classList.add('is-open');
  const rect = anchor.getBoundingClientRect();
  const menuRect = menu.getBoundingClientRect();
  let left = rect.left;
  let top = rect.bottom + 4;
  if (left + menuRect.width > window.innerWidth - 8) left = window.innerWidth - menuRect.width - 8;
  if (left < 8) left = 8;
  if (top + menuRect.height > window.innerHeight - 8) top = Math.max(8, rect.top - menuRect.height - 4);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
  const onDown = (e) => {
    if (menu.contains(e.target) || anchor.contains(e.target)) return;
    closeScratchMenu();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      closeScratchMenu();
    }
  };
  const onScroll = () => closeScratchMenu();
  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('scroll', onScroll, true);
  scratchMenuState = {
    anchor, menu,
    cleanup: () => {
      document.removeEventListener('mousedown', onDown, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('scroll', onScroll, true);
    },
  };
}

function scratchField(label, options, current, onPick, extraClass, title) {
  const btn = el('button', {
    class: `scratch-field ${extraClass || ''}`.trim(),
    type: 'button',
    title: title || '',
  }, label);
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openScratchMenu(btn, options, current, onPick);
  });
  return btn;
}

function makeConditionTools(input) {
  input.hidden = false;
  input.removeAttribute('aria-hidden');
  input.removeAttribute('tabindex');
  input.classList.add('condition-raw');
  const panel = el('div', { class: 'condition-builder' });
  const wrapper = el('div', { class: 'condition-tools condition-editor' }, input, panel);
  const newVariableRow = () => ({ type: 'variable', key: '', op: '==', value: '', negate: false, join: '&&' });
  const parsed = parseConditionForBuilder(input.value);
  let rows = parsed.rows;
  let loadError = parsed.error;
  let textError = '';
  let syncingInput = false;
  let validationOutput = null;

  const syncFromRows = () => {
    let expression;
    try {
      expression = conditionBuilderExpression(rows);
    } catch (error) {
      if (validationOutput) validationOutput.textContent = error.message;
      return false;
    }
    if (validationOutput) validationOutput.textContent = '';
    loadError = '';
    textError = '';
    if (input.value !== expression) {
      input.value = expression;
      syncingInput = true;
      try {
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } finally {
        syncingInput = false;
      }
    }
    return true;
  };

  const renderRows = (list, container, depth) => {
    list.forEach((rule, index) => {
      if (!rule || typeof rule !== 'object') list[index] = newVariableRow();
      const item = list[index];
      if (!item.join) item.join = '&&';
      const row = el('div', { class: 'scratch-row' });
      if (index > 0) {
        const joinField = scratchField(
          (item.join || '&&') === '||' ? '或' : '且',
          [{ value: '&&', label: '且' }, { value: '||', label: '或' }],
          item.join || '&&',
          (value) => { item.join = value; joinField.textContent = value === '||' ? '或' : '且'; syncFromRows(); },
          'scratch-join', '与上一条条件的连接方式',
        );
        row.append(joinField);
      } else {
        row.append(el('span', { class: 'scratch-first' }, '当'));
      }
      const block = el('div', { class: 'scratch-block' + (item.type === 'group' ? ' scratch-group' : '') });
      block.append(scratchField(
        item.type === 'item' ? '拥有道具' : item.type === 'group' ? '分组' : '变量',
        [{ value: 'variable', label: '变量比较' }, { value: 'item', label: '道具持有' }, { value: 'group', label: '条件分组' }],
        item.type || 'variable',
        (value) => {
          if (value === item.type) return;
          item.type = value;
          if (value === 'group') {
            item.rows = [newVariableRow()];
            delete item.key; delete item.op; delete item.value; delete item.id; delete item.negate;
          } else if (value === 'item') {
            delete item.rows; delete item.key; delete item.op; delete item.value;
            if (!item.id) item.id = itemList()[0]?.id || '';
            item.negate = Boolean(item.negate);
          } else {
            delete item.rows; delete item.id;
            item.key = item.key || '';
            item.op = item.op || '==';
            item.value = item.value ?? '';
            item.negate = Boolean(item.negate);
          }
          syncFromRows();
          renderBuilder();
        },
        'scratch-kind', '选择条件类型',
      ));
      if (item.type === 'group') {
        if (!Array.isArray(item.rows)) item.rows = [newVariableRow()];
        const groupBody = el('div', { class: 'scratch-group-body' });
        renderRows(item.rows, groupBody, depth + 1);
        const groupAdd = el('button', { class: 'mini-btn scratch-group-add', type: 'button', title: '在分组内添加条件', 'aria-label': '在分组内添加条件' }, '＋');
        groupAdd.addEventListener('click', () => {
          item.rows.push(newVariableRow());
          syncFromRows();
          renderBuilder();
        });
        block.append(groupBody, groupAdd);
      } else if (item.type === 'item') {
        if (!item.id && itemList().length) item.id = itemList()[0].id;
        const itemInput = el('input', {
          class: 'scratch-input scratch-item', type: 'text', value: item.id || '',
          list: 'itemIdList', placeholder: '搜索道具编号/名称', 'data-native-undo': true,
        });
        itemInput.addEventListener('input', () => { item.id = itemInput.value.trim(); syncFromRows(); });
        block.append(itemInput);
      } else {
        const variable = el('input', {
          class: 'scratch-input scratch-var', type: 'text', value: item.key || '',
          list: 'varNameList', placeholder: '搜索/输入变量名', 'data-native-undo': true,
        });
        variable.addEventListener('input', () => { item.key = variable.value.trim(); syncFromRows(); });
        const opField = scratchField(
          item.op || '==',
          COND_OPS.map(value => ({ value, label: value })),
          item.op || '==',
          (value) => { item.op = value; opField.textContent = value; syncFromRows(); },
          'scratch-op', '比较运算符',
        );
        const value = el('input', {
          class: 'scratch-input scratch-value', type: 'text', value: item.value || '',
          placeholder: '比较值', 'data-native-undo': true,
        });
        value.addEventListener('input', () => { item.value = value.value; syncFromRows(); });
        block.append(variable, opField, value);
      }
      row.append(block);
      if (item.type !== 'group') {
        const negField = scratchField(
          item.negate ? '不满足' : '满足',
          [{ value: 'false', label: '满足' }, { value: 'true', label: '不满足' }],
          String(Boolean(item.negate)),
          (value) => { item.negate = value === 'true'; negField.textContent = item.negate ? '不满足' : '满足'; syncFromRows(); },
          'scratch-neg', '是否取反',
        );
        row.append(negField);
      }
      const groupToggle = el('button', {
        class: 'mini-btn scratch-group-toggle',
        type: 'button',
        title: item.type === 'group' ? '取消分组（展开括号）' : '将这个条件放入分组（加括号）',
        'aria-label': item.type === 'group' ? '取消分组' : '分组',
      }, item.type === 'group' ? '拆组' : '分组');
      groupToggle.addEventListener('click', () => {
        if (item.type === 'group') {
          const inner = Array.isArray(item.rows) ? item.rows : [];
          if (!inner.length) {
            list.splice(index, 1);
          } else {
            inner[0].join = item.join || inner[0].join || '&&';
            list.splice(index, 1, ...inner);
          }
        } else {
          list.splice(index, 1, {
            type: 'group',
            rows: [item],
            join: item.join || '&&',
          });
        }
        syncFromRows();
        renderBuilder();
      });
      const remove = el('button', { class: 'mini-btn scratch-remove', type: 'button', title: '删除条件' }, '✕');
      remove.addEventListener('click', () => { list.splice(index, 1); syncFromRows(); renderBuilder(); });
      row.append(groupToggle, remove);
      container.append(row);
    });
  };

  const renderBuilder = () => {
    closeScratchMenu();
    panel.textContent = '';
    panel.dataset.depth = '0';
    const warning = loadError || textError;
    if (warning) panel.append(el('div', { class: 'condition-builder-warning' }, warning));
    const controls = el('div', { class: 'condition-builder-actions' });
    const addRule = el('button', { class: 'btn small', type: 'button', title: '添加条件规则', 'aria-label': '添加条件规则' }, '＋');
    addRule.addEventListener('click', () => {
      rows.push(newVariableRow());
      syncFromRows();
      renderBuilder();
    });
    const reset = el('button', { class: 'btn small', type: 'button' }, loadError ? '从空白开始' : '清空');
    reset.addEventListener('click', () => {
      rows = [];
      loadError = '';
      textError = '';
      syncFromRows();
      renderBuilder();
    });
    controls.append(addRule, reset);
    panel.append(controls);

    if (!rows.length) panel.append(el('div', { class: 'condition-builder-empty' }, '没有条件：始终可用。'));
    renderRows(rows, panel, 0);

    const footer = el('div', { class: 'condition-builder-footer' });
    const error = el('span', { class: 'condition-builder-error' });
    validationOutput = error;
    footer.append(error);
    panel.append(footer);
  };

  input.addEventListener('input', () => {
    if (syncingInput) return;
    const next = parseConditionForBuilder(input.value);
    loadError = '';
    textError = next.error;
    rows = next.rows;
    renderBuilder();
  });

  renderBuilder();
  return wrapper;
}

function validateItemsData(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.items)) {
    throw new Error('items.json 顶层需要包含 items 数组');
  }
  const ids = new Set();
  for (const [index, item] of data.items.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`items[${index}] 必须是对象`);
    if (typeof item.id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(item.id)) throw new Error(`items[${index}].id 必须由字母、数字、下划线或连字符组成`);
    if (ids.has(item.id)) throw new Error(`道具编号重复：${item.id}`);
    ids.add(item.id);
    for (const field of ['type', 'name', 'desc']) {
      if (item[field] !== undefined && typeof item[field] !== 'string') throw new Error(`items[${index}].${field} 必须是字符串`);
    }
    if (item.box !== undefined && typeof item.box !== 'boolean') throw new Error(`items[${index}].box 必须是布尔值`);
    if (item.doc !== undefined && (!Array.isArray(item.doc) || !item.doc.every(line => typeof line === 'string'))) {
      throw new Error(`items[${index}].doc 必须是字符串数组`);
    }
    if (item.effects !== undefined && !Array.isArray(item.effects)) throw new Error(`items[${index}].effects 必须是数组`);
    for (const [effectIndex, effect] of (item.effects || []).entries()) {
      if (!effect || typeof effect !== 'object' || Array.isArray(effect)) throw new Error(`items[${index}].effects[${effectIndex}] 必须是对象`);
      if (!['set', 'add', 'sub', 'toggle', 'get'].includes(effect.op)) throw new Error(`items[${index}].effects[${effectIndex}].op 无效`);
      if (typeof effect.key !== 'string' || !effect.key.trim()) throw new Error(`items[${index}].effects[${effectIndex}].key 不能为空`);
      if (effect.condition !== undefined && typeof effect.condition !== 'string') throw new Error(`items[${index}].effects[${effectIndex}].condition 必须是字符串`);
      if (!['toggle', 'get'].includes(effect.op)
        && !['boolean', 'number', 'string'].includes(typeof effect.value)) {
        throw new Error(`items[${index}].effects[${effectIndex}].value 必须是数字、布尔值或字符串`);
      }
    }
    if (item.type === '消耗品' && (!Array.isArray(item.effects) || item.effects.length === 0)) {
      throw new Error(`消耗品「${item.name || item.id}」至少需要一个使用效果`);
    }
  }
  return data;
}

function markItemsDirty(label) {
  state.itemsDirty = true;
  recordHistory(label || '编辑道具');
  updateChrome();
  const saveButton = $('#btnItemSave');
  if (saveButton) saveButton.classList.add('primary');
  scheduleValidate();
}

function collectItemReferences(itemId) {
  const refs = [];
  const nodes = state.data.nodes || {};
  const addDirectiveRefs = (line, ref) => {
    if (typeof line !== 'string') return;
    const re = /[#@]\(([^)]*)\)/g;
    let m;
    while ((m = re.exec(line))) {
      const parts = m[1].split(',').map(s => s.trim());
      if (parts[0] !== 'get' || parts[1] !== itemId) continue;
      const snippet = line.replace(/\s+/g, ' ').trim().slice(0, 80);
      refs.push({ ...ref, detail: `${m[0]}${snippet ? ` · ${snippet}` : ''}` });
    }
  };
  const scanTextArray = (arr, nodeId, section, wherePrefix, extra = {}) => {
    if (!Array.isArray(arr)) return;
    arr.forEach((line, i) => {
      addDirectiveRefs(line, { nodeId, section, ...extra, where: `${wherePrefix}[${i}]` });
    });
  };
  for (const [nodeId, node] of Object.entries(nodes)) {
    if (!node || typeof node !== 'object') continue;
    scanTextArray(node.text, nodeId, 'text', 'text');
    if (Array.isArray(node.random_texts)) {
      node.random_texts.forEach((rt, ri) => {
        if (!rt || typeof rt !== 'object') return;
        scanTextArray(rt.text, nodeId, 'random', `random_texts[${ri}].text`, { rtIndex: ri });
        if (rt.condition && conditionItemIds(rt.condition).includes(itemId)) {
          refs.push({ nodeId, section: 'random', rtIndex: ri, where: `random_texts[${ri}].condition`, detail: rt.condition });
        }
      });
    }
    if (Array.isArray(node.choices)) {
      node.choices.forEach((c, ci) => {
        if (!c || typeof c !== 'object') return;
        addDirectiveRefs(c.text, { nodeId, section: 'choices', choiceIndex: ci, where: `choices[${ci}].text` });
        if (c.condition && conditionItemIds(c.condition).includes(itemId)) {
          refs.push({ nodeId, section: 'choices', choiceIndex: ci, where: `choices[${ci}].condition`, detail: c.condition });
        }
      });
    }
    if (Array.isArray(node.effects)) {
      node.effects.forEach((eff, ei) => {
        if (!eff || typeof eff !== 'object') return;
        if (eff.op === 'get' && eff.key === itemId) {
          refs.push({ nodeId, section: 'effects', effectIndex: ei, where: `effects[${ei}].key`, detail: `获得道具 ${itemId}` });
        }
        if (eff.condition && conditionItemIds(eff.condition).includes(itemId)) {
          refs.push({ nodeId, section: 'effects', effectIndex: ei, where: `effects[${ei}].condition`, detail: eff.condition });
        }
      });
    }
  }
  for (const other of itemList()) {
    if (!other || typeof other !== 'object' || !Array.isArray(other.effects)) continue;
    other.effects.forEach((eff, ei) => {
      if (!eff || typeof eff !== 'object') return;
      if (eff.op === 'get' && eff.key === itemId) {
        refs.push({ itemId: other.id, where: `道具 ${other.id} 的 effects[${ei}].key`, detail: `获得道具 ${itemId}` });
      }
      if (eff.condition && conditionItemIds(eff.condition).includes(itemId)) {
        refs.push({ itemId: other.id, where: `道具 ${other.id} 的 effects[${ei}].condition`, detail: eff.condition });
      }
    });
  }
  return refs;
}

function renderItemsView() {
  finishActiveInlineDirective();
  const list = $('#itemList');
  const main = $('#itemMain');
  if (!list || !main) return;
  const items = itemList();
  setTextIfChanged($('#itemCount'), String(items.length));
  list.textContent = '';
  const filter = ($('#itemFilter')?.value || '').trim().toLowerCase();
  const visible = items.map((item, index) => ({ item, index })).filter(({ item }) =>
    !filter || [item.id, item.name, item.type].some(value => String(value || '').toLowerCase().includes(filter)));
  if (!visible.length) list.append(el('div', { class: 'empty-list' }, items.length ? '没有匹配的道具。' : '道具表为空；导入 items.json 或新增道具。'));
  for (const { item, index } of visible) {
    const row = el('button', { class: 'item-list-row' + (state.selectedItemIndex === index ? ' active' : ''), type: 'button', dataset: { itemIndex: String(index) } },
      el('span', { class: 'item-list-id' }, item.id),
      el('span', { class: 'item-list-name' }, item.name || '(未命名)'),
      item.box || item.type === '卡牌盒' ? el('span', { class: 'pill' }, '卡牌盒') : null,
      item.type === '消耗品' ? el('span', { class: 'pill' }, '消耗品') : null,
    );
    row.addEventListener('click', () => {
      state.selectedItemIndex = index;
      renderItemsView();
    });
    list.append(row);
  }

  main.textContent = '';
  const selected = items[state.selectedItemIndex];
  if (!selected) {
    main.append(el('div', { class: 'empty-panel' }, '选择道具查看和编辑属性，或新增道具。'));
    return;
  }
  const itemRefs = collectItemReferences(selected.id);
  const head = el('div', { class: 'item-edit-head' },
    el('h2', null, selected.name || '未命名道具'),
    el('span', { class: 'pill' }, `编号 ${selected.id}`),
    el('span', { class: 'pill' }, `引用 ${itemRefs.length}`),
    el('span', { class: 'spacer' }),
    el('button', { class: 'btn small danger' }, '删除道具'),
  );
  head.querySelector('button').addEventListener('click', async () => {
    if (!await askConfirm('删除道具', `删除「${selected.name || selected.id}」后，引用它的 #(get)、get effect 与 has_item 条件将无法生效。确定删除？`, '删除道具', true)) return;
    items.splice(state.selectedItemIndex, 1);
    state.selectedItemIndex = Math.min(state.selectedItemIndex, items.length - 1);
    markItemsDirty('删除道具');
    renderItemsView();
  });
  main.append(head);
  const grid = el('div', { class: 'item-edit-grid' });
  const addInput = (label, key, value, options = {}) => {
    const control = options.multiline ? el('textarea', { class: options.class || '', rows: options.rows || 3 }) : el('input', { type: 'text', value: value ?? '' });
    if (options.multiline) control.value = value ?? '';
    if (options.readOnly) {
      control.readOnly = true;
      control.title = '编号创建后固定，避免破坏剧情与条件中的引用。';
    }
    control.addEventListener('input', () => {
      const next = options.multiline ? control.value.split(/\r\n|\r|\n/) : control.value;
      selected[key] = options.multiline && control.value === '' ? [] : next;
      if (key === 'name') {
        head.querySelector('h2').textContent = selected.name || '未命名道具';
        const rowName = list.querySelector(`[data-item-index="${state.selectedItemIndex}"] .item-list-name`);
        if (rowName) rowName.textContent = selected.name || '(未命名)';
      }
      markItemsDirty();
    });
    grid.append(el('div', { class: `field${options.full ? ' full' : ''}` }, el('label', null, label), control));
  };
  addInput('编号（固定）', 'id', selected.id, { readOnly: true });
  const typeSelect = opts(ITEM_TYPES, selected.type || '物品');
  typeSelect.addEventListener('change', () => {
    selected.type = typeSelect.value;
    if (selected.type === '卡牌盒') selected.box = true;
    else delete selected.box;
    markItemsDirty('修改道具类型');
    renderItemsView();
  });
  grid.append(el('div', { class: 'field' }, el('label', null, '类型'), typeSelect));
  addInput('名称', 'name', selected.name || '');
  addInput('描述', 'desc', selected.desc || '', { multiline: true, rows: 4, full: true, class: 'item-desc' });
  main.append(grid);

  if (selected.type === '文档') {
    const docArea = el('textarea', { class: 'raw-input', rows: 8, spellcheck: 'false' });
    docArea.value = Array.isArray(selected.doc) ? selected.doc.join('\n') : '';
    const docRich = createRichTextarea(docArea, { className: 'item-doc-rich', placeholder: '文档全文（每行一条）' });
    docArea.addEventListener('input', () => {
      selected.doc = docArea.value === '' ? [] : docArea.value.split(/\r\n|\r|\n/);
      markItemsDirty();
    });
    grid.append(el('div', { class: 'field full' },
      el('label', null, '文档全文（每行一条，支持函数）'),
      docRich,
      buildDirectiveBar(docArea, () => {}, null),
    ));
  }

  if (selected.type === '消耗品') {
    if (!Array.isArray(selected.effects)) selected.effects = [];
    const effectsPanel = el('section', { class: 'item-effects' });
    const effectsHead = el('div', { class: 'item-effects-head' },
      el('strong', null, '使用效果'),
      el('span', { class: 'spacer' }),
      el('button', { class: 'btn small primary', title: '添加使用效果', 'aria-label': '添加使用效果' }, '＋'),
    );
    effectsHead.querySelector('button').addEventListener('click', () => {
      selected.effects.push({ op: 'set', key: '', value: 0 });
      markItemsDirty('添加使用效果');
      renderItemsView();
    });
    effectsPanel.append(effectsHead);
    if (!selected.effects.length) effectsPanel.append(el('div', { class: 'empty-list' }, '使用消耗品时执行；请至少添加一个效果。'));
    selected.effects.forEach((effect, effectIndex) => {
      if (!effect || typeof effect !== 'object' || Array.isArray(effect)) {
        selected.effects[effectIndex] = { op: 'set', key: '', value: 0 };
      }
      const current = selected.effects[effectIndex];
      const row = el('div', { class: 'effect-row item-effect-row' });
      const opSelect = opts([
        { value: 'set', label: '设置' },
        { value: 'add', label: '增加' },
        { value: 'sub', label: '减少' },
        { value: 'toggle', label: '取反' },
        { value: 'get', label: '获得道具' },
      ], current.op || 'set');
      opSelect.className = 'e-op';
      let keyControl;
      if (current.op === 'get') {
        keyControl = opts(itemList().map(item => ({ value: item.id, label: `${item.id} · ${item.name || item.id}` })), current.key || '', '选择道具…');
        if (current.key && !hasItemDefinition(current.key)) keyControl.append(el('option', { value: current.key }, `${current.key} · (未定义)`));
        keyControl.value = current.key || '';
      } else {
        keyControl = el('input', { class: 'e-key', type: 'text', list: 'varNameList', value: current.key || '', placeholder: '变量名' });
      }
      keyControl.classList.add('e-key');
      const currentType = effectValueType(current.value);
      const valueType = opts([
        { value: 'int', label: '数字' },
        { value: 'bool', label: '布尔' },
        { value: 'string', label: '字符串' },
      ], currentType === 'unknown' ? 'string' : currentType);
      valueType.className = 'e-type';
      const valueInput = el('input', {
        class: 'e-val', type: 'text', value: effectValueDisplay(current.value, currentType), placeholder: '值',
      });
      const conditionInput = el('input', {
        class: 'e-condition-input', type: 'text', value: current.condition || '',
        placeholder: '执行条件（可留空）',
      });
      const conditionMessage = el('div', { class: 'token-mismatch' });
      const conditionWrap = makeConditionTools(conditionInput);
      conditionWrap.classList.add('effect-condition');
      const syncCondition = () => {
        const error = conditionSyntaxError(conditionInput.value);
        conditionMessage.textContent = error ? `条件语法错误：${error}` : '';
        if (conditionInput.value.trim()) current.condition = conditionInput.value;
        else delete current.condition;
      };
      conditionInput.addEventListener('input', () => {
        syncCondition();
        markItemsDirty();
      });
      syncCondition();
      const syncValueControls = () => {
        const noValue = current.op === 'toggle' || current.op === 'get';
        row.classList.toggle('is-get', current.op === 'get');
        valueInput.hidden = noValue;
        valueType.hidden = noValue;
        valueInput.disabled = noValue;
        valueType.disabled = noValue;
      };
      opSelect.addEventListener('change', () => {
        current.op = opSelect.value;
        if (current.op === 'toggle' || current.op === 'get') delete current.value;
        else if (current.value === undefined) current.value = current.op === 'set' ? true : 0;
        markItemsDirty();
        renderItemsView();
      });
      keyControl.addEventListener(current.op === 'get' ? 'change' : 'input', () => {
        current.key = keyControl.value.trim();
        markItemsDirty();
      });
      valueType.addEventListener('change', () => {
        current.value = parseEffectValue(valueInput.value, valueType.value);
        valueInput.value = effectValueDisplay(current.value, valueType.value);
        markItemsDirty();
      });
      valueInput.addEventListener('input', () => {
        current.value = parseEffectValue(valueInput.value, valueType.value);
        markItemsDirty();
      });
      const deleteEffect = el('button', { class: 'mini-btn e-del', title: '删除效果' }, '✕');
      deleteEffect.addEventListener('click', () => {
        selected.effects.splice(effectIndex, 1);
        markItemsDirty('删除使用效果');
        renderItemsView();
      });
      row.append(buildEffectProgramBlock(opSelect.value, opSelect, keyControl, valueInput, valueType, deleteEffect));
      syncValueControls();
      effectsPanel.append(row, conditionWrap, conditionMessage);
    });
    main.append(effectsPanel);
  }

  const refsSec = el('section', { class: 'item-refs' },
    el('div', { class: 'item-refs-head' }, el('strong', null, '引用'), el('span', { class: 'pill' }, String(itemRefs.length))),
  );
  if (!itemRefs.length) {
    refsSec.append(el('div', { class: 'empty-list' }, '剧情指令、效果或条件还没有引用这个道具。'));
  } else {
    const refList = el('div', { class: 'ref-list' });
    for (const ref of itemRefs) {
      const item = el('div', { class: 'ref-item' });
      const source = ref.nodeId ? ref.nodeId : `道具 ${ref.itemId}`;
      item.append(
        el('span', { class: 'ri-node' }, source),
        el('span', { class: 'ri-where', title: ref.detail || ref.where }, ref.where + (ref.detail ? ` · ${ref.detail}` : '')),
      );
      item.addEventListener('click', () => {
        if (ref.nodeId) {
          const m = String(ref.where || '').match(/^choices\[(\d+)\]/);
          openNodeSection(ref.nodeId, ref.section || 'basic', m ? Number(m[1]) : undefined);
        } else if (ref.itemId) {
          const idx = itemList().findIndex(it => it.id === ref.itemId);
          if (idx >= 0) {
            state.selectedItemIndex = idx;
            renderItemsView();
          }
        }
      });
      refList.append(item);
    }
    refsSec.append(refList);
  }
  main.append(refsSec);
}

function addItem() {
  const used = new Set(itemList().map(item => item.id));
  let id = 1;
  while (used.has(String(id))) id++;
  itemList().push({ id: String(id), type: '物品', name: '新道具', desc: '' });
  state.selectedItemIndex = itemList().length - 1;
  markItemsDirty('新增道具');
  renderItemsView();
}

async function saveItems() {
  if (!state.loaded || !state.itemsDirty) return true;
  const endActivity = beginActivity('保存道具表…');
  try {
    validateItemsData(state.itemsData);
    let result = null;
    if (state.staticMode) {
      if (state.currentScriptId) updateStaticScript(state.currentScriptId, { items: state.itemsData });
      else localStorage.setItem(STATIC_ITEMS_KEY, JSON.stringify({ data: state.itemsData, savedAt: new Date().toISOString() }));
      setStatus('道具表已保存到浏览器本地');
    } else {
      result = await fetchJSON('/api/items', { method: 'POST', body: { data: state.itemsData } });
      setStatus(`已保存到 ${result.path}`);
    }
    state.itemsDirty = false;
    state.savedItemsJson = JSON.stringify(state.itemsData);
    updateChrome();
    $('#btnItemSave')?.classList.remove('primary');
    toast(state.staticMode ? '道具表已保存到浏览器本地；导出可下载 items.json' : `已保存 ${result?.path || 'items.json'}`, 'ok');
    return true;
  } catch (err) {
    setStatus('道具表保存失败');
    toast(`保存道具表失败：${err.message}`, 'err');
    return false;
  } finally {
    endActivity();
  }
}

async function importItemsFile(file) {
  if (!file) return;
  try {
    let text = await file.text();
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    state.itemsData = validateItemsData(JSON.parse(text));
    state.selectedItemIndex = state.itemsData.items.length ? 0 : -1;
    markItemsDirty('导入 items.json');
    renderItemsView();
    toast(`已导入 ${state.itemsData.items.length} 件道具`, 'ok');
  } catch (err) {
    toast(`导入 items.json 失败：${err.message}`, 'err');
  }
}

function exportItems() {
  try {
    const text = serializeForExport(state.itemsData);
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json;charset=utf-8' }));
    const link = el('a', { href: url, download: 'items.json' });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast('已下载 items.json', 'ok');
  } catch (err) {
    toast(`导出 items.json 失败：${err.message}`, 'err');
  }
}

function extractConditionVars(expr) {
  const out = [];
  const re = /(^|[^A-Za-z0-9_-])([A-Za-z_][A-Za-z0-9_]*)\s*(?:==|!=|>=|<=|>|<)/g;
  let m;
  while ((m = re.exec(String(expr || '')))) out.push(m[2]);
  return out;
}

/* --------------------------------------------------------- plot data utils */

function stripDirectives(raw) {
  // #(par,变量) 是正文占位块，不算要剥走的指令
  return String(raw || '').replace(/[#@]\((?!\s*par\s*,)[^)]*\)\s?/g, '');
}

function readableRaw(raw) {
  return stripDirectives(raw).replace(/'/g, '').replace(/[#@]\(\s*par\s*,\s*([^)]*)\)/g, '{$1}').trim();
}

function nodeTextPreview(node, maxLen = 110) {
  const sources = [];
  if (Array.isArray(node.text)) {
    for (let i = 0; i + 1 < node.text.length; i += 2) sources.push(node.text[i]);
  }
  for (const rt of (Array.isArray(node.random_texts) ? node.random_texts : [])) {
    if (rt && Array.isArray(rt.text)) {
      for (let i = 0; i + 1 < rt.text.length; i += 2) sources.push(rt.text[i]);
    }
  }
  for (const raw of sources) {
    const text = readableRaw(raw);
    if (text) return text.length > maxLen ? text.slice(0, maxLen) + '…' : text;
  }
  return '';
}

function hasGameDirectiveInText(text) {
  return Array.isArray(text) && text.some(s => /[#@]\(sgm(?:,|\))/i.test(String(s)));
}

function isEndingNode(node) {
  return !Array.isArray(node.choices) || node.choices.length === 0;
}

function hasAutoChoice(node) {
  if (!Array.isArray(node.choices)) return false;
  return node.choices.some(c => c && c.to_id && !String(c.text || '').trim());
}

function rawParts(raw) {
  const parts = [];
  // #(par,变量名) 是正文里的变量占位块（不是剥走的指令），当正文块处理，跟拼音块按顺序配对
  const re = /([#@]\((?!\s*par\s*,)[^)]*\))( ?)/g;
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
  // 游戏里 #(par,变量) 自成一块正文：拆成独立 token，跟前后正文块分开
  const out = [];
  for (const token of tokens) {
    if (!/[#@]\(\s*par\s*,/.test(token)) { out.push(token); continue; }
    const re = /[#@]\(\s*par\s*,[^)]*\)/g;
    let last = 0;
    let m;
    let matched = false;
    while ((m = re.exec(token))) {
      matched = true;
      if (m.index > last) out.push(token.slice(last, m.index));
      out.push(m[0]);
      last = m.index + m[0].length;
    }
    if (!matched) out.push(token);
    else if (last < token.length) out.push(token.slice(last));
  }
  return out;
}

function flattenRawTokens(raw) {
  const tokens = [];
  for (const part of rawParts(raw)) {
    if (part.type === 'dir') continue;
    tokens.push(...textTokensInPart(part.raw));
  }
  return tokens;
}

function codeTokenList(code) {
  const s = String(code ?? '');
  return s === '' ? [] : s.split("'");
}

function tokenStats(raw, code) {
  const rawCount = flattenRawTokens(raw).length;
  const codeCount = codeTokenList(code).length;
  return { rawCount, codeCount, mismatch: rawCount !== codeCount };
}

function cellTextTokens(raw) {
  return flattenRawTokens(raw);
}

/* --------------------------------------------------------- static mode (GitHub Pages) */

let pyodideReadyPromise = null;
let pyodideHandler = null;

function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const existing = document.querySelector(`script[data-dyn-src="${src}"]`);
    if (existing) {
      if (existing.dataset.loaded === '1') { resolve(); return; }
      existing.addEventListener('load', () => resolve(), { once: true });
      existing.addEventListener('error', () => reject(new Error(`加载脚本失败：${src}`)), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = src;
    s.dataset.dynSrc = src;
    s.addEventListener('load', () => { s.dataset.loaded = '1'; resolve(); }, { once: true });
    s.addEventListener('error', () => reject(new Error(`加载脚本失败：${src}`)), { once: true });
    document.head.append(s);
  });
}

async function detectMode() {
  try {
    const res = await fetch('/api/health', { cache: 'no-store' });
    if (res.ok) {
      const data = await res.json().catch(() => null);
      if (data && data.ok) {
        state.staticMode = false;
        state.scriptMode = data.scriptMode !== false;
        return;
      }
    }
  } catch (e) { /* 无后端时按静态模式处理 */ }
  state.staticMode = true;
  state.scriptMode = true;
}

function blankPlotData() { return { start_node: '', nodes: {} }; }
function blankItemsData() { return { items: [] }; }
function blankMusicData() { return { tracks: [], default_track: 0 }; }
function blankAchData() { return { achievements: [] }; }

function makeScriptId() {
  return 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function normalizePlotData(data) {
  const out = data && typeof data === 'object' && !Array.isArray(data) ? { ...data } : blankPlotData();
  if (!out.nodes || typeof out.nodes !== 'object' || Array.isArray(out.nodes)) out.nodes = {};
  if (!out.start_node || typeof out.start_node !== 'string') out.start_node = Object.keys(out.nodes)[0] || '';
  return out;
}

function readScriptStore() {
  try {
    const raw = localStorage.getItem(SCRIPTS_KEY);
    if (raw) {
      const obj = JSON.parse(raw);
      if (obj && typeof obj === 'object' && obj.scripts && typeof obj.scripts === 'object' && !Array.isArray(obj.scripts)) {
        const activeId = typeof obj.activeId === 'string' && obj.scripts[obj.activeId] ? obj.activeId : null;
        return { version: 1, activeId, scripts: obj.scripts };
      }
    }
  } catch (e) { /* ignore */ }
  return { version: 1, activeId: null, scripts: {} };
}

function writeScriptStore(store) {
  localStorage.setItem(SCRIPTS_KEY, JSON.stringify(store));
}

function readScriptTrash() {
  try {
    const raw = localStorage.getItem(SCRIPT_TRASH_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return Array.isArray(arr) ? arr.filter(it => it && typeof it === 'object' && it.record && typeof it.id === 'string') : [];
  } catch (e) { return []; }
}

function writeScriptTrash(list) {
  try { localStorage.setItem(SCRIPT_TRASH_KEY, JSON.stringify(list.slice(0, 10))); } catch (e) { /* ignore */ }
}

async function listScriptTrash() {
  if (state.staticMode) {
    return readScriptTrash().map(it => ({
      trashName: it.id,
      id: it.id,
      name: it.name || it.id,
      deletedAt: it.deletedAt || '',
      nodeCount: Object.keys(it.record.plot && it.record.plot.nodes ? it.record.plot.nodes : {}).length,
    }));
  }
  const res = await fetchJSON('/api/scripts/trash');
  return Array.isArray(res.items) ? res.items : [];
}

async function restoreScript(trashName) {
  if (state.staticMode) {
    const trash = readScriptTrash();
    const item = trash.find(it => it.id === trashName);
    if (!item) throw new Error('回收站条目不存在');
    const store = readScriptStore();
    if (store.scripts[item.id]) throw new Error('同名脚本已存在，无法恢复');
    store.scripts[item.id] = item.record;
    writeScriptStore(store);
    writeScriptTrash(trash.filter(it => it.id !== trashName));
    return { id: item.id, name: item.name || item.record.name || item.id };
  }
  const res = await fetchJSON('/api/scripts/restore', { method: 'POST', body: { trashName } });
  return { id: res.script?.id || '', name: res.script?.name || '' };
}

function staticScriptList(store = readScriptStore()) {
  return Object.values(store.scripts).map(rec => ({
    id: rec.id,
    name: rec.name || '未命名脚本',
    createdAt: rec.createdAt || '',
    updatedAt: rec.updatedAt || '',
    nodeCount: Object.keys(rec.plot && rec.plot.nodes ? rec.plot.nodes : {}).length,
  }));
}

function migrateLegacyStaticStore() {
  const store = readScriptStore();
  if (Object.keys(store.scripts).length) return store;
  let plotSaved = null;
  try { plotSaved = JSON.parse(localStorage.getItem(STATIC_PLOT_KEY) || 'null'); } catch (e) { /* ignore */ }
  if (!plotSaved || !plotSaved.data) return store;
  let items = null, music = null, ach = null, ws = null;
  try { items = JSON.parse(localStorage.getItem(STATIC_ITEMS_KEY) || 'null'); } catch (e) { /* ignore */ }
  try { music = JSON.parse(localStorage.getItem(STATIC_MUSIC_KEY) || 'null'); } catch (e) { /* ignore */ }
  try { ach = JSON.parse(localStorage.getItem(STATIC_ACH_KEY) || 'null'); } catch (e) { /* ignore */ }
  try { ws = JSON.parse(localStorage.getItem(STATIC_WORKSPACE_KEY) || 'null'); } catch (e) { /* ignore */ }
  const id = makeScriptId();
  const now = new Date().toISOString();
  store.scripts[id] = {
    id,
    name: '默认脚本',
    createdAt: now,
    updatedAt: now,
    plot: plotSaved.data,
    items: items && items.data ? items.data : blankItemsData(),
    music: music && music.data ? music.data : blankMusicData(),
    achievements: ach && ach.data ? ach.data : blankAchData(),
    workspace: ws && typeof ws === 'object'
      ? { layout: ws.layout && typeof ws.layout === 'object' ? ws.layout : {}, varMeta: ws.varMeta && typeof ws.varMeta === 'object' ? ws.varMeta : {} }
      : { layout: {}, varMeta: {} },
  };
  store.activeId = id;
  writeScriptStore(store);
  return store;
}

function activeStaticScript() {
  const store = readScriptStore();
  return store.activeId ? store.scripts[store.activeId] || null : null;
}

function updateStaticScript(id, patch) {
  if (!id) return;
  const store = readScriptStore();
  const rec = store.scripts[id];
  if (!rec) return;
  Object.assign(rec, patch, { updatedAt: new Date().toISOString() });
  writeScriptStore(store);
}

function writeStaticWorkspace() {
  if (!state.staticMode) return;
  if (state.currentScriptId) {
    updateStaticScript(state.currentScriptId, { workspace: { layout: state.layout, varMeta: state.varMeta } });
  }
}

async function fetchExampleBundle() {
  const files = { plot: 'plot.json', items: 'items.json', music: 'music.json', achievements: 'achievements.json' };
  const out = {};
  for (const [key, file] of Object.entries(files)) {
    const res = await fetch(new URL(`example/${file}`, SCRIPT_BASE_URL), { cache: 'no-store' });
    if (!res.ok) throw new Error(`无法读取示例 ${file}（HTTP ${res.status}）`);
    out[key] = await res.json();
  }
  return out;
}

function updatePathUI() {
  const pathEl = $('#filePath');
  if (pathEl) {
    if (state.scriptMode) {
      if (state.loaded && state.scriptName) {
        pathEl.textContent = state.staticMode ? `${state.scriptName} · 浏览器本地` : `${state.scriptName} · 本地数据`;
      } else {
        pathEl.textContent = state.staticMode ? '未打开脚本 · 浏览器本地' : '未打开脚本';
      }
    } else if (state.staticMode) {
      pathEl.textContent = state.path || 'plot.json';
    } else {
      pathEl.textContent = state.path;
    }
  }
  const refreshBtn = $('#btnRefresh');
  if (refreshBtn) refreshBtn.title = state.staticMode ? '重新加载（浏览器本地）' : '从磁盘重新加载';
  for (const id of ['#btnNewScript', '#btnOpenScript']) {
    const btn = $(id);
    if (btn) btn.classList.toggle('hidden', !state.scriptMode);
  }
  renderScriptTabs();
}

function ensurePyodide() {
  if (pyodideReadyPromise) return pyodideReadyPromise;
  pyodideReadyPromise = (async () => {
    if (typeof window.loadPyodide !== 'function') await loadScriptOnce(PYODIDE_CDN + 'pyodide.js');
    const pyodide = await window.loadPyodide({ indexURL: PYODIDE_CDN });
    await pyodide.loadPackage('micropip');
    const micropip = pyodide.pyimport('micropip');
    for (const rel of PYODIDE_WHEELS) {
      await micropip.install(new URL(rel, SCRIPT_BASE_URL).href);
    }
    const pyRes = await fetch(new URL('py/tokenizer.py', SCRIPT_BASE_URL), { cache: 'no-store' });
    if (!pyRes.ok) throw new Error(`无法读取分词引擎脚本（HTTP ${pyRes.status}）`);
    pyodide.FS.writeFile('/home/pyodide/tokenizer.py', await pyRes.text());
    pyodide.runPython(`
import sys
if '/home/pyodide' not in sys.path:
    sys.path.insert(0, '/home/pyodide')
import tokenizer
tokenizer._prepare_pinyin()
tokenizer._jieba_cut('预热')
handle_request = tokenizer.handle_request
`);
    pyodideHandler = pyodide.globals.get('handle_request');
    window.__plotEditorPyodide = pyodide;
    return pyodide;
  })().catch((err) => {
    pyodideReadyPromise = null;
    throw err;
  });
  return pyodideReadyPromise;
}

async function staticPinyinRequest(body) {
  const prevStatus = $('#statusText') ? $('#statusText').textContent : '';
  const endActivity = beginActivity('正在加载分词 / 拼音引擎（首次需要数秒）…');
  try {
    await ensurePyodide();
    setStatus('正在生成分词 / 拼音…');
    const res = JSON.parse(pyodideHandler(JSON.stringify(body || {})));
    if (!res.ok) throw new Error(res.error || '生成拼音失败');
    return res;
  } finally {
    endActivity();
    if (!statusActivityCount && prevStatus) setStatus(prevStatus);
  }
}

/* --------------------------------------------------------- workspace API */

let workspaceSaveTimer = 0;

async function saveWorkspaceNow() {
  if (workspaceSaveTimer) {
    clearTimeout(workspaceSaveTimer);
    workspaceSaveTimer = 0;
  }
  if (!state.loaded) return;
  if (state.staticMode) {
    writeStaticWorkspace();
    return;
  }
  try {
    await fetch('/api/workspace', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ layout: state.layout, varMeta: state.varMeta }),
    });
  } catch (e) {
    // 工作区只是布局与变量说明，网络失败不打断编辑
  }
}

function cancelScheduledWorkspaceSave() {
  if (workspaceSaveTimer) {
    clearTimeout(workspaceSaveTimer);
    workspaceSaveTimer = 0;
  }
}

function scheduleWorkspaceSave() {
  if (workspaceSaveTimer) clearTimeout(workspaceSaveTimer);
  workspaceSaveTimer = setTimeout(() => {
    workspaceSaveTimer = 0;
    saveWorkspaceNow();
  }, 500);
}

/* --------------------------------------------------------- layout & view */

function estimateCardHeight(node) {
  let h = 35;
  const hasMeta = (Array.isArray(node.effects) && node.effects.length)
    || collectParDirectiveVars(nodeTextSnippets(node)).length
    || (Array.isArray(node.random_texts) && node.random_texts.length) || node.hide_bar;
  if (hasMeta) h += 24;
  h += 42;
  const choices = Array.isArray(node.choices) ? node.choices.length : 0;
  if (choices) h += choices * 22 + 9;
  return Math.max(92, h);
}

function computeAutoLayout() {
  const ids = nodeIds();
  const result = {};
  if (!ids.length) return result;
  const nodes = state.data.nodes;
  const start = nodes[state.data.start_node] ? state.data.start_node : ids[0];
  const level = new Map();
  const discovery = new Map();
  const queue = [start];
  level.set(start, 0);
  discovery.set(start, 0);
  let disc = 1;
  while (queue.length) {
    const cur = queue.shift();
    const node = nodes[cur];
    const choices = Array.isArray(node.choices) ? node.choices : [];
    for (const c of choices) {
      if (!c || !c.to_id) continue;
      const nxt = c.to_id;
      if (!nodes[nxt] || level.has(nxt)) continue;
      level.set(nxt, level.get(cur) + 1);
      discovery.set(nxt, disc++);
      queue.push(nxt);
    }
  }
  let maxLevel = 0;
  for (const lv of level.values()) maxLevel = Math.max(maxLevel, lv);
  for (const id of ids) {
    if (!level.has(id)) {
      level.set(id, maxLevel + 1);
      discovery.set(id, disc++);
    }
  }
  const byLevel = new Map();
  for (const id of ids) {
    const lv = level.get(id);
    if (!byLevel.has(lv)) byLevel.set(lv, []);
    byLevel.get(lv).push(id);
  }
  const parents = new Map(ids.map(id => [id, []]));
  for (const id of ids) {
    const node = nodes[id];
    const choices = Array.isArray(node.choices) ? node.choices : [];
    for (const c of choices) {
      if (!c || !c.to_id || !nodes[c.to_id]) continue;
      const to = c.to_id;
      if (to !== id && level.get(to) === level.get(id) + 1) parents.get(to).push(id);
    }
  }
  const order = new Map();
  for (const [lv, list] of [...byLevel.entries()].sort((a, b) => a[0] - b[0])) {
    if (lv > 0) {
      const prevOrder = order; // 上一层的顺序已写入 order
      list.sort((a, b) => {
        const pa = parents.get(a).filter(p => level.get(p) === lv - 1);
        const pb = parents.get(b).filter(p => level.get(p) === lv - 1);
        const avg = (arr) => arr.length ? arr.reduce((s, p) => s + (prevOrder.get(p) ?? 0), 0) / arr.length : 9999;
        const da = avg(pa), db = avg(pb);
        if (da !== db) return da - db;
        return (discovery.get(a) ?? 0) - (discovery.get(b) ?? 0);
      });
    } else {
      list.sort((a, b) => (discovery.get(a) ?? 0) - (discovery.get(b) ?? 0));
    }
    list.forEach((id, idx) => order.set(id, idx));
  }
  const levelsSorted = [...byLevel.keys()].sort((a, b) => a - b);
  for (const lv of levelsSorted) {
    const x = 60 + lv * 320;
    let y = 60;
    for (const id of byLevel.get(lv)) {
      result[id] = { x, y };
      y += estimateCardHeight(nodes[id]) + 38;
    }
  }
  return result;
}

function validPos(p) {
  return p && typeof p.x === 'number' && typeof p.y === 'number' && Number.isFinite(p.x) && Number.isFinite(p.y);
}

function ensurePositions(force = false) {
  const ids = nodeIds();
  const missing = ids.filter(id => !validPos(state.layout[id]));
  let changed = false;
  for (const key of Object.keys(state.layout)) {
    if (!state.data.nodes[key]) { delete state.layout[key]; changed = true; }
  }
  if (!missing.length && !force) {
    if (changed) scheduleWorkspaceSave();
    return changed;
  }
  const auto = (force || $('#chkAutoLayout').checked) ? computeAutoLayout() : null;
  ids.forEach((id, idx) => {
    if (!force && !missing.includes(id)) return;
    if (auto && auto[id]) state.layout[id] = { ...auto[id] };
    else state.layout[id] = { x: 60 + (idx % 8) * 300, y: 60 + Math.floor(idx / 8) * 230 };
    changed = true;
  });
  if (changed) scheduleWorkspaceSave();
  return changed;
}

let appliedView = null;
let viewTarget = null;

function updateZoomReadout() {
  const label = $('#zoomLabel');
  if (label) label.textContent = `${Math.round(currentViewTarget().k * 100)}%`;
  updatePanelZoomUI();
}

function applyTransform(force = false) {
  const world = $('#treeWorld');
  const { x, y, k } = state.view;
  if (!force && appliedView && appliedView.x === x && appliedView.y === y && appliedView.k === k) return;
  appliedView = { x, y, k };
  // 统一用变换矩阵做树缩放，避免 CSS zoom 触发的整棵树重排；静止后浏览器会按当前比例重新栅格化
  world.style.zoom = '';
  world.style.left = '0px';
  world.style.top = '0px';
  world.style.transform = `translate(${x}px, ${y}px) scale(${k})`;
  updateZoomReadout();
}

let viewportSize = null;
function refreshViewportSize() {
  const host = $('#treeViewport');
  if (!host) return null;
  viewportSize = { w: host.clientWidth, h: host.clientHeight };
  return viewportSize;
}

function getViewportSize() {
  if (!viewportSize) refreshViewportSize();
  return viewportSize || { w: 1000, h: 700 };
}

let viewRaf = 0;
function scheduleViewRender() {
  if (viewRaf) return;
  viewRaf = requestAnimationFrame(() => {
    viewRaf = 0;
    applyTransform();
    renderMinimap();
  });
}

/* --------------------------------------------------------- zoom animation */

const VIEW_ZOOM_MIN = 0.12;
const VIEW_ZOOM_MAX = 2.6;
const VIEW_ZOOM_TAU_MS = 45;

let viewZoomRaf = 0;
let viewZoomLastTs = 0;

function currentViewTarget() {
  return viewTarget || state.view;
}

function getViewTarget() {
  if (!viewTarget) viewTarget = { x: state.view.x, y: state.view.y, k: state.view.k };
  return viewTarget;
}

function cancelViewAnimation() {
  const hadTarget = Boolean(viewTarget);
  if (viewZoomRaf) { cancelAnimationFrame(viewZoomRaf); viewZoomRaf = 0; }
  viewZoomLastTs = 0;
  viewTarget = null;
  if (hadTarget) applyTransform(true);
}

function stepViewZoomAnimation(ts) {
  viewZoomRaf = 0;
  if (!viewTarget) { viewZoomLastTs = 0; return; }
  const dt = viewZoomLastTs ? Math.min(64, Math.max(1, ts - viewZoomLastTs)) : 16.7;
  viewZoomLastTs = ts;
  const t = 1 - Math.exp(-dt / VIEW_ZOOM_TAU_MS);
  const dx = viewTarget.x - state.view.x;
  const dy = viewTarget.y - state.view.y;
  const dk = viewTarget.k - state.view.k;
  const done = Math.abs(dk) < 0.001 && Math.abs(dx) < 0.1 && Math.abs(dy) < 0.1;
  if (done) {
    state.view.x = viewTarget.x;
    state.view.y = viewTarget.y;
    state.view.k = viewTarget.k;
    viewTarget = null;
    viewZoomLastTs = 0;
  } else {
    state.view.x += dx * t;
    state.view.y += dy * t;
    state.view.k += dk * t;
  }
  applyTransform();
  renderMinimap();
  if (!done) viewZoomRaf = requestAnimationFrame(stepViewZoomAnimation);
}

function ensureViewZoomAnimation() {
  if (viewZoomRaf) return;
  viewZoomLastTs = 0;
  viewZoomRaf = requestAnimationFrame(stepViewZoomAnimation);
}

function panViewBy(dx, dy) {
  if (!dx && !dy) return;
  state.view.x += dx;
  state.view.y += dy;
  if (viewTarget) { viewTarget.x += dx; viewTarget.y += dy; }
  scheduleViewRender();
}

let minimapRaf = 0;
function scheduleMinimapRender() {
  if (minimapRaf) return;
  minimapRaf = requestAnimationFrame(() => {
    minimapRaf = 0;
    renderMinimap();
  });
}

const COLLAPSED_NODES_KEY = 'plotEditorCollapsedNodes';

function loadCollapsedNodes() {
  try {
    const raw = JSON.parse(localStorage.getItem(COLLAPSED_NODES_KEY) || '[]');
    if (Array.isArray(raw)) return new Set(raw.filter(id => typeof id === 'string' && id));
  } catch (e) { /* ignore broken collapse state */ }
  return new Set();
}

function saveCollapsedNodes() {
  try { localStorage.setItem(COLLAPSED_NODES_KEY, JSON.stringify([...state.collapsedNodes])); } catch (e) { /* ignore */ }
}

function pruneCollapsedNodes() {
  const nodes = state.data.nodes || {};
  let changed = false;
  for (const id of [...state.collapsedNodes]) {
    if (!nodes[id]) { state.collapsedNodes.delete(id); changed = true; }
  }
  if (changed) saveCollapsedNodes();
  return changed;
}

function nodeCanReach(fromId, targetId) {
  const nodes = state.data.nodes || {};
  if (fromId === targetId) return Boolean(nodes[fromId]);
  const seen = new Set([fromId]);
  const queue = [fromId];
  for (let qi = 0; qi < queue.length; qi++) {
    const node = nodes[queue[qi]];
    if (!node || !Array.isArray(node.choices)) continue;
    for (const c of node.choices) {
      const t = c && c.to_id;
      if (!t || !nodes[t] || seen.has(t)) continue;
      if (t === targetId) return true;
      seen.add(t);
      queue.push(t);
    }
  }
  return false;
}

function isNodeTodo(node) {
  if (!node) return false;
  const t = node.todo;
  return t === true || (typeof t === 'string' && t.trim() !== '');
}

function nodeTodoText(node) {
  if (!node) return '';
  if (typeof node.todo === 'string') return node.todo.trim();
  return node.todo === true ? '待办' : '';
}

function todoNodeIds() {
  return nodeIds().filter(id => isNodeTodo(getNode(id)));
}

function notifyTodoChanged() {
  try {
    if (window.PlotKernel && typeof window.PlotKernel.emitSync === 'function') {
      window.PlotKernel.emitSync('editor/todo-changed', {});
    }
  } catch (err) { /* ignore */ }
  if (typeof renderTodoView === 'function') renderTodoView();
  if (typeof updateTodoTabBadge === 'function') updateTodoTabBadge();
}

function setNodeTodo(id, value, opts = {}) {
  const node = getNode(id);
  if (!node) return false;
  const before = JSON.stringify(node.todo === undefined ? null : node.todo);
  if (value === false || value === null || value === undefined) {
    delete node.todo;
  } else if (typeof value === 'string') {
    const text = value.trim();
    node.todo = text || true;
  } else {
    node.todo = true;
  }
  const after = JSON.stringify(node.todo === undefined ? null : node.todo);
  if (before === after) return false;
  markDirty(opts.label || '编辑 TO-DO');
  scheduleWorkspaceSave();
  scheduleValidate();
  scheduleTreeRender();
  notifyTodoChanged();
  if (state.selectedId === id) renderInspector();
  return true;
}

function setNodesTodo(ids, value, opts = {}) {
  let changed = false;
  for (const id of (Array.isArray(ids) ? ids : [])) {
    const node = getNode(id);
    if (!node) continue;
    const before = JSON.stringify(node.todo === undefined ? null : node.todo);
    if (value === false || value === null || value === undefined) {
      delete node.todo;
    } else if (typeof value === 'string') {
      const text = value.trim();
      node.todo = text || true;
    } else {
      node.todo = true;
    }
    const after = JSON.stringify(node.todo === undefined ? null : node.todo);
    if (before !== after) changed = true;
  }
  if (!changed) return false;
  markDirty(opts.label || (value ? '标记 TO-DO' : '取消 TO-DO'));
  scheduleWorkspaceSave();
  scheduleValidate();
  scheduleTreeRender();
  notifyTodoChanged();
  renderInspector();
  return true;
}

function clearAllTodos(opts = {}) {
  const ids = todoNodeIds();
  if (!ids.length) return 0;
  for (const id of ids) {
    const node = getNode(id);
    if (node) delete node.todo;
  }
  markDirty(opts.label || '清除全部 TO-DO');
  scheduleWorkspaceSave();
  scheduleValidate();
  scheduleTreeRender();
  notifyTodoChanged();
  renderInspector();
  return ids.length;
}

function buildTodoInspectorField(node) {
  const field = el('div', { class: 'field todo-field' });
  field.append(el('label', null, 'TO-DO 备注（留空表示仅标记）'));
  const input = el('input', {
    id: 'todo-input',
    type: 'text',
    value: typeof node.todo === 'string' ? node.todo : '',
    placeholder: '写一条待办备注；留空表示仅标记为 TO-DO',
    'data-native-undo': true,
  });
  input.addEventListener('input', () => {
    const raw = input.value;
    if (raw.trim()) node.todo = raw;
    else if (isNodeTodo(node)) node.todo = true;
    else delete node.todo;
    markDirty('编辑 TO-DO 备注');
    scheduleTreeRender();
    scheduleValidate();
  });
  input.addEventListener('change', () => notifyTodoChanged());
  field.append(input);
  return field;
}

function nodeFilterState() {
  if (!state.nodeFilter || typeof state.nodeFilter !== 'object') {
    state.nodeFilter = { text: '', type: 'all', issue: 'all' };
  }
  return state.nodeFilter;
}

function nodeFilterActive() {
  const f = nodeFilterState();
  return Boolean(String(f.text || '').trim() || (f.type && f.type !== 'all') || (f.issue && f.issue !== 'all'));
}

function nodeFilterHaystack(id, node) {
  const parts = [id, nodeTextPreview(node, 400)];
  if (node && typeof node.todo === 'string') parts.push(node.todo);
  if (node && Array.isArray(node.random_texts)) {
    for (const rt of node.random_texts) {
      if (rt && Array.isArray(rt.text)) {
        for (let i = 0; i + 1 < rt.text.length; i += 2) parts.push(String(rt.text[i] ?? ''));
      }
    }
  }
  if (node && Array.isArray(node.choices)) {
    for (const c of node.choices) {
      if (c && typeof c === 'object') {
        if (c.text) parts.push(String(c.text));
        if (c.condition) parts.push(String(c.condition));
      }
    }
  }
  for (const name of collectParDirectiveVars(nodeTextSnippets(node || {}))) parts.push(`#(par,${name})`);
  return parts.join('\n').toLowerCase();
}

function nodeMatchesFilter(id, node) {
  if (!nodeFilterActive()) return true;
  const f = nodeFilterState();
  const text = String(f.text || '').trim().toLowerCase();
  if (text && !nodeFilterHaystack(id, node).includes(text)) return false;
  const type = f.type || 'all';
  if (type === 'todo' && !isNodeTodo(node)) return false;
  if (type === 'random' && !(Array.isArray(node.random_texts) && node.random_texts.length)) return false;
  if (type === 'choices' && !(Array.isArray(node.choices) && node.choices.length)) return false;
  if (type === 'ending' && !isEndingNode(node)) return false;
  const issueMode = f.issue || 'all';
  const nodeIss = state.nodeIssues && state.nodeIssues.get(id);
  if (issueMode === 'error' && !(nodeIss && nodeIss.errors)) return false;
  if (issueMode === 'warning' && !(nodeIss && nodeIss.warnings)) return false;
  if (type === 'issue' && !(nodeIss && ((nodeIss.errors || 0) + (nodeIss.warnings || 0) > 0))) return false;
  return true;
}

function updateFilterUI() {
  const active = nodeFilterActive();
  const f = nodeFilterState();
  const total = nodeIds().length;
  const shown = state.visibleIds ? state.visibleIds.size : 0;
  const btn = $('#btnFilter');
  if (btn) {
    btn.classList.toggle('active', active);
    btn.textContent = active ? `筛选 (${shown})` : '筛选';
    btn.title = active ? '筛选已启用：仅显示匹配条件的节点' : '筛选节点（仅显示匹配条件的节点）';
  }
  const meta = $('#filterMeta');
  if (meta) meta.textContent = active ? `仅显示 ${shown} / ${total} 个节点` : `共 ${total} 个节点`;
  const input = $('#filterInput');
  if (input && document.activeElement !== input) input.value = f.text || '';
  const typeSel = $('#filterType');
  if (typeSel) typeSel.value = f.type || 'all';
  const issueSel = $('#filterIssue');
  if (issueSel) issueSel.value = f.issue || 'all';
  const clearBtn = $('#btnFilterClear');
  if (clearBtn) clearBtn.disabled = !active;
}

function clearNodeFilter() {
  state.nodeFilter = { text: '', type: 'all', issue: 'all' };
  const input = $('#filterInput');
  if (input) input.value = '';
  const typeSel = $('#filterType');
  if (typeSel) typeSel.value = 'all';
  const issueSel = $('#filterIssue');
  if (issueSel) issueSel.value = 'all';
  renderTree();
  updateFilterUI();
}

function toggleFilterPanel(force) {
  const panel = $('#filterPanel');
  if (!panel) return;
  const show = typeof force === 'boolean' ? force : panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !show);
  updateFilterUI();
  if (show) {
    const input = $('#filterInput');
    if (input) input.focus();
  }
}

function computeTreeVisibility() {
  const ids = nodeIds();
  const idSet = new Set(ids);
  const nodes = state.data.nodes || {};
  const roots = [];
  const covered = new Set();
  const coverFrom = (start) => {
    if (!idSet.has(start) || covered.has(start)) return;
    covered.add(start);
    const queue = [start];
    for (let qi = 0; qi < queue.length; qi++) {
      const node = nodes[queue[qi]];
      if (!node || !Array.isArray(node.choices)) continue;
      for (const c of node.choices) {
        const t = c && c.to_id;
        if (!t || !idSet.has(t) || covered.has(t)) continue;
        covered.add(t);
        queue.push(t);
      }
    }
  };
  const addRoot = (seed) => {
    if (!idSet.has(seed) || covered.has(seed)) return;
    roots.push(seed);
    coverFrom(seed);
  };
  const start = nodes[state.data.start_node] ? state.data.start_node : null;
  if (start) addRoot(start);
  for (const id of ids) addRoot(id);
  const visible = new Set();
  const queue = [];
  for (const r of roots) {
    if (visible.has(r)) continue;
    visible.add(r);
    queue.push(r);
  }
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    if (state.collapsedNodes.has(cur)) continue;
    const node = nodes[cur];
    if (!node || !Array.isArray(node.choices)) continue;
    for (const c of node.choices) {
      const t = c && c.to_id;
      if (!t || !idSet.has(t) || visible.has(t)) continue;
      visible.add(t);
      queue.push(t);
    }
  }
  if (nodeFilterActive()) {
    const filtered = new Set();
    for (const id of ids) {
      const node = nodes[id];
      if (node && nodeMatchesFilter(id, node)) filtered.add(id);
    }
    const filteredHidden = new Set();
    for (const id of ids) if (!filtered.has(id)) filteredHidden.add(id);
    return { visible: filtered, hidden: filteredHidden, roots };
  }
  const hidden = new Set();
  for (const id of ids) if (!visible.has(id)) hidden.add(id);
  return { visible, hidden, roots };
}

function revealNode(id) {
  if (!id || !getNode(id)) return false;
  if (nodeFilterActive() && !nodeMatchesFilter(id, getNode(id))) {
    state.nodeFilter = { text: '', type: 'all', issue: 'all' };
    const input = $('#filterInput');
    if (input) input.value = '';
    const typeSel = $('#filterType');
    if (typeSel) typeSel.value = 'all';
    const issueSel = $('#filterIssue');
    if (issueSel) issueSel.value = 'all';
    renderTree();
    updateFilterUI();
    return true;
  }
  if (!state.collapsedNodes.size) return false;
  const { hidden } = computeTreeVisibility();
  if (!hidden.has(id)) return false;
  let changed = false;
  for (const cid of [...state.collapsedNodes]) {
    if (!getNode(cid)) { state.collapsedNodes.delete(cid); changed = true; continue; }
    if (cid === id || nodeCanReach(cid, id)) {
      state.collapsedNodes.delete(cid);
      changed = true;
    }
  }
  if (!changed) return false;
  saveCollapsedNodes();
  renderTree();
  return true;
}

function toggleNodeCollapse(id) {
  if (!getNode(id)) return;
  const collapsing = !state.collapsedNodes.has(id);
  const beforeHidden = state.hiddenIds ? state.hiddenIds.size : 0;
  if (collapsing) state.collapsedNodes.add(id);
  else state.collapsedNodes.delete(id);
  saveCollapsedNodes();
  renderTree();
  const afterHidden = state.hiddenIds ? state.hiddenIds.size : 0;
  if (state.selectedId && !state.visibleIds.has(state.selectedId)) selectNode(id);
  else drawEdges();
  if (collapsing) {
    const n = Math.max(0, afterHidden - beforeHidden);
    statusNotice(n ? `已折叠 ${id}，同时隐藏 ${n} 个无法从其他节点到达的子节点` : `已折叠 ${id}`, 'ok');
  } else {
    const n = Math.max(0, beforeHidden - afterHidden);
    statusNotice(n ? `已展开 ${id}，恢复 ${n} 个节点` : `已展开 ${id}`, 'ok');
  }
}

function expandAllCollapsedNodes() {
  if (!state.collapsedNodes.size) { statusNotice('没有折叠的节点'); return; }
  state.collapsedNodes.clear();
  saveCollapsedNodes();
  renderTree();
  statusNotice('已展开全部折叠节点', 'ok');
}

function updateReachability() {
  const nodes = state.data.nodes;
  const ids = nodeIds();
  if (!ids.length) { state.reachable = new Set(); return; }
  const start = nodes[state.data.start_node] ? state.data.start_node : null;
  if (!start) { state.reachable = new Set(ids); return; }
  const seen = new Set([start]);
  const queue = [start];
  for (let qi = 0; qi < queue.length; qi++) {
    const cur = queue[qi];
    const node = nodes[cur];
    for (const c of (Array.isArray(node.choices) ? node.choices : [])) {
      if (c && c.to_id && nodes[c.to_id] && !seen.has(c.to_id)) {
        seen.add(c.to_id);
        queue.push(c.to_id);
      }
    }
  }
  state.reachable = seen;
}

function worldPointFromClient(clientX, clientY) {
  const rect = $('#treeViewport').getBoundingClientRect();
  return {
    x: (clientX - rect.left - state.view.x) / state.view.k,
    y: (clientY - rect.top - state.view.y) / state.view.k,
  };
}

function screenPointFromClient(clientX, clientY) {
  const rect = $('#treeViewport').getBoundingClientRect();
  return { x: clientX - rect.left, y: clientY - rect.top };
}

function centerOnNode(id) {
  if (id && getNode(id)) revealNode(id);
  const rect = state.cardRects.get(id) || (state.layout[id] ? { x: state.layout[id].x, y: state.layout[id].y, w: CARD_W, h: 100 } : null);
  if (!rect) return;
  const host = $('#treeViewport');
  const w = host.clientWidth, h = host.clientHeight;
  const k = currentViewTarget().k;
  cancelViewAnimation();
  state.view.k = k;
  state.view.x = w / 2 - (rect.x + rect.w / 2) * k;
  state.view.y = h / 2 - (rect.y + rect.h / 2) * k;
  applyTransform();
  renderMinimap();
}

function fitViewToNodes() {
  cancelViewAnimation();
  const host = $('#treeViewport');
  const rects = [...state.cardRects.values()];
  if (!rects.length) {
    state.view = { x: 80, y: 60, k: 1 };
    applyTransform();
    renderMinimap();
    return;
  }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x); minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w); maxY = Math.max(maxY, r.y + r.h);
  }
  const pad = 60;
  const w = host.clientWidth || 1000, h = host.clientHeight || 700;
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const k = clamp(Math.min((w - pad * 2) / bw, (h - pad * 2) / bh), 0.12, 1.1);
  state.view.k = k;
  state.view.x = (w - bw * k) / 2 - minX * k;
  state.view.y = (h - bh * k) / 2 - minY * k;
  applyTransform();
  renderMinimap();
}

/* --------------------------------------------------------- tree rendering */

function getSelectedNodeIds() {
  const ids = [];
  for (const id of nodeIds()) {
    if (state.selectedIds && state.selectedIds.has(id) && getNode(id)) ids.push(id);
  }
  return ids;
}

function setSelectionState(ids, primaryId) {
  const valid = [];
  for (const id of (ids || [])) {
    if (id && getNode(id) && !valid.includes(id)) valid.push(id);
  }
  state.selectedIds = new Set(valid);
  state.selectedId = primaryId && state.selectedIds.has(primaryId)
    ? primaryId
    : (valid[0] || null);
  if (state.selectedId) state.selectedIds.add(state.selectedId);
}

function closeTreeContextMenu() {
  if (treeCtxMenu) treeCtxMenu.classList.add('hidden');
}

function renderTreeContextMenuItems() {
  if (!treeCtxMenu) return;
  const ids = getSelectedNodeIds();
  const hasSel = ids.length > 0;
  const canPaste = Boolean(nodeClipboard && Array.isArray(nodeClipboard.entries) && nodeClipboard.entries.length);
  const allTodo = hasSel && ids.every(id => isNodeTodo(getNode(id)));
  const isStartNode = id => state.data && state.data.start_node === id;
  const singleNode = ids.length === 1 ? getNode(ids[0]) : null;
  const singleHasOutgoing = Boolean(singleNode && Array.isArray(singleNode.choices)
    && singleNode.choices.some(c => c && c.to_id && getNode(c.to_id)));
  const collapsedTarget = Boolean(singleNode && state.collapsedNodes.has(ids[0]));
  const hasCollapsed = Boolean(state.collapsedNodes && state.collapsedNodes.size);
  const makeItem = (label, key, disabled, action) => el('button', {
    class: 'tree-ctx-item',
    type: 'button',
    role: 'menuitem',
    disabled,
    on: {
      click: () => {
        if (disabled) return;
        closeTreeContextMenu();
        action();
      },
    },
  }, el('span', {}, label), key ? el('span', { class: 'tree-ctx-key' }, key) : null);
  treeCtxMenu.replaceChildren(
    makeItem('复制', 'Ctrl+C', !hasSel, () => copySelectedNodes()),
    makeItem('剪切', 'Ctrl+X', !hasSel, () => cutSelectedNodes()),
    makeItem('粘贴', 'Ctrl+V', !canPaste, () => pasteNodes()),
    makeItem('复制节点', '', ids.length !== 1, () => duplicateNode(ids[0])),
    makeItem('删除', 'Delete', !hasSel, () => {
      if (ids.length > 1) deleteNodes(ids); else deleteNode(ids[0]);
    }),
    el('div', { class: 'tree-ctx-sep', role: 'separator' }),
    makeItem(allTodo ? '取消 TO-DO' : '标记 TO-DO', '', !hasSel, () => {
      const next = !allTodo;
      setNodesTodo(ids, next ? true : false);
      toast(next ? `已标记 TO-DO：${ids.length} 个节点` : `已取消 TO-DO：${ids.length} 个节点`, 'ok');
    }),
    makeItem('设为起点', '', ids.length !== 1 || isStartNode(ids[0]), () => {
      state.data.start_node = ids[0];
      markDirty();
      renderTree();
      renderInspector();
      scheduleValidate();
      toast(`起点已设为 ${ids[0]}`, 'ok');
    }),
    makeItem(collapsedTarget ? '展开分支' : '折叠分支', '', !singleHasOutgoing, () => toggleNodeCollapse(ids[0])),
    el('div', { class: 'tree-ctx-sep', role: 'separator' }),
    makeItem('定位居中', '', ids.length !== 1, () => { selectNode(ids[0]); centerOnNode(ids[0]); }),
    makeItem('适应视图', '', false, () => fitViewToNodes()),
    makeItem('整理', '', false, () => autoArrangeLayout()),
    makeItem('清除位置', '', false, () => clearNodeLayout()),
    makeItem('展开折叠', '', !hasCollapsed, () => expandAllCollapsedNodes()),
    el('div', { class: 'tree-ctx-sep', role: 'separator' }),
    makeItem('搜索', 'Ctrl+K', false, () => openFind()),
    makeItem('筛选', '', false, () => toggleFilterPanel()),
  );
}

function autoArrangeLayout() {
  const all = computeAutoLayout();
  state.layout = {};
  for (const [id, pos] of Object.entries(all)) state.layout[id] = { ...pos };
  markLayoutChange('自动整理布局');
  renderTree();
  fitViewToNodes();
  toast('已自动整理节点布局', 'ok');
}

function clearNodeLayout() {
  state.layout = {};
  ensurePositions(false);
  markLayoutChange('清除布局');
  renderTree();
  fitViewToNodes();
  toast('已清除节点位置并重新布局', 'ok');
}

function openTreeContextMenu(clientX, clientY) {
  if (!treeCtxMenu) {
    treeCtxMenu = el('div', { id: 'treeContextMenu', class: 'tree-ctx-menu hidden', role: 'menu' });
    treeCtxMenu.addEventListener('contextmenu', (e) => e.preventDefault());
    document.body.append(treeCtxMenu);
  }
  renderTreeContextMenuItems();
  treeCtxMenu.classList.remove('hidden');
  const rect = treeCtxMenu.getBoundingClientRect();
  const x = Math.max(4, Math.min(clientX, window.innerWidth - rect.width - 4));
  const y = Math.max(4, Math.min(clientY, window.innerHeight - rect.height - 4));
  treeCtxMenu.style.left = `${x}px`;
  treeCtxMenu.style.top = `${y}px`;
}

function updateBulkButtons() {
  if (treeCtxMenu && !treeCtxMenu.classList.contains('hidden')) renderTreeContextMenuItems();
}

function setSelectionClasses() {
  for (const [id, card] of state.cardEls) {
    const sel = Boolean(state.selectedIds && state.selectedIds.has(id));
    if (card._sel !== sel) { card._sel = sel; card.classList.toggle('selected', sel); }
    const primary = sel && id === state.selectedId;
    if (card._primarySel !== primary) { card._primarySel = primary; card.classList.toggle('primary-selected', primary); }
    const hit = state.searchHits.has(id);
    if (card._hit !== hit) { card._hit = hit; card.classList.toggle('search-hit', hit); }
  }
  updateBulkButtons();
}

function syncCardClasses() {
  for (const [id, card] of state.cardEls) {
    const sel = Boolean(state.selectedIds && state.selectedIds.has(id));
    if (card._sel !== sel) { card._sel = sel; card.classList.toggle('selected', sel); }
    const primary = sel && id === state.selectedId;
    if (card._primarySel !== primary) { card._primarySel = primary; card.classList.toggle('primary-selected', primary); }
    const hit = state.searchHits.has(id);
    if (card._hit !== hit) { card._hit = hit; card.classList.toggle('search-hit', hit); }
    const unreach = Boolean(state.reachable && !state.reachable.has(id));
    if (card._unreach !== unreach) { card._unreach = unreach; card.classList.toggle('unreachable', unreach); }
  }
  updateBulkButtons();
}

function selectNode(id, opts = {}) {
  const validId = id && getNode(id) ? id : null;
  if (validId) revealNode(validId);
  if (opts.toggle && validId) {
    if (!state.selectedIds) state.selectedIds = new Set();
    if (state.selectedIds.has(validId)) {
      state.selectedIds.delete(validId);
      if (state.selectedId === validId) {
        const rest = getSelectedNodeIds();
        state.selectedId = rest[rest.length - 1] || null;
      }
    } else {
      state.selectedIds.add(validId);
      state.selectedId = validId;
    }
    setSelectionClasses();
    drawEdges();
    renderInspector();
    updateSelInfo();
    return;
  }
  if (opts.additive && validId) {
    if (!state.selectedIds) state.selectedIds = new Set();
    state.selectedIds.add(validId);
    state.selectedId = validId;
  } else if (!validId) {
    state.selectedIds = new Set();
    state.selectedId = null;
  } else {
    state.selectedIds = new Set([validId]);
    state.selectedId = validId;
  }
  const targetId = state.selectedId;
  if (!targetId) {
    setSelectionClasses();
    drawEdges();
    renderInspector();
    updateSelInfo();
    return;
  }
  const section = opts.section || null;
  setSelectionClasses();
  drawEdges();
  renderInspector(section ? { section, choiceIndex: opts.choiceIndex } : {});
  updateSelInfo();
  if (opts.center) centerOnNode(targetId);
  if (opts.toast) toast(`已选中 ${targetId}`);
}

function clearSelection() {
  if (!state.selectedId && (!state.selectedIds || state.selectedIds.size === 0)) return;
  selectNode(null);
}

function buildCard(id, node) {
  const isStart = state.data.start_node === id;
  const ending = isEndingNode(node);
  const auto = hasAutoChoice(node);
  const unreachable = state.reachable && !state.reachable.has(id);
  const nodeIss = state.nodeIssues && state.nodeIssues.get(id);
  const collapsed = state.collapsedNodes.has(id);
  const choices = Array.isArray(node.choices) ? node.choices : [];
  const hasOutgoing = choices.some(c => c && c.to_id && getNode(c.to_id));
  const classes = ['node-card'];
  const selected = Boolean(state.selectedIds && state.selectedIds.has(id));
  if (selected) classes.push('selected');
  if (selected && id === state.selectedId) classes.push('primary-selected');
  if (isStart) classes.push('start');
  if (unreachable) classes.push('unreachable');
  if (collapsed) classes.push('node-collapsed');
  if (state.searchHits.has(id)) classes.push('search-hit');
  if (nodeIss && nodeIss.errors) classes.push('has-error');
  const card = el('div', { class: classes.join(' '), dataset: { id } });
  card._sel = selected;
  card._primarySel = selected && id === state.selectedId;
  card._hit = state.searchHits.has(id);
  card._unreach = Boolean(unreachable);

  const head = el('div', { class: 'node-head' },
    el('span', { class: 'node-title', title: id }, id),
  );
  if (isStart) head.append(el('span', { class: 'node-badge' }, '起点'));
  if (isNodeTodo(node)) {
    const todoText = nodeTodoText(node);
    head.append(el('span', { class: 'node-badge todo', title: todoText ? `TO-DO：${todoText}` : 'TO-DO' }, 'TO-DO'));
  }
  if (ending) head.append(el('span', { class: 'node-badge ending' }, '结局'));
  if (auto) head.append(el('span', { class: 'node-badge choice' }, '自动'));
  if (nodeIss && nodeIss.errors) head.append(el('span', { class: 'node-issue-badge err', title: `${nodeIss.errors} 个错误 · ${nodeIss.warnings} 个警告` }, `✕${nodeIss.errors}`));
  else if (nodeIss && nodeIss.warnings) head.append(el('span', { class: 'node-issue-badge warn', title: `${nodeIss.warnings} 个警告` }, `!${nodeIss.warnings}`));
  if (hasOutgoing || collapsed) {
    const foldBtn = el('button', {
      class: 'mini-btn tri-btn node-collapse-btn' + (collapsed ? '' : ' is-open'),
      type: 'button',
      title: collapsed ? '展开该节点的分支' : '折叠该节点（隐藏无法从其他节点到达的子节点）',
      'aria-label': collapsed ? '展开该节点的分支' : '折叠该节点',
      'aria-expanded': collapsed ? 'false' : 'true',
    });
    foldBtn.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      e.stopPropagation();
      e.preventDefault();
    });
    foldBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleNodeCollapse(id);
    });
    head.append(foldBtn);
  }
  card.append(head);

  const meta = el('div', { class: 'node-meta' });
  if (Array.isArray(node.effects) && node.effects.length) meta.append(el('span', { class: 'chip eff', dataset: { inspSection: 'effects' } }, `效果 ${node.effects.length}`));
  if (Array.isArray(node.random_texts) && node.random_texts.length) meta.append(el('span', { class: 'chip rand', dataset: { inspSection: 'random' } }, `随机 ${node.random_texts.length}`));
  const parVars = collectParDirectiveVars(nodeTextSnippets(node));
  if (parVars.length) meta.append(el('span', { class: 'chip param', title: `变量占位：${parVars.join(', ')}`, dataset: { inspSection: 'text' } }, `占位: ${parVars.join(', ')}`));
  if (node.hide_bar) meta.append(el('span', { class: 'chip hide', dataset: { inspSection: 'basic' } }, '隐藏底栏'));
  if (meta.childNodes.length) card.append(meta);

  const preview = nodeTextPreview(node, 130);
  const body = el('div', { class: 'node-body', dataset: { inspSection: 'text' } },
    preview ? el('span', { title: preview }, preview) : el('span', { class: 'empty-text' }, '(无正文)'),
  );
  card.append(body);

  if (choices.length) {
    const list = el('div', { class: 'node-choices' });
    choices.forEach((choiceRaw, i) => {
      const c = choiceRaw && typeof choiceRaw === 'object' ? choiceRaw : {};
      const text = String(c.text ?? '');
      const target = String(c.to_id ?? '');
      const dangling = target && !getNode(target);
      const cls = ['node-choice'];
      if (!text && !target) cls.push('placeholder');
      if (dangling) cls.push('dangling');
      const row = el('div', {
        class: cls.join(' '),
        dataset: { choiceIndex: String(i), inspSection: 'choices' },
        title: `[${i}] ${text || (target ? '自动直跳' : '占位空选项')}${c.condition ? ` ｜ 条件：${c.condition}` : ''}${target ? ` ｜ → ${target}` : ''}`,
      });
      const idxLabel = choiceLabel(i);
      row.append(el('span', { class: 'c-idx' }, idxLabel));
      if (text) row.append(el('span', { class: 'c-text' }, text));
      else if (target) row.append(el('span', { class: 'c-text c-auto' }, `自动 → ${target}`));
      else row.append(el('span', { class: 'c-text c-auto' }, '（占位空选项）'));
      if (c.condition) row.append(el('span', { class: 'c-cond', title: `条件：${c.condition}` }, `if ${c.condition}`));
      const port = el('span', {
        class: 'port',
        dataset: { choiceIndex: String(i) },
        title: `从选项 ${idxLabel} 拖出连线到目标节点`,
      });
      port.addEventListener('mousedown', (e) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        e.preventDefault();
        startConnect(e, id, i);
      });
      row.append(port);
      list.append(row);
    });
    card.append(list);
  }

  const handle = el('span', { class: 'card-out-handle', title: '拖到目标节点：新增选项并连接（拖到空白处会新建节点）' });
  handle.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    startConnect(e, id, -1);
  });
  card.append(handle);

  card.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (state.spaceDown) return;
    if (e.target.closest('.port, .card-out-handle')) return;
    e.stopPropagation();
    const hit = e.target.closest('[data-insp-section]');
    const section = hit ? hit.dataset.inspSection : null;
    const choiceIndex = section === 'choices' && hit.dataset.choiceIndex !== undefined ? Number(hit.dataset.choiceIndex) : undefined;
    if (e.ctrlKey || e.metaKey || e.shiftKey) {
      e.preventDefault();
      selectNode(id, { toggle: true });
      return;
    }
    const wasMulti = Boolean(state.selectedIds && state.selectedIds.has(id) && state.selectedIds.size > 1);
    if (!wasMulti) {
      selectNode(id, section ? { section, choiceIndex } : undefined);
    } else {
      state.selectedId = id;
      setSelectionClasses();
      drawEdges();
      renderInspector(section ? { section, choiceIndex } : {});
      updateSelInfo();
    }
    startNodeDrag(e, id, { collapseOnClick: wasMulti && !section });
  });
  card.addEventListener('dblclick', (e) => {
    e.stopPropagation();
    selectNode(id, { center: true });
  });
  return card;
}

function nodeCardSignature(isStart, nodeIss, node, collapsed = false) {
  let json;
  try { json = JSON.stringify(node); } catch (e) { json = String(node); }
  const errs = nodeIss ? nodeIss.errors : 0;
  const warns = nodeIss ? nodeIss.warnings : 0;
  return `${isStart ? '1' : '0'}|${errs}|${warns}|${collapsed ? '1' : '0'}|${json}`;
}

function measurePortOffsets(id, card) {
  const k = state.view.k || 1;
  const cr = card.getBoundingClientRect();
  const h = card.offsetHeight || 100;
  const rec = { handle: { x: CARD_W, y: h - 10 }, ports: new Map() };
  const handle = card.querySelector('.card-out-handle');
  if (handle) {
    const r = handle.getBoundingClientRect();
    rec.handle = {
      x: (r.left + r.width / 2 - cr.left) / k,
      y: (r.top + r.height / 2 - cr.top) / k,
    };
  }
  for (const port of card.querySelectorAll('.port')) {
    const ci = Number(port.dataset.choiceIndex);
    const r = port.getBoundingClientRect();
    rec.ports.set(ci, {
      x: (r.left + r.width / 2 - cr.left) / k,
      y: (r.top + r.height / 2 - cr.top) / k,
    });
  }
  state.portOffsets.set(id, rec);
}

function renderTree() {
  if (!state.loaded) return;
  ensurePositions(false);
  updateReachability();
  const vis = computeTreeVisibility();
  state.visibleIds = vis.visible;
  state.hiddenIds = vis.hidden;
  const world = $('#treeWorld');
  const ids = nodeIds().filter(id => vis.visible.has(id));
  const idSet = new Set(ids);
  for (const [id, card] of state.cardEls) {
    if (!idSet.has(id)) {
      card.remove();
      state.cardEls.delete(id);
      state.cardRects.delete(id);
      state.portOffsets.delete(id);
    }
  }
  for (const id of ids) {
    const node = getNode(id) || {};
    const pos = state.layout[id] || { x: 60, y: 60 };
    const nodeIss = state.nodeIssues && state.nodeIssues.get(id);
    const isStart = state.data.start_node === id;
    const collapsed = state.collapsedNodes.has(id);
    const sig = nodeCardSignature(isStart, nodeIss, node, collapsed);
    let card = state.cardEls.get(id);
    if (!card || card._sig !== sig) {
      const old = card;
      card = buildCard(id, node);
      card._sig = sig;
      card._needsMeasure = true;
      if (old) old.replaceWith(card);
      else world.append(card);
      state.cardEls.set(id, card);
    }
    if (card._px !== pos.x || card._py !== pos.y) {
      card.style.left = `${pos.x}px`;
      card.style.top = `${pos.y}px`;
      card._px = pos.x;
      card._py = pos.y;
    }
  }
  syncCardClasses();
  applyTransform();
  const treeVisible = $('#view-tree').classList.contains('active');
  for (const id of ids) {
    const card = state.cardEls.get(id);
    const pos = state.layout[id];
    if (!card || !pos) continue;
    if (!treeVisible) {
      card._needsMeasure = true;
      const rect = state.cardRects.get(id);
      if (rect) { rect.x = pos.x; rect.y = pos.y; rect.w = CARD_W; }
      else state.cardRects.set(id, { x: pos.x, y: pos.y, w: CARD_W, h: 100 });
      continue;
    }
    if (card._needsMeasure || !state.cardRects.has(id) || !state.portOffsets.has(id)) {
      const h = card.offsetHeight || 100;
      card._needsMeasure = false;
      state.cardRects.set(id, { x: pos.x, y: pos.y, w: CARD_W, h });
      measurePortOffsets(id, card);
    } else {
      const rect = state.cardRects.get(id);
      rect.x = pos.x; rect.y = pos.y; rect.w = CARD_W;
    }
  }
  drawEdges();
  renderMinimap();
  updateChrome();
  updateFilterUI();
  updateSelInfo();
}

const treeRenderDebounced = () => {
  clearTimeout(state.treeTimer);
  state.treeTimer = setTimeout(() => { renderTree(); }, 120);
};

function scheduleTreeRender() {
  treeRenderDebounced();
}

function portWorldPoint(id, choiceIdx) {
  const pos = state.layout[id];
  if (!pos) return { x: 0, y: 0 };
  const rec = state.portOffsets.get(id);
  if (rec) {
    if (choiceIdx < 0) {
      return { x: pos.x + rec.handle.x, y: pos.y + rec.handle.y };
    }
    const p = rec.ports.get(choiceIdx);
    if (p) return { x: pos.x + p.x, y: pos.y + p.y };
  }
  const card = state.cardEls.get(id);
  const rect = state.cardRects.get(id);
  if (!card) {
    const r = rect || { x: pos.x, y: pos.y, h: 100 };
    return { x: pos.x + CARD_W, y: pos.y + r.h - 10 };
  }
  const port = choiceIdx >= 0
    ? card.querySelector(`.port[data-choice-index="${choiceIdx}"]`)
    : card.querySelector('.card-out-handle');
  if (!port) {
    const r = rect || { x: pos.x, y: pos.y, h: 100 };
    return { x: pos.x + CARD_W, y: pos.y + r.h - 10 };
  }
  const cr = card.getBoundingClientRect();
  const pr = port.getBoundingClientRect();
  const k = state.view.k || 1;
  return {
    x: pos.x + (pr.left + pr.width / 2 - cr.left) / k,
    y: pos.y + (pr.top + pr.height / 2 - cr.top) / k,
  };
}

function edgePath(from, to, selfLoop) {
  const sx = from.x + SVG_OFFSET, sy = from.y + SVG_OFFSET;
  const tx = to.x + SVG_OFFSET, ty = to.y + SVG_OFFSET;
  if (selfLoop) {
    return `M ${sx} ${sy} C ${sx + 130} ${sy - 130}, ${tx - 130} ${ty - 130}, ${tx} ${ty}`;
  }
  const dx = Math.max(50, Math.abs(tx - sx) * 0.42);
  return `M ${sx} ${sy} C ${sx + dx} ${sy}, ${tx - dx} ${ty}, ${tx} ${ty}`;
}

let edgeRaf = 0;
function scheduleEdgesRender() {
  if (edgeRaf) return;
  edgeRaf = requestAnimationFrame(() => {
    edgeRaf = 0;
    drawEdges();
    renderMinimap();
  });
}

function drawEdges() {
  const layer = $('#edgeLayer');
  if (!layer) return;
  const edgeColor = cssVar('--vs-edge', '#8ea4c8');
  const edgeDim = cssVar('--vs-edge-dim', '#4b5b73');
  const edgeCond = cssVar('--vs-edge-cond', '#9b875e');
  const edgeHot = cssVar('--vs-accent-hover', '#6ea8fe');
  const order = [];
  let structureChanged = false;
  const visible = state.visibleIds;
  for (const [id, node] of Object.entries(state.data.nodes || {})) {
    if (!node || !Array.isArray(node.choices)) continue;
    if (visible && !visible.has(id)) continue;
    if (!nodeFilterActive() && state.collapsedNodes.has(id)) continue;
    const fromUnreachable = state.reachable && !state.reachable.has(id);
    node.choices.forEach((c, ci) => {
      if (!c || !c.to_id) return;
      const targetId = c.to_id;
      const targetRect = state.cardRects.get(targetId);
      if (!targetRect || (visible && !visible.has(targetId))) return;
      const key = `${id}\u0000${ci}\u0000${targetId}`;
      order.push(key);
      const from = portWorldPoint(id, ci);
      const to = { x: targetRect.x - 3, y: targetRect.y + Math.min(targetRect.h * 0.45, 72) };
      const isSelectedFrom = Boolean(state.selectedIds && state.selectedIds.has(id));
      const targetUnreachable = state.reachable && !state.reachable.has(targetId);
      let entry = state.edgeEls.get(key);
      if (!entry) {
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('fill', 'none');
        path.classList.add('edge');
        path.dataset.from = id;
        path.dataset.to = targetId;
        path.dataset.choice = String(ci);
        const title = document.createElementNS(NS, 'title');
        path.appendChild(title);
        path.addEventListener('click', (e) => {
          e.stopPropagation();
          selectNode(id);
          scrollInspectorToChoice(ci);
        });
        entry = { path, title, titleText: '', d: '', stroke: '', width: '', opacity: '', marker: '', dash: undefined };
        state.edgeEls.set(key, entry);
        structureChanged = true;
      }
      const d = edgePath(from, to, id === targetId);
      let stroke = edgeColor;
      let width = 1.6;
      let opacity = 0.9;
      let marker = 'url(#arrow)';
      let dash = null;
      if (targetUnreachable || fromUnreachable) {
        stroke = edgeDim;
        opacity = 0.7;
        dash = '5 5';
      } else if (c.condition) {
        stroke = edgeCond;
      }
      if (isSelectedFrom) {
        stroke = edgeHot;
        width = 2.5;
        opacity = 1;
        marker = 'url(#arrowHot)';
        dash = null;
      }
      const widthStr = String(width), opacityStr = String(opacity);
      if (entry.d !== d) { entry.path.setAttribute('d', d); entry.d = d; }
      if (entry.stroke !== stroke) { entry.path.setAttribute('stroke', stroke); entry.stroke = stroke; }
      if (entry.width !== widthStr) { entry.path.setAttribute('stroke-width', widthStr); entry.width = widthStr; }
      if (entry.opacity !== opacityStr) { entry.path.setAttribute('stroke-opacity', opacityStr); entry.opacity = opacityStr; }
      if (entry.marker !== marker) { entry.path.setAttribute('marker-end', marker); entry.marker = marker; }
      if (entry.dash !== dash) {
        if (dash) entry.path.setAttribute('stroke-dasharray', dash);
        else entry.path.removeAttribute('stroke-dasharray');
        entry.dash = dash;
      }
      const titleText = `${id} [${ci}] ${c.text || '自动'}${c.condition ? ` if (${c.condition})` : ''} → ${targetId}`;
      if (entry.titleText !== titleText) { entry.title.textContent = titleText; entry.titleText = titleText; }
    });
  }
  if (structureChanged || state.edgeEls.size !== order.length) {
    const alive = new Set(order);
    for (const [key, entry] of state.edgeEls) {
      if (!alive.has(key)) {
        entry.path.remove();
        state.edgeEls.delete(key);
      }
    }
    for (const key of order) {
      const entry = state.edgeEls.get(key);
      if (entry) layer.appendChild(entry.path);
    }
  }
}

function drawTempEdge() {
  const layer = $('#tempEdgeLayer');
  if (!layer) return;
  const conn = state.connect;
  if (!conn) {
    if (layer.firstChild) layer.textContent = '';
    return;
  }
  const start = portWorldPoint(conn.fromId, conn.choiceIdx);
  const to = { x: conn.curX, y: conn.curY };
  const d = edgePath(start, to, false);
  let path = layer.firstElementChild;
  if (!path) {
    path = document.createElementNS(NS, 'path');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-width', '2.2');
    path.setAttribute('stroke-dasharray', '6 5');
    path.setAttribute('marker-end', 'url(#arrowHot)');
    layer.appendChild(path);
  }
  if (path._d !== d) { path.setAttribute('d', d); path._d = d; }
  const stroke = cssVar('--vs-accent-hover', '#6ea8fe');
  if (path._stroke !== stroke) { path.setAttribute('stroke', stroke); path._stroke = stroke; }
}

/* --------------------------------------------------------- node dragging */

function startNodeDrag(e, id, opts = {}) {
  cancelViewAnimation();
  const startX = e.clientX, startY = e.clientY;
  const ids = (state.selectedIds && state.selectedIds.has(id) ? getSelectedNodeIds() : [id]).filter(nid => getNode(nid));
  if (!ids.includes(id)) ids.push(id);
  const origins = new Map();
  for (const nid of ids) origins.set(nid, { ...(state.layout[nid] || { x: 0, y: 0 }) });
  const orig = origins.get(id) || { x: 0, y: 0 };
  let moved = false;
  const onMove = (ev) => {
    const dx = (ev.clientX - startX) / state.view.k;
    const dy = (ev.clientY - startY) / state.view.k;
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 3) moved = true;
    if (!moved) return;
    for (const nid of ids) {
      const o = origins.get(nid) || { x: 0, y: 0 };
      const pos = { x: o.x + dx, y: o.y + dy };
      state.layout[nid] = pos;
      const card = state.cardEls.get(nid);
      if (card) {
        card.style.left = `${pos.x}px`;
        card.style.top = `${pos.y}px`;
        card._px = pos.x;
        card._py = pos.y;
      }
      const rect = state.cardRects.get(nid);
      if (rect) { rect.x = pos.x; rect.y = pos.y; }
    }
    scheduleEdgesRender();
    const pos = state.layout[id] || orig;
    setStatus(ids.length > 1
      ? `移动 ${ids.length} 个节点（主：${id}）`
      : `移动 ${id} 到 (${Math.round(pos.x)}, ${Math.round(pos.y)})`);
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    if (moved) {
      markLayoutChange(ids.length > 1 ? '移动多个节点' : '移动节点');
      setStatus(ids.length > 1 ? `已移动 ${ids.length} 个节点` : `已移动节点 ${id}`);
    } else if (opts.collapseOnClick) {
      selectNode(id);
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

/* --------------------------------------------------------- connect edges */

function startConnect(e, fromId, choiceIdx) {
  cancelViewAnimation();
  const start = portWorldPoint(fromId, choiceIdx);
  const conn = {
    fromId,
    choiceIdx,
    startX: e.clientX,
    startY: e.clientY,
    curX: start.x,
    curY: start.y,
    hoverId: null,
  };
  state.connect = conn;
  const viewport = $('#treeViewport');
  const setHover = (id) => {
    if (conn.hoverId === id) return;
    if (conn.hoverId) {
      const old = state.cardEls.get(conn.hoverId);
      if (old) old.classList.remove('connect-target');
    }
    conn.hoverId = id;
    if (id) {
      const now = state.cardEls.get(id);
      if (now) now.classList.add('connect-target');
    }
  };
  const onMove = (ev) => {
    const wp = worldPointFromClient(ev.clientX, ev.clientY);
    conn.curX = wp.x; conn.curY = wp.y;
    const under = document.elementFromPoint(ev.clientX, ev.clientY);
    const cardEl = under ? under.closest('.node-card') : null;
    setHover(cardEl ? cardEl.dataset.id : null);
    drawTempEdge();
  };
  const onUp = (ev) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    const hoverId = conn.hoverId;
    setHover(null);
    state.connect = null;
    const layer = $('#tempEdgeLayer');
    if (layer) layer.textContent = '';
    const sourceNode = getNode(fromId);
    if (!sourceNode) return;
    const finishConnect = (targetId) => {
      if (!targetId || !getNode(targetId)) return false;
      if (choiceIdx === -1) {
        if (!Array.isArray(sourceNode.choices)) sourceNode.choices = [];
        sourceNode.choices.push({ text: '', to_id: targetId });
        toast(`已为 ${fromId} 新增选项并连接到 ${targetId}`, 'ok');
      } else {
        if (!Array.isArray(sourceNode.choices)) sourceNode.choices = [];
        if (!sourceNode.choices[choiceIdx] || typeof sourceNode.choices[choiceIdx] !== 'object') sourceNode.choices[choiceIdx] = { text: '', to_id: '' };
        const prev = sourceNode.choices[choiceIdx].to_id;
        sourceNode.choices[choiceIdx].to_id = targetId;
        if (prev && prev !== targetId) toast(`选项 ${choiceIdx} 从 ${prev} 改连到 ${targetId}`, 'ok');
        else toast(`已连接 ${fromId} → ${targetId}`, 'ok');
      }
      markDirty();
      renderTree();
      renderInspector();
      scheduleValidate();
      return true;
    };
    if (hoverId) {
      finishConnect(hoverId);
      return;
    }
    // 拖到空白处：新建节点并接上
    const dist = Math.hypot(ev.clientX - conn.startX, ev.clientY - conn.startY);
    if (dist < 45) return;
    const viewportRect = viewport.getBoundingClientRect();
    if (ev.clientX < viewportRect.left || ev.clientX > viewportRect.right ||
        ev.clientY < viewportRect.top || ev.clientY > viewportRect.bottom) return;
    const wp = worldPointFromClient(ev.clientX, ev.clientY);
    const newId = addNode(wp.x - CARD_W / 2, wp.y - 30, { select: false, toast: false });
    if (newId) {
      finishConnect(newId);
      selectNode(newId);
      toast(`已新建节点 ${newId} 并连接 ${fromId} → ${newId}`, 'ok');
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  drawTempEdge();
}

/* --------------------------------------------------------- pan / zoom */

function ensureBoxSelectEl() {
  const viewport = $('#treeViewport');
  if (!viewport) return null;
  let box = $('#boxSelect');
  if (!box) {
    box = el('div', { id: 'boxSelect', class: 'box-select hidden' });
    viewport.append(box);
  }
  return box;
}

function startBoxSelect(e) {
  cancelViewAnimation();
  const viewport = $('#treeViewport');
  const startX = e.clientX, startY = e.clientY;
  const additive = e.ctrlKey || e.metaKey || e.shiftKey;
  const baseSelected = additive && state.selectedIds ? new Set(state.selectedIds) : new Set();
  const box = ensureBoxSelectEl();
  viewport.classList.add('box-selecting');
  const vpRect = viewport.getBoundingClientRect();
  const sx = startX - vpRect.left, sy = startY - vpRect.top;
  let moved = false;
  const update = (ev) => {
    const cx = ev.clientX - vpRect.left, cy = ev.clientY - vpRect.top;
    const left = Math.min(sx, cx), top = Math.min(sy, cy);
    const width = Math.abs(cx - sx), height = Math.abs(cy - sy);
    if (box) {
      box.classList.remove('hidden');
      box.style.left = `${left}px`;
      box.style.top = `${top}px`;
      box.style.width = `${width}px`;
      box.style.height = `${height}px`;
    }
    const selLeft = Math.min(sx, cx) + vpRect.left;
    const selRight = Math.max(sx, cx) + vpRect.left;
    const selTop = Math.min(sy, cy) + vpRect.top;
    const selBottom = Math.max(sy, cy) + vpRect.top;
    const hitIds = [];
    for (const [id, card] of state.cardEls) {
      const r = card.getBoundingClientRect();
      if (r.left < selRight && r.right > selLeft && r.top < selBottom && r.bottom > selTop) hitIds.push(id);
    }
    const next = new Set(baseSelected);
    for (const id of hitIds) next.add(id);
    state.selectedIds = next;
    state.selectedId = hitIds[0] || [...next][0] || null;
    setSelectionClasses();
  };
  const onMove = (ev) => {
    if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) > 3) moved = true;
    if (moved) update(ev);
  };
  const onUp = (ev) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    viewport.classList.remove('box-selecting');
    if (!moved) {
      if (box) box.classList.add('hidden');
      if (!additive) clearSelection();
      return;
    }
    update(ev);
    if (box) box.classList.add('hidden');
    drawEdges();
    renderInspector();
    updateSelInfo();
    const count = getSelectedNodeIds().length;
    setStatus(count ? `已框选 ${count} 个节点` : '未框选到节点');
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  e.preventDefault();
}

function startPan(e) {
  cancelViewAnimation();
  treePanMoved = false;
  const startX = e.clientX, startY = e.clientY;
  const origin = { x: state.view.x, y: state.view.y };
  const viewport = $('#treeViewport');
  let moved = false;
  const onMove = (ev) => {
    const dx = ev.clientX - startX, dy = ev.clientY - startY;
    if (!moved && Math.hypot(dx, dy) > 3) {
      moved = true;
      treePanMoved = true;
      viewport.classList.add('panning');
    }
    if (!moved) return;
    state.view.x = origin.x + dx;
    state.view.y = origin.y + dy;
    scheduleViewRender();
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    viewport.classList.remove('panning');
    if (!moved && e.button === 0 && !state.spaceDown) {
      clearSelection();
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  e.preventDefault();
}

function zoomAt(clientX, clientY, factor) {
  if (!Number.isFinite(factor) || factor <= 0) return;
  const curTarget = viewTarget || state.view;
  const sp = screenPointFromClient(clientX, clientY);
  const wp = worldPointFromClient(clientX, clientY);
  const k = clamp(curTarget.k * factor, VIEW_ZOOM_MIN, VIEW_ZOOM_MAX);
  if (Math.abs(k - curTarget.k) < 0.000001) return;
  const target = getViewTarget();
  target.k = k;
  target.x = sp.x - wp.x * k;
  target.y = sp.y - wp.y * k;
  updateZoomReadout();
  ensureViewZoomAnimation();
}

function zoomTreeByCenter(factor) {
  const host = $('#treeViewport');
  if (!host) return;
  const r = host.getBoundingClientRect();
  zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
}

function zoomTreeTo(k) {
  const target = clamp(Number(k) || 1, VIEW_ZOOM_MIN, VIEW_ZOOM_MAX);
  const cur = currentViewTarget().k || 1;
  const factor = target / cur;
  if (Math.abs(factor - 1) < 0.000001) return;
  zoomTreeByCenter(factor);
}

/* --------------------------------------------------------- minimap */

const MINIMAP_W = 220;
const MINIMAP_H = 150;
let miniBounds = null;

function renderMinimap() {
  const canvas = $('#minimap');
  if (!canvas) return;
  if (canvas.classList.contains('hidden')) { miniBounds = null; return; }
  const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
  const backingW = Math.round(MINIMAP_W * dpr);
  const backingH = Math.round(MINIMAP_H * dpr);
  if (canvas.width !== backingW) canvas.width = backingW;
  if (canvas.height !== backingH) canvas.height = backingH;
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const W = MINIMAP_W, H = MINIMAP_H;
  ctx.clearRect(0, 0, W, H);
  const rects = [...state.cardRects.entries()];
  if (!rects.length) { miniBounds = null; return; }
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [, r] of rects) {
    minX = Math.min(minX, r.x); minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w); maxY = Math.max(maxY, r.y + r.h);
  }
  const pad = 10;
  const bw = Math.max(1, maxX - minX), bh = Math.max(1, maxY - minY);
  const k = Math.min((W - pad * 2) / bw, (H - pad * 2) / bh);
  const ox = (W - bw * k) / 2 - minX * k;
  const oy = (H - bh * k) / 2 - minY * k;
  miniBounds = { minX, minY, k, ox, oy };
  const toMini = (x, y) => ({ x: x * k + ox, y: y * k + oy });
  const miniEdge = cssVar('--vs-mini-edge', 'rgba(110, 140, 180, 0.35)');
  const miniCard = cssVar('--vs-mini-card', '#2e4566');
  const miniDim = cssVar('--vs-mini-dim', '#3b4350');
  const miniStart = cssVar('--vs-success', '#2f7a55');
  const miniSelected = cssVar('--vs-accent-hover', '#6ea8fe');
  const miniViewport = cssVar('--vs-mini-viewport', 'rgba(255, 255, 255, 0.75)');

  // edges
  ctx.strokeStyle = miniEdge;
  ctx.lineWidth = 1;
  for (const [id, node] of Object.entries(state.data.nodes || {})) {
    if (!node || !Array.isArray(node.choices)) continue;
    if (!nodeFilterActive() && state.collapsedNodes.has(id)) continue;
    const rect = state.cardRects.get(id);
    if (!rect) continue;
    for (const c of node.choices) {
      if (!c || !c.to_id) continue;
      const tr = state.cardRects.get(c.to_id);
      if (!tr) continue;
      const a = toMini(rect.x + rect.w, rect.y + rect.h / 2);
      const b = toMini(tr.x, tr.y + tr.h / 2);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    }
  }
  // cards
  for (const [id, r] of rects) {
    const p = toMini(r.x, r.y);
    const w = Math.max(3, r.w * k), h = Math.max(2, r.h * k);
    let fill = miniCard;
    if (state.reachable && !state.reachable.has(id)) fill = miniDim;
    if (state.data.start_node === id) fill = miniStart;
    if (state.selectedIds && state.selectedIds.has(id)) fill = miniSelected;
    ctx.fillStyle = fill;
    ctx.fillRect(p.x, p.y, w, h);
  }
  // viewport
  const vs = getViewportSize();
  const vx = (-state.view.x / state.view.k) * k + ox;
  const vy = (-state.view.y / state.view.k) * k + oy;
  const vw = (vs.w / state.view.k) * k;
  const vh = (vs.h / state.view.k) * k;
  ctx.strokeStyle = miniViewport;
  ctx.lineWidth = 1;
  ctx.strokeRect(vx, vy, vw, vh);
}

function minimapClick(ev) {
  if (!miniBounds) return;
  const canvas = $('#minimap');
  const r = canvas.getBoundingClientRect();
  const mx = (ev.clientX - r.left) * (MINIMAP_W / r.width);
  const my = (ev.clientY - r.top) * (MINIMAP_H / r.height);
  const wx = (mx - miniBounds.ox) / miniBounds.k;
  const wy = (my - miniBounds.oy) / miniBounds.k;
  const vs = getViewportSize();
  const k = currentViewTarget().k;
  cancelViewAnimation();
  state.view.k = k;
  state.view.x = vs.w / 2 - wx * k;
  state.view.y = vs.h / 2 - wy * k;
  applyTransform();
  renderMinimap();
}

/* --------------------------------------------------------- add/delete/rename */

function uniqueNodeId(base = 'node') {
  const nodes = state.data.nodes;
  if (!nodes[base]) return base;
  let i = 1;
  while (nodes[`${base}_${i}`]) i++;
  return `${base}_${i}`;
}

function addNode(x, y, opts = {}) {
  const id = uniqueNodeId('node');
  state.data.nodes[id] = { text: ['', ''] };
  state.layout[id] = {
    x: typeof x === 'number' ? x : 80,
    y: typeof y === 'number' ? y : 80,
  };
  if (!state.data.start_node || !getNode(state.data.start_node)) {
    state.data.start_node = id;
  }
  markDirty();
  scheduleWorkspaceSave();
  scheduleValidate();
  renderTree();
  if (opts.select !== false) {
    selectNode(id);
    toast(`已新增节点 ${id}`, 'ok');
  } else if (opts.toast !== false) {
    toast(`已新增节点 ${id}`, 'ok');
  }
  return id;
}

function addNodeAtCenter() {
  const host = $('#treeViewport');
  const rect = host.getBoundingClientRect();
  const wp = worldPointFromClient(rect.left + rect.width / 2, rect.top + rect.height / 2);
  addNode(wp.x - CARD_W / 2, wp.y - 50);
}

async function duplicateNode(id) {
  const node = getNode(id);
  if (!node) return;
  const newId = uniqueNodeId(`${id}_copy`);
  state.data.nodes[newId] = deepClone(node);
  const pos = state.layout[id] || { x: 60, y: 60 };
  state.layout[newId] = { x: pos.x + 40, y: pos.y + 50 };
  markDirty();
  scheduleWorkspaceSave();
  scheduleValidate();
  renderTree();
  selectNode(newId);
  toast(`已复制为 ${newId}`, 'ok');
}

function cloneNodesGroup(ids, offset, label) {
  const list = [];
  for (const id of (ids || [])) {
    if (id && getNode(id) && !list.includes(id)) list.push(id);
  }
  if (!list.length) return [];
  ensurePositions(false);
  const mapping = new Map();
  const used = new Set(Object.keys(state.data.nodes || {}));
  for (const id of list) {
    const base = `${id}_copy`;
    let nid = base;
    if (used.has(nid)) {
      let i = 1;
      while (used.has(`${base}_${i}`)) i++;
      nid = `${base}_${i}`;
    }
    used.add(nid);
    mapping.set(id, nid);
  }
  const newIds = [];
  for (const id of list) {
    const clone = deepClone(getNode(id));
    if (clone && Array.isArray(clone.choices)) {
      for (const c of clone.choices) {
        if (c && c.to_id && mapping.has(c.to_id)) c.to_id = mapping.get(c.to_id);
      }
    }
    const nid = mapping.get(id);
    state.data.nodes[nid] = clone;
    const pos = state.layout[id] || { x: 60, y: 60 };
    state.layout[nid] = { x: pos.x + offset.x, y: pos.y + offset.y };
    newIds.push(nid);
  }
  state.selectedIds = new Set(newIds);
  state.selectedId = newIds[0] || null;
  markDirty(label || '复制节点');
  scheduleWorkspaceSave();
  scheduleValidate();
  renderTree();
  renderInspector();
  updateSelInfo();
  notifyTodoChanged();
  toast(newIds.length > 1 ? `已复制为 ${newIds.length} 个节点` : `已复制为 ${newIds[0]}`, 'ok');
  return newIds;
}

async function duplicateSelectedNodes() {
  const ids = getSelectedNodeIds();
  if (!ids.length) return;
  if (ids.length === 1) { await duplicateNode(ids[0]); return; }
  cloneNodesGroup(ids, { x: 40, y: 50 }, '复制多个节点');
}

function copySelectedNodes(opts = {}) {
  const ids = getSelectedNodeIds();
  if (!ids.length) {
    if (!opts.silent) toast('先选中要复制的节点', 'err');
    return false;
  }
  ensurePositions(false);
  nodeClipboard = {
    entries: ids.map(id => ({
      id,
      node: deepClone(getNode(id)),
      layout: state.layout[id] ? { x: state.layout[id].x, y: state.layout[id].y } : { x: 80, y: 80 },
    })),
    pasteCount: 0,
  };
  updateBulkButtons();
  if (!opts.silent) {
    setStatus(`已复制 ${ids.length} 个节点`);
    toast(`已复制 ${ids.length} 个节点`, 'ok');
  }
  return true;
}

async function cutSelectedNodes() {
  const ids = getSelectedNodeIds();
  if (!ids.length) { toast('先选中要剪切的节点', 'err'); return false; }
  copySelectedNodes({ silent: true });
  const ok = await deleteNodes(ids, { confirm: false, toast: false, label: '剪切节点' });
  if (ok) {
    setStatus(`已剪切 ${ids.length} 个节点`);
    toast(`已剪切 ${ids.length} 个节点`, 'ok');
  }
  return ok;
}

function pasteNodes() {
  if (!nodeClipboard || !Array.isArray(nodeClipboard.entries) || !nodeClipboard.entries.length) {
    toast('剪贴板为空', 'err');
    return false;
  }
  const entries = nodeClipboard.entries.filter(entry => entry && entry.node && entry.id);
  if (!entries.length) { toast('剪贴板为空', 'err'); return false; }
  const mapping = new Map();
  const used = new Set(Object.keys(state.data.nodes || {}));
  for (const entry of entries) {
    const base = `${entry.id}_copy`;
    let nid = base;
    if (used.has(nid)) {
      let i = 1;
      while (used.has(`${base}_${i}`)) i++;
      nid = `${base}_${i}`;
    }
    used.add(nid);
    mapping.set(entry.id, nid);
  }
  nodeClipboard.pasteCount = (nodeClipboard.pasteCount || 0) + 1;
  const offset = { x: 40 * nodeClipboard.pasteCount, y: 50 * nodeClipboard.pasteCount };
  const newIds = [];
  for (const entry of entries) {
    const newId = mapping.get(entry.id);
    const clone = deepClone(entry.node);
    if (clone && Array.isArray(clone.choices)) {
      for (const c of clone.choices) {
        if (c && c.to_id && mapping.has(c.to_id)) c.to_id = mapping.get(c.to_id);
      }
    }
    state.data.nodes[newId] = clone;
    const l = entry.layout || { x: 80, y: 80 };
    state.layout[newId] = { x: l.x + offset.x, y: l.y + offset.y };
    newIds.push(newId);
  }
  state.selectedIds = new Set(newIds);
  state.selectedId = newIds[0] || null;
  markDirty(entries.length > 1 ? '粘贴多个节点' : '粘贴节点');
  scheduleWorkspaceSave();
  scheduleValidate();
  renderTree();
  renderInspector();
  updateSelInfo();
  notifyTodoChanged();
  toast(`已粘贴 ${newIds.length} 个节点`, 'ok');
  setStatus(`已粘贴 ${newIds.length} 个节点`);
  return true;
}

function selectAllVisibleNodes() {
  const ids = nodeIds().filter(id => state.visibleIds && state.visibleIds.has(id));
  if (!ids.length) { toast('当前没有可见节点', 'err'); return; }
  state.selectedIds = new Set(ids);
  state.selectedId = ids[0];
  setSelectionClasses();
  drawEdges();
  renderInspector();
  updateSelInfo();
  setStatus(`已选中 ${ids.length} 个可见节点`);
}

async function deleteNodes(ids, opts = {}) {
  const list = [];
  for (const id of (ids || [])) {
    if (id && getNode(id) && !list.includes(id)) list.push(id);
  }
  if (!list.length) return false;
  const idSet = new Set(list);
  const incoming = [];
  for (const [otherId, other] of Object.entries(state.data.nodes || {})) {
    if (idSet.has(otherId)) continue;
    if (!other || !Array.isArray(other.choices)) continue;
    other.choices.forEach((c, ci) => {
      if (c && idSet.has(c.to_id)) incoming.push(`${otherId}[${ci}]`);
    });
  }
  if (opts.confirm !== false) {
    const title = list.length === 1 ? '删除节点' : `删除 ${list.length} 个节点`;
    let msg;
    if (list.length === 1) {
      msg = `确定删除节点「${list[0]}」吗？` +
        (incoming.length ? `\n\n有 ${incoming.length} 条连线指向它：${incoming.slice(0, 8).join('、')}${incoming.length > 8 ? '…' : ''}\n删除后这些选项的 to_id 会被清空（成为占位空行）。` : '');
    } else {
      msg = `确定删除这 ${list.length} 个节点吗？\n${list.slice(0, 12).join('、')}${list.length > 12 ? '…' : ''}` +
        (incoming.length ? `\n\n有 ${incoming.length} 条连线指向它们：${incoming.slice(0, 8).join('、')}${incoming.length > 8 ? '…' : ''}\n删除后这些选项的 to_id 会被清空（成为占位空行）。` : '');
    }
    const ok = await askConfirm(title, msg, '删除', true);
    if (!ok) return false;
  }
  for (const other of Object.values(state.data.nodes || {})) {
    if (!other || !Array.isArray(other.choices)) continue;
    for (const c of other.choices) {
      if (c && idSet.has(c.to_id)) c.to_id = '';
    }
  }
  for (const id of list) {
    delete state.data.nodes[id];
    delete state.layout[id];
    if (state.collapsedNodes.delete(id)) saveCollapsedNodes();
    if (state.segmentEdit && state.segmentEdit.nodeId === id) state.segmentEdit = null;
  }
  if (idSet.has(state.data.start_node) || !getNode(state.data.start_node)) {
    state.data.start_node = nodeIds()[0] || '';
  }
  for (const id of list) {
    if (state.selectedIds) state.selectedIds.delete(id);
  }
  const restSelected = getSelectedNodeIds();
  if (state.selectedId && idSet.has(state.selectedId)) {
    state.selectedId = restSelected[0] || null;
  }
  if (state.selectedId && state.selectedIds) state.selectedIds.add(state.selectedId);
  if (!state.selectedId && state.selectedIds && !restSelected.length) state.selectedIds = new Set();
  pruneWholeDrafts();
  markDirty(opts.label || (list.length > 1 ? '删除多个节点' : '删除节点'));
  scheduleWorkspaceSave();
  scheduleValidate();
  renderTree();
  renderInspector();
  updateSelInfo();
  notifyTodoChanged();
  if (opts.toast !== false) {
    toast(list.length > 1 ? `已删除 ${list.length} 个节点` : `已删除节点 ${list[0]}`, 'ok');
  }
  return true;
}

async function deleteNode(id) {
  return deleteNodes([id]);
}

function renameNode(oldId, newIdRaw) {
  const newId = String(newIdRaw || '').trim();
  if (!newId) { toast('节点 id 不能为空', 'err'); renderInspector(); return; }
  if (newId === oldId) { renderInspector(); return; }
  if (getNode(newId)) { toast(`节点 id「${newId}」已存在`, 'err'); renderInspector(); return; }
  const newNodes = {};
  for (const [id, node] of Object.entries(state.data.nodes)) {
    newNodes[id === oldId ? newId : id] = node;
  }
  state.data.nodes = newNodes;
  for (const node of Object.values(state.data.nodes)) {
    if (!node || !Array.isArray(node.choices)) continue;
    for (const c of node.choices) {
      if (c && c.to_id === oldId) c.to_id = newId;
    }
  }
  if (state.data.start_node === oldId) state.data.start_node = newId;
  if (state.layout[oldId]) {
    state.layout[newId] = state.layout[oldId];
    delete state.layout[oldId];
  }
  if (state.selectedId === oldId) state.selectedId = newId;
  if (state.selectedIds && state.selectedIds.has(oldId)) {
    state.selectedIds.delete(oldId);
    state.selectedIds.add(newId);
  }
  if (state.segmentEdit && state.segmentEdit.nodeId === oldId) state.segmentEdit.nodeId = newId;
  if (state.collapsedNodes.has(oldId)) {
    state.collapsedNodes.delete(oldId);
    state.collapsedNodes.add(newId);
    saveCollapsedNodes();
  }
  remapWholeDraftNode(oldId, newId);
  markDirty();
  scheduleWorkspaceSave();
  scheduleValidate();
  renderTree();
  renderInspector();
  refreshVarsView();
  notifyTodoChanged();
  toast(`节点已重命名为 ${newId}`, 'ok');
}

/* --------------------------------------------------------- inspector */

const COLLAPSE_TRI = '';
const COLLAPSE_TRI_COLLAPSED = '';

function choiceLabel(i) {
  return i < 26 ? String.fromCharCode(65 + i) : String(i + 1);
}

function buildTargetSelect(ids, toId, dangling) {
  const targetInput = el('input', {
    class: 'choice-target inline-input' + (dangling ? ' dangling' : ''),
    type: 'text',
    value: toId || '',
    list: 'nodeIdList',
    autocomplete: 'off',
    placeholder: '搜索节点 id / 正文（留空 = 占位空行）',
    title: '输入关键词搜索目标节点；留空表示占位空行；不存在的 id 会标红',
  });
  targetInput.addEventListener('focus', () => targetInput.select());
  return targetInput;
}

function makeSection(title, key, headerExtras = []) {
  const collapsed = isSectionCollapsed(key);
  const section = el('div', { class: 'insp-section collapsible' + (collapsed ? ' collapsed' : ''), id: `sec-${key}` });
  const tri = el('span', { class: 'tri' }, collapsed ? COLLAPSE_TRI_COLLAPSED : COLLAPSE_TRI);
  const h4 = el('h4', null, tri, el('span', null, title));
  const spacer = el('span', { class: 'spacer' });
  h4.append(spacer);
  for (const extra of headerExtras) {
    extra.addEventListener('click', (e) => e.stopPropagation());
    h4.append(extra);
  }
  h4.addEventListener('click', () => {
    if (isSectionCollapsed(key)) focusInspectorSection(key);
    else {
      collapsedSectionsSet().add(key);
      if (state.inspDirActive === key) state.inspDirActive = null;
    }
    rerenderInspector();
  });
  section.append(h4);
  const content = el('div', { class: 'coll-body' });
  section.append(content);
  section._content = content;
  return section;
}

function makeHintDetails(text, label = '说明') {
  const d = el('details', { class: 'sec-help' });
  d.append(el('summary', null, label), el('div', { class: 'sec-hint' }, text));
  return d;
}

function rerenderInspector() {
  const content = $('#inspContent');
  const dir = $('#inspDir');
  const scrollTop = content ? content.scrollTop : 0;
  const dirTop = dir ? dir.scrollTop : 0;
  renderInspector();
  if (content) content.scrollTop = scrollTop;
  if (dir) dir.scrollTop = dirTop;
}

function scrollInspectorToChoice(ci) {
  const row = document.getElementById(`choice-row-${ci}`);
  if (row) {
    focusInspectorSection('choices');
    rerenderInspector();
    lockInspDirSync();
    const target = document.getElementById(`choice-row-${ci}`);
    if (target) target.scrollIntoView({ block: 'center', behavior: 'smooth' });
    target?.classList.add('flash-row');
    setTimeout(() => target?.classList.remove('flash-row'), 900);
  }
}

function setTextViewSilent(mode) {
  state.textView = mode === 'paragraph' ? 'paragraph' : 'sentence';
  try { localStorage.setItem('plotEditorTextView', state.textView); } catch (e) {}
}

function setTextView(mode) {
  setTextViewSilent(mode);
  rerenderInspector();
}

function setRandomTextViewSilent(mode) {
  state.randomTextView = mode === 'paragraph' ? 'paragraph' : 'sentence';
  try { localStorage.setItem('plotEditorRandomTextView', state.randomTextView); } catch (e) {}
}

function setRandomTextView(mode) {
  setRandomTextViewSilent(mode);
  rerenderInspector();
}

function openNodeSection(nodeId, sectionKey, choiceIndex) {
  if (!getNode(nodeId)) return;
  switchTab('tree');
  selectNode(nodeId);
  if (sectionKey && sectionKey !== 'node') {
    state.inspDirActive = sectionKey;
    if (isSectionCollapsed(sectionKey)) {
      collapsedSectionsSet().delete(sectionKey);
    }
    rerenderInspector();
  }
  requestAnimationFrame(() => {
    if (choiceIndex !== undefined && choiceIndex !== null) {
      scrollInspectorToChoice(choiceIndex);
      return;
    }
    scrollInspectorToSection(sectionKey);
  });
}

function renderInspector(inspOpts = {}) {
  if (activeTokenChipEdit) activeTokenChipEdit.finish(true);
  const empty = $('#inspectorEmpty');
  const body = $('#inspectorBody');
  const headHost = $('#inspHead');
  const dirHost = $('#inspDir');
  const contentHost = $('#inspContent');
  const id = state.selectedId;
  const node = id ? getNode(id) : null;
  const section = inspOpts.section && inspectorSectionKeys().includes(inspOpts.section) ? inspOpts.section : null;
  if (state.inspNodeId !== (id || null)) {
    state.inspNodeId = id || null;
    if (state.segmentEdit && state.segmentEdit.nodeId !== state.inspNodeId) state.segmentEdit = null;
    state.inspectorScrollLock = false;
    if (id) focusInspectorSection(section || 'basic');
    else state.inspDirActive = null;
    if (contentHost) contentHost.scrollTop = 0;
  } else if (id && section) {
    focusInspectorSection(section);
  }
  if (!id || !node || typeof node !== 'object') {
    empty.classList.remove('hidden');
    body.classList.add('hidden');
    headHost.replaceChildren();
    dirHost.replaceChildren();
    contentHost.replaceChildren();
    return;
  }
  empty.classList.add('hidden');
  body.classList.remove('hidden');
  const frag = document.createDocumentFragment();

  // ---- header ----
  const idInput = el('input', {
    id: 'node-id-input',
    class: 'node-id',
    type: 'text',
    value: id,
    title: '节点 id（回车或失焦重命名，同时更新所有连线）',
    'data-native-undo': true,
  });
  idInput.addEventListener('change', () => renameNode(id, idInput.value));
  idInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') idInput.blur();
    if (e.key === 'Escape') { idInput.value = id; idInput.blur(); }
  });
  const isStart = state.data.start_node === id;
  const headIss = state.nodeIssues && state.nodeIssues.get(id);
  const head = el('div', { class: 'insp-head' },
    el('div', { class: 'id-row' },
      idInput,
      el('button', {
        class: 'btn small icon',
        title: '复制节点 id',
        on: { click: async () => {
          try { await navigator.clipboard.writeText(id); toast(`已复制 ${id}`, 'ok'); }
          catch (e) { toast('复制失败：浏览器未授权剪贴板', 'err'); }
        } },
      }, '⧉'),
      el('button', {
        class: 'btn small icon',
        title: '定位并居中此节点',
        on: { click: () => centerOnNode(id) },
      }, '◎'),
    ),
    el('div', { class: 'head-sub' },
      isStart ? el('span', { class: 'node-badge' }, '起点节点') : null,
      headIss && headIss.errors ? el('span', { class: 'pill err', title: '在问题页可逐个定位' }, `${headIss.errors} 错误`) : null,
      headIss && headIss.warnings ? el('span', { class: 'pill warn', title: '在问题页可逐个定位' }, `${headIss.warnings} 警告`) : null,
      el('span', { class: 'spacer' }),
      el('span', { class: 'muted small' }, `正文 ${Math.floor((Array.isArray(node.text) ? node.text.length : 0) / 2)} 段 · 选项 ${Array.isArray(node.choices) ? node.choices.length : 0} 条 · 随机 ${Array.isArray(node.random_texts) ? node.random_texts.length : 0} 条`),
    ),
  );
  headHost.replaceChildren(head);

  // ---- basic ----
  const basic = makeSection('基本设置', 'basic');
  const hideCheck = el('input', { id: 'hide-bar-check', type: 'checkbox', checked: Boolean(node.hide_bar) });
  hideCheck.addEventListener('change', () => {
    if (hideCheck.checked) node.hide_bar = true;
    else delete node.hide_bar;
    markDirty();
    scheduleTreeRender();
    scheduleValidate();
  });
  basic._content.append(el('label', { class: 'check' }, hideCheck, '隐藏底栏（hide_bar）'));
  basic._content.append(el('div', { class: 'sec-hint', style: { marginTop: '5px' } }, '开场介绍 / 不让玩家中途存档或跳过的地方才勾选。'));
  basic._content.append(buildTodoInspectorField(node));
  frag.append(basic);

  // ---- text ----
  const pinyinEnabled = featureEnabled('pinyin');
  const textSec = makeSection('正文段落（text）', 'text');
  const textOpts = {
    nodeId: id,
    arrGet: () => node.text,
    arrSet: (v) => { node.text = v; },
    rawLabel: '正文',
    idPrefix: 'text',
    rowKeyBase: `${id}:text`,
    onChange: () => { markDirty(); scheduleTreeRender(); scheduleValidate(); },
    onStructural: () => { markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); },
  };
  if (!pinyinEnabled) {
    textSec._content.append(el('div', { class: 'text-toolbar' },
      el('span', { class: 'muted small' }, '纯文本编辑：每行一段（「拼音与分词」插件已关闭）')));
    buildWholeTextView(textSec._content, { ...textOpts, plain: true });
  } else {
    const textToolbar = el('div', { class: 'text-toolbar' });
    const viewSeg = el('div', { class: 'seg', title: '在单句列表和整段视图之间切换' });
    const mkViewBtn = (mode, label) => {
      const b = el('button', { class: 'seg-btn' + (state.textView === mode ? ' active' : '') }, label);
      b.addEventListener('click', () => {
        if (state.textView === mode) return;
        setTextView(mode);
      });
      return b;
    };
    viewSeg.append(mkViewBtn('sentence', '单句视图'), mkViewBtn('paragraph', '整段视图'));
    textToolbar.append(
      viewSeg,
      el('span', { class: 'muted small' },
        state.textView === 'paragraph' ? '整段编辑，点击「应用并自动分行」写回 text' : '逐段显示逐块配对预览：单击预览块改拼音，点 ✎ 展开编辑'),
    );
    textSec._content.append(textToolbar);
    if (state.textView === 'paragraph') {
      buildWholeTextView(textSec._content, textOpts);
    } else {
      appendTextArrayEditor(textSec._content, {
        ...textOpts,
        segmentKind: 'text',
        segmentRtIndex: null,
      });
    }
  }
  frag.append(textSec);

  // ---- random texts ----
  const randSec = makeSection('随机正文（random_texts）', 'random', [
    el('button', { class: 'btn small primary', title: '添加随机正文', 'aria-label': '添加随机正文' }, '＋'),
  ]);
  randSec._content.append(makeHintDetails(
    '条件成立（condition 为空则总是可用）的随机正文参与抽选；每条有权重 weight（默认 1），抽中概率 = 该条权重 ÷ 所有符合条件随机正文的权重之和（权重 0 不会被抽到；全为 0 时退回等概率）。每条有独立的 text 数组。抽中的那一条在选项的 condition 里叫 random_text（就是这里的编号，从 1 开始）：写 random_text == 2 就只有抽中第 2 条时才显示那个选项。'));
  const randAddBtn = randSec.querySelector('h4 .btn') || null;
  if (randAddBtn) {
    randAddBtn.addEventListener('click', () => {
      if (!Array.isArray(node.random_texts)) node.random_texts = [];
      node.random_texts.push({ text: ['', ''] });
      const ri = node.random_texts.length - 1;
      collapsedSectionsSet().delete('random');
      state.randomOpen.add(`${id}:rand:${ri}`);
      markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector();
    });
  }
  const randList = el('div');
  const randToolbar = el('div', { class: 'text-toolbar' });
  if (!pinyinEnabled) {
    randToolbar.append(el('span', { class: 'muted small' }, '纯文本编辑：每行一段（「拼音与分词」插件已关闭）'));
  } else {
    const randViewSeg = el('div', { class: 'seg', title: '在单句列表和整段视图之间切换随机正文' });
    for (const [mode, label] of [['sentence', '单句视图'], ['paragraph', '整段视图']]) {
      const button = el('button', { class: 'seg-btn' + (state.randomTextView === mode ? ' active' : '') }, label);
      button.addEventListener('click', () => {
        if (state.randomTextView !== mode) setRandomTextView(mode);
      });
      randViewSeg.append(button);
    }
    randToolbar.append(randViewSeg, el('span', { class: 'muted small' },
      state.randomTextView === 'paragraph' ? '整段编辑，应用后写回当前随机正文' : '逐段显示逐块配对预览：单击预览块改拼音，点 ✎ 展开编辑'));
  }
  randSec._content.append(randToolbar);
  randSec._content.append(randList);
  if (!Array.isArray(node.random_texts) || node.random_texts.length === 0) {
    randList.append(el('div', { class: 'empty-list' }, '还没有随机正文。点上方「＋」添加。'));
  } else {
    node.random_texts.forEach((rtRaw, ri) => {
      if (!rtRaw || typeof rtRaw !== 'object') node.random_texts[ri] = {};
      const rt = node.random_texts[ri];
      const openKey = `${id}:rand:${ri}`;
      const open = state.randomOpen.has(openKey);
      const item = el('div', { class: 'random-row' + (open ? ' open' : ' collapsed'), id: `random-row-${ri}` });
      const preview = nodeTextPreview({ random_texts: [rt] }, 46) || '(无正文)';
      const top = el('div', { class: 'r-top' });
      const toggleBtn = el('button', { class: 'mini-btn tri-btn' + (open ? ' is-open' : ''), title: open ? '收起' : '展开' }, COLLAPSE_TRI);
      const title = el('span', { class: 'idx-badge r-idx', title: '点击展开 / 收起' }, String(ri + 1));
      const prevSpan = el('span', { class: 'muted small', style: { flex: '1', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' } }, preview);
      const toggle = () => {
        if (state.randomOpen.has(openKey)) state.randomOpen.delete(openKey);
        else state.randomOpen.add(openKey);
        rerenderInspector();
      };
      toggleBtn.addEventListener('click', toggle);
      title.addEventListener('click', toggle);
      prevSpan.addEventListener('click', toggle);
      const weightInput = el('input', {
        class: 'r-weight', type: 'number', min: '0', step: 'any',
        value: Number.isFinite(rt.weight) ? String(rt.weight) : '',
        placeholder: '1', title: '抽选权重 weight（默认 1；概率 = 权重 ÷ 所有符合条件随机正文的权重之和；0 = 不会抽到）',
      });
      weightInput.addEventListener('input', () => {
        const raw = weightInput.value.trim();
        if (raw === '') delete rt.weight;
        else {
          const n = Number(raw);
          if (Number.isFinite(n)) rt.weight = n;
        }
        markDirty(); scheduleTreeRender(); scheduleValidate();
      });
      const weightWrap = el('label', { class: 'r-weight-wrap', title: '抽选权重 weight（默认 1；概率 = 权重 ÷ 所有符合条件随机正文的权重之和；0 = 不会抽到）' },
        el('span', { class: 'muted small' }, '权重'), weightInput);
      top.append(toggleBtn, title, prevSpan, weightWrap);
      top.append(
        el('button', { class: 'mini-btn', title: '上移', on: { click: () => { if (ri > 0) { [node.random_texts[ri - 1], node.random_texts[ri]] = [node.random_texts[ri], node.random_texts[ri - 1]]; swapRandomDraft(id, ri - 1, ri); markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } } }, '↑'),
        el('button', { class: 'mini-btn', title: '下移', on: { click: () => { if (ri < node.random_texts.length - 1) { [node.random_texts[ri + 1], node.random_texts[ri]] = [node.random_texts[ri], node.random_texts[ri + 1]]; swapRandomDraft(id, ri, ri + 1); markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } } }, '↓'),
        el('button', { class: 'mini-btn', title: '删除该随机正文', on: { click: () => { node.random_texts.splice(ri, 1); state.randomOpen.delete(openKey); dropRandomDraft(id, ri, node.random_texts.length); pruneWholeDrafts(); markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } }, '✕'),
      );
      item.append(top);
      if (open) {
        const bodyWrap = el('div');
        const condField = el('div', { class: 'field' });
        condField.append(el('label', null, '可用条件（condition，留空 = 总是可用）'));
        const condInput = el('input', { class: 'r-cond', type: 'text', value: rt.condition || '', placeholder: '显示条件（可留空）' });
        const condMsg = el('div', { class: 'token-mismatch' });
        const syncCond = () => {
          const err = conditionSyntaxError(condInput.value);
          condMsg.textContent = err ? `条件语法错误：${err}` : '';
          const v = condInput.value.trim();
          if (v) rt.condition = condInput.value; else delete rt.condition;
        };
        condInput.addEventListener('input', () => {
          syncCond();
          markDirty(); scheduleTreeRender(); scheduleValidate();
        });
        syncCond();
        const condTools = makeConditionTools(condInput);
        condField.append(condTools, condMsg);
        bodyWrap.append(condField);
        const randomTextOpts = {
          nodeId: id,
          arrGet: () => rt.text,
          arrSet: (v) => { rt.text = v; },
          idPrefix: `rand-${ri}`,
          rowKeyBase: `${id}:rand-${ri}`,
          rawLabel: `随机正文 ${ri + 1}`,
          onChange: () => { markDirty(); scheduleTreeRender(); scheduleValidate(); },
          onStructural: () => { markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); },
          segmentKind: 'random',
          segmentRtIndex: ri,
        };
        if (!pinyinEnabled) buildWholeTextView(bodyWrap, { ...randomTextOpts, plain: true });
        else if (state.randomTextView === 'paragraph') buildWholeTextView(bodyWrap, randomTextOpts);
        else appendTextArrayEditor(bodyWrap, { ...randomTextOpts, numberLabel: (pairIndex) => `${ri + 1}.${pairIndex + 1}` });
        item.append(bodyWrap);
      }
      randList.append(item);
    });
  }
  frag.append(randSec);

  // ---- choices ----
  const choicesSec = makeSection('选项与连线（choices）', 'choices', [
    el('button', { class: 'btn small primary', title: '添加选项', 'aria-label': '添加选项' }, '＋'),
  ]);
  const choiceAddBtn = choicesSec.querySelector('h4 .btn');
  if (choiceAddBtn) {
    choiceAddBtn.addEventListener('click', () => {
      if (!Array.isArray(node.choices)) node.choices = [];
      node.choices.push({ text: '', to_id: '' });
      collapsedSectionsSet().delete('choices');
      markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector();
    });
  }
  choicesSec._content.append(makeHintDetails('text 为空但有 to_id = 自动直跳（不打断玩家）；to_id 为空 = 占位空行；该页最后一次选项会自动结束这一节点。也可以直接从卡片右侧圆点拖线到其它节点来改 to_id / 新增选项。显示条件里可以写 random_text == N（N = 这一节抽中的随机正文序号，见「随机正文」里的编号），让同一节点按抽中的随机正文显示不同的选项。'));
  if (!Array.isArray(node.choices)) {
    choicesSec._content.append(el('div', { class: 'empty-list' }, '没有 choices 字段：游戏会把它当作结局节点（这条剧情走到这里就结束）。'));
    if (hasGameDirectiveInText(node.text)) {
      choicesSec._content.append(el('div', { class: 'notice' },
        '注意：正文含小游戏指令 #(sgm,…)，小游戏结束后还需要出口，否则会被当成结局。'));
    }
  } else if (node.choices.length === 0) {
    choicesSec._content.append(el('div', { class: 'empty-list' }, 'choices 是空数组：这是一个结局节点。'));
  } else {
    const ids = nodeIds();
    node.choices.forEach((choiceRaw, ci) => {
      if (!choiceRaw || typeof choiceRaw !== 'object') node.choices[ci] = {};
      const c = node.choices[ci];
      const dangling = c.to_id && !getNode(c.to_id);
      const placeholder = !c.text && !c.to_id;
      const row = el('div', {
        class: 'choice-row' + (dangling ? ' dangling' : '') + (placeholder ? ' placeholder' : ''),
        id: `choice-row-${ci}`,
      });
      const top = el('div', { class: 'choice-top' });
      const label = choiceLabel(ci);
      top.append(el('span', { class: 'c-no' }, label));
      const targetInput = buildTargetSelect(ids, c.to_id, dangling);
      const updateRowClasses = () => {
        row.classList.toggle('dangling', Boolean(c.to_id) && !getNode(c.to_id));
        row.classList.toggle('placeholder', !String(c.text || '').trim() && !c.to_id);
        targetInput.classList.toggle('dangling', Boolean(c.to_id) && !getNode(c.to_id));
      };
      const syncTarget = () => {
        c.to_id = targetInput.value.trim();
        if (!('text' in c)) c.text = '';
        updateRowClasses();
        markDirty(); scheduleTreeRender(); scheduleValidate();
      };
      targetInput.addEventListener('input', syncTarget);
      targetInput.addEventListener('change', syncTarget);
      top.append(targetInput);
      top.append(
        el('button', { class: 'mini-btn', title: '定位目标节点', disabled: !c.to_id || !getNode(c.to_id), on: { click: () => { if (c.to_id && getNode(c.to_id)) selectNode(c.to_id, { center: true }); } } }, '◎'),
        el('button', { class: 'mini-btn', title: '上移', on: { click: () => { if (ci > 0) { [node.choices[ci - 1], node.choices[ci]] = [node.choices[ci], node.choices[ci - 1]]; markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } } }, '↑'),
        el('button', { class: 'mini-btn', title: '下移', on: { click: () => { if (ci < node.choices.length - 1) { [node.choices[ci + 1], node.choices[ci]] = [node.choices[ci], node.choices[ci + 1]]; markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } } }, '↓'),
        el('button', { class: 'mini-btn', title: '复制选项', on: { click: () => { node.choices.splice(ci + 1, 0, deepClone(c)); markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } }, '⧉'),
        el('button', { class: 'mini-btn', title: '删除选项', on: { click: () => { node.choices.splice(ci, 1); markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } }, '✕'),
      );
      row.append(top);

      const textInput = el('input', {
        class: 'choice-text inline-input',
        type: 'text',
        value: c.text ?? '',
        placeholder: '选项文本（留空 + 有目标 = 自动直跳）',
        title: '',
      });
      textInput.addEventListener('input', () => {
        if (!('text' in c)) c.text = '';
        c.text = textInput.value;
        updateRowClasses();
        markDirty(); scheduleTreeRender(); scheduleValidate();
      });
      row.append(textInput);

      const condInput = el('input', {
        class: 'choice-cond inline-input',
        type: 'text',
        value: c.condition || '',
        placeholder: '显示条件（可留空）',
        title: '',
      });
      const condMsg = el('div', { class: 'token-mismatch' });
      const syncCond = () => {
        const err = conditionSyntaxError(condInput.value);
        condMsg.textContent = err ? `条件语法错误：${err}` : '';
        const v = condInput.value.trim();
        if (v) c.condition = condInput.value; else delete c.condition;
      };
      condInput.addEventListener('input', () => {
        syncCond();
        markDirty(); scheduleTreeRender(); scheduleValidate();
      });
      syncCond();
      row.append(makeConditionTools(condInput), condMsg);
      choicesSec._content.append(row);
    });
  }
  frag.append(choicesSec);

  // ---- effects ----
  const effectsSec = makeSection('效果（effects）', 'effects', [
    el('button', { class: 'btn small primary', title: '添加效果', 'aria-label': '添加效果' }, '＋'),
  ]);
  const effectAddBtn = effectsSec.querySelector('h4 .btn');
  if (effectAddBtn) {
    effectAddBtn.addEventListener('click', () => {
      if (!Array.isArray(node.effects)) node.effects = [];
      node.effects.push({ op: 'set', key: '', value: 0 });
      collapsedSectionsSet().delete('effects');
      markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector();
    });
  }
  effectsSec._content.append(makeHintDetails('进入这段剧情时修改变量或获得道具；选择操作后填写目标与值，取反与获得道具不需要值。条件留空时总是执行。'));
  if (!Array.isArray(node.effects) || node.effects.length === 0) {
    effectsSec._content.append(el('div', { class: 'empty-list' }, '没有 effects（进入该节点时不会修改变量或发放道具）。'));
  } else {
    node.effects.forEach((effRaw, ei) => {
      if (!effRaw || typeof effRaw !== 'object') node.effects[ei] = { op: 'set', key: '', value: 0 };
      const eff = node.effects[ei];
      const row = el('div', { class: 'effect-row', id: `effect-row-${ei}` });
      const opSel = opts([
        { value: 'set', label: '设置' },
        { value: 'add', label: '增加' },
        { value: 'sub', label: '减少' },
        { value: 'toggle', label: '取反' },
        { value: 'get', label: '获得道具' },
      ], eff.op || 'set');
      opSel.className = 'e-op';
      let keyInput;
      if (eff.op === 'get') {
        keyInput = el('select', { class: 'e-key', title: '选择要发放的道具编号' });
        keyInput.append(el('option', { value: '' }, '选择道具…'));
        for (const item of itemList()) keyInput.append(el('option', { value: item.id }, `${item.id} · ${item.name || item.id}`));
        if (eff.key && !hasItemDefinition(eff.key)) keyInput.append(el('option', { value: eff.key }, `${eff.key} · (未定义)`));
        keyInput.value = eff.key || '';
      } else {
        keyInput = el('input', {
          class: 'e-key',
          type: 'text',
          list: 'varNameList',
          value: eff.key ?? '',
          placeholder: '变量名',
        });
      }
      const valueType = effectValueType(eff.value);
      const typeSel = opts([
        { value: 'int', label: '数字' },
        { value: 'bool', label: '布尔' },
        { value: 'string', label: '字符串' },
      ], valueType === 'unknown' ? 'string' : valueType);
      typeSel.className = 'e-type';
      const valueInput = el('input', {
        class: 'e-val',
        type: 'text',
        value: effectValueDisplay(eff.value, valueType),
        placeholder: '值',
      });
      const condInput = el('input', {
        class: 'e-condition-input',
        type: 'text',
        value: eff.condition || '',
        placeholder: '执行条件（留空 = 总是）',
      });
      const condMsg = el('div', { class: 'token-mismatch' });
      const condWrap = makeConditionTools(condInput);
      condWrap.classList.add('effect-condition');
      const syncCond = () => {
        const err = conditionSyntaxError(condInput.value);
        condMsg.textContent = err ? `条件语法错误：${err}` : '';
        const condition = condInput.value.trim();
        if (condition) eff.condition = condInput.value;
        else delete eff.condition;
      };
      condInput.addEventListener('input', () => {
        syncCond();
        markDirty(); scheduleTreeRender(); scheduleValidate();
      });
      syncCond();
      const syncTypeEnabled = () => {
        const isGet = opSel.value === 'get';
        const isToggle = opSel.value === 'toggle' || isGet;
        row.classList.toggle('is-get', isGet);
        valueInput.hidden = isGet;
        typeSel.hidden = isGet;
        valueInput.disabled = isToggle;
        typeSel.disabled = isToggle;
        if (isToggle) {
          valueInput.value = isGet ? '' : '—';
          valueInput.title = isGet ? 'get 不需要 value' : 'toggle 不需要值';
          delete eff.value;
        } else {
          valueInput.title = '';
        }
      };
      opSel.addEventListener('change', () => {
        eff.op = opSel.value;
        if (eff.op === 'toggle' || eff.op === 'get') {
          delete eff.value;
        } else if (!('value' in eff) || eff.value === undefined) {
          eff.value = eff.op === 'set' ? true : 0;
        }
        markDirty(); scheduleTreeRender(); scheduleValidate();
        rerenderInspector();
      });
      keyInput.addEventListener(eff.op === 'get' ? 'change' : 'input', () => {
        eff.key = keyInput.value.trim();
        markDirty(); scheduleTreeRender(); scheduleValidate();
      });
      typeSel.addEventListener('change', () => {
        if (opSel.value === 'toggle') return;
        eff.value = parseEffectValue(valueInput.value, typeSel.value);
        valueInput.value = effectValueDisplay(eff.value, typeSel.value);
        markDirty(); scheduleTreeRender(); scheduleValidate();
      });
      valueInput.addEventListener('input', () => {
        if (opSel.value === 'toggle') return;
        eff.value = parseEffectValue(valueInput.value, typeSel.value);
        markDirty(); scheduleTreeRender(); scheduleValidate();
      });
      const delBtn = el('button', { class: 'mini-btn e-del', title: '删除效果', on: { click: () => { node.effects.splice(ei, 1); markDirty(); scheduleTreeRender(); scheduleValidate(); rerenderInspector(); } } }, '✕');
      row.append(buildEffectProgramBlock(opSel.value, opSel, keyInput, valueInput, typeSel, delBtn));
      syncTypeEnabled();
      effectsSec._content.append(row, condWrap, condMsg);
    });
  }
  frag.append(effectsSec);

  // ---- links / references ----
  const linksSec = makeSection('引用与入边', 'links');
  const incoming = [];
  for (const [otherId, other] of Object.entries(state.data.nodes)) {
    if (!other || !Array.isArray(other.choices)) continue;
    other.choices.forEach((c, ci) => {
      if (c && c.to_id === id) incoming.push({ from: otherId, ci, text: c.text || '', condition: c.condition || '', auto: !String(c.text || '').trim() });
    });
  }
  const incWrap = el('div', { class: 'linked-list' });
  if (state.data.start_node === id) {
    incWrap.append(el('div', { class: 'linked-item' }, el('span', { class: 'li-tag' }, '起点'), el('span', { class: 'li-id' }, 'start_node')));
  }
  if (!incoming.length) {
    linksSec._content.append(el('div', { class: 'empty-list' }, '没有节点连线到这里。'));
  } else {
    for (const inc of incoming) {
      const item = el('div', { class: 'linked-item', title: `点击定位到 ${inc.from} 的选项 ${choiceLabel(inc.ci)}` });
      item.append(
        inc.auto
          ? el('span', { class: 'li-tag' }, '自动')
          : el('span', { class: 'idx-badge li-choice' }, choiceLabel(inc.ci)),
        el('span', { class: 'li-id' }, inc.from),
        el('span', { class: 'li-tag' }, (inc.text || '（空文本）').slice(0, 24)),
      );
      item.addEventListener('click', () => openNodeSection(inc.from, 'choices', inc.ci));
      incWrap.append(item);
    }
    linksSec._content.append(incWrap);
  }
  const varUse = collectNodeVars(node);
  if (varUse.length) {
    linksSec._content.append(el('div', { class: 'sec-hint', style: { marginTop: '8px' } }, '本节点涉及的变量（点击查看变量详情）：'));
    const chips = el('div', { class: 'token-chips' });
    for (const v of varUse) {
      const chip = el('button', { class: 'chip', title: '在变量管理中查看', style: { cursor: 'pointer' } }, v);
      chip.addEventListener('click', () => {
        state.varsSelected = v;
        switchTab('variables');
      });
      chips.append(chip);
    }
    linksSec._content.append(chips);
  }
  frag.append(linksSec);
  contentHost.replaceChildren(frag);
  renderInspectorDir(id, node);
  const active = state.inspDirActive;
  if (active && contentHost.querySelector(`#sec-${active}`)) {
    setInspDirActive(active);
  } else {
    state.inspDirActive = null;
    contentHost.scrollTop = 0;
  }
  if (section) {
    const choiceIndex = section === 'choices' && inspOpts.choiceIndex !== undefined && Number.isFinite(Number(inspOpts.choiceIndex))
      ? Number(inspOpts.choiceIndex) : undefined;
    requestAnimationFrame(() => {
      if (state.selectedId !== id || state.inspDirActive !== section) return;
      if (choiceIndex !== undefined) {
        scrollInspectorToChoice(choiceIndex);
        return;
      }
      scrollInspectorToSection(section);
    });
  }
}

function renderInspectorDir(id, node) {
  const dirHost = $('#inspDir');
  if (!dirHost) return;
  const counts = {
    basic: null,
    text: Array.isArray(node.text) ? Math.floor(node.text.length / 2) : 0,
    random: Array.isArray(node.random_texts) ? node.random_texts.length : 0,
    choices: Array.isArray(node.choices) ? node.choices.length : 0,
    effects: Array.isArray(node.effects) ? node.effects.length : 0,
    links: null,
  };
  const defs = [
    ['basic', '基本设置'],
    ['text', '正文段落'],
    ['random', '随机正文'],
    ['choices', '选项与连线'],
    ['effects', '效果'],
    ['links', '引用与入边'],
  ];
  const collapsedSet = collapsedSectionsSet();
  const frag = document.createDocumentFragment();
  const root = el('div', { class: 'vs-tree-item dir-root is-open', title: '节点结构' },
    el('span', { class: 'dir-arrow' }),
    el('span', { class: 'dir-label' }, '节点设置'),
  );
  frag.append(root);
  for (const [key, label] of defs) {
    const collapsed = collapsedSet.has(key);
    const row = el('div', {
      class: 'vs-tree-item dir-row' + (state.inspDirActive === key ? ' is-selected' : '') + (!collapsed ? ' is-open' : ''),
      dataset: { sec: key },
      title: `${label}（选中后展开此分区，并收起其他分区）`,
    },
      el('span', { class: 'dir-arrow' }),
      el('span', { class: 'dir-label' }, label),
      counts[key] !== null ? el('span', { class: 'dir-count' }, String(counts[key])) : null,
    );
    row.addEventListener('click', () => {
      focusInspectorSection(key);
      rerenderInspector();
      setInspDirActive(key);
      requestAnimationFrame(() => scrollInspectorToSection(key));
      return;
    });
    frag.append(row);
    if (!collapsed && key === 'choices' && Array.isArray(node.choices) && node.choices.length) {
      node.choices.forEach((c, ci) => {
        const text = String((c && c.text) || '').trim() || (c && c.to_id ? `→ ${c.to_id}` : '（占位空行）');
        const child = el('div', { class: 'vs-tree-item dir-child', title: `定位到选项 ${choiceLabel(ci)}` },
          el('span', { class: 'idx-badge dir-idx' }, choiceLabel(ci)),
          el('span', { class: 'dir-label' }, text),
        );
        child.addEventListener('click', () => {
          focusInspectorSection('choices');
          rerenderInspector();
          requestAnimationFrame(() => scrollInspectorToChoice(ci));
        });
        frag.append(child);
      });
    }
    if (!collapsed && key === 'effects' && Array.isArray(node.effects) && node.effects.length) {
      node.effects.forEach((eff, ei) => {
        const opLabel = effectOpLabel(eff && eff.op);
        const label = `${eff && eff.key ? eff.key : '?'} ${opLabel}`.trim();
        const child = el('div', { class: 'vs-tree-item dir-child', title: `定位到效果 ${ei + 1}` },
          el('span', { class: 'idx-badge dir-idx' }, String(ei + 1)),
          el('span', { class: 'dir-label' }, label),
        );
        child.addEventListener('click', () => {
          focusInspectorSection('effects');
          rerenderInspector();
          requestAnimationFrame(() => {
            const rowEl = document.getElementById(`effect-row-${ei}`);
            if (rowEl) {
              rowEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
              rowEl.classList.add('flash-row');
              setTimeout(() => rowEl.classList.remove('flash-row'), 900);
            }
          });
        });
        frag.append(child);
      });
    }
  }
  dirHost.replaceChildren(frag);
}

function setInspDirActive(key) {
  state.inspDirActive = key;
  const dir = $('#inspDir');
  if (!dir) return;
  dir.querySelectorAll('.dir-row').forEach(row => {
    row.classList.toggle('is-selected', row.dataset.sec === key);
  });
  dir.querySelectorAll('.dir-child').forEach(row => row.classList.remove('is-selected'));
}

function lockInspDirSync(ms = 900) {
  state.inspectorScrollLock = true;
  clearTimeout(lockInspDirSync._t);
  lockInspDirSync._t = setTimeout(() => { state.inspectorScrollLock = false; }, ms);
}

function panelZoomFactorForEl(target) {
  const wrap = target && target.closest ? target.closest('.panel-zoom-content') : null;
  if (!wrap || !wrap.style.zoom) return 1;
  const z = Number(wrap.style.zoom);
  return Number.isFinite(z) && z > 0 ? z : 1;
}

function scrollInspectorToSection(key) {
  const sec = document.getElementById(`sec-${key}`);
  const content = $('#inspContent');
  if (!sec || !content) return;
  setInspDirActive(key);
  lockInspDirSync();
  const z = panelZoomFactorForEl(content);
  const cRect = content.getBoundingClientRect();
  const sRect = sec.getBoundingClientRect();
  const top = content.scrollTop + (sRect.top - cRect.top) / z;
  content.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

function syncInspDirFromScroll() {
  const content = $('#inspContent');
  if (!content || state.inspectorScrollLock) return;
  const secs = Array.from(content.querySelectorAll('.insp-section'));
  if (!secs.length) return;
  let current = secs[0];
  const atBottom = content.scrollTop + content.clientHeight >= content.scrollHeight - 4;
  if (atBottom) {
    current = secs[secs.length - 1];
  } else {
    const z = panelZoomFactorForEl(content);
    const cRect = content.getBoundingClientRect();
    const threshold = cRect.top + 14 * z;
    for (const sec of secs) {
      if (sec.getBoundingClientRect().top <= threshold) current = sec;
      else break;
    }
  }
  const key = String(current.id || '').replace(/^sec-/, '');
  if (key && key !== state.inspDirActive) setInspDirActive(key);
}

function effectOpLabel(op) {
  const labels = { set: '设置', add: '增加', sub: '减少', toggle: '取反', get: '获得道具' };
  const key = op || 'set';
  return labels[key] || String(key);
}

function effectValueType(v) {
  if (typeof v === 'boolean') return 'bool';
  if (typeof v === 'number') return 'int';
  if (typeof v === 'string') return 'string';
  return 'unknown';
}

function effectValueDisplay(v, type) {
  if (type === 'bool') return v === true || v === 1 || v === 'true' ? 'true' : 'false';
  if (type === 'int') return typeof v === 'number' ? String(v) : String(Number(v) || 0);
  if (type === 'string') return v === undefined || v === null ? '' : String(v);
  return '';
}

function parseEffectValue(text, type) {
  if (type === 'bool') return /^(true|1|yes)$/i.test(String(text).trim());
  if (type === 'int') {
    const n = Number(String(text).trim());
    return Number.isFinite(n) ? (Number.isInteger(n) ? n : n) : 0;
  }
  return String(text);
}

function buildEffectProgramBlock(operation, opControl, keyControl, valueControl, typeControl, deleteControl) {
  const action = el('div', { class: 'effect-block effect-action' }, opControl);
  const target = el('div', { class: 'effect-block effect-target' }, keyControl);
  const value = el('div', { class: 'effect-block effect-value' }, valueControl, typeControl);
  value.hidden = operation === 'toggle' || operation === 'get';
  return el('div', { class: 'effect-program' }, action, target, value, deleteControl);
}

function appendPair(arr) {
  if (arr.length % 2 === 1) arr.splice(arr.length - 1, 0, '', '');
  else arr.push('', '');
}

function defaultRowOpen(rowKeyBase, pairIndex, totalPairs) {
  if (state.rowOpen.has(`${rowKeyBase}:${pairIndex}`)) return true;
  if (state.rowOpen.has(`!closed:${rowKeyBase}:${pairIndex}`)) return false;
  return pairIndex < 4 || totalPairs <= 8;
}

function setRowOpen(rowKeyBase, pairIndex, open) {
  if (open) {
    state.rowOpen.add(`${rowKeyBase}:${pairIndex}`);
    state.rowOpen.delete(`!closed:${rowKeyBase}:${pairIndex}`);
  } else {
    state.rowOpen.delete(`${rowKeyBase}:${pairIndex}`);
    state.rowOpen.add(`!closed:${rowKeyBase}:${pairIndex}`);
  }
}

function directiveChipModel(raw, prefix, argsText) {
  const parts = String(argsText || '').split(',').map(value => value.trim());
  const name = parts[0] || '';
  const colorHex = (fallback) => {
    const rgb = [1, 2, 3].map(i => Math.max(0, Math.min(255, Number(parts[i] ?? fallback) || 0)));
    return '#' + rgb.map(v => Math.round(v).toString(16).padStart(2, '0')).join('');
  };
  switch (name) {
    case 'stc':
      return { tone: 'stc', icon: '⏱', label: `${parts[1] || '31'}ms`, title: '逐字速度（毫秒 / 字）' };
    case 'sts':
      return { tone: 'sts', icon: '⋯', label: `${parts[1] || '0'}ms`, title: '句间停顿（毫秒 / 句）' };
    case 'fcl': {
      const hex = colorHex('255');
      return { tone: 'fcl', swatch: hex, label: '字色', title: `文字颜色 ${hex}` };
    }
    case 'bcl': {
      const hex = colorHex('8');
      return { tone: 'bcl', swatch: hex, label: '底色', title: `背景颜色 ${hex}` };
    }
    case 'stl': {
      const alignMap = { l: '左', m: '中', r: '右' };
      const align = parts[1] || 'l';
      const label = alignMap[align] || align;
      return { tone: 'stl', icon: '≡', label, title: `文字对齐：${label}` };
    }
    case 'cls':
      return { tone: 'cls', icon: '✦', label: '清屏', title: '清除当前剧情画面' };
    case 'sgm': {
      const key = parts[1] || '';
      const label = key || '小游戏';
      return { tone: 'sgm', icon: '▶', label, title: key ? `进入小游戏：${key}` : '小游戏（未指定 id）' };
    }
    case 'doc': {
      const ending = parts[1] === 'e';
      return { tone: 'doc', icon: '▤', label: ending ? '文档■' : '文档▶', title: ending ? '结束显示文档' : '开始显示文档' };
    }
    case 'get': {
      const id = parts[1] || '';
      const item = itemList().find(entry => entry && entry.id === id);
      const label = item?.name || id || '未选择';
      return { tone: 'get', icon: '⬡', label, title: `获得道具：${label}${item ? `（${id}）` : ''}` };
    }
    case 'msc': {
      const id = parts[1] ?? '0';
      const track = musicTracks().find(entry => String(entry.id) === String(id));
      if (String(id) === '0') return { tone: 'msc', icon: '♪', label: '静音', title: '停止音乐' };
      const label = track?.name || `曲目 ${id}`;
      return { tone: 'msc', icon: '♪', label, title: `切换音乐：${label}` };
    }
    case 'ach': {
      const id = parts[1] || '';
      const ach = achievementsList().find(entry => entry && entry.id === id);
      const label = ach?.name || id || '未选择';
      return { tone: 'ach', icon: '★', label, title: `解锁成就：${label}${ach ? `（${id}）` : ''}` };
    }
    case 'par': {
      const varName = parts[1] || '';
      const label = varName ? `变量占位 · ${varName}` : '变量占位';
      return { tone: 'param', icon: '{}', label, title: varName ? `变量占位：${varName}` : '变量占位（未选择变量）' };
    }
    default:
      if (prefix === '@') return { tone: 'event', icon: '@', label: name || '事件', title: '事件指令' };
      return { tone: 'unknown', icon: 'ƒ', label: name || '未知', title: '未知指令' };
  }
}

function hasParameterTokenText(text) {
  return /(^|[^A-Za-z0-9_])parameter(?![A-Za-z0-9_])/.test(String(text ?? ''));
}

function parseDirectiveSegments(raw) {
  const text = String(raw ?? '');
  const out = [];
  const re = /([#@])\(([^)]*)\)|'parameter'|\bparameter\b/g;
  let last = 0;
  let match;
  while ((match = re.exec(text))) {
    if (match.index > last) out.push({ type: 'text', text: text.slice(last, match.index) });
    if (match[0] === "'parameter'" || match[0] === 'parameter') {
      out.push({ type: 'parameter', raw: match[0] });
    } else {
      const next = text[match.index + match[0].length];
      const parName = parDirectiveVarName(match[0]);
      if (parName !== null) {
        out.push({ type: 'parameter', raw: match[0], directive: true, varName: parName });
      } else {
        out.push({
          type: 'directive', raw: match[0], prefix: match[1], args: match[2],
          noSpace: Boolean(next) && !/\s/.test(next),
        });
      }
    }
    last = match.index + match[0].length;
  }
  if (last < text.length) out.push({ type: 'text', text: text.slice(last) });
  return out;
}

function createDirectiveChipNode(segment, opts = {}) {
  const parName = segment.type === 'parameter' ? null : parDirectiveVarName(segment.raw);
  if (segment.type === 'parameter' || parName !== null) {
    const directive = segment.type === 'parameter' ? Boolean(segment.directive) : true;
    const name = String(segment.type === 'parameter'
      ? (directive ? (segment.varName || '') : (segment.paramValue || ''))
      : parName).trim();
    const label = name ? `变量占位 · ${name}` : '变量占位';
    const title = directive
      ? (name ? `变量占位 #(par,${name})（点击选择变量）` : '变量占位 #(par,)（未选择变量，点击选择）')
      : (name ? `变量占位：${name}（点击选择变量）` : '变量占位（未选择变量，点击选择）');
    return el('span', {
      class: `dir-chip param-chip tone-param${name ? '' : ' is-unset'}`,
      contenteditable: 'false',
      tabindex: '0',
      role: 'button',
      title,
      'aria-label': `变量占位：${name || '未选择'}`,
      dataset: { directiveRaw: segment.raw, paramToken: '1', paramDirective: directive ? '1' : '0', paramName: name },
    },
      el('span', { class: 'dir-chip-icon' }, '{}'),
      el('span', { class: 'dir-chip-label' }, label),
    );
  }
  const model = directiveChipModel(segment.raw, segment.prefix, segment.args);
  const children = [];
  if (model.swatch) children.push(el('span', { class: 'dir-chip-swatch', style: { background: model.swatch } }));
  if (model.icon) children.push(el('span', { class: 'dir-chip-icon' }, model.icon));
  if (model.label) children.push(el('span', { class: 'dir-chip-label' }, model.label));
  return el('span', {
    class: `dir-chip tone-${model.tone}${segment.noSpace ? ' is-unspaced' : ''}`,
    contenteditable: 'false',
    tabindex: '0',
    role: 'button',
    title: `${model.title} · ${segment.raw}（点击编辑）${segment.noSpace ? ' · ⚠ 后面缺少空格' : ''}`,
    'aria-label': `${model.title}：${segment.raw}`,
    dataset: { directiveRaw: segment.raw, noSpace: segment.noSpace ? '1' : '0' },
  }, ...children);
}

function isRichPlaceholderBr(node) {
  if (!node || node.nodeType !== 1 || node.tagName !== 'BR') return false;
  if (node.dataset && node.dataset.richNl === '1') return false;
  if (node.dataset && node.dataset.richEol === '1') return true;
  let next = node.nextSibling;
  while (next) {
    if (next.nodeType === 3 && !next.nodeValue) { next = next.nextSibling; continue; }
    return false;
  }
  return true;
}

function serializeRichNode(node) {
  if (node.nodeType === 3) return (node.nodeValue || '').replace(/\u00a0/g, ' ');
  if (node.nodeType !== 1) return '';
  if (node.dataset && node.dataset.directiveRaw !== undefined) return node.dataset.directiveRaw;
  if (node.tagName === 'BR') return isRichPlaceholderBr(node) ? '' : '\n';
  let out = '';
  for (const child of node.childNodes) out += serializeRichNode(child);
  if (/^(DIV|P|LI)$/.test(node.tagName)) out += '\n';
  return out;
}

function serializeRichFragment(fragment) {
  let out = '';
  for (const node of fragment.childNodes) out += serializeRichNode(node);
  return out;
}

function serializeRichEditor(editor) {
  return editor ? serializeRichFragment(editor) : '';
}

let activeInlineDirective = null;

function abandonActiveInlineDirective() {
  if (!activeInlineDirective) return;
  const current = activeInlineDirective;
  activeInlineDirective = null;
  if (typeof current.cleanup === 'function') current.cleanup();
}

function finishActiveInlineDirective() {
  if (!activeInlineDirective) return;
  const current = activeInlineDirective;
  if (typeof current.finish === 'function') current.finish();
  else abandonActiveInlineDirective();
}

function appendRichText(editor, text) {
  const lines = String(text).split('\n');
  lines.forEach((line, index) => {
    if (index > 0) {
      const br = document.createElement('br');
      br.dataset.richNl = '1';
      editor.append(br);
    }
    if (line) editor.append(document.createTextNode(line));
  });
}

function renderRichEditor(editor, raw, opts = {}) {
  if (activeInlineDirective && activeInlineDirective.editor === editor) abandonActiveInlineDirective();
  const text = String(raw ?? '');
  const paramEnabled = typeof opts.getParam === 'function';
  editor.textContent = '';
  for (const segment of parseDirectiveSegments(text)) {
    if (segment.type === 'text') appendRichText(editor, segment.text);
    else if (segment.type === 'parameter') {
      if (segment.directive) editor.append(createDirectiveChipNode(segment, opts));
      else if (!paramEnabled) appendRichText(editor, segment.raw);
      else {
        segment.paramValue = opts.getParam() || '';
        editor.append(createDirectiveChipNode(segment, opts));
      }
    } else editor.append(createDirectiveChipNode(segment, opts));
  }
  if (text.endsWith('\n')) {
    const br = document.createElement('br');
    br.dataset.richEol = '1';
    editor.append(br);
  }
  editor.classList.toggle('is-empty', !text);
}

function findRichChipAtRawOffset(editor, target) {
  if (!editor) return null;
  let pos = 0;
  for (const node of editor.childNodes) {
    const len = serializeRichNode(node).length;
    if (node.nodeType === 1 && node.dataset && node.dataset.paramToken === '1'
      && target >= pos && target < pos + len) return node;
    pos += len;
  }
  return null;
}

function locateRichRawOffset(editor, target) {
  let pos = 0;
  let result = null;
  const place = (parent, index) => { result = { node: parent, offset: index }; };
  const visit = (node, parent, index) => {
    if (result) return;
    if (node.nodeType === 3) {
      const text = node.nodeValue || '';
      if (target <= pos + text.length) {
        result = { node, offset: Math.max(0, Math.min(text.length, target - pos)) };
        return;
      }
      pos += text.length;
      return;
    }
    if (node.nodeType !== 1) return;
    if (node.dataset && node.dataset.directiveRaw !== undefined) {
      const len = node.dataset.directiveRaw.length;
      if (target <= pos + len) {
        place(parent, target <= pos ? index : index + 1);
        return;
      }
      pos += len;
      return;
    }
    if (node.tagName === 'BR') {
      if (isRichPlaceholderBr(node)) {
        if (target <= pos) place(parent, index);
        return;
      }
      if (target <= pos) { place(parent, index); return; }
      pos += 1;
      if (target <= pos) place(parent, index + 1);
      return;
    }
    for (let i = 0; i < node.childNodes.length; i++) {
      visit(node.childNodes[i], node, i);
      if (result) return;
    }
  };
  if (target <= 0) return { node: editor, offset: 0 };
  for (let i = 0; i < editor.childNodes.length; i++) {
    visit(editor.childNodes[i], editor, i);
    if (result) return result;
  }
  return { node: editor, offset: editor.childNodes.length };
}

function setRichSelectionByRawOffsets(editor, start, end = start) {
  if (!editor || !editor.isConnected) return;
  const len = serializeRichEditor(editor).length;
  const s = Math.max(0, Math.min(Number(start) || 0, len));
  const rawEnd = end === null || end === undefined ? s : Number(end);
  const e = Math.max(s, Math.min(Number.isFinite(rawEnd) ? rawEnd : s, len));
  try {
    const a = locateRichRawOffset(editor, s);
    const b = locateRichRawOffset(editor, e);
    const range = document.createRange();
    range.setStart(a.node, a.offset);
    range.setEnd(b.node, b.offset);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    lastRichSelection = { editor, range: range.cloneRange() };
  } catch (e) { /* ignore invalid selection */ }
}

function containsEditableDirectiveText(editor) {
  const paramEnabled = Boolean(editor.dataset && editor.dataset.paramEnabled === '1');
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  let node;
  while ((node = walker.nextNode())) {
    if (node.parentElement && node.parentElement.closest('.dir-chip')) continue;
    const value = node.nodeValue || '';
    if (/[#@]\([^)]*\)/.test(value)) return true;
    if (paramEnabled && /\bparameter\b/.test(value)) return true;
  }
  return false;
}

function adjacentChipNode(editor, range, direction) {
  const isChip = node => node && node.nodeType === 1 && node.classList && node.classList.contains('dir-chip');
  const container = range.startContainer;
  const offset = range.startOffset;
  if (container.nodeType === 3) {
    if (direction < 0) {
      if (offset > 0) return null;
      let sibling = container.previousSibling;
      while (sibling && sibling.nodeType === 3 && !sibling.nodeValue) sibling = sibling.previousSibling;
      return isChip(sibling) ? sibling : null;
    }
    if (offset < (container.nodeValue || '').length) return null;
    let sibling = container.nextSibling;
    while (sibling && sibling.nodeType === 3 && !sibling.nodeValue) sibling = sibling.nextSibling;
    return isChip(sibling) ? sibling : null;
  }
  if (container.nodeType === 1) {
    const children = container.childNodes;
    if (direction < 0) {
      let index = offset - 1;
      while (index >= 0) {
        const node = children[index];
        if (node.nodeType === 3 && !node.nodeValue) { index--; continue; }
        return isChip(node) ? node : null;
      }
    } else {
      let index = offset;
      while (index < children.length) {
        const node = children[index];
        if (node.nodeType === 3 && !node.nodeValue) { index++; continue; }
        return isChip(node) ? node : null;
      }
    }
  }
  return null;
}

function createRichTextarea(textarea, opts = {}) {
  const editor = el('div', {
    class: `rich-editor ${opts.className || ''}`.trim(),
    contenteditable: 'true',
    role: 'textbox',
    'aria-multiline': opts.multiline === false ? 'false' : 'true',
    spellcheck: 'false',
    'data-placeholder': opts.placeholder || textarea.placeholder || '',
  });
  if (textarea.id) {
    editor.id = textarea.id;
    textarea.removeAttribute('id');
  }
  textarea.classList.add('rich-source');
  textarea.setAttribute('aria-hidden', 'true');
  textarea.tabIndex = -1;
  const renderOpts = { getParam: typeof opts.getParam === 'function' ? opts.getParam : null };
  editor.dataset.paramEnabled = renderOpts.getParam ? '1' : '0';
  renderRichEditor(editor, textarea.value, renderOpts);
  ensureRichSelectionTracker();
  let chipActivator = null;
  let hashHandler = null;
  let composing = false;
  let convertTimer = 0;
  let suppressRender = 0;
  const rememberSelection = () => {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
    return range;
  };
  const getInsertRange = () => {
    const current = rememberSelection();
    if (current) return current.cloneRange();
    if (lastRichSelection && lastRichSelection.editor === editor && editor.isConnected) {
      const saved = lastRichSelection.range;
      if (editor.contains(saved.startContainer) && editor.contains(saved.endContainer)) {
        try { return saved.cloneRange(); } catch (e) { /* ignore */ }
      }
    }
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    return range;
  };
  const syncFromEditor = () => {
    if (composing) return;
    const raw = serializeRichEditor(editor);
    editor.classList.toggle('is-empty', !raw);
    if (textarea.value === raw) return;
    textarea.value = raw;
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const setRawAndCaret = (raw, caret) => {
    textarea.value = raw;
    renderRichEditor(editor, raw, renderOpts);
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
    editor.focus({ preventScroll: true });
    setRichSelectionByRawOffsets(editor, caret);
  };
  const insertContent = (text) => {
    const safeText = String(text ?? '').replace(/\r\n?/g, '\n');
    if (!safeText) return;
    const raw = serializeRichEditor(editor);
    const selection = getRichSelectionOffsets(editor);
    const start = selection ? selection.start : raw.length;
    const end = selection ? selection.end : start;
    const nextRaw = raw.slice(0, start) + safeText + raw.slice(end);
    setRawAndCaret(nextRaw, start + safeText.length);
  };
  const refresh = () => {
    clearTimeout(convertTimer);
    convertTimer = 0;
    const preserved = rememberSelection() ? getRichSelectionOffsets(editor) : null;
    renderRichEditor(editor, textarea.value, renderOpts);
    if (preserved) {
      try { editor.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      setRichSelectionByRawOffsets(editor, preserved.start, preserved.end);
    }
  };
  const maybeConvertTypedDirectives = () => {
    convertTimer = 0;
    if (!editor.isConnected || composing) return;
    if (!containsEditableDirectiveText(editor)) return;
    const preserved = getRichSelectionOffsets(editor);
    const raw = serializeRichEditor(editor);
    if (textarea.value !== raw) {
      textarea.value = raw;
      textarea.dispatchEvent(new Event('input', { bubbles: true }));
    }
    renderRichEditor(editor, textarea.value, renderOpts);
    editor.focus({ preventScroll: true });
    if (preserved) setRichSelectionByRawOffsets(editor, preserved.start, preserved.end);
  };
  editor.addEventListener('compositionstart', () => { composing = true; });
  editor.addEventListener('compositionend', (e) => {
    composing = false;
    syncFromEditor();
    const committed = typeof e.data === 'string' ? e.data : '';
    if (hashHandler && committed.endsWith('#')) {
      const range = getRichSelectionOffsets(editor);
      const raw = textarea.value;
      const pos = range ? range.end : raw.length;
      if (range && range.start === range.end && pos > 0 && raw[pos - 1] === '#') {
        setRawAndCaret(raw.slice(0, pos - 1) + raw.slice(pos), pos - 1);
        hashHandler();
        return;
      }
    }
    if (containsEditableDirectiveText(editor)) {
      clearTimeout(convertTimer);
      convertTimer = setTimeout(maybeConvertTypedDirectives, 0);
    }
  });
  editor.addEventListener('pointerdown', (e) => {
    if (!editor.classList.contains('is-empty')) return;
    e.preventDefault();
    editor.focus({ preventScroll: true });
    setRichSelectionByRawOffsets(editor, 0, 0);
  });
  editor.addEventListener('beforeinput', (e) => {
    if (composing || e.isComposing) return;
    if (e.inputType === 'insertParagraph' || e.inputType === 'insertLineBreak') {
      e.preventDefault();
      insertContent('\n');
      return;
    }
    if (e.inputType === 'insertText' && typeof e.data === 'string' && /[\r\n]/.test(e.data)) {
      e.preventDefault();
      insertContent(e.data);
      return;
    }
    if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
      const selection = getRichSelectionOffsets(editor);
      if (!selection) return;
      const raw = serializeRichEditor(editor);
      const collapsed = selection.start === selection.end;
      if (!collapsed) {
        if (!raw.slice(selection.start, selection.end).includes('\n')) return;
        e.preventDefault();
        setRawAndCaret(raw.slice(0, selection.start) + raw.slice(selection.end), selection.start);
        return;
      }
      const pos = selection.start;
      const newlineAt = e.inputType === 'deleteContentBackward' ? pos - 1 : pos;
      if (newlineAt < 0 || newlineAt >= raw.length || raw[newlineAt] !== '\n') return;
      e.preventDefault();
      setRawAndCaret(raw.slice(0, newlineAt) + raw.slice(newlineAt + 1), newlineAt);
      return;
    }
    if (!hashHandler) return;
    if (e.inputType === 'insertText' && e.data === '#') {
      e.preventDefault();
      hashHandler();
    }
  });
  editor.addEventListener('input', () => {
    if (composing) return;
    syncFromEditor();
    if (containsEditableDirectiveText(editor)) {
      clearTimeout(convertTimer);
      convertTimer = setTimeout(maybeConvertTypedDirectives, 0);
    }
  });
  editor.addEventListener('keydown', (e) => {
    if (composing || e.isComposing) return;
    if (e.key === '#' && hashHandler) {
      e.preventDefault();
      e.stopPropagation();
      hashHandler();
      return;
    }
    const chipTarget = e.target && e.target.closest ? e.target.closest('.dir-chip') : null;
    if (chipTarget && editor.contains(chipTarget) && (e.key === 'Enter' || e.key === ' ')) {
      e.preventDefault();
      e.stopPropagation();
      if (chipActivator) {
        const index = directiveChipList(editor).indexOf(chipTarget);
        chipActivator(index, chipTarget.dataset.directiveRaw, chipTarget);
      }
      return;
    }
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount && sel.isCollapsed) {
        const range = sel.getRangeAt(0);
        if (editor.contains(range.startContainer)) {
          const chip = adjacentChipNode(editor, range, e.key === 'Backspace' ? -1 : 1);
          if (chip) {
            e.preventDefault();
            chip.remove();
            syncFromEditor();
            return;
          }
        }
      }
    }
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      insertContent('\n');
    }
  });
  editor.addEventListener('mousedown', (e) => {
    const chip = e.target.closest && e.target.closest('.dir-chip');
    if (chip && editor.contains(chip)) e.preventDefault();
  });
  editor.addEventListener('click', (e) => {
    const chip = e.target.closest && e.target.closest('.dir-chip');
    if (!chip || !editor.contains(chip)) return;
    e.preventDefault();
    e.stopPropagation();
    if (chipActivator) {
      const index = directiveChipList(editor).indexOf(chip);
      chipActivator(index, chip.dataset.directiveRaw, chip);
    }
  });
  editor.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = (e.clipboardData || window.clipboardData)?.getData('text/plain') || '';
    if (text) insertContent(text);
  });
  editor.addEventListener('copy', (e) => {
    const selection = getRichSelectionOffsets(editor);
    if (!selection || selection.start === selection.end) return;
    e.preventDefault();
    const raw = serializeRichEditor(editor);
    if (e.clipboardData) e.clipboardData.setData('text/plain', raw.slice(selection.start, selection.end));
  });
  editor.addEventListener('cut', (e) => {
    const selection = getRichSelectionOffsets(editor);
    if (!selection || selection.start === selection.end) return;
    e.preventDefault();
    const raw = serializeRichEditor(editor);
    if (e.clipboardData) e.clipboardData.setData('text/plain', raw.slice(selection.start, selection.end));
    setRawAndCaret(raw.slice(0, selection.start) + raw.slice(selection.end), selection.start);
  });
  textarea.addEventListener('input', () => {
    const raw = textarea.value;
    editor.classList.toggle('is-empty', !raw);
    if (suppressRender > 0) {
      suppressRender -= 1;
      return;
    }
    if (serializeRichEditor(editor) === raw) return;
    renderRichEditor(editor, raw, renderOpts);
  });
  textarea._richEditor = {
    editor,
    nodeId: opts.nodeId || null,
    getSelectionOffsets: () => getRichSelectionOffsets(editor),
    setSelectionByRawOffsets: (start, end) => {
      editor.focus({ preventScroll: true });
      setRichSelectionByRawOffsets(editor, start, end);
    },
    insertText: (text) => insertContent(text),
    setRawPreservingEditor: (raw) => {
      textarea.value = raw;
      editor.classList.toggle('is-empty', !raw);
      suppressRender += 1;
      try {
        textarea.dispatchEvent(new Event('input', { bubbles: true }));
      } catch (e) {
        suppressRender = Math.max(0, suppressRender - 1);
        throw e;
      }
    },
    refresh,
    focus: () => {
      editor.focus({ preventScroll: true });
    },
    setChipActivator: (fn) => { chipActivator = typeof fn === 'function' ? fn : null; },
    setHashHandler: (fn) => { hashHandler = typeof fn === 'function' ? fn : null; },
  };
  return el('div', { class: 'rich-editor-wrap' }, editor, textarea);
}

function focusRawEditor(area) {
  if (area && area._richEditor) area._richEditor.focus();
  else if (area) area.focus();
}

let activeParamPicker = null;

function closeParamPicker() {
  if (!activeParamPicker) return;
  const current = activeParamPicker;
  activeParamPicker = null;
  try { if (typeof current.cleanup === 'function') current.cleanup(); } catch (e) { /* ignore */ }
  if (current.input && typeof vsPopup !== 'undefined' && vsPopup && vsPopup.anchor === current.input) {
    try { vsClosePopup(); } catch (e) { /* ignore */ }
  }
  if (current.wrap && current.wrap.parentNode) current.wrap.remove();
}

function getCaretAnchorRect(rawArea) {
  try {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const rect = sel.getRangeAt(0).getBoundingClientRect();
      if (rect && (rect.top || rect.left || rect.width || rect.height)) {
        return { left: rect.left, top: rect.top, bottom: rect.bottom || rect.top, width: 1 };
      }
    }
  } catch (e) { /* ignore */ }
  const editor = rawArea && rawArea._richEditor && rawArea._richEditor.editor;
  const rect = (editor || rawArea).getBoundingClientRect();
  return { left: rect.left + 8, top: rect.top + 8, bottom: rect.top + 8, width: 1 };
}

function applyNodeParameter(nodeId, value) {
  const node = nodeId ? getNode(nodeId) : null;
  if (!node) return;
  const name = String(value ?? '').trim();
  if (name) node.parameter = name; else delete node.parameter;
  markDirty('修改变量占位');
  scheduleWorkspaceSave();
  scheduleTreeRender();
  scheduleValidate();
  if (state.selectedId === nodeId) renderInspector();
  document.querySelectorAll('textarea').forEach(area => {
    if (!area._richEditor || area._richEditor.nodeId !== nodeId) return;
    try { area._richEditor.refresh(); } catch (e) { /* ignore */ }
  });
}

function findRichChipRawRange(editor, chip) {
  if (!editor || !chip) return null;
  let pos = 0;
  for (const node of editor.childNodes) {
    const len = serializeRichNode(node).length;
    if (node === chip) return { start: pos, end: pos + len };
    pos += len;
  }
  return null;
}

// 就地改写 #(par,变量名)：value 为空表示删掉这条占位指令
function applyParamDirective(chip, rawArea, value) {
  const raw = rawArea.value;
  const name = String(value ?? '').trim();
  const replacement = name ? `#(par,${name})` : '';
  let start = -1;
  let end = -1;
  const editor = rawArea && rawArea._richEditor && rawArea._richEditor.editor;
  if (editor && chip && chip.isConnected) {
    const range = findRichChipRawRange(editor, chip);
    if (range) { start = range.start; end = range.end; }
  }
  if (start < 0) {
    // 逐块预览里的令牌块：按第 N 个 #(par,…) 定位
    const ordinal = Number(chip && chip.dataset ? chip.dataset.paramOrdinal : NaN);
    if (!Number.isInteger(ordinal) || ordinal < 0) return;
    const re = /[#@]\(\s*par\s*,[^)]*\)/g;
    let m;
    let i = 0;
    while ((m = re.exec(raw))) {
      if (i === ordinal) { start = m.index; end = m.index + m[0].length; break; }
      i += 1;
    }
    if (start < 0) return;
  }
  let insert = replacement;
  if (insert) {
    // #(par,变量) 在游戏里自成一块正文：前后补上单引号分词
    const prevCh = raw[start - 1];
    const nextCh = raw[end];
    if (prevCh && prevCh !== "'") insert = "'" + insert;
    if (nextCh && nextCh !== "'") insert = insert + "'";
  }
  const next = raw.slice(0, start) + insert + raw.slice(end);
  if (next === raw) return;
  rawArea.value = next;
  rawArea.dispatchEvent(new Event('input', { bubbles: true }));
}

function openParamPicker(chip, rawArea, nodeId) {
  closeParamPicker();
  const isDirective = Boolean(chip && chip.dataset && chip.dataset.paramDirective === '1');
  const node = nodeId ? getNode(nodeId) : null;
  if (!isDirective && !node) return;
  const current = isDirective ? (chip.dataset.paramName || '') : (node.parameter || '');
  const wrap = el('div', { class: 'vs-dropdown param-picker' });
  wrap.append(el('div', { class: 'vs-dropdown-group' }, '变量占位'));
  const input = el('input', {
    class: 'param-picker-input',
    type: 'text',
    list: 'varNameList',
    value: current,
    placeholder: '搜索并选择变量…',
    autocomplete: 'off',
  });
  const hint = el('div', { class: 'param-picker-hint' }, isDirective
    ? '显示时会替换成这个变量的当前值（#(par,变量名)）。'
    : '选择要替换此占位的变量；不选择表示不使用变量。');
  const clearBtn = el('button', { class: 'vs-dropdown-item param-picker-clear', type: 'button' }, isDirective ? '删除变量占位' : '不使用变量');
  wrap.append(input, hint, clearBtn);
  document.body.append(wrap);
  const rect = chip.getBoundingClientRect();
  vsPositionPopup(wrap, { left: rect.left, top: rect.top, bottom: rect.bottom, width: Math.max(rect.width, 240) }, { minWidth: 240, maxHeight: 240 });
  const comboOpen = () => typeof vsPopup !== 'undefined' && vsPopup && vsPopup.kind === 'combo' && vsPopup.anchor === input;
  const apply = (value) => {
    if (isDirective) {
      applyParamDirective(chip, rawArea, value);
      focusRawEditor(rawArea);
    } else {
      applyNodeParameter(nodeId, value);
    }
    closeParamPicker();
  };
  input.addEventListener('change', () => {
    if (!activeParamPicker || activeParamPicker.input !== input) return;
    apply(input.value);
  });
  input.addEventListener('keydown', (e) => {
    if (!activeParamPicker || activeParamPicker.input !== input) return;
    if (e.key === 'Escape') {
      if (comboOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      closeParamPicker();
      return;
    }
    if (e.key === 'Enter') {
      if (comboOpen()) return;
      e.preventDefault();
      e.stopPropagation();
      apply(input.value);
    }
  });
  enhanceComboInput(input);
  clearBtn.addEventListener('mousedown', (e) => e.preventDefault());
  clearBtn.addEventListener('click', (e) => {
    e.preventDefault();
    apply('');
  });
  const onDocDown = (e) => {
    if (wrap.contains(e.target)) return;
    if (e.target && e.target.closest && e.target.closest('.vs-combo-menu')) return;
    closeParamPicker();
  };
  document.addEventListener('pointerdown', onDocDown, true);
  activeParamPicker = {
    wrap,
    input,
    cleanup: () => document.removeEventListener('pointerdown', onDocDown, true),
  };
  requestAnimationFrame(() => {
    if (!activeParamPicker || activeParamPicker.input !== input) return;
    try { input.focus({ preventScroll: true }); input.select(); } catch (e) { /* ignore */ }
    if (typeof vsOpenComboMenu === 'function') vsOpenComboMenu(input, false);
  });
}

function buildDirectiveBar(rawArea, onChanged, nodeId) {
  const bar = el('div', { class: 'directive-bar' });
  const commandOptions = [
    { value: 'stc', label: '逐字速度' }, { value: 'sts', label: '句间停顿' },
    { value: 'fcl', label: '文字颜色' }, { value: 'bcl', label: '背景颜色' },
    { value: 'stl', label: '文字对齐' }, { value: 'cls', label: '清屏' },
    { value: 'sgm', label: '小游戏' },
    { value: 'doc', label: '文档显示' }, { value: 'get', label: '获得道具' },
    { value: 'msc', label: '切换音乐' }, { value: 'ach', label: '解锁成就' },
    { value: 'par', label: '变量占位' },
  ].filter(option => {
    const feature = { get: 'items', msc: 'music', ach: 'achievements', sgm: 'minigames' }[option.value];
    return !feature || featureEnabled(feature);
  });
  const directiveDefaultArgs = (name) => {
    const defaults = {
      stc: ['stc', '31'], sts: ['sts', '186'], fcl: ['fcl', '255', '255', '255'], bcl: ['bcl', '8', '8', '8'],
      stl: ['stl', 'l'], cls: ['cls'], sgm: ['sgm', ''], doc: ['doc', 'b'],
      get: ['get', itemList()[0]?.id ?? ''], msc: ['msc', '0'], ach: ['ach', achievementsList()[0]?.id ?? ''],
      par: ['par', ''],
    };
    return defaults[name] ? [...defaults[name]] : [name];
  };
  const addDirective = el('button', {
    class: 'btn small primary',
    type: 'button',
    title: '添加剧情函数（在光标处选择类型并填写参数）',
    'aria-label': '添加剧情函数',
  }, '＋');
  const addDirectiveAtCursor = () => {
    const beforeStart = rawArea._richEditor ? rawArea._richEditor.getSelectionOffsets() : null;
    const start = beforeStart ? beforeStart.start : (rawArea.selectionStart ?? rawArea.value.length);
    const cancelRaw = rawArea.value;
    const before = rawArea.value.slice(0, start);
    let insert = `#(${directiveDefaultArgs('stc').join(',')}) `;
    if (before && !/\s$/.test(before)) insert = ' ' + insert;
    const directiveOffset = before.length + insert.indexOf('#');
    insertAtCursor(rawArea, insert);
    onChanged();
    focusRawEditor(rawArea);
    const editor = rawArea._richEditor && rawArea._richEditor.editor;
    if (!editor) return;
    const matches = directiveRawMatches(rawArea.value);
    const newIndex = matches.findIndex(match => match.index === directiveOffset);
    const chips = directiveChipList(editor);
    if (newIndex >= 0 && chips[newIndex]) {
      openInlineDirective(newIndex, chips[newIndex], { focusType: true, cancelRaw, cancelCaret: start });
    }
  };
  addDirective.addEventListener('click', addDirectiveAtCursor);
  if (rawArea._richEditor && rawArea._richEditor.setHashHandler) {
    rawArea._richEditor.setHashHandler(addDirectiveAtCursor);
  }
  bar.append(addDirective);
  const tools = el('div', { class: 'directive-tools' }, bar);
  const arg = (parts, index, fallback = '') => parts[index] ?? fallback;
  const numeric = (value, { min = 0, max = 100000, step = 1 } = {}) =>
    el('input', { class: 'directive-value', type: 'number', min: String(min), max: String(max), step: String(step), value, title: '数值' });
  const replaceAt = (directiveIndex, args, session) => {
    const current = directiveRawMatches(rawArea.value);
    const match = current[directiveIndex];
    if (!match) return;
    const replacement = `${match[1]}(${args})`;
    if (session) {
      session.currentRaw = replacement;
      session.inline.dataset.directiveRaw = replacement;
      if (session.codeEl) session.codeEl.textContent = replacement;
      session.inline.title = `就地编辑 ${replacement}（Enter / Esc 确认，Backspace 放弃）`;
    }
    if (replacement === match[0]) return;
    const start = match.index;
    const end = start + match[0].length;
    const beforeCaret = rawArea.selectionStart ?? rawArea.value.length;
    const nextRaw = rawArea.value.slice(0, start) + replacement + rawArea.value.slice(end);
    rawArea.value = nextRaw;
    const delta = replacement.length - match[0].length;
    if (beforeCaret > end) rawArea.setSelectionRange(beforeCaret + delta, beforeCaret + delta);
    else rawArea.setSelectionRange(beforeCaret, beforeCaret);
    if (rawArea._richEditor && rawArea._richEditor.setRawPreservingEditor && activeInlineDirective === session) {
      rawArea._richEditor.setRawPreservingEditor(nextRaw);
    } else {
      rawArea.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  const createChipFromRaw = (raw, noSpace) => {
    const open = raw.indexOf('(');
    const close = raw.lastIndexOf(')');
    return createDirectiveChipNode({
      raw,
      prefix: raw.charAt(0),
      args: open >= 0 && close > open ? raw.slice(open + 1, close) : '',
      noSpace: Boolean(noSpace),
    });
  };
  const openInlineDirective = (index, chip, openOpts = {}) => {
    const editor = rawArea._richEditor && rawArea._richEditor.editor;
    if (!chip || !chip.isConnected || !editor || !editor.contains(chip)) return;
    finishActiveInlineDirective();
    if (!chip.isConnected) return;
    const matches = directiveRawMatches(rawArea.value);
    const match = matches[index];
    if (!match) return;
    const cancelRaw = openOpts.cancelRaw === undefined ? rawArea.value : openOpts.cancelRaw;
    const cancelCaret = openOpts.cancelCaret === undefined ? match.index + match[0].length : openOpts.cancelCaret;
    const parts = match[2].split(',').map(value => value.trim());
    const name = parts[0];
    const labels = {
      stc: '逐字速度', sts: '句间停顿', fcl: '文字颜色', bcl: '背景颜色', stl: '文字对齐',
      cls: '清屏', sgm: '小游戏', doc: '文档显示', get: '获得道具', msc: '切换音乐', ach: '解锁成就',
      par: '变量占位',
    };
    const model = directiveChipModel(match[0], match[1], match[2]);
    const inline = el('span', {
      class: 'dir-inline-editor',
      contenteditable: 'false',
      title: `就地编辑 ${match[0]}（Enter / Esc 确认，Backspace 放弃）`,
      dataset: { directiveRaw: match[0] },
    });
    const head = el('span', { class: 'dir-inline-head' });
    if (model.swatch) head.append(el('span', { class: 'dir-chip-swatch', style: { background: model.swatch } }));
    if (model.icon) head.append(el('span', { class: 'dir-chip-icon' }, model.icon));
    const typeSel = opts(commandOptions, commandOptions.some(option => option.value === name) ? name : name);
    typeSel.className = 'dir-inline-type';
    typeSel.title = '选择函数类型';
    head.append(typeSel);
    try { enhanceSelect(typeSel); } catch (e) { /* ignore */ }
    const codeEl = el('code', { class: 'dir-inline-code' }, match[0]);
    head.append(codeEl);
    const controls = el('span', { class: 'directive-card-controls dir-inline-controls' });
    const done = el('button', { class: 'mini-btn dir-inline-done', type: 'button', title: '完成编辑' }, '✓');
    const remove = el('button', { class: 'mini-btn directive-remove', type: 'button', title: '删除该指令' }, '✕');
    const session = {
      rawArea,
      editor,
      inline,
      index,
      currentRaw: match[0],
      cancelRaw,
      cancelCaret,
      codeEl,
      flushes: [],
      cleanup: null,
      finish: null,
    };
    const isTypingField = (target) => {
      if (!target || !target.tagName) return false;
      const tag = target.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'OPTION') return true;
      if (target.isContentEditable) return true;
      return Boolean(target.closest && target.closest('.vs-select-search, .vs-select-menu input'));
    };
    function onDocMouseDown(e) {
      const target = e.target;
      if (!target || !target.closest) return;
      if (inline.contains(target)) return;
      if (target.closest('.vs-select-menu, .vs-dropdown')) return;
      if (target.closest('.dir-chip')) return;
      finishInline(false);
    }
    function onDocKeydown(e) {
      if (e.key !== 'Backspace' || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      if (!target || !target.closest || (!inline.contains(target) && !target.closest('.vs-select-menu, .vs-dropdown'))) return;
      if (isTypingField(target)) return;
      e.preventDefault();
      e.stopPropagation();
      session.cancel();
    }
    const finishInline = (focusChip) => {
      if (activeInlineDirective !== session) return;
      for (const flush of session.flushes) {
        try { flush(); } catch (e) { /* ignore */ }
      }
      const finalRaw = inline.dataset.directiveRaw || session.currentRaw;
      activeInlineDirective = null;
      if (typeof session.cleanup === 'function') session.cleanup();
      if (inline.isConnected) {
        const currentMatches = directiveRawMatches(rawArea.value);
        const currentMatch = currentMatches[index];
        const nextChar = currentMatch ? rawArea.value[currentMatch.index + currentMatch[0].length] : '';
        const chipNode = createChipFromRaw(finalRaw, Boolean(nextChar) && !/\s/.test(nextChar));
        inline.replaceWith(chipNode);
        if (focusChip) {
          try { chipNode.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
        }
      }
    };
    session.finish = () => finishInline(false);
    session.cancel = () => {
      if (activeInlineDirective !== session) return;
      activeInlineDirective = null;
      if (typeof session.cleanup === 'function') session.cleanup();
      rawArea.value = session.cancelRaw;
      rawArea.dispatchEvent(new Event('input', { bubbles: true }));
      requestAnimationFrame(() => {
        if (!editor.isConnected) return;
        editor.focus({ preventScroll: true });
        setRichSelectionByRawOffsets(editor, session.cancelCaret, session.cancelCaret);
      });
    };
    session.cleanup = () => {
      document.removeEventListener('mousedown', onDocMouseDown, true);
      document.removeEventListener('keydown', onDocKeydown, true);
      try { if (typeof vsClosePopup === 'function') vsClosePopup(); } catch (e) { /* ignore */ }
    };
    const commit = (nextParts) => replaceAt(index, nextParts.join(','), session);
    typeSel.addEventListener('change', () => {
      const nextName = typeSel.value;
      session.flushes = [];
      commit(directiveDefaultArgs(nextName));
      finishInline(false);
      const nextChips = directiveChipList(editor);
      if (nextChips[index]) {
        openInlineDirective(index, nextChips[index], { cancelRaw: session.cancelRaw, cancelCaret: session.cancelCaret });
      }
    });
    const addDirective = (match) => {
      const parts = match[2].split(',').map(value => value.trim());
      const name = parts[0];
      if (name === 'stc' || name === 'sts') {
        const value = numeric(arg(parts, 1, name === 'stc' ? '31' : '186'));
        value.dataset.dirFocus = 'value';
        controls.append(value, el('span', { class: 'muted small' }, '毫秒', name === 'stc' ? ' / 每个字' : ' / 句'));
        const commitValue = () => {
          const text = value.value.trim();
          if (text === '' || !Number.isFinite(Number(text))) return;
          commit([name, String(Math.max(0, Math.round(Number(text))))]);
        };
        value.addEventListener('input', commitValue);
        value.addEventListener('change', commitValue);
        session.flushes.push(commitValue);
      } else if (name === 'fcl' || name === 'bcl') {
        const nowHex = () => '#' + channel.map(entry => Math.max(0, Math.min(255, Math.round(Number(entry.value) || 0))).toString(16).padStart(2, '0')).join('');
        const syncColor = () => {
          if (color) color.value = nowHex();
        };
        const channel = [1, 2, 3].map((partIndex, channelIndex) => {
          const fallback = name === 'bcl' ? '8' : '255';
          const control = numeric(arg(parts, partIndex, fallback), { min: 0, max: 255 });
          control.dataset.dirFocus = `channel-${channelIndex}`;
          const syncChannel = () => {
            const text = control.value.trim();
            if (text === '' || !Number.isFinite(Number(text))) return;
            const rgb = channel.map((entry, i) => String(Math.max(0, Math.min(255, Math.round(Number(i === channelIndex ? text : entry.value) || 0)))));
            syncColor();
            commit([name, ...rgb]);
          };
          control.addEventListener('input', syncChannel);
          control.addEventListener('change', syncChannel);
          session.flushes.push(syncChannel);
          return control;
        });
        const color = el('input', { class: 'directive-color', type: 'color', value: nowHex() });
        color.dataset.dirFocus = 'color';
        color.title = '点选颜色';
        const applyColor = () => {
          const hex = color.value;
          if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return;
          const rgb = [1, 3, 5].map(offset => String(parseInt(hex.slice(offset, offset + 2), 16)));
          channel.forEach((value, i) => { value.value = rgb[i]; });
          commit([name, ...rgb]);
        };
        color.addEventListener('input', applyColor);
        color.addEventListener('change', applyColor);
        controls.append(color, ...channel, el('span', { class: 'muted small' }, 'RGB（0–255）'));
      } else if (name === 'stl') {
        const align = opts([
          { value: 'l', label: '左对齐' }, { value: 'm', label: '居中' }, { value: 'r', label: '右对齐' },
        ], arg(parts, 1, 'l'));
        align.dataset.dirFocus = 'align';
        align.addEventListener('change', () => commit([name, align.value]));
        controls.append(align);
      } else if (name === 'cls') {
        // 无参数函数：不显示参数控件
      } else if (name === 'sgm') {
        let games = [];
        let svc = null;
        try {
          const kernel = window.PlotKernel;
          svc = kernel && typeof kernel.hasService === 'function' && kernel.hasService('minigames')
            ? kernel.getService('minigames') : null;
          games = svc && typeof svc.list === 'function' ? svc.list() : [];
        } catch (err) { /* ignore */ }
        const currentId = arg(parts, 1, '');
        const gameOptions = games.map(g => ({ value: g.id, label: `${g.name || g.id} [${g.id}]` }));
        if (currentId && !gameOptions.some(option => option.value === currentId)) {
          gameOptions.push({ value: currentId, label: `${currentId}（未定义）` });
        }
        const gameSel = opts(gameOptions, currentId, !featureEnabled('minigames') ? '小游戏插件已禁用' : (games.length ? '选择小游戏…' : '还没有小游戏（顶栏「小游戏」新建）'));
        gameSel.className = 'directive-select';
        gameSel.title = '选择自定义小游戏';
        gameSel.dataset.dirFocus = 'game';
        const argsHost = el('span', { class: 'dir-inline-args' });
        let argInputs = [];
        let fallbackArgsInput = null;
        const selectedGame = () => {
          const id = gameSel.value.trim();
          if (!id) return null;
          if (svc && typeof svc.get === 'function') {
            try {
              const game = svc.get(id);
              if (game) return game;
            } catch (e) { /* ignore */ }
          }
          return games.find(g => g.id === id || (Array.isArray(g.aliases) && g.aliases.includes(id))) || null;
        };
        const collectArgs = () => {
          let list;
          if (argInputs.length) list = argInputs.map(input => input.value.trim());
          else if (fallbackArgsInput) list = fallbackArgsInput.value.split(',').map(v => v.trim());
          else list = [];
          while (list.length && list[list.length - 1] === '') list.pop();
          return list;
        };
        const gameHasArgs = (game) => {
          if (!game) return false;
          if (Array.isArray(game.params) && game.params.length) return true;
          if (game.argWinVar) return true;
          const templates = [game.winVar, game.scoreVar, ...Object.keys(game.variables || {})];
          return templates.some(t => /\{arg\d+\}/.test(String(t || '')));
        };
        const renderArgs = (preset) => {
          argsHost.textContent = '';
          argInputs = [];
          fallbackArgsInput = null;
          const values = Array.isArray(preset) ? preset : [];
          const game = selectedGame();
          const params = game && Array.isArray(game.params) ? game.params : [];
          if (params.length) {
            params.forEach((paramName, index) => {
              const input = el('input', {
                type: 'text',
                class: 'directive-input',
                placeholder: paramName,
                title: `参数：${paramName}`,
                value: values[index] || '',
                spellcheck: 'false',
              });
              input.dataset.dirFocus = `arg-${index}`;
              input.addEventListener('input', commitSgm);
              input.addEventListener('change', commitSgm);
              argInputs.push(input);
              argsHost.append(input);
            });
          } else if (gameHasArgs(game) || values.length) {
            fallbackArgsInput = el('input', {
              type: 'text',
              class: 'directive-input',
              placeholder: '参数（逗号分隔）',
              value: values.join(','),
              spellcheck: 'false',
            });
            fallbackArgsInput.dataset.dirFocus = 'args';
            fallbackArgsInput.addEventListener('input', commitSgm);
            fallbackArgsInput.addEventListener('change', commitSgm);
            argsHost.append(fallbackArgsInput);
          }
        };
        const commitSgm = () => {
          const id = gameSel.value.trim();
          if (!id) return;
          commit(['sgm', id, ...collectArgs()]);
        };
        gameSel.addEventListener('change', () => {
          const preset = collectArgs();
          renderArgs(preset);
          commitSgm();
        });
        renderArgs(parts.slice(2));
        session.flushes.push(commitSgm);
        controls.append(gameSel, argsHost);
      } else if (name === 'doc') {
        const mode = opts([{ value: 'b', label: '开始显示文档' }, { value: 'e', label: '结束显示文档' }], arg(parts, 1, 'b'));
        mode.dataset.dirFocus = 'mode';
        mode.addEventListener('change', () => commit([name, mode.value]));
        controls.append(mode);
      } else if (name === 'get') {
        const options = itemList().map(item => ({ value: item.id, label: `${item.name || item.id} [${item.id}]` }));
        if (arg(parts, 1) && !hasItemDefinition(arg(parts, 1))) options.push({ value: arg(parts, 1), label: `${arg(parts, 1)}（未定义）` });
        const item = opts(options, arg(parts, 1), '选择道具…');
        item.dataset.dirFocus = 'item';
        item.addEventListener('change', () => commit([name, item.value]));
        controls.append(item);
      } else if (name === 'msc') {
        const options = [{ value: '0', label: '停止音乐' }, ...musicTracks().map(track => ({ value: String(track.id), label: track.name }))];
        const track = opts(options, arg(parts, 1, '0'));
        track.dataset.dirFocus = 'track';
        track.addEventListener('change', () => commit([name, track.value]));
        controls.append(track);
      } else if (name === 'ach') {
        const options = achievementsList().map(ach => ({ value: ach.id, label: `${ach.name || ach.id} [${ach.id}]` }));
        if (arg(parts, 1) && !achievementExists(arg(parts, 1))) options.push({ value: arg(parts, 1), label: `${arg(parts, 1)}（未定义）` });
        const ach = opts(options, arg(parts, 1), '选择成就…');
        ach.dataset.dirFocus = 'achievement';
        ach.addEventListener('change', () => commit([name, ach.value]));
        controls.append(ach);
      } else if (name === 'par') {
        const input = el('input', {
          type: 'text',
          class: 'directive-input',
          list: 'varNameList',
          value: arg(parts, 1, ''),
          placeholder: '变量名',
          title: '变量名（显示时整块替换成这个变量的当前值）',
          autocomplete: 'off',
          spellcheck: 'false',
        });
        input.dataset.dirFocus = 'var';
        const commitVar = () => commit([name, input.value.trim()]);
        input.addEventListener('input', commitVar);
        input.addEventListener('change', commitVar);
        session.flushes.push(commitVar);
        controls.append(input);
      } else {
        controls.append(el('span', { class: 'muted small' }, '暂不支持可视化编辑；此指令已保留在正文中。'));
      }
          };
          addDirective(match);
          inline.append(head, controls, done, remove);
          inline.addEventListener('keydown', (e) => {
            e.stopPropagation();
            if (e.key === 'Escape') {
              e.preventDefault();
              finishInline(true);
            } else if (e.key === 'Backspace' && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingField(e.target)) {
              e.preventDefault();
              session.cancel();
            } else if (e.key === 'Enter' && !e.isComposing && e.target && e.target.tagName === 'INPUT') {
              e.preventDefault();
              finishInline(true);
            }
          });
          for (const evt of ['paste', 'copy', 'cut', 'beforeinput', 'input']) {
            inline.addEventListener(evt, (e) => e.stopPropagation());
          }
          done.addEventListener('click', () => finishInline(true));
          remove.addEventListener('click', () => {
            const currentMatches = directiveRawMatches(rawArea.value);
            const targetMatch = currentMatches[index];
            if (activeInlineDirective === session) activeInlineDirective = null;
            if (typeof session.cleanup === 'function') session.cleanup();
            if (inline.isConnected) inline.remove();
            if (!targetMatch) return;
            rawArea.value = rawArea.value.slice(0, targetMatch.index) + rawArea.value.slice(targetMatch.index + targetMatch[0].length);
            rawArea.dispatchEvent(new Event('input', { bubbles: true }));
          });
          chip.replaceWith(inline);
          activeInlineDirective = session;
          document.addEventListener('mousedown', onDocMouseDown, true);
          document.addEventListener('keydown', onDocKeydown, true);
          const typeTrigger = typeSel.closest('.vs-select')?.querySelector('.vs-select-trigger');
          const focusTarget = openOpts.focusType
            ? (typeTrigger || typeSel)
            : (controls.querySelector('.vs-select-trigger, input, select, button') || done);
          requestAnimationFrame(() => {
            if (!inline.isConnected || activeInlineDirective !== session) return;
            try { focusTarget.focus({ preventScroll: true }); } catch (e) { try { focusTarget.focus(); } catch (err) { /* ignore */ } }
            if (openOpts.focusType && typeTrigger) {
              requestAnimationFrame(() => {
                if (inline.isConnected && activeInlineDirective === session) typeTrigger.click();
              });
            }
          });
        };
        if (rawArea._richEditor) {
          rawArea._richEditor.setChipActivator((index, raw, chip) => {
            if (chip && chip.dataset && chip.dataset.paramToken === '1' && chip.dataset.paramDirective !== '1') {
              openParamPicker(chip, rawArea, nodeId);
              return;
            }
            openInlineDirective(index, chip);
          });
        }
        return tools;
      }

function insertAtCursor(area, text) {
  const rich = area._richEditor;
  let start;
  let end;
  if (rich) {
    const sel = rich.getSelectionOffsets();
    start = sel ? sel.start : area.value.length;
    end = sel ? sel.end : area.value.length;
  } else {
    start = area.selectionStart ?? area.value.length;
    end = area.selectionEnd ?? area.value.length;
  }
  const before = area.value.slice(0, start);
  let insert = text;
  if (before && !/\s$/.test(before) && !insert.startsWith(' ') && /^[#@]\(/.test(insert)) {
    // 指令前留一个空格
    insert = ' ' + insert;
  }
  if (rich) {
    rich.insertText(insert);
    return;
  }
  area.value = before + insert + area.value.slice(end);
  const pos = before.length + insert.length;
  area.selectionStart = area.selectionEnd = pos;
  area.dispatchEvent(new Event('input', { bubbles: true }));
}

/* --------------------------------------------------------- passage splitting helpers */

function rawToEditableLine(raw) {
  return String(raw ?? '').replace(/'/g, '');
}

function combinedRawText(arr) {
  if (!Array.isArray(arr)) return '';
  const lines = [];
  for (let p = 0; p < Math.floor(arr.length / 2); p++) {
    lines.push(rawToEditableLine(arr[2 * p]));
  }
  return lines.join('\n');
}

// 整段草稿的目标（节点 / 随机正文）还在不在；返回 null = 已经没了
function wholeDraftTarget(meta) {
  if (!meta) return null;
  const node = getNode(meta.nodeId);
  if (!node) return null;
  if (meta.idPrefix === 'text') return { node, rt: null };
  const randMatch = /^rand-(\d+)$/.exec(meta.idPrefix || '');
  if (!randMatch) return null;
  const rt = Array.isArray(node.random_texts) ? node.random_texts[Number(randMatch[1])] : null;
  return rt ? { node, rt } : null;
}

// 节点 / 随机正文被删掉后（撤回、回退、删节点），指着它的整段草稿要一起作废：
// 留着的话 flushWholeDrafts 找不到目标就抛错，把「保存」整条路堵死
function pruneWholeDrafts() {
  const drafts = state.wholeDrafts || {};
  for (const key of Object.keys(drafts)) {
    const meta = wholeDraftMeta.get(key);
    if (!meta || wholeDraftTarget(meta)) continue;
    delete drafts[key];
    wholeDraftMeta.delete(key);
  }
  for (const [key, meta] of [...wholeDraftMeta.entries()]) {
    if (!wholeDraftTarget(meta)) wholeDraftMeta.delete(key);
  }
}

// 草稿键 = `${节点id}:${rowKeyBase}`，而 rowKeyBase 自己也以节点 id 打头（`${id}:text` / `${id}:rand-N`）
function randomDraftKey(id, ri) {
  return `${id}:${id}:rand-${ri}`;
}

// 节点改名：草稿键跟着换，别让未应用的正文跟着旧 id 丢掉
function remapWholeDraftNode(oldId, newId) {
  const drafts = state.wholeDrafts || {};
  const mapKey = (key) => {
    if (!key.startsWith(`${oldId}:`)) return key;
    const rowKeyBase = key.slice(oldId.length + 1);
    const nextBase = rowKeyBase.startsWith(`${oldId}:`) ? `${newId}:${rowKeyBase.slice(oldId.length + 1)}` : rowKeyBase;
    return `${newId}:${nextBase}`;
  };
  for (const key of Object.keys(drafts)) {
    const nk = mapKey(key);
    if (nk === key) continue;
    drafts[nk] = drafts[key];
    delete drafts[key];
  }
  for (const [key, meta] of [...wholeDraftMeta.entries()]) {
    if (!meta || meta.nodeId !== oldId) continue;
    wholeDraftMeta.delete(key);
    const base = String(meta.rowKeyBase || '');
    wholeDraftMeta.set(mapKey(key), {
      ...meta,
      nodeId: newId,
      rowKeyBase: base.startsWith(`${oldId}:`) ? `${newId}:${base.slice(oldId.length + 1)}` : base,
    });
  }
}

// 随机正文调换顺序：草稿跟着它那条一起挪，免得写进别人的正文里
function swapRandomDraft(id, a, b) {
  const drafts = state.wholeDrafts || {};
  const ka = randomDraftKey(id, a);
  const kb = randomDraftKey(id, b);
  const hasA = Object.prototype.hasOwnProperty.call(drafts, ka);
  const hasB = Object.prototype.hasOwnProperty.call(drafts, kb);
  if (!hasA && !hasB) return;
  const va = drafts[ka];
  const vb = drafts[kb];
  if (hasB) drafts[ka] = vb; else delete drafts[ka];
  if (hasA) drafts[kb] = va; else delete drafts[kb];
}

// 随机正文被删掉：后面那几条的草稿依次往前挪，超出范围的丢掉
function dropRandomDraft(id, ri, newLen) {
  const drafts = state.wholeDrafts || {};
  for (let k = ri; k < newLen; k++) {
    const from = randomDraftKey(id, k + 1);
    const to = randomDraftKey(id, k);
    if (Object.prototype.hasOwnProperty.call(drafts, from)) drafts[to] = drafts[from];
    else delete drafts[to];
  }
  delete drafts[randomDraftKey(id, newLen)];
  const moved = [];
  for (const [key, meta] of [...wholeDraftMeta.entries()]) {
    if (!meta || meta.nodeId !== id) continue;
    const m = /^rand-(\d+)$/.exec(meta.idPrefix || '');
    if (!m) continue;
    const idx = Number(m[1]);
    if (idx < ri) continue;
    wholeDraftMeta.delete(key);
    if (idx === ri) continue;
    moved.push({ meta, nextIdx: idx - 1 });
  }
  for (const { meta, nextIdx } of moved) {
    wholeDraftMeta.set(randomDraftKey(id, nextIdx), {
      ...meta,
      idPrefix: `rand-${nextIdx}`,
      rowKeyBase: `${id}:rand-${nextIdx}`,
    });
  }
}

function hasPendingWholeDrafts() {
  const drafts = state.wholeDrafts || {};
  return Object.keys(drafts).some(key => wholeDraftTarget(wholeDraftMeta.get(key)));
}

async function applyWholeDraftByKey(key) {
  const meta = wholeDraftMeta.get(key);
  if (!meta) return false;
  const target = wholeDraftTarget(meta);
  if (!target) {
    // 目标节点 / 随机正文已经没了：草稿作废，别拦住保存
    delete state.wholeDrafts[key];
    wholeDraftMeta.delete(key);
    return false;
  }
  const setArray = meta.idPrefix === 'text'
    ? (value) => { target.node.text = value; }
    : (value) => { target.rt.text = value; };
  const text = state.wholeDrafts[key];
  if (meta.plain) {
    const lines = splitPassageToLines(text, 'whole', 0);
    const pairs = lines.flatMap(line => [line, '']);
    setArray(pairs);
    delete state.wholeDrafts[key];
    resetRowOpen(meta.rowKeyBase, pairs.length / 2);
    if (meta.idPrefix === 'text') setTextViewSilent('sentence');
    return true;
  }
  const limit = Number(state.splitMaxLen) >= 4 ? clamp(Number(state.splitMaxLen) || 40, 8, 200) : 0;
  const lines = splitPassageToLines(text, state.splitMode === 'whole' ? 'whole' : 'sentence', limit);
  const pairs = await linesToPairs(lines, true); // 清空输入 = 空数组，正文 / 随机正文都允许为空
  setArray(pairs);
  delete state.wholeDrafts[key];
  resetRowOpen(meta.rowKeyBase, pairs.length / 2);
  if (meta.idPrefix === 'text') setTextViewSilent('sentence');
  return true;
}

async function flushWholeDrafts() {
  pruneWholeDrafts();
  const keys = Object.keys(state.wholeDrafts || {}).filter(key => wholeDraftMeta.has(key));
  if (!keys.length) return true;
  for (const key of keys) {
    try {
      await applyWholeDraftByKey(key);
    } catch (err) {
      toast(`无法应用整段修改：${err.message}`, 'err');
      return false;
    }
  }
  markDirty('应用整段正文');
  scheduleTreeRender();
  scheduleValidate();
  rerenderInspector();
  return true;
}

function isDirectiveOnlyLine(line) {
  const s = String(line || '');
  return /[#@]\(/.test(s) && stripDirectives(s).trim() === '';
}

const SENTENCE_ENDERS = new Set(['。', '！', '？', '!', '?', '…', '；', ';', '｡']);
const SENTENCE_CLOSERS = new Set(['”', '’', '」', '』', '）', ')', '】', '》', '"', "'", '…']);

function splitSentences(paragraph) {
  const s = String(paragraph || '');
  const out = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    cur += ch;
    if (SENTENCE_ENDERS.has(ch)) {
      while (i + 1 < s.length && (SENTENCE_ENDERS.has(s[i + 1]) || SENTENCE_CLOSERS.has(s[i + 1]))) {
        i++;
        cur += s[i];
      }
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function directiveSpans(text) {
  const spans = [];
  const re = /[#@]\([^)]*\)/g;
  let m;
  while ((m = re.exec(text))) spans.push([m.index, m.index + m[0].length]);
  return spans;
}

function splitLongLine(line, maxLen) {
  const text = String(line || '');
  if (!maxLen || maxLen < 4 || text.length <= maxLen) return text ? [text] : [];
  if (!text.trim()) return [text];
  const out = [];
  let rest = text;
  const breaks = new Set(['，', ',', '、', '；', ';', '：', ':', ' ', '　']);
  while (rest.length > maxLen) {
    const spans = directiveSpans(rest);
    const inDir = (pos) => spans.some(([a, b]) => pos > a && pos < b);
    let cut = -1;
    for (let i = Math.min(maxLen, rest.length - 1); i >= Math.floor(maxLen * 0.4); i--) {
      if (breaks.has(rest[i]) && !inDir(i + 1)) { cut = i + 1; break; }
    }
    if (cut <= 0) {
      cut = maxLen;
      while (cut < rest.length && inDir(cut)) cut++;
      const nextSpan = spans.find(([a, b]) => a < cut && cut < b);
      if (nextSpan) cut = nextSpan[1];
    }
    const head = rest.slice(0, cut);
    if (head) out.push(head);
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out;
}

function splitPassageToLines(text, mode = 'sentence', maxLen = 0) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  const whole = mode === 'whole';
  let lines = [];
  if (whole) {
    // 按换行分段：完整保留每一行，包括首尾空行、空白行与所有空白字符
    if (!normalized) return [];
    lines = normalized.split('\n');
  } else {
    const rawLines = normalized.split('\n').map(s => s.trim()).filter(Boolean);
    for (const line of rawLines) lines.push(...splitSentences(line));
  }
  const limit = Number(maxLen) >= 4 ? Number(maxLen) : 0;
  if (limit) lines = lines.flatMap(l => (l ? splitLongLine(l, limit) : ['']));
  return whole ? lines : lines.filter(Boolean);
}

function resetRowOpen(rowKeyBase, totalPairs) {
  for (const k of [...state.rowOpen]) {
    if (k.startsWith(`${rowKeyBase}:`) || k.startsWith(`!closed:${rowKeyBase}:`)) state.rowOpen.delete(k);
  }
  for (let p = 0; p < Math.min(totalPairs, 4); p++) state.rowOpen.add(`${rowKeyBase}:${p}`);
}

async function linesToPairs(lines, tokenize = true) {
  if (!tokenize) return lines.flatMap(line => [line, '']);
  const pairsByIndex = new Array(lines.length);
  const normal = [];
  lines.forEach((line, idx) => {
    if (line === '') {
      pairsByIndex[idx] = ['', ''];
    } else if (isDirectiveOnlyLine(line)) {
      pairsByIndex[idx] = [`${line}'`, ''];
    } else {
      normal.push({ idx, raw: line });
    }
  });
  if (normal.length) {
    let results = null;
    try {
      const res = await fetchJSON('/api/pinyin', {
        method: 'POST',
        body: { mode: 'reflow_many', raws: normal.map(n => n.raw) },
      });
      if (Array.isArray(res.results)) results = res.results;
    } catch (err) {
      results = null;
    }
    if (!results) {
      // 兼容旧版后端：逐条调用 reflow
      results = [];
      for (const n of normal) {
        const res = await fetchJSON('/api/pinyin', { method: 'POST', body: { mode: 'reflow', raw: n.raw } });
        results.push(res);
      }
    }
    normal.forEach((n, i) => {
      const r = results[i] || {};
      pairsByIndex[n.idx] = [String(r.raw ?? n.raw), String(r.code ?? '')];
    });
  }
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const pair = pairsByIndex[i] || [lines[i], ''];
    out.push(pair[0], pair[1]);
  }
  return out;
}

function appendPreviewText(parent, line) {
  const re = /[#@]\([^)]*\)/g;
  let pos = 0;
  let m;
  while ((m = re.exec(line))) {
    if (m.index > pos) parent.append(document.createTextNode(line.slice(pos, m.index)));
    parent.append(el('span', { class: 'bl-dir' }, m[0]));
    pos = m.index + m[0].length;
  }
  if (pos < line.length) parent.append(document.createTextNode(line.slice(pos)));
}

function openBulkTextModal(opts) {
  const { nodeId, arrGet, arrSet, rawLabel = '正文', idPrefix, rowKeyBase, onStructural, onChange } = opts;
  const panel = el('div', { class: 'bulk-panel' });
  panel.append(el('p', { class: 'bulk-tip' },
    '把整段文字粘贴进来，编辑器会按「单句 / 整段」自动分行，并可逐行生成分词与拼音（写成 text 的「正文, code」成对数组）。指令如 ',
    el('code', null, '#(sts,0)'),
    ' 与变量占位 #(par,变量名) 会原样保留。',
  ));
  const modeRow = el('div', { class: 'bulk-row' });
  const modeSeg = el('div', { class: 'seg', title: '选择分行方式' });
  const btnSentence = el('button', { class: 'seg-btn' + (state.splitMode !== 'whole' ? ' active' : '') }, '单句（按标点自动分行）');
  const btnWhole = el('button', { class: 'seg-btn' + (state.splitMode === 'whole' ? ' active' : '') }, '整段（按换行分行）');
  modeSeg.append(btnSentence, btnWhole);
  const maxChk = el('input', { type: 'checkbox' });
  maxChk.checked = Number(state.splitMaxLen) >= 4;
  const maxNum = el('input', { type: 'number', min: '8', max: '200', step: '1', value: String(Number(state.splitMaxLen) >= 4 ? state.splitMaxLen : 40) });
  maxNum.disabled = !maxChk.checked;
  modeRow.append(modeSeg, el('label', null, maxChk, '过长再分'), maxNum, el('span', { class: 'muted small' }, '字/行'));
  panel.append(modeRow);

  const input = el('textarea', { class: 'bulk-input', spellcheck: 'false', placeholder: '在这里粘贴或输入整段文字…' });
  panel.append(input);

  const optRow = el('div', { class: 'bulk-row' });
  const pinyinChk = el('input', { type: 'checkbox', checked: true });
  const countSpan = el('span', { class: 'muted small' });
  optRow.append(el('label', null, pinyinChk, '自动生成分词与拼音（/api/pinyin）'), el('span', { class: 'spacer', style: { flex: '1' } }), countSpan);
  panel.append(optRow);

  const previewHead = el('div', { class: 'bulk-preview-head' },
    el('span', null, '分行预览'),
    el('span', { class: 'muted small' }, '每行会写成 text 数组里的一对「正文, code」'),
  );
  const preview = el('div', { class: 'bulk-preview' });
  panel.append(previewHead, preview);

  const targetRow = el('div', { class: 'bulk-row' });
  const radioAppend = el('input', { type: 'radio', name: 'bulkTarget', value: 'append', checked: true });
  const radioReplace = el('input', { type: 'radio', name: 'bulkTarget', value: 'replace' });
  const errSpan = el('span', { class: 'bulk-error' });
  targetRow.append(
    el('span', { class: 'muted small' }, '写入方式：'),
    el('div', { class: 'bulk-radio-row' },
      el('label', null, radioAppend, '追加到末尾'),
      el('label', null, radioReplace, `替换现有${rawLabel}`),
    ),
    errSpan,
  );
  panel.append(targetRow);

  const currentMode = () => (btnWhole.classList.contains('active') ? 'whole' : 'sentence');
  const currentMax = () => (maxChk.checked ? clamp(Number(maxNum.value) || 40, 8, 200) : 0);
  const getLines = () => splitPassageToLines(input.value, currentMode(), currentMax());
  const updatePreview = () => {
    const lines = getLines();
    preview.textContent = '';
    countSpan.textContent = `共 ${lines.length} 段`;
    if (!lines.length) {
      preview.append(el('div', { class: 'bulk-empty' }, '输入文字后会在这里实时预览分行结果。'));
      return;
    }
    const shown = lines.slice(0, 300);
    shown.forEach((line, i) => {
      const textWrap = el('span', { class: 'bl-text' });
      if (line === '') textWrap.append(el('span', { class: 'muted small' }, '（空行）'));
      else if (!line.trim()) textWrap.append(el('span', { class: 'muted small' }, `（空白 ${line.length} 字符）`));
      else appendPreviewText(textWrap, line);
      preview.append(el('div', { class: 'bulk-line' },
        el('span', { class: 'bl-no' }, String(i + 1)),
        textWrap,
        el('span', { class: 'bl-len' }, line === '' ? '空行' : `${line.length} 字`),
      ));
    });
    if (lines.length > shown.length) {
      preview.append(el('div', { class: 'bulk-empty' }, `…还有 ${lines.length - shown.length} 段未显示`));
    }
  };
  const setMode = (mode) => {
    state.splitMode = mode === 'whole' ? 'whole' : 'sentence';
    try { localStorage.setItem('plotEditorSplitMode', state.splitMode); } catch (e) {}
    btnSentence.classList.toggle('active', state.splitMode === 'sentence');
    btnWhole.classList.toggle('active', state.splitMode === 'whole');
    updatePreview();
  };
  btnSentence.addEventListener('click', () => setMode('sentence'));
  btnWhole.addEventListener('click', () => setMode('whole'));
  maxChk.addEventListener('change', () => {
    maxNum.disabled = !maxChk.checked;
    state.splitMaxLen = currentMax();
    try { localStorage.setItem('plotEditorSplitMaxLen', String(state.splitMaxLen)); } catch (e) {}
    updatePreview();
  });
  maxNum.addEventListener('input', () => {
    if (maxChk.checked) state.splitMaxLen = currentMax();
    updatePreview();
  });
  input.addEventListener('input', updatePreview);
  updatePreview();

  const applyBtn = el('button', { class: 'btn primary' }, '写入正文');
  applyBtn.addEventListener('click', async () => {
    const lines = getLines();
    if (!lines.length && !radioReplace.checked) {
      // 追加模式下空输入没有意义；替换模式下留空 = 清空这一项
      errSpan.textContent = '请先输入文字（想清空请选「替换」）';
      input.focus();
      return;
    }
    errSpan.textContent = '';
    const oldLabel = applyBtn.textContent;
    applyBtn.disabled = true;
    applyBtn.textContent = pinyinChk.checked ? '正在生成分词与拼音…' : '正在写入…';
    try {
      const pairs = await linesToPairs(lines, pinyinChk.checked);
      let arr = arrGet();
      if (!Array.isArray(arr)) { arr = []; arrSet(arr); }
      if (arr.length % 2 === 1) arr.splice(arr.length - 1, 0, '', '');
      const replace = radioReplace.checked;
      const beforePairs = Math.floor(arr.length / 2);
      if (replace) arr.splice(0, arr.length, ...pairs);
      else arr.push(...pairs);
      const totalPairs = Math.floor(arr.length / 2);
      if (replace) resetRowOpen(rowKeyBase, totalPairs);
      else {
        for (let p = beforePairs; p < totalPairs; p++) setRowOpen(rowKeyBase, p, totalPairs - beforePairs <= 8 || p < beforePairs + 8);
      }
      if (Object.prototype.hasOwnProperty.call(state.wholeDrafts, `${nodeId}:${rowKeyBase}`)) {
        delete state.wholeDrafts[`${nodeId}:${rowKeyBase}`];
      }
      if (idPrefix === 'text') setTextViewSilent('sentence');
      closeModal();
      if (onStructural) onStructural(); else if (onChange) onChange();
      toast(lines.length
        ? `已写入 ${lines.length} 段${pinyinChk.checked ? '（已生成分词与拼音）' : ''}`
        : `已清空${rawLabel}`, 'ok');
      const firstP = replace ? 0 : beforePairs;
      requestAnimationFrame(() => {
        const row = document.getElementById(`${idPrefix}-pair-${firstP}`);
        if (row) {
          row.scrollIntoView({ block: 'center', behavior: 'smooth' });
          row.classList.add('flash-row');
          setTimeout(() => row.classList.remove('flash-row'), 1100);
        }
      });
    } catch (err) {
      applyBtn.disabled = false;
      applyBtn.textContent = oldLabel;
      errSpan.textContent = `生成失败：${err.message}`;
      toast(`生成分词失败：${err.message}`, 'err');
    }
  });
  const cancelBtn = el('button', { class: 'btn ghost' }, '取消');
  cancelBtn.addEventListener('click', closeModal);
  openModal({ title: `整段输入 · 自动分行${rawLabel ? `（${rawLabel}）` : ''}`, body: panel, wide: true, buttons: [cancelBtn, applyBtn] });
  setTimeout(() => input.focus(), 30);
}

function buildWholeTextView(container, opts) {
  const { nodeId, arrGet, arrSet, rawLabel = '正文', idPrefix, rowKeyBase, onStructural, onChange, plain = false } = opts;
  const draftKey = `${nodeId}:${rowKeyBase}`;
  wholeDraftMeta.set(draftKey, { nodeId, idPrefix, rowKeyBase, plain: Boolean(plain) });
  const wrap = el('div', { class: 'whole-editor' + (plain ? ' plain-editor' : '') });
  wrap.append(makeHintDetails(
    plain
      ? '纯文本编辑：每行对应一个段落，原样写回正文；不会生成或修改分词与拼音。启用「拼音与分词」插件后可逐句编辑分词与拼音。'
      : '整段视图：每行对应一个段落；按换行分段时会完整保留所有换行、空行和空白字符。编辑后点击「应用并自动分行」，会按下方规则重新分行并生成分词与拼音（原有逐块拼音会被覆盖）。',
    plain ? '纯文本编辑说明' : '整段视图说明'));
  const controls = el('div', { class: 'whole-opts' + (plain ? ' hidden' : '') });
  const modeSel = el('select', { title: '应用时如何分行' });
  modeSel.append(
    el('option', { value: 'sentence' }, '按句自动分行（。！？…）'),
    el('option', { value: 'whole' }, '按换行分段（不拆句）'),
  );
  modeSel.value = state.splitMode === 'whole' ? 'whole' : 'sentence';
  const maxChk = el('input', { type: 'checkbox' });
  maxChk.checked = Number(state.splitMaxLen) >= 4;
  const maxNum = el('input', { type: 'number', min: '8', max: '200', step: '1', value: String(Number(state.splitMaxLen) >= 4 ? state.splitMaxLen : 40), 'data-native-undo': true });
  maxNum.disabled = !maxChk.checked;
  controls.append(modeSel, el('label', { class: 'check' }, maxChk, '过长再分'), maxNum, el('span', { class: 'muted small' }, '字/行'));
  wrap.append(controls);

  const area = el('textarea', { rows: 10, spellcheck: 'false', placeholder: plain ? '在这里输入或粘贴正文，每行一段…' : '在这里输入或粘贴整段正文，每行一段…' });
  const currentRaw = combinedRawText(arrGet());
  area.value = Object.prototype.hasOwnProperty.call(state.wholeDrafts, draftKey) ? state.wholeDrafts[draftKey] : currentRaw;
  const meta = el('div', { class: 'whole-meta' });
  const getLines = () => {
    if (plain) return splitPassageToLines(area.value, 'whole', 0);
    const limit = maxChk.checked ? clamp(Number(maxNum.value) || 40, 8, 200) : 0;
    return splitPassageToLines(area.value, modeSel.value, limit);
  };
  const updateMeta = () => {
    const lines = getLines();
    meta.textContent = plain
      ? `当前 ${lines.length} 段（每行一段）`
      : `当前 ${area.value.split(/\r?\n/).length} 行 · 按当前规则会拆成 ${lines.length} 段`;
  };
  modeSel.addEventListener('change', () => {
    state.splitMode = modeSel.value;
    try { localStorage.setItem('plotEditorSplitMode', state.splitMode); } catch (e) {}
    updateMeta();
  });
  maxChk.addEventListener('change', () => {
    maxNum.disabled = !maxChk.checked;
    state.splitMaxLen = maxChk.checked ? clamp(Number(maxNum.value) || 40, 8, 200) : 0;
    try { localStorage.setItem('plotEditorSplitMaxLen', String(state.splitMaxLen)); } catch (e) {}
    updateMeta();
  });
  maxNum.addEventListener('input', () => {
    if (maxChk.checked) {
      state.splitMaxLen = clamp(Number(maxNum.value) || 40, 8, 200);
      try { localStorage.setItem('plotEditorSplitMaxLen', String(state.splitMaxLen)); } catch (e) {}
    }
    updateMeta();
  });
  area.addEventListener('input', () => {
    state.wholeDrafts[draftKey] = area.value;
    recordHistory('编辑整段正文', { mergeKey: `whole:${draftKey}` });
    updateMeta();
    updateChrome();
  });
  updateMeta();
  const richWrap = createRichTextarea(area, {
    className: 'whole-rich',
    placeholder: area.placeholder,
    nodeId,
    getParam: () => getNode(nodeId)?.parameter || '',
  });
  wrap.append(richWrap, buildDirectiveBar(area, () => {}, nodeId), meta);
  wrap.append(el('div', { class: 'whole-warn' },
    plain
      ? '提示：纯文本编辑不会生成分词与拼音，每行会写成一个段落；启用「拼音与分词」插件后可逐句编辑分词与拼音。'
      : '提示：应用会重新生成 raw 的单引号分词与 code 拼音；如需保留手工分词，请切回「单句视图」逐段编辑。'));

  const actions = el('div', { class: 'whole-actions' });
  const applyBtn = el('button', { class: 'btn primary' }, plain ? '应用' : '应用并自动分行');
  applyBtn.addEventListener('click', async () => {
    const lines = getLines();
    if (plain) {
      const pairs = lines.flatMap(line => [line, '']);
      arrSet(pairs);
      delete state.wholeDrafts[draftKey];
      resetRowOpen(rowKeyBase, pairs.length / 2);
      if (idPrefix === 'text') setTextViewSilent('sentence');
      if (onStructural) onStructural(); else if (onChange) onChange();
      toast(lines.length ? `已写入 ${lines.length} 段` : `已清空${rawLabel}`, 'ok');
      return;
    }
    const oldLabel = applyBtn.textContent;
    applyBtn.disabled = true;
    applyBtn.textContent = '正在生成分词与拼音…';
    try {
      const pairs = await linesToPairs(lines, true);
      arrSet(pairs);
      delete state.wholeDrafts[draftKey];
      resetRowOpen(rowKeyBase, pairs.length / 2);
      if (idPrefix === 'text') setTextViewSilent('sentence');
      if (onStructural) onStructural(); else if (onChange) onChange();
      toast(lines.length
        ? `已写入 ${lines.length} 段（已自动分行并生成拼音）`
        : `已清空${rawLabel}`, 'ok');
      requestAnimationFrame(() => {
        const row = document.getElementById(`${idPrefix}-pair-0`);
        if (row) {
          row.scrollIntoView({ block: 'center', behavior: 'smooth' });
          row.classList.add('flash-row');
          setTimeout(() => row.classList.remove('flash-row'), 1100);
        }
      });
    } catch (err) {
      applyBtn.disabled = false;
      applyBtn.textContent = oldLabel;
      toast(`生成分词失败：${err.message}`, 'err');
    }
  });
  const restoreBtn = el('button', { class: 'btn ghost' }, '恢复原文');
  restoreBtn.title = '丢弃未应用的修改，恢复为当前保存的段落';
  restoreBtn.addEventListener('click', () => {
    const hadDraft = Object.prototype.hasOwnProperty.call(state.wholeDrafts, draftKey);
    delete state.wholeDrafts[draftKey];
    area.value = combinedRawText(arrGet());
    area._richEditor?.refresh();
    updateMeta();
    if (hadDraft) recordHistory('恢复整段原文', { forceNew: true });
    updateChrome();
    toast('已恢复为当前保存的段落', 'ok');
  });
  if (!plain) {
    const bulkBtn = el('button', { class: 'btn' }, '整段输入…');
    bulkBtn.title = '粘贴整段文字，预览分行后写入（可选追加或替换）';
    bulkBtn.addEventListener('click', () => {
      openBulkTextModal({ nodeId, arrGet, arrSet, rawLabel, idPrefix, rowKeyBase, onStructural, onChange });
    });
    actions.append(applyBtn, bulkBtn, restoreBtn);
  } else {
    actions.append(applyBtn, restoreBtn);
  }
  wrap.append(actions);
  container.append(wrap);
}

function appendTextArrayEditor(container, opts) {
  const { nodeId, arrGet, arrSet, idPrefix, rowKeyBase, rawLabel = '正文', onChange, onStructural, numberLabel, segmentKind = 'text', segmentRtIndex = null } = opts;
  let arr = arrGet();
  if (!Array.isArray(arr)) arr = null;

  const editScope = () => {
    const cur = state.segmentEdit;
    return cur && cur.nodeId === nodeId && cur.kind === segmentKind && cur.rtIndex === segmentRtIndex ? cur : null;
  };
  const editMatches = (p) => {
    const cur = editScope();
    return Boolean(cur && cur.pairIndex === p);
  };
  const shiftEdit = (p, delta) => {
    const cur = editScope();
    if (!cur) return;
    if (cur.pairIndex === p) cur.pairIndex = p + delta;
    else if (cur.pairIndex === p + delta) cur.pairIndex = p;
  };

  const topRow = el('div', { class: 'row gap wrap', style: { marginBottom: '7px' } });
  const addBtn = el('button', { class: 'btn small primary', title: '添加段落', 'aria-label': '添加段落' }, '＋');
  addBtn.addEventListener('click', () => {
    let a = arrGet();
    if (!Array.isArray(a)) { a = []; arrSet(a); }
    appendPair(a);
    const p = Math.floor(a.length / 2) - 1;
    state.segmentEdit = { nodeId, kind: segmentKind, rtIndex: segmentRtIndex, pairIndex: p };
    onStructural();
    requestAnimationFrame(() => {
      const card = document.getElementById(`${idPrefix}-pair-${p}`);
      card?.scrollIntoView({ block: 'center' });
      card?.querySelector('.rich-editor, .raw-input')?.focus();
    });
  });
  topRow.append(addBtn);
  const pairs = arr ? Math.floor(arr.length / 2) : 0;
  const bulkBtn = el('button', { class: 'btn small', title: '粘贴一段文字，自动分行并生成分词 / 拼音' }, '整段输入…');
  bulkBtn.addEventListener('click', () => {
    openBulkTextModal({
      nodeId, arrGet, arrSet, rawLabel, idPrefix, rowKeyBase, onChange, onStructural,
    });
  });
  topRow.append(bulkBtn);
  container.append(topRow);

  if (!arr) {
    container.append(el('div', { class: 'empty-list' }, `这个节点的 ${rawLabel}（text）还没有设置，点「＋」开始。`));
    return;
  }

  if (arr.length % 2 === 1) {
    const extra = arr[arr.length - 1];
    const warn = el('div', { class: 'notice' },
      el('div', null, `⚠ text 数组长度是奇数（${arr.length} 项），最后一项 ${JSON.stringify(extra)} 不会成对，游戏读取时会忽略它。`),
    );
    const clean = el('button', { class: 'btn small', style: { marginTop: '5px' } }, '清理末尾多余项');
    clean.addEventListener('click', () => {
      arr.splice(Math.floor(arr.length / 2) * 2);
      onStructural();
    });
    warn.append(clean);
    container.append(warn);
  }
  if (pairs === 0) {
    container.append(el('div', { class: 'empty-list' }, `还没有${rawLabel}段落。`));
    return;
  }

  for (let p = 0; p < pairs; p++) {
    const raw = String(arr[2 * p] ?? '');
    const readable = readableRaw(raw);
    const kind = readable ? '正文' : (raw.trim() === "'" || (raw.trim() && stripDirectives(raw).trim() === '') ? '指令 / 空行' : '空行');
    const seg = {
      nodeId,
      kind: segmentKind,
      rtIndex: segmentRtIndex,
      pairIndex: p,
      label: rawLabel ? `${rawLabel} · 段落 ${p + 1}` : `段落 ${p + 1}`,
      arr,
      rawIndex: 2 * p,
      codeIndex: 2 * p + 1,
    };
    const mkBtn = (label, title, onClick) => {
      const b = el('button', { class: 'mini-btn', title }, label);
      b.addEventListener('click', (e) => { e.stopPropagation(); onClick(); });
      return b;
    };
    const actions = [
      mkBtn('↑', '上移该段', () => {
        if (p <= 0) return;
        const a = arrGet();
        const tmp1 = a[2 * (p - 1)], tmp2 = a[2 * (p - 1) + 1];
        a[2 * (p - 1)] = a[2 * p]; a[2 * (p - 1) + 1] = a[2 * p + 1];
        a[2 * p] = tmp1; a[2 * p + 1] = tmp2;
        shiftEdit(p, -1);
        onStructural();
      }),
      mkBtn('↓', '下移该段', () => {
        if (p >= pairs - 1) return;
        const a = arrGet();
        const tmp1 = a[2 * (p + 1)], tmp2 = a[2 * (p + 1) + 1];
        a[2 * (p + 1)] = a[2 * p]; a[2 * (p + 1) + 1] = a[2 * p + 1];
        a[2 * p] = tmp1; a[2 * p + 1] = tmp2;
        shiftEdit(p, 1);
        onStructural();
      }),
      mkBtn('⧉', '复制该段到下一段', () => {
        const a = arrGet();
        const copy = [a[2 * p], a[2 * p + 1]];
        a.splice(2 * p + 2, 0, ...copy);
        const cur = editScope();
        if (cur && cur.pairIndex > p) cur.pairIndex += 1;
        state.segmentEdit = { nodeId, kind: segmentKind, rtIndex: segmentRtIndex, pairIndex: p + 1 };
        onStructural();
      }),
      mkBtn('✕', '删除该段', () => {
        const a = arrGet();
        a.splice(2 * p, 2);
        const cur = editScope();
        if (cur) {
          if (cur.pairIndex === p) state.segmentEdit = null;
          else if (cur.pairIndex > p) cur.pairIndex -= 1;
        }
        onStructural();
      }),
    ];
    const card = renderTokenSegmentCard(seg, editMatches(p), {
      cardId: `${idPrefix}-pair-${p}`,
      numberLabel: numberLabel ? numberLabel(p) : String(p + 1),
      kindText: kind,
      actions,
      onChange,
      onToggleEdit: () => {
        if (activeTokenChipEdit) activeTokenChipEdit.finish(true);
        if (editMatches(p)) state.segmentEdit = null;
        else state.segmentEdit = { nodeId, kind: segmentKind, rtIndex: segmentRtIndex, pairIndex: p };
        rerenderInspector();
        if (editMatches(p)) {
          requestAnimationFrame(() => {
            const cardEl = document.getElementById(`${idPrefix}-pair-${p}`);
            cardEl?.scrollIntoView({ block: 'nearest' });
          });
        }
      },
    });
    container.append(card);
  }
}

/* --------------------------------------------------------- variables analysis */

function collectNodeVars(node) {
  const set = new Set();
  for (const c of (Array.isArray(node.choices) ? node.choices : [])) {
    if (c && c.condition) extractConditionVars(c.condition).forEach(v => set.add(v));
  }
  for (const rt of (Array.isArray(node.random_texts) ? node.random_texts : [])) {
    if (rt && rt.condition) extractConditionVars(rt.condition).forEach(v => set.add(v));
  }
  for (const eff of (Array.isArray(node.effects) ? node.effects : [])) {
    if (eff && eff.key && eff.op !== 'get') set.add(eff.key);
  }
  for (const name of collectParDirectiveVars(nodeTextSnippets(node))) set.add(name);
  return [...set].sort();
}

function analyzeVariables() {
  const byName = new Map();
  const ensure = (name) => {
    if (!byName.has(name)) {
      byName.set(name, { name, writes: [], reads: [], types: new Set(), builtin: BUILTIN_VARS[name] || null });
    }
    return byName.get(name);
  };
  for (const [name, info] of Object.entries(BUILTIN_VARS)) {
    const v = ensure(name);
    v.builtin = info;
    v.types.add(info.type);
  }
  for (const [nid, node] of Object.entries(state.data.nodes || {})) {
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.effects)) {
      node.effects.forEach((eff, ei) => {
        if (!eff || typeof eff !== 'object') return;
        if (eff.key && eff.op !== 'get') {
          const v = ensure(eff.key);
          v.writes.push({
            nodeId: nid,
            where: `effects[${ei}] ${effectOpLabel(eff.op)}`,
            detail: `${effectOpLabel(eff.op)} ${eff.key} = ${JSON.stringify(eff.value)}`,
            section: 'effects',
            effectIndex: ei,
            field: 'value',
          });
          if (eff.op === 'toggle') v.types.add('bool');
          else if (eff.op === 'add' || eff.op === 'sub') {
            if (typeof eff.value === 'number') v.types.add('int');
            else if (typeof eff.value === 'string' && eff.op === 'add') v.types.add('string');
          } else if (eff.op === 'set' || !eff.op) {
            const t = effectValueType(eff.value);
            if (t !== 'unknown') v.types.add(t);
          }
        }
      });
    }
    const addCondition = (cond, where, extra = {}) => {
      if (!cond || !String(cond).trim()) return;
      for (const name of extractConditionVars(cond)) {
        const v = ensure(name);
        v.reads.push({ nodeId: nid, where, detail: cond, ...extra });
      }
    };
    if (Array.isArray(node.effects)) {
      node.effects.forEach((eff, ei) => {
        if (eff && eff.condition) addCondition(eff.condition, `effects[${ei}].condition`, { section: 'effects', effectIndex: ei, field: 'condition' });
      });
    }
    if (Array.isArray(node.choices)) {
      node.choices.forEach((c, ci) => {
        if (c && c.condition) addCondition(c.condition, `choices[${ci}].condition`, { section: 'choices', choiceIndex: ci });
      });
    }
    if (Array.isArray(node.random_texts)) {
      node.random_texts.forEach((rt, ri) => {
        if (rt && rt.condition) addCondition(rt.condition, `random_texts[${ri}].condition`, { section: 'random', rtIndex: ri, field: 'condition' });
      });
    }
    for (const name of collectParDirectiveVars(nodeTextSnippets(node))) {
      const v = ensure(name);
      v.reads.push({ nodeId: nid, where: `#(par,${name})`, detail: `变量占位 #(par,${name})`, section: 'text' });
      const paramInfo = state.varMeta[name];
      if (paramInfo && paramInfo.type) v.types.add(paramInfo.type);
    }
  }
  // 字符串值引用已存在的变量：运行时按复制处理 -> 记一条读取提示
  const allNames = new Set(byName.keys());
  for (const [nid, node] of Object.entries(state.data.nodes || {})) {
    if (!node || !Array.isArray(node.effects)) continue;
    node.effects.forEach((eff, ei) => {
      if (!eff || typeof eff !== 'object') return;
      if ((eff.op || 'set') === 'set' && typeof eff.value === 'string' && allNames.has(eff.value)) {
        const v = ensure(eff.value);
        v.reads.push({
          nodeId: nid,
          where: `effects[${ei}].value`,
          detail: `设置 ${eff.key} = ${eff.value}（复制变量）`,
          section: 'effects',
          effectIndex: ei,
          field: 'value',
        });
      }
    });
  }
  return { byName, allNames };
}

function varTypeLabel(types, builtin) {
  if (builtin) return builtin.type;
  if (!types.size) return 'unknown';
  return [...types].join(' / ');
}

function renderVarsSide() {
  const { byName } = analyzeVariables();
  const filter = ($('#varFilter').value || '').trim().toLowerCase();
  const stats = $('#varStats');
  stats.textContent = '';
  const all = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  const builtinCount = all.filter(v => v.builtin).length;
  const definedCount = all.filter(v => v.writes.length).length;
  const readOnly = all.filter(v => !v.writes.length && !v.builtin && v.reads.length).length;
  stats.append(
    el('span', { class: 'badge' }, `共 ${all.length}`),
    el('span', { class: 'badge' }, `effects 定义 ${definedCount}`),
  );
  if (builtinCount) stats.append(el('span', { class: 'badge' }, `内置 ${builtinCount}`));
  if (readOnly) {
    stats.append(el('span', { class: 'badge', style: { color: 'var(--vs-warning)' } }, `仅条件引用 ${readOnly}`));
  }
  const list = $('#varList');
  list.textContent = '';
  const shown = all.filter(v => {
    if (!filter) return true;
    const meta = state.varMeta[v.name] || {};
    return v.name.toLowerCase().includes(filter) ||
      String(meta.description || '').toLowerCase().includes(filter);
  });
  if (!shown.length) {
    list.append(el('div', { class: 'empty-list' }, '没有匹配的变量。'));
    return;
  }
  for (const v of shown) {
    const meta = state.varMeta[v.name] || {};
    const type = varTypeLabel(v.types, v.builtin);
    const metaText = [
      v.builtin ? '内置' : (v.writes.length ? `写 ${v.writes.length}` : '未赋值'),
      v.reads.length ? `读 ${v.reads.length}` : null,
      meta.description ? '已填说明' : null,
    ].filter(Boolean).join(' · ');
    const item = el('div', { class: 'var-item' + (state.varsSelected === v.name ? ' active' : '') });
    const titleRow = el('div', { class: 'row gap' },
      el('span', { class: 'vi-name', style: { flex: '1' } }, v.name),
      el('span', { class: `type-badge type-${type.split(' ')[0]}` }, type),
    );
    item.append(titleRow, el('div', { class: 'vi-meta' }, metaText));
    item.addEventListener('click', () => {
      state.varsSelected = v.name;
      refreshVarsView();
    });
    list.append(item);
  }
}

function renderVarsMain() {
  const main = $('#varsMain');
  main.textContent = '';
  const name = state.varsSelected;
  if (!name) {
    main.append(el('div', { class: 'empty-panel' }, '在左侧选择一个变量查看类型、初始值备注、说明和所有引用位置。'));
    return;
  }
  const { byName } = analyzeVariables();
  const v = byName.get(name);
  if (!v) {
    main.append(el('div', { class: 'empty-panel' }, `变量 ${name} 已不存在。`));
    return;
  }
  const meta = state.varMeta[name] || {};
  const type = varTypeLabel(v.types, v.builtin);
  main.append(el('div', { class: 'row gap', style: { marginBottom: '10px', flexWrap: 'wrap' } },
    el('h2', { style: { margin: '0', fontFamily: 'var(--vs-mono)', fontSize: '18px' } }, name),
    el('span', { class: `type-badge type-${type.split(' ')[0]}` }, type),
    v.builtin
      ? el('span', { class: 'pill' }, '游戏内置')
      : (v.writes.length ? el('span', { class: 'pill ok' }, `effects 写 ${v.writes.length}`) : el('span', { class: 'pill warn' }, '从未赋值')),
    el('span', { class: 'pill' }, `引用 ${v.reads.length}`),
  ));
  if (v.builtin) {
    main.append(el('div', { class: 'notice info' }, el('b', null, '内置变量：'), v.builtin.desc, '（由播放器 / 游戏逻辑提供，不需要在 effects 里定义。）'));
  }
  if (v.types.size > 1 && !v.builtin) {
    main.append(el('div', { class: 'notice' },
      el('b', null, '⚠ 类型不一致：'), `这个变量在不同地方被写成了 ${[...v.types].join(' / ')}，混用可能取到默认值。`));
  }
  const metaSection = el('div', { class: 'var-section' });
  metaSection.append(el('h4', null, '变量说明（随编辑器保存在工作区，不写入 plot.json）'));
  const descInput = el('textarea', { rows: 3, placeholder: '这个变量代表什么？什么时候会被改变？' });
  descInput.value = meta.description || (v.builtin ? v.builtin.desc : '');
  descInput.addEventListener('input', () => {
    state.varMeta[name] = { ...(state.varMeta[name] || {}), description: descInput.value };
    recordHistory('修改变量说明', { mergeKey: `var-desc:${name}` });
    scheduleWorkspaceSave();
  });
  metaSection.append(el('div', { class: 'field' }, el('label', null, '说明'), descInput));
  const initInput = el('input', { type: 'text', value: meta.initial ?? '', placeholder: '备注，非初值' });
  initInput.addEventListener('input', () => {
    state.varMeta[name] = { ...(state.varMeta[name] || {}), initial: initInput.value };
    recordHistory('修改变量初始值备注', { mergeKey: `var-init:${name}` });
    scheduleWorkspaceSave();
  });
  metaSection.append(el('div', { class: 'field' }, el('label', null, '初始值备注（不参与运行期赋值）'), initInput));
  main.append(metaSection);

  const renderRefs = (title, refs, kind) => {
    const sec = el('div', { class: 'var-section' });
    sec.append(el('h4', null, `${title}（${refs.length}）`));
    if (!refs.length) {
      sec.append(el('div', { class: 'empty-list' }, kind === 'write' ? '没有任何 effects 写这个变量。' : '没有任何条件 / 变量占位读取这个变量。'));
      main.append(sec);
      return;
    }
    const list = el('div', { class: 'ref-list' });
    for (const ref of refs) {
      const item = el('div', { class: 'ref-item' });
      item.append(
        el('span', { class: 'ri-node' }, ref.nodeId),
        el('span', { class: 'ri-where', title: ref.detail || ref.where }, ref.where + (ref.detail ? ` · ${ref.detail}` : '')),
      );
      item.addEventListener('click', () => {
        const m = ref.where.match(/^choices\[(\d+)\]/);
        const section = ref.section || (ref.where === 'parameter' ? 'text' : null);
        openNodeSection(ref.nodeId, section, m ? Number(m[1]) : undefined);
      });
      list.append(item);
    }
    sec.append(list);
    main.append(sec);
  };
  renderRefs('effects 写入位置', v.writes, 'write');
  renderRefs('条件 / 变量占位读取位置', v.reads, 'read');

  const extra = el('div', { class: 'var-section' });
  extra.append(el('h4', null, '快速在选中节点添加 effect'));
  const selectedNode = state.selectedId ? getNode(state.selectedId) : null;
  if (!selectedNode) {
    extra.append(el('div', { class: 'empty-list' }, '先在剧情树里选中一个节点。'));
  } else {
    const addBtn = el('button', { class: 'btn small primary' }, `为节点 ${state.selectedId} 添加「设置 ${name} = …」`);
    addBtn.addEventListener('click', () => {
      if (!Array.isArray(selectedNode.effects)) selectedNode.effects = [];
      selectedNode.effects.push({ op: 'set', key: name, value: v.types.has('bool') ? true : v.types.has('int') ? 0 : '' });
      markDirty(); scheduleTreeRender(); scheduleValidate(); renderInspector(); refreshVarsView();
      toast(`已为 ${state.selectedId} 添加效果`, 'ok');
    });
    extra.append(addBtn);
  }
  main.append(extra);
}

function refreshVarsView() {
  renderVarsSide();
  renderVarsMain();
}

/* --------------------------------------------------------- validation */

function directiveErrors(raw) {
  const out = [];
  const re = /[#@]\(([^)]*)\)/g;
  let m;
  while ((m = re.exec(raw))) {
    const full = m[0];
    const inside = m[1];
    const parts = inside.split(',').map(s => s.trim());
    const name = parts[0];
    if (!isKnownDirective(name)) {
      out.push({ severity: 'warning', message: `未知指令 ${full}（内置指令和已启用插件都没有注册它，游戏可能当成正文念出来）` });
      continue;
    }
    const nextIdx = m.index + full.length;
    const nextCh = raw[nextIdx];
    // 整行只有指令时 linesToPairs 会在行尾加 ' 标记，不算缺少空格
    const trailingMarker = nextCh === "'" && nextIdx === raw.length - 1;
    if (name !== 'par' && nextCh && !trailingMarker && !/\s/.test(nextCh)) {
      out.push({ severity: 'warning', message: `指令 ${full} 后面缺少空格（建议写成 "${full} "，否则会与后文连在一起）` });
    }
    const args = parts.slice(1);
    const intArg = (s) => /^-?\d+$/.test(s);
    if (name === 'fcl' || name === 'bcl') {
      if (args.length !== 3 || !args.every(intArg) || args.some(v => Number(v) < 0 || Number(v) > 255))
        out.push({ severity: 'warning', message: `指令 ${full} 需要 3 个 0..255 的数字，如 #(${name},8,8,8)` });
    } else if (name === 'stc' || name === 'sts') {
      if (args.length !== 1 || !intArg(args[0]) || Number(args[0]) < 0)
        out.push({ severity: 'warning', message: `指令 ${full} 需要 1 个非负整数毫秒值` });
    } else if (name === 'stl') {
      if (args.length !== 1 || !['l', 'm', 'r'].includes(args[0]))
        out.push({ severity: 'warning', message: `指令 ${full} 的对齐只能是 l / m / r` });
    } else if (name === 'cls') {
      if (args.length !== 0 && !(args.length === 1 && args[0] === ''))
        out.push({ severity: 'warning', message: `指令 ${full} 不需要参数` });
    } else if (name === 'sgm') {
      if (!featureEnabled('minigames')) continue;
      const key = args[0] || '';
      const customOk = Boolean(key) && /^[^\s,]+$/.test(key) && args.slice(1).every(value => /^[A-Za-z0-9_]+$/.test(value));
      if (!customOk) out.push({ severity: 'warning', message: `指令 ${full} 参数不合法（应为 #(sgm,<小游戏id>,<参数…>)；参数只能包含字母、数字、下划线）` });
    } else if (name === 'doc') {
      if (args.length !== 1 || !['b', 'e'].includes(args[0]))
        out.push({ severity: 'warning', message: `指令 ${full} 需要 b 或 e（#(doc,b) / #(doc,e)）` });
    } else if (name === 'get') {
      if (!featureEnabled('items')) continue;
      if (args.length !== 1 || !args[0])
        out.push({ severity: 'warning', message: `指令 ${full} 需要一个道具编号，如 #(get,1)` });
      else if (!hasItemDefinition(args[0]))
        out.push({ severity: 'warning', message: `指令 ${full} 引用了 items.json 中不存在的道具编号` });
    } else if (name === 'msc') {
      if (!featureEnabled('music')) continue;
      if (args.length !== 1 || !intArg(args[0]) || Number(args[0]) < 0 || (Number(args[0]) !== 0 && !musicTrackExists(Number(args[0]))))
        out.push({ severity: 'warning', message: `指令 ${full} 的曲号应为 0（停止）或 music.json 中已定义的曲目编号` });
    } else if (name === 'ach') {
      if (!featureEnabled('achievements')) continue;
      if (args.length !== 1 || !args[0])
        out.push({ severity: 'warning', message: `指令 ${full} 需要一个成就编号，如 #(ach,first_ending)` });
      else if (!achievementExists(args[0]))
        out.push({ severity: 'warning', message: `指令 ${full} 引用了 achievements.json 中不存在的成就编号` });
    } else if (name === 'par') {
      if (args.length !== 1 || !isValidVarName(args[0]))
        out.push({ severity: 'warning', message: `指令 ${full} 需要一个变量名，如 #(par,变量名)（变量名只能包含字母、数字、下划线，且不能以数字开头）` });
    }
  }
  const withoutValid = raw.replace(/[#@]\([^)]*\)/g, '');
  if (/[#@]\([^)]*$/.test(withoutValid)) {
    out.push({ severity: 'error', message: '指令括号没有闭合（缺少右括号 ")"）' });
  }
  return out;
}

function issueMapSignature(map) {
  if (!map || !map.size) return '';
  let s = '';
  for (const [id, rec] of map) s += `${id}:${rec.errors}:${rec.warnings};`;
  return s;
}

function validateAll() {
  const issues = [];
  const prevIssueSig = issueMapSignature(state.nodeIssues);
  const nodes = state.data.nodes || {};
  const ids = Object.keys(nodes);
  const push = (severity, nodeId, section, message, extra = {}) => {
    issues.push({ severity, nodeId: nodeId || null, section: section || null, message, ...extra });
  };
  if (!ids.length) push('error', null, null, '剧情里没有任何节点。');
  if (typeof state.data.start_node !== 'string' || !state.data.start_node) {
    if (ids.length) push('warning', null, null, '没有设置 start_node，游戏会回退到第一个节点。');
  } else if (!nodes[state.data.start_node]) {
    push('error', state.data.start_node, 'basic', `start_node 指向不存在的节点「${state.data.start_node}」。`, { field: 'id' });
  }
  const analyze = analyzeVariables();
  const allVars = analyze.byName;
  const dynamicVars = getDynamicVarNames();

  const checkCondition = (cond, nodeId, where, section, extra = {}) => {
    if (!cond || !String(cond).trim()) return;
    const err = conditionSyntaxError(cond);
    if (err) push('error', nodeId, section, `${where} 条件语法错误：${err}（条件：${cond}）`, extra);
    if (featureEnabled('items')) {
      for (const itemId of conditionItemIds(cond)) {
        if (!hasItemDefinition(itemId)) push('error', nodeId, section, `${where} 引用了不存在的道具编号「${itemId}」。`, extra);
      }
    }
  };
  const checkTextArray = (arr, nodeId, where, section, locBase = {}) => {
    if (arr === undefined) return;
    if (!Array.isArray(arr)) {
      if (typeof arr === 'string' && arr === '') {
        push('warning', nodeId, section, `${where} 是空字符串而不是数组（游戏会忽略它）；在检查器里添加段落会自动改成数组。`, { ...locBase });
      } else {
        push('error', nodeId, section, `${where} 必须是数组（当前是 ${typeof arr}，游戏会忽略这段正文）。`, { ...locBase });
      }
      return;
    }
    arr.forEach((item, i) => {
      const loc = {
        ...locBase,
        arrayIndex: i,
        pairIndex: Math.floor(i / 2),
        field: i % 2 === 0 ? 'raw' : 'code',
      };
      if (typeof item !== 'string') {
        push('error', nodeId, section, `${where}[${i}]（切句后的第 ${i} 项）不是字符串，游戏读取时会崩。`, loc);
        return;
      }
      const compact = item.replace(/\s+/g, ' ').trim();
      const excerpt = compact.length > 60 ? `${compact.slice(0, 60)}…` : compact;
      const whereLabel = `${where}[${i}]（切句后的第 ${i} 项${excerpt ? `，原文「${excerpt}」` : ''}）`;
      const errs = directiveErrors(item);
      for (const e of errs) push(e.severity, nodeId, section, `${whereLabel}：${e.message}`, { ...loc, rawText: item });
    });
    if (arr.length % 2 === 1) {
      push('warning', nodeId, section, `${where} 数组长度是奇数（${arr.length}），最后一项会被游戏忽略。`, {
        ...locBase,
        pairIndex: Math.floor(arr.length / 2),
        field: 'raw',
      });
    }
  };
  const refExtra = (ref) => {
    if (!ref) return {};
    const out = {};
    if (ref.section) out.section = ref.section;
    if (ref.choiceIndex !== undefined && ref.choiceIndex !== null) out.choiceIndex = ref.choiceIndex;
    if (ref.rtIndex !== undefined && ref.rtIndex !== null) out.rtIndex = ref.rtIndex;
    if (ref.effectIndex !== undefined && ref.effectIndex !== null) out.effectIndex = ref.effectIndex;
    if (ref.field) out.field = ref.field;
    return out;
  };

  for (const [id, nodeRaw] of Object.entries(nodes)) {
    if (!nodeRaw || typeof nodeRaw !== 'object' || Array.isArray(nodeRaw)) {
      push('error', id, 'node', '节点数据不是对象，游戏读取时会崩。');
      continue;
    }
    const node = nodeRaw;
    for (const varName of collectParDirectiveVars(nodeTextSnippets(node))) {
      const pInfo = allVars.get(varName);
      if (pInfo && !pInfo.writes.length && !pInfo.builtin && !dynamicVars.has(varName)) {
        push('warning', id, 'text', `变量占位 #(par,${varName}) 引用的变量 ${varName} 没有被任何 effects 赋值。`, { field: 'raw' });
      }
    }
    if (node.hide_bar !== undefined && typeof node.hide_bar !== 'boolean') {
      push('warning', id, 'basic', 'hide_bar 必须是 true / false。', { field: 'hideBar' });
    }
    checkTextArray(node.text, id, 'text', 'text');
    if (node.random_texts !== undefined) {
      if (!Array.isArray(node.random_texts)) push('error', id, 'random', 'random_texts 必须是数组。');
      else {
        node.random_texts.forEach((rt, ri) => {
          if (!rt || typeof rt !== 'object') {
            push('error', id, 'random', `random_texts[${ri}] 不是对象。`, { rtIndex: ri });
            return;
          }
          checkTextArray(rt.text, id, `random_texts[${ri}].text`, 'random', { rtIndex: ri });
          checkCondition(rt.condition, id, `random_texts[${ri}]`, 'random', { rtIndex: ri, field: 'condition' });
          if (typeof rt.condition === 'string' && /\brandom_text\b/.test(rt.condition)) {
            push('warning', id, 'random', `random_texts[${ri}] 的条件用了 random_text，但随机正文是在抽选之前筛的（那时还没抽），写在这里永远不成立。`, { rtIndex: ri, field: 'condition' });
          }
          if (rt.weight !== undefined && (typeof rt.weight !== 'number' || !Number.isFinite(rt.weight) || rt.weight < 0)) {
            push('error', id, 'random', `random_texts[${ri}].weight 必须是非负数字（抽选权重，默认 1）。`, { rtIndex: ri, field: 'weight' });
          }
        });
      }
    }
    if (node.choices !== undefined) {
      if (!Array.isArray(node.choices)) {
        push('error', id, 'choices', 'choices 必须是数组。');
      } else {
        node.choices.forEach((c, ci) => {
          if (!c || typeof c !== 'object') {
            push('error', id, 'choices', `choices[${ci}] 不是对象。`, { choiceIndex: ci });
            return;
          }
          if (typeof c.text !== 'string') {
            push('error', id, 'choices', `choices[${ci}].text 缺失或不是字符串（游戏读取时会崩）。`, { choiceIndex: ci, field: 'text' });
          }
          if (typeof c.to_id !== 'string') {
            push('error', id, 'choices', `choices[${ci}].to_id 缺失或不是字符串（游戏读取时会崩）。`, { choiceIndex: ci, field: 'to_id' });
          } else if (c.to_id && !nodes[c.to_id]) {
            push('error', id, 'choices', `choices[${ci}] 的 to_id「${c.to_id}」指向不存在的节点。`, { choiceIndex: ci, field: 'to_id' });
          }
          checkCondition(c.condition, id, `choices[${ci}]`, 'choices', { choiceIndex: ci, field: 'condition' });
          if (c.condition !== undefined && typeof c.condition !== 'string') {
            push('error', id, 'choices', `choices[${ci}].condition 必须是字符串。`, { choiceIndex: ci, field: 'condition' });
          } else if (typeof c.condition === 'string' && /\brandom_text\b/.test(c.condition)) {
            const rtCount = Array.isArray(node.random_texts) ? node.random_texts.length : 0;
            if (!rtCount) {
              push('warning', id, 'choices', `choices[${ci}] 的条件用了 random_text，但这一节没有随机正文（条件永远不成立）。`, { choiceIndex: ci, field: 'condition' });
            } else {
              for (const m of c.condition.matchAll(/random_text\s*(?:==|!=|>=|<=|>|<)\s*(-?\d+)/g)) {
                const n = Number(m[1]);
                if (n < 1 || n > rtCount) {
                  push('warning', id, 'choices', `choices[${ci}] 的条件里 random_text 和 ${n} 比，但这一节只有 ${rtCount} 条随机正文（序号 1..${rtCount}）。`, { choiceIndex: ci, field: 'condition' });
                  break;
                }
              }
            }
          }
        });
      }
    }
    if (node.effects !== undefined) {
      if (!Array.isArray(node.effects)) push('error', id, 'effects', 'effects 必须是数组。');
      else {
        node.effects.forEach((eff, ei) => {
          if (!eff || typeof eff !== 'object') {
            push('error', id, 'effects', `effects[${ei}] 不是对象。`, { effectIndex: ei });
            return;
          }
          const op = eff.op;
          if (!['set', 'add', 'sub', 'toggle', 'get'].includes(op)) {
            push('error', id, 'effects', `effects[${ei}].op = ${JSON.stringify(op)} 不认识（支持：设置 / 增加 / 减少 / 取反 / 获得道具）。`, { effectIndex: ei, field: 'op' });
          }
          if (op === 'get') {
            if (typeof eff.key !== 'string' || !eff.key.trim()) {
              push('error', id, 'effects', `effects[${ei}] 获得道具没有选择道具编号。`, { effectIndex: ei, field: 'key' });
            } else if (featureEnabled('items') && !hasItemDefinition(eff.key)) {
              push('error', id, 'effects', `effects[${ei}] 引用了不存在的道具编号「${eff.key}」。`, { effectIndex: ei, field: 'key' });
            }
          } else if (typeof eff.key !== 'string' || !eff.key.trim()) {
            push('warning', id, 'effects', `effects[${ei}] 没有填写变量名 key，游戏里不会生效。`, { effectIndex: ei, field: 'key' });
          } else if (!isValidVarName(eff.key)) {
            push('error', id, 'effects', `effects[${ei}].key 变量名「${eff.key}」不合法：只能包含字母、数字、下划线，且不能以数字开头。`, { effectIndex: ei, field: 'key' });
          }
          checkCondition(eff.condition, id, `effects[${ei}]`, 'effects', { effectIndex: ei, field: 'condition' });
          if (eff.condition !== undefined && typeof eff.condition !== 'string') {
            push('error', id, 'effects', `effects[${ei}].condition 必须是字符串。`, { effectIndex: ei, field: 'condition' });
          }
          if (op === 'set' && !('value' in eff)) {
            push('error', id, 'effects', `effects[${ei}] 是设置操作但没有 value。`, { effectIndex: ei, field: 'value' });
          }
          if (op === 'set' && 'value' in eff && !['boolean', 'number', 'string'].includes(typeof eff.value)) {
            push('error', id, 'effects', `effects[${ei}].value 类型不支持（只能是 bool / number / string）。`, { effectIndex: ei, field: 'value' });
          }
          if (op === 'add' && !['number', 'string'].includes(typeof eff.value)) {
            push('warning', id, 'effects', `effects[${ei}] 增加操作的 value 不是数字或字符串，游戏里会忽略。`, { effectIndex: ei, field: 'value' });
          }
          if (op === 'sub' && typeof eff.value !== 'number') {
            push('warning', id, 'effects', `effects[${ei}] 减少操作的 value 必须是数字。`, { effectIndex: ei, field: 'value' });
          }
          if ((op === 'set' || op === 'add' || op === 'sub') && eff.value === undefined) {
            push('warning', id, 'effects', `effects[${ei}] 缺少 value。`, { effectIndex: ei, field: 'value' });
          }
        });
      }
    }
    // 变量只在条件里读、从未赋值
  }
  // 未赋值变量（按变量聚合，提示一次）
  for (const v of allVars.values()) {
    if (v.reads.length && !v.writes.length && !v.builtin && !dynamicVars.has(v.name)) {
      const first = v.reads[0];
      push('warning', first.nodeId, first.section || 'basic', `变量 ${v.name} 只在条件/变量占位中被读取，从未被任何 effects 赋值，运行期会取默认值 / 条件不成立。`, refExtra(first));
    }
    if (v.types.size > 1 && !v.builtin) {
      const first = (v.writes[0] || v.reads[0]);
      push('warning', first ? first.nodeId : null, first ? (first.section || 'effects') : 'effects', `变量 ${v.name} 在不同位置被写成 ${[...v.types].join(' / ')}，类型不一致。`, refExtra(first));
    }
  }
  // 不可达
  if (ids.length) {
    updateReachability();
    if (state.reachable && state.reachable.size < ids.length) {
      for (const id of ids) {
        if (!state.reachable.has(id)) {
          push('warning', id, 'node', `节点不可达：从 start_node「${state.data.start_node}」出发走不到这里。`);
        }
      }
    }
  }
  const suppress = (predicate) => {
    if (typeof predicate !== 'function') return 0;
    let removed = 0;
    for (let i = issues.length - 1; i >= 0; i -= 1) {
      if (predicate(issues[i])) {
        issues.splice(i, 1);
        removed += 1;
      }
    }
    return removed;
  };
  if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.emitSync === 'function') {
    window.PlotKernel.emitSync('editor/collect-issues', { issues, push, suppress, remove: suppress });
  }
  const order = { error: 0, warning: 1, info: 2 };
  const locNum = (v) => (typeof v === 'number' ? v : 9999);
  issues.sort((a, b) => (order[a.severity] - order[b.severity])
    || String(a.nodeId || '').localeCompare(String(b.nodeId || ''))
    || locNum(a.pairIndex) - locNum(b.pairIndex)
    || locNum(a.rtIndex) - locNum(b.rtIndex)
    || locNum(a.choiceIndex) - locNum(b.choiceIndex)
    || locNum(a.effectIndex) - locNum(b.effectIndex));
  state.issues = issues;
  state.nodeIssues = new Map();
  for (const it of issues) {
    if (!it.nodeId) continue;
    let rec = state.nodeIssues.get(it.nodeId);
    if (!rec) { rec = { errors: 0, warnings: 0 }; state.nodeIssues.set(it.nodeId, rec); }
    if (it.severity === 'error') rec.errors += 1;
    else if (it.severity === 'warning') rec.warnings += 1;
  }
  if (state.activeIssue) {
    const key = issueKey(state.activeIssue);
    const same = issues.find(it => issueKey(it) === key);
    state.activeIssue = same || null;
  }
  updateChrome();
  if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.emitSync === 'function') {
    window.PlotKernel.emitSync('editor/validated', { issues });
  }
  if (state.loaded && issueMapSignature(state.nodeIssues) !== prevIssueSig) scheduleTreeRender();
  return issues;
}

const validateDebounced = () => {
  clearTimeout(state.validateTimer);
  state.validateTimer = setTimeout(() => {
    validateAll();
    if (panelShown('issues')) renderIssues();
    if (panelShown('variables')) renderVarsSide();
  }, 260);
};

function scheduleValidate() {
  validateDebounced();
}

function validateNow() {
  validateAll();
  if (panelShown('issues')) renderIssues();
  if (panelShown('variables')) refreshVarsView();
}

function issueKey(it) {
  if (!it) return '';
  return [
    it.severity, it.nodeId || '', it.section || '', it.message || '',
    it.pairIndex ?? '', it.rtIndex ?? '', it.choiceIndex ?? '', it.effectIndex ?? '', it.field || '',
  ].join('|');
}

function filteredIssues() {
  const f = state.issueFilter || 'all';
  if (f === 'error') return state.issues.filter(i => i.severity === 'error');
  if (f === 'warning') return state.issues.filter(i => i.severity === 'warning');
  return state.issues;
}

function issueLocation(issue) {
  const parts = [];
  if (issue.nodeId) parts.push(`节点：${issue.nodeId}`);
  const sec = issue.section === 'node' ? 'basic' : issue.section;
  if (sec) parts.push(`位置：${sec}`);
  if (issue.pairIndex !== undefined && issue.pairIndex !== null) parts.push(`段落 ${issue.pairIndex + 1}`);
  if (issue.rtIndex !== undefined && issue.rtIndex !== null) parts.push(`随机正文 ${issue.rtIndex + 1}`);
  if (issue.choiceIndex !== undefined && issue.choiceIndex !== null) parts.push(`选项 ${choiceLabel(issue.choiceIndex)}`);
  if (issue.effectIndex !== undefined && issue.effectIndex !== null) parts.push(`效果 ${issue.effectIndex + 1}`);
  if (issue.field) parts.push(`字段：${issue.field}`);
  return parts.join(' · ');
}

function issueFieldSelector(field) {
  switch (field) {
    case 'raw': return '.rich-editor, .raw-input';
    case 'code': return '.code-input';
    case 'condition': return '.condition-editor';
    case 'text': return '.choice-text';
    case 'to_id': return '.choice-target';
    case 'op': return '.e-op';
    case 'key': return '.e-key';
    case 'value': return '.e-val';
    default: return null;
  }
}

function flashElement(node, cls, ms) {
  if (!node) return;
  node.classList.remove(cls);
  // 重新触发动画
  void node.offsetWidth;
  node.classList.add(cls);
  setTimeout(() => node.classList.remove(cls), ms);
}

function jumpToIssue(issue) {
  if (!issue) return;
  state.activeIssue = issue;
  if (!issue.nodeId || !getNode(issue.nodeId)) {
    if (state.activePanel !== 'issues') switchTab('issues');
    renderIssues();
    toast(issue.message);
    return;
  }
  const id = issue.nodeId;
  const section = issue.section === 'node' ? 'basic' : (issue.section || 'basic');
  if (state.activePanel !== 'tree') switchTab('tree');
  if (issue.rtIndex !== undefined && issue.rtIndex !== null) {
    state.randomOpen.add(`${id}:rand:${issue.rtIndex}`);
  }
  if (section === 'text' && state.textView === 'paragraph') {
    setTextViewSilent('sentence');
  }
  if (section === 'random' && issue.pairIndex !== undefined && issue.pairIndex !== null && state.randomTextView === 'paragraph') {
    setRandomTextViewSilent('sentence');
  }
  if (section === 'text' && issue.pairIndex !== undefined && issue.pairIndex !== null) {
    state.segmentEdit = { nodeId: id, kind: 'text', rtIndex: null, pairIndex: issue.pairIndex };
  }
  if (section === 'random' && issue.rtIndex !== undefined && issue.rtIndex !== null && issue.pairIndex !== undefined && issue.pairIndex !== null) {
    state.segmentEdit = { nodeId: id, kind: 'random', rtIndex: issue.rtIndex, pairIndex: issue.pairIndex };
  }
  selectNode(id);
  if (focusInspectorSection(section)) rerenderInspector();
  centerOnNode(id);
  renderIssues();
  requestAnimationFrame(() => {
    let target = null;
    if (section === 'text' && issue.pairIndex !== undefined && issue.pairIndex !== null) {
      target = document.getElementById(`text-pair-${issue.pairIndex}`);
    } else if (section === 'random') {
      if (issue.rtIndex !== undefined && issue.rtIndex !== null && issue.pairIndex !== undefined && issue.pairIndex !== null) {
        target = document.getElementById(`rand-${issue.rtIndex}-pair-${issue.pairIndex}`);
      } else if (issue.rtIndex !== undefined && issue.rtIndex !== null) {
        target = document.getElementById(`random-row-${issue.rtIndex}`);
      }
    } else if (section === 'choices' && issue.choiceIndex !== undefined && issue.choiceIndex !== null) {
      target = document.getElementById(`choice-row-${issue.choiceIndex}`);
    } else if (section === 'effects' && issue.effectIndex !== undefined && issue.effectIndex !== null) {
      target = document.getElementById(`effect-row-${issue.effectIndex}`);
    }
    let fieldEl = null;
    if (issue.field) {
      const sel = issueFieldSelector(issue.field);
      if (sel && target) fieldEl = target.matches(sel) ? target : target.querySelector(sel);
      if (!fieldEl) {
        if (issue.field === 'hideBar') fieldEl = document.getElementById('hide-bar-check');
        else if (issue.field === 'id') fieldEl = document.getElementById('node-id-input');
        else if (sel) fieldEl = document.querySelector(`#inspector ${sel.split(',')[0].trim()}`);
      }
    }
    if (!target) target = fieldEl ? (fieldEl.closest('.field') || fieldEl.closest('.token-seg, .choice-row, .effect-row, .random-row') || fieldEl) : null;
    if (!target && section) target = document.getElementById(`sec-${section}`);
    if (target) {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' });
      flashElement(target, 'flash-row', 1400);
    }
    if (fieldEl) {
      flashElement(fieldEl, 'flash-field', 1600);
      try {
        fieldEl.focus({ preventScroll: true });
        if (typeof fieldEl.select === 'function' && fieldEl.tagName === 'INPUT') fieldEl.select();
      } catch (e) {}
    }
  });
}

function stepIssue(dir) {
  validateAll();
  if (state.activePanel !== 'issues') {
    switchTab('issues');
  } else {
    renderIssues();
  }
  const list = filteredIssues();
  if (!list.length) {
    toast(state.issueFilter === 'all' ? '✓ 没有发现任何问题' : '当前筛选下没有问题');
    return;
  }
  let idx = state.activeIssue ? list.findIndex(it => issueKey(it) === issueKey(state.activeIssue)) : -1;
  if (idx < 0) idx = dir > 0 ? 0 : list.length - 1;
  else idx = (idx + dir + list.length) % list.length;
  jumpToIssue(list[idx]);
}

function renderIssues() {
  const list = $('#issuesList');
  if (!list) return;
  list.textContent = '';
  const issues = state.issues;
  const errors = issues.filter(i => i.severity === 'error').length;
  const warnings = issues.filter(i => i.severity === 'warning').length;
  const shown = filteredIssues();
  const filterLabel = state.issueFilter === 'error' ? '仅错误' : state.issueFilter === 'warning' ? '仅警告' : '';
  $('#issueSummary').textContent = `共 ${issues.length} 个问题：错误 ${errors} · 警告 ${warnings}`
    + (filterLabel ? `（当前筛选：${filterLabel}，${shown.length} 条）` : '');
  for (const btn of $$('#issueFilter .seg-btn')) {
    btn.classList.toggle('active', btn.dataset.filter === (state.issueFilter || 'all'));
  }
  if (!issues.length) {
    list.append(el('div', { class: 'issue-empty' }, '✓ 没有发现语法 / 连线 / 指令 / 变量问题。'));
    return;
  }
  if (!shown.length) {
    list.append(el('div', { class: 'issue-filter-empty' }, `当前筛选（${filterLabel || '全部'}）下没有问题。切换到「全部」可查看其余问题。`));
    return;
  }
  const activeKey = state.activeIssue ? issueKey(state.activeIssue) : null;
  for (const issue of shown) {
    const isActive = activeKey && issueKey(issue) === activeKey;
    const row = el('div', { class: `issue-item ${issue.severity}${isActive ? ' active' : ''}` });
    const sev = el('span', { class: 'sev' }, issue.severity === 'error' ? '错误' : issue.severity === 'warning' ? '警告' : '提示');
    const where = issueLocation(issue);
    const main = el('div', { class: 'issue-main' },
      el('div', { class: 'issue-msg' }, issue.message),
      el('div', { class: 'issue-where' },
        where ? el('span', { class: 'issue-loc' }, where) : null,
        el('span', { class: 'issue-jump', title: '定位到对应节点 / 段落 / 字段' }, '跳转 ↗'),
      ),
    );
    row.append(sev, main);
    row.addEventListener('click', () => jumpToIssue(issue));
    list.append(row);
  }
}

function openHelpModal() {
  const card = (title, rows) => el('div', { class: 'help-card' },
    el('h4', {}, title),
    ...rows.map(([k, v]) => el('div', { class: 'help-row' },
      k ? el('kbd', {}, k) : null,
      el('span', {}, v),
    )),
  );
  const body = el('div', { class: 'help-grid' },
    card('快捷键', [
      ['Ctrl + S', '保存 plot.json'],
      ['Ctrl + Z / Ctrl + Y', '撤回 / 回退：涵盖正文、选项、效果、变量、道具、曲库与未应用的整段草稿（Shift + Ctrl + Z 也可回退）'],
      ['Ctrl + K', '查找节点 / 文本，并支持查找替换'],
      ['Ctrl + D', '复制选中的节点（多选时整体复制）'],
      ['Ctrl + C / X / V', '复制 / 剪切 / 粘贴选中的节点（多选时整体复制，内部连线保留；也可在画布右键菜单操作）'],
      ['Ctrl + A', '选中当前可见的全部节点'],
      ['Shift / Ctrl + 点击', '加选或减选节点'],
      ['左键拖拽空白处', '框选一组节点（按住 Ctrl / Shift 可追加框选）'],
      ['Delete', '删除选中的节点（多选时整体删除）'],
      ['右键画布', '空白处右键取消选择；节点右键时若未选中则仅选它，已选中则保留当前选择；菜单含复制 / 剪切 / 粘贴 / 复制节点 / 删除 / 标记 TO-DO / 设为起点 / 折叠分支 / 定位居中 / 适应视图 / 整理 / 清除位置 / 展开折叠 / 搜索 / 筛选（不适用于当前选择的项变灰）'],
      ['Tab', '在标签栏中的面板之间切换（默认：剧情树 / 道具 / 音乐 / 成就 / 变量 / 问题 / TO-DO）'],
      ['F8 / Shift + F8', '跳转到下一处 / 上一处问题'],
      ['F1', '打开本帮助'],
      ['Esc', '取消连线 / 关闭菜单或弹窗'],
      ['空格 + 拖拽', '平移画布（右键 / 中键拖拽同效）'],
      ['方向键', '移动选中的节点'],
      ['滚轮 / Shift + 滚轮 / Ctrl + 滚轮', '上下滚动 / 左右滚动 / 缩放剧情树画布（缩放以光标为锚点；也可用缩放按钮）'],
      ['Ctrl + 滚轮 / Ctrl + + - / Ctrl + 0', '缩放当前标签页（每个标签页独立记忆，Ctrl + 0 重置为 100%）'],
      ['拖动标签页 / 标题栏', '标签页左右拖动可重排；拖出标签栏或拖动面板标题栏，可按居中停靠指引停靠到左 / 右 / 底部、放回标签栏或浮动'],
      ['左上角工具栏', '撤回 / 回退 / 保存 · 预览 · 导入 / 导出 · 重新加载 / 主题 / 帮助'],
    ]),
    card('文本与指令', [
      ['text', '成对数组：[正文, code, 正文, code, …]'],
      ['\'', '用单引号分隔分词块，code 与正文块一一对应'],
      ['#(fcl,0) / #(bcl,0)', '文字前景 / 背景色，0–15'],
      ['#(stc,x) / #(sts,x)', '逐字速度 / 句停顿（毫秒）'],
      ['#(stl,x)', '固定该行对齐方式（l / m / r）'],
      ['#(cls)', '清屏，准备下一页'],
      ['#(sgm,id)', '进入玩家自定义的小游戏（id 见顶栏「小游戏」）'],
      ['#(doc,…)', '弹出文档'],
      ['#(get,id)', '获得道具'],
      ['#(msc,N)', '切换背景音乐（0 = 停止）'],
      ['#(ach,id)', '解锁成就（id 见「成就」标签页；重演 / 回想重放不会重复解锁）'],
      ['图形指令', '正文里的 #(…) / @(…) 自动显示为紧凑图形令牌；点击令牌可在原地切换类型并编辑参数（✓ / Enter / Esc / 点击别处完成），工具栏 ＋ 或正文里手动输入半角 #（包括中文输入法）都会打开函数选择窗口（变量占位也在列表里，就是 #(par,变量名)），指令后缺少空格会显示警告；手动输入或粘贴完整指令会自动转换，光标紧邻令牌时按 Backspace / Delete 删除。函数编辑时按 Backspace 会放弃并恢复原文；条件文字表达式在图形编辑上方并双向同步，图形编辑采用 Scratch 式拼接，支持分组 / 拆组；剧情 effects 与消耗品效果均使用 Scratch 风格积木编辑，无值操作不显示值控件。'],
      ['变量占位', '正文里写 #(par,变量名)（也可以点 ＋ 选「变量占位」或按 # 插入），显示时整块换成这个变量的当前值；正文里显示成「变量占位 · 变量名」的图形令牌，点击令牌可换变量或删除；变量名只能包含字母、数字、下划线，且不能以数字开头。'],
    ]),
    card('整段输入 / 自动分行', [
      ['整段输入…', '粘贴一段文字，自动切句 / 拆行，实时预览后写入 text'],
      ['单句视图', '逐段显示分词 / 拼音逐块配对预览：单击预览块改拼音，点 ✎ 展开原文与拼音编辑'],
      ['整段视图', '把当前 text 拼成可读段落编辑，点「应用并自动分行」写回'],
      ['过长再分', '超过指定字数时优先在逗号 / 顿号 / 分号处再拆行'],
    ]),
    card('校验与跳转', [
      ['问题页', '按错误 / 警告筛选，点击任意条目直接定位到节点、段落和字段'],
      ['节点徽标', '卡片右上角显示该节点的错误 / 警告数量'],
      ['自动校验', '编辑后约 0.3 秒自动校验，也可点顶栏「校验」立即刷新'],
      ['画布工具栏', '＋ 新增节点 / 适应 / 缩放 −%＋ / 筛选 / 自动布局 / 小地图；其余操作（复制、剪切、粘贴、复制节点、删除、标记 TO-DO、设为起点、折叠分支、定位居中、适应视图、整理、清除位置、展开折叠、搜索、筛选）都在画布右键菜单'],
      ['折叠节点', '节点标题栏右侧箭头可折叠分支：无法从其他可见节点到达的子节点会一并隐藏；右键菜单「展开折叠」可全部恢复'],
      ['筛选', '工具栏「筛选」或右键菜单「筛选」可按文本、节点类型（含 TO-DO）或问题级别只显示匹配的节点，其余节点隐藏'],
      ['TO-DO', '画布右键节点「标记 TO-DO」可给节点打标签；专业模式检查器里可写 TO-DO 备注；「TO-DO」标签页列出全部条目，可跳转、改备注或清除'],
      ['双击画布', '在鼠标位置新增节点；拖节点右侧圆点可连线'],
    ]),
    card('面板与层级', [
      ['检查器目录', '选中分区会自动展开该分区并收起其他分区；滚动时目录自动高亮'],
      ['折叠标志', '目录 / 分区 / 随机正文统一使用直角 > 形折叠标志，展开时旋转 90°'],
      ['标签拖拽', '拖动标签页可单独拖出成浮动窗口或停靠到左 / 右 / 底部；拖出后不在当前标签栏显示，可从「视图」菜单随时切换回来'],
      ['区域标签页', '同一侧（左 / 右 / 底部）停靠两个以上面板时自动合并为标签页，可点击标签切换、拖动标签重排或拖到其他区域 / 浮动；只有单个面板时保留标题栏'],
      ['标题栏拖拽', '拖动面板标题栏可停靠到左 / 右 / 底 / 中间区域或浮动；靠近边缘出现吸附区，双击恢复默认'],
      ['视图菜单', '标签栏右侧「视图」菜单列出全部面板及所在位置，可切换面板或用 ⇤ 一键放回标签栏'],
      ['浮动窗口', '拖出为浮动窗口后可拖动标题栏移动，拖拽四周 / 四角（含右下角）调整大小，点击自动置前'],
      ['分屏器', '拖动面板之间的分屏条调整宽度 / 高度，双击恢复默认'],
      ['面板按钮', '标题栏右侧按钮可一键浮动 / 放回标签栏 / 停靠回默认'],
    ]),
    card('游玩与游玩数据', [
      ['顶栏 ▶ 按钮', '直接游玩当前脚本：从起点节点开始，按条件 / 效果 / 随机正文 / 选项运行，右侧实时显示变量、道具、成就、音乐与路径'],
      ['继续 / 选择', '点击选项或按数字键 1–9 选择；空格 / 回车继续自动跳转；Esc 退出游玩'],
      ['道具与文档', '右侧「道具」可查看文档、使用消耗品；使用消耗品会执行其 effects 并扣减数量'],
      ['结局与导出', '走到结局或中断后会显示结局卡片，可点「导出游玩数据」下载 JSON；顶栏「导出游玩数据」随时可导出当前记录'],
      ['网页游玩说明', '#(sgm,id) 会打开玩家自定义的 HTML 小游戏页面；文档显示等指令会记录在游玩数据中并给出提示；音乐指令只记录当前曲目，不播放音频'],
    ]),
    card('发布作品', [
      ['顶栏「发布」', '把当前脚本打包成独立网页作品：填写标题 / 作者 / 简介，查看统计与校验结果；有错误时禁止发布'],
      ['发布方式', '「预览」在新标签页打开；「下载 HTML」生成单文件离线可玩页面；「下载 ZIP」或「选择文件夹导出」生成含 index.html、脚本 JSON、release.json 与 README.txt 的发布文件夹'],
      ['发布内容', '剧情、道具、音乐、成就与内嵌小游戏全部打包，功能插件开关按发布时的状态固定；发布版不依赖编辑器或服务器'],
    ]),
    card('AI 助手（Agent）', [
      ['打开方式', '右侧「AI 助手」标签页（与检查器同区，可拖动停靠 / 浮动）'],
      ['配置接口', '点击面板内「设置」选择协议（OpenAI 兼容 Chat Completions / OpenAI Responses API / Anthropic Messages API）并填写 Base URL、API Key 与模型；提供 DeepSeek / OpenAI / OpenAI Responses / Kimi / 通义千问 / Claude / 本地 Ollama 预设'],
      ['使用', '用自然语言描述想写的剧情并发送（Enter 发送，Shift+Enter 换行）；没有打开脚本时会自动新建「AI 剧本 N」；「清空」按钮重置对话与上下文'],
      ['流式与 Markdown', '回复流式输出并逐行淡入，支持标题 / 列表 / 代码块 / 引用 / 表格 / 粗体 / 行内代码 / 链接；思考过程可折叠展开，工具卡片可点击展开参数、结果与校验'],
      ['上下文', '输入框上方显示上下文用量估算（tokens / 百分比），接近上限变色；上限可在「设置」中调整（2k–256k），超出预算时自动裁剪最早的消息'],
      ['实时编辑与校验', 'Agent 通过工具创建 / 修改 / 删除节点、设置起点、创建道具 / 成就 / 曲目；每次修改后自动运行校验并把错误反馈给 Agent 继续修复，工具卡片可展开查看校验结果并定位节点'],
      ['撤回与停止', '每次工具修改都会记入撤销历史（Ctrl+Z 逐步撤回）；请求进行中可点「停止」中断；失败请求（429 / 5xx / 网络错误）会自动重试'],
      ['隐私', '接口配置只保存在本机浏览器 localStorage；请求由浏览器直接发往你填写的接口地址，需要接口允许跨域（CORS）'],
    ]),
    card('插件系统', [
      ['架构', '内核只负责插件加载 / 卸载 / 依赖 / 服务容器 / 事件总线；存储、界面、工具、提示词、命令、编辑器 API、MCP、内置编辑工具与插件管理器本身都是内置插件'],
      ['插件管理', '顶栏「插件」按钮打开管理面板：查看内置 / 用户插件、启用 / 禁用、重载、编辑 / 删除；用户插件保存到 data/plugins/（本地服务）或浏览器 localStorage（在线版）'],
      ['Agent 自写插件', '内置 Agent 可通过 list_plugins / get_plugin / get_plugin_api / create_plugin / update_plugin / delete_plugin / enable_plugin / reload_plugins 工具读取 API 文档并创建、修改插件；创建 / 更新的插件默认禁用，需用户在插件管理面板审查后手动启用'],
      ['插件能做什么', '注册 Agent 工具、追加系统提示词、注册命令与面板、监听事件、读写插件存储、调用编辑器 / MCP / Agent 服务；禁用或删除时自动回滚全部注册'],
      ['API 文档', '点击插件管理里的「API 文档」，或阅读 static/plugin-api.md（含完整 ctx 接口、服务、事件、示例插件与权限说明）'],
    ]),
  );
  openModal({
    title: '帮助 · 快捷键与格式说明',
    body,
    wide: true,
    buttons: [el('button', { class: 'btn primary', on: { click: closeModal } }, '知道了')],
  });
}

/* --------------------------------------------------------- pinyin helpers */

async function fetchJSON(url, options = {}) {
  if (url === '/api/pinyin' && state.staticMode) {
    const body = options.body && typeof options.body === 'string' ? JSON.parse(options.body) : (options.body || {});
    return await staticPinyinRequest(body);
  }
  const isPinyin = url === '/api/pinyin';
  let endActivity = null;
  let prevStatus = '';
  if (isPinyin) {
    prevStatus = $('#statusText') ? $('#statusText').textContent : '';
    endActivity = beginActivity('正在生成分词 / 拼音…');
  }
  try {
    const init = { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } };
    if (options.body && typeof options.body !== 'string') init.body = JSON.stringify(options.body);
    const res = await fetch(url, init);
    let data;
    try { data = await res.json(); } catch (e) { throw new Error(`服务器响应异常（HTTP ${res.status}）`); }
    if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  } finally {
    if (endActivity) {
      endActivity();
      if (!statusActivityCount && prevStatus) setStatus(prevStatus);
    }
  }
}

let activeTokenChipEdit = null;

function buildTokenChips(raw, code, paramName = '') {
  const parts = rawParts(raw);
  const codeTokens = codeTokenList(code);
  const chips = el('div', { class: 'token-chips' });
  let ti = 0;
  let parOrdinal = 0;
  for (const part of parts) {
    if (part.type === 'dir') {
      const chip = el('div', { class: 'token-pair dir', title: '指令' });
      chip.append(el('span', { class: 'tp-char' }, part.raw.trim()), el('span', { class: 'tp-py' }, 'dir'));
      chips.append(chip);
      continue;
    }
    for (const rawT of textTokensInPart(part.raw)) {
      const py = codeTokens[ti] !== undefined ? codeTokens[ti] : '';
      const parVar = parDirectiveVarName(rawT);
      if (parVar !== null || hasParameterTokenText(rawT)) {
        const name = parVar !== null ? parVar : String(paramName || '').trim();
        const chip = el('div', {
          class: `token-pair dir param-preview-chip${name ? '' : ' is-unset'}`,
          title: parVar !== null
            ? (name ? `变量占位 #(par,${name})（点击选择变量）` : '变量占位 #(par,)（未选择变量，点击选择）')
            : (name ? `变量占位：${name}（点击选择变量）` : '变量占位（未选择变量，点击选择）'),
          dataset: {
            tokenIndex: String(ti),
            paramDirective: parVar !== null ? '1' : '0',
            paramOrdinal: parVar !== null ? String(parOrdinal++) : '',
            paramName: name,
          },
        });
        chip.append(el('span', { class: 'tp-char' }, name ? `变量占位 · ${name}` : '变量占位'), el('span', { class: 'tp-py' }, py || '∅'));
        chips.append(chip);
        ti++;
        continue;
      }
      const chip = el('div', { class: 'token-pair' + (py === '' ? ' empty-py' : ''), title: rawT ? `正文块 ${ti + 1}（点击修改拼音）` : '空块（点击修改拼音）', dataset: { tokenIndex: String(ti) } });
      chip.append(el('span', { class: 'tp-char' }, rawT || '∅'), el('span', { class: 'tp-py' }, py || '∅'));
      chips.append(chip);
      ti++;
    }
  }
  if (codeTokens.length > ti) {
    for (let k = ti; k < codeTokens.length; k++) {
      const chip = el('div', { class: 'token-pair empty-py', title: `多出来的拼音块 ${k + 1}（点击修改拼音）`, style: { borderColor: 'var(--vs-warning)', background: 'var(--vs-warning-bg)' }, dataset: { tokenIndex: String(k) } });
      chip.append(el('span', { class: 'tp-char' }, '—'), el('span', { class: 'tp-py', style: { color: 'var(--vs-warning)' } }, codeTokens[k] || '∅'));
      chips.append(chip);
    }
  }
  return chips;
}

function renderTokenSegmentCard(seg, isEditing, opts = {}) {
  const card = el('div', { class: 'token-seg' + (isEditing ? ' editing' : '') });
  if (opts.cardId) card.id = opts.cardId;
  const getRaw = () => String(seg.arr[seg.rawIndex] ?? '');
  const getCode = () => String(seg.arr[seg.codeIndex] ?? '');
  const notifyChange = () => {
    if (typeof opts.onChange === 'function') opts.onChange();
    else { markDirty(); scheduleTreeRender(); scheduleValidate(); }
    syncInspectorIfSelected(seg.nodeId);
  };

  const header = el('div', { class: 'token-seg-head' });
  if (opts.numberLabel !== undefined && opts.numberLabel !== null) {
    header.append(el('span', { class: 'idx-badge s-idx' }, String(opts.numberLabel)));
  }
  if (opts.kindText) header.append(el('span', { class: 's-kind' }, opts.kindText));
  if (opts.headerTitle) header.append(el('span', { class: 'token-seg-title' }, opts.headerTitle));
  header.append(el('span', { class: 'spacer' }));
  for (const action of (opts.actions || [])) header.append(action);
  const previewBox = el('div', { class: 'token-seg-preview' });
  const editBtn = el('button', {
    class: 'token-edit-icon' + (isEditing ? ' active' : ''),
    type: 'button',
    title: isEditing ? '收起编辑' : '编辑这一段的原文与拼音',
    'aria-label': isEditing ? '收起编辑' : '编辑这一段的原文与拼音',
    'aria-expanded': isEditing ? 'true' : 'false',
  }, '✎');
  editBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (opts.onToggleEdit) opts.onToggleEdit();
  });
  card.append(header, el('div', { class: 'token-seg-preview-row' }, previewBox, editBtn));

  const stats = el('div', { class: 'token-stats token-seg-stats' });
  card.append(stats);

  const updateStatsDOM = () => {
    const r = getRaw(), c = getCode();
    const st = tokenStats(r, c);
    stats.textContent = '';
    stats.append(
      el('span', null, `正文块 ${st.rawCount}`),
      el('span', null, `拼音块 ${st.codeCount}`),
      el('span', null, `指令 ${(r.match(/[#@]\([^)]*\)/g) || []).length}`),
      st.rawCount === 0 ? el('span', null, '（这行没有正文）')
        : (st.mismatch ? el('span', { class: 'token-mismatch', style: { margin: '0' } }, '⚠ 正文块与拼音块数量不一致，游戏会按顺序配对并给缺少的补空格') : el('span', { style: { color: 'var(--vs-success)' } }, '✓ 块数对齐')),
    );
  };

  let rawArea = null;
  let codeArea = null;

  const startChipEdit = (chip, idx) => {
    if (activeTokenChipEdit) {
      if (activeTokenChipEdit.chip === chip) {
        activeTokenChipEdit.input.focus();
        return;
      }
      activeTokenChipEdit.finish(true);
    }
    const pyHost = chip.querySelector('.tp-py');
    if (!pyHost || pyHost.querySelector('input')) return;
    const originalCode = getCode();
    const originalPy = codeTokenList(originalCode)[idx] ?? '';
    const input = el('input', {
      class: 'token-py-input',
      type: 'text',
      value: originalPy,
      placeholder: '拼音',
      spellcheck: 'false',
      'aria-label': `第 ${idx + 1} 块拼音`,
    });
    pyHost.textContent = '';
    pyHost.append(input);
    chip.classList.add('editing-py');
    input.focus();
    input.select();
    let done = false;
    let changed = false;
    const writeValue = (value) => {
      const rawNow = flattenRawTokens(getRaw());
      const toks = codeTokenList(getCode());
      while (toks.length < Math.max(rawNow.length, idx + 1)) toks.push('');
      toks[idx] = value;
      let newCode = toks.join("'");
      if (rawNow.length === 0 && toks.length === 1 && toks[0] === '') newCode = '';
      seg.arr[seg.codeIndex] = newCode;
      if (codeArea) codeArea.value = newCode;
      updateStatsDOM();
    };
    const finish = (commit) => {
      if (done) return;
      done = true;
      if (activeTokenChipEdit && activeTokenChipEdit.chip === chip) activeTokenChipEdit = null;
      chip.classList.remove('editing-py');
      if (!commit) {
        seg.arr[seg.codeIndex] = originalCode;
        if (codeArea) codeArea.value = originalCode;
        updateStatsDOM();
      } else if (changed) {
        notifyChange();
      }
      const finalPy = codeTokenList(getCode())[idx] ?? '';
      pyHost.textContent = finalPy || '∅';
      chip.classList.toggle('empty-py', finalPy === '');
    };
    input.addEventListener('input', () => {
      changed = input.value !== originalPy;
      writeValue(input.value);
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));
    activeTokenChipEdit = { chip, input, finish };
  };

  const renderPreviewDOM = () => {
    if (activeTokenChipEdit && previewBox.contains(activeTokenChipEdit.chip)) {
      activeTokenChipEdit.finish(true);
    }
    updateStatsDOM();
    const r = getRaw();
    const st = tokenStats(r, getCode());
    previewBox.textContent = '';
    const chips = buildTokenChips(r, getCode(), getNode(seg.nodeId)?.parameter || '');
    if (!chips.childNodes.length) {
      previewBox.append(el('div', { class: 'empty-list' }, '这一行没有正文块（可能只有指令或为空行）。'));
    } else {
      chips.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        if (e.target.closest('input')) return;
        const chip = e.target.closest('.token-pair');
        if (!chip) return;
        if (chip.classList.contains('param-preview-chip')) {
          e.preventDefault();
          openParamPicker(chip, rawArea, seg.nodeId);
          return;
        }
        if (chip.classList.contains('dir')) return;
        const idx = Number(chip.dataset.tokenIndex);
        if (!Number.isInteger(idx)) return;
        e.preventDefault();
        startChipEdit(chip, idx);
      });
      previewBox.append(
        el('div', { class: 'muted small token-preview-label' }, `逐块配对预览（共 ${st.rawCount} 个正文块）`),
        chips,
      );
    }
  };

  if (isEditing) {
    const editor = el('div', { class: 'token-seg-editor' });

    const toolbar = el('div', { class: 'row gap wrap', style: { marginBottom: '10px' } });
    const btnReflow = el('button', { class: 'btn primary small', type: 'button' }, '重新分词 + 拼音');
    const btnCode = el('button', { class: 'btn small', type: 'button' }, '按原分词生成拼音');
    const btnClose = el('button', { class: 'btn small', type: 'button' }, '收起');
    btnClose.addEventListener('click', () => { if (opts.onToggleEdit) opts.onToggleEdit(); });
    const applyPinyin = async (mode, okText) => {
      try {
        const res = await fetchJSON('/api/pinyin', { method: 'POST', body: { mode, raw: getRaw() } });
        seg.arr[seg.rawIndex] = res.raw;
        seg.arr[seg.codeIndex] = res.code;
        if (rawArea) {
          rawArea.value = res.raw;
          rawArea._richEditor?.refresh();
        }
        if (codeArea) codeArea.value = res.code;
        renderPreviewDOM();
        notifyChange();
        toast(`${okText}（${seg.nodeId} · ${seg.label}）`, 'ok');
      } catch (err) { toast(`生成失败：${err.message}`, 'err'); }
    };
    btnReflow.addEventListener('click', () => applyPinyin('reflow', '已重新分词并生成拼音'));
    btnCode.addEventListener('click', () => applyPinyin('code', '已按原分词生成拼音'));
    toolbar.append(btnReflow, btnCode, btnClose);
    editor.append(toolbar);

    const rawField = el('div', { class: 'field' });
    rawField.append(el('label', null, '原文 raw（含指令与单引号分词）'));
    rawArea = el('textarea', { class: 'raw-input', rows: 4, spellcheck: 'false', style: { width: '100%' } });
    rawArea.value = getRaw();
    const rawEditor = createRichTextarea(rawArea, {
      className: 'token-rich',
      nodeId: seg.nodeId,
      getParam: () => getNode(seg.nodeId)?.parameter || '',
    });
    rawField.append(rawEditor, buildDirectiveBar(rawArea, () => {}, seg.nodeId));
    editor.append(rawField);

    const codeField = el('div', { class: 'field' });
    codeField.append(el('label', null, '拼音 code（单引号分隔，与正文块按顺序对应）'));
    codeArea = el('textarea', { class: 'code-input', rows: 3, spellcheck: 'false', style: { width: '100%' } });
    codeArea.value = getCode();
    codeField.append(codeArea);
    editor.append(codeField);

    rawArea.addEventListener('input', () => {
      seg.arr[seg.rawIndex] = rawArea.value;
      if (seg.arr.length <= seg.codeIndex) seg.arr[seg.codeIndex] = '';
      renderPreviewDOM();
      notifyChange();
    });
    codeArea.addEventListener('input', () => {
      seg.arr[seg.codeIndex] = codeArea.value;
      renderPreviewDOM();
      notifyChange();
    });

    card.append(editor);
  }

  renderPreviewDOM();
  return card;
}

function syncInspectorIfSelected(nodeId) {
  if (state.selectedId === nodeId && state.activePanel === 'tree') {
    // 不重绘整个检查器以免丢失其它焦点，只安排刷新树
  }
  if (state.selectedId === nodeId) {
    // 下次切回树时 renderInspector 会拿最新数据
  }
}

/* --------------------------------------------------------- tabs */

const DOCK_PANELS = {
  tree: { title: '剧情树', def: 'center', tab: true },
  items: { title: '道具管理', def: 'center', tab: true },
  music: { title: '音乐曲库', def: 'center', tab: true },
  achievements: { title: '成就', def: 'center', tab: true },
  variables: { title: '变量管理', def: 'center', tab: true },
  issues: { title: '问题与校验', def: 'center', tab: true },
  inspector: { title: '检查器', def: 'right', tab: true },
  agent: { title: 'AI 助手', def: 'right', tab: true },
};
const DOCK_ZONES = ['center', 'left', 'right', 'bottom', 'float'];
const SIDE_ZONES = ['left', 'right', 'bottom'];
const DOCK_ZONE_LABELS = { center: '标签页', left: '左侧', right: '右侧', bottom: '底部', float: '浮动' };
const DOCK_DEFAULT_WIDTHS = { left: 300, right: 640, bottom: 220 };
const DOCK_FLOAT_MIN_W = 260;
const DOCK_FLOAT_MIN_H = 180;
const PLUGIN_DOCK_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const pluginDockPanels = new Map();

function defaultZoneOrder(panels) {
  const order = { left: [], right: [], bottom: [] };
  for (const zone of SIDE_ZONES) {
    for (const id of Object.keys(DOCK_PANELS)) {
      if (panels[id] === zone && DOCK_PANELS[id].def === zone) order[zone].push(id);
    }
    for (const id of Object.keys(DOCK_PANELS)) {
      if (panels[id] === zone && !order[zone].includes(id)) order[zone].push(id);
    }
  }
  return order;
}

function defaultActiveByZone(panels, zoneOrder) {
  const active = { left: null, right: null, bottom: null };
  for (const zone of SIDE_ZONES) {
    const list = zoneOrder && Array.isArray(zoneOrder[zone]) ? zoneOrder[zone] : [];
    active[zone] = list.find(id => panels[id] === zone) || null;
  }
  return active;
}

function defaultDockState() {
  const panels = {};
  for (const [id, def] of Object.entries(DOCK_PANELS)) panels[id] = def.def;
  const zoneOrder = defaultZoneOrder(panels);
  return {
    panels,
    activeCenter: 'tree',
    activePanel: 'tree',
    activeByZone: defaultActiveByZone(panels, zoneOrder),
    tabOrder: Object.keys(DOCK_PANELS).filter(id => DOCK_PANELS[id].tab),
    zoneOrder,
    widths: { ...DOCK_DEFAULT_WIDTHS },
    floats: {},
  };
}

function loadDockState() {
  const base = defaultDockState();
  try {
    const raw = localStorage.getItem('plotEditorDock');
    if (!raw) return base;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object') return base;
    if (obj.panels && typeof obj.panels === 'object') {
      for (const id of Object.keys(obj.panels)) {
        if (!id || !DOCK_ZONES.includes(obj.panels[id])) continue;
        if (Object.prototype.hasOwnProperty.call(DOCK_PANELS, id) || PLUGIN_DOCK_ID_RE.test(id)) {
          base.panels[id] = obj.panels[id];
        }
      }
    }
    if (obj.widths && typeof obj.widths === 'object') {
      for (const key of ['left', 'right', 'bottom']) {
        const n = Number(obj.widths[key]);
        if (Number.isFinite(n)) base.widths[key] = n;
      }
    }
    if (obj.floats && typeof obj.floats === 'object') base.floats = obj.floats;
    if (obj.activeCenter && DOCK_PANELS[obj.activeCenter] && DOCK_PANELS[obj.activeCenter].tab) {
      base.activeCenter = obj.activeCenter;
    } else if (typeof obj.activeCenter === 'string' && PLUGIN_DOCK_ID_RE.test(obj.activeCenter)) {
      base.pendingActiveCenter = obj.activeCenter;
    }
    if (obj.activePanel && DOCK_PANELS[obj.activePanel]) {
      base.activePanel = obj.activePanel;
    } else if (typeof obj.activePanel === 'string' && PLUGIN_DOCK_ID_RE.test(obj.activePanel)) {
      base.pendingActivePanel = obj.activePanel;
    }
    if (Array.isArray(obj.tabOrder)) {
      const order = [];
      for (const id of obj.tabOrder) {
        if (typeof id !== 'string' || !id || order.includes(id)) continue;
        if (DOCK_PANELS[id] ? DOCK_PANELS[id].tab : PLUGIN_DOCK_ID_RE.test(id)) order.push(id);
      }
      for (const id of base.tabOrder) if (!order.includes(id)) order.push(id);
      base.tabOrder = order;
    }
    base.zoneOrder = defaultZoneOrder(base.panels);
    if (obj.zoneOrder && typeof obj.zoneOrder === 'object') {
      for (const zone of SIDE_ZONES) {
        const order = [];
        const rawOrder = Array.isArray(obj.zoneOrder[zone]) ? obj.zoneOrder[zone] : [];
        for (const id of rawOrder) {
          if (typeof id === 'string' && base.panels[id] === zone && !order.includes(id)) order.push(id);
        }
        for (const id of base.zoneOrder[zone]) if (!order.includes(id)) order.push(id);
        base.zoneOrder[zone] = order;
      }
    }
    base.activeByZone = defaultActiveByZone(base.panels, base.zoneOrder);
    if (obj.activeByZone && typeof obj.activeByZone === 'object') {
      for (const zone of SIDE_ZONES) {
        const id = obj.activeByZone[zone];
        if (typeof id === 'string' && base.panels[id] === zone) base.activeByZone[zone] = id;
      }
    }
    if (base.activePanel && DOCK_PANELS[base.activePanel] && SIDE_ZONES.includes(base.panels[base.activePanel])) {
      base.activeByZone[base.panels[base.activePanel]] = base.activePanel;
    }
    base.widths.left = clamp(base.widths.left, 200, 520);
    base.widths.right = clamp(base.widths.right, 320, 900);
    base.widths.bottom = clamp(base.widths.bottom, 120, 480);
  } catch (e) { /* ignore broken dock state */ }
  return base;
}

function saveDockState() {
  if (state.dock && state.activePanel) state.dock.activePanel = state.activePanel;
  try { localStorage.setItem('plotEditorDock', JSON.stringify(state.dock)); } catch (e) { /* ignore */ }
}

function dockPanelEl(id) {
  return document.querySelector(`.dock-panel[data-panel="${id}"]`);
}

function findDockTabButton(id) {
  const tabsBar = $('#tabs');
  if (!tabsBar) return null;
  return Array.from(tabsBar.querySelectorAll('.tab[data-tab]')).find(btn => btn.dataset.tab === id) || null;
}

function notifyDockPanelsChanged() {
  try {
    const kernel = window.PlotKernel;
    if (kernel && typeof kernel.emitSync === 'function') {
      kernel.emitSync('ui/tabs-changed', {});
      kernel.emitSync('ui/panels-changed', {});
    }
  } catch (e) { /* ignore */ }
}

function bindDockTabButton(btn, panelId) {
  if (!btn || btn.dataset.dockTabBound) return;
  btn.dataset.dockTabBound = '1';
  btn.addEventListener('click', () => {
    if (state.tabDragGuard) return;
    switchTab(btn.dataset.tab || panelId);
  });
  btn.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const id = btn.dataset.tab || panelId;
    if (!id || !DOCK_PANELS[id] || panelZone(id) !== 'center') return;
    startPanelDrag(id, e, { fromTab: true, sourceEl: btn });
  });
}

function bindDockPanelTitlebar(titlebar, panelId) {
  if (!titlebar || !panelId || titlebar.dataset.dockChromeBound) return;
  titlebar.dataset.dockChromeBound = '1';
  titlebar.addEventListener('dblclick', (e) => {
    if (e.target.closest('.panel-icon-btn')) return;
    resetPanelDock(panelId);
  });
  titlebar.addEventListener('mousedown', (e) => {
    if (e.button !== 0 || e.target.closest('.panel-icon-btn') || e.target.closest('button')) return;
    e.preventDefault();
    startPanelDrag(panelId, e, { fromTab: false });
  });
  titlebar.addEventListener('click', (e) => {
    const btn = e.target.closest('.panel-icon-btn');
    if (!btn) return;
    e.stopPropagation();
    const action = btn.dataset.panelAction;
    if (action === 'float') {
      setPanelDock(panelId, panelZone(panelId) === 'float' ? DOCK_PANELS[panelId].def : 'float');
    } else if (action === 'tab') {
      setPanelDock(panelId, 'center');
    } else if (action === 'dock') {
      setPanelDock(panelId, DOCK_PANELS[panelId].def);
    }
  });
}

function ensureDynamicTabButton(id) {
  const def = DOCK_PANELS[id];
  if (!def || !def.tab) return null;
  const tabsBar = $('#tabs');
  if (!tabsBar) return null;
  let btn = findDockTabButton(id);
  if (!btn) {
    btn = el('button', { class: 'tab plugin-tab', type: 'button', dataset: { tab: id } }, def.title);
    btn.title = def.title;
    const viewWrap = tabsBar.querySelector('.tab-view-wrap');
    tabsBar.insertBefore(btn, viewWrap || null);
  } else {
    btn.textContent = def.title;
  }
  bindDockTabButton(btn, id);
  return btn;
}

function createPluginPanelElement(id, def) {
  const titlebar = el('div', { class: 'panel-titlebar', dataset: { dragPanel: id } },
    el('span', { class: 'panel-grip', 'aria-hidden': 'true' }),
    el('span', { class: 'panel-title' }, def.title),
    el('span', { class: 'panel-dock-tag', dataset: { dockTag: '' } }),
    el('span', { class: 'spacer' }),
    el('button', { class: 'panel-icon-btn', type: 'button', dataset: { panelAction: 'float' }, title: '浮动窗口' },
      el('span', { class: 'css-icon icon-float' })),
    el('button', { class: 'panel-icon-btn', type: 'button', dataset: { panelAction: 'tab' }, title: '放回标签栏' },
      el('span', { class: 'css-icon icon-tab' })),
  );
  const content = el('div', { class: 'panel-zoom-content plugin-tab-content', dataset: { pluginContent: id } });
  const panel = el('section', {
    id: `view-plugin-${id}`,
    class: 'view dock-panel plugin-dock-panel',
    dataset: def.source ? { panel: id, plugin: def.source } : { panel: id },
  }, titlebar, content);
  bindDockPanelTitlebar(titlebar, id);
  panel.addEventListener('wheel', (e) => {
    if (!(e.ctrlKey || e.metaKey)) return;
    e.preventDefault();
    e.stopPropagation();
    adjustPanelZoom(id, e.deltaY < 0 ? PANEL_ZOOM_STEP : -PANEL_ZOOM_STEP);
  }, { passive: false });
  const host = $('#centerHost');
  if (host) host.append(panel);
  else document.body.append(panel);
  return panel;
}

function ensureDockStateForPanel(id, zone) {
  if (!state.dock) return;
  if (!state.dock.panels || typeof state.dock.panels !== 'object') state.dock.panels = {};
  if (!DOCK_ZONES.includes(state.dock.panels[id])) state.dock.panels[id] = zone;
  if (DOCK_PANELS[id] && DOCK_PANELS[id].tab) {
    if (!Array.isArray(state.dock.tabOrder)) state.dock.tabOrder = [];
    if (!state.dock.tabOrder.includes(id)) state.dock.tabOrder.push(id);
  }
  if (!state.dock.zoneOrder || typeof state.dock.zoneOrder !== 'object') {
    state.dock.zoneOrder = { left: [], right: [], bottom: [] };
  }
  for (const z of SIDE_ZONES) {
    if (!Array.isArray(state.dock.zoneOrder[z])) state.dock.zoneOrder[z] = [];
    if (state.dock.panels[id] === z && !state.dock.zoneOrder[z].includes(id)) state.dock.zoneOrder[z].push(id);
  }
  if (!state.dock.activeByZone) state.dock.activeByZone = { left: null, right: null, bottom: null };
}

function reportPluginRuntimeError(source, err, context) {
  try {
    if (window.PlotKernel && typeof window.PlotKernel.reportRuntimeError === 'function') {
      return window.PlotKernel.reportRuntimeError(source, err, context);
    }
  } catch (e) { /* ignore */ }
  return err && err.message ? err.message : String(err);
}

function cleanupPluginPanelContent(rec) {
  rec.renderToken = (rec.renderToken || 0) + 1;
  const cleanups = rec.cleanups || [];
  for (const fn of cleanups.slice().reverse()) {
    try { fn(); } catch (err) {
      reportPluginRuntimeError(rec.source || rec.id, err, '清理标签页');
      console.warn(`[plugin:${rec.source || rec.id}] 清理标签页失败：`, err);
    }
  }
  rec.cleanups = [];
  rec.api = null;
  rec.mounted = false;
  rec.justMounted = false;
  const panel = dockPanelEl(rec.id);
  const content = panel ? panel.querySelector(':scope > .panel-zoom-content') : null;
  if (content) content.replaceChildren();
}

function ensurePluginPanelContent(id) {
  const rec = pluginDockPanels.get(id);
  if (!rec) return null;
  const panel = dockPanelEl(id);
  const content = panel ? panel.querySelector(':scope > .panel-zoom-content') : null;
  if (!content) return null;
  if (rec.mounted) return rec;
  rec.mounted = true;
  rec.justMounted = true;
  const token = ++rec.renderToken;
  const cleanups = [];
  rec.cleanups = cleanups;
  const api = {
    id,
    pluginId: rec.source || '',
    container: content,
    panel,
    get title() { return DOCK_PANELS[id] ? DOCK_PANELS[id].title : rec.title; },
    setTitle(title) { setPluginDockPanelTitle(id, title); },
    onCleanup(fn) {
      if (typeof fn === 'function') cleanups.push(fn);
      return fn;
    },
    onDispose(fn) { return api.onCleanup(fn); },
    refresh() { refreshPluginDockPanel(id); },
    rerender() { rerenderPluginDockPanel(id); },
    show() { focusPanel(id); },
    toast(message, kind) {
      if (typeof window.toast === 'function') window.toast(String(message), kind || '');
    },
    status(text) {
      if (typeof window.setStatus === 'function') window.setStatus(String(text));
    },
  };
  rec.api = api;
  const fail = (err) => {
    const message = reportPluginRuntimeError(rec.source || id, err, '标签页渲染');
    if (rec !== pluginDockPanels.get(id) || token !== rec.renderToken) return;
    content.replaceChildren(el('div', { class: 'empty-panel plugin-panel-error' }, `插件标签页渲染失败：${message}`));
    console.warn(`[plugin:${rec.source || id}] 标签页渲染失败：`, err);
  };
  try {
    content.replaceChildren();
    if (typeof rec.render === 'function') {
      const ret = rec.render(content, api);
      if (ret && typeof ret.then === 'function') {
        ret.then((value) => {
          if (rec !== pluginDockPanels.get(id) || token !== rec.renderToken) return;
          if (typeof value === 'function') cleanups.push(value);
          else if (value && value.nodeType && value.parentElement !== content) content.append(value);
          else if (typeof value === 'string') content.append(document.createTextNode(value));
        }).catch(fail);
      } else if (typeof ret === 'function') {
        cleanups.push(ret);
      } else if (ret && ret.nodeType) {
        if (ret.parentElement !== content) content.append(ret);
      } else if (typeof ret === 'string') {
        content.append(document.createTextNode(ret));
      }
    } else {
      content.append(el('div', { class: 'empty-panel' }, rec.description || '此插件标签页没有提供 render(container, api)。'));
    }
  } catch (err) {
    fail(err);
  }
  return rec;
}

function refreshPluginDockPanel(id, opts = {}) {
  const rec = pluginDockPanels.get(id);
  if (!rec) return;
  if (opts.rerender) cleanupPluginPanelContent(rec);
  const wasMounted = rec.mounted;
  const justMounted = rec.justMounted;
  ensurePluginPanelContent(id);
  if (!rec.mounted) return;
  if (wasMounted && justMounted && !opts.forceRefresh) {
    rec.justMounted = false;
    return;
  }
  if (wasMounted && typeof rec.refresh === 'function' && !opts.skipRefresh) {
    const content = rec.api ? rec.api.container : null;
    const clearErrorBar = () => {
      if (!content) return;
      const bar = content.querySelector(':scope > .plugin-panel-error-bar');
      if (bar) bar.remove();
    };
    const showErrorBar = (err) => {
      const message = reportPluginRuntimeError(rec.source || id, err, '标签页刷新');
      if (!content) return;
      let bar = content.querySelector(':scope > .plugin-panel-error-bar');
      if (!bar) {
        bar = el('div', { class: 'plugin-panel-error-bar' });
        content.prepend(bar);
      }
      bar.textContent = `插件标签页刷新失败：${message}`;
      console.warn(`[plugin:${rec.source || id}] 标签页刷新失败：`, err);
    };
    clearErrorBar();
    try {
      const ret = rec.refresh(content, rec.api);
      if (ret && typeof ret.then === 'function') ret.then(clearErrorBar).catch(showErrorBar);
    } catch (err) {
      showErrorBar(err);
    }
  }
  rec.justMounted = false;
}

function rerenderPluginDockPanel(id) {
  refreshPluginDockPanel(id, { rerender: true });
}

function setPluginDockPanelTitle(id, title) {
  const rec = pluginDockPanels.get(id);
  if (!rec || !DOCK_PANELS[id]) return;
  const text = String(title || id).trim() || id;
  rec.title = text;
  DOCK_PANELS[id].title = text;
  const panel = dockPanelEl(id);
  const titleEl = panel ? panel.querySelector(':scope > .panel-titlebar .panel-title') : null;
  if (titleEl) titleEl.textContent = text;
  const btn = findDockTabButton(id);
  if (btn) {
    btn.textContent = text;
    btn.title = text;
  }
  renderZoneTabs('left');
  renderZoneTabs('right');
  renderZoneTabs('bottom');
  renderViewsMenu();
  updatePanelZoomUI();
}

function registerPluginDockPanel(def) {
  if (!def || typeof def !== 'object') throw new Error('标签页定义必须是对象');
  const id = String(def.id || '').trim();
  if (!PLUGIN_DOCK_ID_RE.test(id)) {
    throw new Error('标签页 id 只能包含字母、数字、点、下划线、冒号、连字符（1–64 位，且不能以符号开头）');
  }
  if (Object.prototype.hasOwnProperty.call(DOCK_PANELS, id)) throw new Error(`标签页 id 重复：${id}`);
  const zone = DOCK_ZONES.includes(def.zone) ? def.zone : 'center';
  const title = String(def.title || id);
  const tab = zone === 'center' ? true : def.tab !== false;
  const dockDef = { title, def: zone, tab, plugin: true, source: String(def.source || '') };
  DOCK_PANELS[id] = dockDef;
  const rec = {
    id,
    title,
    description: String(def.description || ''),
    zone,
    source: String(def.source || ''),
    render: typeof def.render === 'function' ? def.render : null,
    refresh: typeof def.refresh === 'function' ? def.refresh : null,
    onShow: typeof def.onShow === 'function' ? def.onShow : null,
    onHide: typeof def.onHide === 'function' ? def.onHide : null,
    onDispose: typeof def.onDispose === 'function' ? def.onDispose : null,
    mounted: false,
    renderToken: 0,
    api: null,
    cleanups: [],
    shown: false,
  };
  pluginDockPanels.set(id, rec);
  createPluginPanelElement(id, dockDef);
  applyPanelZoom(id);
  if (tab) ensureDynamicTabButton(id);
  ensureDockStateForPanel(id, zone);
  if (state.dock) {
    if (state.dock.pendingActiveCenter === id) {
      delete state.dock.pendingActiveCenter;
      if (tab && panelZone(id) === 'center') {
        state.dock.activeCenter = id;
        state.activeTab = id;
        state.activePanel = id;
      }
    }
    if (state.dock.pendingActivePanel === id) {
      delete state.dock.pendingActivePanel;
      if (panelAvailable(id)) {
        state.activePanel = id;
        if (SIDE_ZONES.includes(panelZone(id))) {
          if (!state.dock.activeByZone) state.dock.activeByZone = { left: null, right: null, bottom: null };
          state.dock.activeByZone[panelZone(id)] = id;
        }
      }
    }
  }
  if (state.dock) applyDockLayout();
  if (state.dock && panelShown(id)) refreshPluginDockPanel(id);
  notifyDockPanelsChanged();
  return () => unregisterPluginDockPanel(id);
}

function unregisterPluginDockPanel(id) {
  const rec = pluginDockPanels.get(id);
  if (!rec) return;
  if (typeof rec.onDispose === 'function') {
    try { rec.onDispose(rec.api); } catch (err) { console.warn(`[plugin:${rec.source || id}] 标签页销毁回调失败：`, err); }
  }
  cleanupPluginPanelContent(rec);
  pluginDockPanels.delete(id);
  delete DOCK_PANELS[id];
  const panel = dockPanelEl(id);
  if (panel) panel.remove();
  const btn = findDockTabButton(id);
  if (btn) btn.remove();
  if (state.panelZoom) delete state.panelZoom[id];
  savePanelZoom();
  try { delete panelZoomShown[id]; } catch (e) { /* ignore */ }
  if (state.dock) {
    if (state.dock.panels) delete state.dock.panels[id];
    if (state.dock.floats) delete state.dock.floats[id];
    if (Array.isArray(state.dock.tabOrder)) state.dock.tabOrder = state.dock.tabOrder.filter(x => x !== id);
    if (state.dock.zoneOrder) {
      for (const z of SIDE_ZONES) {
        if (Array.isArray(state.dock.zoneOrder[z])) state.dock.zoneOrder[z] = state.dock.zoneOrder[z].filter(x => x !== id);
      }
    }
    if (state.dock.activeByZone) {
      for (const z of SIDE_ZONES) {
        if (state.dock.activeByZone[z] === id) state.dock.activeByZone[z] = null;
      }
    }
    if (state.dock.activeCenter === id) state.dock.activeCenter = null;
    if (state.dock.pendingActiveCenter === id) delete state.dock.pendingActiveCenter;
    if (state.dock.pendingActivePanel === id) delete state.dock.pendingActivePanel;
    if (state.activeTab === id) state.activeTab = null;
    if (state.activePanel === id) state.activePanel = null;
  }
  if (state.dock) {
    applyDockLayout();
    saveDockState();
    if (state.activeTab && DOCK_PANELS[state.activeTab]) refreshTabContent(state.activeTab);
  }
  updatePanelZoomUI();
  notifyDockPanelsChanged();
}

window.PlotEditorDock = {
  registerTab: registerPluginDockPanel,
  unregisterTab: unregisterPluginDockPanel,
  listTabs() {
    return Object.keys(DOCK_PANELS)
      .filter(id => pluginDockPanels.has(id))
      .map((id) => {
        const rec = pluginDockPanels.get(id);
        return {
          id,
          title: DOCK_PANELS[id].title,
          description: rec.description,
          zone: panelZone(id),
          source: rec.source,
        };
      });
  },
  focusTab(id) {
    if (!DOCK_PANELS[id] || !pluginDockPanels.has(id)) return;
    focusPanel(id);
  },
  refreshTab(id) {
    if (!pluginDockPanels.has(id)) return;
    refreshPluginDockPanel(id, { forceRefresh: true });
  },
  setTabTitle(id, title) {
    setPluginDockPanelTitle(id, title);
  },
};

function panelZone(id) {
  const z = state.dock && state.dock.panels ? state.dock.panels[id] : '';
  return DOCK_ZONES.includes(z) ? z : DOCK_PANELS[id].def;
}

function zonePanels(zone) {
  const panels = Object.keys(DOCK_PANELS).filter(id => panelAvailable(id) && panelZone(id) === zone);
  if (!state.dock || zone === 'float') return panels;
  const order = zone === 'center'
    ? (Array.isArray(state.dock.tabOrder) ? state.dock.tabOrder : [])
    : (state.dock.zoneOrder && Array.isArray(state.dock.zoneOrder[zone]) ? state.dock.zoneOrder[zone] : []);
  const out = [];
  for (const id of order) {
    if (panels.includes(id) && !out.includes(id)) out.push(id);
  }
  for (const id of panels) {
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

function zoneTabBar(zone) {
  if (zone === 'center') return $('#tabs');
  return document.querySelector(`.dock-zone-tabs[data-zone-tabs="${zone}"]`);
}

function activeZonePanel(zone) {
  const panels = zonePanels(zone);
  if (!panels.length) return null;
  if (!state.dock) return panels[0];
  if (zone === 'center') {
    return panels.includes(state.dock.activeCenter) ? state.dock.activeCenter : panels[0];
  }
  const cur = state.dock.activeByZone ? state.dock.activeByZone[zone] : null;
  return panels.includes(cur) ? cur : panels[0];
}

function panelShown(id) {
  if (!DOCK_PANELS[id] || !panelAvailable(id)) return false;
  if (!state.dock) return true;
  const zone = panelZone(id);
  if (zone === 'float') return true;
  return activeZonePanel(zone) === id;
}

function refreshFeatureUI() {
  const btnMinigames = document.getElementById('btnMinigames');
  if (btnMinigames) btnMinigames.classList.toggle('hidden', !featureEnabled('minigames'));
  if (!state.dock) return;
  const active = state.activeTab;
  if (active && !panelAvailable(active)) {
    state.dock.activeCenter = 'tree';
    state.activeTab = 'tree';
    state.activePanel = 'tree';
  }
  applyDockLayout();
  if (state.activeTab && panelAvailable(state.activeTab)) refreshTabContent(state.activeTab);
  scheduleValidate();
}

function setEditorFeature(name, enabled) {
  if (!Object.prototype.hasOwnProperty.call(state.features, name)) return;
  state.features[name] = Boolean(enabled);
  refreshFeatureUI();
}

window.PlotEditorFeatures = {
  isEnabled: featureEnabled,
  set: setEditorFeature,
  refresh: refreshFeatureUI,
};

/* --------------------------------------------------------- per-panel zoom */

const PANEL_ZOOM_KEY = 'plotEditorPanelZoom';
const PANEL_ZOOM_MIN = 0.5;
const PANEL_ZOOM_MAX = 2.0;
const PANEL_ZOOM_STEP = 0.1;

function loadPanelZoom() {
  const out = {};
  try {
    const raw = JSON.parse(localStorage.getItem(PANEL_ZOOM_KEY) || '{}');
    if (raw && typeof raw === 'object') {
      for (const id of Object.keys(raw)) {
        if (!Object.prototype.hasOwnProperty.call(DOCK_PANELS, id) && !PLUGIN_DOCK_ID_RE.test(id)) continue;
        const n = Number(raw[id]);
        if (Number.isFinite(n)) out[id] = clamp(Math.round(n * 100) / 100, PANEL_ZOOM_MIN, PANEL_ZOOM_MAX);
      }
    }
  } catch (e) { /* ignore broken zoom state */ }
  return out;
}

function savePanelZoom() {
  try { localStorage.setItem(PANEL_ZOOM_KEY, JSON.stringify(state.panelZoom || {})); } catch (e) { /* ignore */ }
}

function getPanelZoom(id) {
  if (id === 'tree') return clamp(Number(currentViewTarget().k) || 1, VIEW_ZOOM_MIN, VIEW_ZOOM_MAX);
  const z = Number(state.panelZoom && state.panelZoom[id]);
  return clamp(Number.isFinite(z) && z > 0 ? z : 1, PANEL_ZOOM_MIN, PANEL_ZOOM_MAX);
}

function activeZoomPanelId() {
  const cur = state.activePanel || state.activeTab || (state.dock && state.dock.activeCenter) || 'tree';
  return DOCK_PANELS[cur] ? cur : 'tree';
}

function updatePanelZoomUI() {
  const label = $('#panelZoomLabel');
  if (!label) return;
  const id = activeZoomPanelId();
  const z = getPanelZoom(id);
  setTextIfChanged(label, `${Math.round(z * 100)}%`);
  const host = label.closest('.status-zoom');
  if (host) host.title = `${DOCK_PANELS[id] ? DOCK_PANELS[id].title : ''}缩放（Ctrl+滚轮 / Ctrl+加减号，Ctrl+0 重置）`;
}

const PANEL_ZOOM_TAU_MS = 65;
const panelZoomShown = {};
let panelZoomRaf = 0;
let panelZoomLastTs = 0;

function setPanelZoomStyle(id, z) {
  const panel = dockPanelEl(id);
  const wrap = panel ? panel.querySelector(':scope > .panel-zoom-content') : null;
  if (wrap) wrap.style.zoom = Math.abs(z - 1) < 0.001 ? '' : String(z);
}

function stepPanelZoomAnimation(ts) {
  panelZoomRaf = 0;
  const dt = panelZoomLastTs ? Math.min(64, Math.max(1, ts - panelZoomLastTs)) : 16.7;
  panelZoomLastTs = ts;
  const t = 1 - Math.exp(-dt / PANEL_ZOOM_TAU_MS);
  let active = false;
  for (const id of Object.keys(DOCK_PANELS)) {
    if (id === 'tree') continue;
    const target = getPanelZoom(id);
    const cur = panelZoomShown[id] !== undefined ? panelZoomShown[id] : target;
    const next = cur + (target - cur) * t;
    if (Math.abs(target - next) < 0.001) {
      if (panelZoomShown[id] !== target) {
        panelZoomShown[id] = target;
        setPanelZoomStyle(id, target);
      }
    } else {
      panelZoomShown[id] = next;
      setPanelZoomStyle(id, next);
      active = true;
    }
  }
  if (active) panelZoomRaf = requestAnimationFrame(stepPanelZoomAnimation);
  else panelZoomLastTs = 0;
}

function ensurePanelZoomAnimation() {
  if (panelZoomRaf) return;
  panelZoomLastTs = 0;
  panelZoomRaf = requestAnimationFrame(stepPanelZoomAnimation);
}

function applyPanelZoom(id) {
  if (id === 'tree') { updatePanelZoomUI(); return; }
  const z = getPanelZoom(id);
  panelZoomShown[id] = z;
  setPanelZoomStyle(id, z);
  updatePanelZoomUI();
}

function setPanelZoom(id, value, opts = {}) {
  if (!DOCK_PANELS[id]) return;
  if (id === 'tree') {
    zoomTreeTo(value);
    updatePanelZoomUI();
    return;
  }
  const z = clamp(Math.round(value * 100) / 100, PANEL_ZOOM_MIN, PANEL_ZOOM_MAX);
  if (panelZoomShown[id] === undefined) panelZoomShown[id] = getPanelZoom(id);
  state.panelZoom[id] = z;
  savePanelZoom();
  ensurePanelZoomAnimation();
  updatePanelZoomUI();
  if (!opts.silent) setStatus(`${DOCK_PANELS[id].title} 缩放 ${Math.round(z * 100)}%`);
}

function adjustPanelZoom(id, delta) {
  if (!DOCK_PANELS[id]) return;
  if (id === 'tree') {
    const cur = currentViewTarget().k || 1;
    zoomTreeTo(Math.round((cur + delta) * 100) / 100);
    updatePanelZoomUI();
    return;
  }
  setPanelZoom(id, getPanelZoom(id) + delta);
}

function resetPanelZoom(id) {
  if (!DOCK_PANELS[id]) return;
  if (id === 'tree') { zoomTreeTo(1); updatePanelZoomUI(); return; }
  setPanelZoom(id, 1);
}

function initPanelZoom() {
  state.panelZoom = loadPanelZoom();
  for (const id of Object.keys(DOCK_PANELS)) {
    if (id === 'tree') continue;
    const panel = dockPanelEl(id);
    if (!panel) continue;
    let wrap = panel.querySelector(':scope > .panel-zoom-content');
    if (!wrap) {
      wrap = el('div', { class: 'panel-zoom-content' });
      const children = Array.from(panel.children).filter(c => !c.classList.contains('panel-titlebar') && !c.classList.contains('panel-float-resize'));
      for (const child of children) wrap.append(child);
      panel.append(wrap);
    }
    applyPanelZoom(id);
    panel.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      e.stopPropagation();
      adjustPanelZoom(id, e.deltaY < 0 ? PANEL_ZOOM_STEP : -PANEL_ZOOM_STEP);
    }, { passive: false });
  }
  const treePanel = dockPanelEl('tree');
  if (treePanel) {
    treePanel.addEventListener('wheel', (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.target.closest && e.target.closest('#treeViewport')) return;
      e.preventDefault();
      e.stopPropagation();
      adjustPanelZoom('tree', e.deltaY < 0 ? PANEL_ZOOM_STEP : -PANEL_ZOOM_STEP);
    }, { passive: false });
  }
  const zoomOut = $('#btnStatusZoomOut');
  const zoomIn = $('#btnStatusZoomIn');
  const zoomReset = $('#btnStatusZoomReset');
  if (zoomOut) zoomOut.addEventListener('click', () => adjustPanelZoom(activeZoomPanelId(), -PANEL_ZOOM_STEP));
  if (zoomIn) zoomIn.addEventListener('click', () => adjustPanelZoom(activeZoomPanelId(), PANEL_ZOOM_STEP));
  if (zoomReset) zoomReset.addEventListener('click', () => resetPanelZoom(activeZoomPanelId()));
  updatePanelZoomUI();
}

function ensureFloatRect(id, el) {
  const floats = state.dock.floats || (state.dock.floats = {});
  const saved = floats[id];
  const vw = window.innerWidth, vh = window.innerHeight;
  const r = el ? el.getBoundingClientRect() : { width: 0, height: 0 };
  const w = clamp(Number(saved && saved.width) || Math.max(360, Math.round(r.width) || 560), DOCK_FLOAT_MIN_W, Math.max(DOCK_FLOAT_MIN_W, vw - 20));
  const h = clamp(Number(saved && saved.height) || Math.max(240, Math.round(r.height) || 460), DOCK_FLOAT_MIN_H, Math.max(DOCK_FLOAT_MIN_H, vh - 20));
  const left = Number.isFinite(Number(saved && saved.left)) ? Number(saved.left) : Math.round((vw - w) / 2);
  const top = Number.isFinite(Number(saved && saved.top)) ? Number(saved.top) : Math.round((vh - h) / 2);
  const rect = {
    left: Math.round(clamp(left, 0, Math.max(0, vw - w))),
    top: Math.round(clamp(top, 0, Math.max(0, vh - h))),
    width: Math.round(w),
    height: Math.round(h),
  };
  floats[id] = rect;
  return rect;
}

function ensureFloatHandles(panel) {
  if (panel.querySelector('.panel-float-resize')) return;
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    panel.append(el('div', { class: `panel-float-resize dir-${dir}`, dataset: { resizeDir: dir }, title: '拖动调整浮动窗口大小' }));
  }
}

function raiseFloating(panel) {
  if (!panel || panelZone(panel.dataset.panel) !== 'float') return;
  const others = $$('.dock-panel.floating').filter(p => p !== panel);
  let z = 100;
  for (const p of others) {
    z += 1;
    p.style.zIndex = String(z);
  }
  panel.style.zIndex = String(z + 1);
}

function updateActivePanelStyles() {
  for (const id of Object.keys(DOCK_PANELS)) {
    const panel = dockPanelEl(id);
    if (panel) panel.classList.toggle('is-active-panel', state.activePanel === id);
  }
}

function renderViewsMenu() {
  const menu = $('#viewsMenu');
  if (!menu || !state.dock) return;
  const frag = document.createDocumentFragment();
  for (const [id, def] of Object.entries(DOCK_PANELS)) {
    if (!panelAvailable(id)) continue;
    const zone = panelZone(id);
    const active = zone === 'center'
      ? state.dock.activeCenter === id
      : (SIDE_ZONES.includes(zone) ? activeZonePanel(zone) === id : state.activePanel === id);
    const row = el('div', { class: `menu-item view-item${active ? ' is-active' : ''}`, role: 'menuitem', dataset: { panel: id } },
      el('span', { class: 'mi-icon' }, active ? '●' : '○'),
      el('span', { class: 'view-item-name' }, def.title),
      el('span', { class: 'view-item-zone' }, DOCK_ZONE_LABELS[zone] || ''),
      zone !== 'center' ? el('button', { class: 'view-return-btn', type: 'button', title: '放回标签栏' }, '⇤') : null,
    );
    row.addEventListener('click', (e) => {
      if (e.target.closest('.view-return-btn')) {
        e.stopPropagation();
        closeMenus();
        setPanelDock(id, 'center');
        return;
      }
      closeMenus();
      switchTab(id);
    });
    frag.append(row);
  }
  menu.replaceChildren(frag);
}

function flashPanel(panel) {
  if (!panel) return;
  panel.classList.remove('panel-focus-flash');
  void panel.offsetWidth;
  panel.classList.add('panel-focus-flash');
  setTimeout(() => panel.classList.remove('panel-focus-flash'), 750);
}

function applyTabOrder() {
  const tabsBar = $('#tabs');
  if (!tabsBar || !state.dock) return;
  const order = Array.isArray(state.dock.tabOrder) ? state.dock.tabOrder : [];
  const viewWrap = tabsBar.querySelector('.tab-view-wrap');
  for (const id of order) {
    const btn = findDockTabButton(id);
    if (btn) tabsBar.insertBefore(btn, viewWrap || null);
  }
}

function zoneAreaEl(zone) {
  if (zone === 'left') return $('#dockLeft');
  if (zone === 'right') return $('#dockRight');
  if (zone === 'bottom') return $('#dockBottom');
  return null;
}

function renderZoneTabs(zone) {
  const bar = zoneTabBar(zone);
  const list = bar ? bar.querySelector('.dock-zone-tabs-list') : null;
  const actions = bar ? bar.querySelector('.dock-zone-tabs-actions') : null;
  const area = zoneAreaEl(zone);
  if (!bar || !list || !actions) return;
  const panels = zonePanels(zone);
  const activeId = activeZonePanel(zone);
  if (state.dock) {
    if (!state.dock.activeByZone) state.dock.activeByZone = { left: null, right: null, bottom: null };
    state.dock.activeByZone[zone] = activeId;
  }
  const tabbed = panels.length >= 2;
  if (area) area.classList.toggle('is-tabbed', tabbed);
  bar.classList.toggle('hidden', !tabbed);
  list.replaceChildren();
  actions.replaceChildren();
  if (!tabbed) return;
  const frag = document.createDocumentFragment();
  for (const id of panels) {
    const active = id === activeId;
    const btn = el('button', {
      class: `tab dock-zone-tab${active ? ' active' : ''}`,
      type: 'button',
      role: 'tab',
      'aria-selected': active ? 'true' : 'false',
      title: DOCK_PANELS[id].title,
      dataset: { tab: id, zone },
    }, el('span', { class: 'dock-zone-tab-name' }, DOCK_PANELS[id].title));
    btn.addEventListener('click', () => {
      if (state.tabDragGuard) return;
      activateZonePanel(zone, id);
    });
    btn.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      if (panelZone(id) !== zone) return;
      startPanelDrag(id, e, {
        fromTab: true,
        sourceEl: btn,
        tabZone: zone,
        tabBarEl: bar,
        tabIndicatorEl: bar.querySelector('.tab-drop-indicator'),
      });
    });
    frag.append(btn);
  }
  list.append(frag);
  if (activeId) {
    const floatBtn = el('button', {
      class: 'panel-icon-btn',
      type: 'button',
      title: '浮动窗口',
      dataset: { panelAction: 'float' },
    }, el('span', { class: 'css-icon icon-float' }));
    floatBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setPanelDock(activeId, 'float');
    });
    const tabBtn = el('button', {
      class: 'panel-icon-btn',
      type: 'button',
      title: '放回标签栏',
      dataset: { panelAction: 'tab' },
    }, el('span', { class: 'css-icon icon-tab' }));
    tabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      setPanelDock(activeId, 'center');
    });
    actions.append(floatBtn, tabBtn);
  }
}

function activateZonePanel(zone, id, opts = {}) {
  if (!DOCK_PANELS[id] || panelZone(id) !== zone) return;
  if (!state.dock) state.dock = defaultDockState();
  if (zone === 'center') {
    switchTab(id);
    return;
  }
  if (zone === 'float') {
    focusPanel(id);
    return;
  }
  if (!state.dock.activeByZone) state.dock.activeByZone = { left: null, right: null, bottom: null };
  state.dock.activeByZone[zone] = id;
  state.activePanel = id;
  applyDockLayout();
  saveDockState();
  if (!opts.silent) refreshTabContent(id);
  const panel = dockPanelEl(id);
  if (panel) flashPanel(panel);
}

function applyDockLayout() {
  if (!state.dock) state.dock = defaultDockState();
  applyTabOrder();
  const root = $('#dockRoot');
  const centerHost = $('#centerHost');
  const leftArea = $('#dockLeft');
  const rightArea = $('#dockRight');
  const bottomArea = $('#dockBottom');
  const centerEmpty = $('#dockCenterEmpty');
  const tabsBar = $('#tabs');
  if (!root || !centerHost || !leftArea || !rightArea || !bottomArea) return;
  const areas = { left: leftArea, right: rightArea, bottom: bottomArea };
  for (const id of Object.keys(DOCK_PANELS)) {
    const panel = dockPanelEl(id);
    if (!panel) continue;
    panel.classList.toggle('hidden', !panelAvailable(id));
    const zone = panelZone(id);
    panel.dataset.dock = zone;
    if (zone === 'center') {
      if (panel.parentElement !== centerHost) centerHost.insertBefore(panel, centerEmpty || null);
      panel.classList.remove('floating');
      panel.style.left = ''; panel.style.top = ''; panel.style.width = ''; panel.style.height = ''; panel.style.zIndex = '';
    } else if (zone === 'float') {
      if (panel.parentElement !== document.body) document.body.append(panel);
      panel.classList.add('floating');
      ensureFloatHandles(panel);
      const rect = ensureFloatRect(id, panel);
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
      panel.style.width = `${rect.width}px`;
      panel.style.height = `${rect.height}px`;
      if (!panel.style.zIndex) panel.style.zIndex = '100';
    } else {
      const area = areas[zone];
      if (panel.parentElement !== area) area.append(panel);
      panel.classList.remove('floating');
      panel.style.left = ''; panel.style.top = ''; panel.style.width = ''; panel.style.height = ''; panel.style.zIndex = '';
    }
    const tag = panel.querySelector('[data-dock-tag]');
    if (tag) tag.textContent = DOCK_ZONE_LABELS[zone] || '';
    const floatBtn = panel.querySelector('[data-panel-action="float"]');
    if (floatBtn) floatBtn.title = zone === 'float' ? '停靠回默认位置' : '浮动窗口';
    const tabBtn = panel.querySelector('[data-panel-action="tab"]');
    if (tabBtn) tabBtn.title = zone === 'center' ? '已在标签栏' : '放回标签栏';
  }
  const zones = Object.keys(DOCK_PANELS).filter(panelAvailable).map(panelZone);
  const hasLeft = zones.includes('left');
  const hasRight = zones.includes('right');
  const hasBottom = zones.includes('bottom');
  leftArea.classList.toggle('hidden', !hasLeft);
  $('#dockLeftSplit')?.classList.toggle('hidden', !hasLeft);
  rightArea.classList.toggle('hidden', !hasRight);
  $('#dockRightSplit')?.classList.toggle('hidden', !hasRight);
  bottomArea.classList.toggle('hidden', !hasBottom);
  $('#dockBottomSplit')?.classList.toggle('hidden', !hasBottom);
  root.style.setProperty('--dock-left-w', `${Math.round(state.dock.widths.left)}px`);
  root.style.setProperty('--dock-right-w', `${Math.round(state.dock.widths.right)}px`);
  root.style.setProperty('--dock-bottom-h', `${Math.round(state.dock.widths.bottom)}px`);
  let active = state.dock.activeCenter;
  if (!active || !DOCK_PANELS[active] || !panelAvailable(active) || !DOCK_PANELS[active].tab || panelZone(active) !== 'center') {
    active = zonePanels('center').find(id => DOCK_PANELS[id].tab) || null;
    state.dock.activeCenter = active;
  }
  state.activeTab = active || null;
  if (!state.activePanel || !DOCK_PANELS[state.activePanel] || !panelAvailable(state.activePanel)
      || (panelZone(state.activePanel) === 'center' && state.activePanel !== active)) {
    state.activePanel = active || activeZonePanel('left') || activeZonePanel('right') || activeZonePanel('bottom')
      || Object.keys(DOCK_PANELS).filter(panelAvailable).find(id => panelZone(id) !== 'center') || null;
  }
  if (state.activePanel && DOCK_PANELS[state.activePanel]) {
    const apZone = panelZone(state.activePanel);
    if (SIDE_ZONES.includes(apZone)) {
      const activeSide = activeZonePanel(apZone);
      if (activeSide && activeSide !== state.activePanel) state.activePanel = activeSide;
    }
  }
  for (const zone of SIDE_ZONES) renderZoneTabs(zone);
  for (const btn of $$('#tabs .tab')) {
    const tab = btn.dataset.tab;
    const inCenter = DOCK_PANELS[tab] && panelAvailable(tab) && panelZone(tab) === 'center';
    btn.classList.toggle('hidden', !inCenter);
    btn.classList.toggle('active', inCenter && tab === active);
  }
  if (tabsBar) tabsBar.classList.remove('hidden');
  for (const id of Object.keys(DOCK_PANELS)) {
    const view = dockPanelEl(id);
    if (!view) continue;
    const zone = panelZone(id);
    if (zone === 'center') view.classList.toggle('active', id === active);
    else view.classList.remove('active');
    if (SIDE_ZONES.includes(zone)) {
      view.classList.toggle('is-zone-active', id === activeZonePanel(zone));
    } else {
      view.classList.remove('is-zone-active');
    }
    view.classList.toggle('is-active-panel', state.activePanel === id);
  }
  for (const [id, rec] of pluginDockPanels) {
    const shown = panelShown(id);
    if (shown && !rec.mounted) ensurePluginPanelContent(id);
    if (shown !== rec.shown) {
      rec.shown = shown;
      const hook = shown ? rec.onShow : rec.onHide;
      if (typeof hook === 'function') {
        try { hook(rec.api); } catch (err) {
          reportPluginRuntimeError(rec.source || id, err, `标签页${shown ? '显示' : '隐藏'}回调`);
          console.warn(`[plugin:${rec.source || id}] 标签页${shown ? '显示' : '隐藏'}回调失败：`, err);
        }
      }
    }
  }
  if (centerEmpty) centerEmpty.classList.toggle('hidden', !!active);
  renderViewsMenu();
  updatePanelZoomUI();
  requestAnimationFrame(() => {
    if (state.loaded) {
      refreshViewportSize();
      scheduleMinimapRender();
    }
  });
}

function refreshTabContent(tab) {
  if (!panelAvailable(tab)) return;
  if (pluginDockPanels.has(tab)) {
    refreshPluginDockPanel(tab, { show: true });
    return;
  }
  if (tab === 'tree') {
    if (state.selectedId && getNode(state.selectedId)) renderInspector();
    renderTree();
  } else if (tab === 'items') {
    renderItemsView();
  } else if (tab === 'music') {
    renderMusicView();
  } else if (tab === 'achievements') {
    renderAchievementsView();
  } else if (tab === 'variables') {
    const { byName } = analyzeVariables();
    if (!state.varsSelected || !byName.has(state.varsSelected)) {
      state.varsSelected = [...byName.keys()].sort()[0] || null;
    }
    refreshVarsView();
  } else if (tab === 'issues') {
    validateAll();
    renderIssues();
  } else if (tab === 'inspector') {
    renderInspector();
  } else if (tab === 'agent') {
    if (typeof renderAgentPanel === 'function') renderAgentPanel();
  }
}

function setPanelDock(id, zone, opts = {}) {
  if (!DOCK_PANELS[id] || !panelAvailable(id) || !DOCK_ZONES.includes(zone)) return;
  if (!state.dock) state.dock = defaultDockState();
  const prevZone = panelZone(id);
  const prevActiveCenter = state.dock.activeCenter;
  if (zone === 'float' && prevZone !== 'float') {
    const panel = dockPanelEl(id);
    const r = panel ? panel.getBoundingClientRect() : null;
    const vw = window.innerWidth, vh = window.innerHeight;
    const maxW = Math.max(DOCK_FLOAT_MIN_W, vw - 20);
    const maxH = Math.max(DOCK_FLOAT_MIN_H, vh - 20);
    const saved = state.dock.floats && state.dock.floats[id];
    const defW = clamp(Math.round((r && r.width) || 560), 420, Math.min(760, maxW));
    const defH = clamp(Math.round((r && r.height) || 460), 260, Math.min(720, maxH));
    const w = Math.round(clamp(Number(saved && saved.width) || defW, DOCK_FLOAT_MIN_W, maxW));
    const h = Math.round(clamp(Number(saved && saved.height) || defH, DOCK_FLOAT_MIN_H, maxH));
    const anchor = opts.anchor;
    let left, top;
    if (anchor) {
      left = Math.round(clamp(anchor.x - Math.min(140, w * 0.35), 0, Math.max(0, vw - w)));
      top = Math.round(clamp(anchor.y - 14, 0, Math.max(0, vh - h)));
    } else if (saved && Number.isFinite(Number(saved.left)) && Number.isFinite(Number(saved.top))) {
      left = Math.round(clamp(Number(saved.left), 0, Math.max(0, vw - w)));
      top = Math.round(clamp(Number(saved.top), 0, Math.max(0, vh - h)));
    } else {
      left = Math.round(Math.max(0, (vw - w) * 0.5));
      top = Math.round(Math.max(0, (vh - h) * 0.35));
    }
    state.dock.floats[id] = { left, top, width: w, height: h };
  }
  if (prevZone !== zone && SIDE_ZONES.includes(prevZone)) {
    const prevOrder = state.dock.zoneOrder && state.dock.zoneOrder[prevZone];
    if (Array.isArray(prevOrder)) {
      const idx = prevOrder.indexOf(id);
      if (idx >= 0) prevOrder.splice(idx, 1);
    }
  }
  state.dock.panels[id] = zone;
  if (SIDE_ZONES.includes(zone)) {
    if (!state.dock.zoneOrder) state.dock.zoneOrder = { left: [], right: [], bottom: [] };
    if (!Array.isArray(state.dock.zoneOrder[zone])) state.dock.zoneOrder[zone] = [];
    if (!state.dock.zoneOrder[zone].includes(id)) state.dock.zoneOrder[zone].push(id);
    if (!state.dock.activeByZone) state.dock.activeByZone = { left: null, right: null, bottom: null };
    if (opts.activate !== false) state.dock.activeByZone[zone] = id;
  }
  if (zone === 'center') {
    if (!DOCK_PANELS[id].tab) {
      DOCK_PANELS[id].tab = true;
      if (state.dock && Array.isArray(state.dock.tabOrder) && !state.dock.tabOrder.includes(id)) {
        state.dock.tabOrder.push(id);
      }
      if (pluginDockPanels.has(id)) ensureDynamicTabButton(id);
    }
    state.dock.activeCenter = id;
    state.activeTab = id;
    state.activePanel = id;
  } else if (opts.activate !== false) {
    state.activePanel = id;
  }
  applyDockLayout();
  saveDockState();
  persistCurrentScriptPage();
  if (!opts.silent) {
    refreshTabContent(id);
    if (state.dock.activeCenter && state.dock.activeCenter !== id && state.dock.activeCenter !== prevActiveCenter) {
      refreshTabContent(state.dock.activeCenter);
    }
    if (zone === 'float') {
      const panel = dockPanelEl(id);
      if (panel) raiseFloating(panel);
    }
  }
}

function resetPanelDock(id) {
  setPanelDock(id, DOCK_PANELS[id].def);
}

function switchTab(tab) {
  if (!DOCK_PANELS[tab] || !panelAvailable(tab)) return;
  if (!state.dock) state.dock = loadDockState();
  if (panelZone(tab) !== 'center') {
    focusPanel(tab);
    return;
  }
  if (!DOCK_PANELS[tab].tab) return;
  state.dock.activeCenter = tab;
  state.activeTab = tab;
  state.activePanel = tab;
  applyDockLayout();
  saveDockState();
  persistCurrentScriptPage();
  refreshTabContent(tab);
}

function focusPanel(id) {
  if (!DOCK_PANELS[id] || !panelAvailable(id)) return;
  if (!state.dock) state.dock = loadDockState();
  const zone = panelZone(id);
  if (zone === 'center') {
    switchTab(id);
    return;
  }
  state.activePanel = id;
  if (SIDE_ZONES.includes(zone)) {
    if (!state.dock.activeByZone) state.dock.activeByZone = { left: null, right: null, bottom: null };
    state.dock.activeByZone[zone] = id;
  }
  const panel = dockPanelEl(id);
  if (panel && zone === 'float') raiseFloating(panel);
  applyDockLayout();
  saveDockState();
  refreshTabContent(id);
  if (panel) {
    if (zone !== 'float') panel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    flashPanel(panel);
  }
}

function startPanelDrag(panelId, startEvent, opts = {}) {
  if (!DOCK_PANELS[panelId]) return;
  const panel = dockPanelEl(panelId);
  if (!panel) return;
  const fromTab = !!opts.fromTab;
  const sourceTabZone = fromTab ? (opts.tabZone || 'center') : 'center';
  const floating = panelZone(panelId) === 'float';
  const overlay = $('#dockOverlay');
  const main = $('#main');
  const tabsBar = fromTab ? (opts.tabBarEl || $('#tabs')) : $('#tabs');
  const tabIndicator = fromTab
    ? (opts.tabIndicatorEl || (sourceTabZone === 'center' ? $('#tabDropIndicator') : null))
    : $('#tabDropIndicator');
  const preview = $('#dockPreview');
  const guide = $('#dockGuide');
  const hint = $('#dockDropHint');
  const startX = startEvent.clientX, startY = startEvent.clientY;
  const startRect = floating ? ensureFloatRect(panelId, panel) : null;
  const origin = floating ? { left: startRect.left, top: startRect.top } : null;
  let dragging = false;
  let hovered = null;
  let ghost = null;
  let tabDrop = null;
  const mainRect = main ? main.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
  const insideMain = (x, y) => x >= mainRect.left && x <= mainRect.right && y >= mainRect.top && y <= mainRect.bottom;
  const positionGuide = () => {
    if (!guide) return;
    const center = $('#dockCenter');
    const cr = center ? center.getBoundingClientRect() : mainRect;
    const gx = clamp(cr.left + cr.width / 2 - mainRect.left, 140, Math.max(140, mainRect.width - 140));
    const gy = clamp(cr.top + cr.height / 2 - mainRect.top, 140, Math.max(140, mainRect.height - 140));
    guide.style.left = `${Math.round(gx)}px`;
    guide.style.top = `${Math.round(gy)}px`;
  };
  const updatePreview = (zone) => {
    if (preview) {
      if (!zone || zone === 'float') {
        preview.classList.add('hidden');
      } else {
        const w = mainRect.width, h = mainRect.height;
        let rect = null;
        if (zone === 'left') rect = { left: 0, top: 0, width: Math.min(320, Math.round(w * 0.3)), height: h };
        else if (zone === 'right') rect = { left: Math.max(0, w - Math.min(560, Math.round(w * 0.4))), top: 0, width: Math.min(560, Math.round(w * 0.4)), height: h };
        else if (zone === 'bottom') rect = { left: 0, top: Math.max(0, h - Math.min(260, Math.round(h * 0.36))), width: w, height: Math.min(260, Math.round(h * 0.36)) };
        else if (zone === 'center') {
          const center = $('#dockCenter');
          const cr = center ? center.getBoundingClientRect() : mainRect;
          const left = Math.max(0, cr.left - mainRect.left);
          const top = Math.max(0, cr.top - mainRect.top);
          rect = { left, top, width: Math.max(0, Math.min(w - left, cr.width)), height: Math.max(0, Math.min(h - top, cr.height)) };
        }
        if (rect) {
          preview.style.left = `${Math.round(rect.left)}px`;
          preview.style.top = `${Math.round(rect.top)}px`;
          preview.style.width = `${Math.round(rect.width)}px`;
          preview.style.height = `${Math.round(rect.height)}px`;
          preview.classList.remove('hidden');
        } else {
          preview.classList.add('hidden');
        }
      }
    }
    if (hint) {
      if (zone) {
        hint.classList.add('hidden');
      } else {
        hint.textContent = floating ? '拖到上方区域外松开可保持浮动' : '拖到上方区域外松开可浮动为独立窗口';
        hint.classList.remove('hidden');
      }
    }
  };
  const showOverlay = (show) => {
    if (!overlay) return;
    overlay.classList.toggle('hidden', !show);
    if (show) positionGuide();
    if (!show) {
      overlay.querySelectorAll('.dock-zone').forEach(z => z.classList.remove('is-hover'));
      if (preview) preview.classList.add('hidden');
      if (hint) hint.classList.add('hidden');
      hovered = null;
    }
  };
  const zoneAt = (x, y) => {
    if (!overlay || overlay.classList.contains('hidden')) return null;
    for (const z of overlay.querySelectorAll('.dock-zone')) {
      const r = z.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return z;
    }
    return null;
  };
  const tabBarHit = (x, y) => {
    if (!tabsBar) return false;
    const r = tabsBar.getBoundingClientRect();
    return x >= r.left && x <= r.right && y >= r.top - 4 && y <= r.bottom + 10;
  };
  const visibleBarTabs = () => {
    if (!tabsBar) return [];
    return $$('.tab', tabsBar).filter(btn => !btn.classList.contains('hidden') && btn.dataset.tab !== undefined);
  };
  const hideTabIndicator = () => {
    if (tabIndicator) tabIndicator.classList.add('hidden');
  };
  const computeTabDrop = (x, y) => {
    if (!fromTab || !tabsBar || !tabBarHit(x, y)) {
      hideTabIndicator();
      return null;
    }
    const br = tabsBar.getBoundingClientRect();
    const others = visibleBarTabs().filter(btn => btn.dataset.tab !== panelId);
    let beforeId = null, afterId = null, gapX = br.left + 4;
    if (others.length) {
      const idx = others.findIndex(btn => {
        const r = btn.getBoundingClientRect();
        return x < r.left + r.width / 2;
      });
      if (idx >= 0) {
        const r = others[idx].getBoundingClientRect();
        beforeId = others[idx].dataset.tab;
        gapX = r.left;
      } else {
        const last = others[others.length - 1];
        afterId = last.dataset.tab;
        gapX = last.getBoundingClientRect().right;
      }
    }
    if (tabIndicator) {
      tabIndicator.style.left = `${Math.round(gapX - br.left)}px`;
      tabIndicator.classList.remove('hidden');
    }
    return { beforeId, afterId };
  };
  const reorderZoneTab = (zone, id, drop) => {
    if (!state.dock) return;
    let order;
    if (zone === 'center') {
      order = Array.isArray(state.dock.tabOrder) ? state.dock.tabOrder.slice() : Object.keys(DOCK_PANELS).filter(k => DOCK_PANELS[k].tab);
    } else {
      if (!state.dock.zoneOrder) state.dock.zoneOrder = { left: [], right: [], bottom: [] };
      order = Array.isArray(state.dock.zoneOrder[zone]) ? state.dock.zoneOrder[zone].slice() : [];
      for (const pid of Object.keys(DOCK_PANELS)) {
        if (panelZone(pid) === zone && !order.includes(pid)) order.push(pid);
      }
    }
    const cur = order.indexOf(id);
    if (cur >= 0) order.splice(cur, 1);
    let insertAt = order.length;
    if (drop && drop.beforeId) {
      const i = order.indexOf(drop.beforeId);
      if (i >= 0) insertAt = i;
    } else if (drop && drop.afterId) {
      const i = order.indexOf(drop.afterId);
      if (i >= 0) insertAt = i + 1;
    }
    order.splice(insertAt, 0, id);
    if (zone === 'center') state.dock.tabOrder = order;
    else state.dock.zoneOrder[zone] = order;
  };
  const zoneTabBarAt = (x, y) => {
    for (const zone of ['center', ...SIDE_ZONES]) {
      const bar = zoneTabBar(zone);
      if (!bar || bar.classList.contains('hidden')) continue;
      const r = bar.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      if (x >= r.left && x <= r.right && y >= r.top - 4 && y <= r.bottom + 10) return zone;
    }
    return null;
  };
  const onMove = (ev) => {
    const dx = ev.clientX - startX, dy = ev.clientY - startY;
    if (!dragging && Math.hypot(dx, dy) > 5) {
      dragging = true;
      document.body.classList.add('dock-dragging');
      panel.classList.add('is-drag-source');
      if (fromTab && opts.sourceEl) opts.sourceEl.classList.add('dragging');
      ghost = el('div', { class: 'dock-drag-ghost' }, DOCK_PANELS[panelId].title);
      document.body.append(ghost);
    }
    if (!dragging) return;
    if (ev.cancelable) ev.preventDefault();
    if (ghost) ghost.style.transform = `translate(${Math.round(ev.clientX + 14)}px, ${Math.round(ev.clientY + 12)}px)`;
    if (fromTab) {
      tabDrop = computeTabDrop(ev.clientX, ev.clientY);
      if (tabDrop) {
        showOverlay(false);
        hovered = null;
        return;
      }
    }
    if (floating) {
      const rect = state.dock.floats[panelId];
      rect.left = Math.round(clamp(origin.left + dx, 0, Math.max(0, window.innerWidth - rect.width)));
      rect.top = Math.round(clamp(origin.top + dy, 0, Math.max(0, window.innerHeight - rect.height)));
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
    }
    if (insideMain(ev.clientX, ev.clientY)) showOverlay(true);
    else showOverlay(false);
    let z = zoneAt(ev.clientX, ev.clientY);
    if (!z) {
      const barZone = zoneTabBarAt(ev.clientX, ev.clientY);
      if (barZone && !(fromTab && barZone === sourceTabZone)) {
        z = overlay ? overlay.querySelector(`.dock-zone[data-zone="${barZone}"]`) : null;
      }
    }
    if (overlay && !overlay.classList.contains('hidden')) {
      overlay.querySelectorAll('.dock-zone').forEach(node => node.classList.toggle('is-hover', node === z));
    }
    hovered = z ? z.dataset.zone : null;
    updatePreview(hovered);
  };
  const onUp = (ev) => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    document.body.classList.remove('dock-dragging');
    panel.classList.remove('is-drag-source');
    if (fromTab && opts.sourceEl) opts.sourceEl.classList.remove('dragging');
    hideTabIndicator();
    const dropZone = hovered;
    showOverlay(false);
    if (ghost) { ghost.remove(); ghost = null; }
    if (!dragging) return;
    if (fromTab) {
      state.tabDragGuard = true;
      setTimeout(() => { state.tabDragGuard = false; }, 0);
    }
    const anchor = { x: ev.clientX, y: ev.clientY };
    if (fromTab) {
      if (tabDrop) {
        reorderZoneTab(sourceTabZone, panelId, tabDrop);
        if (sourceTabZone === 'center') {
          if (state.dock.activeCenter !== panelId) {
            state.dock.activeCenter = panelId;
            state.activeTab = panelId;
            state.activePanel = panelId;
          }
        } else {
          if (!state.dock.activeByZone) state.dock.activeByZone = { left: null, right: null, bottom: null };
          state.dock.activeByZone[sourceTabZone] = panelId;
          state.activePanel = panelId;
        }
        applyDockLayout();
        saveDockState();
        if (sourceTabZone === 'center') persistCurrentScriptPage();
        refreshTabContent(panelId);
        return;
      }
      setPanelDock(panelId, dropZone || 'float', { anchor });
      return;
    }
    if (dropZone) {
      setPanelDock(panelId, dropZone, { anchor });
    } else if (floating) {
      saveDockState();
    } else {
      const own = panel.getBoundingClientRect();
      const outsideOwn = !(ev.clientX >= own.left - 8 && ev.clientX <= own.right + 8 && ev.clientY >= own.top - 8 && ev.clientY <= own.bottom + 8);
      if (outsideOwn || Math.hypot(ev.clientX - startX, ev.clientY - startY) > 36) {
        setPanelDock(panelId, 'float', { anchor });
      }
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
}

function bindDockEvents() {
  // splitter resizing
  const bindSplitter = (elId, axis, getStart, onMove) => {
    const split = document.getElementById(elId);
    if (!split) return;
    let drag = null;
    split.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || split.classList.contains('hidden')) return;
      e.preventDefault();
      drag = { startX: e.clientX, startY: e.clientY, start: getStart() };
      split.classList.add('dragging');
      document.body.classList.add('resizing-dock', axis === 'col' ? 'resizing-col' : 'resizing-row');
    });
    window.addEventListener('mousemove', (e) => {
      if (!drag) return;
      onMove(drag, e);
    });
    window.addEventListener('mouseup', () => {
      if (!drag) return;
      drag = null;
      split.classList.remove('dragging');
      document.body.classList.remove('resizing-dock', 'resizing-col', 'resizing-row');
      saveDockState();
      refreshViewportSize();
      renderMinimap();
    });
    split.addEventListener('dblclick', () => {
      if (elId === 'dockLeftSplit') state.dock.widths.left = DOCK_DEFAULT_WIDTHS.left;
      else if (elId === 'dockRightSplit') state.dock.widths.right = DOCK_DEFAULT_WIDTHS.right;
      else state.dock.widths.bottom = DOCK_DEFAULT_WIDTHS.bottom;
      applyDockLayout();
      saveDockState();
    });
  };
  bindSplitter('dockLeftSplit', 'col', () => $('#dockLeft').getBoundingClientRect().width, (drag, e) => {
    state.dock.widths.left = clamp(drag.start + (e.clientX - drag.startX), 200, 520);
    $('#dockRoot').style.setProperty('--dock-left-w', `${Math.round(state.dock.widths.left)}px`);
  });
  bindSplitter('dockRightSplit', 'col', () => $('#dockRight').getBoundingClientRect().width, (drag, e) => {
    state.dock.widths.right = clamp(drag.start + (drag.startX - e.clientX), 320, 900);
    $('#dockRoot').style.setProperty('--dock-right-w', `${Math.round(state.dock.widths.right)}px`);
  });
  bindSplitter('dockBottomSplit', 'row', () => $('#dockBottom').getBoundingClientRect().height, (drag, e) => {
    state.dock.widths.bottom = clamp(drag.start + (drag.startY - e.clientY), 120, 480);
    $('#dockRoot').style.setProperty('--dock-bottom-h', `${Math.round(state.dock.widths.bottom)}px`);
  });

  // panel focus / floating z-order
  document.addEventListener('mousedown', (e) => {
    const panel = e.target.closest && e.target.closest('.dock-panel[data-panel]');
    if (!panel) return;
    const id = panel.dataset.panel;
    if (panelZone(id) === 'float') raiseFloating(panel);
    if (state.activePanel !== id) {
      state.activePanel = id;
      updateActivePanelStyles();
      renderViewsMenu();
      updatePanelZoomUI();
      saveDockState();
    }
  }, true);

  // titlebar drag / docking
  for (const titlebar of $$('.panel-titlebar')) {
    const panelId = titlebar.dataset.dragPanel;
    if (panelId) bindDockPanelTitlebar(titlebar, panelId);
  }

  // floating panel resize handles (8 directions)
  document.addEventListener('mousedown', (e) => {
    const handle = e.target.closest && e.target.closest('.panel-float-resize');
    if (!handle || e.button !== 0) return;
    const panel = handle.closest('.dock-panel[data-panel]');
    if (!panel) return;
    const id = panel.dataset.panel;
    if (panelZone(id) !== 'float') return;
    const dir = handle.dataset.resizeDir || 'se';
    const rect = ensureFloatRect(id, panel);
    const start = { x: e.clientX, y: e.clientY, left: rect.left, top: rect.top, w: rect.width, h: rect.height };
    e.preventDefault();
    e.stopPropagation();
    document.body.classList.add('resizing-float');
    const onMove = (ev) => {
      const dx = ev.clientX - start.x, dy = ev.clientY - start.y;
      const vw = window.innerWidth, vh = window.innerHeight;
      let left = start.left, top = start.top, w = start.w, h = start.h;
      if (dir.includes('e')) {
        w = Math.round(clamp(start.w + dx, DOCK_FLOAT_MIN_W, Math.max(DOCK_FLOAT_MIN_W, vw - start.left)));
      }
      if (dir.includes('s')) {
        h = Math.round(clamp(start.h + dy, DOCK_FLOAT_MIN_H, Math.max(DOCK_FLOAT_MIN_H, vh - start.top)));
      }
      if (dir.includes('w')) {
        const right = start.left + start.w;
        left = Math.round(clamp(start.left + dx, 0, Math.max(0, right - DOCK_FLOAT_MIN_W)));
        w = right - left;
      }
      if (dir.includes('n')) {
        const bottom = start.top + start.h;
        top = Math.round(clamp(start.top + dy, 0, Math.max(0, bottom - DOCK_FLOAT_MIN_H)));
        h = bottom - top;
      }
      rect.left = left; rect.top = top; rect.width = w; rect.height = h;
      panel.style.left = `${left}px`;
      panel.style.top = `${top}px`;
      panel.style.width = `${w}px`;
      panel.style.height = `${h}px`;
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.classList.remove('resizing-float');
      saveDockState();
      refreshViewportSize();
      scheduleMinimapRender();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  });
}

function initDockLayout() {
  state.dock = loadDockState();
  state.activePanel = state.dock.activePanel || state.dock.activeCenter || 'tree';
  if (!localStorage.getItem('plotEditorDock')) {
    const legacyW = Number(localStorage.getItem('plotEditorInspectorWidth') || 0);
    if (legacyW >= 320 && legacyW <= 900) state.dock.widths.right = legacyW;
  }
  applyDockLayout();
  bindDockEvents();
}

/* --------------------------------------------------------- import / export / save */

function serializeForExport(data) {
  let text = JSON.stringify(data, null, 2);
  text = text.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n');
  return '\ufeff' + text;
}

async function savePlot() {
  if (!state.loaded) return false;
  const endActivity = beginActivity('保存中…');
  try {
    if (state.staticMode) {
      const savedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false });
      try {
        if (state.currentScriptId) updateStaticScript(state.currentScriptId, { plot: state.data });
        else localStorage.setItem(STATIC_PLOT_KEY, JSON.stringify({ data: state.data, savedAt, path: state.path }));
      } catch (err) {
        setStatus('保存失败');
        toast(`保存失败：${err.message}`, 'err');
        return false;
      }
      state.dirty = false;
      state.savedHistoryIndex = state.historyIndex;
      state.savedPlotJson = JSON.stringify(state.data);
      state.savedAt = savedAt;
      updateChrome();
      updateHistoryButtons();
      setStatus('已保存到浏览器本地');
      toast('已保存到浏览器本地（导出可写入脚本文件夹）', 'ok');
      return true;
    }
    const res = await fetchJSON('/api/plot', { method: 'POST', body: { data: state.data } });
    state.dirty = false;
    state.savedHistoryIndex = state.historyIndex;
    state.savedPlotJson = JSON.stringify(state.data);
    state.savedAt = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    updateChrome();
    updateHistoryButtons();
    setStatus(`已保存到 ${res.path}`);
    toast(`已保存 ${res.path}`, 'ok');
    return true;
  } catch (err) {
    setStatus('保存失败');
    toast(`保存失败：${err.message}`, 'err');
    return false;
  } finally {
    endActivity();
  }
}

async function saveAll() {
  if (!await flushWholeDrafts()) return;
  if (!state.dirty && !state.itemsDirty && !state.musicDirty && !state.achDirty) {
    toast('没有未保存的修改', 'ok');
    return;
  }
  if (state.dirty && !await savePlot()) return;
  if (state.itemsDirty && !await saveItems()) return;
  if (state.musicDirty) await saveMusic();
  if (state.achDirty) await saveAchievements();
}

function collectFolderFiles(fileList) {
  const map = new Map();
  let folderName = '';
  for (const file of Array.from(fileList || [])) {
    const rel = String(file.webkitRelativePath || file.name || '');
    const parts = rel.split('/').filter(Boolean);
    if (parts.length > 2) continue;
    if (parts.length === 2 && !folderName) folderName = parts[0];
    const base = (parts[parts.length - 1] || '').toLowerCase();
    if (base && !map.has(base)) map.set(base, file);
  }
  return { map, folderName };
}

async function parseScriptBundleFolder(fileList) {
  const { map, folderName } = collectFolderFiles(fileList);
  const readJsonFile = async (name, required) => {
    const file = map.get(name);
    if (!file) {
      if (required) throw new Error(`文件夹中缺少 ${name}`);
      return null;
    }
    let text = await file.text();
    if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
    try {
      return JSON.parse(text);
    } catch (err) {
      throw new Error(`${name} 不是合法 JSON：${err.message}`);
    }
  };
  const plotRaw = await readJsonFile('plot.json', true);
  if (!plotRaw || typeof plotRaw !== 'object' || Array.isArray(plotRaw) || !plotRaw.nodes || typeof plotRaw.nodes !== 'object' || Array.isArray(plotRaw.nodes)) {
    throw new Error('plot.json 顶层需要是对象，且包含 nodes 对象');
  }
  const plot = normalizePlotData(plotRaw);
  const itemsRaw = await readJsonFile('items.json', false);
  const items = itemsRaw ? validateItemsData(itemsRaw) : blankItemsData();
  const musicRaw = await readJsonFile('music.json', false);
  const music = musicRaw ? validateMusicData(musicRaw) : blankMusicData();
  const achRaw = await readJsonFile('achievements.json', false);
  const achievements = achRaw ? validateAchievementsData(achRaw) : blankAchData();
  return {
    name: folderName || '导入的脚本',
    bundle: { plot, items, music, achievements },
  };
}

function applyImportedBundleToCurrent(bundle) {
  state.data = normalizePlotData(bundle.plot);
  state.itemsData = validateItemsData(bundle.items || blankItemsData());
  state.musicData = validateMusicData(bundle.music || blankMusicData());
  state.achData = validateAchievementsData(bundle.achievements || blankAchData());
  state.selectedId = null;
  state.selectedIds = new Set();
  state.nodeFilter = { text: '', type: 'all', issue: 'all' };
  state.selectedItemIndex = state.itemsData.items.length ? 0 : -1;
  state.selectedMusicIndex = state.musicData.tracks.length ? 0 : -1;
  state.selectedAchIndex = state.achData.achievements.length ? 0 : -1;
  state.wholeDrafts = {};
  wholeDraftMeta.clear();
  state.searchHits.clear();
  state.segmentEdit = null;
  state.issues = [];
  state.nodeIssues = new Map();
  state.dirty = true;
  state.itemsDirty = true;
  state.musicDirty = true;
  state.achDirty = true;
  for (const id of Object.keys(state.layout)) if (!state.data.nodes[id]) delete state.layout[id];
  ensurePositions(false);
  recordHistory('导入脚本', { forceNew: true });
  validateAll();
  renderAllDerived();
  renderTree();
  renderInspector();
  fitViewToNodes();
  updateChrome();
  updatePathUI();
}

async function importScriptBundleFolder(fileList) {
  const { name, bundle } = await parseScriptBundleFolder(fileList);
  if (!state.scriptMode) {
    applyImportedBundleToCurrent(bundle);
    return name;
  }
  if (state.loaded) {
    await saveWorkspaceNow();
    saveActiveTabSnapshot();
  } else {
    cancelScheduledWorkspaceSave();
  }
  const id = await createScript({ name, bundle });
  await openCreatedScriptTab(id, name);
  return name;
}

function buildScriptBundleTexts() {
  return [
    { name: 'plot.json', text: serializeForExport(state.data) },
    { name: 'items.json', text: serializeForExport(state.itemsData) },
    { name: 'music.json', text: serializeForExport(state.musicData) },
    { name: 'achievements.json', text: serializeForExport(state.achData) },
  ];
}

function safeScriptFolderName() {
  const raw = String(state.scriptName || state.path || '脚本').replace(/[\\/:*?"<>|]/g, '_').trim();
  return raw || '脚本';
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC32_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function buildZipBlob(entries) {
  const enc = new TextEncoder();
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | ((now.getSeconds() >> 1) & 31);
  const dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = enc.encode(entry.name);
    const dataBytes = enc.encode(entry.text);
    const crc = crc32(dataBytes);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, 0, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, dataBytes.length, true);
    lv.setUint32(22, dataBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);
    chunks.push(local, dataBytes);
    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, dataBytes.length, true);
    cv.setUint32(24, dataBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);
    offset += local.length + dataBytes.length;
  }
  const centralSize = central.reduce((sum, c) => sum + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  return new Blob([...chunks, ...central, eocd], { type: 'application/zip' });
}

function downloadScriptBundleZip() {
  try {
    const files = buildScriptBundleTexts();
    const folder = safeScriptFolderName();
    const blob = buildZipBlob(files.map(f => ({ name: `${folder}/${f.name}`, text: f.text })));
    const url = URL.createObjectURL(blob);
    const a = el('a', { href: url, download: `${folder}.zip` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已下载 ${folder}.zip`, 'ok');
  } catch (err) {
    toast(`导出脚本失败：${err.message}`, 'err');
  }
}

async function exportScriptBundleToFolder() {
  if (!state.loaded) { toast('当前没有可导出的脚本', 'err'); return; }
  if (typeof window.showDirectoryPicker !== 'function') {
    toast('当前浏览器不支持选择文件夹，已改为下载 ZIP', '');
    downloadScriptBundleZip();
    return;
  }
  let dir;
  try {
    dir = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    toast(`选择文件夹失败：${err.message}`, 'err');
    return;
  }
  try {
    const files = buildScriptBundleTexts();
    for (const file of files) {
      const handle = await dir.getFileHandle(file.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(file.text);
      await writable.close();
    }
    toast(`已导出 ${files.length} 个 JSON 文件到「${dir.name || '所选文件夹'}」`, 'ok');
  } catch (err) {
    toast(`导出脚本失败：${err.message}`, 'err');
  }
}

function openImportModal() {
  const body = el('div');
  body.append(
    el('p', null, state.scriptMode
      ? '选择一个脚本文件夹（包含 plot.json，以及可选的 items.json / music.json / achievements.json），导入为一个新脚本并打开；当前脚本不会被覆盖。'
      : '选择一个脚本文件夹（包含 plot.json，以及可选的 items.json / music.json / achievements.json），载入当前编辑器；导入后需要点「保存」写回磁盘。'),
    el('label', { class: 'field-label' }, '脚本文件夹'),
  );
  const fileInput = el('input', {
    class: 'file-picker-input',
    type: 'file',
    webkitdirectory: '',
    multiple: '',
    'aria-label': '选择脚本文件夹',
  });
  const fileName = el('span', { class: 'file-picker-name' }, '未选择文件夹');
  const filePicker = el('div', { class: 'file-picker' },
    el('label', { class: 'btn file-picker-button' },
      el('span', { class: 'css-icon icon-import', 'aria-hidden': 'true' }),
      el('span', null, '选择脚本文件夹'),
      fileInput,
    ),
    fileName,
  );
  body.append(filePicker);
  body.append(el('p', { class: 'muted small' }, '文件夹内需要的文件：plot.json（必需）、items.json、music.json、achievements.json。'));
  fileInput.addEventListener('change', async () => {
    const files = fileInput.files;
    if (!files || !files.length) return;
    const { folderName } = collectFolderFiles(files);
    fileName.textContent = folderName || `${files.length} 个文件`;
    const endActivity = beginActivity('正在导入脚本…');
    try {
      const name = await importScriptBundleFolder(files);
      closeModal();
      toast(`已从脚本文件夹导入「${name}」`, 'ok');
    } catch (err) {
      toast(`导入失败：${err.message}`, 'err');
      fileInput.value = '';
    } finally {
      endActivity();
    }
  });
  const bodyWrap = el('div');
  bodyWrap.append(body);
  openModal({
    title: '导入脚本',
    body: bodyWrap,
    wide: true,
    buttons: [
      el('button', { class: 'btn ghost', on: { click: closeModal } }, '取消'),
    ],
  });
}

function openExportModal() {
  if (!state.loaded) { toast('当前没有可导出的脚本', 'err'); return; }
  const files = buildScriptBundleTexts();
  const list = el('div', { class: 'export-file-list' });
  for (const file of files) {
    list.append(el('div', { class: 'export-file-row' },
      el('span', { class: 'mono' }, file.name),
      el('span', { class: 'muted small' }, `${file.text.length} 字符`),
    ));
  }
  const body = el('div');
  body.append(
    el('p', null, `将当前脚本「${state.scriptName || state.path || '未命名'}」导出为脚本文件夹：`),
    list,
    el('p', { class: 'muted small' }, '选择文件夹后会写入 plot.json、items.json、music.json、achievements.json（同名文件会被覆盖，均为 UTF-8 BOM + CRLF + 2 空格缩进）。浏览器不支持选择文件夹时可下载 ZIP。'),
  );
  const bodyWrap = el('div');
  bodyWrap.append(body);
  openModal({
    title: '导出脚本',
    body: bodyWrap,
    wide: true,
    buttons: [
      el('button', { class: 'btn ghost', on: { click: closeModal } }, '关闭'),
      el('button', { class: 'btn', on: { click: downloadScriptBundleZip } }, '下载 ZIP'),
      el('button', { class: 'btn primary', on: { click: exportScriptBundleToFolder } }, '选择文件夹导出'),
    ],
  });
}

/* --------------------------------------------------------- modal & confirm */

function openModal({ title, body, buttons = [], wide = false, onClose = null }) {
  vsClosePopup();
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
  vsClosePopup();
  state.modalOpen = false;
  $('#modalBackdrop').classList.add('hidden');
  stopPreviewTimer();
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

/* --------------------------------------------------------- scripts */

function defaultScriptName() {
  const names = new Set((state.scripts || []).map(s => s.name));
  let n = 1;
  while (names.has(`新脚本 ${n}`)) n++;
  return `新脚本 ${n}`;
}

async function openNewScriptModal() {
  const body = el('div');
  body.append(el('p', null, '创建一个新脚本。默认是空白脚本，也可以勾选下方选项载入内置示例剧情。'));
  body.append(el('label', { class: 'field-label' }, '脚本名称'));
  const nameInput = el('input', { type: 'text', value: defaultScriptName(), placeholder: '例如：主线剧情' });
  body.append(nameInput);
  const exampleCheck = el('input', { type: 'checkbox' });
  body.append(el('label', { class: 'item-check', style: { marginTop: '12px' } }, exampleCheck, '载入示例脚本（5 个节点 + 道具 / 曲库 / 成就示例）'));
  const bodyWrap = el('div');
  bodyWrap.append(body);
  let busy = false;
  const createBtn = el('button', { class: 'btn primary' }, '创建脚本');
  createBtn.addEventListener('click', async () => {
    if (busy) return;
    const name = nameInput.value.trim();
    if (!name) { toast('请输入脚本名称', 'err'); nameInput.focus(); return; }
    busy = true;
    createBtn.disabled = true;
    const endActivity = beginActivity('正在创建脚本…');
    try {
      if (state.loaded) {
        await saveWorkspaceNow();
        saveActiveTabSnapshot();
      } else {
        cancelScheduledWorkspaceSave();
      }
      const id = await createScript({ name, example: exampleCheck.checked });
      await openCreatedScriptTab(id, name);
      closeModal();
      toast(exampleCheck.checked ? `已创建脚本「${name}」（含示例剧情）` : `已创建空白脚本「${name}」`, 'ok');
    } catch (err) {
      toast(`新建脚本失败：${err.message}`, 'err');
      createBtn.disabled = false;
      busy = false;
    } finally {
      endActivity();
    }
  });
  openModal({
    title: '新建脚本',
    body: bodyWrap,
    buttons: [
      el('button', { class: 'btn ghost', on: { click: closeModal } }, '取消'),
      createBtn,
    ],
  });
  setTimeout(() => { nameInput.focus(); nameInput.select(); }, 0);
}

async function openOpenScriptModal() {
  let info;
  try {
    info = await listScripts();
  } catch (err) {
    toast(`读取脚本列表失败：${err.message}`, 'err');
    return;
  }
  state.scripts = info.scripts;
  const body = el('div');
  body.append(el('p', null, '选择一个脚本打开；也可以从本地脚本文件夹导入为新脚本。'));
  const list = el('div', { class: 'script-list' });
  const scripts = [...info.scripts].sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  if (!scripts.length) {
    list.append(el('div', { class: 'empty-list' }, '还没有脚本，先新建一个吧。'));
  }
  const doOpen = async (id, name) => {
    if (state.currentScriptId === id) {
      closeModal();
      toast(`脚本「${state.scriptName}」已在当前标签页`, 'ok');
      return;
    }
    const endActivity = beginActivity('正在打开脚本…');
    try {
      await openScriptTab(id, { name });
      closeModal();
      toast(`已打开脚本「${state.scriptName}」`, 'ok');
    } catch (err) {
      toast(`打开脚本失败：${err.message}`, 'err');
    } finally {
      endActivity();
    }
  };
  const doRename = (item) => {
    const body = el('div');
    body.append(el('p', null, '修改脚本名称（脚本 id 不变）。'));
    body.append(el('label', { class: 'field-label' }, '脚本名称'));
    const input = el('input', { type: 'text', value: item.name || '' });
    body.append(input);
    let busy = false;
    const saveBtn = el('button', { class: 'btn primary' }, '保存');
    saveBtn.addEventListener('click', async () => {
      if (busy) return;
      const name = input.value.trim();
      if (!name) { toast('请输入脚本名称', 'err'); input.focus(); return; }
      if (name === item.name) { closeModal(); await openOpenScriptModal(); return; }
      busy = true;
      saveBtn.disabled = true;
      try {
        await renameScript(item.id, name);
        closeModal();
        toast(`已重命名脚本「${name}」`, 'ok');
        await openOpenScriptModal();
      } catch (err) {
        toast(`重命名脚本失败：${err.message}`, 'err');
        saveBtn.disabled = false;
        busy = false;
      }
    });
    openModal({
      title: '重命名脚本',
      body,
      buttons: [
        el('button', { class: 'btn ghost', on: { click: () => { closeModal(); openOpenScriptModal(); } } }, '取消'),
        saveBtn,
      ],
    });
    setTimeout(() => { input.focus(); input.select(); }, 0);
  };
  const doDelete = async (item) => {
    const ok = await askConfirm('删除脚本', `确定要删除脚本「${item.name}」吗？脚本目录里的道具、音乐、成就数据也会一起被移除；删除后会进入「最近删除」，可以在打开脚本面板里恢复（浏览器模式最多保留 10 条）。`, '删除', true);
    if (!ok) return;
    try {
      const wasActive = state.currentScriptId === item.id;
      if (wasActive) cancelScheduledWorkspaceSave();
      await deleteScript(item.id);
      toast(`已删除脚本「${item.name}」`, 'ok');
      closeModal();
      await afterScriptDeleted(item.id, wasActive);
      await openOpenScriptModal();
    } catch (err) {
      toast(`删除脚本失败：${err.message}`, 'err');
    }
  };
  for (const item of scripts) {
    const active = item.id === state.currentScriptId;
    const opened = state.openScripts.some(t => t.id === item.id);
    const row = el('div', { class: 'script-row' + (active ? ' active' : '') });
    const infoCol = el('div', { class: 'script-info' });
    const title = el('div', { class: 'script-name' }, item.name,
      active
        ? el('span', { class: 'pill ok', style: { marginLeft: '8px' } }, '当前')
        : (opened ? el('span', { class: 'pill', style: { marginLeft: '8px' } }, '已打开') : null));
    const metaParts = [`${item.nodeCount ?? 0} 节点`];
    if (item.updatedAt) metaParts.push(`更新于 ${String(item.updatedAt).replace('T', ' ').slice(0, 19)}`);
    infoCol.append(title, el('div', { class: 'script-meta' }, metaParts.join(' · ')));
    const actions = el('div', { class: 'script-actions' });
    const openBtn = el('button', { class: 'btn small' + (active ? '' : ' primary') }, active ? '当前' : (opened ? '切换' : '打开'));
    openBtn.addEventListener('click', () => doOpen(item.id, item.name));
    const renameBtn = el('button', { class: 'btn small' }, '重命名');
    renameBtn.addEventListener('click', () => doRename(item));
    const delBtn = el('button', { class: 'btn small danger' }, '删除');
    delBtn.addEventListener('click', () => doDelete(item));
    actions.append(openBtn, renameBtn, delBtn);
    row.append(infoCol, actions);
    list.append(row);
  }
  body.append(list);
  let trashItems = [];
  try { trashItems = await listScriptTrash(); } catch (err) { trashItems = []; }
  if (trashItems.length) {
    body.append(el('label', { class: 'field-label' }, '最近删除'));
    const trashList = el('div', { class: 'script-list' });
    const doRestore = async (item) => {
      const endActivity = beginActivity('正在恢复脚本…');
      try {
        const restored = await restoreScript(item.trashName);
        closeModal();
        toast(`已恢复脚本「${restored.name || item.name}」`, 'ok');
        if (restored.id) {
          await openScriptTab(restored.id, { name: restored.name || item.name });
          closeModal();
        } else {
          await openOpenScriptModal();
        }
      } catch (err) {
        toast(`恢复脚本失败：${err.message}`, 'err');
      } finally {
        endActivity();
      }
    };
    for (const item of trashItems) {
      const row = el('div', { class: 'script-row' });
      const infoCol = el('div', { class: 'script-info' });
      infoCol.append(
        el('div', { class: 'script-name' }, item.name || item.id),
        el('div', { class: 'script-meta' }, `${item.nodeCount ?? 0} 节点` + (item.deletedAt ? ` · 删除于 ${String(item.deletedAt).replace('T', ' ').slice(0, 19)}` : '')),
      );
      const actions = el('div', { class: 'script-actions' });
      const restoreBtn = el('button', { class: 'btn small' }, '恢复');
      restoreBtn.addEventListener('click', () => doRestore(item));
      actions.append(restoreBtn);
      row.append(infoCol, actions);
      trashList.append(row);
    }
    body.append(trashList);
  }
  body.append(el('label', { class: 'field-label' }, '从脚本文件夹导入为新脚本'));
  const fileInput = el('input', {
    class: 'file-picker-input',
    type: 'file',
    webkitdirectory: '',
    multiple: '',
    'aria-label': '选择脚本文件夹',
  });
  const fileName = el('span', { class: 'file-picker-name' }, '未选择文件夹');
  const filePicker = el('div', { class: 'file-picker' },
    el('label', { class: 'btn file-picker-button' },
      el('span', { class: 'css-icon icon-import', 'aria-hidden': 'true' }),
      el('span', null, '选择脚本文件夹'),
      fileInput,
    ),
    fileName,
  );
  fileInput.addEventListener('change', async () => {
    const files = fileInput.files;
    if (!files || !files.length) return;
    const { folderName } = collectFolderFiles(files);
    fileName.textContent = folderName || `${files.length} 个文件`;
    const endActivity = beginActivity('正在导入脚本…');
    try {
      const name = await importScriptBundleFolder(files);
      closeModal();
      toast(`已从脚本文件夹导入新脚本「${name}」`, 'ok');
    } catch (err) {
      toast(`导入失败：${err.message}`, 'err');
      fileInput.value = '';
    } finally {
      endActivity();
    }
  });
  body.append(filePicker);
  const bodyWrap = el('div');
  bodyWrap.append(body);
  openModal({
    title: '打开脚本',
    body: bodyWrap,
    wide: true,
    buttons: [el('button', { class: 'btn ghost', on: { click: closeModal } }, '关闭')],
  });
}

/* --------------------------------------------------------- preview */

function stopPreviewTimer() {
  if (state.preview.timer) {
    clearInterval(state.preview.timer);
    state.preview.timer = null;
  }
  state.preview = { timer: null };
}

function extractDirectiveInfo(raw) {
  const info = { fg: null, bg: null, align: null, stc: 31, sts: 186, directives: [], parameter: false };
  const re = /[#@]\(([^)]*)\)/g;
  let m;
  while ((m = re.exec(raw))) {
    info.directives.push(m[0]);
    const parts = m[1].split(',').map(s => s.trim());
    const name = parts[0];
    if (name === 'fcl' && parts.length >= 4) info.fg = `rgb(${parts[1]},${parts[2]},${parts[3]})`;
    else if (name === 'bcl' && parts.length >= 4) info.bg = `rgb(${parts[1]},${parts[2]},${parts[3]})`;
    else if (name === 'stl' && parts.length >= 2) info.align = parts[1] === 'l' ? 'left' : parts[1] === 'm' ? 'center' : parts[1] === 'r' ? 'right' : null;
    else if (name === 'stc' && parts.length >= 2) info.stc = Number(parts[1]) || 0;
    else if (name === 'sts' && parts.length >= 2) info.sts = Number(parts[1]) || 0;
  }
  return info;
}

function buildPreviewTokens(raw, code, parLookup) {
  const contentTokens = flattenRawTokens(raw);
  const codeTokens = codeTokenList(code);
  const legacyValue = typeof parLookup === 'string' ? parLookup : null;
  return contentTokens.map((content, i) => {
    let ch = content;
    const py = codeTokens[i] ?? ' ';
    if (legacyValue !== null) {
      if (content === 'parameter') ch = legacyValue;
    } else if (typeof parLookup === 'function') {
      const parVar = parDirectiveVarName(content);
      if (parVar !== null) {
        const value = parLookup(parVar);
        if (value !== null && value !== undefined) ch = String(value);
      } else if (content === 'parameter') {
        const value = parLookup('parameter');
        if (value !== null && value !== undefined) ch = String(value);
      }
    }
    return { ch, py };
  });
}

function buildPreviewSteps(tokens, pinyinMode) {
  const steps = [];
  if (!pinyinMode) {
    const chars = Array.from(tokens.map(t => String(t.ch ?? '')).join(''));
    let text = '';
    for (const ch of chars) {
      text += ch;
      steps.push({ text });
    }
    return steps;
  }
  let prefix = '';
  for (const t of tokens) {
    const ch = String(t.ch ?? '');
    if (!ch) continue;
    const rawPy = String(t.py ?? '');
    const py = rawPy && rawPy.trim() && rawPy !== ch ? rawPy : '';
    for (let k = 1; k <= py.length; k++) steps.push({ text: prefix + py.slice(0, k) });
    steps.push({ text: prefix + ch });
    prefix += ch;
  }
  return steps;
}

function openPreviewModal() {
  const id = state.selectedId;
  const node = id ? getNode(id) : null;
  if (!id || !node) { toast('请先选中一个节点', 'err'); return; }
  stopPreviewTimer();
  const pinyinMode = featureEnabled('pinyin');
  const segments = [];
  if (Array.isArray(node.text)) {
    for (let p = 0; p < Math.floor(node.text.length / 2); p++) {
      segments.push({ label: `正文 · 段落 ${p + 1}`, raw: String(node.text[2 * p] ?? ''), code: String(node.text[2 * p + 1] ?? '') });
    }
  }
  if (Array.isArray(node.random_texts)) {
    node.random_texts.forEach((rt, ri) => {
      if (rt && Array.isArray(rt.text)) {
        for (let p = 0; p < Math.floor(rt.text.length / 2); p++) {
          segments.push({
            label: `随机 ${ri + 1}${rt.condition ? ` [${rt.condition}]` : ''} · 段落 ${p + 1}`,
            raw: String(rt.text[2 * p] ?? ''),
            code: String(rt.text[2 * p + 1] ?? ''),
          });
        }
      }
    });
  }
  const parVars = collectParDirectiveVars(nodeTextSnippets(node));
  const body = el('div');
  body.append(el('div', { class: 'preview-meta' },
    el('span', null, `节点：${id}`),
    Array.isArray(node.choices) && node.choices.length ? el('span', null, `选项 ${node.choices.length} 条`) : el('span', null, '结局节点（无选项）'),
    parVars.length ? el('span', null, `变量占位：${parVars.join(', ')}`) : null,
    node.hide_bar ? el('span', null, 'hide_bar') : null,
    el('span', null, pinyinMode ? '输出：拼音 + 分词' : '输出：打字机（逐字）'),
  ));
  if (!segments.length) {
    body.append(el('div', { class: 'empty-list' }, '这个节点没有可预览的正文段落。'));
    openModal({
      title: `预览 · ${id}`,
      body,
      wide: true,
      buttons: [el('button', { class: 'btn primary', on: { click: closeModal } }, '关闭')],
    });
    return;
  }
  const segSelect = el('select');
  segments.forEach((s, i) => segSelect.append(el('option', { value: String(i) }, s.label)));
  const firstVisible = segments.findIndex(s => flattenRawTokens(s.raw).some(t => String(t).trim()));
  if (firstVisible > 0) segSelect.value = String(firstVisible);
  const parInputs = new Map();
  const parLookup = (name) => {
    if (parInputs.has(name)) return parInputs.get(name).value;
    const info = state.varMeta[name];
    return info && info.initial ? String(info.initial) : `（${name}）`;
  };
  const parFieldLabels = parVars.map(name => {
    const input = el('input', {
      type: 'text',
      value: state.varMeta[name]?.initial || '',
      placeholder: `#(par,${name}) 的值`,
      style: { width: '110px' },
    });
    parInputs.set(name, input);
    input.addEventListener('input', () => {
      const seg = segments[Number(segSelect.value || 0)];
      tokens = buildPreviewTokens(seg.raw, seg.code, parLookup);
      rebuildSteps();
      renderLine();
    });
    return el('label', { class: 'muted small' }, ` ${name} `, input);
  });
  const alignSel = opts([
    { value: 'left', label: '左对齐' },
    { value: 'center', label: '居中' },
    { value: 'right', label: '右对齐' },
  ], 'left');
  const speedInput = el('input', { type: 'number', min: '0', max: '500', step: '5', value: '31', style: { width: '70px' } });
  const controls = el('div', { class: 'preview-controls' });
  controls.append(
    el('label', { class: 'muted small' }, '段落 ', segSelect),
    ...parFieldLabels,
    el('label', { class: 'muted small' }, '速度(ms) ', speedInput),
    el('button', { class: 'btn small', id: 'btnPrevPlay' }, '▶ 重新播放'),
    el('button', { class: 'btn small', id: 'btnPrevAll' }, '全部显示'),
  );
  const line = el('div', { class: 'preview-line' });
  const metaLine = el('div', { class: 'preview-meta' });
  const rawLine = el('div', { class: 'muted small', style: { fontFamily: 'var(--vs-mono)', whiteSpace: 'pre-wrap', wordBreak: 'break-all', marginTop: '8px' } });
  body.append(controls, line, metaLine, rawLine);
  let tokens = [];
  let steps = [];
  let shown = 0;
  const renderLine = () => {
    line.textContent = '';
    if (!steps.length) return;
    if (shown === null) {
      line.textContent = tokens.map(t => String(t.ch ?? '')).join('');
      return;
    }
    const idx = Math.max(0, Math.min(steps.length, Number(shown) || 0));
    if (idx <= 0) return;
    line.textContent = steps[idx - 1].text;
  };
  const rebuildSteps = () => {
    steps = buildPreviewSteps(tokens, pinyinMode);
    if (shown !== null) shown = Math.min(Number(shown) || 0, steps.length);
  };
  const applySegment = () => {
    stopPreviewTimer();
    const seg = segments[Number(segSelect.value || 0)];
    const info = extractDirectiveInfo(seg.raw);
    tokens = buildPreviewTokens(seg.raw, seg.code, parLookup);
    rebuildSteps();
    if (info.align) alignSel.value = info.align;
    speedInput.value = String(info.stc || 0);
    line.style.color = info.fg || '#f7f7f7';
    line.style.background = info.bg || '#080808';
    line.style.textAlign = alignSel.value;
    metaLine.textContent = '';
    metaLine.append(
      el('span', null, `前景 ${info.fg || '默认'}`),
      el('span', null, `背景 ${info.bg || '默认'}`),
      el('span', null, `对齐 ${alignSel.value}`),
      el('span', null, `逐字 ${info.stc}ms · 句停顿 ${info.sts}ms`),
      el('span', null, pinyinMode ? '拼音 + 分词：先拼音后分词' : '打字机：逐字显示'),
      el('span', null, `指令：${info.directives.length ? info.directives.join(' ') : '无'}`),
    );
    rawLine.textContent = seg.raw;
    shown = null;
    renderLine();
  };
  segSelect.addEventListener('change', applySegment);
  alignSel.addEventListener('change', () => { line.style.textAlign = alignSel.value; });
  const playBtn = controls.querySelector('#btnPrevPlay');
  const allBtn = controls.querySelector('#btnPrevAll');
  const play = () => {
    stopPreviewTimer();
    shown = 0;
    renderLine();
    const delay = clamp(Number(speedInput.value) || 0, 0, 1000);
    state.preview.timer = setInterval(() => {
      if (shown >= steps.length) {
        stopPreviewTimer();
        shown = null;
        renderLine();
        return;
      }
      shown++;
      renderLine();
    }, Math.max(1, delay));
  };
  playBtn.addEventListener('click', play);
  allBtn.addEventListener('click', () => {
    stopPreviewTimer();
    shown = null;
    renderLine();
  });
  const scrollWrap = el('div');
  scrollWrap.append(body);
  openModal({
    title: `预览 · ${id}`,
    body: scrollWrap,
    wide: true,
    onClose: () => stopPreviewTimer(),
    buttons: [el('button', { class: 'btn primary', on: { click: closeModal } }, '关闭')],
  });
  applySegment();
}

/* --------------------------------------------------------- find box */

function openFind() {
  const box = $('#findBox');
  box.classList.remove('hidden');
  const input = $('#findInput');
  input.focus();
  input.select();
  renderFindResults(input.value || '');
}

function closeFind() {
  $('#findBox').classList.add('hidden');
}

function selectSearchHit(id) {
  if (!getNode(id)) return;
  state.searchHits = new Set([id]);
  switchTab('tree');
  renderTree();
  selectNode(id, { center: true });
  setTimeout(() => {
    state.searchHits.clear();
    setSelectionClasses();
  }, 1800);
  closeFind();
}

function setFindReplaceInfo(text) {
  const info = $('#findReplaceInfo');
  if (info) info.textContent = text || '';
}

function nodeSearchHaystack(node) {
  if (!node) return '';
  const parts = [nodeTextPreview(node, 400)];
  if (Array.isArray(node.random_texts)) {
    for (const rt of node.random_texts) {
      if (rt && Array.isArray(rt.text)) {
        for (let i = 0; i + 1 < rt.text.length; i += 2) parts.push(String(rt.text[i] ?? ''));
      }
    }
  }
  if (Array.isArray(node.choices)) {
    for (const c of node.choices) {
      if (c && typeof c === 'object') {
        if (c.text) parts.push(String(c.text));
        if (c.condition) parts.push(String(c.condition));
      }
    }
  }
  return parts.join('\n');
}

function renderFindResults(query) {
  const wrap = $('#findResults');
  wrap.textContent = '';
  const q = String(query || '').trim().toLowerCase();
  const results = [];
  for (const [id, node] of Object.entries(state.data.nodes || {})) {
    if (!node) continue;
    const preview = nodeTextPreview(node, 120);
    const hay = `${id}\n${nodeSearchHaystack(node)}`.toLowerCase();
    if (!q || hay.includes(q)) results.push({ id, preview });
    if (results.length >= 40) break;
  }
  setFindReplaceInfo(q ? `找到 ${results.length}${results.length >= 40 ? '+' : ''} 个匹配节点` : '');
  if (!results.length) {
    wrap.append(el('div', { class: 'find-item muted' }, '没有匹配的节点'));
    return;
  }
  for (const r of results) {
    const item = el('div', { class: 'find-item' },
      el('div', { class: 'fi-id' }, r.id),
      el('div', { class: 'fi-text' }, r.preview || '(无正文)'),
    );
    item.addEventListener('click', () => selectSearchHit(r.id));
    wrap.append(item);
  }
}

function replaceStringAll(str, find, replacement, caseSensitive) {
  const raw = String(str ?? '');
  const needle = caseSensitive ? find : find.toLowerCase();
  if (!needle) return { text: raw, count: 0 };
  const hay = caseSensitive ? raw : raw.toLowerCase();
  if (!hay.includes(needle)) return { text: raw, count: 0 };
  let out = '';
  let pos = 0;
  let count = 0;
  while (true) {
    const idx = hay.indexOf(needle, pos);
    if (idx < 0) { out += raw.slice(pos); break; }
    out += raw.slice(pos, idx) + replacement;
    pos = idx + needle.length;
    count++;
  }
  return { text: out, count };
}

function replaceFirstInString(str, find, replacement, caseSensitive) {
  const raw = String(str ?? '');
  const needle = caseSensitive ? find : find.toLowerCase();
  if (!needle) return { text: raw, count: 0 };
  const hay = caseSensitive ? raw : raw.toLowerCase();
  const idx = hay.indexOf(needle);
  if (idx < 0) return { text: raw, count: 0 };
  return { text: raw.slice(0, idx) + replacement + raw.slice(idx + needle.length), count: 1 };
}

function replaceInTextPairs(arr, find, replacement, caseSensitive) {
  if (!Array.isArray(arr)) return 0;
  let count = 0;
  for (let i = 0; i + 1 < arr.length; i += 2) {
    const raw = String(arr[i] ?? '');
    if (!raw) continue;
    const r = replaceStringAll(raw, find, replacement, caseSensitive);
    if (!r.count) continue;
    arr[i] = r.text;
    arr[i + 1] = '';
    count += r.count;
  }
  return count;
}

function replaceFirstInTextPairs(arr, find, replacement, caseSensitive) {
  if (!Array.isArray(arr)) return 0;
  for (let i = 0; i + 1 < arr.length; i += 2) {
    const raw = String(arr[i] ?? '');
    if (!raw) continue;
    const r = replaceFirstInString(raw, find, replacement, caseSensitive);
    if (!r.count) continue;
    arr[i] = r.text;
    arr[i + 1] = '';
    return 1;
  }
  return 0;
}

async function replaceAllInPlot(find, replacement, opts = {}) {
  const needle = String(find || '');
  if (!needle) { toast('请输入要查找的内容', 'err'); return 0; }
  const ok = await flushWholeDrafts();
  if (!ok) return 0;
  const rep = String(replacement ?? '');
  const caseSensitive = Boolean(opts.caseSensitive);
  let total = 0;
  let touchedNodes = 0;
  for (const node of Object.values(state.data.nodes || {})) {
    if (!node) continue;
    let nodeCount = 0;
    nodeCount += replaceInTextPairs(node.text, needle, rep, caseSensitive);
    if (Array.isArray(node.random_texts)) {
      for (const rt of node.random_texts) {
        if (rt) nodeCount += replaceInTextPairs(rt.text, needle, rep, caseSensitive);
      }
    }
    if (Array.isArray(node.choices)) {
      for (const c of node.choices) {
        if (c && typeof c.text === 'string') {
          const r = replaceStringAll(c.text, needle, rep, caseSensitive);
          if (r.count) { c.text = r.text; nodeCount += r.count; }
        }
      }
    }
    if (nodeCount) { total += nodeCount; touchedNodes++; }
  }
  if (!total) {
    setFindReplaceInfo(`没有找到「${needle}」`);
    toast('没有找到匹配内容', 'err');
    return 0;
  }
  markDirty('全部替换');
  scheduleTreeRender();
  scheduleValidate();
  rerenderInspector();
  renderFindResults($('#findInput') ? ($('#findInput').value || '') : '');
  setFindReplaceInfo(`已替换 ${total} 处（${touchedNodes} 个节点）`);
  toast(`已替换 ${total} 处`, 'ok');
  setStatus(`已替换 ${total} 处（${touchedNodes} 个节点）`);
  return total;
}

async function replaceInSelectedNode(find, replacement, opts = {}) {
  const needle = String(find || '');
  if (!needle) { toast('请输入要查找的内容', 'err'); return 0; }
  const id = state.selectedId;
  if (!id || !getNode(id)) { toast('先选中一个节点', 'err'); return 0; }
  const ok = await flushWholeDrafts();
  if (!ok) return 0;
  const node = getNode(id);
  if (!node) return 0;
  const rep = String(replacement ?? '');
  const caseSensitive = Boolean(opts.caseSensitive);
  let replaced = replaceFirstInTextPairs(node.text, needle, rep, caseSensitive);
  if (!replaced && Array.isArray(node.random_texts)) {
    for (const rt of node.random_texts) {
      if (!rt) continue;
      replaced = replaceFirstInTextPairs(rt.text, needle, rep, caseSensitive);
      if (replaced) break;
    }
  }
  if (!replaced && Array.isArray(node.choices)) {
    for (const c of node.choices) {
      if (!c || typeof c.text !== 'string') continue;
      const r = replaceFirstInString(c.text, needle, rep, caseSensitive);
      if (r.count) { c.text = r.text; replaced = 1; break; }
    }
  }
  if (!replaced) {
    setFindReplaceInfo(`当前节点「${id}」没有找到「${needle}」`);
    toast('当前节点没有找到匹配内容', 'err');
    return 0;
  }
  markDirty('替换文本');
  scheduleTreeRender();
  scheduleValidate();
  rerenderInspector();
  renderFindResults($('#findInput') ? ($('#findInput').value || '') : '');
  setFindReplaceInfo(`已在 ${id} 替换 1 处`);
  toast(`已在 ${id} 替换 1 处`, 'ok');
  return 1;
}

/* --------------------------------------------------------- custom select & combobox */

let vsPopup = null;

function vsClosePopup() {
  if (!vsPopup) return;
  const cur = vsPopup;
  vsPopup = null;
  try { if (cur.cleanup) cur.cleanup(); } catch (e) { /* ignore */ }
  if (cur.menu && cur.menu.parentNode) cur.menu.remove();
  if (cur.wrapper) cur.wrapper.classList.remove('open');
  if (cur.trigger) cur.trigger.setAttribute('aria-expanded', 'false');
  if (cur.kind === 'combo' && cur.anchor) cur.anchor.classList.remove('vs-combo-open');
}

function vsPositionPopup(menu, anchorRect, opts = {}) {
  const margin = 8;
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const minW = opts.minWidth ?? 140;
  const cap = opts.maxHeight ?? 320;
  let width = Math.max(anchorRect.width, minW);
  width = Math.min(width, Math.max(80, vw - margin * 2));
  menu.style.width = `${Math.round(width)}px`;
  menu.style.maxHeight = 'none';
  const fullH = Math.max(menu.scrollHeight, 28);
  const below = vh - anchorRect.bottom - margin - 4;
  const above = anchorRect.top - margin - 4;
  let openUp = Boolean(opts.preferUp);
  if (!openUp && below < Math.min(fullH, cap) && above > below) openUp = true;
  const avail = Math.max(64, openUp ? above : below);
  const maxH = Math.max(64, Math.min(cap, avail));
  const finalH = Math.min(fullH, maxH);
  menu.style.maxHeight = `${Math.round(maxH)}px`;
  let left = clamp(anchorRect.left, margin, Math.max(margin, vw - width - margin));
  let top = openUp ? anchorRect.top - finalH - 4 : anchorRect.bottom + 4;
  if (top < margin) top = margin;
  if (top + finalH > vh - margin) top = Math.max(margin, vh - margin - finalH);
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;
}

function vsAttachPopupDismiss(menu, anchor, closeFn) {
  const onPointerDown = (e) => {
    if (menu.contains(e.target) || (anchor && anchor.contains(e.target))) return;
    closeFn();
  };
  const onScroll = (e) => {
    if (e.target && menu.contains(e.target)) return;
    closeFn();
  };
  const onResize = () => closeFn();
  document.addEventListener('pointerdown', onPointerDown, true);
  document.addEventListener('scroll', onScroll, true);
  window.addEventListener('resize', onResize);
  return () => {
    document.removeEventListener('pointerdown', onPointerDown, true);
    document.removeEventListener('scroll', onScroll, true);
    window.removeEventListener('resize', onResize);
  };
}

function vsBuildMenuItem({ label, selected, mono, onPick, onHover, tooltip }) {
  const attrs = {
    type: 'button',
    class: 'vs-dropdown-item' + (selected ? ' is-selected' : '') + (mono ? ' is-mono' : ''),
    role: 'option',
    'aria-selected': selected ? 'true' : 'false',
  };
  if (tooltip) attrs['data-tooltip-title'] = tooltip;
  const btn = el('button', attrs);
  const text = el('span', { class: 'vs-dd-label' }, label);
  const check = el('span', { class: 'vs-dd-check', 'aria-hidden': 'true' });
  btn.append(text, check);
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  btn.addEventListener('mouseenter', () => { if (onHover) onHover(); });
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    if (onPick) onPick();
  });
  return btn;
}

function vsSyncSelectLabel(sel, wrapper) {
  const trigger = wrapper.querySelector('.vs-select-trigger');
  const label = wrapper.querySelector('.vs-select-label');
  if (!trigger || !label) return;
  const opt = sel.options[sel.selectedIndex];
  const text = opt ? (opt.textContent || opt.label || opt.value || '') : '';
  label.textContent = text || '\u00a0';
  trigger.disabled = Boolean(sel.disabled);
  wrapper.classList.toggle('is-disabled', Boolean(sel.disabled));
  const title = sel.getAttribute('data-tooltip-title') || sel.getAttribute('title');
  if (title) trigger.setAttribute('data-tooltip-title', title);
  else trigger.removeAttribute('data-tooltip-title');
  trigger.removeAttribute('title');
  const aria = sel.getAttribute('aria-label');
  if (aria) trigger.setAttribute('aria-label', aria);
  const copied = wrapper._vsCopiedClasses || new Set();
  for (const c of Array.from(copied)) {
    if (!sel.classList.contains(c)) {
      wrapper.classList.remove(c);
      copied.delete(c);
    }
  }
  for (const c of Array.from(sel.classList)) {
    if (!wrapper.classList.contains(c)) wrapper.classList.add(c);
    copied.add(c);
  }
  wrapper._vsCopiedClasses = copied;
}

function vsPatchSelectProps(sel, sync) {
  for (const prop of ['value', 'disabled']) {
    const desc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, prop);
    if (!desc || !desc.get || !desc.set) continue;
    try {
      Object.defineProperty(sel, prop, {
        configurable: true,
        enumerable: desc.enumerable,
        get() { return desc.get.call(sel); },
        set(v) { desc.set.call(sel, v); sync(); },
      });
    } catch (e) { /* ignore */ }
  }
}

function vsEnsureSelectReady(sel) {
  sel.dispatchEvent(new Event('mousedown', { bubbles: false }));
  sel.dispatchEvent(new Event('focus', { bubbles: false }));
}

function vsOpenSelectMenu(sel, wrapper, trigger) {
  vsClosePopup();
  vsEnsureSelectReady(sel);
  vsSyncSelectLabel(sel, wrapper);
  if (sel.disabled) return;
  const entries = [];
  for (const child of Array.from(sel.children)) {
    if (child.tagName === 'OPTION') {
      if (!child.disabled) entries.push({ type: 'option', opt: child });
    } else if (child.tagName === 'OPTGROUP') {
      const options = Array.from(child.children).filter(o => o.tagName === 'OPTION' && !o.disabled);
      if (!options.length) continue;
      entries.push({ type: 'group', label: child.label || '' });
      for (const opt of options) entries.push({ type: 'option', opt });
    }
  }
  const menu = el('div', { class: 'vs-dropdown vs-select-menu', role: 'listbox' });
  const items = [];
  let selectedIdx = -1;
  const popup = { kind: 'select', anchor: trigger, wrapper, menu, items, active: -1 };
  function setActive(i, scroll = true) {
    if (!items.length) { popup.active = -1; return; }
    i = clamp(i, 0, items.length - 1);
    items.forEach((it, idx) => it.item.classList.toggle('is-active', idx === i));
    popup.active = i;
    if (!scroll || !menu.isConnected) return;
    const elItem = items[i].item;
    const mr = menu.getBoundingClientRect();
    const ir = elItem.getBoundingClientRect();
    if (ir.top < mr.top + 4) menu.scrollTop -= (mr.top + 4 - ir.top);
    else if (ir.bottom > mr.bottom - 4) menu.scrollTop += (ir.bottom - mr.bottom + 4);
  }
  for (const entry of entries) {
    if (entry.type === 'group') {
      menu.append(el('div', { class: 'vs-dropdown-group' }, entry.label));
      continue;
    }
    const opt = entry.opt;
    const idx = items.length;
    const isSel = opt.selected || (sel.selectedIndex >= 0 && opt === sel.options[sel.selectedIndex]);
    if (isSel) selectedIdx = idx;
    const item = vsBuildMenuItem({
      label: opt.textContent || opt.label || opt.value || '',
      selected: isSel,
      onHover: () => setActive(idx, false),
      onPick: () => vsPickSelectOption(sel, wrapper, trigger, opt.value),
    });
    items.push({ opt, item, value: opt.value });
    menu.append(item);
  }
  if (!items.length) return;
  document.body.append(menu);
  wrapper.classList.add('open');
  trigger.setAttribute('aria-expanded', 'true');
  vsPositionPopup(menu, trigger.getBoundingClientRect(), { minWidth: 140 });
  setActive(selectedIdx >= 0 ? selectedIdx : 0, true);
  popup.move = (delta) => {
    if (!items.length) return;
    const next = popup.active < 0 ? 0 : (popup.active + delta + items.length) % items.length;
    setActive(next, true);
  };
  popup.chooseActive = () => {
    if (popup.active >= 0 && items[popup.active]) items[popup.active].item.click();
  };
  vsPopup = popup;
  popup.cleanup = vsAttachPopupDismiss(menu, trigger, vsClosePopup);
}

function vsPickSelectOption(sel, wrapper, trigger, value) {
  const prev = sel.value;
  sel.value = value;
  vsClosePopup();
  if (sel.value !== prev) {
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  }
  try { trigger.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
}

function vsHandleSelectKey(sel, wrapper, trigger, e) {
  if (sel.disabled) return;
  const open = vsPopup && vsPopup.kind === 'select' && vsPopup.anchor === trigger;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    e.stopPropagation();
    if (!open) { vsOpenSelectMenu(sel, wrapper, trigger); return; }
    vsPopup.move(e.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    e.stopPropagation();
    if (!open) vsOpenSelectMenu(sel, wrapper, trigger);
    else if (vsPopup.chooseActive) vsPopup.chooseActive();
    return;
  }
  if (e.key === 'Escape') {
    if (open) {
      e.preventDefault();
      e.stopPropagation();
      vsClosePopup();
    }
    return;
  }
  if (e.key === 'Home' || e.key === 'End') {
    if (open) {
      e.preventDefault();
      e.stopPropagation();
      vsPopup.move(e.key === 'Home' ? -9999 : 9999);
    }
    return;
  }
  if (e.key === 'Tab' && open) vsClosePopup();
}

function enhanceSelect(sel) {
  if (!sel || sel.dataset.vsEnhanced === '1') return;
  if (!sel.parentNode || sel.closest('.vs-select')) {
    sel.dataset.vsEnhanced = '1';
    return;
  }
  sel.dataset.vsEnhanced = '1';
  const wrapper = el('span', { class: 'vs-select' });
  const trigger = el('button', {
    type: 'button',
    class: 'vs-select-trigger',
    'aria-haspopup': 'listbox',
    'aria-expanded': 'false',
  });
  const label = el('span', { class: 'vs-select-label' });
  const arrow = el('span', { class: 'vs-select-arrow', 'aria-hidden': 'true' });
  trigger.append(label, arrow);
  const parent = sel.parentNode;
  parent.insertBefore(wrapper, sel);
  wrapper.append(sel, trigger);
  sel.tabIndex = -1;
  sel.setAttribute('aria-hidden', 'true');
  wrapper.focus = (opts) => trigger.focus(opts);
  wrapper.select = () => trigger.focus();
  const sync = () => vsSyncSelectLabel(sel, wrapper);
  vsPatchSelectProps(sel, sync);
  sync();
  if (typeof MutationObserver !== 'undefined') {
    const mo = new MutationObserver(sync);
    mo.observe(sel, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['class', 'disabled', 'title', 'aria-label'],
    });
  }
  trigger.addEventListener('click', (e) => {
    e.preventDefault();
    if (sel.disabled) return;
    if (vsPopup && vsPopup.kind === 'select' && vsPopup.anchor === trigger) {
      vsClosePopup();
      return;
    }
    vsOpenSelectMenu(sel, wrapper, trigger);
  });
  trigger.addEventListener('keydown', (e) => vsHandleSelectKey(sel, wrapper, trigger, e));
  sel.addEventListener('focus', () => {
    if (document.activeElement === sel) {
      try { trigger.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  });
}

function vsOpenComboMenu(input, filterByValue) {
  const listId = input.dataset.vsList;
  const list = listId ? document.getElementById(listId) : null;
  if (!list) return;
  const all = [];
  const labels = new Map();
  for (const opt of Array.from(list.querySelectorAll('option'))) {
    const v = opt.value ?? opt.textContent ?? '';
    if (v && !all.includes(v)) {
      all.push(v);
      labels.set(v, opt.label || opt.textContent || v);
    }
  }
  const q = filterByValue ? String(input.value || '').trim().toLowerCase() : '';
  let values = all;
  if (q) {
    const exact = [];
    const starts = [];
    const contains = [];
    for (const v of all) {
      const lv = v.toLowerCase();
      const lab = String(labels.get(v) || '').toLowerCase();
      if (lv === q) exact.push(v);
      else if (lv.startsWith(q)) starts.push(v);
      else if (lab.startsWith(q)) starts.push(v);
      else if (lv.includes(q) || lab.includes(q)) contains.push(v);
    }
    const byLen = (a, b) => a.length - b.length || a.localeCompare(b);
    starts.sort(byLen);
    contains.sort(byLen);
    values = [...exact, ...starts, ...contains];
  }
  const existing = vsPopup && vsPopup.kind === 'combo' && vsPopup.anchor === input ? vsPopup : null;
  const prevActiveVal = existing && existing.active >= 0 && existing.items[existing.active]
    ? existing.items[existing.active].value : null;
  if (!values.length) {
    if (existing) vsClosePopup();
    return;
  }
  vsClosePopup();
  const menu = el('div', { class: 'vs-dropdown vs-combo-menu', role: 'listbox' });
  const items = [];
  const mono = listId === 'varNameList' || listId === 'nodeIdList';
  const popup = { kind: 'combo', anchor: input, menu, items, active: -1 };
  function setActive(i, scroll = true) {
    if (!items.length) { popup.active = -1; return; }
    i = clamp(i, 0, items.length - 1);
    items.forEach((it, idx) => it.item.classList.toggle('is-active', idx === i));
    popup.active = i;
    if (!scroll || !menu.isConnected) return;
    const elItem = items[i].item;
    const mr = menu.getBoundingClientRect();
    const ir = elItem.getBoundingClientRect();
    if (ir.top < mr.top + 4) menu.scrollTop -= (mr.top + 4 - ir.top);
    else if (ir.bottom > mr.bottom - 4) menu.scrollTop += (ir.bottom - mr.bottom + 4);
  }
  for (const value of values) {
    const idx = items.length;
    const display = labels.get(value) || value;
    const item = vsBuildMenuItem({
      label: display,
      tooltip: display,
      selected: value === input.value,
      mono,
      onHover: () => setActive(idx, false),
      onPick: () => vsPickComboValue(input, value),
    });
    items.push({ value, item });
    menu.append(item);
  }
  document.body.append(menu);
  input.classList.add('vs-combo-open');
  vsPositionPopup(menu, input.getBoundingClientRect(), { minWidth: 180, maxHeight: 240 });
  let active = 0;
  if (prevActiveVal) {
    const idx = items.findIndex(it => it.value === prevActiveVal);
    if (idx >= 0) active = idx;
  } else {
    const curIdx = items.findIndex(it => it.value === input.value);
    if (curIdx >= 0) active = curIdx;
  }
  setActive(active, true);
  popup.move = (delta) => {
    if (!items.length) return;
    const next = popup.active < 0 ? 0 : (popup.active + delta + items.length) % items.length;
    setActive(next, true);
  };
  popup.chooseActive = () => {
    if (popup.active >= 0 && items[popup.active]) items[popup.active].item.click();
  };
  vsPopup = popup;
  popup.cleanup = vsAttachPopupDismiss(menu, input, vsClosePopup);
}

let vsComboPicking = false;
function vsPickComboValue(input, value) {
  const changed = input.value !== value;
  vsComboPicking = true;
  try {
    if (changed) {
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }
  } finally {
    vsComboPicking = false;
  }
  vsClosePopup();
  try {
    input.focus({ preventScroll: true });
    const n = input.value.length;
    input.setSelectionRange(n, n);
  } catch (e) { /* ignore */ }
}

function vsHandleComboKey(input, e) {
  const open = vsPopup && vsPopup.kind === 'combo' && vsPopup.anchor === input;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    e.stopPropagation();
    if (!open) { vsOpenComboMenu(input, true); return; }
    vsPopup.move(e.key === 'ArrowDown' ? 1 : -1);
    return;
  }
  if (e.key === 'Enter') {
    if (open && vsPopup.active >= 0) {
      e.preventDefault();
      e.stopPropagation();
      vsPopup.chooseActive();
    }
    return;
  }
  if (e.key === 'Escape') {
    if (open) {
      e.preventDefault();
      e.stopPropagation();
      vsClosePopup();
    }
    return;
  }
  if (e.key === 'Tab' && open) vsClosePopup();
}

function enhanceComboInput(input) {
  if (!input || input.dataset.vsCombo === '1') return;
  const listId = input.getAttribute('list');
  if (!listId) return;
  input.dataset.vsCombo = '1';
  input.dataset.vsList = listId;
  input.removeAttribute('list');
  if (!input.hasAttribute('autocomplete')) input.setAttribute('autocomplete', 'off');
  input.addEventListener('click', (e) => {
    if (e.button !== 0 || input.disabled || input.readOnly) return;
    vsOpenComboMenu(input, false);
  });
  input.addEventListener('input', () => {
    if (vsComboPicking || input.disabled || input.readOnly) return;
    vsOpenComboMenu(input, true);
  });
  input.addEventListener('keydown', (e) => vsHandleComboKey(input, e));
}

function enhanceCustomControlTree(root) {
  if (!root || root.nodeType !== 1) return;
  if (root.matches('select')) enhanceSelect(root);
  else if (root.matches('input[list]')) enhanceComboInput(root);
  if (root.querySelectorAll) {
    for (const node of Array.from(root.querySelectorAll('select, input[list]'))) {
      if (node.matches('select')) enhanceSelect(node);
      else enhanceComboInput(node);
    }
  }
}

let vsControlsObserver = null;
function initCustomControls() {
  enhanceCustomControlTree(document.body);
  if (typeof MutationObserver === 'undefined' || vsControlsObserver) return;
  vsControlsObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      for (const node of Array.from(m.addedNodes)) {
        if (node.nodeType === 1) enhanceCustomControlTree(node);
      }
    }
  });
  vsControlsObserver.observe(document.body, { childList: true, subtree: true });
}

/* --------------------------------------------------------- datalists & refresh */

function refreshDatalists() {
  let nodeList = document.getElementById('nodeIdList');
  if (!nodeList) {
    nodeList = el('datalist', { id: 'nodeIdList' });
    document.body.append(nodeList);
  }
  nodeList.textContent = '';
  for (const id of nodeIds()) {
    const node = getNode(id);
    const preview = node ? nodeTextPreview(node, 24) : '';
    nodeList.append(el('option', { value: id, label: preview ? `${id} · ${preview}` : id }));
  }

  let itemListEl = document.getElementById('itemIdList');
  if (!itemListEl) {
    itemListEl = el('datalist', { id: 'itemIdList' });
    document.body.append(itemListEl);
  }
  itemListEl.textContent = '';
  for (const item of itemList()) {
    if (!item || typeof item.id !== 'string') continue;
    itemListEl.append(el('option', { value: item.id, label: `${item.name || item.id} [${item.id}]` }));
  }

  let varList = document.getElementById('varNameList');
  if (!varList) {
    varList = el('datalist', { id: 'varNameList' });
    document.body.append(varList);
  }
  varList.textContent = '';
  const names = new Set([...Object.keys(BUILTIN_VARS), ...analyzeVariables().byName.keys()]);
  for (const name of [...names].sort()) {
    const desc = (BUILTIN_VARS[name] && BUILTIN_VARS[name].desc) || state.varMeta[name]?.description || '';
    varList.append(el('option', { value: name, label: desc ? `${name} · ${desc}` : name }));
  }
}

function renderAllDerived() {
  refreshDatalists();
  updateChrome();
  updateSelInfo();
  if (panelShown('items')) renderItemsView();
  if (panelShown('music')) renderMusicView();
  if (panelShown('achievements')) renderAchievementsView();
  if (panelShown('variables')) refreshVarsView();
  if (panelShown('issues')) renderIssues();
  if (panelShown('agent') && typeof agentUpdateBusyUI === 'function') agentUpdateBusyUI();
  if (typeof window !== 'undefined' && window.PlotPluginUI && typeof window.PlotPluginUI.refresh === 'function') {
    try { window.PlotPluginUI.refresh(); } catch (err) { console.warn('[plugins] 刷新界面失败：', err); }
  }
}

/* --------------------------------------------------------- load plot */

function hasUnsavedChanges() {
  return Boolean(state.dirty || state.itemsDirty || state.musicDirty || state.achDirty || hasPendingWholeDrafts());
}

async function confirmDiscard(actionLabel) {
  if (!state.loaded || !hasUnsavedChanges()) return true;
  return askConfirm('有未保存的修改', `当前脚本还有未保存的修改，${actionLabel}会丢弃它们。是否继续？`, '继续', true);
}

function setEmptyScriptVisible(visible) {
  const overlay = $('#scriptEmpty');
  if (overlay) overlay.classList.toggle('hidden', !visible);
}

function resetEditorToEmpty() {
  state.loaded = false;
  state.data = blankPlotData();
  state.itemsData = blankItemsData();
  state.musicData = blankMusicData();
  state.achData = blankAchData();
  state.itemsDirty = false;
  state.musicDirty = false;
  state.achDirty = false;
  state.dirty = false;
  state.layout = {};
  state.varMeta = {};
  state.selectedId = null;
  state.selectedIds = new Set();
  state.nodeFilter = { text: '', type: 'all', issue: 'all' };
  state.issues = [];
  state.nodeIssues = new Map();
  state.searchHits.clear();
  state.path = '';
  state.absPath = '';
  state.savedAt = '';
  state.scriptName = '';
  state.currentScriptId = null;
  state.history = [];
  state.historyIndex = -1;
  state.savedHistoryIndex = -1;
  state.historyMergeKey = '';
  state.historyTime = 0;
  state.wholeDrafts = {};
  wholeDraftMeta.clear();
  state.savedPlotJson = JSON.stringify(state.data);
  state.savedItemsJson = JSON.stringify(state.itemsData);
  state.savedMusicJson = JSON.stringify(state.musicData);
  state.savedAchJson = JSON.stringify(state.achData);
  for (const [, card] of state.cardEls) card.remove();
  state.cardEls.clear();
  state.cardRects.clear();
  state.portOffsets.clear();
  const edgeLayer = $('#edgeLayer');
  if (edgeLayer) edgeLayer.textContent = '';
  const tempEdge = $('#tempEdgeLayer');
  if (tempEdge) tempEdge.textContent = '';
  updateChrome();
  updateSelInfo();
  updatePathUI();
  updateHistoryButtons();
  renderInspector();
  if (typeof agentOnScriptChanged === 'function') agentOnScriptChanged();
}

async function listScripts() {
  if (state.staticMode) {
    const store = migrateLegacyStaticStore();
    return { active: store.activeId, scripts: staticScriptList(store) };
  }
  const res = await fetchJSON('/api/scripts');
  return { active: res.active || null, scripts: Array.isArray(res.scripts) ? res.scripts : [] };
}

async function createScript({ name, example = false, plotData = null, bundle = null }) {
  const finalName = String(name || '').trim() || '未命名脚本';
  if (state.staticMode) {
    let dataBundle;
    if (bundle) {
      dataBundle = {
        plot: normalizePlotData(bundle.plot),
        items: validateItemsData(bundle.items || blankItemsData()),
        music: validateMusicData(bundle.music || blankMusicData()),
        achievements: validateAchievementsData(bundle.achievements || blankAchData()),
      };
    } else if (plotData) {
      dataBundle = { plot: normalizePlotData(plotData), items: blankItemsData(), music: blankMusicData(), achievements: blankAchData() };
    } else if (example) {
      const raw = await fetchExampleBundle();
      dataBundle = {
        plot: normalizePlotData(raw.plot),
        items: validateItemsData(raw.items),
        music: validateMusicData(raw.music),
        achievements: validateAchievementsData(raw.achievements),
      };
    } else {
      dataBundle = { plot: blankPlotData(), items: blankItemsData(), music: blankMusicData(), achievements: blankAchData() };
    }
    const store = readScriptStore();
    const id = makeScriptId();
    const now = new Date().toISOString();
    store.scripts[id] = {
      id,
      name: finalName,
      createdAt: now,
      updatedAt: now,
      plot: dataBundle.plot,
      items: dataBundle.items,
      music: dataBundle.music,
      achievements: dataBundle.achievements,
      workspace: { layout: {}, varMeta: {} },
    };
    store.activeId = id;
    writeScriptStore(store);
    return id;
  }
  const prevActive = state.currentScriptId;
  const res = await fetchJSON('/api/scripts', { method: 'POST', body: { name: finalName, example: Boolean(example) && !bundle && !plotData } });
  const id = res.script?.id || res.active;
  try {
    if (bundle) {
      await fetchJSON('/api/plot', { method: 'POST', body: { data: normalizePlotData(bundle.plot) } });
      await fetchJSON('/api/items', { method: 'POST', body: { data: validateItemsData(bundle.items || blankItemsData()) } });
      await fetchJSON('/api/music', { method: 'POST', body: { data: validateMusicData(bundle.music || blankMusicData()) } });
      await fetchJSON('/api/achievements', { method: 'POST', body: { data: validateAchievementsData(bundle.achievements || blankAchData()) } });
    } else if (plotData) {
      await fetchJSON('/api/plot', { method: 'POST', body: { data: normalizePlotData(plotData) } });
    }
  } catch (err) {
    try { await deleteScript(id, { permanent: true }); } catch (e) { /* ignore */ }
    if (prevActive) { try { await openScript(prevActive); } catch (e) { /* ignore */ } }
    throw err;
  }
  return id;
}

async function openScript(id) {
  if (state.staticMode) {
    const store = readScriptStore();
    if (!store.scripts[id]) throw new Error('脚本不存在');
    store.activeId = id;
    writeScriptStore(store);
    return;
  }
  await fetchJSON('/api/scripts/open', { method: 'POST', body: { id } });
}

async function deleteScript(id, opts = {}) {
  const keepInTrash = opts.permanent !== true;
  if (state.staticMode) {
    const store = readScriptStore();
    const record = store.scripts[id];
    if (record && keepInTrash) {
      const trash = readScriptTrash();
      trash.unshift({ id, name: record.name || id, deletedAt: new Date().toISOString(), record });
      writeScriptTrash(trash);
    }
    delete store.scripts[id];
    if (store.activeId === id) store.activeId = null;
    writeScriptStore(store);
    return;
  }
  await fetchJSON('/api/scripts/delete', { method: 'POST', body: { id, permanent: !keepInTrash } });
}

async function renameScript(id, name) {
  const sid = String(id || '').trim();
  const nextName = String(name || '').trim();
  if (!sid) throw new Error('缺少脚本 id');
  if (!nextName) throw new Error('脚本名称不能为空');
  if (state.staticMode) {
    const store = readScriptStore();
    const rec = store.scripts[sid];
    if (!rec) throw new Error('脚本不存在');
    rec.name = nextName;
    rec.updatedAt = new Date().toISOString();
    writeScriptStore(store);
  } else {
    await fetchJSON('/api/scripts/rename', { method: 'POST', body: { id: sid, name: nextName } });
  }
  const meta = (state.scripts || []).find(s => s.id === sid);
  if (meta) meta.name = nextName;
  const tab = (state.openScripts || []).find(t => t.id === sid);
  if (tab) tab.name = nextName;
  if (state.currentScriptId === sid) state.scriptName = nextName;
  if (typeof refreshScriptsMeta === 'function') await refreshScriptsMeta();
  else { renderScriptTabs(); updatePathUI(); }
  writeOpenScriptsStore();
  return { id: sid, name: nextName };
}

/* --------------------------------------------------------- script tabs */

function normalizeCenterTabId(id) {
  if (!id || !DOCK_PANELS[id] || !DOCK_PANELS[id].tab) return null;
  if (state.dock && panelZone(id) !== 'center') return null;
  return id;
}

function defaultCenterTabId() {
  const tabs = Object.keys(DOCK_PANELS).filter(id => DOCK_PANELS[id].tab && panelZone(id) === 'center');
  return tabs.includes('tree') ? 'tree' : (tabs[0] || null);
}

function rememberCurrentScriptPage() {
  if (!state.scriptMode || !state.currentScriptId || !state.dock) return;
  const tab = state.openScripts.find(t => t.id === state.currentScriptId);
  if (!tab) return;
  const center = normalizeCenterTabId(state.dock.activeCenter);
  if (center) tab.page = center;
}

function persistCurrentScriptPage() {
  if (!state.scriptMode || !state.currentScriptId) return;
  rememberCurrentScriptPage();
  writeOpenScriptsStore();
}

function applyScriptPage(page, opts = {}) {
  if (!state.dock) state.dock = defaultDockState();
  const target = normalizeCenterTabId(page) || defaultCenterTabId();
  if (!target) return null;
  state.dock.activeCenter = target;
  state.activeTab = target;
  state.activePanel = target;
  applyDockLayout();
  saveDockState();
  if (opts.remember) persistCurrentScriptPage();
  if (opts.refresh) refreshTabContent(target);
  return target;
}

function readOpenScriptsStore() {
  try {
    const raw = localStorage.getItem(OPEN_SCRIPTS_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== 'object' || !Array.isArray(obj.tabs)) return null;
    const seen = new Set();
    const tabs = [];
    for (const t of obj.tabs) {
      if (!t || typeof t.id !== 'string' || seen.has(t.id)) continue;
      seen.add(t.id);
      tabs.push({
        id: t.id,
        name: typeof t.name === 'string' ? t.name : t.id,
        page: typeof t.page === 'string' ? t.page : null,
      });
    }
    return { activeId: typeof obj.activeId === 'string' ? obj.activeId : null, tabs };
  } catch (e) {
    return null;
  }
}

function writeOpenScriptsStore() {
  rememberCurrentScriptPage();
  try {
    localStorage.setItem(OPEN_SCRIPTS_KEY, JSON.stringify({
      version: 1,
      activeId: state.currentScriptId || null,
      tabs: (state.openScripts || []).map(t => ({ id: t.id, name: t.name || t.id, page: t.page || null })),
    }));
  } catch (e) { /* ignore */ }
}

function tabHasUnsavedChanges(id) {
  if (!id) return false;
  if (id === state.currentScriptId) return hasUnsavedChanges();
  const snap = state.tabSnapshots.get(id);
  if (!snap) return false;
  return Boolean(snap.dirty || snap.itemsDirty || snap.musicDirty || snap.achDirty || snap.hasPendingWholeDrafts);
}

function updateScriptTabDirtyUI() {
  const bar = $('#scriptTabs');
  if (!bar) return;
  for (const node of $$('.script-tab', bar)) {
    const dirty = tabHasUnsavedChanges(node.dataset.scriptId);
    node.classList.toggle('dirty', dirty);
    const dot = node.querySelector('.script-tab-dirty');
    if (dot) dot.classList.toggle('hidden', !dirty);
  }
}

function renderScriptTabs() {
  const bar = $('#scriptTabBar');
  const list = $('#scriptTabs');
  if (!bar || !list) return;
  bar.classList.toggle('hidden', !state.scriptMode);
  if (!state.scriptMode) {
    list.textContent = '';
    return;
  }
  const frag = document.createDocumentFragment();
  for (const tab of state.openScripts) {
    const active = tab.id === state.currentScriptId;
    const dirty = tabHasUnsavedChanges(tab.id);
    const dotEl = el('span', { class: 'script-tab-dirty' + (dirty ? '' : ' hidden'), title: '未保存' });
    const nameEl = el('span', { class: 'script-tab-name' }, tab.name || tab.id);
    const closeBtn = el('button', {
      class: 'script-tab-close',
      type: 'button',
      title: '关闭脚本标签页',
      'aria-label': `关闭 ${tab.name || tab.id}`,
    }, '×');
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeScriptTab(tab.id);
    });
    const node = el('div', {
      class: `script-tab${active ? ' active' : ''}${dirty ? ' dirty' : ''}`,
      role: 'tab',
      tabindex: '0',
      'aria-selected': active ? 'true' : 'false',
      title: tab.name || tab.id,
      dataset: { scriptId: tab.id },
    }, dotEl, nameEl, closeBtn);
    node.addEventListener('click', () => {
      if (tab.id === state.currentScriptId) return;
      switchScriptTab(tab.id).catch(err => toast(`切换脚本失败：${err.message}`, 'err'));
    });
    node.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        node.click();
      }
    });
    frag.append(node);
  }
  list.replaceChildren(frag);
}

function captureScriptSnapshot() {
  return {
    dataJson: JSON.stringify(state.data),
    layoutJson: JSON.stringify(state.layout),
    varMetaJson: JSON.stringify(state.varMeta),
    itemsJson: JSON.stringify(state.itemsData),
    musicJson: JSON.stringify(state.musicData),
    achJson: JSON.stringify(state.achData),
    dirty: state.dirty,
    itemsDirty: state.itemsDirty,
    musicDirty: state.musicDirty,
    achDirty: state.achDirty,
    savedPlotJson: state.savedPlotJson,
    savedItemsJson: state.savedItemsJson,
    savedMusicJson: state.savedMusicJson,
    savedAchJson: state.savedAchJson,
    path: state.path,
    absPath: state.absPath,
    savedAt: state.savedAt,
    selectedId: state.selectedId,
    selectedIds: [...state.selectedIds],
    selectedItemIndex: state.selectedItemIndex,
    selectedMusicIndex: state.selectedMusicIndex,
    selectedAchIndex: state.selectedAchIndex,
    varsSelected: state.varsSelected,
    activeCenter: state.dock ? state.dock.activeCenter : null,
    view: { ...currentViewTarget() },
    collapsedNodes: [...state.collapsedNodes],
    history: deepClone(state.history),
    historyIndex: state.historyIndex,
    savedHistoryIndex: state.savedHistoryIndex,
    historyMergeKey: state.historyMergeKey,
    historyTime: state.historyTime,
    wholeDraftsJson: JSON.stringify(state.wholeDrafts),
    wholeDraftMeta: [...wholeDraftMeta.entries()].map(([k, v]) => [k, { ...v }]),
    hasPendingWholeDrafts: hasPendingWholeDrafts(),
  };
}

function saveActiveTabSnapshot() {
  if (!state.scriptMode || !state.currentScriptId || !state.loaded) return;
  state.tabSnapshots.set(state.currentScriptId, captureScriptSnapshot());
}

function restoreScriptSnapshot(snap) {
  state.data = JSON.parse(snap.dataJson);
  state.layout = JSON.parse(snap.layoutJson || '{}');
  state.varMeta = JSON.parse(snap.varMetaJson || '{}');
  state.itemsData = JSON.parse(snap.itemsJson || '{"items":[]}');
  state.musicData = JSON.parse(snap.musicJson || '{"tracks":[]}');
  state.achData = JSON.parse(snap.achJson || '{"achievements":[]}');
  state.wholeDrafts = JSON.parse(snap.wholeDraftsJson || '{}');
  wholeDraftMeta.clear();
  for (const [k, v] of snap.wholeDraftMeta || []) wholeDraftMeta.set(k, v);
  pruneWholeDrafts();
  state.dirty = Boolean(snap.dirty);
  state.itemsDirty = Boolean(snap.itemsDirty);
  state.musicDirty = Boolean(snap.musicDirty);
  state.achDirty = Boolean(snap.achDirty);
  state.savedPlotJson = snap.savedPlotJson || JSON.stringify(state.data);
  state.savedItemsJson = snap.savedItemsJson || JSON.stringify(state.itemsData);
  state.savedMusicJson = snap.savedMusicJson || JSON.stringify(state.musicData);
  state.savedAchJson = snap.savedAchJson || JSON.stringify(state.achData);
  state.path = snap.path || 'plot.json';
  state.absPath = snap.absPath || '';
  state.savedAt = snap.savedAt || '';
  state.selectedId = snap.selectedId && getNode(snap.selectedId) ? snap.selectedId : null;
  state.selectedIds = new Set(
    Array.isArray(snap.selectedIds) ? snap.selectedIds.filter(id => getNode(id)) : (state.selectedId ? [state.selectedId] : [])
  );
  state.nodeFilter = { text: '', type: 'all', issue: 'all' };
  const itemCount = itemList().length;
  state.selectedItemIndex = itemCount
    ? clamp(Number.isFinite(snap.selectedItemIndex) ? snap.selectedItemIndex : 0, 0, itemCount - 1)
    : -1;
  const trackCount = musicTracks().length;
  state.selectedMusicIndex = trackCount
    ? clamp(Number.isFinite(snap.selectedMusicIndex) ? snap.selectedMusicIndex : 0, 0, trackCount - 1)
    : -1;
  const achCount = achievementsList().length;
  state.selectedAchIndex = achCount
    ? clamp(Number.isFinite(snap.selectedAchIndex) ? snap.selectedAchIndex : 0, 0, achCount - 1)
    : -1;
  state.varsSelected = snap.varsSelected || null;
  cancelViewAnimation();
  if (snap.view && typeof snap.view === 'object') {
    state.view = {
      x: Number.isFinite(Number(snap.view.x)) ? Number(snap.view.x) : state.view.x,
      y: Number.isFinite(Number(snap.view.y)) ? Number(snap.view.y) : state.view.y,
      k: Number.isFinite(Number(snap.view.k)) && Number(snap.view.k) > 0 ? Number(snap.view.k) : state.view.k,
    };
  }
  state.collapsedNodes = new Set(Array.isArray(snap.collapsedNodes) ? snap.collapsedNodes : []);
  state.history = Array.isArray(snap.history) ? deepClone(snap.history) : [];
  state.historyIndex = Number.isInteger(snap.historyIndex) ? snap.historyIndex : -1;
  state.savedHistoryIndex = Number.isInteger(snap.savedHistoryIndex) ? snap.savedHistoryIndex : -1;
  state.historyMergeKey = snap.historyMergeKey || '';
  state.historyTime = Number(snap.historyTime) || 0;
  applyScriptPage(snap.activeCenter || defaultCenterTabId());
  state.loaded = true;
  state.issues = [];
  state.nodeIssues = new Map();
  state.searchHits.clear();
  state.segmentEdit = null;
  state.rowOpen.clear();
  state.randomOpen.clear();
  pruneCollapsedNodes();
  ensurePositions(false);
  validateAll();
  renderAllDerived();
  renderTree();
  renderInspector();
  updateSelInfo();
  updateHistoryButtons();
  updateChrome();
}

async function refreshScriptsMeta() {
  try {
    const info = await listScripts();
    state.scripts = Array.isArray(info.scripts) ? info.scripts : [];
    for (const tab of state.openScripts) {
      const meta = state.scripts.find(s => s.id === tab.id);
      if (meta && meta.name) tab.name = meta.name;
    }
    if (state.currentScriptId) {
      const meta = state.scripts.find(s => s.id === state.currentScriptId);
      if (meta && meta.name) state.scriptName = meta.name;
    }
    renderScriptTabs();
    updatePathUI();
  } catch (e) { /* ignore */ }
}

async function fetchScriptBundle(id) {
  if (state.staticMode) {
    const store = readScriptStore();
    const rec = store.scripts[id];
    if (!rec) throw new Error('脚本不存在');
    return {
      scriptId: id,
      scriptName: rec.name || '未命名脚本',
      plot: {
        data: normalizePlotData(rec.plot),
        path: rec.name || '未命名脚本',
        savedAt: rec.updatedAt ? new Date(rec.updatedAt).toLocaleTimeString('zh-CN', { hour12: false }) : '',
      },
      ws: rec.workspace && typeof rec.workspace === 'object'
        ? {
          layout: rec.workspace.layout && typeof rec.workspace.layout === 'object' ? rec.workspace.layout : {},
          varMeta: rec.workspace.varMeta && typeof rec.workspace.varMeta === 'object' ? rec.workspace.varMeta : {},
        }
        : { layout: {}, varMeta: {} },
      itemsData: validateItemsData(rec.items || blankItemsData()),
      musicData: validateMusicData(rec.music || blankMusicData()),
      achData: validateAchievementsData(rec.achievements || blankAchData()),
    };
  }
  const meta = state.scripts.find(s => s.id === id);
  const tab = state.openScripts.find(t => t.id === id);
  const plot = await fetchJSON('/api/plot');
  let ws = { layout: {}, varMeta: {} };
  try { ws = await fetchJSON('/api/workspace'); } catch (e) { /* ignore */ }
  const items = await fetchJSON('/api/items');
  const music = await fetchJSON('/api/music');
  const ach = await fetchJSON('/api/achievements');
  return {
    scriptId: id,
    scriptName: (meta && meta.name) || (tab && tab.name) || state.scriptName || id,
    plot,
    ws,
    itemsData: validateItemsData(items.data),
    musicData: validateMusicData(music.data),
    achData: validateAchievementsData(ach.data),
  };
}

function applyScriptBundle(bundle, opts = {}) {
  const plot = bundle.plot || {};
  const ws = bundle.ws || { layout: {}, varMeta: {} };
  state.currentScriptId = bundle.scriptId || null;
  state.scriptName = bundle.scriptName || '';
  setEmptyScriptVisible(false);
  state.itemsData = bundle.itemsData || blankItemsData();
  state.musicData = bundle.musicData || blankMusicData();
  state.achData = bundle.achData || blankAchData();
  state.itemsDirty = false;
  state.musicDirty = false;
  state.achDirty = false;
  state.selectedItemIndex = itemList().length ? 0 : -1;
  state.selectedMusicIndex = musicTracks().length ? 0 : -1;
  state.selectedAchIndex = achievementsList().length ? 0 : -1;
  const data = plot.data || blankPlotData();
  if (!data.nodes || typeof data.nodes !== 'object' || Array.isArray(data.nodes)) data.nodes = {};
  if (typeof data.start_node !== 'string') data.start_node = Object.keys(data.nodes)[0] || '';
  state.data = data;
  pruneCollapsedNodes();
  state.path = plot.path || 'plot.json';
  state.absPath = plot.absPath || '';
  state.savedAt = plot.savedAt || '';
  state.layout = ws.layout && typeof ws.layout === 'object' ? ws.layout : {};
  state.varMeta = ws.varMeta && typeof ws.varMeta === 'object' ? ws.varMeta : {};
  state.selectedId = null;
  state.selectedIds = new Set();
  state.nodeFilter = { text: '', type: 'all', issue: 'all' };
  state.searchHits.clear();
  state.issues = [];
  state.nodeIssues = new Map();
  state.dirty = false;
  state.wholeDrafts = {};
  wholeDraftMeta.clear();
  state.savedPlotJson = JSON.stringify(state.data);
  state.savedItemsJson = JSON.stringify(state.itemsData);
  state.savedMusicJson = JSON.stringify(state.musicData);
  state.savedAchJson = JSON.stringify(state.achData);
  if (opts.page !== undefined) applyScriptPage(opts.page);
  state.loaded = true;
  state.segmentEdit = null;
  state.rowOpen.clear();
  state.randomOpen.clear();
  ensurePositions(false);
  validateAll();
  renderAllDerived();
  renderTree();
  renderInspector();
  if (opts.fitView !== false) fitViewToNodes();
  resetHistory('加载');
  updatePathUI();
  updateChrome();
  if (typeof agentOnScriptChanged === 'function') agentOnScriptChanged();
}

async function openCreatedScriptTab(id, name) {
  let tab = state.openScripts.find(t => t.id === id);
  if (!tab) {
    tab = { id, name: name || id, page: 'tree' };
    state.openScripts.push(tab);
  } else if (name) {
    tab.name = name;
  }
  if (!tab.page) tab.page = 'tree';
  const info = await listScripts();
  state.scripts = Array.isArray(info.scripts) ? info.scripts : [];
  state.currentScriptId = id;
  state.scriptName = tab.name;
  state.tabSnapshots.delete(id);
  const bundle = await fetchScriptBundle(id);
  applyScriptBundle(bundle, { fitView: true, page: tab.page || 'tree' });
  tab.name = state.scriptName || tab.name;
  setEmptyScriptVisible(false);
  renderScriptTabs();
  updatePathUI();
  writeOpenScriptsStore();
}

function removeOpenScriptEntry(id) {
  state.openScripts = state.openScripts.filter(t => t.id !== id);
  state.tabSnapshots.delete(id);
}

async function afterScriptDeleted(id, wasActive) {
  removeOpenScriptEntry(id);
  if (!wasActive) {
    renderScriptTabs();
    updatePathUI();
    writeOpenScriptsStore();
    return;
  }
  cancelScheduledWorkspaceSave();
  state.currentScriptId = null;
  state.scriptName = '';
  const next = state.openScripts[0] || null;
  if (next) {
    try {
      await switchScriptTab(next.id);
    } catch (err) {
      toast(`切换脚本失败：${err.message}`, 'err');
      resetEditorToEmpty();
      setEmptyScriptVisible(true);
      renderScriptTabs();
      updatePathUI();
      writeOpenScriptsStore();
    }
  } else {
    resetEditorToEmpty();
    setEmptyScriptVisible(true);
    renderScriptTabs();
    updatePathUI();
    writeOpenScriptsStore();
  }
}

async function switchScriptTab(id) {
  const target = state.openScripts.find(t => t.id === id);
  if (!target) return;
  if (id === state.currentScriptId) {
    updatePathUI();
    return;
  }
  const prevId = state.currentScriptId;
  if (prevId && state.loaded) {
    await saveWorkspaceNow();
    rememberCurrentScriptPage();
    saveActiveTabSnapshot();
  }
  await openScript(id);
  state.currentScriptId = id;
  state.scriptName = target.name || id;
  const snap = state.tabSnapshots.get(id);
  if (snap) {
    restoreScriptSnapshot(snap);
    setEmptyScriptVisible(false);
    renderScriptTabs();
    updatePathUI();
    writeOpenScriptsStore();
    if (typeof agentOnScriptChanged === 'function') agentOnScriptChanged();
    setStatus(`已切换到脚本「${state.scriptName}」`);
  } else {
    const bundle = await fetchScriptBundle(id);
    applyScriptBundle(bundle, { fitView: true, page: target.page || 'tree' });
    setEmptyScriptVisible(false);
    renderScriptTabs();
    updatePathUI();
    writeOpenScriptsStore();
    setStatus(`已打开脚本「${state.scriptName}」· ${nodeIds().length} 个节点${state.staticMode ? '（浏览器本地）' : ''}`);
  }
}

async function openScriptTab(id, opts = {}) {
  const meta = state.scripts.find(s => s.id === id);
  let tab = state.openScripts.find(t => t.id === id);
  if (!tab) {
    tab = { id, name: opts.name || (meta && meta.name) || id, page: opts.page || null };
    state.openScripts.push(tab);
  } else if (opts.name) {
    tab.name = opts.name;
  } else if (meta && meta.name) {
    tab.name = meta.name;
  }
  if (state.currentScriptId === id) {
    renderScriptTabs();
    updatePathUI();
    writeOpenScriptsStore();
    return;
  }
  await switchScriptTab(id);
}

async function closeScriptTab(id) {
  const idx = state.openScripts.findIndex(t => t.id === id);
  if (idx < 0) return;
  const tab = state.openScripts[idx];
  if (tabHasUnsavedChanges(id)) {
    const ok = await askConfirm('关闭脚本', `脚本「${tab.name}」有未保存的修改，关闭标签页会丢弃它们。是否继续？`, '关闭', true);
    if (!ok) return;
  }
  const wasActive = id === state.currentScriptId;
  if (wasActive) {
    await saveWorkspaceNow();
    cancelScheduledWorkspaceSave();
  }
  state.openScripts.splice(idx, 1);
  state.tabSnapshots.delete(id);
  if (!wasActive) {
    renderScriptTabs();
    writeOpenScriptsStore();
    setStatus(`已关闭脚本「${tab.name}」`);
    return;
  }
  state.currentScriptId = null;
  state.scriptName = '';
  const next = state.openScripts[Math.min(idx, state.openScripts.length - 1)] || null;
  if (next) {
    try {
      await switchScriptTab(next.id);
      setStatus(`已关闭脚本「${tab.name}」，切换到「${state.scriptName}」`);
    } catch (err) {
      toast(`切换脚本失败：${err.message}`, 'err');
    }
  } else {
    resetEditorToEmpty();
    setEmptyScriptVisible(true);
    renderScriptTabs();
    updatePathUI();
    writeOpenScriptsStore();
    setStatus('尚未打开脚本：点击「新建脚本」或「打开脚本」开始');
  }
}

async function loadScriptTabsOnStart() {
  let scriptsMeta = [];
  let serverActive = null;
  if (state.staticMode) {
    const store = migrateLegacyStaticStore();
    scriptsMeta = staticScriptList(store);
    serverActive = store.activeId || null;
  } else {
    const list = await fetchJSON('/api/scripts');
    scriptsMeta = Array.isArray(list.scripts) ? list.scripts : [];
    serverActive = list.active || null;
  }
  state.scripts = scriptsMeta;
  const byId = new Map(scriptsMeta.map(s => [s.id, s]));
  const persisted = readOpenScriptsStore();
  let open;
  if (persisted) {
    open = persisted.tabs
      .filter(t => byId.has(t.id))
      .map(t => ({ id: t.id, name: byId.get(t.id).name || t.name || t.id, page: t.page || null }));
  } else {
    open = serverActive && byId.has(serverActive)
      ? [{ id: serverActive, name: byId.get(serverActive).name || serverActive, page: null }]
      : [];
  }
  const openIds = new Set(open.map(t => t.id));
  let activeId = null;
  if (open.length) {
    if (persisted && persisted.activeId && openIds.has(persisted.activeId)) activeId = persisted.activeId;
    else if (serverActive && openIds.has(serverActive)) activeId = serverActive;
    else activeId = open[0].id;
  }
  state.openScripts = open;
  state.tabSnapshots = new Map();
  if (!activeId) {
    state.currentScriptId = null;
    state.scriptName = '';
    resetEditorToEmpty();
    state.scripts = scriptsMeta;
    setEmptyScriptVisible(true);
    renderScriptTabs();
    updatePathUI();
    writeOpenScriptsStore();
    setStatus('尚未打开脚本：点击「新建脚本」或「打开脚本」开始');
    return;
  }
  const activeTab = open.find(t => t.id === activeId);
  state.currentScriptId = activeId;
  state.scriptName = (activeTab && activeTab.name) || (byId.get(activeId) && byId.get(activeId).name) || activeId;
  if (serverActive !== activeId) await openScript(activeId);
  const bundle = await fetchScriptBundle(activeId);
  const initialPage = activeTab?.page || (state.dock && state.dock.activeCenter) || 'tree';
  applyScriptBundle(bundle, { fitView: true, page: initialPage });
  setEmptyScriptVisible(false);
  renderScriptTabs();
  updatePathUI();
  writeOpenScriptsStore();
  setStatus(`已打开脚本「${state.scriptName}」· ${nodeIds().length} 个节点${state.staticMode ? '（浏览器本地）' : ''}`);
}

async function reloadCurrentScriptTab() {
  if (!state.scriptMode || !state.currentScriptId) {
    await loadPlot();
    return;
  }
  const id = state.currentScriptId;
  const page = (state.dock && state.dock.activeCenter) || 'tree';
  cancelScheduledWorkspaceSave();
  state.tabSnapshots.delete(id);
  await openScript(id);
  await refreshScriptsMeta();
  const bundle = await fetchScriptBundle(id);
  applyScriptBundle(bundle, { fitView: true, page });
  setEmptyScriptVisible(false);
  renderScriptTabs();
  updatePathUI();
  writeOpenScriptsStore();
  setStatus(`已打开脚本「${state.scriptName}」· ${nodeIds().length} 个节点${state.staticMode ? '（浏览器本地）' : ''}`);
}

async function loadPlot() {
  const endActivity = beginActivity('加载脚本…');
  try {
    await detectMode();
    if (state.scriptMode) {
      await loadScriptTabsOnStart();
      return;
    }
    const plot = await fetchJSON('/api/plot');
    let ws = { layout: {}, varMeta: {} };
    try { ws = await fetchJSON('/api/workspace'); } catch (e) { /* ignore */ }
    const items = await fetchJSON('/api/items');
    const music = await fetchJSON('/api/music');
    const ach = await fetchJSON('/api/achievements');
    state.scripts = [];
    state.openScripts = [];
    state.tabSnapshots = new Map();
    state.currentScriptId = null;
    state.scriptName = '';
    applyScriptBundle({
      plot,
      ws,
      scriptId: null,
      scriptName: '',
      itemsData: validateItemsData(items.data),
      musicData: validateMusicData(music.data),
      achData: validateAchievementsData(ach.data),
    }, { fitView: true });
    setStatus(`已加载 ${nodeIds().length} 个节点 · ${state.path}${state.staticMode ? '（静态模式）' : ''}`);
  } catch (err) {
    setStatus('加载失败');
    toast(`加载脚本失败：${err.message}`, 'err');
  } finally {
    endActivity();
  }
}

/* --------------------------------------------------------- events */

function closeMenus() {
  for (const [menuId, btnId] of [['viewsMenu', 'btnViews']]) {
    const menu = document.getElementById(menuId);
    const btn = document.getElementById(btnId);
    if (menu) menu.classList.add('hidden');
    if (btn) btn.setAttribute('aria-expanded', 'false');
  }
}

function toggleMenu(menuId, btnId) {
  const menu = document.getElementById(menuId);
  const btn = document.getElementById(btnId);
  if (!menu || !btn) return;
  const willOpen = menu.classList.contains('hidden');
  closeMenus();
  if (willOpen) {
    menu.classList.remove('hidden');
    btn.setAttribute('aria-expanded', 'true');
  }
}

function bindEvents() {
  // topbar
  $('#btnSave').addEventListener('click', saveAll);
  $('#btnNewScript').addEventListener('click', openNewScriptModal);
  $('#btnOpenScript').addEventListener('click', openOpenScriptModal);
  const btnNewScriptTab = $('#btnNewScriptTab');
  if (btnNewScriptTab) btnNewScriptTab.addEventListener('click', openNewScriptModal);
  $('#btnNewScriptEmpty').addEventListener('click', openNewScriptModal);
  $('#btnOpenScriptEmpty').addEventListener('click', openOpenScriptModal);
  $('#btnItemAdd').addEventListener('click', addItem);
  $('#btnItemSave').addEventListener('click', saveItems);
  $('#btnItemImport').addEventListener('click', () => $('#itemFileInput').click());
  $('#btnItemExport').addEventListener('click', exportItems);
  $('#itemFilter').addEventListener('input', renderItemsView);
  $('#btnMusicAdd').addEventListener('click', addMusicTrack);
  $('#btnMusicSave').addEventListener('click', saveMusic);
  $('#btnMusicImport').addEventListener('click', () => $('#musicFileInput').click());
  $('#btnMusicExport').addEventListener('click', exportMusic);
  $('#musicFilter').addEventListener('input', renderMusicView);
  $('#musicFileInput').addEventListener('change', async () => {
    const file = $('#musicFileInput').files?.[0];
    await importMusicFile(file);
    $('#musicFileInput').value = '';
  });
  $('#btnAchAdd').addEventListener('click', addAchievement);
  $('#btnAchSave').addEventListener('click', saveAchievements);
  $('#btnAchImport').addEventListener('click', () => $('#achFileInput').click());
  $('#btnAchExport').addEventListener('click', exportAchievements);
  $('#achFilter').addEventListener('input', renderAchievementsView);
  $('#achFileInput').addEventListener('change', async () => {
    const file = $('#achFileInput').files?.[0];
    await importAchievementsFile(file);
    $('#achFileInput').value = '';
  });
  $('#itemFileInput').addEventListener('change', async () => {
    const file = $('#itemFileInput').files?.[0];
    await importItemsFile(file);
    $('#itemFileInput').value = '';
  });
  $('#btnUndo').addEventListener('click', undo);
  $('#btnRedo').addEventListener('click', redo);
  const inspContentEl = $('#inspContent');
  if (inspContentEl) inspContentEl.addEventListener('scroll', syncInspDirFromScroll, { passive: true });
  $('#btnRefresh').addEventListener('click', async () => {
    if (state.dirty || state.itemsDirty || state.musicDirty || state.achDirty || hasPendingWholeDrafts()) {
      const msg = state.staticMode
        ? '当前有未保存的修改，重新加载会丢弃它们。确定继续吗？'
        : '当前有未保存的修改，重新从磁盘加载会丢弃它们。确定继续吗？';
      const ok = await askConfirm('重新加载', msg, '丢弃并重新加载', true);
      if (!ok) return;
    }
    await reloadCurrentScriptTab();
    toast(state.staticMode ? '已重新加载' : '已从磁盘重新加载', 'ok');
  });
  $('#btnImport').addEventListener('click', openImportModal);
  $('#btnExport').addEventListener('click', openExportModal);
  $('#btnPublish').addEventListener('click', () => {
    if (window.PlotPublisher && typeof window.PlotPublisher.open === 'function') window.PlotPublisher.open();
    else toast('发布模块未加载', 'err');
  });
  $('#btnValidate').addEventListener('click', () => {
    validateAll();
    renderIssues();
    switchTab('issues');
    const e = state.issues.filter(i => i.severity === 'error').length;
    const w = state.issues.filter(i => i.severity === 'warning').length;
    toast(e || w ? `校验完成：${e} 个错误，${w} 个警告` : '校验完成：没有问题', e ? 'err' : w ? '' : 'ok');
  });
  $('#btnPreview').addEventListener('click', openPreviewModal);
  $('#btnTheme').addEventListener('click', toggleTheme);
  $('#btnHelp').addEventListener('click', openHelpModal);

  // menus
  $('#btnViews').addEventListener('click', (e) => {
    e.stopPropagation();
    renderViewsMenu();
    toggleMenu('viewsMenu', 'btnViews');
  });
  for (const menu of $$('.popover-menu')) {
    menu.addEventListener('click', (e) => {
      if (e.target.closest('.menu-item')) closeMenus();
    });
  }
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.menu-wrap')) closeMenus();
  });

  // tabs
  for (const btn of $$('#tabs .tab')) {
    bindDockTabButton(btn, btn.dataset.tab);
  }

  // tree viewport
  const viewport = $('#treeViewport');
  viewport.addEventListener('mousedown', (e) => {
    if (e.target.closest('.node-card') && !state.spaceDown && e.button === 0) return;
    if (e.button === 0 && !state.spaceDown) {
      e.stopPropagation();
      startBoxSelect(e);
      return;
    }
    if (e.button === 0 || e.button === 1 || e.button === 2) {
      e.stopPropagation();
      startPan(e);
    }
  });
  viewport.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (treePanMoved) return;
    const cardEl = e.target && e.target.closest ? e.target.closest('.node-card') : null;
    const hitId = cardEl && cardEl.dataset ? cardEl.dataset.id : '';
    if (hitId && getNode(hitId)) {
      if (!state.selectedIds || !state.selectedIds.has(hitId)) selectNode(hitId);
    } else {
      clearSelection();
    }
    openTreeContextMenu(e.clientX, e.clientY);
  });
  // 滚轮口径：
  // · 滚轮：上下滚动（触控板细粒度滚动同理）
  // · Shift + 滚轮 / 水平滚轮：左右滚动
  // · Ctrl + 滚轮 / 触控板双指捏合：以光标为锚点缩放，每格 1.15 倍、单次最多 4 格
  const WHEEL_PAN_STEP = 80; // 一格（100px）对应的平移距离
  const wheelNotches = (e, value) => {
    if (!value) return 0;
    if (e.deltaMode === 1) return value / 3; // 行模式（Firefox）：一格 3 行
    if (e.deltaMode === 2) return value;
    return value / 100;                       // 像素模式（Chrome）：一格 100px
  };
  const isWheelNotch = (n) => Math.abs(n) >= 1 && Math.abs(n - Math.round(n)) <= 0.001;
  const PINCH_ZOOM_SENSITIVITY = 0.01; // 触控板捏合的缩放灵敏度（0.0015 太细）
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    closeTreeContextMenu();
    const nx = wheelNotches(e, e.deltaX);
    const ny = wheelNotches(e, e.deltaY);
    if (e.ctrlKey || e.metaKey) {
      // 双指捏合 / Ctrl + 滚轮：以光标为锚点缩放
      const notchY = isWheelNotch(ny);
      const factor = notchY
        ? Math.pow(1.15, -clamp(ny, -4, 4))
        : Math.exp(-e.deltaY * PINCH_ZOOM_SENSITIVITY);
      zoomAt(e.clientX, e.clientY, factor);
      return;
    }
    if (e.shiftKey) {
      // Shift + 滚轮：横向滚动（部分浏览器会把纵向滚轮换到 deltaX 上）
      const dx = nx !== 0 ? nx : ny;
      if (dx) panViewBy(-dx * WHEEL_PAN_STEP, 0);
      return;
    }
    if (nx) panViewBy(-nx * WHEEL_PAN_STEP, 0);
    if (ny) panViewBy(0, -ny * WHEEL_PAN_STEP);
  }, { passive: false });
  // 单指触摸拖动平移（对应游戏里的 TouchBegan / TouchMoved / TouchEnded）
  let panTouchId = null;
  let panTouchX = 0;
  let panTouchY = 0;
  viewport.addEventListener('touchstart', (e) => {
    if (panTouchId !== null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    panTouchId = t.identifier;
    panTouchX = t.clientX;
    panTouchY = t.clientY;
  }, { passive: true });
  viewport.addEventListener('touchmove', (e) => {
    if (panTouchId === null) return;
    for (const t of e.changedTouches) {
      if (t.identifier !== panTouchId) continue;
      panViewBy(t.clientX - panTouchX, t.clientY - panTouchY);
      panTouchX = t.clientX;
      panTouchY = t.clientY;
    }
  }, { passive: true });
  const endPanTouch = (e) => {
    for (const t of e.changedTouches) {
      if (t.identifier === panTouchId) panTouchId = null;
    }
  };
  viewport.addEventListener('touchend', endPanTouch, { passive: true });
  viewport.addEventListener('touchcancel', endPanTouch, { passive: true });
  viewport.addEventListener('dblclick', (e) => {
    if (e.target.closest('.node-card')) return;
    if (e.target.closest('#findBox')) return;
    if (e.target.closest('#filterPanel')) return;
    const wp = worldPointFromClient(e.clientX, e.clientY);
    addNode(wp.x - CARD_W / 2, wp.y - 30);
  });
  viewport.addEventListener('mousemove', (e) => {
    const wp = worldPointFromClient(e.clientX, e.clientY);
    $('#cursorPos').textContent = `x ${Math.round(wp.x)} · y ${Math.round(wp.y)} · ${Math.round(currentViewTarget().k * 100)}%`;
  });

  // tree tools
  $('#btnFit').addEventListener('click', fitViewToNodes);
  const btnFilter = $('#btnFilter');
  if (btnFilter) btnFilter.addEventListener('click', () => {
    closeMenus();
    switchTab('tree');
    toggleFilterPanel();
  });
  const filterInput = $('#filterInput');
  if (filterInput) filterInput.addEventListener('input', () => {
    state.nodeFilter = { ...nodeFilterState(), text: filterInput.value };
    renderTree();
  });
  const filterType = $('#filterType');
  if (filterType) filterType.addEventListener('change', () => {
    state.nodeFilter = { ...nodeFilterState(), type: filterType.value || 'all' };
    renderTree();
  });
  const filterIssue = $('#filterIssue');
  if (filterIssue) filterIssue.addEventListener('change', () => {
    state.nodeFilter = { ...nodeFilterState(), issue: filterIssue.value || 'all' };
    renderTree();
  });
  const btnFilterClear = $('#btnFilterClear');
  if (btnFilterClear) btnFilterClear.addEventListener('click', () => clearNodeFilter());
  $('#chkAutoLayout').addEventListener('change', () => {
    localStorage.setItem('plotEditorAutoLayout', $('#chkAutoLayout').checked ? '1' : '0');
  });
  $('#btnAddNodeEmpty').addEventListener('click', addNodeAtCenter);
  $('#btnAddNode').addEventListener('click', addNodeAtCenter);
  $('#btnZoomIn').addEventListener('click', () => zoomTreeByCenter(1.2));
  $('#btnZoomOut').addEventListener('click', () => zoomTreeByCenter(1 / 1.2));
  $('#btnSetStartEmpty').addEventListener('click', () => {
    if (state.selectedId && getNode(state.selectedId)) {
      state.data.start_node = state.selectedId;
      markDirty(); renderTree(); renderInspector(); scheduleValidate();
      toast(`起点已设为 ${state.selectedId}`, 'ok');
    } else toast('先选中一个节点', 'err');
  });
  const minimap = $('#minimap');
  const chkMinimap = $('#chkMinimap');
  const applyMinimapVisibility = (show, persist) => {
    minimap.classList.toggle('hidden', !show);
    if (chkMinimap) chkMinimap.checked = show;
    if (persist) {
      try { localStorage.setItem('plotEditorMinimap', show ? '1' : '0'); } catch (e) { /* ignore */ }
    }
    if (show) renderMinimap(); else miniBounds = null;
  };
  chkMinimap.addEventListener('change', () => applyMinimapVisibility(chkMinimap.checked, true));
  minimap.addEventListener('click', minimapClick);

  // find box
  const findInput = $('#findInput');
  findInput.addEventListener('input', () => renderFindResults(findInput.value));
  findInput.addEventListener('blur', () => {
    setTimeout(() => {
      const box = $('#findBox');
      if (box && !box.contains(document.activeElement) && !box.matches(':hover')) closeFind();
    }, 150);
  });
  const findResults = $('#findResults');
  if (findResults) findResults.addEventListener('mousedown', (e) => {
    if (e.target.closest('.find-item:not(.muted)')) e.preventDefault();
  });
  document.addEventListener('pointerdown', (e) => {
    const box = $('#findBox');
    if (!box || box.classList.contains('hidden')) return;
    const target = e.target;
    if (target && target.closest && target.closest('#findBox')) return;
    closeFind();
  }, true);
  document.addEventListener('pointerdown', (e) => {
    const panel = $('#filterPanel');
    if (!panel || panel.classList.contains('hidden')) return;
    const target = e.target;
    if (target && target.closest && (target.closest('#filterPanel') || target.closest('#btnFilter'))) return;
    panel.classList.add('hidden');
  }, true);
  document.addEventListener('pointerdown', (e) => {
    if (!treeCtxMenu || treeCtxMenu.classList.contains('hidden')) return;
    const target = e.target;
    if (target && target.closest && target.closest('#treeContextMenu')) return;
    closeTreeContextMenu();
  }, true);
  findInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = $('#findResults .find-item:not(.muted)');
      if (first) first.click();
    } else if (e.key === 'Escape') {
      closeFind();
    }
  });
  const replaceInput = $('#replaceInput');
  const doReplaceOne = () => {
    const fi = $('#findInput');
    const ri = $('#replaceInput');
    replaceInSelectedNode(fi ? fi.value : '', ri ? ri.value : '');
  };
  const doReplaceAll = () => {
    const fi = $('#findInput');
    const ri = $('#replaceInput');
    replaceAllInPlot(fi ? fi.value : '', ri ? ri.value : '');
  };
  const btnReplaceOne = $('#btnReplaceOne');
  if (btnReplaceOne) btnReplaceOne.addEventListener('click', doReplaceOne);
  const btnReplaceAll = $('#btnReplaceAll');
  if (btnReplaceAll) btnReplaceAll.addEventListener('click', doReplaceAll);
  const btnFindClose = $('#btnFindClose');
  if (btnFindClose) btnFindClose.addEventListener('click', closeFind);
  if (replaceInput) replaceInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); doReplaceAll(); }
    else if (e.key === 'Escape') { closeFind(); }
  });

  // variables controls
  $('#varFilter').addEventListener('input', () => {
    renderVarsSide();
  });
  $('#btnRevalidate').addEventListener('click', () => {
    validateAll();
    renderIssues();
    toast('已重新校验', 'ok');
  });

  // issue filters / navigation
  for (const btn of $$('#issueFilter .seg-btn')) {
    btn.addEventListener('click', () => {
      state.issueFilter = btn.dataset.filter || 'all';
      renderIssues();
    });
  }
  $('#btnIssuePrev').addEventListener('click', () => stepIssue(-1));
  $('#btnIssueNext').addEventListener('click', () => stepIssue(1));

  // modal
  $('#modalClose').addEventListener('click', closeModal);
  $('#modalBackdrop').addEventListener('mousedown', (e) => {
    if (e.target === $('#modalBackdrop')) closeModal();
  });

  document.addEventListener('focusin', (e) => {
    const target = e.target;
    if (target && typeof target.value === 'string' && target.matches && target.matches('input, textarea')) {
      target.dataset.historyBase = target.value;
    }
  });

  // keyboard
  window.addEventListener('keydown', (e) => {
    const tag = (e.target && e.target.tagName || '').toLowerCase();
    const inField = tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable);
    if (e.key === 'Escape') {
      if (treeCtxMenu && !treeCtxMenu.classList.contains('hidden')) { closeTreeContextMenu(); e.preventDefault(); return; }
      if (vsPopup) { vsClosePopup(); e.preventDefault(); return; }
      if (state.modalOpen) { closeModal(); e.preventDefault(); return; }
      if (document.querySelector('.popover-menu:not(.hidden)')) { closeMenus(); e.preventDefault(); return; }
      if (state.connect) { state.connect = null; $('#tempEdgeLayer').textContent = ''; return; }
      if (!$('#findBox').classList.contains('hidden')) { closeFind(); return; }
      const filterPanel = $('#filterPanel');
      if (filterPanel && !filterPanel.classList.contains('hidden')) { filterPanel.classList.add('hidden'); return; }
      if (!inField && state.searchHits.size) { state.searchHits.clear(); setSelectionClasses(); return; }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      saveAll();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !state.modalOpen) {
      const zkey = e.key;
      if (zkey === '=' || zkey === '+' || e.code === 'NumpadAdd') {
        e.preventDefault();
        adjustPanelZoom(activeZoomPanelId(), PANEL_ZOOM_STEP);
        return;
      }
      if (zkey === '-' || zkey === '_' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        adjustPanelZoom(activeZoomPanelId(), -PANEL_ZOOM_STEP);
        return;
      }
      if (zkey === '0' || e.code === 'Numpad0') {
        e.preventDefault();
        resetPanelZoom(activeZoomPanelId());
        return;
      }
    }
    const activeText = e.target && e.target.matches && e.target.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]), textarea');
    const uncommittedField = activeText && typeof e.target.value === 'string'
      && e.target.dataset.historyBase !== undefined
      && e.target.value !== e.target.dataset.historyBase;
    const inFreeField = inField && e.target.closest && (e.target.closest('.find-box') || e.target.closest('.popover-menu') || e.target.closest('.modal-backdrop') || e.target.closest('[data-native-undo]') || uncommittedField);
    if ((e.ctrlKey || e.metaKey) && !state.modalOpen && !inFreeField) {
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
        return;
      }
      if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
        return;
      }
      const treeActive = state.activePanel === 'tree' || state.activeTab === 'tree';
      if (!inField && treeActive && !e.shiftKey) {
        if (key === 'c') { e.preventDefault(); copySelectedNodes(); return; }
        if (key === 'x') { e.preventDefault(); cutSelectedNodes(); return; }
        if (key === 'v') { e.preventDefault(); pasteNodes(); return; }
        if (key === 'a') { e.preventDefault(); selectAllVisibleNodes(); return; }
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      switchTab('tree');
      openFind();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd') {
      if (!inField && getSelectedNodeIds().length) {
        e.preventDefault();
        duplicateSelectedNodes();
      }
      return;
    }
    if (e.key === 'F1') {
      e.preventDefault();
      if (!state.modalOpen) openHelpModal();
      return;
    }
    if (e.key === 'F8') {
      e.preventDefault();
      if (state.modalOpen) closeModal();
      stepIssue(e.shiftKey ? -1 : 1);
      return;
    }
    if (!inField && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (e.key === 'Tab') {
        e.preventDefault();
        const tabs = Object.keys(DOCK_PANELS).filter(t => DOCK_PANELS[t].tab && panelZone(t) === 'center');
        if (!tabs.length) return;
        const idx = tabs.indexOf(state.dock && state.dock.activeCenter);
        switchTab(tabs[(idx + 1) % tabs.length]);
        return;
      }
      if (e.code === 'Space') {
        state.spaceDown = true;
        const vp = $('#treeViewport');
        if (vp) vp.classList.add('space-pan');
        e.preventDefault();
        return;
      }
      if (e.key === 'Delete' && !state.modalOpen) {
        const selIds = getSelectedNodeIds();
        if (selIds.length) {
          e.preventDefault();
          if (selIds.length > 1) deleteNodes(selIds); else deleteNode(selIds[0]);
          return;
        }
      }
      if ((state.activePanel === 'tree' || state.activeTab === 'tree') && !state.modalOpen) {
        const ids = getSelectedNodeIds();
        if (!ids.length) return;
        let dx = 0, dy = 0;
        if (e.key === 'ArrowLeft') dx = -20;
        else if (e.key === 'ArrowRight') dx = 20;
        else if (e.key === 'ArrowUp') dy = -20;
        else if (e.key === 'ArrowDown') dy = 20;
        if (dx || dy) {
          e.preventDefault();
          for (const id of ids) {
            const pos = state.layout[id];
            if (!pos) continue;
            state.layout[id] = { x: pos.x + dx, y: pos.y + dy };
            const card = state.cardEls.get(id);
            if (card) {
              card.style.left = `${pos.x + dx}px`;
              card.style.top = `${pos.y + dy}px`;
              card._px = pos.x + dx;
              card._py = pos.y + dy;
            }
            const rect = state.cardRects.get(id);
            if (rect) { rect.x = pos.x + dx; rect.y = pos.y + dy; }
          }
          scheduleEdgesRender();
          recordHistory(ids.length > 1 ? '移动多个节点' : '移动节点', { mergeKey: `arrow:${ids.join('|')}` });
          scheduleWorkspaceSave();
        }
      }
    }
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Space') {
      state.spaceDown = false;
      const vp = $('#treeViewport');
      if (vp) vp.classList.remove('space-pan');
    }
  });
  window.addEventListener('blur', () => {
    state.spaceDown = false;
    const vp = $('#treeViewport');
    if (vp) vp.classList.remove('space-pan');
  });
  window.addEventListener('beforeunload', (e) => {
    if (state.dirty || state.itemsDirty || state.musicDirty || state.achDirty || hasPendingWholeDrafts()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
  window.addEventListener('resize', () => {
    refreshViewportSize();
    scheduleMinimapRender();
  });
  const treeViewport = $('#treeViewport');
  if (treeViewport && typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      refreshViewportSize();
      scheduleMinimapRender();
    });
    ro.observe(treeViewport);
  }
}

/* --------------------------------------------------------- init */

function applyTheme(theme, persist = true) {
  const t = theme === 'light' ? 'light' : 'dark';
  if (t === 'light') document.documentElement.setAttribute('data-vs-theme', 'light');
  else document.documentElement.removeAttribute('data-vs-theme');
  clearCssVarCache();
  if (persist) {
    try { localStorage.setItem('plotEditorTheme', t); } catch (_) { /* ignore */ }
  }
  const btn = $('#btnTheme');
  if (btn) btn.title = t === 'light' ? '切换为深色主题' : '切换为浅色主题';
  scheduleEdgesRender();
  scheduleMinimapRender();
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-vs-theme') === 'light' ? 'light' : 'dark';
  applyTheme(cur === 'light' ? 'dark' : 'light');
}

const tooltipState = { timer: 0, pending: null, active: null };

function clearTooltipTimer() {
  if (tooltipState.timer) {
    clearTimeout(tooltipState.timer);
    tooltipState.timer = 0;
  }
  tooltipState.pending = null;
}

function hideTooltipVisual() {
  const tip = document.getElementById('uiTooltip');
  if (tip) tip.classList.add('hidden');
}

function moveTitleToTooltipData(el) {
  if (!el || el.nodeType !== 1) return;
  const title = el.getAttribute('title');
  if (title === null) return;
  if (title.trim()) el.setAttribute('data-tooltip-title', title);
  else el.removeAttribute('data-tooltip-title');
  el.removeAttribute('title');
}

function migrateTooltipTitles(root) {
  if (!root || root.nodeType !== 1) return;
  if (root.hasAttribute('title')) moveTitleToTooltipData(root);
  if (root.querySelectorAll) root.querySelectorAll('[title]').forEach(moveTitleToTooltipData);
}

function hideTooltip() {
  clearTooltipTimer();
  hideTooltipVisual();
  tooltipState.active = null;
}

function showTooltip(el) {
  const tip = document.getElementById('uiTooltip');
  if (!tip || !el || !el.isConnected) return;
  moveTitleToTooltipData(el);
  const text = el.getAttribute('data-tooltip-title');
  if (!text || !text.trim()) return;
  tip.textContent = text.trim();
  tip.style.visibility = 'hidden';
  tip.classList.remove('hidden');
  const rect = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  const h = tip.offsetHeight;
  let left = rect.left + rect.width / 2 - w / 2;
  let top = rect.bottom + 8;
  if (top + h > window.innerHeight - 8) top = rect.top - h - 8;
  if (top < 8) top = Math.min(rect.bottom + 8, window.innerHeight - h - 8);
  left = Math.max(8, Math.min(left, window.innerWidth - w - 8));
  tip.style.left = `${Math.round(left)}px`;
  tip.style.top = `${Math.round(Math.max(8, top))}px`;
  tip.style.visibility = '';
  tooltipState.active = el;
}

function scheduleTooltip(el) {
  if (!el) return;
  moveTitleToTooltipData(el);
  const text = el.getAttribute('data-tooltip-title');
  if (!text || !text.trim()) {
    if (tooltipState.active || tooltipState.pending) hideTooltip();
    return;
  }
  if (tooltipState.active === el || tooltipState.pending === el) return;
  clearTooltipTimer();
  if (tooltipState.active) hideTooltip();
  tooltipState.pending = el;
  tooltipState.timer = setTimeout(() => {
    const target = tooltipState.pending;
    tooltipState.timer = 0;
    tooltipState.pending = null;
    if (target === el) showTooltip(el);
  }, 260);
}

let tooltipTitleObserver = null;

function initTooltips() {
  migrateTooltipTitles(document.body);
  if (!tooltipTitleObserver && document.body) {
    tooltipTitleObserver = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'attributes' && record.attributeName === 'title') {
          moveTitleToTooltipData(record.target);
        } else if (record.type === 'childList') {
          for (const node of record.addedNodes) {
            if (node.nodeType === 1) migrateTooltipTitles(node);
          }
        }
      }
    });
    tooltipTitleObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['title'] });
  }
  document.addEventListener('pointerover', (e) => {
    const el = e.target && e.target.closest ? e.target.closest('[title], [data-tooltip-title]') : null;
    if (!el) {
      if (tooltipState.active || tooltipState.pending) hideTooltip();
      return;
    }
    scheduleTooltip(el);
  });
  document.addEventListener('pointerout', (e) => {
    const to = e.relatedTarget;
    const active = tooltipState.active;
    if (active && (e.target === active || active.contains(e.target))) {
      if (!to || !active.contains(to)) hideTooltip();
      return;
    }
    const pending = tooltipState.pending;
    if (pending && (e.target === pending || pending.contains(e.target))) {
      if (!to || !pending.contains(to)) clearTooltipTimer();
    }
  });
  document.addEventListener('pointerdown', () => {
    if (tooltipState.active) hideTooltipVisual();
    else hideTooltip();
  }, true);
  document.addEventListener('scroll', hideTooltip, true);
  window.addEventListener('resize', hideTooltip);
  window.addEventListener('blur', hideTooltip);
}

async function init() {
  applyTheme(localStorage.getItem('plotEditorTheme') === 'light' ? 'light' : 'dark', false);
  state.collapsedNodes = loadCollapsedNodes();
  const savedAuto = localStorage.getItem('plotEditorAutoLayout');
  if (savedAuto === '0') $('#chkAutoLayout').checked = false;
  if (localStorage.getItem('plotEditorMinimap') === '0') {
    $('#chkMinimap').checked = false;
    $('#minimap').classList.add('hidden');
  }
  const savedView = localStorage.getItem('plotEditorTextView');
  if (savedView === 'paragraph' || savedView === 'sentence') state.textView = savedView;
  const savedRandomView = localStorage.getItem('plotEditorRandomTextView');
  if (savedRandomView === 'paragraph' || savedRandomView === 'sentence') state.randomTextView = savedRandomView;
  const savedSplitMode = localStorage.getItem('plotEditorSplitMode');
  if (savedSplitMode === 'sentence' || savedSplitMode === 'whole') state.splitMode = savedSplitMode;
  const savedSplitMax = localStorage.getItem('plotEditorSplitMaxLen');
  if (savedSplitMax !== null) {
    const n = Number(savedSplitMax);
    if (Number.isFinite(n)) state.splitMaxLen = n >= 8 ? clamp(n, 8, 200) : 0;
  }
  const svg = $('#treeSvg');
  svg.style.left = `${-SVG_OFFSET}px`;
  svg.style.top = `${-SVG_OFFSET}px`;
  svg.style.width = `${SVG_OFFSET * 2}px`;
  svg.style.height = `${SVG_OFFSET * 2}px`;
  initTooltips();
  initCustomControls();
  initPanelZoom();
  bindEvents();
  initDockLayout();
  if (typeof window !== 'undefined' && window.PlotPluginUI && typeof window.PlotPluginUI.init === 'function') {
    try { await window.PlotPluginUI.init(); } catch (err) { console.warn('[plugins] 初始化插件系统失败：', err); }
  }
  await loadPlot();
  if (window.PlotUpdater && typeof window.PlotUpdater.init === 'function') {
    try { window.PlotUpdater.init(); } catch (err) { console.warn('[updater] 初始化更新检查失败：', err); }
  }
}

document.addEventListener('DOMContentLoaded', init);
