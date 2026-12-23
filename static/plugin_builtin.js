/* ============================================================================
 * PlotEditor 内置插件与插件管理
 * 内核（plugin_core.js）只负责加载 / 卸载 / 依赖 / 服务 / 事件；
 * 存储、UI、工具、提示词、命令、编辑器、MCP、Agent、内置编辑工具
 * 以及插件管理器本身，全部是注册在内核上的插件。
 * 完整 API 文档见 static/plugin-api.md。
 * ========================================================================== */

(function (global) {
  'use strict';

  const kernel = global.PlotKernel;
  if (!kernel) {
    console.error('[PlotEditor] 插件内核未加载，无法注册内置插件');
    return;
  }

  const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  const TOOL_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
  const PLUGIN_STORAGE_KEY = 'plotEditorPlugins';
  const PLUGIN_DISABLED_KEY = 'plotEditorPluginDisabledBuiltins';
  const PLUGIN_BUILTIN_OVERRIDES_KEY = 'plotEditorPluginBuiltinOverrides';
  const PLUGIN_STORAGE_PREFIX = 'plotEditorPluginData:';
  const PLUGIN_SCRIPT_BASE = (() => {
    try {
      if (typeof SCRIPT_BASE_URL !== 'undefined' && SCRIPT_BASE_URL) return SCRIPT_BASE_URL;
    } catch (e) { /* ignore */ }
    return new URL('static/', window.location.href).href;
  })();

  function cloneJson(value) {
    if (value === undefined) return undefined;
    try { return JSON.parse(JSON.stringify(value)); } catch (e) { return null; }
  }

  function emptyStats() {
    return { services: [], tools: [], commands: [], prompts: [], panels: [] };
  }

  function addUnique(list, value) {
    if (value && !list.includes(value)) list.push(value);
  }

  function removeItem(list, value) {
    const i = list.indexOf(value);
    if (i >= 0) list.splice(i, 1);
  }

  function requireEditor() {
    if (typeof state === 'undefined' || !state || !state.data) {
      throw new Error('编辑器尚未初始化');
    }
  }

  function editorFn(name) {
    const f = global[name];
    if (typeof f !== 'function') throw new Error(`编辑器函数不可用：${name}`);
    return f;
  }

  /* ------------------------------------------------------------ core:storage */

  kernel.registerBuiltin({
    id: 'core:storage',
    name: '核心 · 插件存储',
    description: '为插件提供按插件 id 隔离的 localStorage 持久化作用域。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      ctx.provide('storage', {
        scope(pluginId) {
          const base = `${PLUGIN_STORAGE_PREFIX}${pluginId}:`;
          return {
            get(key, fallback = null) {
              try {
                const raw = localStorage.getItem(base + key);
                return raw === null ? fallback : JSON.parse(raw);
              } catch (e) {
                return fallback;
              }
            },
            set(key, value) {
              try {
                localStorage.setItem(base + key, JSON.stringify(value));
              } catch (e) {
                console.warn(`[storage:${pluginId}] 写入 ${key} 失败：`, e);
              }
              return value;
            },
            remove(key) {
              try { localStorage.removeItem(base + key); } catch (e) { /* ignore */ }
            },
            keys() {
              try {
                return Object.keys(localStorage)
                  .filter(k => k.startsWith(base))
                  .map(k => k.slice(base.length));
              } catch (e) {
                return [];
              }
            },
            clear() {
              for (const k of this.keys()) this.remove(k);
            },
          };
        },
      });
    },
  });

  /* --------------------------------------------------------------- core:ui */

  kernel.registerBuiltin({
    id: 'core:ui',
    name: '核心 · 界面与面板',
    description: '提供通知、状态栏、模态框、确认框，以及可挂载到编辑器停靠标签页、工具栏和任意 DOM 位置的自定义界面。',
    version: '1.1.0',
    protected: true,
    apply(ctx) {
      const panels = new Map();
      const listPanels = () => Array.from(panels.values());
      const TAB_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
      const SLOT_TARGETS = {
        toolbar: '.top-quick',
        'top-actions': '.top-actions',
        statusbar: '#statusbar',
        'statusbar-right': '.status-right',
        header: '#topbar',
        main: '#main',
        body: 'body',
        'dock-center': '#centerHost',
        'dock-left': '#dockLeft',
        'dock-right': '#dockRight',
        'dock-bottom': '#dockBottom',
        tabs: '#tabs',
      };
      const reportError = (err, source) => {
        const message = err && err.message ? err.message : String(err);
        try {
          if (source && global.PlotKernel && typeof global.PlotKernel.reportRuntimeError === 'function') {
            global.PlotKernel.reportRuntimeError(source, err, '插件界面');
          } else if (typeof global.toast === 'function') {
            global.toast(`插件界面出错：${message}`, 'err');
          }
        } catch (e) { /* ignore */ }
        console.warn('[plugin-ui]', err);
      };
      const resolveNode = (target) => {
        if (!target) return null;
        if (typeof target !== 'string') {
          if (target.nodeType === 1) return target;
          return null;
        }
        const key = target.trim();
        if (!key) return null;
        const selector = SLOT_TARGETS[key] || key;
        try { return document.querySelector(selector); } catch (e) { return null; }
      };
      const resolveNodes = (target) => {
        if (!target) return [];
        if (typeof target !== 'string') {
          if (target.nodeType === 1) return [target];
          if (typeof target.length === 'number') return Array.from(target).filter(n => n && n.nodeType === 1);
          return [];
        }
        const key = target.trim();
        if (!key) return [];
        const selector = SLOT_TARGETS[key] || key;
        try { return Array.from(document.querySelectorAll(selector)); } catch (e) { return []; }
      };

      const registerTab = (def) => {
        if (!def || typeof def !== 'object') throw new Error('标签页定义必须是对象');
        const id = String(def.id || '').trim();
        if (!TAB_ID_RE.test(id)) throw new Error('标签页 id 只能包含字母、数字、点、下划线、冒号、连字符（1–64 位，且不能以符号开头）');
        const dock = global.PlotEditorDock;
        if (!dock || typeof dock.registerTab !== 'function') throw new Error('编辑器界面尚未初始化');
        const off = dock.registerTab({
          id,
          title: String(def.title || id),
          description: String(def.description || ''),
          zone: def.zone || def.defaultZone || 'center',
          tab: def.tab,
          render: typeof def.render === 'function' ? def.render : null,
          refresh: typeof def.refresh === 'function' ? def.refresh : null,
          onShow: typeof def.onShow === 'function' ? def.onShow : null,
          onHide: typeof def.onHide === 'function' ? def.onHide : null,
          onDispose: typeof def.onDispose === 'function' ? def.onDispose : null,
          source: String(def.source || ''),
        });
        return () => {
          if (typeof off === 'function') off();
        };
      };

      const addStyle = (css, options) => {
        let text = '';
        let opts = {};
        if (css && typeof css === 'object' && !Array.isArray(css)) {
          opts = css;
          text = String(opts.css || opts.text || '');
        } else {
          text = String(css == null ? '' : css);
          opts = options && typeof options === 'object' ? options : {};
        }
        if (!text.trim()) throw new Error('样式内容不能为空');
        const style = document.createElement('style');
        style.dataset.pluginStyle = String(opts.id || opts.source || 'style');
        if (opts.source) style.dataset.plugin = String(opts.source);
        style.textContent = text;
        const host = opts.target ? (resolveNode(opts.target) || document.head) : document.head;
        host.append(style);
        return () => style.remove();
      };

      const mount = (target, render, options = {}) => {
        if (typeof render !== 'function') throw new Error('mount 需要传入 render(container, api) 函数');
        const opts = options && typeof options === 'object' ? options : {};
        const host = resolveNode(target);
        if (!host) throw new Error(`找不到 UI 挂载目标：${String(target)}`);
        const wrapper = document.createElement('div');
        wrapper.className = `plugin-ui-mount${opts.className ? ` ${String(opts.className)}` : ''}`;
        if (opts.id) wrapper.dataset.pluginMount = String(opts.id);
        if (opts.source) wrapper.dataset.plugin = String(opts.source);
        const cleanups = [];
        let disposed = false;
        const off = () => {
          if (disposed) return;
          disposed = true;
          for (const fn of cleanups.slice().reverse()) {
            try { fn(); } catch (err) { console.warn('[plugin-ui] 清理挂载内容失败：', err); }
          }
          cleanups.length = 0;
          wrapper.remove();
        };
        const api = {
          id: String(opts.id || ''),
          pluginId: String(opts.source || ''),
          container: wrapper,
          host,
          onCleanup(fn) {
            if (typeof fn === 'function') cleanups.push(fn);
            return fn;
          },
          dispose: off,
        };
        const position = opts.position || 'append';
        if (position === 'prepend') host.prepend(wrapper);
        else if (position === 'before' && opts.before) {
          const ref = resolveNode(opts.before);
          if (ref && ref.parentElement === host) host.insertBefore(wrapper, ref);
          else host.append(wrapper);
        } else if (position === 'after' && opts.after) {
          const ref = resolveNode(opts.after);
          if (ref && ref.parentElement === host) host.insertBefore(wrapper, ref.nextSibling);
          else host.append(wrapper);
        } else {
          host.append(wrapper);
        }
        try {
          const ret = render(wrapper, api);
          if (typeof ret === 'function') cleanups.push(ret);
          else if (ret && ret.nodeType && ret.parentElement !== wrapper) wrapper.append(ret);
          else if (typeof ret === 'string') wrapper.append(document.createTextNode(ret));
        } catch (err) {
          reportError(err, opts.source);
          off();
          throw err;
        }
        return off;
      };

      const addClass = (selector, className) => {
        const cls = String(className || '').trim();
        if (!cls) throw new Error('类名不能为空');
        const nodes = resolveNodes(selector);
        const added = [];
        for (const node of nodes) {
          if (!node.classList.contains(cls)) {
            node.classList.add(cls);
            added.push(node);
          }
        }
        return () => {
          for (const node of added) node.classList.remove(cls);
        };
      };

      const removeClass = (selector, className) => {
        const cls = String(className || '').trim();
        if (!cls) throw new Error('类名不能为空');
        const nodes = resolveNodes(selector);
        const removed = [];
        for (const node of nodes) {
          if (node.classList.contains(cls)) {
            node.classList.remove(cls);
            removed.push(node);
          }
        }
        return () => {
          for (const node of removed) node.classList.add(cls);
        };
      };

      const setAttribute = (selector, name, value) => {
        const attr = String(name || '').trim();
        if (!attr) throw new Error('属性名不能为空');
        const nodes = resolveNodes(selector);
        const saved = [];
        for (const node of nodes) {
          const had = node.hasAttribute(attr);
          const prev = had ? node.getAttribute(attr) : null;
          saved.push({ node, had, prev });
          node.setAttribute(attr, String(value));
        }
        return () => {
          for (const item of saved) {
            if (item.had) item.node.setAttribute(attr, item.prev);
            else item.node.removeAttribute(attr);
          }
        };
      };

      const removeAttribute = (selector, name) => {
        const attr = String(name || '').trim();
        if (!attr) throw new Error('属性名不能为空');
        const nodes = resolveNodes(selector);
        const saved = [];
        for (const node of nodes) {
          if (!node.hasAttribute(attr)) continue;
          saved.push({ node, prev: node.getAttribute(attr) });
          node.removeAttribute(attr);
        }
        return () => {
          for (const item of saved) item.node.setAttribute(attr, item.prev);
        };
      };

      const setStyle = (selector, styles) => {
        const nodes = resolveNodes(selector);
        if (!nodes.length) return () => {};
        if (typeof styles === 'string') {
          const saved = [];
          for (const node of nodes) {
            const prev = node.style.cssText;
            node.style.cssText = prev ? `${prev};${styles}` : styles;
            saved.push({ node, prev });
          }
          return () => {
            for (const item of saved) item.node.style.cssText = item.prev;
          };
        }
        const entries = Object.entries(styles && typeof styles === 'object' ? styles : {}).map(([prop, value]) => ({
          prop: prop.startsWith('--') ? prop : prop.replace(/[A-Z]/g, m => `-${m.toLowerCase()}`),
          value: value == null ? '' : String(value),
        }));
        if (!entries.length) return () => {};
        const saved = [];
        for (const node of nodes) {
          const prev = entries.map(e => ({
            prop: e.prop,
            value: node.style.getPropertyValue(e.prop),
            priority: node.style.getPropertyPriority(e.prop),
          }));
          saved.push({ node, prev });
          for (const e of entries) {
            if (e.value === '') node.style.removeProperty(e.prop);
            else node.style.setProperty(e.prop, e.value);
          }
        }
        return () => {
          for (const item of saved) {
            for (const p of item.prev) {
              if (p.value === '') item.node.style.removeProperty(p.prop);
              else item.node.style.setProperty(p.prop, p.value, p.priority);
            }
          }
        };
      };

      const setCSSVar = (name, value, options = {}) => {
        const raw = String(name || '').trim();
        if (!raw) throw new Error('CSS 变量名不能为空');
        const varName = raw.startsWith('--') ? raw : `--${raw}`;
        const opts = options && typeof options === 'object' ? options : {};
        const target = opts.target || document.documentElement;
        return setStyle(target, { [varName]: value });
      };

      const registerToolbarButton = (def) => {
        if (!def || typeof def !== 'object') throw new Error('按钮定义必须是对象');
        const id = String(def.id || '').trim();
        if (!id) throw new Error('按钮 id 不能为空');
        const slot = resolveNode(def.target || 'toolbar');
        if (!slot) throw new Error('找不到工具栏容器');
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `btn ghost small plugin-toolbar-btn${def.className ? ` ${String(def.className)}` : ''}`;
        btn.textContent = String(def.label || def.title || id);
        btn.title = String(def.title || def.label || id);
        if (def.hidden) btn.classList.add('hidden');
        btn.dataset.pluginButton = id;
        if (def.source) btn.dataset.plugin = String(def.source);
        const onClick = (ev) => {
          if (typeof def.onClick !== 'function') return;
          try {
            const r = def.onClick(ev);
            if (r && typeof r.catch === 'function') r.catch((err) => reportError(err, def.source));
          } catch (err) {
            reportError(err, def.source);
          }
        };
        btn.addEventListener('click', onClick);
        const position = def.position === 'start' || def.position === 'prepend' ? 'start' : (def.position === 'before' ? 'before' : 'end');
        if (position === 'start') {
          slot.prepend(btn);
        } else if (position === 'before' && def.before) {
          const ref = resolveNode(def.before);
          if (ref && ref.parentElement === slot) slot.insertBefore(btn, ref);
          else slot.append(btn);
        } else {
          slot.append(btn);
        }
        return () => {
          btn.removeEventListener('click', onClick);
          btn.remove();
        };
      };

      const registerPanel = (def) => {
        if (!def || typeof def !== 'object') throw new Error('面板定义必须是对象');
        const id = String(def.id || '').trim();
        if (!id) throw new Error('面板 id 不能为空');
        if (panels.has(id)) throw new Error(`面板 id 重复：${id}`);
        const panel = {
          id,
          title: String(def.title || id),
          description: String(def.description || ''),
          render: typeof def.render === 'function' ? def.render : null,
          source: String(def.source || ''),
        };
        panels.set(id, panel);
        kernel.emitSync('ui/panels-changed', {});
        return () => {
          if (panels.get(id) === panel) {
            panels.delete(id);
            kernel.emitSync('ui/panels-changed', {});
          }
        };
      };

      ctx.provide('ui', {
        toast(message, kind = '') {
          if (typeof global.toast === 'function') global.toast(String(message), kind);
        },
        status(text) {
          if (typeof global.setStatus === 'function') global.setStatus(String(text));
        },
        modal(options = {}) {
          if (typeof global.openModal !== 'function' || typeof global.el !== 'function') {
            throw new Error('编辑器界面尚未初始化');
          }
          const opts = options && typeof options === 'object' ? options : {};
          let body = opts.body;
          if (!(body && typeof body === 'object' && body.nodeType)) {
            body = global.el('div', null, String(body == null ? '' : body));
          }
          global.openModal({
            title: String(opts.title || '插件'),
            body,
            buttons: Array.isArray(opts.buttons) ? opts.buttons : [],
            wide: Boolean(opts.wide),
            onClose: typeof opts.onClose === 'function' ? opts.onClose : null,
          });
        },
        confirm(title, message, okLabel = '确定', danger = false) {
          if (typeof global.askConfirm === 'function') return global.askConfirm(title, message, okLabel, danger);
          return Promise.resolve(window.confirm(String(message || '')));
        },
        registerPanel,
        listPanels() {
          return listPanels().map(p => ({ ...p }));
        },
        registerTab,
        addTab: registerTab,
        listTabs() {
          const dock = global.PlotEditorDock;
          return dock && typeof dock.listTabs === 'function' ? dock.listTabs() : [];
        },
        focusTab(id) {
          const dock = global.PlotEditorDock;
          if (dock && typeof dock.focusTab === 'function') dock.focusTab(String(id || ''));
        },
        refreshTab(id) {
          const dock = global.PlotEditorDock;
          if (dock && typeof dock.refreshTab === 'function') dock.refreshTab(String(id || ''));
        },
        setTabTitle(id, title) {
          const dock = global.PlotEditorDock;
          if (dock && typeof dock.setTabTitle === 'function') dock.setTabTitle(String(id || ''), String(title || ''));
        },
        registerToolbarButton,
        addButton: registerToolbarButton,
        addStyle,
        registerStyle: addStyle,
        mount,
        addClass,
        removeClass,
        setAttribute,
        removeAttribute,
        setStyle,
        setCSSVar,
        getSlots() { return Object.keys(SLOT_TARGETS); },
      });
    },
  });

  /* ------------------------------------------------------------ core:tools */

  kernel.registerBuiltin({
    id: 'core:tools',
    name: '核心 · 工具注册表',
    description: '统一管理内置工具、MCP 工具与插件工具；Agent 和外部调用方都从这里读取并执行工具。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      const tools = new Map();

      const normalize = (def, fallbackSource) => {
        if (!def || typeof def !== 'object') throw new Error('工具定义必须是对象');
        const name = String(def.name || '').trim();
        if (!TOOL_NAME_RE.test(name)) throw new Error('工具名只能包含字母、数字、下划线，且不能以数字开头（1–64 位）');
        if (typeof def.handler !== 'function') throw new Error(`工具「${name}」缺少 handler 函数`);
        const parameters = def.parameters && typeof def.parameters === 'object' && !Array.isArray(def.parameters)
          ? cloneJson(def.parameters)
          : { type: 'object', properties: {} };
        return {
          name,
          description: String(def.description || ''),
          parameters,
          label: String(def.label || def.title || name),
          mutating: Boolean(def.mutating),
          source: String(def.source || fallbackSource || ''),
          handler: def.handler,
        };
      };

      const service = {
        register(def) {
          const tool = normalize(def);
          if (tools.has(tool.name)) {
            const prev = tools.get(tool.name);
            throw new Error(`工具名重复：${tool.name}（已由 ${prev.source || '未知来源'} 注册）`);
          }
          tools.set(tool.name, tool);
          kernel.toolEpoch++;
          kernel.emitSync('tools/registered', { name: tool.name, tool });
          return () => {
            const cur = tools.get(tool.name);
            if (cur !== tool) return;
            tools.delete(tool.name);
            kernel.toolEpoch++;
            kernel.emitSync('tools/unregistered', { name: tool.name, tool });
          };
        },
        get(name) {
          return tools.get(String(name || '')) || null;
        },
        has(name) {
          return tools.has(String(name || ''));
        },
        list() {
          return Array.from(tools.values()).map(t => ({ ...t, parameters: cloneJson(t.parameters) }));
        },
        definitions() {
          return Array.from(tools.values()).map(t => ({
            type: 'function',
            function: {
              name: t.name,
              description: t.description,
              parameters: cloneJson(t.parameters),
            },
          }));
        },
        async call(name, args, signal) {
          const tool = tools.get(String(name || ''));
          if (!tool) throw new Error(`未知工具：${name}`);
          const payload = {
            name: tool.name,
            tool,
            args: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
            signal,
          };
          await kernel.emit('tools/pre-execute', payload);
          if (payload.blocked) {
            throw new Error(payload.blockedReason || `工具「${name}」被插件阻止执行`);
          }
          let raw;
          try {
            raw = await tool.handler(payload.args, signal, { name: tool.name, tool, kernel });
          } catch (err) {
            await kernel.emit('tools/post-execute', { ...payload, ok: false, error: err });
            throw err;
          }
          let out;
          if (raw && typeof raw === 'object' && ('result' in raw || 'summary' in raw)) {
            out = {
              summary: raw.summary || tool.label,
              result: raw.result !== undefined ? raw.result : { ok: true, summary: raw.summary || '' },
            };
            if (raw.focusNode) out.focusNode = raw.focusNode;
            if (raw.validation) out.validation = raw.validation;
          } else {
            out = {
              summary: tool.label,
              result: raw === undefined ? { ok: true } : raw,
            };
          }
          await kernel.emit('tools/post-execute', { ...payload, ok: true, result: out });
          return out;
        },
      };
      ctx.provide('tools', service);
    },
  });

  /* ---------------------------------------------------------- core:prompts */

  kernel.registerBuiltin({
    id: 'core:prompts',
    name: '核心 · 提示词片段',
    description: '按 order 拼接各插件贡献的系统提示词片段（Agent 的 system prompt 由此生成）。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      const sections = new Map();
      const listSections = () => Array.from(sections.values())
        .sort((a, b) => (a.order - b.order) || a.id.localeCompare(b.id));

      ctx.provide('prompts', {
        register(def) {
          if (!def || typeof def !== 'object') throw new Error('提示词段定义必须是对象');
          const id = String(def.id || '').trim();
          if (!id) throw new Error('提示词段 id 不能为空');
          if (sections.has(id)) throw new Error(`提示词段 id 重复：${id}`);
          if (typeof def.content !== 'string' && typeof def.content !== 'function') {
            throw new Error(`提示词段「${id}」的 content 必须是字符串或函数`);
          }
          const section = {
            id,
            title: String(def.title || ''),
            order: Number.isFinite(Number(def.order)) ? Number(def.order) : 100,
            content: def.content,
            source: String(def.source || ''),
          };
          sections.set(id, section);
          kernel.emitSync('prompts/changed', {});
          return () => {
            if (sections.get(id) === section) {
              sections.delete(id);
              kernel.emitSync('prompts/changed', {});
            }
          };
        },
        list() {
          return listSections().map(s => ({ id: s.id, title: s.title, order: s.order, source: s.source }));
        },
        render() {
          const parts = [];
          for (const s of listSections()) {
            let text = '';
            try {
              text = typeof s.content === 'function' ? s.content() : s.content;
            } catch (err) {
              console.warn(`[prompts] 提示词段 ${s.id} 生成失败：`, err);
            }
            text = String(text == null ? '' : text).trim();
            if (text) parts.push(text);
          }
          return parts.join('\n\n');
        },
      });
    },
  });

  /* --------------------------------------------------------- core:commands */

  kernel.registerBuiltin({
    id: 'core:commands',
    name: '核心 · 命令注册表',
    description: '注册可被其他插件、命令面板或脚本调用的具名命令。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      const commands = new Map();
      ctx.provide('commands', {
        register(def) {
          if (!def || typeof def !== 'object') throw new Error('命令定义必须是对象');
          const id = String(def.id || '').trim();
          if (!PLUGIN_ID_RE.test(id)) throw new Error('命令 id 只能包含字母、数字、点、下划线、连字符');
          if (typeof def.run !== 'function') throw new Error(`命令「${id}」缺少 run 函数`);
          if (commands.has(id)) throw new Error(`命令 id 重复：${id}`);
          const command = {
            id,
            title: String(def.title || id),
            description: String(def.description || ''),
            run: def.run,
            source: String(def.source || ''),
          };
          commands.set(id, command);
          kernel.emitSync('commands/changed', {});
          return () => {
            if (commands.get(id) === command) {
              commands.delete(id);
              kernel.emitSync('commands/changed', {});
            }
          };
        },
        get(id) {
          return commands.get(String(id || '')) || null;
        },
        list() {
          return Array.from(commands.values()).map(c => ({ id: c.id, title: c.title, description: c.description, source: c.source }));
        },
        async run(id, args) {
          const command = commands.get(String(id || ''));
          if (!command) throw new Error(`未知命令：${id}`);
          return await command.run(args && typeof args === 'object' ? args : {});
        },
      });
    },
  });

  /* ----------------------------------------------------------- core:editor */

  kernel.registerBuiltin({
    id: 'core:editor',
    name: '核心 · 编辑器服务',
    description: '把当前脚本、节点、变量、校验、保存与脚本管理暴露成稳定 API。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      const dynamicVars = new Map();
      const normalizeDynamicName = (name) => {
        const text = String(name == null ? '' : name).trim();
        const ok = typeof global.isValidVarName === 'function'
          ? global.isValidVarName(text)
          : /^[A-Za-z_][A-Za-z0-9_]*$/.test(text);
        return ok ? text : '';
      };
      const editor = {
        isReady() {
          return typeof state !== 'undefined' && Boolean(state && state.loaded);
        },
        getScriptInfo() {
          requireEditor();
          return {
            id: state.currentScriptId || null,
            name: state.scriptName || '',
            staticMode: Boolean(state.staticMode),
            scriptMode: Boolean(state.scriptMode),
            dirty: Boolean(state.dirty),
            path: state.path || '',
            nodeCount: Object.keys((state.data && state.data.nodes) || {}).length,
            startNode: (state.data && state.data.start_node) || '',
            savedAt: state.savedAt || '',
          };
        },
        getData() {
          requireEditor();
          return cloneJson(state.data);
        },
        getNodes() {
          requireEditor();
          return cloneJson(state.data.nodes || {});
        },
        getNode(id) {
          requireEditor();
          const node = state.data.nodes ? state.data.nodes[id] : null;
          return node ? cloneJson(node) : null;
        },
        getVariableMeta() {
          requireEditor();
          return cloneJson(state.varMeta || {});
        },
        getIssues() {
          requireEditor();
          return cloneJson(state.issues || []);
        },
        getSelection() {
          requireEditor();
          return state.selectedId || null;
        },
        getScripts() {
          requireEditor();
          return cloneJson(state.scripts || []);
        },
        getValidation() {
          if (typeof global.agentValidationSnapshot === 'function') {
            return global.agentValidationSnapshot(true);
          }
          return { error_count: 0, warning_count: 0, errors: [], warnings: [] };
        },
        validate() {
          if (typeof global.validateAll === 'function') global.validateAll();
          return editor.getValidation();
        },
        declareDynamicVars(names, owner = 'external') {
          const list = Array.isArray(names) ? names : [names];
          const ownerKey = String(owner || 'external');
          const added = [];
          for (const raw of list) {
            const name = normalizeDynamicName(raw);
            if (!name) continue;
            let owners = dynamicVars.get(name);
            if (!owners) {
              owners = new Set();
              dynamicVars.set(name, owners);
            }
            if (!owners.has(ownerKey)) {
              owners.add(ownerKey);
              added.push(name);
            }
          }
          return added;
        },
        releaseDynamicVars(owner = 'external') {
          const ownerKey = String(owner || 'external');
          const removed = [];
          for (const [name, owners] of [...dynamicVars.entries()]) {
            if (!owners.delete(ownerKey)) continue;
            removed.push(name);
            if (!owners.size) dynamicVars.delete(name);
          }
          return removed;
        },
        getDynamicVars() {
          return [...dynamicVars.keys()];
        },
        async createNode(args) {
          return await editorFn('agentToolCreateNode')(args || {});
        },
        async updateNode(args) {
          return await editorFn('agentToolUpdateNode')(args || {});
        },
        async deleteNode(id) {
          return await editorFn('agentToolDeleteNode')({ id });
        },
        async renameNode(id, newId) {
          return await editorFn('agentToolRenameNode')({ id, new_id: newId });
        },
        async setStartNode(id) {
          return await editorFn('agentToolSetStartNode')({ id });
        },
        async updateVariable(name, patch = {}) {
          return await editorFn('agentToolUpdateVariable')({ name, ...(patch || {}) });
        },
        selectNode(id) {
          editorFn('selectNode')(id);
          return id;
        },
        fitView() {
          editorFn('fitViewToNodes')();
        },
        async save() {
          if (typeof global.saveAll === 'function') return await global.saveAll();
          if (typeof global.savePlot === 'function') return await global.savePlot();
          return false;
        },
        async reload() {
          if (typeof global.reloadCurrentScriptTab === 'function') return await global.reloadCurrentScriptTab();
          return false;
        },
        async listScripts() {
          if (typeof global.listScripts === 'function') return await global.listScripts();
          return { active: null, scripts: [] };
        },
        async createScript(options = {}) {
          return await editorFn('createScript')(options || {});
        },
        async openScript(id) {
          return await editorFn('openScript')(id);
        },
        async renameScript(id, name) {
          return await editorFn('renameScript')(id, name);
        },
        utils: {
          conditionSyntaxError(expr) {
            return typeof global.conditionSyntaxError === 'function' ? global.conditionSyntaxError(expr) : '';
          },
          splitPassageToLines(text, mode, maxLen) {
            return typeof global.splitPassageToLines === 'function'
              ? global.splitPassageToLines(text, mode, maxLen)
              : [String(text == null ? '' : text)];
          },
          linesToPairs(lines, tokenize) {
            return typeof global.linesToPairs === 'function'
              ? global.linesToPairs(lines, tokenize)
              : Promise.resolve([]);
          },
          combinedRawText(arr) {
            return typeof global.combinedRawText === 'function' ? global.combinedRawText(arr) : String(arr || '');
          },
          uniqueNodeId(base) {
            return typeof global.uniqueNodeId === 'function' ? global.uniqueNodeId(base) : String(base || 'node');
          },
        },
      };
      ctx.provide('editor', editor);
    },
  });

  /* -------------------------------------------------------------- core:mcp */

  kernel.registerBuiltin({
    id: 'core:mcp',
    name: '核心 · MCP 客户端',
    description: '把已连接的 MCP 服务器工具同步进统一工具注册表，并向 Agent 提示词追加 MCP 说明。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      ctx.provide('mcp', {
        listClients() {
          if (typeof agentMcpState === 'undefined') return [];
          return [...agentMcpState.clients.values()].map(c => ({
            id: c.id,
            name: c.name,
            status: c.status,
            error: c.error || '',
            toolCount: Array.isArray(c.toolEntries) ? c.toolEntries.length : 0,
          }));
        },
        listTools() {
          if (typeof agentMcpState === 'undefined') return [];
          return agentMcpState.tools.map(m => ({
            name: m.name,
            serverId: m.serverId,
            serverName: m.serverName,
            toolName: m.toolName,
          }));
        },
        reload(force = true) {
          return typeof global.agentMcpReload === 'function' ? global.agentMcpReload(force) : Promise.resolve();
        },
        ensureReady() {
          return typeof global.agentMcpEnsureReady === 'function' ? global.agentMcpEnsureReady() : Promise.resolve();
        },
        async callTool(name, args, signal) {
          if (typeof agentMcpState === 'undefined') throw new Error('MCP 客户端尚未初始化');
          const mapping = agentMcpState.toolByName.get(name);
          if (!mapping) throw new Error(`未知 MCP 工具：${name}`);
          const res = await global.agentMcpCallTool(mapping, args || {}, signal);
          const formatted = global.agentMcpFormatResult(res);
          if (formatted.isError) throw new Error(formatted.output || `MCP 工具 ${mapping.toolName} 返回错误`);
          return {
            summary: `MCP · ${mapping.serverName} · ${mapping.toolName}`,
            result: { ok: true, server: mapping.serverName, tool: mapping.toolName, output: formatted.output },
          };
        },
      });

      ctx.registerPrompt({
        id: 'mcp',
        order: 50,
        content() {
          if (typeof agentMcpState === 'undefined' || !agentMcpState.tools.length) return '';
          const servers = [...new Set(agentMcpState.tools.map(t => t.serverName))].join('、');
          return `MCP 扩展工具：当前已连接 MCP 服务器（${servers}），它们的工具名以 mcp__ 开头，调用方式与内置工具相同。读写当前脚本仍优先使用内置工具；MCP 工具用于文件、搜索或其他外部服务。调用前确认参数，失败时阅读错误并调整。`;
        },
      });

      const registered = new Map();
      const sync = () => {
        for (const off of registered.values()) {
          try { off(); } catch (e) { /* ignore */ }
        }
        registered.clear();
        if (typeof agentMcpState === 'undefined') return;
        for (const mapping of agentMcpState.tools) {
          try {
            const off = ctx.registerTool({
              name: mapping.name,
              label: `MCP · ${mapping.serverName} · ${mapping.toolName}`,
              description: `[MCP · ${mapping.serverName}] ${mapping.tool.description || mapping.tool.title || mapping.tool.name}`,
              parameters: typeof global.agentMcpInputSchema === 'function'
                ? global.agentMcpInputSchema(mapping.tool.inputSchema)
                : { type: 'object', properties: {} },
              source: `mcp:${mapping.serverId}`,
              handler: async (args, signal) => {
                const res = await global.agentMcpCallTool(mapping, args, signal);
                const formatted = global.agentMcpFormatResult(res);
                if (formatted.isError) throw new Error(formatted.output || `MCP 工具 ${mapping.toolName} 返回错误`);
                return {
                  summary: `MCP · ${mapping.serverName} · ${mapping.toolName}`,
                  result: { ok: true, server: mapping.serverName, tool: mapping.toolName, output: formatted.output },
                };
              },
            });
            registered.set(mapping.name, off);
          } catch (err) {
            console.warn(`[core:mcp] 注册 MCP 工具 ${mapping.name} 失败：`, err);
          }
        }
      };
      ctx.on('mcp/updated', sync);
      sync();
    },
  });

  /* ------------------------------------------------------------ core:agent */

  kernel.registerBuiltin({
    id: 'core:agent',
    name: '核心 · Agent 服务',
    description: '暴露内置 AI 助手的配置、状态、通知与设置入口；系统提示词由 core:prompts 统一拼装。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      ctx.provide('agent', {
        isConfigured() {
          return typeof global.agentIsConfigured === 'function' ? global.agentIsConfigured() : false;
        },
        getConfig() {
          return typeof global.agentLoadConfig === 'function' ? global.agentLoadConfig() : null;
        },
        getState() {
          if (typeof agentState === 'undefined') return null;
          const cfg = typeof global.agentLoadConfig === 'function' ? global.agentLoadConfig() : {};
          return {
            busy: Boolean(agentState.busy),
            model: cfg.model || '',
            protocol: cfg.protocol || 'openai',
            entries: agentState.entries.length,
          };
        },
        notify(text, kind = 'info') {
          if (typeof global.agentPush === 'function') {
            global.agentPush({ kind, text: String(text == null ? '' : text) });
          }
        },
        requestApproval(options, signal) {
          if (typeof global.agentRequestApproval !== 'function') return Promise.resolve('unavailable');
          return global.agentRequestApproval(options, signal);
        },
        openSettings() {
          if (typeof global.agentOpenSettings === 'function') global.agentOpenSettings();
        },
        systemPrompt(cfg) {
          return typeof global.agentSystemPrompt === 'function' ? global.agentSystemPrompt(cfg) : '';
        },
        refreshTools() {
          if (typeof agentToolsTokensCache !== 'undefined') agentToolsTokensCache = null;
          if (typeof global.agentUpdateContextUI === 'function') global.agentUpdateContextUI();
          if (typeof global.agentUpdateStatusText === 'function') global.agentUpdateStatusText();
        },
      });
    },
  });

  /* ------------------------------------------------------------- core:play */

  kernel.registerBuiltin({
    id: 'core:play',
    name: '核心 · 游玩运行时',
    description: '暴露网页游玩的状态、变量、底层上下文与指令扩展点，供插件接入小游戏等交互。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      const getPlay = () => (typeof state !== 'undefined' && state && state.play ? state.play : null);
      const requirePlay = () => {
        const play = getPlay();
        if (!play || !play.open) throw new Error('当前没有正在进行的游玩');
        return play;
      };
      const checkVarName = (name) => {
        const k = String(name == null ? '' : name).trim();
        if (!k) throw new Error('变量名不能为空');
        const ok = typeof global.isValidVarName === 'function'
          ? global.isValidVarName(k)
          : /^[A-Za-z_][A-Za-z0-9_]*$/.test(k);
        if (!ok) throw new Error(`变量名「${k}」不合法：只能包含字母、数字、下划线，且不能以数字开头`);
        return k;
      };
      const requireDirectiveApi = () => {
        if (typeof global.playRegisterDirectiveHandler !== 'function') {
          throw new Error('游玩运行时尚未加载（请在插件的 dependencies 中声明 core:play，并确认 play.js 已加载）');
        }
      };
      ctx.provide('play', {
        isOpen() {
          const play = getPlay();
          return Boolean(play && play.open && !play.finished);
        },
        isFinished() {
          const play = getPlay();
          return Boolean(play && play.finished);
        },
        getInfo() {
          const play = getPlay();
          if (!play) return { open: false, finished: false };
          const info = {
            open: Boolean(play.open),
            finished: Boolean(play.finished),
            nodeId: play.current ? play.current.nodeId : '',
            steps: play.steps.length,
            visited: play.visited.slice(),
            pendingDirective: Boolean(play.current && play.current.pendingDirective),
            vars: { ...play.ctx.vars },
            scriptMeta: play.scriptMeta ? { ...play.scriptMeta } : null,
          };
          return info;
        },
        getScript() {
          const play = getPlay();
          return play ? play.script : null;
        },
        getMeta() {
          const play = getPlay();
          return play && play.scriptMeta ? { ...play.scriptMeta } : null;
        },
        getContext() {
          const play = getPlay();
          return play ? play.ctx : null;
        },
        getCurrent() {
          const play = getPlay();
          return play ? play.current : null;
        },
        getCurrentNodeId() {
          const play = getPlay();
          return play && play.current ? play.current.nodeId : '';
        },
        getSteps() {
          const play = getPlay();
          return play ? play.steps : [];
        },
        getVars() {
          const play = getPlay();
          return play ? { ...play.ctx.vars } : {};
        },
        getVar(key) {
          const play = getPlay();
          return play ? play.ctx.vars[String(key)] : undefined;
        },
        setVar(key, value) {
          const play = requirePlay();
          play.ctx.vars[checkVarName(key)] = value;
          return value;
        },
        mergeVars(vars) {
          const play = requirePlay();
          if (!vars || typeof vars !== 'object' || Array.isArray(vars)) return;
          for (const [key, value] of Object.entries(vars)) {
            play.ctx.vars[checkVarName(key)] = value;
          }
        },
        addNote(kind, message) {
          const play = getPlay();
          if (!play || typeof global.playAddNote !== 'function') return;
          global.playAddNote(play.current ? play.current.step : null, kind || 'info', String(message || ''));
        },
        notify(message, kind = '') {
          if (typeof global.playNotify === 'function') global.playNotify(String(message || ''), kind);
        },
        render(opts) {
          if (typeof global.playRender === 'function') global.playRender(opts || {});
        },
        registerDirectiveHandler(name, handler) {
          requireDirectiveApi();
          return global.playRegisterDirectiveHandler(name, handler);
        },
        unregisterDirectiveHandler(name, handler) {
          requireDirectiveApi();
          return global.playUnregisterDirectiveHandler(name, handler);
        },
        listDirectiveHandlers() {
          return typeof global.playListDirectiveHandlers === 'function' ? global.playListDirectiveHandlers() : [];
        },
        hasDirectiveHandler(name) {
          return typeof global.playHasDirectiveHandler === 'function' ? global.playHasDirectiveHandler(name) : false;
        },
      });
    },
  });

  /* --------------------------------------------------- builtin:editor-tools */

  kernel.registerBuiltin({
    id: 'builtin:editor-tools',
    name: '内置 · 脚本编辑工具',
    description: '把 Agent 的脚本管理、节点与变量编辑工具（12 个）和基础系统提示词注册到统一工具 / 提示词注册表；道具 / 成就 / 音乐 / 小游戏工具由对应功能插件提供。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      ctx.registerPrompt({
        id: 'base',
        order: 0,
        content() {
          return typeof AGENT_SYSTEM_PROMPT !== 'undefined' ? AGENT_SYSTEM_PROMPT : '';
        },
      });

      const implementations = {
        list_scripts: 'agentToolListScripts',
        create_script: 'agentToolCreateScript',
        open_script: 'agentToolOpenScript',
        rename_script: 'agentToolRenameScript',
        get_script: 'agentToolGetScript',
        validate_script: 'agentToolValidateScript',
        create_node: 'agentToolCreateNode',
        update_node: 'agentToolUpdateNode',
        delete_node: 'agentToolDeleteNode',
        rename_node: 'agentToolRenameNode',
        set_start_node: 'agentToolSetStartNode',
        update_variable: 'agentToolUpdateVariable',
      };

      const defs = typeof AGENT_TOOLS !== 'undefined' && Array.isArray(AGENT_TOOLS) ? AGENT_TOOLS : [];
      for (const def of defs) {
        const fn = def && def.function;
        if (!fn || !fn.name || !implementations[fn.name]) continue;
        const name = fn.name;
        const implName = implementations[name];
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
    },
  });

  /* ------------------------------------------------------- plugin manager */

  const PLUGIN_API_URL = new URL('plugin-api.md', PLUGIN_SCRIPT_BASE).href;
  const PLUGIN_API_FALLBACK = [
    '# PlotEditor 插件 API（离线摘要）',
    '',
    '插件是运行在浏览器里的 JS 文件，顶层直接调用 ctx 注册能力（无需 export）。完整文档见 static/plugin-api.md。',
    '',
    '## 插件记录',
    '{ id, name, description, version, apiVersion, permissions, enabled, code, config }',
    'id 规则：^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$。',
    'apiVersion 为插件声明的 API 版本范围（semver，默认 ^1.0.0）；与当前内核 API 不兼容时加载失败。',
    '',
    '## ctx 接口',
    '- ctx.id / ctx.pluginId / ctx.config / ctx.log(...)',
    '- ctx.editor：isReady(), getScriptInfo(), getData(), getNodes(), getNode(id), getVariableMeta(), getIssues(), getSelection(), getValidation(), validate(), createNode(args), updateNode(args), deleteNode(id), renameNode(id,newId), setStartNode(id), updateVariable(name,patch), selectNode(id), fitView(), save(), reload(), listScripts(), createScript(opts), openScript(id), renameScript(id,name), utils.conditionSyntaxError/splitPassageToLines/linesToPairs/combinedRawText/uniqueNodeId',
    '- ctx.registerTool({ name, label, description, parameters, mutating, handler })? 注册工具：Agent 与统一工具注册表都能调用；handler(args, signal) 返回结果对象（或 { summary, result, focusNode, validation }）',
    '- ctx.tools.register(...) / get(name) / has(name) / list() / definitions() / call(name,args,signal)',
    '- ctx.registerPrompt({ id, order, content })? 追加系统提示词（content 可为字符串或函数）',
    '- ctx.registerCommand({ id, title, description, run })? 注册命令',
    '- ctx.registerPanel({ id, title, description, render })? 注册面板（显示在插件管理里）',
    '- ctx.registerTab({ id, title, description, zone, render(container, api), refresh, onShow, onHide, onDispose })? 在编辑器停靠标签栏新增标签页（等价 ctx.ui.registerTab）',
    '- ctx.on(event, handler) / ctx.once(...) / ctx.emit(event, payload) / ctx.emitSync(...)',
    '- ctx.provide(name, value, { override? })? 提供服务；ctx.require(name) / ctx.get(name) / ctx.has(name)',
    '- ctx.storage：get(key, fallback) / set(key, value) / remove(key) / keys() / clear()',
    '- ctx.agent：isConfigured(), getConfig(), getState(), notify(text, kind), requestApproval(options, signal), openSettings(), systemPrompt(cfg), refreshTools()',
    '- ctx.mcp：listClients(), listTools(), reload(force), ensureReady(), callTool(name,args,signal)',
    '- ctx.play：isOpen(), isFinished(), getInfo(), getScript(), getMeta(), getContext(), getCurrent(), getCurrentNodeId(), getSteps(), getVars(), getVar(key), setVar(key,value), mergeVars(vars), addNote(kind,message), notify(message,kind), render(opts), registerDirectiveHandler(name,handler), unregisterDirectiveHandler(name,handler), listDirectiveHandlers(), hasDirectiveHandler(name)；registerDirectiveHandler 返回注销函数，插件卸载前请用 ctx.effect(off) 或自行注销',
    '- ctx.ui：toast(msg, kind), status(text), modal({ title, body, buttons, wide }), confirm(title, msg, okLabel, danger), listPanels(), registerTab(def) / addTab(def), listTabs(), focusTab(id), refreshTab(id), setTabTitle(id, title), registerToolbarButton({ id, label, title, onClick }), addStyle(css|{ id, css }), mount(target, render, options), addClass/removeClass(selector, className), setAttribute/removeAttribute(selector, name, value), setStyle(selector, styles), setCSSVar(name, value), getSlots()；所有方法返回清理函数，插件卸载时自动回滚',
    '- ctx.plugins：list(), get(id), save(record), remove(id), setEnabled(id, enabled), reload(id), reloadAll(), readApiDoc()',
    '- ctx.items（builtin:items）：list(), get(id), exists(id), dirty(), create(args), update(args), delete(id), grant(playCtx, id, count?), held(playCtx)；ctx.music（builtin:music）：list(), get(id), defaultTrack(), dirty(), create(args), update(args), delete(id), set(playCtx, id), current(playCtx)；ctx.achievements（builtin:achievements）：list(), get(id), exists(id), dirty(), create(args), update(args), delete(id), unlock(playCtx, id), unlocked(playCtx)。三个功能插件可单独禁用，禁用后服务、Agent 工具与提示词、get_script 资源数据与对应指令处理器一并移除',
    '- ctx.minigames（builtin:minigames）：list()（摘要，不含 html）、get(key)（完整定义，含 html/url）、resolve(key), openPreview(key, params), openManager(), listCustom(), saveCustom(def), deleteCustom(id), register(def), registerAction(def)（给目录卡片追加按钮，返回注销函数）, reload(force), resultVariables(key, params, result)（也支持 resultVariables(key, result)）',
    '',
    '## 事件',
    'plugin/loaded, plugin/unloaded, plugin/error, plugin/runtime-error, plugin/removed, plugin/registered, service/provided, service/removed, tools/registered, tools/unregistered, tools/pre-execute（可设 payload.blocked / blockedReason）, tools/post-execute, prompts/changed, commands/changed, ui/panels-changed, ui/tabs-changed, mcp/updated, editor/collect-issues, agent/collect-script（payload.data / payload.summary，功能插件借此追加资源数据）, play/started, play/open, play/node, play/vars, play/finished, play/closed, play/close',
    '',
    '## 自定义 HTML 小游戏（builtin:minigames，需启用该插件）',
    '剧情节点正文写 #(sgm,<游戏id>,<参数…>) 即可在网页游玩时打开自定义 HTML 页面（保存在浏览器本地；也可在 static/games/manifest.json 声明）；页面通过 postMessage({ source: "plot-minigame", type: "ready" | "progress" | "cancel" | "result", session, result }) 与编辑器通信，结束后结果写入 is_game_<key>_win / minigame_<key>_score 等变量。Agent 可用 list_minigames / get_minigame / create_minigame / update_minigame / delete_minigame / insert_minigame_directive / reload_minigames 管理小游戏。',
    '自定义指令：ctx.play.registerDirectiveHandler("mycmd", async (ev, api) => ({ handled: true, variables: { ... } }))，并在 ctx.effect 里注销。',
    '',
    '## 最小示例',
    'ctx.registerTool({',
    '  name: "count_words", label: "统计字数",',
    '  description: "统计当前脚本正文总字数",',
    '  parameters: { type: "object", properties: {}, required: [] },',
    '  handler: async () => {',
    '    let total = 0;',
    '    for (const node of Object.values(ctx.editor.getNodes())) {',
    '      total += [...ctx.editor.utils.combinedRawText(node.text || [])].length;',
    '    }',
    '    return { ok: true, total };',
    '  },',
    '});',
  ].join('\n');

  function normalizePluginDependencies(value) {
    const list = Array.isArray(value) ? value : String(value == null ? '' : value).split(/[,，\s]+/);
    return [...new Set(list.map(v => String(v == null ? '' : v).trim()).filter(Boolean))];
  }

  function splitPluginApiSections(doc) {
    const lines = String(doc || '').split(/\r?\n/);
    const sections = [];
    let current = null;
    const startSection = (level, title, line) => {
      current = { level, title, line, lines: [] };
      sections.push(current);
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const hm = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
      if (hm && hm[1].length <= 2) {
        startSection(hm[1].length, hm[2].trim(), i + 1);
        current.lines.push(line);
      } else if (current) {
        current.lines.push(line);
      } else {
        startSection(0, '文档开头', 1);
        current.lines.push(line);
      }
    }
    return sections.map(s => ({ level: s.level, title: s.title, line: s.line, text: s.lines.join('\n').trim() }));
  }

  function buildPluginApiIndex(sections) {
    return sections.map((s, i) => `${i}. ${'#'.repeat(Math.max(1, s.level || 1))} ${s.title}（第 ${s.line} 行起，${s.text.length} 字符）`).join('\n');
  }

  function pickPluginApiText(doc, sections, args) {
    const offset = Math.max(0, Number(args && args.offset) || 0);
    const maxChars = Math.max(500, Math.min(20000, Number(args && args.max_chars) || 6000));
    const secArg = args && args.section !== undefined && args.section !== null ? String(args.section).trim() : '';
    let chosen = doc;
    let sectionInfo = '';
    if (secArg !== '') {
      let index = /^\d+$/.test(secArg) ? Number(secArg) : -1;
      if (index < 0) {
        const lower = secArg.toLowerCase();
        index = sections.findIndex(s => s.title.toLowerCase() === lower);
        if (index < 0) index = sections.findIndex(s => s.title.toLowerCase().includes(lower));
      }
      if (index < 0 || index >= sections.length) {
        throw new Error(`找不到 API 章节「${secArg}」。可用章节：\n${buildPluginApiIndex(sections)}`);
      }
      chosen = sections[index].text;
      sectionInfo = `章节 ${index}：${sections[index].title}`;
    }
    const total = chosen.length;
    const start = Math.min(offset, total);
    const end = Math.min(total, start + maxChars);
    let text = chosen.slice(start, end);
    if (start > 0 || end < total) {
      text += `\n\n…（已分段：${start}–${end} / 共 ${total} 字符；用 offset=${end} 继续${sectionInfo ? '' : '，或传 section 只读某一节'}）`;
    }
    return { text, total, offset: start, nextOffset: end < total ? end : null, sectionInfo, truncated: end < total };
  }

  const PLUGIN_JS_KEYWORDS = new Set([
    'if', 'else', 'for', 'while', 'do', 'switch', 'case', 'try', 'catch', 'finally', 'throw', 'return',
    'typeof', 'instanceof', 'in', 'of', 'new', 'delete', 'void', 'yield', 'await', 'async', 'function',
    'class', 'extends', 'super', 'this', 'import', 'export', 'from', 'as', 'default', 'with', 'debugger',
    'var', 'let', 'const', 'static', 'get', 'set',
  ]);

  const PLUGIN_KNOWN_GLOBALS = new Set([
    'Object', 'Array', 'String', 'Number', 'Boolean', 'Function', 'Math', 'JSON', 'Date', 'RegExp', 'Intl',
    'Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError', 'EvalError', 'URIError', 'AggregateError',
    'Promise', 'Map', 'Set', 'WeakMap', 'WeakSet', 'Symbol', 'BigInt', 'Proxy', 'Reflect', 'ArrayBuffer', 'DataView',
    'Uint8Array', 'Int8Array', 'Uint8ClampedArray', 'Uint16Array', 'Int16Array', 'Uint32Array', 'Int32Array',
    'Float32Array', 'Float64Array', 'BigInt64Array', 'BigUint64Array',
    'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
    'eval', 'undefined', 'NaN', 'Infinity', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'requestAnimationFrame', 'cancelAnimationFrame', 'queueMicrotask', 'structuredClone', 'atob', 'btoa', 'fetch',
    'alert', 'confirm', 'prompt', 'window', 'document', 'navigator', 'location', 'history', 'screen', 'globalThis',
    'global', 'self', 'top', 'parent', 'frames', 'localStorage', 'sessionStorage', 'performance', 'crypto',
    'URL', 'URLSearchParams', 'Blob', 'File', 'FileReader', 'FormData', 'Headers', 'Request', 'Response',
    'AbortController', 'AbortSignal', 'TextEncoder', 'TextDecoder', 'DOMParser', 'XMLHttpRequest', 'WebSocket', 'Worker',
    'Image', 'Audio', 'Node', 'Element', 'HTMLElement', 'EventTarget', 'Event', 'CustomEvent', 'CSS',
    'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'getComputedStyle', 'matchMedia',
    'addEventListener', 'removeEventListener', 'dispatchEvent', 'devicePixelRatio', 'innerWidth', 'innerHeight',
    'outerWidth', 'outerHeight', 'scrollX', 'scrollY', 'pageXOffset', 'pageYOffset',
    'el', 'toast', 'openModal', 'closeModal', 'askConfirm', 'setStatus', 'state', 'PlotKernel', 'PlotPluginUI',
    'PlotEditorPlugins', 'PlotEditorFeatures', 'PlotEditorDock', 'PlotMinigames', 'PlotFeaturePlugins',
  ]);

  function normalizePluginConfigInput(rawConfig) {
    const warnings = [];
    let cfg = rawConfig;
    if (typeof cfg === 'string') {
      const text = cfg.trim();
      if (!text) {
        cfg = {};
      } else {
        let parsed = null;
        try { parsed = JSON.parse(text); } catch (e) { parsed = null; }
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          cfg = parsed;
          warnings.push('config 传入的是 JSON 字符串，已自动解析为对象；建议直接传对象 { ... }。');
        } else {
          throw new Error('插件配置 config 必须是对象（不能是字符串或数组）；请传入 { ... }');
        }
      }
    }
    if (cfg === undefined || cfg === null) cfg = {};
    if (typeof cfg !== 'object' || Array.isArray(cfg)) {
      throw new Error('插件配置 config 必须是对象（不能是字符串或数组）；请传入 { ... }');
    }
    for (const [key, value] of Object.entries(cfg)) {
      if (typeof value !== 'string') continue;
      const text = value.trim();
      if (!((text.startsWith('{') && text.endsWith('}')) || (text.startsWith('[') && text.endsWith(']')))) continue;
      try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed === 'object') {
          warnings.push(`config.${key} 是 JSON 字符串而不是对象/数组；插件里的 ctx.config.${key} 会拿到字符串，建议直接传解析后的对象/数组。`);
        }
      } catch (e) { /* not JSON, ignore */ }
    }
    return { config: cfg, warnings };
  }

  function stripPluginCodeNoise(src) {
    const text = String(src == null ? '' : src);
    let out = '';
    let i = 0;
    const n = text.length;
    let state = 'code';
    let lastSignificant = '';
    const regexBefore = new Set(['', '(', '[', '{', '=', ',', ':', ';', '!', '&', '|', '?', '+', '-', '*', '%', '^', '~', '<', '>']);
    while (i < n) {
      const ch = text[i];
      const next = text[i + 1];
      if (state === 'code') {
        if (ch === '/' && next === '/') { state = 'line'; out += '  '; i += 2; continue; }
        if (ch === '/' && next === '*') { state = 'block'; out += '  '; i += 2; continue; }
        if (ch === '"' || ch === "'" || ch === '`') { state = ch; out += ' '; i += 1; continue; }
        if (ch === '/') {
          const prevWord = /([A-Za-z_$][\w$]*)\s*$/.exec(out.slice(-20));
          const canRegex = regexBefore.has(lastSignificant)
            || Boolean(prevWord && /^(return|typeof|case|in|of|new|delete|void|instanceof|do|else|yield|await)$/.test(prevWord[1]));
          if (canRegex) {
            out += ' ';
            i += 1;
            let inClass = false;
            while (i < n) {
              const rc = text[i];
              if (rc === '\\') { out += '  '; i += 2; continue; }
              if (rc === '[') inClass = true;
              else if (rc === ']') inClass = false;
              else if (rc === '/' && !inClass) { out += ' '; i += 1; break; }
              else if (rc === '\n') { out += '\n'; i += 1; break; }
              out += ' ';
              i += 1;
            }
            lastSignificant = '/';
            continue;
          }
        }
        out += ch;
        if (!/\s/.test(ch)) lastSignificant = ch;
        i += 1;
        continue;
      }
      if (state === 'line') {
        if (ch === '\n') { state = 'code'; out += '\n'; } else out += ' ';
        i += 1;
        continue;
      }
      if (state === 'block') {
        if (ch === '*' && next === '/') { state = 'code'; out += '  '; i += 2; continue; }
        out += ch === '\n' ? '\n' : ' ';
        i += 1;
        continue;
      }
      if (ch === '\\') { out += '  '; i += 2; continue; }
      if ((state === '"' && ch === '"') || (state === "'" && ch === "'") || (state === '`' && ch === '`')) {
        state = 'code';
        out += ' ';
        lastSignificant = 'S';
        i += 1;
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
    }
    return out;
  }

  function findMatchingParen(code, open) {
    let depth = 0;
    for (let i = open; i < code.length; i++) {
      const ch = code[i];
      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) return i;
      }
    }
    return -1;
  }

  function lintPluginSource(code, config) {
    const warnings = [];
    const stripped = stripPluginCodeNoise(code);
    const declared = new Set(['ctx', 'api', 'arguments', 'this', 'super']);
    const addDecl = (name) => { if (name && /^[A-Za-z_$][\w$]*$/.test(name)) declared.add(name); };
    for (const m of stripped.matchAll(/\b(?:function|class)\s+([A-Za-z_$][\w$]*)/g)) addDecl(m[1]);
    for (const m of stripped.matchAll(/\b(?:var|let|const)\s+([A-Za-z_$][\w$]*)/g)) addDecl(m[1]);
    for (const m of stripped.matchAll(/\b(?:var|let|const)\s*\{([^}]*)\}/g)) {
      for (const part of m[1].split(',')) {
        const name = part.split(':').pop().split('=')[0].trim();
        addDecl(name);
      }
    }
    for (const m of stripped.matchAll(/\b(?:var|let|const)\s*\[([^\]]*)\]/g)) {
      for (const part of m[1].split(',')) addDecl(part.split('=')[0].trim());
    }
    const addParams = (list) => {
      for (const part of String(list || '').split(',')) {
        const name = part.split('=')[0].replace(/[{}[\].]/g, ' ').trim().split(/\s+/).pop();
        addDecl(name);
      }
    };
    for (const m of stripped.matchAll(/\bfunction(?:\s+[A-Za-z_$][\w$]*)?\s*\(([^)]*)\)/g)) addParams(m[1]);
    for (const m of stripped.matchAll(/(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/g)) {
      if (!PLUGIN_JS_KEYWORDS.has(m[1])) addParams(m[2]);
    }
    for (const m of stripped.matchAll(/\(([^()]*)\)\s*=>/g)) addParams(m[1]);
    for (const m of stripped.matchAll(/\b([A-Za-z_$][\w$]*)\s*=>/g)) addDecl(m[1]);
    for (const m of stripped.matchAll(/\bcatch\s*\(([^)]*)\)/g)) addParams(m[1]);
    const seen = new Set();
    const callRe = /(?<![.\w$])([A-Za-z_$][\w$]*)\s*\(/g;
    let m;
    while ((m = callRe.exec(stripped))) {
      const name = m[1];
      if (PLUGIN_JS_KEYWORDS.has(name) || PLUGIN_KNOWN_GLOBALS.has(name) || declared.has(name)) continue;
      const open = m.index + m[0].length - 1;
      const close = findMatchingParen(stripped, open);
      if (close >= 0) {
        let j = close + 1;
        while (j < stripped.length && /\s/.test(stripped[j])) j++;
        if (stripped[j] === '{') continue;
      }
      if (seen.has(name)) continue;
      seen.add(name);
      const line = 1 + (stripped.slice(0, m.index).match(/\n/g) || []).length;
      warnings.push(`静态检查：第 ${line} 行调用了未定义的标识符 ${name}()；浏览器/编辑器全局请显式写成 window.${name} 或通过 ctx 访问，否则运行时会抛 ReferenceError。`);
    }
    const cfgRefs = new Set();
    for (const ref of stripped.matchAll(/\bctx\.config\.([A-Za-z_$][\w$]*)/g)) cfgRefs.add(ref[1]);
    for (const key of cfgRefs) {
      if (!Object.prototype.hasOwnProperty.call(config || {}, key)) {
        warnings.push(`静态检查：插件代码访问了 ctx.config.${key}，但 config 中没有这个字段。`);
      }
    }
    return warnings;
  }

  function pluginNormalizeRecord(raw) {
    const id = String((raw && raw.id) || '').trim();
    const name = String((raw && raw.name) || id).trim();
    return {
      id,
      name: name || id,
      description: String((raw && raw.description) || ''),
      version: String((raw && raw.version) || '1.0.0'),
      apiVersion: String((raw && raw.apiVersion) || '^1.0.0').trim() || '^1.0.0',
      permissions: Array.isArray(raw && raw.permissions) ? raw.permissions.map(String) : [],
      dependencies: normalizePluginDependencies(raw && raw.dependencies),
      pendingEnable: Boolean(raw && raw.pendingEnable),
      enabled: !raw || raw.enabled !== false,
      code: String((raw && raw.code) || ''),
      config: raw && raw.config && typeof raw.config === 'object' && !Array.isArray(raw.config) ? raw.config : {},
      createdAt: String((raw && raw.createdAt) || ''),
      updatedAt: String((raw && raw.updatedAt) || ''),
    };
  }

  function readStaticPlugins() {
    try {
      const raw = localStorage.getItem(PLUGIN_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.plugins) ? parsed.plugins : []);
      return list.filter(x => x && typeof x === 'object').map(pluginNormalizeRecord);
    } catch (e) {
      return [];
    }
  }

  function writeStaticPlugins(list) {
    localStorage.setItem(PLUGIN_STORAGE_KEY, JSON.stringify({
      version: 1,
      plugins: list.map(pluginNormalizeRecord),
    }));
  }

  async function pluginsFetchJson(url, options) {
    const res = await fetch(url, { cache: 'no-store', ...options });
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!res.ok || !data || data.ok === false) {
      throw new Error((data && data.error) || `请求失败（HTTP ${res.status}）`);
    }
    return data;
  }

  async function readServerPlugins() {
    const data = await pluginsFetchJson('/api/plugins');
    return Array.isArray(data.plugins) ? data.plugins.map(pluginNormalizeRecord) : [];
  }

  async function writeServerPlugin(rec) {
    const data = await pluginsFetchJson('/api/plugins', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plugin: rec }),
    });
    return pluginNormalizeRecord(data.plugin || rec);
  }

  async function deleteServerPlugin(id) {
    await pluginsFetchJson('/api/plugins/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
  }

  function readDisabledBuiltins() {
    try {
      const raw = JSON.parse(localStorage.getItem(PLUGIN_DISABLED_KEY) || '[]');
      return Array.isArray(raw) ? raw.map(String) : [];
    } catch (e) {
      return [];
    }
  }

  function writeDisabledBuiltins(ids) {
    try {
      localStorage.setItem(PLUGIN_DISABLED_KEY, JSON.stringify([...new Set(ids)]));
    } catch (e) { /* ignore */ }
  }

  function readBuiltinOverrides() {
    try {
      const raw = JSON.parse(localStorage.getItem(PLUGIN_BUILTIN_OVERRIDES_KEY) || '{}');
      return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    } catch (e) {
      return {};
    }
  }

  function writeBuiltinOverrides(map) {
    try {
      localStorage.setItem(PLUGIN_BUILTIN_OVERRIDES_KEY, JSON.stringify(map));
    } catch (e) { /* ignore */ }
  }

  function writeBuiltinOverride(id, enabled) {
    const map = readBuiltinOverrides();
    map[id] = Boolean(enabled);
    writeBuiltinOverrides(map);
  }

  let pluginMode = null;
  let pluginInitPromise = null;
  let pluginManagerRefresh = null;
  let pluginApiDocCache = null;

  async function detectPluginMode(force = false) {
    if (pluginMode && !force) return pluginMode;
    try {
      const res = await fetch('/api/plugins', { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        if (data && data.ok) {
          pluginMode = 'server';
          return pluginMode;
        }
      }
    } catch (e) { /* static mode */ }
    pluginMode = 'static';
    return pluginMode;
  }

  async function listStoredPlugins() {
    const mode = await detectPluginMode();
    return mode === 'server' ? await readServerPlugins() : readStaticPlugins();
  }

  async function persistStoredPlugin(rec) {
    const mode = await detectPluginMode();
    if (mode === 'server') return await writeServerPlugin(rec);
    const list = readStaticPlugins();
    const i = list.findIndex(p => p.id === rec.id);
    if (i >= 0) list[i] = rec;
    else list.push(rec);
    writeStaticPlugins(list);
    return rec;
  }

  async function removeStoredPlugin(id) {
    const mode = await detectPluginMode();
    if (mode === 'server') {
      await deleteServerPlugin(id);
      return;
    }
    writeStaticPlugins(readStaticPlugins().filter(p => p.id !== id));
  }

  function pluginNotifyChanged() {
    if (typeof agentToolsTokensCache !== 'undefined') agentToolsTokensCache = null;
    if (typeof global.agentUpdateContextUI === 'function') global.agentUpdateContextUI();
    if (typeof global.agentUpdateStatusText === 'function') global.agentUpdateStatusText();
    refreshPluginUI();
  }

  const manager = {
    get mode() { return pluginMode || 'static'; },
    apiUrl() { return PLUGIN_API_URL; },

    async init() {
      await detectPluginMode(true);
      const disabled = readDisabledBuiltins();
      const overrides = readBuiltinOverrides();
      for (const id of kernel.order.slice()) {
        const rec = kernel.getPluginRecord(id);
        if (!rec || !rec.builtin || rec.protected) continue;
        let want = null;
        if (Object.prototype.hasOwnProperty.call(overrides, id)) want = Boolean(overrides[id]);
        else if (disabled.includes(id)) want = false;
        if (want === null || rec.enabled === want) continue;
        try { kernel.setPluginEnabled(id, want); } catch (e) { /* ignore */ }
      }
      let stored = [];
      try {
        stored = await listStoredPlugins();
      } catch (err) {
        console.warn('[plugins] 读取用户插件失败：', err);
      }
      for (const raw of stored) {
        try {
          if (!PLUGIN_ID_RE.test(raw.id || '')) continue;
          const rec = kernel.registerUser(raw);
          const res = kernel.loadPlugin(rec.id);
          if (res && typeof res.then === 'function') await res;
        } catch (err) {
          console.warn(`[plugins] 注册用户插件 ${raw && raw.id} 失败：`, err);
        }
      }
      pluginNotifyChanged();
      return manager.list();
    },

    list() {
      return kernel.listPluginInfos();
    },

    get(id) {
      const rec = kernel.getPluginRecord(id);
      if (!rec) return null;
      return { ...kernel.pluginInfo(rec), code: rec.builtin ? (rec.builtinSource || '') : rec.code, readonly: Boolean(rec.builtin) };
    },

    exportPlugin(id) {
      const info = manager.get(id);
      if (!info) throw new Error(`插件「${id}」不存在`);
      if (info.builtin) throw new Error('内置插件不能导出');
      return {
        format: 'plot-editor-plugin',
        formatVersion: 1,
        plugin: {
          id: info.id,
          name: info.name,
          description: info.description,
          version: info.version,
          apiVersion: info.apiVersion || '^1.0.0',
          permissions: info.permissions.slice(),
          dependencies: (info.dependencies || []).slice(),
          config: cloneJson(info.config || {}) || {},
          code: info.code || '',
        },
      };
    },

    parseImportPayload(payload) {
      let data = payload;
      if (typeof payload === 'string') {
        try {
          data = JSON.parse(payload);
        } catch (err) {
          throw new Error(`插件文件不是合法 JSON：${err && err.message ? err.message : err}`);
        }
      }
      let list = [];
      if (Array.isArray(data)) list = data;
      else if (data && Array.isArray(data.plugins)) list = data.plugins;
      else if (data && data.plugin && typeof data.plugin === 'object') list = [data.plugin];
      else if (data && typeof data === 'object' && (data.id || data.code)) list = [data];
      if (!list.length) throw new Error('无法识别的插件文件格式（需要导出的插件 JSON）');
      return list.map((raw, index) => {
        if (!raw || typeof raw !== 'object') throw new Error(`第 ${index + 1} 个插件记录不是对象`);
        const rec = pluginNormalizeRecord({ ...raw, enabled: false, pendingEnable: false });
        rec.enabled = false;
        rec.pendingEnable = false;
        if (!PLUGIN_ID_RE.test(rec.id)) throw new Error(`第 ${index + 1} 个插件 id 不合法：${rec.id || '（空）'}`);
        if (!rec.code.trim()) throw new Error(`插件「${rec.id}」缺少代码`);
        kernel.evaluatePluginSource(rec.id, rec.code);
        return rec;
      });
    },

    async importPlugins(payload, opts = {}) {
      const overwrite = opts.overwrite === true;
      const records = manager.parseImportPayload(payload);
      const results = [];
      for (const rec of records) {
        const existing = kernel.getPluginRecord(rec.id);
        if (existing && existing.builtin) {
          results.push({ id: rec.id, ok: false, error: `插件 id「${rec.id}」与内置插件冲突` });
          continue;
        }
        if (existing && !overwrite) {
          results.push({ id: rec.id, ok: false, skipped: true, error: '已存在同名插件，已跳过' });
          continue;
        }
        try {
          const res = await manager.save({ ...rec, enabled: false, pendingEnable: false });
          results.push({ id: rec.id, ok: res.ok, plugin: res.plugin, error: res.error || '' });
        } catch (err) {
          results.push({ id: rec.id, ok: false, error: err && err.message ? err.message : String(err) });
        }
      }
      pluginNotifyChanged();
      return { ok: results.every(r => r.ok), results };
    },

    commands() {
      return kernel.hasService('commands') ? kernel.requireService('commands').list() : [];
    },

    panels() {
      return kernel.hasService('ui') ? kernel.requireService('ui').listPanels() : [];
    },

    async runCommand(id, args) {
      if (!kernel.hasService('commands')) throw new Error('命令服务不可用');
      return await kernel.requireService('commands').run(id, args);
    },

    async save(input) {
      if (!input || typeof input !== 'object') throw new Error('插件数据必须是对象');
      const id = String(input.id || '').trim();
      if (!PLUGIN_ID_RE.test(id)) {
        throw new Error('插件 id 只能包含字母、数字、点、下划线、连字符（1–64 位，且不能以符号开头）');
      }
      if (typeof input.code !== 'string' || !input.code.trim()) throw new Error('插件代码不能为空');
      const existing = kernel.getPluginRecord(id);
      if (existing && existing.builtin) throw new Error('不能修改内置插件');
      kernel.evaluatePluginSource(id, input.code);
      const stored = await listStoredPlugins();
      const prev = stored.find(p => p.id === id);
      const now = new Date().toISOString();
      const rawConfig = input.config !== undefined ? input.config : ((prev && prev.config) || {});
      const cfgCheck = normalizePluginConfigInput(rawConfig);
      const warnings = cfgCheck.warnings.concat(lintPluginSource(input.code, cfgCheck.config));
      const rec = pluginNormalizeRecord({
        ...(prev || {}),
        ...input,
        id,
        name: input.name !== undefined ? input.name : ((prev && prev.name) || id),
        description: input.description !== undefined ? input.description : ((prev && prev.description) || ''),
        version: input.version !== undefined ? input.version : ((prev && prev.version) || '1.0.0'),
        apiVersion: input.apiVersion !== undefined ? input.apiVersion : ((prev && prev.apiVersion) || '^1.0.0'),
        permissions: input.permissions !== undefined ? input.permissions : ((prev && prev.permissions) || []),
        dependencies: input.dependencies !== undefined ? input.dependencies : ((prev && prev.dependencies) || []),
        pendingEnable: input.pendingEnable !== undefined ? Boolean(input.pendingEnable) : Boolean(prev && prev.pendingEnable),
        enabled: input.enabled !== undefined ? Boolean(input.enabled) : (prev ? prev.enabled : true),
        code: input.code,
        config: cfgCheck.config,
        createdAt: (prev && prev.createdAt) || now,
        updatedAt: now,
      });
      await persistStoredPlugin(rec);
      let record;
      try {
        if (existing) {
          record = kernel.reloadPlugin(id, {
            name: rec.name,
            description: rec.description,
            version: rec.version,
            apiVersion: rec.apiVersion,
            permissions: rec.permissions,
            dependencies: rec.dependencies,
            pendingEnable: rec.pendingEnable,
            code: rec.code,
            enabled: rec.enabled,
            config: rec.config,
          });
          if (record && typeof record.then === 'function') await record;
          record = kernel.getPluginRecord(id);
        } else {
          record = kernel.registerUser(rec);
          const res = kernel.loadPlugin(id);
          if (res && typeof res.then === 'function') await res;
          record = kernel.getPluginRecord(id);
        }
        if (record) {
          record.createdAt = rec.createdAt;
          record.updatedAt = rec.updatedAt;
          record.config = rec.config;
        }
      } catch (err) {
        record = kernel.getPluginRecord(id);
        if (!record) throw err;
        record.status = 'error';
        record.error = err && err.message ? err.message : String(err);
      }
      pluginNotifyChanged();
      const info = kernel.pluginInfo(record);
      const ok = Boolean(info) && !info.error && (info.status === 'loaded' || info.status === 'disabled');
      return {
        ok,
        plugin: info,
        error: info ? info.error || '' : '',
        warnings,
      };
    },

    async remove(id) {
      const rec = kernel.getPluginRecord(id);
      if (!rec) throw new Error(`插件「${id}」不存在`);
      if (rec.builtin) throw new Error('内置插件不能删除');
      kernel.removePluginRecord(id);
      await removeStoredPlugin(id);
      pluginNotifyChanged();
      return { ok: true, id };
    },

    async setEnabled(id, enabled) {
      const rec = kernel.getPluginRecord(id);
      if (!rec) throw new Error(`插件「${id}」不存在`);
      const on = Boolean(enabled);
      if (rec.builtin) {
        if (rec.protected && !on) throw new Error(`内置插件「${id}」受保护，不能禁用`);
        const disabled = readDisabledBuiltins();
        if (on) writeDisabledBuiltins(disabled.filter(x => x !== id));
        else writeDisabledBuiltins([...disabled, id]);
        writeBuiltinOverride(id, on);
      } else {
        const stored = await listStoredPlugins();
        const target = stored.find(p => p.id === id);
        if (target) {
          target.enabled = on;
          target.pendingEnable = false;
          target.updatedAt = new Date().toISOString();
          await persistStoredPlugin(target);
        }
      }
      let res = kernel.setPluginEnabled(id, on);
      if (res && typeof res.then === 'function') await res;
      pluginNotifyChanged();
      const info = kernel.pluginInfo(id);
      return { ok: Boolean(info) && (info.status === 'loaded' || info.status === 'disabled'), plugin: info, error: info ? info.error || '' : '' };
    },

    async reload(id, patch) {
      const rec = kernel.getPluginRecord(id);
      if (!rec) throw new Error(`插件「${id}」不存在`);
      let res = kernel.reloadPlugin(id, patch);
      if (res && typeof res.then === 'function') await res;
      pluginNotifyChanged();
      const info = kernel.pluginInfo(id);
      return { ok: Boolean(info) && info.status === 'loaded', plugin: info, error: info ? info.error || '' : '' };
    },

    async reloadAll() {
      const results = [];
      for (const id of kernel.order.slice()) {
        const rec = kernel.getPluginRecord(id);
        if (!rec || rec.protected || !rec.enabled) continue;
        try {
          const res = await manager.reload(id);
          results.push({ id, ok: res.ok, status: res.plugin ? res.plugin.status : 'missing', error: res.error || '' });
        } catch (err) {
          results.push({ id, ok: false, status: 'error', error: err && err.message ? err.message : String(err) });
        }
      }
      pluginNotifyChanged();
      return { ok: results.every(r => r.ok), results };
    },

    getLogs(id) {
      const rec = kernel.getPluginRecord(id);
      if (!rec) throw new Error(`插件「${id}」不存在`);
      return kernel.getPluginLogs(id);
    },

    clearLogs(id) {
      const rec = kernel.getPluginRecord(id);
      if (!rec) throw new Error(`插件「${id}」不存在`);
      kernel.clearPluginLogs(id);
      return { ok: true, id };
    },

    async readApiDoc() {
      if (pluginApiDocCache !== null) return pluginApiDocCache;
      try {
        const res = await fetch(PLUGIN_API_URL, { cache: 'no-store' });
        if (res.ok) {
          const text = await res.text();
          if (text && text.trim()) {
            pluginApiDocCache = text;
            return pluginApiDocCache;
          }
        }
      } catch (e) { /* fallback */ }
      pluginApiDocCache = PLUGIN_API_FALLBACK;
      return pluginApiDocCache;
    },
  };

  /* ------------------------------------------- builtin:plugin-manager */

  kernel.registerBuiltin({
    id: 'builtin:plugin-manager',
    name: '内置 · 插件管理器',
    description: '用户插件的清单存储（本地 /api/plugins 或浏览器 localStorage）、启用 / 禁用、热重载与插件管理界面。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      ctx.provide('plugins', manager);
      ctx.registerCommand({
        id: 'plugins.open-manager',
        title: '打开插件管理',
        description: '打开插件管理面板',
        run: async () => {
          openPluginManager();
          return { ok: true };
        },
      });
      ctx.registerCommand({
        id: 'plugins.open-api-doc',
        title: '查看插件 API 文档',
        description: '打开插件 API 文档面板',
        run: async () => {
          openPluginApiDoc();
          return { ok: true };
        },
      });
    },
  });

  /* --------------------------------------------- builtin:plugin-tools */

  const PLUGIN_TOOL_DEFS = [
    {
      name: 'list_plugins',
      label: '查看插件列表',
      description: '列出编辑器里的全部插件（内置插件与用户插件），包含启用 / 加载状态、错误信息，以及每个插件注册的工具、命令、提示词、面板与服务数量。写插件前先调用它了解现状。',
      parameters: {
        type: 'object',
        properties: {
          include_builtin: { type: 'boolean', description: '是否包含内置插件，默认 true' },
        },
        required: [],
      },
    },
    {
      name: 'get_plugin',
      label: '读取插件',
      description: '读取指定插件的完整记录（包含源码 code、配置 config、状态、错误与运行时错误 runtimeError）。内置插件的 code 为只读源码（readonly: true），可用于学习可用服务签名。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id' },
        },
        required: ['id'],
      },
    },
    {
      name: 'get_plugin_api',
      label: '读取插件 API 文档',
      description: '获取 PlotEditor 插件 API 文档（Markdown）。默认返回章节索引 + 开头片段；可用 section（章节编号或标题关键词）只读某一节，或用 offset / max_chars 分段读取。编写任何插件前都应先读取。',
      parameters: {
        type: 'object',
        properties: {
          section: { type: 'string', description: '可选：章节编号（如 "4"）或标题关键词（如 "minigames" / "事件"）' },
          offset: { type: 'integer', description: '可选：从第几个字符开始读，默认 0' },
          max_chars: { type: 'integer', description: '可选：本次最多返回多少字符（500–20000），默认 6000' },
        },
        required: [],
      },
    },
    {
      name: 'get_plugin_logs',
      label: '读取插件日志',
      description: '读取指定插件在本次会话中通过 ctx.log / ctx.warn / ctx.error 输出以及加载失败记录（最多保留最近 200 条）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id' },
          limit: { type: 'integer', description: '最多返回最后多少条，默认 50' },
        },
        required: ['id'],
      },
    },
    {
      name: 'create_plugin',
      label: '创建插件',
      description: '创建并保存一个用户插件（不会立即执行）。插件是浏览器端 JS 代码，顶层直接调用 ctx.registerTool / ctx.registerPrompt / ctx.registerCommand / ctx.registerPanel / ctx.registerTab / ctx.ui.* / ctx.on / ctx.provide 等注册能力（无需 export）；可以通过 ctx.registerTab 添加停靠标签页，通过 ctx.ui.registerToolbarButton / addStyle / mount / setStyle 等修改编辑器 UI。保存前只做语法预检；保存后会在 Agent 对话中向用户发出启用请求，用户同意后才会加载，拒绝则保持禁用（之后仍可在插件管理面板手动启用）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id：英文小写字母、数字、点、下划线、连字符，1–64 位，不能以符号开头，如 word_count' },
          name: { type: 'string', description: '显示名称' },
          description: { type: 'string', description: '插件说明' },
          version: { type: 'string', description: '版本号，默认 1.0.0' },
          apiVersion: { type: 'string', description: '插件 API 版本范围（semver），默认 ^1.0.0' },
          permissions: { type: 'array', items: { type: 'string' }, description: '声明的权限列表，如 ["editor:read","editor:write","agent:tools"]' },
          dependencies: { type: 'array', items: { type: 'string' }, description: '依赖的插件 id 列表，如 ["core:editor","core:play"]；被依赖的插件会先加载，加载失败会给出明确错误' },
          config: { type: 'object', description: '插件配置对象（ctx.config）' },
          code: { type: 'string', description: '完整插件代码（JS）' },
        },
        required: ['id', 'code'],
      },
    },
    {
      name: 'update_plugin',
      label: '更新插件',
      description: '更新已有用户插件的名称、说明、版本、API 版本、依赖、配置或代码。修改后的插件会保存为禁用状态且不会执行，随后在 Agent 对话中向用户发出启用请求；用户同意后才会加载，拒绝则保持禁用（之后仍可在插件管理面板手动启用）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '要更新的插件 id' },
          name: { type: 'string' },
          description: { type: 'string' },
          version: { type: 'string' },
          apiVersion: { type: 'string', description: '插件 API 版本范围（semver），省略则保留原值' },
          permissions: { type: 'array', items: { type: 'string' } },
          dependencies: { type: 'array', items: { type: 'string' }, description: '依赖的插件 id 列表；省略则保留原值' },
          config: { type: 'object' },
          code: { type: 'string', description: '新的完整插件代码；省略则保留原代码' },
        },
        required: ['id'],
      },
    },
    {
      name: 'delete_plugin',
      label: '删除插件',
      description: '删除一个用户插件并立即回滚它注册的服务、工具、命令、提示词与面板。内置插件不能删除。删除前会在 Agent 对话中向用户发出删除请求，用户同意后才会删除。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '要删除的插件 id' },
        },
        required: ['id'],
      },
    },
    {
      name: 'enable_plugin',
      label: '启用 / 禁用插件',
      description: '启用或禁用一个插件。禁用会立即卸载并回滚其注册；启用会重新加载。受保护的核心插件不能禁用。启用用户插件时会在 Agent 对话中向用户发出启用请求，等待用户同意后才会启用；用户拒绝则不会启用。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '插件 id' },
          enabled: { type: 'boolean', description: 'true 启用，false 禁用' },
        },
        required: ['id', 'enabled'],
      },
    },
    {
      name: 'reload_plugins',
      label: '重新加载插件',
      description: '重新加载指定用户插件（提供 id）或全部可重载插件（不提供 id）。会先回滚旧注册再重新执行插件代码。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '可选，只重载这个插件' },
        },
        required: [],
      },
    },
  ];

  kernel.registerBuiltin({
    id: 'builtin:plugin-tools',
    name: '内置 · 插件自写工具',
    description: '向 Agent 提供插件列表 / API 文档 / 创建 / 更新 / 删除 / 启用 / 重载工具，并追加插件系统提示词。',
    version: '1.0.0',
    protected: true,
    apply(ctx) {
      ctx.registerPrompt({
        id: 'plugins',
        order: 60,
        content() {
          if (!kernel.hasService('plugins')) return '';
          const plugins = kernel.getService('plugins').list();
          const userPlugins = plugins.filter(p => !p.builtin);
          const toolService = kernel.hasService('tools') ? kernel.getService('tools') : null;
          const pluginTools = toolService
            ? toolService.list()
              .filter(t => t.source && t.source !== 'builtin:editor-tools' && !t.source.startsWith('mcp:') && !t.source.startsWith('core:') && !t.source.startsWith('builtin:'))
              .map(t => t.name)
            : [];
          let text = '插件系统：编辑器采用 Cordis 风格的插件化架构——内核只负责加载 / 卸载 / 依赖 / 服务容器 / 事件总线，存储、界面、工具、提示词、命令、编辑器 API、MCP、内置编辑工具与插件管理器本身都是插件。你（内置 Agent）也可以编写和维护用户插件，可用工具：list_plugins、get_plugin、get_plugin_api、create_plugin、update_plugin、delete_plugin、enable_plugin、reload_plugins。';
          text += '\n- 写插件前先调用 get_plugin_api 读取完整 API 文档。插件代码是浏览器端 JS，顶层直接调用 ctx.registerTool({ name, label, description, parameters, mutating, handler })、ctx.registerPrompt({ id, order, content })、ctx.registerCommand({ id, title, description, run })、ctx.registerPanel({ id, title, description, render })、ctx.registerTab({ id, title, zone, render(container, api), refresh })、ctx.ui.*（工具栏按钮 / 样式 / DOM 挂载 / 修改编辑器 UI）、ctx.on(event, handler)、ctx.provide(name, value)、ctx.editor.*、ctx.storage.*、ctx.play.* 等（无需 export）。';
          if (kernel.hasService('minigames')) {
            text += '\n- 小游戏插件 builtin:minigames 已启用，提供 ctx.minigames 服务与 ctx.play 指令扩展点：节点正文写 #(sgm,<小游戏id>,<参数…>) 进入自定义 HTML 页面（保存在浏览器本地；也可在 static/games/manifest.json 声明），结果通过 postMessage 返回并写入剧情变量；可用工具 list_minigames / get_minigame / create_minigame / update_minigame / delete_minigame / insert_minigame_directive / reload_minigames 查看、创建、修改、删除小游戏或插入指令。';
          } else {
            text += '\n- 小游戏插件 builtin:minigames 当前未启用：不要假设 #(sgm,…) 指令、ctx.minigames 或小游戏工具可用。';
          }
          text += '\n- 插件 id 用英文小写字母、数字、点、下划线或连字符（1–64 位，不能以符号开头）。注册工具名只能包含字母、数字、下划线且不能以数字开头；工具参数用 JSON Schema（type: "object", properties, required）。';
          text += '\n- 插件 handler 返回普通对象即可（例如 { ok: true, count: 3 }），会作为工具结果返回给模型；也可以返回 { summary, result, focusNode, validation } 控制展示。';
          text += '\n- 用户限制同样适用于插件：不要读写 API Key / localStorage 中的敏感配置，不要发起外部网络请求（除非用户明确要求并允许），不要执行删除脚本、批量清空等破坏性操作。创建 / 更新 / 删除插件前，如果用户没有明确要求，先向用户说明用途并征得同意。';
          text += '\n- 插件记录可声明 apiVersion（semver 范围，默认 ^1.0.0）与 dependencies（依赖的插件 id 数组，如 ["core:editor","core:play"]）；依赖不满足时加载失败。访问未就绪的服务会在插件日志中记录警告，可用 get_plugin_logs 查看 ctx.log / ctx.warn / ctx.error 与加载错误。';
          text += '\n- 插件写入的运行时变量可用 ctx.editor.declareDynamicVars(["var_a","var_b"]) 声明，校验器就不会把它们误报为「只读未写」；插件自定义指令通过 ctx.play.registerDirectiveHandler(name, handler) 注册后会被校验器自动识别。';
          text += '\n- create_plugin / update_plugin 只保存并做语法预检，不会直接执行插件代码；保存后会在 Agent 对话中向用户发出启用请求（pendingEnable），等待用户点击同意或拒绝。enable_plugin 启用用户插件时同样会先请求用户同意；delete_plugin 删除用户插件前也会先请求用户同意。绝不能绕过用户同意直接启用或删除用户插件。';
          if (userPlugins.length) {
            text += `\n- 当前用户插件：${userPlugins.map(p => `${p.id}（${p.status}${p.error ? `：${p.error}` : ''}）`).join('、')}。`;
          }
          if (pluginTools.length) {
            text += `\n- 当前由插件注册的工具：${pluginTools.join('、')}。`;
          }
          return text;
        },
      });

      const findPlugin = (id) => {
        const pid = String(id || '').trim();
        if (!pid) throw new Error('缺少插件 id');
        return manager.get(pid);
      };

      const requestApproval = async (options, signal) => {
        if (typeof global.agentRequestApproval === 'function') {
          try { return await global.agentRequestApproval(options, signal); } catch (e) { return 'cancelled'; }
        }
        if (kernel.hasService('agent')) {
          const svc = kernel.getService('agent');
          if (svc && typeof svc.requestApproval === 'function') {
            try { return await svc.requestApproval(options, signal); } catch (e) { return 'cancelled'; }
          }
        }
        return 'unavailable';
      };

      const pluginApprovalDetail = (info) => {
        if (!info) return '';
        const lines = [];
        lines.push(`插件 id：${info.id || ''}`);
        lines.push(`名称：${info.name || info.id || ''}`);
        lines.push(`版本：${info.version || '1.0.0'}　API：${info.apiVersion || '^1.0.0'}`);
        if (info.description) lines.push(`说明：${info.description}`);
        if (Array.isArray(info.permissions) && info.permissions.length) lines.push(`声明权限：${info.permissions.join('、')}`);
        if (Array.isArray(info.dependencies) && info.dependencies.length) lines.push(`依赖：${info.dependencies.join('、')}`);
        const code = typeof info.code === 'string' ? info.code : '';
        lines.push('', code ? '插件代码：' : '插件代码：（无）');
        if (code) lines.push(code);
        return lines.join('\n');
      };

      const requestPluginEnable = async (info, signal, text) => {
        const id = info && info.id ? info.id : '插件';
        return await requestApproval({
          title: `启用插件「${(info && (info.name || info.id)) || id}」`,
          text: text || `Agent 请求启用用户插件 ${id}。同意后会立即加载并运行它注册的工具、标签页、界面修改与服务；拒绝则保持禁用，之后仍可在插件管理面板手动启用。`,
          detail: pluginApprovalDetail(info),
          detailLabel: '查看插件信息与代码',
          approveLabel: '同意启用',
          rejectLabel: '拒绝',
        }, signal);
      };

      const toolMap = {
        async list_plugins(args) {
          const includeBuiltin = args.include_builtin !== false;
          const plugins = manager.list()
            .filter(p => includeBuiltin || !p.builtin)
            .map(p => ({
              id: p.id,
              name: p.name,
              version: p.version,
              apiVersion: p.apiVersion,
              builtin: p.builtin,
              protected: p.protected,
              enabled: p.enabled,
              status: p.status,
              error: p.error || '',
              description: p.description,
              dependencies: p.dependencies || [],
              pendingEnable: Boolean(p.pendingEnable),
              logCount: p.logCount || 0,
              tools: p.stats.tools,
              commands: p.stats.commands,
              prompts: p.stats.prompts,
              panels: p.stats.panels,
              tabs: p.stats.tabs || [],
              styles: p.stats.styles || [],
              ui: p.stats.ui || [],
              services: p.stats.services,
            }));
          const loaded = plugins.filter(p => p.status === 'loaded').length;
          return {
            summary: `${plugins.length} 个插件（${loaded} 个已加载）`,
            result: { ok: true, count: plugins.length, loaded, plugins },
          };
        },
        async get_plugin(args) {
          const info = findPlugin(args.id);
          if (!info) throw new Error(`插件「${args.id}」不存在`);
          return {
            summary: `读取插件 ${info.id}（${pluginStatusText(info)}）`,
            result: { ok: true, plugin: info },
          };
        },
        async get_plugin_logs(args) {
          const id = String(args.id || '').trim();
          if (!id) throw new Error('缺少插件 id');
          const info = findPlugin(id);
          if (!info) throw new Error(`插件「${id}」不存在`);
          const limit = Number.isFinite(Number(args.limit)) ? Math.max(1, Math.min(200, Number(args.limit))) : 50;
          const all = manager.getLogs(id);
          const logs = all.slice(-limit);
          return {
            summary: `插件 ${id} 的日志（${logs.length}/${all.length} 条）`,
            result: { ok: true, id, total: all.length, logs },
          };
        },
        async get_plugin_api(args) {
          const doc = await manager.readApiDoc();
          const sections = splitPluginApiSections(doc);
          const picked = pickPluginApiText(doc, sections, args || {});
          const index = buildPluginApiIndex(sections);
          return {
            summary: `插件 API 文档（${doc.length} 字符，${sections.length} 节${picked.sectionInfo ? `，${picked.sectionInfo}` : ''}）`,
            result: {
              ok: true,
              format: 'markdown',
              url: PLUGIN_API_URL,
              index,
              sections: sections.map((s, i) => ({ index: i, title: s.title, level: s.level, line: s.line, chars: s.text.length })),
              section: picked.sectionInfo || null,
              offset: picked.offset,
              total_chars: picked.total,
              next_offset: picked.nextOffset,
              truncated: picked.truncated,
              api: picked.text,
            },
          };
        },
        async create_plugin(args, signal) {
          const id = String(args.id || '').trim();
          if (!id) throw new Error('缺少插件 id');
          const res = await manager.save({
            id,
            name: args.name,
            description: args.description,
            version: args.version,
            apiVersion: args.apiVersion,
            permissions: args.permissions,
            dependencies: args.dependencies,
            config: args.config,
            enabled: false,
            pendingEnable: true,
            code: args.code,
          });
          if (!res.ok) throw new Error(`插件「${id}」已保存但无法加载：${res.error || '未知错误'}`);
          const info = manager.get(id) || res.plugin;
          const warnings = Array.isArray(res.warnings) ? res.warnings : [];
          const warningText = warnings.length ? `\n\n静态检查提醒：\n- ${warnings.join('\n- ')}` : '';
          const decision = await requestPluginEnable(info, signal, `已保存插件 ${id}（默认禁用）。Agent 请求启用这个插件：同意后会立即加载并运行它注册的工具、标签页、界面修改与服务；拒绝则保持禁用，之后仍可在插件管理面板手动启用。${warningText}`);
          if (decision === 'approved') {
            const en = await manager.setEnabled(id, true);
            if (!en.ok) throw new Error(`插件「${id}」已保存，但启用失败：${en.error || '未知错误'}`);
            return {
              summary: `已保存并启用插件 ${id}${warnings.length ? `（${warnings.length} 条静态检查提醒）` : ''}`,
              result: { ok: true, plugin: en.plugin || info, enabled: true, warnings },
            };
          }
          if (decision === 'rejected') {
            try { await manager.setEnabled(id, false); } catch (e) { /* ignore */ }
            return {
              summary: `已保存插件 ${id}（用户拒绝了启用请求，保持禁用）${warnings.length ? `（${warnings.length} 条静态检查提醒）` : ''}`,
              result: { ok: true, plugin: manager.get(id) || res.plugin, enabled: false, pendingEnable: false, rejected: true, warnings },
            };
          }
          return {
            summary: `已保存插件 ${id}（未启用，可在插件管理面板审查后手动启用）${warnings.length ? `（${warnings.length} 条静态检查提醒）` : ''}`,
            result: { ok: true, plugin: info, pendingEnable: true, enabled: false, warnings },
          };
        },
        async update_plugin(args, signal) {
          const id = String(args.id || '').trim();
          if (!id) throw new Error('缺少插件 id');
          const existing = findPlugin(id);
          if (!existing) throw new Error(`插件「${id}」不存在`);
          if (existing.builtin) throw new Error('不能修改内置插件');
          const res = await manager.save({
            id,
            name: args.name !== undefined ? args.name : existing.name,
            description: args.description !== undefined ? args.description : existing.description,
            version: args.version !== undefined ? args.version : existing.version,
            apiVersion: args.apiVersion !== undefined ? args.apiVersion : existing.apiVersion,
            permissions: args.permissions !== undefined ? args.permissions : existing.permissions,
            dependencies: args.dependencies !== undefined ? args.dependencies : existing.dependencies,
            config: args.config !== undefined ? args.config : existing.config,
            enabled: false,
            pendingEnable: true,
            code: args.code !== undefined ? args.code : existing.code,
          });
          if (!res.ok) throw new Error(`插件「${id}」已保存但无法加载：${res.error || '未知错误'}`);
          const info = manager.get(id) || res.plugin;
          const warnings = Array.isArray(res.warnings) ? res.warnings : [];
          const warningText = warnings.length ? `\n\n静态检查提醒：\n- ${warnings.join('\n- ')}` : '';
          const decision = await requestPluginEnable(info, signal, `已更新插件 ${id}（已保存为禁用状态）。Agent 请求启用这个插件：同意后会立即加载并运行新代码；拒绝则保持禁用，之后仍可在插件管理面板手动启用。${warningText}`);
          if (decision === 'approved') {
            const en = await manager.setEnabled(id, true);
            if (!en.ok) throw new Error(`插件「${id}」已更新，但启用失败：${en.error || '未知错误'}`);
            return {
              summary: `已更新并启用插件 ${id}${warnings.length ? `（${warnings.length} 条静态检查提醒）` : ''}`,
              result: { ok: true, plugin: en.plugin || info, enabled: true, warnings },
            };
          }
          if (decision === 'rejected') {
            try { await manager.setEnabled(id, false); } catch (e) { /* ignore */ }
            return {
              summary: `已更新插件 ${id}（用户拒绝了启用请求，保持禁用）${warnings.length ? `（${warnings.length} 条静态检查提醒）` : ''}`,
              result: { ok: true, plugin: manager.get(id) || res.plugin, enabled: false, pendingEnable: false, rejected: true, warnings },
            };
          }
          return {
            summary: `已更新插件 ${id}（未启用，可在插件管理面板审查后手动启用）${warnings.length ? `（${warnings.length} 条静态检查提醒）` : ''}`,
            result: { ok: true, plugin: info, pendingEnable: true, enabled: false, warnings },
          };
        },
        async delete_plugin(args, signal) {
          const id = String(args.id || '').trim();
          if (!id) throw new Error('缺少插件 id');
          const info = findPlugin(id);
          if (!info) throw new Error(`插件「${id}」不存在`);
          if (info.builtin) throw new Error('内置插件不能删除');
          const decision = await requestApproval({
            title: `删除用户插件「${info.name || id}」`,
            text: `Agent 请求删除用户插件 ${id}。同意后会立即卸载并删除它的代码与配置，无法撤销；拒绝则保留插件。`,
            detail: pluginApprovalDetail(info),
            detailLabel: '查看插件信息与代码',
            approveLabel: '同意删除',
            rejectLabel: '拒绝',
          }, signal);
          if (decision === 'rejected') throw new Error(`用户拒绝了删除插件「${id}」的请求`);
          if (decision === 'cancelled') throw new Error(`删除插件「${id}」的请求已取消`);
          if (decision !== 'approved') throw new Error(`无法向用户发送删除请求，请用户自行在插件管理面板删除插件「${id}」`);
          await manager.remove(id);
          return {
            summary: `已删除插件 ${id}`,
            result: { ok: true, id },
          };
        },
        async enable_plugin(args, signal) {
          const id = String(args.id || '').trim();
          if (!id) throw new Error('缺少插件 id');
          const enabled = args.enabled !== false;
          const info = findPlugin(id);
          if (!info) throw new Error(`插件「${id}」不存在`);
          if (!info.builtin && enabled && !info.enabled) {
            const decision = await requestPluginEnable(info, signal);
            if (decision === 'rejected') throw new Error(`用户拒绝了启用插件「${id}」的请求`);
            if (decision === 'cancelled') throw new Error(`启用插件「${id}」的请求已取消`);
            if (decision !== 'approved') throw new Error(`无法向用户发送启用请求，请用户自行在插件管理面板启用用户插件「${id}」`);
          }
          const res = await manager.setEnabled(id, enabled);
          if (!res.ok) throw new Error(`插件「${id}」${enabled ? '启用' : '禁用'}失败：${res.error || '未知错误'}`);
          return {
            summary: `已${enabled ? '启用' : '禁用'}插件 ${id}`,
            result: { ok: true, plugin: res.plugin },
          };
        },
        async reload_plugins(args) {
          const id = String(args.id || '').trim();
          if (id) {
            const res = await manager.reload(id);
            if (!res.ok) throw new Error(`插件「${id}」重新加载失败：${res.error || '未知错误'}`);
            return {
              summary: `已重新加载插件 ${id}`,
              result: { ok: true, plugin: res.plugin },
            };
          }
          const res = await manager.reloadAll();
          const bad = res.results.filter(r => !r.ok);
          return {
            summary: bad.length ? `重新加载完成，${bad.length} 个插件失败` : `已重新加载 ${res.results.length} 个插件`,
            result: { ok: res.ok, results: res.results },
          };
        },
      };

      for (const def of PLUGIN_TOOL_DEFS) {
        ctx.registerTool({
          name: def.name,
          label: def.label,
          description: def.description,
          parameters: def.parameters,
          mutating: false,
          handler: async (args, signal) => {
            const fn = toolMap[def.name];
            if (typeof fn !== 'function') throw new Error(`插件工具未实现：${def.name}`);
            return await fn(args || {}, signal);
          },
        });
      }
    },
  });

  /* ------------------------------------------------------------------ UI */

  function pluginStatusText(p) {
    switch (p.status) {
      case 'loaded': return '已加载';
      case 'loading': return '加载中';
      case 'error': return '加载失败';
      case 'disabled': return '已禁用';
      case 'registered': return '未加载';
      default: return p.status || '未知';
    }
  }

  function pluginStatusClass(p) {
    if (p.status === 'loaded') return 'ok';
    if (p.status === 'error') return 'err';
    if (p.status === 'disabled' || p.status === 'registered') return 'off';
    return '';
  }

  function refreshPluginUI() {
    const btn = document.getElementById('btnPlugins');
    if (btn) {
      const infos = manager.list();
      const loaded = infos.filter(p => p.status === 'loaded').length;
      const errors = infos.filter(p => p.status === 'error').length;
      btn.title = `插件管理：${loaded} 个已加载${errors ? `，${errors} 个失败` : ''}`;
    }
    if (typeof pluginManagerRefresh === 'function') {
      try { pluginManagerRefresh(); } catch (err) { console.warn('[plugins] 刷新界面失败：', err); }
    }
  }

  const PLUGIN_TEMPLATE = [
    '// 示例插件：注册一个 Agent 工具 + 一条提示词',
    '// 顶层直接调用 ctx.registerTool / ctx.registerPrompt …，无需 export。',
    '',
    'ctx.registerTool({',
    "  name: 'count_words',",
    "  label: '统计字数',",
    "  description: '统计当前脚本所有节点正文的总字数。',",
    "  parameters: { type: 'object', properties: {}, required: [] },",
    '  handler: async () => {',
    '    const nodes = ctx.editor.getNodes();',
    '    let total = 0;',
    '    for (const node of Object.values(nodes)) {',
    '      const text = ctx.editor.utils.combinedRawText(node.text || []);',
    "      total += [...text.replace(/\\s+/g, '')].length;",
    '    }',
    '    return { ok: true, total };',
    '  },',
    '});',
    '',
    'ctx.registerPrompt({',
    "  id: 'count_words',",
    '  order: 120,',
    "  content: '需要统计当前脚本字数时，可以调用 count_words 工具。',",
    '});',
    '',
  ].join('\n');

  function openPluginEditor(existing) {
    const isEdit = Boolean(existing && existing.id);
    const idInput = el('input', {
      type: 'text',
      placeholder: '例如 word_count（小写字母、数字、下划线或连字符）',
      value: isEdit ? existing.id : '',
      spellcheck: 'false',
      disabled: isEdit,
    });
    const nameInput = el('input', { type: 'text', placeholder: '插件显示名称', value: isEdit ? existing.name || '' : '', spellcheck: 'false' });
    const descInput = el('input', { type: 'text', placeholder: '一句话说明插件做什么', value: isEdit ? existing.description || '' : '', spellcheck: 'false' });
    const versionInput = el('input', { type: 'text', placeholder: '1.0.0', value: isEdit ? existing.version || '1.0.0' : '1.0.0', spellcheck: 'false' });
    const apiVersionInput = el('input', { type: 'text', placeholder: '^1.0.0', value: isEdit ? existing.apiVersion || '^1.0.0' : '^1.0.0', spellcheck: 'false' });
    const dependenciesInput = el('input', { type: 'text', placeholder: 'core:editor, core:play（可选，逗号分隔）', value: isEdit ? (existing.dependencies || []).join(', ') : '', spellcheck: 'false' });
    const enabledInput = el('input', { type: 'checkbox', checked: isEdit ? existing.enabled !== false : true });
    const codeInput = el('textarea', {
      class: 'plugin-code-input',
      rows: '20',
      spellcheck: 'false',
      placeholder: '// 在这里写插件代码，直接调用 ctx.registerTool / ctx.registerPrompt …',
    });
    codeInput.value = isEdit ? existing.code || '' : PLUGIN_TEMPLATE;
    const errorEl = el('div', { class: 'plugin-error hidden' });
    const setError = (msg) => {
      errorEl.textContent = msg || '';
      errorEl.classList.toggle('hidden', !msg);
    };
    const warningEl = el('div', { class: 'plugin-warning hidden' });
    const setWarnings = (list) => {
      const warnings = Array.isArray(list) ? list : [];
      warningEl.textContent = warnings.length ? `静态检查提醒：\n- ${warnings.join('\n- ')}` : '';
      warningEl.classList.toggle('hidden', !warnings.length);
    };
    const saveBtn = el('button', { class: 'btn primary', type: 'button' }, isEdit ? '保存并重新加载' : '保存并加载');
    saveBtn.addEventListener('click', async () => {
      setError('');
      setWarnings([]);
      const id = isEdit ? existing.id : idInput.value.trim();
      try {
        const res = await manager.save({
          id,
          name: nameInput.value.trim() || id,
          description: descInput.value.trim(),
          version: versionInput.value.trim() || '1.0.0',
          apiVersion: apiVersionInput.value.trim() || '^1.0.0',
          dependencies: normalizePluginDependencies(dependenciesInput.value),
          pendingEnable: false,
          enabled: enabledInput.checked,
          code: codeInput.value,
        });
        if (!res.ok) {
          setError(`插件已保存但加载失败：${res.error || '未知错误'}`);
          toast(`插件「${id}」加载失败：${res.error || '未知错误'}`, 'err');
          refreshPluginUI();
          return;
        }
        const warnings = Array.isArray(res.warnings) ? res.warnings : [];
        if (warnings.length) {
          setWarnings(warnings);
          refreshPluginUI();
          const loaded = res.plugin && res.plugin.status === 'loaded';
          toast(`插件「${id}」${loaded ? '已保存并加载' : '已保存'}，有 ${warnings.length} 条静态检查提醒`, 'warn');
          return;
        }
        closeModal();
        const loaded = res.plugin && res.plugin.status === 'loaded';
        toast(loaded ? `插件「${id}」已保存并加载` : `插件「${id}」已保存（未启用）`, 'ok');
        openPluginManager();
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        setError(msg);
        toast(msg, 'err');
      }
    });
    const templateBtn = el('button', { class: 'btn ghost', type: 'button' }, '填入示例');
    templateBtn.addEventListener('click', () => { codeInput.value = PLUGIN_TEMPLATE; });
    const body = el('div', { class: 'plugin-editor' },
      el('p', { class: 'muted small' }, '插件运行在浏览器里，勾选「启用并立即加载」时保存后会立即执行并生效；不勾选则只保存为禁用状态。禁用或删除时会自动回滚它注册的服务、工具、命令、提示词与面板。API 版本使用 semver 范围（如 ^1.0.0），与当前内核不兼容时加载失败。完整接口说明请查看「API 文档」或 static/plugin-api.md。'),
      el('div', { class: 'plugin-editor-grid' },
        el('label', { class: 'plugin-field' }, el('span', { class: 'field-label' }, '插件 id'), idInput),
        el('label', { class: 'plugin-field' }, el('span', { class: 'field-label' }, '名称'), nameInput),
        el('label', { class: 'plugin-field' }, el('span', { class: 'field-label' }, '版本'), versionInput),
        el('label', { class: 'plugin-field' }, el('span', { class: 'field-label' }, 'API 版本'), apiVersionInput),
        el('label', { class: 'plugin-field wide' }, el('span', { class: 'field-label' }, '依赖插件（逗号分隔）'), dependenciesInput),
        el('label', { class: 'plugin-field wide' }, el('span', { class: 'field-label' }, '说明'), descInput),
      ),
      el('label', { class: 'agent-check' }, enabledInput, ' 启用并立即加载'),
      el('label', { class: 'field-label' }, '插件代码（JavaScript）'),
      codeInput,
      errorEl,
      warningEl,
    );
    openModal({
      title: isEdit ? `编辑插件 · ${existing.id}` : '新建插件',
      body,
      wide: true,
      buttons: [
        el('button', { class: 'btn ghost', type: 'button', on: { click: () => { closeModal(); openPluginManager(); } } }, '取消'),
        templateBtn,
        saveBtn,
      ],
    });
    setTimeout(() => { if (!isEdit) idInput.focus(); else codeInput.focus(); }, 0);
  }

  function openPluginApiDoc() {
    const pre = el('pre', { class: 'plugin-api-doc' }, '正在加载插件 API 文档…');
    const body = el('div', { class: 'plugin-api-wrap' },
      el('p', { class: 'muted small' }, `在线文档：${PLUGIN_API_URL}（离线或加载失败时显示内嵌摘要）。`),
      pre,
    );
    openModal({
      title: '插件 API 文档',
      body,
      wide: true,
      buttons: [
        el('button', { class: 'btn', type: 'button', on: { click: () => window.open(PLUGIN_API_URL, '_blank', 'noopener') } }, '在新标签页打开'),
        el('button', {
          class: 'btn',
          type: 'button',
          on: {
            click: async () => {
              try {
                await navigator.clipboard.writeText(pre.textContent || '');
                toast('已复制插件 API 文档', 'ok');
              } catch (err) {
                toast(`复制失败：${err && err.message ? err.message : err}`, 'err');
              }
            },
          },
        }, '复制'),
        el('button', { class: 'btn primary', type: 'button', on: { click: closeModal } }, '关闭'),
      ],
    });
    manager.readApiDoc().then((doc) => {
      pre.textContent = doc;
    }).catch(() => {
      pre.textContent = PLUGIN_API_FALLBACK;
    });
  }

  function openPluginLogs(id) {
    const info = manager.get(id);
    const pre = el('pre', { class: 'plugin-api-doc' }, '正在读取日志…');
    const render = () => {
      try {
        const logs = manager.getLogs(id);
        pre.textContent = logs.length
          ? logs.map(l => `[${l.time || ''}] [${l.level || 'info'}] ${l.message || ''}`).join('\n')
          : '（这个插件还没有输出日志）';
      } catch (err) {
        pre.textContent = `读取日志失败：${err && err.message ? err.message : err}`;
      }
    };
    render();
    const body = el('div', { class: 'plugin-api-wrap' },
      el('p', { class: 'muted small' }, `插件「${info ? (info.name || info.id) : id}」的最近日志（ctx.log / ctx.warn / ctx.error 与加载错误，最多保留 200 条）。`),
      pre,
    );
    openModal({
      title: `插件日志 · ${id}`,
      body,
      wide: true,
      buttons: [
        el('button', { class: 'btn ghost', type: 'button', on: { click: () => { manager.clearLogs(id); render(); if (typeof pluginManagerRefresh === 'function') pluginManagerRefresh(); } } }, '清空'),
        el('button', { class: 'btn', type: 'button', on: { click: render } }, '刷新'),
        el('button', { class: 'btn primary', type: 'button', on: { click: closeModal } }, '关闭'),
      ],
    });
  }

  function openPluginSource(id) {
    const info = manager.get(id);
    if (!info) return;
    const source = info.code || '（这个内置插件没有可展示的源码）';
    const pre = el('pre', { class: 'plugin-api-doc' }, source);
    openModal({
      title: `内置插件源码（只读） · ${id}`,
      body: el('div', { class: 'plugin-api-wrap' },
        el('p', { class: 'muted small' }, '内置插件源码只读，不能在这里修改；需要定制时请新建用户插件。'),
        pre,
      ),
      wide: true,
      buttons: [
        el('button', {
          class: 'btn', type: 'button',
          on: {
            click: async () => {
              try {
                await navigator.clipboard.writeText(source);
                toast('已复制内置插件源码', 'ok');
              } catch (err) {
                toast(`复制失败：${err && err.message ? err.message : err}`, 'err');
              }
            },
          },
        }, '复制源码'),
        el('button', { class: 'btn primary', type: 'button', on: { click: closeModal } }, '关闭'),
      ],
    });
  }

  function readTextFile(file) {
    if (file && typeof file.text === 'function') return file.text();
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
      reader.readAsText(file);
    });
  }

  function pickPluginImportFile(onText) {
    const input = el('input', { type: 'file', accept: '.json,application/json', style: { display: 'none' } });
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      input.remove();
      if (!file) return;
      try {
        const text = await readTextFile(file);
        await onText(text, file);
      } catch (err) {
        toast(`导入插件失败：${err && err.message ? err.message : err}`, 'err');
      }
    });
    document.body.appendChild(input);
    input.click();
  }

  function openPluginManager() {
    const list = el('div', { class: 'plugin-list' });
    const errorBox = el('div', { class: 'plugin-error hidden' });
    const setError = (msg) => {
      errorBox.textContent = msg || '';
      errorBox.classList.toggle('hidden', !msg);
    };
    const renderList = () => {
      list.textContent = '';
      const infos = manager.list();
      if (!infos.length) {
        list.append(el('div', { class: 'plugin-empty' }, '没有插件。'));
        return;
      }
      for (const p of infos) {
        const row = el('div', { class: `plugin-row${p.status === 'error' || p.runtimeError ? ' has-error' : ''}${p.builtin ? ' builtin' : ''}` });
        const title = el('div', { class: 'plugin-row-title' },
          el('strong', {}, p.name || p.id),
          el('span', { class: 'plugin-id mono' }, p.id),
          el('span', { class: 'plugin-version' }, `v${p.version || '1.0.0'}`),
          el('span', { class: 'plugin-version' }, `API ${p.apiVersion || '^1.0.0'}`),
          p.builtin
            ? el('span', { class: 'plugin-tag' }, p.protected ? '核心' : '内置')
            : el('span', { class: 'plugin-tag user' }, '用户'),
          p.pendingEnable ? el('span', { class: 'plugin-tag user' }, '待启用（Agent 请求）') : null,
          el('span', { class: `plugin-status ${pluginStatusClass(p)}` }, pluginStatusText(p)),
        );
        const actions = el('div', { class: 'plugin-row-actions' });
        const toggleBtn = el('button', {
          class: 'btn small',
          type: 'button',
          disabled: Boolean(p.protected && p.enabled),
          title: p.protected ? '受保护的核心插件不能禁用' : (p.enabled ? '卸载并禁用' : (p.pendingEnable ? 'Agent 请求启用这个插件；审查后点击启用' : '启用并加载')),
        }, p.enabled ? '禁用' : (p.pendingEnable ? '启用（请求）' : '启用'));
        toggleBtn.addEventListener('click', async () => {
          setError('');
          try {
            const res = await manager.setEnabled(p.id, !p.enabled);
            if (!res.ok && res.error) setError(`插件「${p.id}」：${res.error}`);
            toast(res.ok
              ? `已${p.enabled ? '禁用' : '启用'}插件「${p.id}」`
              : `插件「${p.id}」加载失败：${res.error || '未知错误'}`, res.ok ? 'ok' : 'err');
          } catch (err) {
            const msg = err && err.message ? err.message : String(err);
            setError(msg);
            toast(msg, 'err');
          }
          renderList();
        });
        actions.append(toggleBtn);
        const logsBtn = el('button', { class: 'btn ghost small', type: 'button', title: '查看插件日志' }, p.logCount ? `日志(${p.logCount})` : '日志');
        logsBtn.addEventListener('click', () => openPluginLogs(p.id));
        actions.append(logsBtn);
        if (p.builtin) {
          const srcBtn = el('button', { class: 'btn ghost small', type: 'button', title: '只读查看内置插件源码' }, '源码');
          srcBtn.addEventListener('click', () => openPluginSource(p.id));
          actions.append(srcBtn);
        }
        if (!p.protected) {
          const reloadBtn = el('button', { class: 'btn ghost small', type: 'button', title: '回滚旧注册并重新执行插件代码' }, '重载');
          reloadBtn.addEventListener('click', async () => {
            setError('');
            try {
              const res = await manager.reload(p.id);
              if (!res.ok && res.error) setError(`插件「${p.id}」：${res.error}`);
              toast(res.ok ? `已重载插件「${p.id}」` : `插件「${p.id}」加载失败：${res.error || '未知错误'}`, res.ok ? 'ok' : 'err');
            } catch (err) {
              const msg = err && err.message ? err.message : String(err);
              setError(msg);
              toast(msg, 'err');
            }
            renderList();
          });
          actions.append(reloadBtn);
        }
        if (!p.builtin) {
          const exportBtn = el('button', { class: 'btn ghost small', type: 'button', title: '导出为 JSON 文件，可分享给他人导入' }, '导出');
          exportBtn.addEventListener('click', () => {
            try {
              const payload = manager.exportPlugin(p.id);
              const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = `plot-plugin-${p.id}.json`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
              toast(`已导出插件「${p.id}」`, 'ok');
            } catch (err) {
              const msg = err && err.message ? err.message : String(err);
              setError(msg);
              toast(msg, 'err');
            }
          });
          actions.append(exportBtn);
          const editBtn = el('button', { class: 'btn ghost small', type: 'button' }, '编辑');
          editBtn.addEventListener('click', () => openPluginEditor(manager.get(p.id)));
          actions.append(editBtn);
          const delBtn = el('button', { class: 'btn ghost small danger', type: 'button' }, '删除');
          delBtn.addEventListener('click', async () => {
            setError('');
            const ok = await askConfirm('删除插件', `确定删除插件「${p.name || p.id}」吗？它注册的工具、命令、提示词与面板会立即移除。`, '删除', true);
            if (!ok) { openPluginManager(); return; }
            try {
              await manager.remove(p.id);
              toast(`已删除插件「${p.id}」`, 'ok');
            } catch (err) {
              const msg = err && err.message ? err.message : String(err);
              setError(msg);
              toast(msg, 'err');
            }
            openPluginManager();
          });
          actions.append(delBtn);
        }
        row.append(el('div', { class: 'plugin-row-head' }, title, actions));
        if (p.description) row.append(el('div', { class: 'plugin-desc' }, p.description));
        if (Array.isArray(p.dependencies) && p.dependencies.length) {
          row.append(el('div', { class: 'plugin-stats muted small' }, `依赖：${p.dependencies.join('、')}`));
        }
        const stats = [];
        if (p.stats.services.length) stats.push(`服务 ${p.stats.services.join('、')}`);
        if (p.stats.tools.length) {
          stats.push(`工具 ${p.stats.tools.length} 个（${p.stats.tools.slice(0, 4).join('、')}${p.stats.tools.length > 4 ? '…' : ''}）`);
        }
        if (p.stats.commands.length) stats.push(`命令 ${p.stats.commands.join('、')}`);
        if (p.stats.prompts.length) stats.push(`提示词 ${p.stats.prompts.join('、')}`);
        if (p.stats.panels.length) stats.push(`面板 ${p.stats.panels.join('、')}`);
        if (Array.isArray(p.stats.tabs) && p.stats.tabs.length) stats.push(`标签页 ${p.stats.tabs.join('、')}`);
        if (Array.isArray(p.stats.styles) && p.stats.styles.length) stats.push(`样式 ${p.stats.styles.length} 个`);
        if (Array.isArray(p.stats.ui) && p.stats.ui.length) stats.push(`界面扩展 ${p.stats.ui.length} 个`);
        if (stats.length) row.append(el('div', { class: 'plugin-stats muted small' }, stats.join(' · ')));
        if (p.error) row.append(el('div', { class: 'plugin-row-error' }, `错误：${p.error}`));
        if (p.runtimeError) row.append(el('div', { class: 'plugin-row-error' }, `运行时错误：${p.runtimeError}`));
        list.append(row);
      }
    };
    pluginManagerRefresh = renderList;
    renderList();
    const newBtn = el('button', { class: 'btn primary', type: 'button' }, '＋ 新建插件');
    newBtn.addEventListener('click', () => openPluginEditor(null));
    const importBtn = el('button', { class: 'btn', type: 'button', title: '从 JSON 文件导入插件；导入后默认禁用，需手动启用' }, '导入插件');
    importBtn.addEventListener('click', () => {
      pickPluginImportFile(async (text) => {
        let records;
        try {
          records = manager.parseImportPayload(text);
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          setError(msg);
          toast(msg, 'err');
          return;
        }
        const conflicts = records.filter(rec => {
          const existing = kernel.getPluginRecord(rec.id);
          return existing && !existing.builtin;
        });
        let overwrite = false;
        if (conflicts.length) {
          overwrite = await askConfirm(
            '导入插件',
            `以下插件已存在，是否覆盖？\n${conflicts.map(r => `· ${r.id}`).join('\n')}\n\n选择「取消」将跳过同名插件。导入的插件默认禁用，需要你在插件管理中审查后手动启用。`,
            '覆盖导入',
            true,
          );
        }
        const res = await manager.importPlugins(records, { overwrite });
        const failed = res.results.filter(r => !r.ok && !r.skipped);
        const skipped = res.results.filter(r => r.skipped);
        const imported = res.results.filter(r => r.ok);
        const parts = [`导入 ${imported.length} 个插件`];
        if (skipped.length) parts.push(`跳过 ${skipped.length} 个同名插件`);
        if (failed.length) parts.push(`失败 ${failed.length} 个（${failed[0].id}：${failed[0].error || '未知错误'}）`);
        if (imported.length) parts.push('已保存为禁用状态，请在列表中手动启用');
        toast(parts.join('；'), failed.length ? 'err' : 'ok');
        openPluginManager();
      });
    });
    const apiBtn = el('button', { class: 'btn', type: 'button' }, 'API 文档');
    apiBtn.addEventListener('click', openPluginApiDoc);
    const reloadAllBtn = el('button', { class: 'btn', type: 'button' }, '重新加载全部');
    reloadAllBtn.addEventListener('click', async () => {
      setError('');
      try {
        const res = await manager.reloadAll();
        const bad = res.results.filter(r => !r.ok);
        if (bad.length) setError(`以下插件加载失败：${bad.map(r => `${r.id}（${r.error || r.status}）`).join('；')}`);
        toast(bad.length ? `${bad.length} 个插件加载失败` : '已重新加载全部插件', bad.length ? 'err' : 'ok');
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        setError(msg);
        toast(msg, 'err');
      }
      renderList();
    });
    const body = el('div', { class: 'plugin-manager' },
      el('p', { class: 'muted small' }, '编辑器内核只负责加载 / 卸载 / 依赖 / 服务容器 / 事件总线；存储、界面、工具、提示词、命令、编辑器 API、MCP、内置编辑工具与插件管理器本身都由插件提供。道具、音乐、成就、小游戏等功能插件可单独禁用：禁用后对应页签、校验、Agent 工具与提示词、get_script 资源数据与游玩指令会一并停用，重新启用即可恢复。启用 / 禁用或保存插件会立即生效并回滚其注册。Agent 创建 / 更新的插件以及导入的插件默认禁用，请审查代码后在此面板手动点击「启用」加载；「导出」可把插件保存为 JSON 分享给他人导入。'),
      el('div', { class: 'plugin-toolbar' }, newBtn, importBtn, apiBtn, reloadAllBtn),
      errorBox,
      list,
    );
    openModal({
      title: '插件管理',
      body,
      wide: true,
      buttons: [el('button', { class: 'btn ghost', type: 'button', on: { click: closeModal } }, '关闭')],
      onClose: () => { pluginManagerRefresh = null; },
    });
  }

  async function initPlugins() {
    if (pluginInitPromise) return pluginInitPromise;
    pluginInitPromise = (async () => {
      await kernel.boot();
      await manager.init();
      const btn = document.getElementById('btnPlugins');
      if (btn && !btn.dataset.pluginBound) {
        btn.dataset.pluginBound = '1';
        btn.addEventListener('click', openPluginManager);
      }
      refreshPluginUI();
      return manager.list();
    })();
    return pluginInitPromise;
  }

  global.PlotPluginUI = {
    init: initPlugins,
    openManager: openPluginManager,
    openEditor: openPluginEditor,
    openApiDoc: openPluginApiDoc,
    refresh: refreshPluginUI,
    apiUrl: () => PLUGIN_API_URL,
    manager,
    kernel,
  };
  global.PlotEditorPlugins = global.PlotPluginUI;

  function extractPluginIdFromError(err, filename) {
    const stack = String((err && err.stack) || '');
    const m = stack.match(/plot-plugin:\/\/([^\s/]+?)\.js/);
    if (m) return m[1];
    if (filename) {
      const fm = String(filename).match(/plot-plugin:\/\/([^\s/]+?)\.js/);
      if (fm) return fm[1];
    }
    if (err && typeof err.pluginId === 'string') return err.pluginId;
    return '';
  }

  function setupGlobalPluginErrorReporting() {
    if (typeof global.addEventListener !== 'function' || global.__plotPluginErrorHooked) return;
    global.__plotPluginErrorHooked = true;
    global.addEventListener('error', (ev) => {
      if (!ev || !ev.error) return;
      const id = extractPluginIdFromError(ev.error, ev.filename);
      if (id) kernel.reportRuntimeError(id, ev.error, '未捕获异常');
    });
    global.addEventListener('unhandledrejection', (ev) => {
      const reason = ev ? ev.reason : null;
      const err = reason instanceof Error ? reason : new Error(String(reason == null ? '未处理的 Promise 拒绝' : reason));
      const id = extractPluginIdFromError(err);
      if (id) {
        kernel.reportRuntimeError(id, err, '未处理的 Promise 拒绝');
        return;
      }
      const msg = err.message || String(reason);
      if (/AbortError|aborted|The user aborted/i.test(msg)) return;
      try {
        if (typeof global.toast === 'function') global.toast(`未处理的异步错误：${msg}`, 'err');
      } catch (e) { /* ignore */ }
      console.error('[unhandledrejection]', reason);
    });
  }
  setupGlobalPluginErrorReporting();

  const pluginAutoStart = () => {
    initPlugins().catch((err) => console.warn('[plugins] 自动初始化插件系统失败：', err));
  };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', pluginAutoStart);
    else pluginAutoStart();
  }
})(window);
