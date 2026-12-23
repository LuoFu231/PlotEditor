/* ============================================================================
 * PlotEditor 插件内核（Cordis 风格）
 * 只负责：插件加载 / 卸载 / 依赖、服务容器、事件总线、可回滚副作用。
 * 编辑器、工具、提示词、命令、存储、UI、MCP 等能力全部由插件提供。
 * 完整 API 文档见 static/plugin-api.md。
 * ========================================================================== */

(function (global) {
  'use strict';

  const KERNEL_API_VERSION = '1.0.0';
  const DEFAULT_PLUGIN_API_VERSION = '^1.0.0';
  const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const BUILTIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

  function parseSemver(value) {
    const m = String(value == null ? '' : value).trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3])];
  }

  function compareSemver(a, b) {
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
    }
    return 0;
  }

  function satisfiesApiRange(range, version) {
    const rawRange = String(range == null ? '' : range).trim();
    const current = parseSemver(version);
    if (!current) return false;
    if (!rawRange || rawRange === '*' || rawRange === 'x' || rawRange === 'X') return true;
    const branches = rawRange.split('||');
    for (const branchRaw of branches) {
      const branch = branchRaw.trim();
      if (!branch) continue;
      const tokens = branch.replace(/(>=|<=|>|<|=|\^|~)\s+/g, '$1').split(/\s+/).filter(Boolean);
      let ok = true;
      for (const token of tokens) {
        if (token === '*' || token === 'x' || token === 'X') continue;
        const m = token.match(/^(>=|<=|>|<|=|\^|~)?(.*)$/);
        const op = (m && m[1]) || '';
        const ver = parseSemver(m ? m[2] : token);
        if (!ver) { ok = false; break; }
        const cmp = compareSemver(current, ver);
        if (op === '' || op === '=') {
          if (cmp !== 0) { ok = false; break; }
        } else if (op === '>') {
          if (cmp <= 0) { ok = false; break; }
        } else if (op === '>=') {
          if (cmp < 0) { ok = false; break; }
        } else if (op === '<') {
          if (cmp >= 0) { ok = false; break; }
        } else if (op === '<=') {
          if (cmp > 0) { ok = false; break; }
        } else if (op === '^') {
          if (cmp < 0) { ok = false; break; }
          if (ver[0] > 0) {
            if (current[0] !== ver[0]) { ok = false; break; }
          } else if (ver[1] > 0) {
            if (current[0] !== 0 || current[1] !== ver[1]) { ok = false; break; }
          } else if (current[0] !== 0 || current[1] !== 0 || current[2] !== ver[2]) {
            ok = false; break;
          }
        } else if (op === '~') {
          if (cmp < 0 || current[0] !== ver[0] || current[1] !== ver[1]) { ok = false; break; }
        } else {
          ok = false; break;
        }
      }
      if (ok) return true;
    }
    return false;
  }

  function normalizePluginApiVersion(value) {
    const text = String(value == null ? '' : value).trim();
    return text || DEFAULT_PLUGIN_API_VERSION;
  }

  function emptyStats() {
    return { services: [], tools: [], commands: [], prompts: [], panels: [], tabs: [], styles: [], ui: [] };
  }

  const UI_REGISTRY_METHODS = {
    registerPanel: { kind: 'panels', idKey: 'id' },
    registerTab: { kind: 'tabs', idKey: 'id' },
    addTab: { kind: 'tabs', idKey: 'id' },
    registerToolbarButton: { kind: 'ui', idKey: 'id' },
    addButton: { kind: 'ui', idKey: 'id' },
    addStyle: { kind: 'styles', idKey: 'id', sourceMode: 'addStyle' },
    registerStyle: { kind: 'styles', idKey: 'id', sourceMode: 'addStyle' },
    mount: { kind: 'ui', idKey: 'id', sourceArg: 2, createOptions: true },
    addClass: { kind: 'ui', idKey: 'id' },
    removeClass: { kind: 'ui', idKey: 'id' },
    setAttribute: { kind: 'ui', idKey: 'id' },
    removeAttribute: { kind: 'ui', idKey: 'id' },
    setStyle: { kind: 'ui', idKey: 'id' },
    setCSSVar: { kind: 'ui', idKey: 'id' },
  };

  function formatLogArgs(args) {
    return (Array.isArray(args) ? args : [args]).map((arg) => {
      if (typeof arg === 'string') return arg;
      if (arg instanceof Error) return arg.message || String(arg);
      try {
        const text = JSON.stringify(arg);
        return text === undefined ? String(arg) : text;
      } catch (err) {
        return String(arg);
      }
    }).join(' ');
  }

  function addUnique(list, value) {
    if (value && !list.includes(value)) list.push(value);
  }

  function removeItem(list, value) {
    const i = list.indexOf(value);
    if (i >= 0) list.splice(i, 1);
  }

  class PlotKernelRuntime {
    constructor() {
      this.apiVersion = KERNEL_API_VERSION;
      this.services = new Map();
      this.listeners = new Map();
      this.plugins = new Map();
      this.order = [];
      this.toolEpoch = 0;
      this.booted = false;
      this.bootPromise = null;
    }

    /* ------------------------------------------------------------ services */

    hasService(name) {
      return this.services.has(name);
    }

    getService(name) {
      const rec = this.services.get(name);
      return rec ? rec.value : undefined;
    }

    _appendPluginLog(pluginId, level, args) {
      const rec = this.plugins.get(pluginId);
      if (!rec) return;
      if (!Array.isArray(rec.logs)) rec.logs = [];
      const line = formatLogArgs(args);
      rec.logs.push({ time: new Date().toISOString(), level: level || 'info', message: line });
      if (rec.logs.length > 200) rec.logs.splice(0, rec.logs.length - 200);
    }

    getPluginLogs(pluginId) {
      const rec = this.plugins.get(pluginId);
      if (!rec) return [];
      return (rec.logs || []).map(entry => ({ ...entry }));
    }

    clearPluginLogs(pluginId) {
      const rec = this.plugins.get(pluginId);
      if (rec) rec.logs = [];
    }

    requireService(name) {
      if (!this.services.has(name)) throw new Error(`缺少服务「${name}」`);
      return this.services.get(name).value;
    }

    has(name) { return this.hasService(name); }
    get(name) { return this.getService(name); }
    require(name) { return this.requireService(name); }
    isApiVersionCompatible(required) {
      return satisfiesApiRange(normalizePluginApiVersion(required), this.apiVersion);
    }

    _provideOwned(owner, name, value, opts = {}) {
      if (!name || typeof name !== 'string') throw new Error('服务名必须是非空字符串');
      const existing = this.services.get(name);
      if (existing && !opts.override) {
        throw new Error(`服务「${name}」已由 ${existing.owner || '其他插件'} 提供；如需替换请传 { override: true }`);
      }
      const record = { value, owner, previous: existing || null };
      this.services.set(name, record);
      this.emitSync('service/provided', { name, owner, value });
      return () => {
        const cur = this.services.get(name);
        if (!cur || cur.value !== value) return;
        if (record.previous && record.previous.value !== undefined) {
          this.services.set(name, record.previous);
        } else {
          this.services.delete(name);
        }
        this.emitSync('service/removed', { name, owner });
      };
    }

    /* -------------------------------------------------------------- events */

    on(event, handler, opts = {}) {
      if (typeof event !== 'string' || !event) throw new Error('事件名必须是非空字符串');
      if (typeof handler !== 'function') throw new Error('事件处理函数必须是函数');
      const entry = { handler, owner: opts.owner || null, once: Boolean(opts.once) };
      let set = this.listeners.get(event);
      if (!set) {
        set = new Set();
        this.listeners.set(event, set);
      }
      set.add(entry);
      return () => {
        const cur = this.listeners.get(event);
        if (!cur) return;
        cur.delete(entry);
        if (!cur.size) this.listeners.delete(event);
      };
    }

    once(event, handler, opts = {}) {
      return this.on(event, handler, { ...opts, once: true });
    }

    emitSync(event, payload) {
      const set = this.listeners.get(event);
      if (!set) return [];
      const results = [];
      for (const entry of Array.from(set)) {
        const cur = this.listeners.get(event);
        if (!cur || !cur.has(entry)) continue;
        if (entry.once) {
          cur.delete(entry);
          if (!cur.size) this.listeners.delete(event);
        }
        try {
          const r = entry.handler(payload);
          if (r && typeof r.catch === 'function') {
            r.catch((err) => this.reportRuntimeError(entry.owner, err, `事件 ${event}`));
          } else if (r !== undefined) {
            results.push(r);
          }
        } catch (err) {
          this.reportRuntimeError(entry.owner, err, `事件 ${event}`);
        }
      }
      return results;
    }

    async emit(event, payload) {
      const set = this.listeners.get(event);
      if (!set) return [];
      const results = [];
      for (const entry of Array.from(set)) {
        const cur = this.listeners.get(event);
        if (!cur || !cur.has(entry)) continue;
        if (entry.once) {
          cur.delete(entry);
          if (!cur.size) this.listeners.delete(event);
        }
        try {
          const r = await entry.handler(payload);
          if (r !== undefined) results.push(r);
        } catch (err) {
          this.reportRuntimeError(entry.owner, err, `事件 ${event}`);
        }
      }
      return results;
    }

    reportRuntimeError(pluginId, err, context) {
      const errObj = err instanceof Error ? err : new Error(String(err == null ? '' : err));
      let id = String(pluginId || '').trim();
      if (!id) {
        const m = String(errObj.stack || '').match(/plot-plugin:\/\/([^\s/]+?)\.js/);
        if (m) id = m[1];
      }
      const message = errObj.message || String(errObj);
      const text = context ? `${context}：${message}` : message;
      const rec = id ? this.plugins.get(id) : null;
      if (rec) {
        this._appendPluginLog(id, 'error', [text]);
        rec.runtimeError = text;
        rec.runtimeErrorAt = new Date().toISOString();
      }
      const now = Date.now();
      const last = this._lastRuntimeErrorToast;
      const toastable = !(last && last.id === id && last.message === message && now - last.at < 1500);
      if (toastable && typeof global !== 'undefined' && typeof global.toast === 'function') {
        try { global.toast(`插件${id ? `「${id}」` : ''}运行时错误：${message}`, 'err'); } catch (e) { /* ignore */ }
        this._lastRuntimeErrorToast = { id, message, at: now };
      }
      console.error(`[plugin:${id || 'unknown'}] ${text}`, errObj);
      if (!this._reportingRuntimeError) {
        this._reportingRuntimeError = true;
        try { this.emitSync('plugin/runtime-error', { id, error: errObj, message, context: context || '' }); } catch (e) { /* ignore */ }
        this._reportingRuntimeError = false;
      }
      if (typeof global !== 'undefined' && global.PlotPluginUI && typeof global.PlotPluginUI.refresh === 'function') {
        try { global.PlotPluginUI.refresh(); } catch (e) { /* ignore */ }
      }
      return text;
    }

    /* ------------------------------------------------------------- plugins */

    _newRecord(input, builtin) {
      return {
        id: input.id,
        name: input.name || input.id,
        description: input.description || '',
        version: input.version || '1.0.0',
        apiVersion: builtin && !input.apiVersion ? '*' : normalizePluginApiVersion(input.apiVersion),
        permissions: Array.isArray(input.permissions) ? input.permissions.slice() : [],
        enabled: input.enabled !== false,
        builtin: Boolean(builtin),
        protected: Boolean(input.protected),
        code: builtin ? '' : String(input.code || ''),
        builtinSource: builtin ? String(input.apply || '') : '',
        config: input.config && typeof input.config === 'object' && !Array.isArray(input.config) ? input.config : {},
        dependencies: Array.isArray(input.dependencies) ? input.dependencies.map(String).filter(Boolean) : [],
        pendingEnable: Boolean(input.pendingEnable),
        logs: [],
        createdAt: input.createdAt || '',
        updatedAt: input.updatedAt || '',
        runtimeError: '',
        runtimeErrorAt: '',
        status: 'registered',
        error: '',
        stats: emptyStats(),
        _apply: builtin ? input.apply : null,
        _disposers: [],
        _promise: null,
      };
    }

    registerBuiltin(def) {
      if (!def || typeof def !== 'object') throw new Error('内置插件定义必须是对象');
      if (!BUILTIN_ID_RE.test(def.id || '')) throw new Error(`插件 id 不合法：${def.id}`);
      if (this.plugins.has(def.id)) throw new Error(`插件 id 重复：${def.id}`);
      if (typeof def.apply !== 'function') throw new Error(`内置插件 ${def.id} 缺少 apply 函数`);
      const rec = this._newRecord(def, true);
      this.plugins.set(rec.id, rec);
      this.order.push(rec.id);
      return rec;
    }

    registerUser(input) {
      if (!input || typeof input !== 'object') throw new Error('插件记录必须是对象');
      const id = String(input.id || '').trim();
      if (!PLUGIN_ID_RE.test(id)) throw new Error('插件 id 只能包含字母、数字、点、下划线、连字符（1–64 位，且不能以符号开头）');
      const existing = this.plugins.get(id);
      if (existing && existing.builtin) throw new Error(`插件 id「${id}」与内置插件冲突`);
      if (existing && existing.status !== 'disabled') {
        this._rollback(existing, existing._disposers);
        existing.status = 'registered';
        existing._promise = null;
      }
      const rec = this._newRecord(input, false);
      this.plugins.set(id, rec);
      if (!this.order.includes(id)) this.order.push(id);
      this.emitSync('plugin/registered', { id });
      return rec;
    }

    getPluginRecord(id) {
      return this.plugins.get(id) || null;
    }

    pluginInfo(idOrRecord) {
      const rec = typeof idOrRecord === 'string' ? this.plugins.get(idOrRecord) : idOrRecord;
      if (!rec) return null;
      return {
        id: rec.id,
        name: rec.name,
        description: rec.description,
        version: rec.version,
        apiVersion: rec.apiVersion || DEFAULT_PLUGIN_API_VERSION,
        permissions: rec.permissions.slice(),
        enabled: rec.enabled,
        builtin: rec.builtin,
        protected: rec.protected,
        status: rec.status,
        error: rec.error,
        dependencies: (rec.dependencies || []).slice(),
        pendingEnable: Boolean(rec.pendingEnable),
        logCount: Array.isArray(rec.logs) ? rec.logs.length : 0,
        config: rec.config,
        stats: {
          services: rec.stats.services.slice(),
          tools: rec.stats.tools.slice(),
          commands: rec.stats.commands.slice(),
          prompts: rec.stats.prompts.slice(),
          panels: rec.stats.panels.slice(),
          tabs: rec.stats.tabs.slice(),
          styles: rec.stats.styles.slice(),
          ui: rec.stats.ui.slice(),
        },
        codeLength: rec.builtin ? (rec.builtinSource || '').length : rec.code.length,
        readonly: Boolean(rec.builtin),
        runtimeError: rec.runtimeError || '',
        updatedAt: rec.updatedAt || '',
      };
    }

    listPluginInfos() {
      return this.order.map(id => this.pluginInfo(id)).filter(Boolean);
    }

    _api(pluginId) {
      return { version: this.apiVersion, kernel: this, pluginId };
    }

    evaluatePluginSource(id, code) {
      const src = String(code == null ? '' : code);
      if (!src.trim()) throw new Error('插件代码不能为空');
      try {
        return new Function('ctx', 'api', `${src}\n//# sourceURL=plot-plugin://${id}.js`);
      } catch (err) {
        throw new Error(`插件代码语法错误：${err && err.message ? err.message : err}`);
      }
    }

    _rollback(record, disposers) {
      const list = Array.isArray(disposers) ? disposers.slice().reverse() : [];
      for (const fn of list) {
        try {
          fn();
        } catch (err) {
          console.warn(`[PlotKernel] 回滚插件 ${record.id} 出错：`, err);
        }
      }
      if (Array.isArray(disposers)) disposers.length = 0;
      record.stats = emptyStats();
    }

    _makeContext(record, disposers) {
      const kernel = this;
      const pluginId = record.id;
      const scoped = new Map();
      const warnedServices = new Set();
      const warnMissingService = (name) => {
        if (warnedServices.has(name)) return;
        warnedServices.add(name);
        const message = `访问服务「${name}」时服务尚未就绪；请确认已在 dependencies 中声明该依赖并等待依赖加载`;
        kernel._appendPluginLog(pluginId, 'warn', [message]);
        console.warn(`[plugin:${pluginId}] ${message}`);
      };

      const track = (kind, key, off) => {
        let done = false;
        const dispose = () => {
          if (done) return;
          done = true;
          try {
            off();
          } catch (err) {
            console.warn(`[PlotKernel] 清理 ${pluginId} ${kind} ${key} 出错：`, err);
          }
          removeItem(record.stats[kind], key);
        };
        disposers.push(dispose);
        addUnique(record.stats[kind], key);
        return dispose;
      };

      let trackSeq = 0;
      const trackedRegistry = (name, spec) => {
        if (!kernel.hasService(name)) return undefined;
        if (scoped.has(name)) return scoped.get(name);
        const raw = kernel.getService(name);
        const proxy = new Proxy(raw, {
          get(target, prop) {
            const cfg = spec && Object.prototype.hasOwnProperty.call(spec, prop) ? spec[prop] : null;
            if (cfg) {
              const injectSource = (args) => {
                if (cfg.injectSource === false) return;
                const injectInto = (index, create) => {
                  const cur = args[index];
                  if (cur && typeof cur === 'object' && !Array.isArray(cur)) {
                    if (!cur.source) args[index] = { ...cur, source: pluginId };
                  } else if (create && cur == null) {
                    args[index] = { source: pluginId };
                  }
                };
                if (cfg.sourceMode === 'addStyle') {
                  const first = args[0];
                  if (first && typeof first === 'object' && !Array.isArray(first)) injectInto(0, false);
                  else injectInto(1, true);
                  return;
                }
                injectInto(Number.isInteger(cfg.sourceArg) ? cfg.sourceArg : 0, Boolean(cfg.createOptions));
              };
              return (...args) => {
                injectSource(args);
                const idKey = cfg.idKey || 'id';
                let key = '';
                const first = args[0];
                if (first && typeof first === 'object' && !Array.isArray(first)) {
                  key = String(first[idKey] || '').trim();
                } else if (cfg.sourceMode === 'addStyle' && args[1] && typeof args[1] === 'object' && !Array.isArray(args[1])) {
                  key = String(args[1][idKey] || '').trim();
                } else if (Number.isInteger(cfg.sourceArg)) {
                  const opts = args[cfg.sourceArg];
                  if (opts && typeof opts === 'object' && !Array.isArray(opts)) key = String(opts[idKey] || '').trim();
                }
                if (!key) key = `${cfg.keyPrefix || prop}:${++trackSeq}`;
                const off = target[prop](...args);
                return typeof off === 'function' ? track(cfg.kind || 'ui', key, off) : off;
              };
            }
            const value = target[prop];
            return typeof value === 'function' ? value.bind(target) : value;
          },
        });
        scoped.set(name, proxy);
        return proxy;
      };

      const ctx = {
        id: pluginId,
        pluginId,
        apiVersion: this.apiVersion,
        kernel,
        config: record.config && typeof record.config === 'object' ? record.config : {},
        log: (...args) => {
          kernel._appendPluginLog(pluginId, 'info', args);
          console.log(`[plugin:${pluginId}]`, ...args);
        },
        warn: (...args) => {
          kernel._appendPluginLog(pluginId, 'warn', args);
          console.warn(`[plugin:${pluginId}]`, ...args);
        },
        error: (...args) => {
          kernel._appendPluginLog(pluginId, 'error', args);
          console.error(`[plugin:${pluginId}]`, ...args);
        },
        effect(fn) {
          if (typeof fn !== 'function') throw new Error('ctx.effect 需要传入函数');
          let done = false;
          const dispose = () => {
            if (done) return;
            done = true;
            fn();
          };
          disposers.push(dispose);
          return dispose;
        },
        provide(name, value, opts) {
          const off = kernel._provideOwned(pluginId, name, value, opts);
          return track('services', name, off);
        },
        has(name) { return kernel.hasService(name); },
        get(name) { return kernel.getService(name); },
        require(name) { return kernel.requireService(name); },
        on(event, handler, opts = {}) {
          const off = kernel.on(event, handler, { ...opts, owner: pluginId });
          let done = false;
          const dispose = () => {
            if (done) return;
            done = true;
            off();
          };
          disposers.push(dispose);
          return dispose;
        },
        once(event, handler, opts = {}) {
          return ctx.on(event, handler, { ...opts, once: true });
        },
        emit(event, payload) { return kernel.emit(event, payload); },
        emitSync(event, payload) { return kernel.emitSync(event, payload); },
        registerTool(def) {
          if (!ctx.tools) throw new Error('缺少服务「tools」');
          return ctx.tools.register(def);
        },
        registerCommand(def) {
          if (!ctx.commands) throw new Error('缺少服务「commands」');
          return ctx.commands.register(def);
        },
        registerPrompt(def) {
          if (!ctx.prompts) throw new Error('缺少服务「prompts」');
          return ctx.prompts.register(def);
        },
        registerPanel(def) {
          if (!ctx.ui) throw new Error('缺少服务「ui」');
          return ctx.ui.registerPanel(def);
        },
        registerTab(def) {
          if (!ctx.ui) throw new Error('缺少服务「ui」');
          return ctx.ui.registerTab(def);
        },
      };

      Object.defineProperty(ctx, 'tools', {
        enumerable: true,
        get() { return trackedRegistry('tools', { register: { kind: 'tools', idKey: 'name' } }); },
      });
      Object.defineProperty(ctx, 'prompts', {
        enumerable: true,
        get() { return trackedRegistry('prompts', { register: { kind: 'prompts', idKey: 'id' } }); },
      });
      Object.defineProperty(ctx, 'commands', {
        enumerable: true,
        get() { return trackedRegistry('commands', { register: { kind: 'commands', idKey: 'id' } }); },
      });
      Object.defineProperty(ctx, 'ui', {
        enumerable: true,
        get() { return trackedRegistry('ui', UI_REGISTRY_METHODS); },
      });
      for (const name of ['editor', 'mcp', 'agent', 'plugins', 'play', 'minigames', 'items', 'music', 'achievements']) {
        Object.defineProperty(ctx, name, {
          enumerable: true,
          get() {
            if (name === 'editor') {
              const raw = kernel.getService('editor');
              if (!raw) { warnMissingService(name); return undefined; }
              if (scoped.has('editor')) return scoped.get('editor');
              const proxy = new Proxy(raw, {
                get(target, prop) {
                  if (prop === 'declareDynamicVars') {
                    return (names) => {
                      if (typeof target.declareDynamicVars !== 'function') return [];
                      const added = target.declareDynamicVars(names, pluginId);
                      if (!disposers.some((fn) => fn && fn._dynamicVarsOwner === pluginId)) {
                        const disposer = () => {
                          if (typeof target.releaseDynamicVars === 'function') target.releaseDynamicVars(pluginId);
                        };
                        disposer._dynamicVarsOwner = pluginId;
                        disposers.push(disposer);
                      }
                      return added;
                    };
                  }
                  if (prop === 'releaseDynamicVars') {
                    return () => (typeof target.releaseDynamicVars === 'function' ? target.releaseDynamicVars(pluginId) : []);
                  }
                  const value = target[prop];
                  return typeof value === 'function' ? value.bind(target) : value;
                },
              });
              scoped.set('editor', proxy);
              return proxy;
            }
            const svc = kernel.getService(name);
            if (!svc) { warnMissingService(name); return undefined; }
            return svc;
          },
        });
      }
      Object.defineProperty(ctx, 'storage', {
        enumerable: true,
        get() {
          const svc = kernel.getService('storage');
          if (!svc) return undefined;
          return typeof svc.scope === 'function' ? svc.scope(pluginId) : svc;
        },
      });

      return ctx;
    }

    _loadPluginInternal(id, stack) {
      const rec = this.plugins.get(id);
      if (!rec) return Promise.reject(new Error(`插件「${id}」不存在`));
      if (rec.status === 'loaded') return rec;
      if (rec.status === 'loading' && rec._promise) return rec._promise;
      if (!rec.enabled) {
        rec.status = 'disabled';
        rec.error = '';
        return rec;
      }
      const fail = (message) => {
        const err = new Error(message);
        rec.status = 'error';
        rec.error = message;
        rec._promise = null;
        this._appendPluginLog(id, 'error', [message]);
        this.emitSync('plugin/error', { id, error: err });
        return Promise.reject(err);
      };
      if (stack.includes(id)) {
        return fail(`插件依赖成环：${[...stack, id].join(' → ')}`);
      }
      const requiredApi = normalizePluginApiVersion(rec.apiVersion);
      if (!satisfiesApiRange(requiredApi, this.apiVersion)) {
        return fail(`插件「${id}」要求插件 API「${requiredApi}」，当前内核 API 为 ${this.apiVersion}，不兼容`);
      }
      const deps = Array.isArray(rec.dependencies) ? rec.dependencies : [];
      const pending = [];
      for (const depId of deps) {
        if (!this.plugins.has(depId)) {
          return fail(`插件「${id}」依赖的插件「${depId}」不存在`);
        }
        const dep = this.plugins.get(depId);
        if (dep.status === 'loaded') continue;
        if (!dep.enabled) {
          return fail(`插件「${id}」依赖的插件「${depId}」未启用`);
        }
        let result;
        try {
          result = this._loadPluginInternal(depId, [...stack, id]);
        } catch (err) {
          return fail(`插件「${id}」依赖的「${depId}」加载失败：${err && err.message ? err.message : err}`);
        }
        if (result && typeof result.then === 'function') {
          pending.push(result.then(() => {
            const cur = this.plugins.get(depId);
            if (!cur || cur.status !== 'loaded') {
              throw new Error(`插件「${id}」依赖的「${depId}」加载失败：${cur ? cur.error || cur.status : '不存在'}`);
            }
          }));
        } else if (result && result.status !== 'loaded') {
          return fail(`插件「${id}」依赖的「${depId}」加载失败：${result.error || result.status}`);
        }
      }
      if (pending.length) {
        return Promise.all(pending).then(() => {
          const cur = this.plugins.get(id);
          if (cur.status === 'loaded') return cur;
          return this._activatePlugin(cur);
        }).catch((err) => fail(`插件「${id}」加载失败：${err && err.message ? err.message : err}`));
      }
      return this._activatePlugin(rec);
    }

    _activatePlugin(rec) {
      if (rec.status === 'loaded') return rec;
      const kernel = this;
      const disposers = [];
      rec._disposers = disposers;
      rec.stats = emptyStats();
      const ctx = this._makeContext(rec, disposers);

      const fail = (err) => {
        const message = err && err.message ? err.message : String(err);
        kernel._rollback(rec, disposers);
        rec.status = 'error';
        rec.error = message;
        rec._promise = null;
        kernel._appendPluginLog(rec.id, 'error', [message]);
        kernel.emitSync('plugin/error', { id: rec.id, error: err });
        return rec;
      };

      const finish = (value) => {
        if (value && typeof value === 'object') {
          if (typeof value.name === 'string' && value.name.trim() && (!rec.name || rec.name === rec.id)) rec.name = value.name.trim();
          if (typeof value.description === 'string' && value.description && !rec.description) rec.description = value.description;
          if (typeof value.version === 'string' && value.version && rec.version === '1.0.0') rec.version = value.version;
        }
        rec.status = 'loaded';
        rec.error = '';
        rec.runtimeError = '';
        rec._promise = null;
        kernel.emitSync('plugin/loaded', { id: rec.id });
        return rec;
      };

      try {
        let result;
        if (rec.builtin) {
          result = rec._apply(ctx, ctx.config);
        } else {
          const fn = this.evaluatePluginSource(rec.id, rec.code);
          result = fn(ctx, this._api(rec.id));
          if (typeof result === 'function') {
            result = result(ctx, ctx.config);
          } else if (result && typeof result === 'object' && typeof result.apply === 'function') {
            const def = result;
            if (typeof def.name === 'string' && def.name.trim()) rec.name = def.name.trim();
            if (typeof def.description === 'string' && def.description) rec.description = def.description;
            if (typeof def.version === 'string' && def.version) rec.version = def.version;
            result = def.apply(ctx, ctx.config);
          }
        }
        if (result && typeof result.then === 'function') {
          rec.status = 'loading';
          rec._promise = result.then(finish, (err) => fail(err));
          return rec._promise;
        }
        return finish(result);
      } catch (err) {
        return fail(err);
      }
    }

    loadPlugin(id) {
      return this._loadPluginInternal(id, []);
    }

    unloadPlugin(id) {
      const rec = this.plugins.get(id);
      if (!rec) return;
      if (rec.protected) throw new Error(`内置插件「${id}」受保护，不能卸载`);
      if (rec.status === 'loaded' || rec.status === 'loading' || rec.status === 'error') {
        this._rollback(rec, rec._disposers);
        rec.status = rec.enabled ? 'registered' : 'disabled';
        rec.error = '';
        rec._promise = null;
        this.emitSync('plugin/unloaded', { id });
      }
    }

    reloadPlugin(id, patch) {
      const rec = this.plugins.get(id);
      if (!rec) throw new Error(`插件「${id}」不存在`);
      if (rec.protected) throw new Error(`内置插件「${id}」受保护，不能重新加载`);
      if (patch && typeof patch === 'object') {
        if (typeof patch.name === 'string' && patch.name.trim()) rec.name = patch.name.trim();
        if (typeof patch.description === 'string') rec.description = patch.description;
        if (typeof patch.version === 'string' && patch.version.trim()) rec.version = patch.version.trim();
        if (typeof patch.apiVersion === 'string') rec.apiVersion = normalizePluginApiVersion(patch.apiVersion);
        if (Array.isArray(patch.permissions)) rec.permissions = patch.permissions.slice();
        if (Array.isArray(patch.dependencies)) rec.dependencies = patch.dependencies.map(String).filter(Boolean);
        if (typeof patch.pendingEnable === 'boolean') rec.pendingEnable = patch.pendingEnable;
        if (typeof patch.code === 'string' && !rec.builtin) rec.code = patch.code;
        if (patch.config && typeof patch.config === 'object' && !Array.isArray(patch.config)) rec.config = patch.config;
        if (typeof patch.enabled === 'boolean') rec.enabled = patch.enabled;
      }
      if (rec.status === 'loaded' || rec.status === 'loading' || rec.status === 'error') {
        this._rollback(rec, rec._disposers);
        rec.status = 'registered';
        rec.error = '';
        rec._promise = null;
        this.emitSync('plugin/unloaded', { id });
      }
      if (!rec.enabled) {
        rec.status = 'disabled';
        return rec;
      }
      return this.loadPlugin(id);
    }

    setPluginEnabled(id, enabled) {
      const rec = this.plugins.get(id);
      if (!rec) throw new Error(`插件「${id}」不存在`);
      if (!enabled && rec.protected) throw new Error(`内置插件「${id}」受保护，不能禁用`);
      rec.pendingEnable = false;
      if (enabled) {
        rec.enabled = true;
        if (rec.status === 'disabled') rec.status = 'registered';
        return this.loadPlugin(id);
      }
      rec.enabled = false;
      if (rec.status === 'loaded' || rec.status === 'loading' || rec.status === 'error') {
        this._rollback(rec, rec._disposers);
        rec._promise = null;
        this.emitSync('plugin/unloaded', { id, disabled: true });
      }
      rec.status = 'disabled';
      rec.error = '';
      return rec;
    }

    removePluginRecord(id) {
      const rec = this.plugins.get(id);
      if (!rec) return;
      if (rec.builtin) throw new Error('内置插件不能删除');
      if (rec.status === 'loaded' || rec.status === 'loading' || rec.status === 'error') {
        this._rollback(rec, rec._disposers);
      }
      this.plugins.delete(id);
      removeItem(this.order, id);
      this.emitSync('plugin/removed', { id });
    }

    boot() {
      if (this.bootPromise) return this.bootPromise;
      const pending = [];
      for (const id of this.order.slice()) {
        const rec = this.plugins.get(id);
        if (!rec || !rec.builtin) continue;
        try {
          const result = this.loadPlugin(id);
          if (result && typeof result.then === 'function') {
            pending.push(result.catch((err) => {
              rec.status = 'error';
              rec.error = err && err.message ? err.message : String(err);
              console.warn(`[PlotKernel] 加载内置插件 ${id} 失败：`, err);
            }));
          }
        } catch (err) {
          rec.status = 'error';
          rec.error = err && err.message ? err.message : String(err);
          console.warn(`[PlotKernel] 加载内置插件 ${id} 失败：`, err);
        }
      }
      this.booted = true;
      this.bootPromise = pending.length ? Promise.all(pending).then(() => this) : Promise.resolve(this);
      return this.bootPromise;
    }
  }

  global.PlotKernelRuntime = PlotKernelRuntime;
  global.PlotKernel = new PlotKernelRuntime();
})(window);
