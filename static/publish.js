'use strict';

/* =========================================================================
 * PlotEditor · 发布
 * 将当前脚本打包为可直接打开 / 部署的独立网页（单文件 HTML 或发布文件夹）。
 * 发布版不依赖编辑器、插件内核、服务器或网络资源。
 * ========================================================================= */

const PUBLISH_META_KEY = 'plotEditorPublishMeta';

function publishAssetUrl(name) {
  try {
    if (typeof SCRIPT_BASE_URL !== 'undefined' && SCRIPT_BASE_URL) return new URL(name, SCRIPT_BASE_URL).href;
  } catch (_) { /* ignore */ }
  return new URL(`static/${name}`, location.href).href;
}

async function publishFetchAsset(name) {
  const url = publishAssetUrl(name);
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`无法读取 ${name}（HTTP ${res.status}）`);
  return await res.text();
}

function publishEscapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function publishJsonForScript(value) {
  return JSON.stringify(value)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026')
    .replace(/\u2028/g, '\\u2028')
    .replace(/\u2029/g, '\\u2029');
}

function publishSafeName(value) {
  const raw = String(value || '').replace(/[\\/:*?"<>|]+/g, '_').replace(/[\r\n\t]+/g, ' ').trim();
  return raw || '未命名作品';
}

function publishSerializeJson(data) {
  if (typeof serializeForExport === 'function') return serializeForExport(data);
  return JSON.stringify(data, null, 2);
}

function publishClone(value) {
  try { return JSON.parse(JSON.stringify(value)); } catch (_) { return value; }
}

function publishFeatureFlags() {
  return {
    items: typeof featureEnabled === 'function' ? featureEnabled('items') : true,
    music: typeof featureEnabled === 'function' ? featureEnabled('music') : true,
    achievements: typeof featureEnabled === 'function' ? featureEnabled('achievements') : true,
    minigames: typeof featureEnabled === 'function' ? featureEnabled('minigames') : true,
    pinyin: typeof featureEnabled === 'function' ? featureEnabled('pinyin') : false,
  };
}

function publishNormalizeGame(game) {
  if (!game || !game.id) return null;
  const html = typeof game.html === 'string' && game.html.trim() ? game.html : '';
  let url = typeof game.url === 'string' ? game.url.trim() : '';
  if (html) url = '';
  return {
    id: String(game.id),
    name: String(game.name || game.id),
    description: String(game.description || ''),
    aliases: Array.isArray(game.aliases) ? game.aliases.map(String) : [],
    params: Array.isArray(game.params) ? game.params.map(String) : [],
    tags: Array.isArray(game.tags) ? game.tags.map(String) : [],
    version: String(game.version || ''),
    width: Number(game.width) || 960,
    height: Number(game.height) || 660,
    winVar: game.winVar ? String(game.winVar) : '',
    scoreVar: game.scoreVar ? String(game.scoreVar) : '',
    argWinVar: game.argWinVar ? String(game.argWinVar) : '',
    variables: game.variables && typeof game.variables === 'object' && !Array.isArray(game.variables)
      ? { ...game.variables }
      : {},
    html,
    url,
  };
}

async function publishCollectGames(flags) {
  if (!flags.minigames) return [];
  let svc = null;
  try {
    if (window.PlotKernel && typeof PlotKernel.hasService === 'function' && PlotKernel.hasService('minigames')) {
      svc = PlotKernel.getService('minigames');
    }
  } catch (_) { svc = null; }
  if (!svc || typeof svc.list !== 'function') return [];
  let list = [];
  try { list = svc.list() || []; } catch (_) { list = []; }
  const out = [];
  const seen = new Set();
  for (const info of list) {
    const id = info && info.id ? String(info.id) : '';
    if (!id || seen.has(id.toLowerCase())) continue;
    seen.add(id.toLowerCase());
    let raw = null;
    try { raw = typeof svc.get === 'function' ? svc.get(id) : info; } catch (_) { raw = info; }
    const game = publishNormalizeGame(raw);
    if (!game) continue;
    if (!game.html && game.url && !/^data:/i.test(game.url)) {
      try {
        const res = await fetch(game.url, { cache: 'no-store' });
        if (res.ok) {
          const text = await res.text();
          if (text && (/<html/i.test(text) || /<!doctype/i.test(text) || /<body/i.test(text))) {
            game.html = text;
            game.url = '';
          }
        }
      } catch (_) { /* 跨域或离线时保留外部 URL */ }
    }
    out.push(game);
  }
  return out;
}

const PUBLISH_AUDIO_MIME = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.webm': 'audio/webm',
};

function publishAudioMime(pathOrUrl) {
  const clean = String(pathOrUrl || '').split(/[?#]/)[0].toLowerCase();
  const dot = clean.lastIndexOf('.');
  if (dot < 0) return '';
  return PUBLISH_AUDIO_MIME[clean.slice(dot)] || '';
}

function publishBlobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(reader.error || new Error('读取音频失败'));
    reader.readAsDataURL(blob);
  });
}

function publishAudioCandidates(raw) {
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

async function publishFetchAudio(track) {
  const raw = String(track && track.file || '').trim();
  if (!raw) return { audioUrl: '', embedded: false, error: '缺少音频文件路径' };
  if (/^data:/i.test(raw)) return { audioUrl: raw, embedded: true };
  const mime = publishAudioMime(raw);
  const candidates = /^https?:\/\//i.test(raw)
    ? [raw]
    : (raw.startsWith('/') ? [raw] : publishAudioCandidates(raw));
  for (const url of candidates) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const buf = await res.arrayBuffer();
      if (!buf || !buf.byteLength) continue;
      const blob = new Blob([buf], { type: mime || res.headers.get('Content-Type') || 'audio/mpeg' });
      const dataUrl = await publishBlobToDataUrl(blob);
      if (dataUrl) return { audioUrl: dataUrl, embedded: true };
    } catch (_) { /* 尝试下一个地址 */ }
  }
  if (/^https?:\/\//i.test(raw)) return { audioUrl: raw, embedded: false, external: true };
  return { audioUrl: '', embedded: false, error: '找不到音频文件' };
}

async function publishCollectAudio(flags) {
  const info = { embedded: 0, external: 0, failed: [] };
  const audio = {};
  if (!flags.music) return { audio, info };
  const tracks = Array.isArray(state.musicData?.tracks) ? state.musicData.tracks : [];
  for (const track of tracks) {
    if (!track || track.id === undefined || track.id === null) continue;
    const id = String(track.id);
    if (!id) continue;
    const result = await publishFetchAudio(track);
    if (result.audioUrl) {
      audio[id] = result.audioUrl;
      if (result.embedded) info.embedded += 1;
      else info.external += 1;
    } else {
      info.failed.push({
        id,
        name: String(track.name || id),
        file: String(track.file || ''),
        error: result.error || '无法读取音频',
      });
    }
  }
  return { audio, info };
}

function publishBuildHtml(release, css, playerJs, playJs) {
  const title = publishEscapeHtml(release.meta.title || '未命名作品');
  const author = String(release.meta.author || '').trim();
  const desc = String(release.meta.description || '').trim();
  const runtimeRelease = { ...release };
  delete runtimeRelease.audioInfo;
  return [
    '<!doctype html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="generator" content="PlotEditor">',
    `<title>${title}</title>`,
    '<link rel="icon" href="data:,">',
    '<style>',
    css,
    '</style>',
    '</head>',
    '<body>',
    '<div id="releaseCover" class="release-cover">',
    '  <div class="release-cover-inner">',
    '    <p class="release-cover-kicker">互动剧情</p>',
    `    <h1 id="releaseTitle">${title}</h1>`,
    `    <p id="releaseAuthor" class="release-cover-author${author ? '' : ' hidden'}">${author ? `作者：${publishEscapeHtml(author)}` : ''}</p>`,
    `    <p id="releaseDesc" class="release-cover-desc${desc ? '' : ' hidden'}">${desc ? publishEscapeHtml(desc) : ''}</p>`,
    '    <button id="releaseStart" class="btn primary" type="button">开始游戏</button>',
    '    <p id="releaseHint" class="release-cover-hint">按 Enter / 空格也可以开始</p>',
    '  </div>',
    '</div>',
    '<div id="playOverlay" class="play-overlay hidden" role="dialog" aria-modal="true" aria-label="游玩脚本">',
    '  <div class="play-shell">',
    '    <header class="play-topbar">',
    '      <div class="play-title">',
    '        <span class="play-mark" aria-hidden="true">▶</span>',
    '        <div class="play-title-text">',
    '          <strong id="playScriptName">作品</strong>',
    '        </div>',
    '      </div>',
    '      <div class="play-actions">',
    '        <button id="btnPlayRestart" class="btn small ghost" type="button">重新开始</button>',
    '        <button id="btnPlayExit" class="btn small ghost" type="button">返回封面</button>',
    '      </div>',
    '    </header>',
    '    <div class="play-body">',
    '      <main id="playStage" class="play-stage" tabindex="-1">',
    '        <div class="play-stage-inner">',
    '          <div id="playStory" class="play-story"></div>',
    '          <div id="playChoices" class="play-choices"></div>',
    '        </div>',
    '      </main>',
    '    </div>',
    '  </div>',
    '  <div id="playToasts" class="play-toasts" aria-live="polite"></div>',
    '</div>',
    '<div id="modalBackdrop" class="modal-backdrop hidden">',
    '  <div class="modal" id="modal">',
    '    <div class="modal-head">',
    '      <h3 id="modalTitle">标题</h3>',
    '      <button id="modalClose" class="btn ghost small" type="button">✕</button>',
    '    </div>',
    '    <div class="modal-body" id="modalBody"></div>',
    '    <div class="modal-foot" id="modalFoot"></div>',
    '  </div>',
    '</div>',
    `<script>window.__PLOT_RELEASE__ = ${publishJsonForScript(runtimeRelease)};</script>`,
    `<script>${playerJs}</script>`,
    `<script>${playJs}</script>`,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}

function publishReleaseSummary(release) {
  const games = Array.isArray(release.games) ? release.games : [];
  const plot = release.script && release.script.plot ? release.script.plot : {};
  return {
    format: 'plot-editor-release-info',
    version: 1,
    meta: release.meta,
    features: release.features,
    counts: {
      nodes: Object.keys((plot && plot.nodes) || {}).length,
      items: Array.isArray(release.script?.items?.items) ? release.script.items.items.length : 0,
      music: Array.isArray(release.script?.music?.tracks) ? release.script.music.tracks.length : 0,
      achievements: Array.isArray(release.script?.achievements?.achievements) ? release.script.achievements.achievements.length : 0,
      games: games.length,
    },
    audio: release.audioInfo || { embedded: 0, external: 0, failed: [] },
    games: games.map(g => ({
      id: g.id,
      name: g.name,
      description: g.description,
      embedded: Boolean(g.html),
      url: g.url || '',
    })),
  };
}

function publishReadme(release) {
  const meta = release.meta || {};
  const summary = publishReleaseSummary(release);
  const lines = [
    String(meta.title || '未命名作品'),
    '',
    `由 PlotEditor 发布于 ${meta.publishedAt || ''}`,
    meta.author ? `作者：${meta.author}` : '',
    meta.description ? `简介：${meta.description}` : '',
    '',
    '如何游玩',
    '1. 双击 index.html，用浏览器打开即可开始游戏（无需联网、无需服务器）。',
    '2. 如果要发布到网站，把 index.html 作为入口上传到任意静态网站托管即可。',
    '',
    '本文件夹内容',
    '- index.html：独立可玩的网页版本（剧情、道具、音乐、成就、小游戏已内嵌）。',
    '- plot.json / items.json / music.json / achievements.json：脚本源数据。',
    '- release.json：发布信息与功能统计。',
    '',
    `内容统计：${summary.counts.nodes} 个节点 · ${summary.counts.items} 个道具 · ${summary.counts.music} 首音乐 · ${summary.counts.achievements} 个成就 · ${summary.counts.games} 个小游戏`,
    summary.audio.embedded ? `音乐：${summary.audio.embedded} 首已内嵌到 index.html，可离线播放。` : '',
    summary.audio.external ? `音乐：${summary.audio.external} 首使用外部音频地址，需要联网才能播放。` : '',
    summary.audio.failed.length ? `音乐：${summary.audio.failed.length} 首缺少可读取的音频文件（${summary.audio.failed.map(x => x.name).join('、')}）。` : '',
    '',
  ];
  return lines.filter(line => line !== null).join('\r\n');
}

async function publishBuildRelease(inputMeta = {}) {
  const plot = publishClone(state.data || { nodes: {}, start_node: '' });
  const nodes = plot.nodes && typeof plot.nodes === 'object' ? plot.nodes : {};
  const ids = Object.keys(nodes);
  if (!ids.length) throw new Error('当前脚本还没有节点，无法发布');
  const rawStart = typeof plot.start_node === 'string' ? plot.start_node.trim() : '';
  const startNode = rawStart || ids[0];
  if (!startNode || !nodes[startNode]) throw new Error(`起点节点「${rawStart || '（空）'}」不存在，无法发布`);
  const flags = publishFeatureFlags();
  const [games, css, playerJs, playJs, audioResult] = await Promise.all([
    publishCollectGames(flags),
    publishFetchAsset('player.css'),
    publishFetchAsset('player.js'),
    publishFetchAsset('play.js'),
    publishCollectAudio(flags),
  ]);
  const title = String(inputMeta.title || state.scriptName || '未命名作品').trim() || '未命名作品';
  const release = {
    format: 'plot-editor-release',
    version: 1,
    meta: {
      id: state.currentScriptId || '',
      title,
      author: String(inputMeta.author || '').trim(),
      description: String(inputMeta.description || '').trim(),
      scriptName: state.scriptName || '',
      publishedAt: new Date().toISOString(),
      startNode,
      originalStartNode: rawStart,
    },
    features: flags,
    script: {
      plot,
      items: publishClone(state.itemsData || { items: [] }),
      music: publishClone(state.musicData || { tracks: [] }),
      achievements: publishClone(state.achData || { achievements: [] }),
    },
    audio: audioResult.audio,
    audioInfo: audioResult.info,
    games,
  };
  const html = publishBuildHtml(release, css, playerJs, playJs);
  const warnings = [];
  if (audioResult.info.failed.length) {
    const names = audioResult.info.failed.map(x => x.name).join('、');
    warnings.push(`${audioResult.info.failed.length} 首音乐的音频文件无法读取（${names}），发布版中这些曲目不会播放`);
  }
  if (audioResult.info.external) {
    warnings.push(`${audioResult.info.external} 首音乐使用外部音频地址，发布后需要联网才能播放`);
  }
  return { release, html, warnings };
}

function publishBuildFiles(bundle) {
  const release = bundle.release;
  const files = [
    { name: 'index.html', text: bundle.html },
    { name: 'plot.json', text: publishSerializeJson(release.script.plot) },
    { name: 'items.json', text: publishSerializeJson(release.script.items) },
    { name: 'music.json', text: publishSerializeJson(release.script.music) },
    { name: 'achievements.json', text: publishSerializeJson(release.script.achievements) },
    { name: 'release.json', text: publishSerializeJson(publishReleaseSummary(release)) },
    { name: 'README.txt', text: publishReadme(release) },
  ];
  return files;
}

function publishNotifyWarnings(bundle) {
  const warnings = Array.isArray(bundle && bundle.warnings) ? bundle.warnings : [];
  for (const message of warnings) toast(message, 'warn');
}

function publishRememberMeta(inputMeta) {
  try {
    localStorage.setItem(PUBLISH_META_KEY, JSON.stringify({
      author: String(inputMeta.author || '').trim(),
      description: String(inputMeta.description || '').trim(),
    }));
  } catch (_) { /* ignore storage errors */ }
}

async function publishPreview(inputMeta) {
  const win = window.open('', '_blank');
  try {
    const bundle = await publishBuildRelease(inputMeta);
    const url = URL.createObjectURL(new Blob([bundle.html], { type: 'text/html;charset=utf-8' }));
    if (win) {
      win.location.href = url;
      toast('已在新标签页打开发布版预览', 'ok');
      publishNotifyWarnings(bundle);
    } else {
      toast('浏览器拦截了新标签页，请使用「下载 HTML」后打开', 'warn');
    }
    setTimeout(() => URL.revokeObjectURL(url), 120000);
  } catch (err) {
    try { if (win) win.close(); } catch (_) { /* ignore */ }
    throw err;
  }
}

async function publishDownloadHtml(inputMeta) {
  const bundle = await publishBuildRelease(inputMeta);
  const folder = publishSafeName(bundle.release.meta.title);
  const blob = new Blob([bundle.html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: `${folder}.html` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已下载 ${folder}.html`, 'ok');
  publishNotifyWarnings(bundle);
}

async function publishDownloadZip(inputMeta) {
  const bundle = await publishBuildRelease(inputMeta);
  const folder = publishSafeName(bundle.release.meta.title);
  const files = publishBuildFiles(bundle);
  const blob = buildZipBlob(files.map(f => ({ name: `${folder}/${f.name}`, text: f.text })));
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: `${folder}-发布.zip` });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast(`已下载 ${folder}-发布.zip`, 'ok');
  publishNotifyWarnings(bundle);
}

async function publishExportFolder(inputMeta) {
  if (typeof window.showDirectoryPicker !== 'function') {
    toast('当前浏览器不支持选择文件夹，已改为下载 ZIP', '');
    await publishDownloadZip(inputMeta);
    return;
  }
  let dir;
  try {
    dir = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    if (err && err.name === 'AbortError') return;
    throw err;
  }
  const bundle = await publishBuildRelease(inputMeta);
  const files = publishBuildFiles(bundle);
  for (const file of files) {
    const handle = await dir.getFileHandle(file.name, { create: true });
    const writable = await handle.createWritable();
    await writable.write(file.text);
    await writable.close();
  }
  toast(`已发布 ${files.length} 个文件到「${dir.name || '所选文件夹'}」`, 'ok');
  publishNotifyWarnings(bundle);
}

function openPublishModal() {
  if (!state.loaded) {
    toast('请先打开一个脚本', 'err');
    return;
  }
  const nodes = state.data && state.data.nodes && typeof state.data.nodes === 'object' ? state.data.nodes : {};
  if (!Object.keys(nodes).length) {
    toast('当前脚本还没有节点，无法发布', 'err');
    return;
  }
  if (typeof validateAll === 'function') validateAll();
  const issues = Array.isArray(state.issues) ? state.issues : [];
  const errors = issues.filter(it => it && it.severity === 'error');
  const warnings = issues.filter(it => it && it.severity === 'warning');
  const flags = publishFeatureFlags();
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(PUBLISH_META_KEY) || '{}') || {}; } catch (_) { saved = {}; }

  const titleInput = el('input', { type: 'text', value: state.scriptName || '未命名作品', placeholder: '作品标题' });
  const authorInput = el('input', { type: 'text', value: saved.author || '', placeholder: '可选' });
  const descInput = el('textarea', { class: 'publish-desc', placeholder: '可选：一两句话介绍这部作品' });
  descInput.value = saved.description || '';

  const form = el('div', { class: 'publish-form' },
    el('div', { class: 'publish-field' },
      el('label', null, '作品标题'),
      titleInput,
    ),
    el('div', { class: 'publish-field' },
      el('label', null, '作者'),
      authorInput,
    ),
    el('div', { class: 'publish-field' },
      el('label', null, '简介'),
      descInput,
    ),
  );

  const counts = [];
  counts.push(`节点 ${Object.keys(nodes).length}`);
  if (flags.items) counts.push(`道具 ${Array.isArray(state.itemsData?.items) ? state.itemsData.items.length : 0}`);
  else counts.push('道具已禁用');
  if (flags.music) counts.push(`音乐 ${Array.isArray(state.musicData?.tracks) ? state.musicData.tracks.length : 0}`);
  else counts.push('音乐已禁用');
  if (flags.achievements) counts.push(`成就 ${Array.isArray(state.achData?.achievements) ? state.achData.achievements.length : 0}`);
  else counts.push('成就已禁用');
  if (flags.minigames) {
    let gameCount = 0;
    try {
      if (window.PlotKernel && PlotKernel.hasService('minigames')) {
        const svc = PlotKernel.getService('minigames');
        gameCount = svc && typeof svc.list === 'function' ? (svc.list() || []).length : 0;
      }
    } catch (_) { gameCount = 0; }
    counts.push(`小游戏 ${gameCount}`);
  } else {
    counts.push('小游戏已禁用');
  }

  const summary = el('div', { class: 'publish-summary' },
    el('div', null, counts.join(' · ')),
    el('div', { class: 'muted small' }, '发布会生成一个独立的单文件 HTML：剧情、道具、音乐（音频文件会内嵌到页面）、成就与内嵌小游戏全部打包，双击即可离线游玩，也可以直接部署到任意静态网站。'),
  );

  const issuesBox = el('div', { class: 'publish-issues' });
  if (errors.length) {
    issuesBox.append(el('div', { class: 'publish-issue err' }, `校验未通过：发现 ${errors.length} 个错误，请先在「问题」页修复后再发布。`));
    for (const it of errors.slice(0, 5)) {
      const where = it.nodeId ? `[${it.nodeId}] ` : '';
      issuesBox.append(el('div', { class: 'publish-issue-line' }, `${where}${it.message || ''}`));
    }
    if (errors.length > 5) issuesBox.append(el('div', { class: 'publish-issue-line muted' }, `…还有 ${errors.length - 5} 个错误`));
  } else if (warnings.length) {
    issuesBox.append(el('div', { class: 'publish-issue warn' }, `校验通过，但有 ${warnings.length} 个警告（不影响发布）。`));
  } else {
    issuesBox.append(el('div', { class: 'publish-issue ok' }, '校验通过，没有错误或警告。'));
  }

  let busy = false;
  const actionButtons = [];
  const syncButtons = () => {
    for (const btn of actionButtons) btn.disabled = busy || errors.length > 0;
  };
  const readMeta = () => ({
    title: String(titleInput.value || '').trim() || state.scriptName || '未命名作品',
    author: String(authorInput.value || '').trim(),
    description: String(descInput.value || '').trim(),
  });
  const runAction = async (kind) => {
    if (busy || errors.length > 0) return;
    busy = true;
    syncButtons();
    const meta = readMeta();
    try {
      if (kind === 'preview') await publishPreview(meta);
      else if (kind === 'html') await publishDownloadHtml(meta);
      else if (kind === 'zip') await publishDownloadZip(meta);
      else if (kind === 'folder') await publishExportFolder(meta);
      publishRememberMeta(meta);
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      toast(`发布失败：${err && err.message ? err.message : err}`, 'err');
    } finally {
      busy = false;
      syncButtons();
    }
  };

  const btnClose = el('button', { class: 'btn ghost', type: 'button', on: { click: closeModal } }, '关闭');
  const btnPreview = el('button', { class: 'btn', type: 'button', on: { click: () => runAction('preview') } }, '预览');
  const btnHtml = el('button', { class: 'btn primary', type: 'button', on: { click: () => runAction('html') } }, '下载 HTML');
  const btnZip = el('button', { class: 'btn', type: 'button', on: { click: () => runAction('zip') } }, '下载 ZIP');
  const btnFolder = el('button', { class: 'btn', type: 'button', on: { click: () => runAction('folder') } }, '选择文件夹导出');
  actionButtons.push(btnPreview, btnHtml, btnZip, btnFolder);
  syncButtons();

  const body = el('div');
  body.append(form, summary, issuesBox);
  openModal({
    title: '发布作品',
    body,
    wide: true,
    buttons: [btnClose, btnPreview, btnZip, btnFolder, btnHtml],
  });
}

window.PlotPublisher = {
  open: openPublishModal,
  build: publishBuildRelease,
  files: publishBuildFiles,
  preview: publishPreview,
  downloadHtml: publishDownloadHtml,
  downloadZip: publishDownloadZip,
  exportFolder: publishExportFolder,
};
