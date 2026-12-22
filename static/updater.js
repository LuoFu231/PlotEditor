'use strict';

/* PlotEditor · 检查更新与用户确认后自动更新 */
(() => {
  const DEFAULT_REPO = 'LuoFu231/PlotEditor';
  const API_BASE = 'https://api.github.com';
  const PROMPTED_KEY = 'plotEditorUpdatePrompted';
  const UPDATE_SCRIPT_URL = document.currentScript && document.currentScript.src
    ? document.currentScript.src
    : new URL('static/updater.js', location.href).toString();
  const STATIC_BASE = new URL('./', UPDATE_SCRIPT_URL);

  let versionInfo = { version: '', repo: DEFAULT_REPO };
  let lastInfo = null;
  let busy = false;

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

  function normalizeVersion(value) {
    return String(value || '').trim().replace(/^[vV]/, '');
  }

  function parseVersion(value) {
    const m = String(value || '').trim().match(/^[vV]?(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
    if (!m) return null;
    const nums = [Number(m[1] || 0), Number(m[2] || 0), Number(m[3] || 0)];
    const pre = m[4] || '';
    return { nums, pre };
  }

  function compareVersion(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (!pa || !pb) return 0;
    for (let i = 0; i < 3; i++) {
      if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] - pb.nums[i];
    }
    if (!pa.pre && !pb.pre) return 0;
    if (!pa.pre) return 1;
    if (!pb.pre) return -1;
    const sa = pa.pre.split('.');
    const sb = pb.pre.split('.');
    const len = Math.max(sa.length, sb.length);
    for (let i = 0; i < len; i++) {
      const xa = sa[i];
      const xb = sb[i];
      if (xa === undefined) return -1;
      if (xb === undefined) return 1;
      const na = /^\d+$/.test(xa);
      const nb = /^\d+$/.test(xb);
      if (na && nb) {
        if (Number(xa) !== Number(xb)) return Number(xa) - Number(xb);
      } else if (na !== nb) {
        return na ? -1 : 1;
      } else if (xa !== xb) {
        return xa < xb ? -1 : 1;
      }
    }
    return 0;
  }

  function isNewer(latest, current) {
    if (!parseVersion(latest) || !parseVersion(current)) return false;
    return compareVersion(latest, current) > 0;
  }

  async function readVersionFile() {
    try {
      const res = await fetch(new URL('version.json', STATIC_BASE), { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const version = normalizeVersion(data && data.version);
      const repo = String((data && data.repo) || DEFAULT_REPO).trim().replace(/^\/+|\/+$/g, '') || DEFAULT_REPO;
      if (version) versionInfo = { version, repo };
      return versionInfo;
    } catch (e) {
      return versionInfo;
    }
  }

  async function fetchJSON(url) {
    const res = await fetch(url, { cache: 'no-store', headers: { Accept: 'application/vnd.github+json' } });
    if (res.status === 404) return null;
    if (!res.ok) {
      if (res.status === 403 || res.status === 429) throw new Error(`GitHub API 访问受限（HTTP ${res.status}）`);
      throw new Error(`HTTP ${res.status}`);
    }
    return res.json();
  }

  async function checkStaticUpdate() {
    const v = await readVersionFile();
    const repo = v.repo || DEFAULT_REPO;
    let latest = null;
    const release = await fetchJSON(`${API_BASE}/repos/${repo}/releases/latest`);
    if (release && release.tag_name) {
      const version = normalizeVersion(release.tag_name);
      if (parseVersion(version)) {
        latest = {
          tag: String(release.tag_name),
          latestVersion: version,
          name: release.name || release.tag_name,
          notes: release.body || '',
          publishedAt: release.published_at || '',
          htmlUrl: release.html_url || `https://github.com/${repo}/releases/tag/${encodeURIComponent(release.tag_name)}`,
          source: 'release',
        };
      }
    }
    if (!latest) {
      const tags = await fetchJSON(`${API_BASE}/repos/${repo}/tags?per_page=100`);
      if (!Array.isArray(tags)) throw new Error('仓库里没有找到可用的版本标签');
      for (const item of tags) {
        const tag = String((item && item.name) || '').trim();
        const version = normalizeVersion(tag);
        if (!parseVersion(version)) continue;
        if (!latest || compareVersion(version, latest.latestVersion) > 0) {
          latest = {
            tag,
            latestVersion: version,
            name: tag,
            notes: '',
            publishedAt: '',
            htmlUrl: `https://github.com/${repo}/releases/tag/${encodeURIComponent(tag)}`,
            source: 'tag',
          };
        }
      }
    }
    if (!latest) throw new Error('仓库里没有找到可用的版本标签');
    return {
      ok: true,
      currentVersion: v.version || '',
      latestVersion: latest.latestVersion,
      tag: latest.tag,
      name: latest.name,
      notes: latest.notes,
      publishedAt: latest.publishedAt,
      htmlUrl: latest.htmlUrl,
      repo,
      source: latest.source,
      updateAvailable: isNewer(latest.latestVersion, v.version || ''),
      mode: 'static',
      canAutoUpdate: false,
      checkedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };
  }

  async function checkForUpdate({ manual = false } = {}) {
    if (busy) return null;
    busy = true;
    const btn = document.querySelector('#btnCheckUpdate');
    if (btn) btn.disabled = true;
    try {
      let info;
      if (state.staticMode) {
        info = await checkStaticUpdate();
      } else {
        const res = await fetch('/api/update/check', { cache: 'no-store' });
        let data;
        try { data = await res.json(); } catch (e) { throw new Error(`服务器响应异常（HTTP ${res.status}）`); }
        if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
        info = data;
      }
      lastInfo = info;
      updateButton(info);
      if (info.updateAvailable) {
        const prompted = sessionStorage.getItem(PROMPTED_KEY);
        if (manual || prompted !== info.latestVersion) {
          if (!manual) {
            try { sessionStorage.setItem(PROMPTED_KEY, info.latestVersion); } catch (e) { /* ignore */ }
          }
          showUpdateModal(info);
        }
      } else if (manual) {
        toast(`已是最新版本 v${info.currentVersion || versionInfo.version || '?'}`, 'ok');
      }
      return info;
    } catch (err) {
      if (manual) toast(`检查更新失败：${err && err.message ? err.message : err}`, 'err');
      return null;
    } finally {
      busy = false;
      if (btn) btn.disabled = false;
    }
  }

  function updateButton(info) {
    const btn = document.querySelector('#btnCheckUpdate');
    if (!btn) return;
    const current = (info && info.currentVersion) || versionInfo.version || '';
    if (info && info.updateAvailable) {
      btn.textContent = `有更新 v${info.latestVersion}`;
      btn.classList.add('primary');
      btn.title = `发现新版本 v${info.latestVersion}（当前 v${current}），点击查看并更新`;
    } else {
      btn.textContent = '检查更新';
      btn.classList.remove('primary');
      btn.title = current ? `当前版本 v${current}，点击检查更新` : '检查更新';
    }
  }

  function showUpdateModal(info) {
    const current = info.currentVersion || versionInfo.version || '?';
    const latest = info.latestVersion;
    const body = el('div');
    body.append(el('p', null, `发现新版本 v${latest}（当前版本 v${current}）。`));
    if (info.name && info.name !== info.tag) {
      body.append(el('p', { class: 'muted small' }, `版本名称：${info.name}`));
    }
    if (info.notes) {
      body.append(el('p', { class: 'muted small' }, '更新说明：'));
      body.append(el('pre', {
        class: 'plugin-api-doc',
        style: { maxHeight: '28vh' },
      }, String(info.notes)));
    }
    if (info.publishedAt) {
      body.append(el('p', { class: 'muted small' }, `发布时间：${info.publishedAt}`));
    }
    body.append(el('p', { class: 'muted small' },
      state.staticMode
        ? '当前是在线版（GitHub Pages）。确认后会刷新页面以加载最新版本。'
        : '确认后会自动下载并替换程序文件（保留 data/、backups/ 和 .workspace.json），完成后服务会自动重启并刷新页面。'));
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      closeModal();
    };
    const confirmBtn = el('button', { class: 'btn primary', type: 'button' }, state.staticMode ? '立即刷新' : '立即更新');
    confirmBtn.addEventListener('click', async () => {
      if (confirmBtn.disabled) return;
      confirmBtn.disabled = true;
      confirmBtn.textContent = state.staticMode ? '正在刷新…' : '正在更新…';
      if (state.staticMode) {
        finish();
        const url = new URL(location.href);
        url.searchParams.set('_update', String(Date.now()));
        location.replace(url.toString());
        return;
      }
      await applyLocalUpdate(info, finish);
    });
    openModal({
      title: `发现新版本 v${latest}`,
      body,
      buttons: [
        el('button', { class: 'btn ghost', type: 'button', on: { click: finish } }, '稍后'),
        confirmBtn,
      ],
      onClose: () => { settled = true; },
    });
  }

  async function applyLocalUpdate(info, finish) {
    try {
      const res = await fetch('/api/update/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tag: info.tag, version: info.latestVersion }),
      });
      let data;
      try { data = await res.json(); } catch (e) { throw new Error(`服务器响应异常（HTTP ${res.status}）`); }
      if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
      finish();
      if (!data.updated) {
        toast(`已是最新版本 v${data.version || info.currentVersion}`, 'ok');
        return;
      }
      if (data.restarting) {
        setStatus(`更新完成，正在重启服务并刷新页面…`);
        const ok = await waitForRestart(data.version || info.latestVersion);
        if (ok) {
          location.reload();
          return;
        }
        toast(`已更新到 v${data.version || info.latestVersion}，但自动重启超时；请重新启动本地服务后刷新页面`, 'err');
        return;
      }
      toast(`已更新到 v${data.version || info.latestVersion}，请重新启动本地服务后刷新页面`, 'ok');
    } catch (err) {
      finish();
      toast(`更新失败：${err && err.message ? err.message : err}`, 'err');
    }
  }

  async function waitForRestart(targetVersion) {
    await sleep(800);
    const deadline = Date.now() + 25000;
    while (Date.now() < deadline) {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) {
          const data = await res.json().catch(() => null);
          if (data && data.ok && (!targetVersion || data.version === targetVersion)) return true;
        }
      } catch (e) { /* 服务重启期间连接失败属正常 */ }
      await sleep(500);
    }
    return false;
  }

  function init() {
    const btn = document.querySelector('#btnCheckUpdate');
    if (btn) {
      btn.addEventListener('click', () => checkForUpdate({ manual: true }));
    }
    readVersionFile().then((v) => {
      updateButton(lastInfo || { currentVersion: v.version, updateAvailable: false });
    });
    setTimeout(() => {
      checkForUpdate({ manual: false });
    }, 1400);
  }

  window.PlotUpdater = {
    init,
    checkForUpdate,
    getLastInfo: () => lastInfo,
    getVersionInfo: () => ({ ...versionInfo }),
  };
})();
