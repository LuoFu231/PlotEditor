# PlotEditor 插件 API 文档

PlotEditor 采用 Cordis 风格的插件化架构：内核只负责**插件加载 / 卸载 / 依赖解析 / 服务容器 / 事件总线**；编辑器里的存储、界面、工具注册表、提示词、命令、编辑器 API、MCP 客户端、内置脚本编辑工具、插件管理器本身，全部是注册在内核上的插件。

内置 Agent 也可以读写本编辑器插件：通过 `get_plugin_api` 读取本文档，用 `create_plugin` / `update_plugin` 创建、修改插件。出于安全考虑，Agent 创建或更新的插件以及导入的插件**默认禁用且不会执行**，需要用户在插件管理面板审查代码后手动点击「启用」才会加载；插件加载成功后，它注册的新工具会在下一次模型调用时自动出现在 Agent 的工具列表里。

---

## 1. 快速开始

一个用户插件就是一段浏览器端 JavaScript 代码，**顶层直接调用 `ctx` 注册能力，不需要 `export`**：

```js
// 统计当前脚本所有节点正文的总字数
ctx.registerTool({
  name: 'count_words',
  label: '统计字数',
  description: '统计当前脚本所有节点正文的总字数。',
  parameters: { type: 'object', properties: {}, required: [] },
  handler: async () => {
	let total = 0;
	for (const node of Object.values(ctx.editor.getNodes())) {
	  const text = ctx.editor.utils.combinedRawText(node.text || []);
	  total += [...text.replace(/\s+/g, '')].length;
	}
	return { ok: true, total };
  },
});

ctx.registerPrompt({
  id: 'count_words',
  order: 120,
  content: '需要统计当前脚本字数时，可以调用 count_words 工具。',
});
```

在插件管理面板勾选「启用并立即加载」并保存后，插件立即加载：`count_words` 出现在 Agent 工具列表和统一工具注册表 `PlotKernel.getService('tools')` 里；禁用或删除插件时，内核会按注册的逆序自动回滚它注册的所有服务、工具、命令、提示词与面板。

也可以导出 `apply` 函数（可选）：

```js
function apply(ctx, config) {
  ctx.log('config =', config);
}
```

内核同时支持两种写法：顶层直接执行，或 `return function apply(ctx, config) {}` / `return { name, description, version, apply(ctx, config) {} }`。

---

## 2. 插件记录与存放位置

```json
{
  "id": "word_count",
  "name": "字数统计",
  "description": "统计脚本字数",
  "version": "1.0.0",
  "apiVersion": "^1.0.0",
  "permissions": ["editor:read", "agent:tools"],
  "enabled": true,
  "config": {},
  "code": "ctx.registerTool({ ... });",
  "createdAt": "2026-12-22 10:00:00",
  "updatedAt": "2026-12-22 10:00:00"
}
```

- **id 规则**：`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`（英文小写字母、数字、点、下划线、连字符，1–64 位，不能以符号开头）。`core:*` / `builtin:*` 是内置插件保留前缀，用户插件不能与内置插件同 id。
- **本地版**（`python server.py`）：存放在 `data/plugins/<id>.json`，通过 `GET /api/plugins`、`POST /api/plugins`、`POST /api/plugins/delete` 读写。
- **静态 / 在线版**（GitHub Pages）：存放在浏览器 `localStorage` 的 `plotEditorPlugins` 键（`{"version":1,"plugins":[...]}`）。
- **内置插件禁用列表**：保存在 `localStorage` 的 `plotEditorPluginDisabledBuiltins`（JSON 数组）。内置插件的显式启停覆盖另外保存在 `plotEditorPluginBuiltinOverrides`（`{ [id]: boolean }`），因此默认禁用的内置插件（如 `builtin:pinyin`）启用后刷新页面仍保持启用。
- **插件私有存储**：`ctx.storage` 使用 `localStorage`，键前缀为 `plotEditorPluginData:<插件id>:`。
- **API 版本兼容**：`apiVersion` 声明插件要求的插件 API 版本范围（semver，默认 `^1.0.0`），支持 `^`、`~`、`>=`、`>`、`<=`、`<`、`=`、空格表示 AND、`||` 表示 OR、`*` 表示任意版本。加载时会与内核当前 API 版本（当前 `1.0.0`）比对，不兼容时加载失败并在 `error` 中给出明确提示。
- **导出 / 导入**：插件管理面板支持把用户插件导出为 `{"format":"plot-editor-plugin","formatVersion":1,"plugin":{...}}` JSON 文件，也支持导入导出的 JSON（单个对象、数组或 `{"plugins":[...]}` 均可）。导入的插件一律保存为禁用状态，不执行代码，需用户在面板中审查后手动启用；同名用户插件默认跳过，确认覆盖后才替换。

### 插件状态

| 状态 | 含义 |
| --- | --- |
| `registered` | 已登记，尚未加载 |
| `loading` | `apply` 返回了 Promise，正在加载 |
| `loaded` | 已加载，注册全部生效 |
| `error` | 加载失败，已回滚，`error` 字段保存错误信息 |
| `disabled` | 已禁用（启用后会重新加载） |

`protected: true` 的核心插件不能卸载、禁用、重载或删除。

### 依赖

插件记录可带 `dependencies: ["core:tools", "my_base"]`。加载时会先递归加载依赖；依赖不存在、被禁用、成环或加载失败时，本插件加载失败并进入 `error` 状态。

`create_plugin` / `update_plugin` 创建或更新的插件默认禁用，并带 `pendingEnable: true`；同时会在内置 Agent 对话中弹出请求卡片（可展开查看插件信息与完整代码），等待用户点击「同意」或「拒绝」。用户同意后会立即启用并加载；拒绝则保持禁用并清除 `pendingEnable`，之后仍可在插件管理面板手动启用（插件管理面板仍会显示「待启用（Agent 请求）」）。插件访问未就绪的服务时不会抛错，而是在插件日志中记录一条警告（每个服务只记一次），可用插件管理面板的「日志」或 `get_plugin_logs` 查看。

---

## 3. `ctx` 接口

每个插件获得独立的 `ctx`，所有通过 `ctx` 注册的副作用都会自动记录并在卸载 / 重载 / 加载失败时逆序回滚。

| 成员 | 说明 |
| --- | --- |
| `ctx.id` / `ctx.pluginId` | 当前插件 id |
| `ctx.apiVersion` | 插件 API 版本（当前 `1.0.0`） |
| `ctx.kernel` | 插件内核实例（`PlotKernel`） |
| `ctx.config` | 插件记录的 `config` 对象 |
| `ctx.log(...args)` / `ctx.warn(...args)` / `ctx.error(...args)` | 带 `[plugin:<id>]` 前缀的日志；同时写入插件级环形缓冲区（每个插件保留最近 200 条），可在插件管理面板「日志」、`ctx.plugins.getLogs(id)` 或 Agent 的 `get_plugin_logs` 工具中查看 |
| `ctx.effect(fn)` | 注册清理函数，卸载时执行；返回立即执行并清理的 dispose 函数 |
| `ctx.provide(name, value, { override? })` | 提供服务；同名服务默认报错，传 `override: true` 可替换并在卸载时恢复旧值 |
| `ctx.has(name)` / `ctx.get(name)` / `ctx.require(name)` | 查询 / 获取服务；`require` 在缺少服务时抛错 |
| `ctx.on(event, handler)` / `ctx.once(...)` | 监听事件，返回取消函数；插件卸载时自动移除 |
| `ctx.emit(event, payload)` / `ctx.emitSync(...)` | 触发事件（异步 / 同步） |
| `ctx.registerTool(def)` | 注册工具（等价 `ctx.tools.register`） |
| `ctx.registerPrompt(def)` | 注册系统提示词段（等价 `ctx.prompts.register`） |
| `ctx.registerCommand(def)` | 注册命令（等价 `ctx.commands.register`） |
| `ctx.registerPanel(def)` | 注册面板（等价 `ctx.ui.registerPanel`） |
| `ctx.registerTab(def)` | 在编辑器停靠栏新增标签页（等价 `ctx.ui.registerTab`） |
| `ctx.tools` | 工具注册表服务（自动记录本插件注册的工具） |
| `ctx.prompts` | 提示词注册表服务 |
| `ctx.commands` | 命令注册表服务 |
| `ctx.ui` | 界面服务（`registerTab` / `registerToolbarButton` / `addStyle` / `mount` / `addClass` / `setStyle` 等自动记录并回滚） |
| `ctx.editor` | 编辑器服务（需要 `core:editor` 依赖） |
| `ctx.mcp` | MCP 客户端服务 |
| `ctx.agent` | 内置 Agent 服务 |
| `ctx.plugins` | 插件管理器服务（可读写插件清单、读取插件日志、调用命令） |
| `ctx.play` | 网页游玩运行时服务（需要 `core:play` 依赖） |
| `ctx.minigames` | 小游戏服务（需要 `builtin:minigames` 依赖） |
| `ctx.items` | 道具服务（需要 `builtin:items` 依赖） |
| `ctx.music` | 音乐服务（需要 `builtin:music` 依赖） |
| `ctx.achievements` | 成就服务（需要 `builtin:achievements` 依赖） |
| `ctx.storage` | 已绑定当前插件 id 的存储作用域 |

> 通过 `ctx.registerTool` / `ctx.registerPrompt` / `ctx.registerCommand` / `ctx.registerPanel` / `ctx.registerTab` 以及 `ctx.ui` 的界面扩展方法注册时，内核会自动把 `source` 设为插件 id，并记入插件统计（服务 / 工具 / 命令 / 提示词 / 面板 / 标签页 / 样式 / 界面扩展）；插件卸载、重载或禁用时自动逆序回滚。

> 内置插件的源码是只读可查的：`ctx.plugins.get(id)` / Agent 的 `get_plugin` 会返回 `code`（函数源码）与 `readonly: true`，插件管理面板的「源码」按钮也可以直接查看。遇到服务签名不确定时，除了查本文档，也可以读取对应内置插件的源码。

---

## 4. 服务

### 4.1 `storage`（核心插件 `core:storage`）

`ctx.storage` 是已按插件 id 隔离的作用域：

```js
ctx.storage.set('counter', 1);
const n = ctx.storage.get('counter', 0);
ctx.storage.remove('counter');
const keys = ctx.storage.keys();
ctx.storage.clear();
```

### 4.2 `ui`（`core:ui`）

`core:ui` 让插件（包括用户插件）拥有与内置插件相同的界面扩展能力：可以新增停靠标签页、工具栏按钮、注入样式、挂载 DOM，或修改现有编辑器界面。所有方法都返回清理函数；通过 `ctx.ui.*` 调用时，插件卸载 / 重载 / 禁用会自动清理这些改动。

| 方法 | 说明 |
| --- | --- |
| `toast(message, kind)` | 右下角通知，`kind` 可为 `ok` / `err` / 空 |
| `status(text)` | 设置底部状态栏文字 |
| `modal({ title, body, buttons, wide, onClose })` | 打开模态框；`body` 可以是 DOM 节点或字符串，`buttons` 是按钮 DOM 数组 |
| `confirm(title, message, okLabel, danger)` | 确认框，返回 `Promise<boolean>` |
| `registerPanel({ id, title, description, render })` | 注册插件面板，`render` 可返回 DOM 节点；返回取消函数 |
| `listPanels()` | 列出全部面板 |
| `registerTab(def)` / `addTab(def)` | 在编辑器停靠栏新增标签页，见下方「标签页定义」；返回取消函数 |
| `listTabs()` | 列出当前由插件注册的标签页（`id / title / description / zone / source`） |
| `focusTab(id)` / `refreshTab(id)` / `setTabTitle(id, title)` | 切换到指定标签页 / 触发其 `refresh` / 修改标题 |
| `registerToolbarButton({ id, label, title, className, target, position, before, onClick })` | 在工具栏添加按钮（默认 `.top-quick`，可指定 `target` / `position: 'start' | 'end' | 'before'`）；返回取消函数 |
| `addStyle(css)` / `addStyle({ id, css, target })` | 注入 `<style>`；返回取消函数 |
| `mount(target, render, options)` | 向目标容器挂载自定义 DOM。`target` 可为 CSS 选择器、元素，或槽位名：`toolbar` / `top-actions` / `statusbar` / `statusbar-right` / `header` / `main` / `body` / `dock-center` / `dock-left` / `dock-right` / `dock-bottom` / `tabs`。`render(container, api)` 返回 DOM 节点、字符串或清理函数；`options` 支持 `{ id, className, position: 'append' | 'prepend' | 'before' | 'after', before, after }`；返回取消函数 |
| `addClass(selector, className)` / `removeClass(selector, className)` | 给匹配元素增删类名；返回恢复函数 |
| `setAttribute(selector, name, value)` / `removeAttribute(selector, name)` | 修改 / 移除匹配元素属性；返回恢复函数 |
| `setStyle(selector, styles)` | 修改匹配元素内联样式，`styles` 可为 CSS 文本或 `{ color, fontSize, '--var': value }` 对象；返回恢复函数 |
| `setCSSVar(name, value, { target? })` | 设置 CSS 变量（默认 `document.documentElement`）；返回恢复函数 |
| `getSlots()` | 返回可用槽位名列表 |

**标签页定义（`registerTab`）**

```js
ctx.registerTab({
  id: 'myplugin.notes',          // 全局唯一；字母 / 数字 / . _ : -，1–64 位；不能与内置标签页（tree/items/music/...）重名
  title: '我的面板',              // 显示在标签栏 / 侧栏 / 视图菜单 / 浮动标题栏
  description: '可选的说明文字',
  zone: 'center',                 // 'center'（默认）| 'left' | 'right' | 'bottom' | 'float'
  tab: true,                      // center 标签页恒为 true；侧栏面板可设 false
  render(container, api) {        // 首次显示时调用；可返回 DOM 节点、字符串、Promise 或清理函数
    const info = document.createElement('div');
    info.textContent = '插件标签页内容';
    container.append(info);
    const onResize = () => { /* ... */ };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  },
  refresh(container, api) { /* 再次切换到该标签页时调用 */ },
  onShow(api) { /* 面板变为可见时调用 */ },
  onHide(api) { /* 面板变为隐藏时调用 */ },
  onDispose(api) { /* 插件卸载 / 标签页注销时调用 */ },
});
```

`api` 提供：`id`、`pluginId`、`container`、`panel`、`title`、`setTitle(title)`、`onCleanup(fn)` / `onDispose(fn)`、`refresh()`、`rerender()`、`show()`、`toast(message, kind)`、`status(text)`。`container` 位于 `.panel-zoom-content` 内，已带 `.plugin-tab-content`（可滚动、默认内边距）。`refresh` 首次显示时不会调用（由 `render` 负责初始化），之后每次 `refreshTabContent` 调用时触发；也可以在 `render` 里把清理函数交给 `api.onCleanup(fn)`，或直接 `return () => { ... }`。

> 用户插件与内置插件走的是同一套 `ctx.ui` 服务与同一套停靠系统；插件新增的标签页同样支持拖拽停靠、浮动、左右 / 底部停靠、视图菜单与布局记忆。标签页 / 工具栏 / 样式 / DOM 修改在插件卸载、禁用或重载时会自动移除并恢复原状。

**设计令牌（CSS 变量）**：界面随深色 / 浅色主题切换（`<html data-vs-theme="light">`），插件样式应使用 `var(--vs-*)`，不要硬编码颜色。常用令牌：

| 令牌 | 用途 |
| --- | --- |
| `--vs-bg` / `--vs-bg-panel` / `--vs-bg-elevated` / `--vs-bg-input` | 页面 / 面板 / 浮层 / 输入框背景 |
| `--vs-bg-hover` / `--vs-bg-active` / `--vs-bg-selected` | 悬停 / 按下 / 选中背景 |
| `--vs-border` / `--vs-border-2` / `--vs-border-strong` / `--vs-edge` / `--vs-edge-dim` / `--vs-edge-cond` | 边框与分隔线 |
| `--vs-text` / `--vs-text-2` / `--vs-text-3` / `--vs-text-disabled` | 主 / 次 / 弱 / 禁用文字 |
| `--vs-accent` / `--vs-accent-hover` / `--vs-accent-active` / `--vs-accent-fg` / `--vs-accent-bg` / `--vs-link` | 强调色与链接 |
| `--vs-success` / `--vs-error` / `--vs-warning` 与对应的 `--vs-*-bg` | 状态色与淡背景 |
| `--vs-track` / `--vs-overlay` / `--vs-backdrop` / `--vs-shadow` / `--vs-popup-shadow` / `--vs-shadow-color` | 轨道 / 遮罩 / 阴影 |
| `--vs-radius` / `--vs-radius-sm` / `--vs-radius-overlay` / `--vs-radius-bar` | 圆角 |
| `--vs-h` / `--vs-h-sm` / `--vs-row` / `--vs-font` / `--vs-input-font` / `--vs-mono` | 高度 / 行高 / 字体 |
| `--vs-status-bg` / `--vs-status-fg` / `--vs-status-border` / `--vs-chevron` | 状态栏与下拉箭头 |
| `--vs-mini-*` | 迷你控件尺寸 |

**错误可见性**：插件标签页 `render` / `refresh` / `onShow` / `onHide`、工具栏按钮 `onClick`、事件处理器以及未捕获的异常 / Promise 拒绝都会被记录到插件日志（`plugin/runtime-error` 不会静默吞掉），并在界面显示错误提示；标签页渲染失败会在内容区显示错误信息，刷新失败会在内容区顶部显示错误条，插件管理面板也会显示「运行时错误」。排查时先看插件管理面板的「日志」或 Agent 的 `get_plugin_logs`。

### 4.3 `tools`（`core:tools`）

统一工具注册表，内置编辑工具、MCP 工具与插件工具都在这里；Agent 与外部调用方都从这里读取并执行工具。

```js
ctx.tools.register({
  name: 'my_tool',            // 必填，^[A-Za-z_][A-Za-z0-9_]{0,63}$，不能与已有工具重名
  label: '我的工具',           // 可选，界面显示名
  description: '给模型看的说明',
  parameters: { type: 'object', properties: {}, required: [] }, // JSON Schema
  mutating: false,            // 是否修改脚本；为 true 时 Agent 会把它当写操作并附带校验
  handler: async (args, signal, meta) => ({ ok: true }),
});
```

| 方法 | 说明 |
| --- | --- |
| `register(def)` | 注册工具；重名抛错；返回取消函数 |
| `get(name)` | 获取工具定义（含 `handler` / `source` / `mutating`） |
| `has(name)` / `list()` | 查询 / 列出工具 |
| `definitions()` | 返回 OpenAI function calling 格式的工具定义数组 |
| `call(name, args, signal)` | 执行工具：先触发 `tools/pre-execute`（可设置 `payload.blocked = true` 与 `payload.blockedReason` 阻止执行），执行 handler，再触发 `tools/post-execute` |

`handler` 返回值规则：

- 返回普通对象（如 `{ ok: true, count: 3 }`）→ `call()` 包装为 `{ summary: label, result: 返回值 }`。
- 返回 `{ summary, result, focusNode?, validation? }` → 原样作为调用结果（`summary` 是工具卡片文字，`result` 是返回给模型的 JSON，`focusNode` 让 Agent 卡片可点击定位节点，`validation` 附加校验信息）。
- 抛出的异常会成为工具执行失败并回传给模型。

`tools/pre-execute` 示例（插件可以阻止或改写工具参数）：

```js
ctx.on('tools/pre-execute', (payload) => {
  if (payload.name === 'delete_node' && payload.args?.id === 'start') {
	payload.blocked = true;
	payload.blockedReason = '起点节点不能删除';
  }
});
```

### 4.4 `prompts`（`core:prompts`）

系统提示词由多个插件贡献的片段按 `order` 升序（相同按 id）拼接：

```js
ctx.registerPrompt({
  id: 'my_guide',   // 必填，唯一
  title: '我的提示词',
  order: 120,       // 越小越靠前；内置：base=0，mcp=50，plugins=60
  content: () => '自定义工作流程说明……', // 字符串或返回字符串的函数
});
```

方法：`register(def)`、`list()`、`render()`。`render()` 会跳过空片段并用空行连接。

### 4.5 `commands`（`core:commands`）

```js
ctx.registerCommand({
  id: 'my.hello',           // ^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$
  title: '打招呼',
  description: '弹出一个通知',
  run: async (args) => { ctx.ui.toast('你好', 'ok'); return { ok: true }; },
});
```

方法：`register(def)`、`get(id)`、`list()`、`run(id, args)`。`ctx.plugins.runCommand(id, args)` 也可调用。

### 4.6 `editor`（`core:editor`）

编辑器服务把当前脚本暴露为稳定 API：

- **只读**：`isReady()`、`getScriptInfo()`、`getData()`、`getNodes()`、`getNode(id)`、`getVariableMeta()`、`getIssues()`、`getSelection()`、`getScripts()`、`getValidation()`、`validate()`
- **运行时动态变量**：`declareDynamicVars(names)`（声明由插件在运行期写入的变量，校验器不会把它们误报为「只读未写」；插件卸载 / 重载时自动释放）、`releaseDynamicVars(owner?)`、`getDynamicVars()`
- **节点与变量**：`createNode(args)`、`updateNode(args)`、`deleteNode(id)`、`renameNode(id, newId)`、`setStartNode(id)`、`updateVariable(name, patch)`
- **界面与脚本**：`selectNode(id)`、`fitView()`、`save()`、`reload()`、`listScripts()`、`createScript(opts)`、`openScript(id)`、`renameScript(id, name)`
- **工具函数 `ctx.editor.utils`**：`conditionSyntaxError(expr)`、`splitPassageToLines(text, mode, maxLen)`、`linesToPairs(lines, tokenize)`、`combinedRawText(textArray)`、`uniqueNodeId(base)`

`getScriptInfo().dirty` 只反映脚本数据本身是否修改；道具 / 音乐 / 成就的脏状态由对应功能插件的 `dirty()` 提供。节点 / 变量写操作与内置 Agent 工具共用同一套实现（会记录撤销历史并触发校验）。编辑器尚未加载完成时调用会抛 `编辑器尚未初始化`。

道具、音乐、成就的读取与修改接口不在 `core:editor` 里，而是由可禁用的功能插件分别通过 `ctx.items` / `ctx.music` / `ctx.achievements` 暴露（见 4.11）。

### 4.7 `mcp`（`core:mcp`）

| 方法 | 说明 |
| --- | --- |
| `listClients()` | 列出 MCP 客户端 `{ id, name, status, error, toolCount }` |
| `listTools()` | 列出已同步的 MCP 工具映射 |
| `reload(force)` | 重新连接 / 刷新 MCP 工具 |
| `ensureReady()` | 确保 MCP 客户端已初始化 |
| `callTool(name, args, signal)` | 直接调用 MCP 工具（`name` 为 `mcp__<server>__<tool>`） |

MCP 工具会被 `core:mcp` 自动注册到统一 `tools` 注册表（`source` 为 `mcp:<serverId>`），因此插件可以用 `ctx.tools.call('mcp__…', args)` 调用，也可以用 `ctx.on('mcp/updated', ...)` 监听 MCP 工具变化。

### 4.8 `agent`（`core:agent`）

| 方法 | 说明 |
| --- | --- |
| `isConfigured()` | 内置 Agent 是否已配置可用接口 |
| `getConfig()` | 读取 Agent 配置（协议 / Base URL / 模型等） |
| `getState()` | `{ busy, model, protocol, entries }` |
| `notify(text, kind)` | 往 Agent 对话区插入一条提示（`kind`: `info` / `ok` / `err` 等） |
| `requestApproval(options, signal?)` | 在 Agent 对话中插入请求卡片并挂起等待用户同意 / 拒绝，返回 `Promise<'approved' \| 'rejected' \| 'cancelled' \| 'unavailable'>`；`options` 支持 `{ title, text, detail, detailLabel, approveLabel, rejectLabel }`；`signal` 中止时自动取消请求 |
| `openSettings()` | 打开 Agent 设置面板 |
| `systemPrompt(cfg)` | 生成当前完整系统提示词（包含所有提示词段与用户限制） |
| `refreshTools()` | 清空工具 token 缓存并刷新上下文 UI（插件增删工具后调用；内核也会自动刷新） |

### 4.9 `plugins`（`builtin:plugin-manager`）

| 方法 | 说明 |
| --- | --- |
| `mode` | `'server'`（本地 `data/plugins`）或 `'static'`（localStorage） |
| `apiUrl()` | 插件 API 文档地址 |
| `list()` | 列出全部插件信息 |
| `get(id)` | 获取单个插件完整记录（用户插件包含 `code`） |
| `commands()` / `panels()` | 列出全部命令 / 面板 |
| `runCommand(id, args)` | 执行命令 |
| `save(record)` | 校验语法、保存；`enabled` 为真时立即加载，为假时保存为禁用状态；返回 `{ ok, plugin, error }`，加载失败不抛异常 |
| `remove(id)` | 删除用户插件并回滚 |
| `exportPlugin(id)` | 导出用户插件为可分享的 JSON 对象（内置插件不能导出） |
| `parseImportPayload(payload)` | 解析并校验导入的插件 JSON（字符串或对象），返回默认禁用的插件记录数组 |
| `importPlugins(payload, { overwrite? })` | 导入插件并保存为禁用状态，不执行代码；返回 `{ ok, results }` |
| `setEnabled(id, enabled)` | 启用 / 禁用插件；返回 `{ ok, plugin, error }` |
| `reload(id, patch?)` / `reloadAll()` | 重载指定插件 / 全部可重载插件 |
| `getLogs(id)` / `clearLogs(id)` | 读取 / 清空指定插件的日志缓冲（`{ time, level, message }` 数组） |
| `readApiDoc()` | 读取本文档（失败时返回内嵌摘要） |

### 4.10 `play`（核心插件 `core:play`）

`ctx.play` 暴露网页游玩运行时状态与指令扩展点，供插件接入小游戏等交互。

| 方法 | 说明 |
| --- | --- |
| `isOpen()` / `isFinished()` | 当前是否有进行中的游玩 / 是否已结束 |
| `getInfo()` | `{ open, finished, nodeId, steps, visited, pendingDirective, vars, scriptMeta }`；资源状态由对应功能插件的 `held` / `unlocked` / `current` 读取 |
| `getScript()` / `getMeta()` / `getContext()` / `getCurrent()` / `getCurrentNodeId()` / `getSteps()` | 读取当前游玩脚本、底层上下文与节点（`getContext()` 返回运行时原始 `play.ctx`，含 `vars` 与功能插件维护的字段） |
| `getVars()` / `getVar(key)` / `setVar(key, value)` / `mergeVars(vars)` | 读写剧情变量 |
| `addNote(kind, message)` / `notify(message, kind)` | 写入游玩事件日志 / 弹出通知 |
| `render(opts)` | 重新渲染游玩界面 |
| `registerDirectiveHandler(name, handler)` | 注册指令处理器，返回注销函数；`name` 如 `'sgm'` |
| `unregisterDirectiveHandler(name, handler)` / `listDirectiveHandlers()` / `hasDirectiveHandler(name)` | 注销 / 查询指令处理器 |

游玩事件（`ctx.on(...)` 订阅；HUD / 界面插件不必再轮询）：

| 事件 | 触发时机 | 载荷 |
| --- | --- | --- |
| `play/started` / `play/open` | 游玩开始 / 重开（两个别名都会触发） | `{ play }` |
| `play/node` | 进入或切换到新节点（节点正文开始处理时） | `{ play, nodeId, node, step, vars }` |
| `play/vars` | 剧情变量发生变化（节点 effects、指令返回值、`setVar` / `mergeVars`、道具效果等） | `{ play, vars, changed }`，`vars` 是当前变量快照，`changed` 是本次变化的键数组 |
| `play/finished` | 到达结局或游玩中断 | `{ play, ending }` |
| `play/closed` / `play/close` | 关闭或重新开始（两个别名都会触发） | `{ reason, play }` |

指令处理器签名为 `async (event, api) => result`：

- `event`：`{ type, directive, raw, args }`，例如 `#(sgm,my-game,0)` → `{ directive: 'sgm', raw: '#(sgm,my-game,0)', args: ['my-game', '0'] }`。
- `api`：`play`、`step`、`nodeId`、`getVars()`、`getVar()`、`setVar()`、`mergeVars()`、`addNote()`、`notify()`、`render()`、`isCancelled()`。道具 / 成就 / 音乐操作由对应功能插件提供：在处理器里用 `api.play.ctx` 传给 `ctx.items.grant(api.play.ctx, id)` / `ctx.achievements.unlock(api.play.ctx, id)` / `ctx.music.set(api.play.ctx, id)`。
- 返回 `{ handled: true, variables?, note?, message? }`；指令按在正文中的位置执行，`event.lineIndex` 表示它前面已经排好的正文行数，运行时会先把该行正文逐字输出完再调用处理器（例如 `#(sgm,…)` 会在前文输出完成后才弹出小游戏），并等待 `Promise` 完成后再计算当前节点的选项并继续。道具 / 成就 / 音乐状态请直接通过功能插件服务修改 `api.play.ctx`，不要依赖核心运行时解析资源字段。
- 处理器返回前应把 `event.handled = true`（或返回 `handled: true`），否则未处理的指令仍会走原来的 warning 提示。
- 插件卸载时必须在 `ctx.effect(() => unregister())` 里注销处理器。

### 4.11 `items` / `music` / `achievements`（可禁用功能插件）

这三个服务分别由 `builtin:items`、`builtin:music`、`builtin:achievements` 提供，只在对应插件启用时存在；禁用后 `ctx.items` / `ctx.music` / `ctx.achievements` 为 `undefined`，相关页签、校验、Agent 工具与提示词、`get_script` 资源数据与游玩指令一并停用。它们自己负责资源读写，不再经由 `core:editor` / `core:play` 暴露：

| 服务 | 方法 | 说明 |
| --- | --- | --- |
| `items` | `list()` / `get(id)` / `exists(id)` / `dirty()` / `create(args)` / `update(args)` / `delete(id)` / `grant(playCtx, id, count?)` / `held(playCtx)` | 读取与 CRUD 道具定义、在游玩上下文中发放或查询道具 |
| `music` | `list()` / `get(id)` / `defaultTrack()` / `dirty()` / `create(args)` / `update(args)` / `delete(id)` / `set(playCtx, id)` / `current(playCtx)` | 读取与 CRUD 曲目、读取默认曲目、切换 / 读取游玩音乐 |
| `achievements` | `list()` / `get(id)` / `exists(id)` / `dirty()` / `create(args)` / `update(args)` / `delete(id)` / `unlock(playCtx, id)` / `unlocked(playCtx)` | 读取与 CRUD 成就、在游玩上下文中解锁或查询成就 |

每个功能插件同时负责自己的 Agent 工具、提示词段（`items` / `music` / `achievements`）、监听 `agent/collect-script` 为 `get_script` 追加资源数据，并接管 `get` / `msc` / `ach` 三个游玩指令处理器（通过 `ctx.play.registerDirectiveHandler` 注册，在 `ctx.effect` 里注销）；禁用后游玩运行时会跳过对应指令并在事件日志里记录 warning。

---

## 5. 事件

| 事件 | 触发时机 | 载荷 |
| --- | --- | --- |
| `plugin/registered` | 用户插件登记 | `{ id }` |
| `plugin/loaded` | 插件加载成功 | `{ id }` |
| `plugin/unloaded` | 插件卸载 / 禁用 / 重载前 | `{ id, disabled? }` |
| `plugin/error` | 插件加载失败 | `{ id, error }` |
| `plugin/runtime-error` | 插件运行时异常（事件处理器 / 界面回调 / 未捕获异常等） | `{ id, error, message, context }` |
| `plugin/removed` | 插件记录被删除 | `{ id }` |
| `service/provided` | 服务被提供 | `{ name, owner, value }` |
| `service/removed` | 服务被移除 / 恢复 | `{ name, owner }` |
| `tools/registered` | 工具注册 | `{ name, tool }` |
| `tools/unregistered` | 工具注销 | `{ name, tool }` |
| `tools/pre-execute` | 工具执行前（可设 `blocked` / `blockedReason`） | `{ name, tool, args, signal }` |
| `tools/post-execute` | 工具执行后 | `{ name, tool, args, ok, result?, error? }` |
| `prompts/changed` | 提示词段增删 | `{}` |
| `commands/changed` | 命令增删 | `{}` |
| `ui/panels-changed` | 面板 / 标签页 / 界面扩展增删 | `{}` |
| `ui/tabs-changed` | 插件停靠标签页注册 / 注销 / 标题变化 | `{}` |
| `mcp/updated` | MCP 工具列表变化 | `{}` |
| `editor/collect-issues` | 编辑器校验中，插件可追加或抑制自定义问题 | `{ issues, push(severity, nodeId, section, message, extra?), suppress(predicate), remove(predicate) }` |
| `editor/validated` | 编辑器校验完成 | `{ issues }` |
| `agent/collect-script` | Agent 读取脚本（`get_script`）时，功能插件向结果追加资源数据 | `{ data, summary }`，可写 `data.items` 等并 `summary.push('N 个…')` |
| `play/started` / `play/open` | 网页游玩开始 / 重开 | `{ play }` |
| `play/node` | 进入或切换到新节点 | `{ play, nodeId, node, step, vars }` |
| `play/vars` | 剧情变量发生变化 | `{ play, vars, changed }` |
| `play/finished` | 到达结局或游玩中断 | `{ play, ending }` |
| `play/closed` / `play/close` | 网页游玩关闭 / 重开 | `{ reason, play }` |

`editor/collect-issues` 示例（自定义校验规则）：

```js
ctx.on('editor/collect-issues', ({ push, suppress }) => {
  for (const [id, node] of Object.entries(ctx.editor.getNodes())) {
	const text = ctx.editor.utils.combinedRawText(node.text || []);
	if (text.length > 800) {
	  push('warning', id, 'text', '正文超过 800 字，建议拆成多段或分页。');
	}
  }
  // 插件自己的指令如果会被内置校验误报，可以合法地抑制掉
  // suppress(issue => issue.nodeId === 'my_node' && issue.message.includes('未知指令 #(mycmd'));
});
```

---

## 6. 权限与安全约定

- 插件代码运行在编辑器页面内，拥有与页面相同的权限；`permissions` 是**声明性**字段，用于说明用途与审查，当前不强制隔离。
- 因此插件执行必须由用户显式授权：Agent 创建 / 更新的插件和导入的插件默认 `enabled: false`，只做语法与 API 版本预检，不会执行代码；Agent 创建 / 更新插件后会在对话中发出请求卡片，用户在卡片中审查代码并点击「同意」后才会加载（也可在插件管理面板手动启用）。Agent 调用 `enable_plugin` 启用用户插件或 `delete_plugin` 删除用户插件时同样会先弹出请求卡片等待用户同意，不能绕过用户同意直接启用或删除用户插件。
- 不要读写 Agent 配置 / API Key / 其他敏感 localStorage 键（`plotEditorAgentConfig` 等）。
- 不要发起外部网络请求，除非用户明确要求并允许。
- 不要执行删除脚本、清空数据等破坏性操作，除非用户明确要求。
- 脚本与节点写操作优先走 `ctx.editor.*`；道具 / 音乐 / 成就写操作走 `ctx.items` / `ctx.music` / `ctx.achievements` 的 `create` / `update` / `delete`，这样会记录撤销历史并触发校验。
- 插件加载失败会自动回滚；修改插件代码后检查返回的 `status` / `error`。
- 内置 Agent 写插件时同样受用户限制（Agent 设置里的「用户限制」）约束。

---

## 7. 内置插件一览

| id | 名称 | 作用 |
| --- | --- | --- |
| `core:storage` | 插件存储 | 按插件 id 隔离的 localStorage 作用域 |
| `core:ui` | 界面与面板 | toast / 状态栏 / 模态框 / 确认框 / 插件面板 / 停靠标签页 / 工具栏按钮 / 样式与 DOM 修改 |
| `core:tools` | 工具注册表 | 统一工具注册、调用、前 / 后置事件 |
| `core:prompts` | 提示词片段 | 按 order 拼接系统提示词 |
| `core:commands` | 命令注册表 | 具名命令注册与执行 |
| `core:editor` | 编辑器服务 | 脚本、节点、变量、校验、保存、脚本管理 |
| `core:mcp` | MCP 客户端 | 把 MCP 工具同步进工具注册表并追加 MCP 提示词 |
| `core:agent` | Agent 服务 | 内置 AI 助手的配置 / 状态 / 通知 / 对话请求卡片审批 / 设置入口 |
| `core:play` | 游玩运行时服务 | 暴露游玩状态、变量、底层上下文与指令扩展点 `ctx.play` |
| `builtin:items` | 道具（可禁用） | 道具页、`ctx.items`、Agent 工具 / 提示词 / `get_script` 数据与 `#(get,id)` / `get` 效果 / `has_item` 条件 |
| `builtin:music` | 音乐（可禁用） | 音乐页、`ctx.music`、Agent 工具 / 提示词 / `get_script` 数据与 `#(msc,编号)` / 默认曲目 |
| `builtin:achievements` | 成就（可禁用） | 成就页、`ctx.achievements`、Agent 工具 / 提示词 / `get_script` 数据与 `#(ach,id)` / 自动解锁 |
| `builtin:pinyin` | 拼音与分词（可禁用，默认禁用） | 启用后提供逐句分词 / 拼音编辑，预览 / 游玩先逐字敲出拼音再显示分词；禁用时纯文本编辑，预览 / 游玩使用普通逐字打字机输出 |
| `builtin:minigames` | HTML 小游戏（可禁用） | `ctx.minigames`、`#(sgm,<id>,<参数…>)`、Agent 工具 / 提示词与玩家自定义 HTML 小游戏页面 |
| `builtin:editor-tools` | 脚本编辑工具 | 12 个基础脚本 / 节点 / 变量编辑工具与基础系统提示词 `base` |
| `builtin:plugin-manager` | 插件管理器 | 用户插件存储、启用 / 禁用、热重载与插件管理界面 |
| `builtin:plugin-tools` | 插件自写工具 | 给 Agent 的 9 个插件管理工具与 `plugins` 提示词段 |

内置插件通过 `PlotKernel.registerBuiltin({ id, name, description, version, protected, apply })` 注册；`protected: true` 的核心插件不能禁用 / 重载 / 删除，`protected: false` 的内置功能插件（道具 / 音乐 / 成就 / 小游戏 / 拼音与分词）可以在插件管理里单独启用 / 禁用，禁用时内核会按注册逆序回滚其服务、工具、指令处理器与界面开关。

---

## 8. 内置 Agent 自写插件

内置 Agent 额外拥有以下工具（位于 `builtin:plugin-tools`）：

| 工具 | 说明 |
| --- | --- |
| `list_plugins` | 列出全部插件及状态、统计；`include_builtin: false` 只看用户插件 |
| `get_plugin` | 读取插件完整记录（含 `code`、`config`、`error`） |
| `get_plugin_api` | 读取本 API 文档 |
| `create_plugin` | 创建并保存用户插件（只做语法预检，不执行；默认禁用），随后在对话中发出启用请求卡片 |
| `update_plugin` | 更新插件字段 / 代码并保存为禁用状态（不执行），随后在对话中发出启用请求卡片；失败返回错误供继续修复 |
| `delete_plugin` | 在对话中发出删除请求卡片，用户同意后删除用户插件并回滚 |
| `enable_plugin` | 启用 / 禁用内置插件，或禁用用户插件；启用用户插件时会先在对话中发出启用请求卡片，用户同意后才会启用 |
| `reload_plugins` | 重载指定插件或全部可重载插件 |

Agent 工作流建议：

1. `get_plugin_api` 读接口文档；
2. `list_plugins` 看已有插件与工具名，避免重名；
3. `create_plugin` / `update_plugin` 提交代码（只保存、不执行，插件保持禁用）；
4. 若语法或 API 版本预检失败，按 `error` 修正后再次 `update_plugin`；
5. 启用请求卡片会出现在对话中，用户在卡片里审查插件信息与代码后点击「同意」或「拒绝」；同意后插件立即加载，注册的工具会出现在 Agent 工具列表。请求挂起期间用户可点「停止」取消。

用户也可以在插件管理面板把用户插件「导出」为 JSON 文件分享给他人，或通过「导入插件」导入 JSON；导入的插件同样默认禁用。

外部 Agent 也可以通过 MCP（`mcp_server.py`）连接编辑器来管理剧情；插件系统与 MCP 互不依赖，但插件可以调用 `ctx.mcp.callTool(...)` 复用 MCP 工具。

---

## 9. 示例插件

### 9.1 统计字数（工具 + 提示词）

见「快速开始」。

### 9.2 随机事件生成器（工具 + 存储）

```js
const EVENTS = [
  '走廊尽头传来脚步声，灯光闪了一下。',
  '窗外下起细雨，玻璃上浮出陌生的字迹。',
  '口袋里的纸条多了一行小字。',
  '时钟突然倒转了三格。',
];

ctx.registerTool({
  name: 'random_event',
  label: '随机事件',
  description: '返回一条随机的氛围事件文本，可直接写进节点正文。',
  parameters: {
	type: 'object',
	properties: { node_id: { type: 'string', description: '可选，把事件追加到该节点正文末尾' } },
	required: [],
  },
  mutating: true,
  handler: async (args) => {
	const text = EVENTS[Math.floor(Math.random() * EVENTS.length)];
	if (args.node_id) {
	  const node = ctx.editor.getNode(args.node_id);
	  if (!node) throw new Error(`节点不存在：${args.node_id}`);
	  const next = Array.isArray(node.text) ? node.text.slice() : [];
	  if (next.length % 2 === 1) next.push('');
	  next.push(text, '');
	  await ctx.editor.updateNode({ id: args.node_id, text: next });
	  return { summary: `已追加随机事件到 ${args.node_id}`, result: { ok: true, node_id: args.node_id, text } };
	}
	const count = ctx.storage.get('generated', 0) + 1;
	ctx.storage.set('generated', count);
	return { summary: `随机事件（累计 ${count} 条）`, result: { ok: true, text, count } };
  },
});
```

### 9.3 导出 Markdown（工具 + 面板）

```js
function scriptToMarkdown() {
  const nodes = ctx.editor.getNodes();
  const lines = ['# 剧情导出', ''];
  for (const [id, node] of Object.entries(nodes)) {
	lines.push(`## ${id}`, '');
	for (const para of node.text || []) {
	  if (typeof para === 'string') lines.push(para, '');
	  else if (Array.isArray(para)) {
		const text = ctx.editor.utils.combinedRawText(para).trim();
		if (text) lines.push(text, '');
	  }
	}
	for (const c of node.choices || []) {
	  if (c && c.text) lines.push(`- ${c.text} → ${c.to_id || '（结束）'}`);
	}
	lines.push('');
  }
  return lines.join('\n');
}

ctx.registerTool({
  name: 'export_markdown',
  label: '导出 Markdown',
  description: '把当前脚本节点正文与选项导出为 Markdown 文本。',
  parameters: { type: 'object', properties: {}, required: [] },
  handler: async () => ({ summary: '已生成 Markdown', result: { ok: true, markdown: scriptToMarkdown() } }),
});
```

### 9.4 工具执行审计（事件监听）

```js
ctx.on('tools/post-execute', (payload) => {
  if (!payload.ok) {
	ctx.log('工具失败：', payload.name, payload.error?.message || payload.error);
  }
});

ctx.on('tools/pre-execute', (payload) => {
  // 阻止删除起始节点
  if (payload.name === 'delete_node' && payload.args?.id === 'start') {
	payload.blocked = true;
	payload.blockedReason = '起点节点不能删除';
  }
});
```

### 9.5 自动保存提醒（命令 + 面板）

```js
ctx.registerCommand({
  id: 'demo.stats',
  title: '脚本统计',
  description: '在通知里显示节点数',
  run: async () => {
	const info = ctx.editor.getScriptInfo();
	ctx.ui.toast(`当前脚本：${info.name}，共 ${info.nodeCount} 个节点`, 'ok');
	return { ok: true, nodeCount: info.nodeCount };
  },
});
```

### 9.6 UI 插件：标签页 + 工具栏按钮 + 样式（用户插件与内置插件同等权限）

```js
function renderOverview(container) {
  const info = ctx.editor.getScriptInfo();
  const nodes = ctx.editor.getNodes();
  container.replaceChildren();
  const box = document.createElement('div');
  box.className = 'demo-overview';
  box.textContent = `脚本：${info.name}，节点 ${Object.keys(nodes).length} 个，起点：${info.startNode || '（未设置）'}`;
  container.append(box);
}

ctx.registerTab({
  id: 'demo.overview',
  title: '脚本概览',
  zone: 'center',
  render: renderOverview,
  refresh: renderOverview,
});

ctx.ui.registerToolbarButton({
  id: 'demo.overview.open',
  label: '概览',
  title: '打开脚本概览标签页',
  onClick: () => ctx.ui.focusTab('demo.overview'),
});

ctx.ui.addStyle(`
  .demo-overview { padding: 16px; color: var(--vs-text); line-height: 1.8; }
`);
```

> `registerTab` / `registerToolbarButton` / `addStyle` 返回的清理函数由内核自动记录，插件卸载、禁用或重载时标签页、按钮与样式会一起移除。`render` 可以返回 DOM 节点、字符串、Promise 或清理函数；需要手动清理事件监听时，使用 `api.onCleanup(fn)` 或直接 `return () => { ... }`。

---

## 10. 调试与常见问题

- **工具名重复**：`工具名重复：xxx（已由 ... 注册）`。先 `list_plugins` 或用 `ctx.tools.has(name)` 检查。
- **工具名不合法**：只能包含字母、数字、下划线，不能以数字开头，1–64 位。
- **提示词段 / 命令 / 面板 / 标签页 id 重复**：id 在整个注册表内唯一（标签页 id 还不能与内置 `tree` / `items` / `music` / `achievements` / `variables` / `issues` / `inspector` / `agent` 冲突）；卸载插件会自动清理。
- **插件标签页 / 界面改动没显示**：确认插件已启用且加载成功；`ctx.registerTab` 需要编辑器界面已初始化（`core:ui` 在插件加载时已就绪）。若在 `render` 里抛错，标签页会显示错误信息；`refresh` 抛错会在标签页顶部显示错误条；详细错误在插件管理面板的「日志」与浏览器控制台。
- **插件运行时报错看不到**：现在运行时会记录并提示：工具栏按钮 / 事件处理器 / 标签页 / 未捕获异常与 Promise 拒绝会写入插件日志、弹出错误提示，并显示在插件管理面板的「运行时错误」；Agent 可用 `get_plugin_logs` 查看。
- **编辑器尚未初始化**：插件在编辑器 `loadPlot()` 之前加载时调用 `ctx.editor.getNodes()` 会抛错；请用 `ctx.editor.isReady()` 判断，或监听事件后延迟调用。
- **语法错误与静态检查**：`manager.save()` 保存前会用 `evaluatePluginSource` 做语法预检并抛出 `插件代码语法错误：…`；另外会做轻量静态检查（未定义的函数调用、`ctx.config` 中不存在的字段）并把提醒放在保存结果 / 插件编辑器里。`config` 必须是对象：传 JSON 字符串会自动解析并提示，传其他类型会报错。静态检查只是提醒，不是运行时保证。
- **内置插件源码 / 服务签名**：内置插件的源码只读可查：插件管理面板每行的「源码」按钮，或 `get_plugin` / `ctx.plugins.get(id)` 返回的 `code`（`readonly: true`）。`get_plugin_api` 支持 `section`（章节编号或标题关键词）与 `offset` / `max_chars` 分段读取，不再一次性截断。
- **`ctx.minigames.resultVariables` 参数**：支持 `resultVariables(key, params, result)`，也支持 `resultVariables(key, result)` 或 `resultVariables(key, { params: [...], result })`；返回值是变量对象，如 `{ is_game_my_game_win: true, minigame_my_game_score: 88 }`。
- **小游戏主题 / 数据 URL**：预览与游玩页面会读取当前编辑器主题（`theme=dark|light`）；`ctx.minigames.list()` / `list_minigames` 是摘要（不含 `html`，过长的 `url` 会标记 `urlOmitted` / `urlSize`），完整定义用 `get(key)` / `get_minigame`。
- **给内置小游戏目录加按钮**：用 `ctx.minigames.registerAction({ id, label, title, when(game), onClick(info) })`，返回注销函数；`info` 含 `{ game, directive, selectedNodeId, preview(params), copyDirective(), insertDirective(params, position), insertDirectiveToNode(nodeId, params, position), refresh(), toast(message, kind) }`。
- **窄屏插件面板**：插件编辑器的多列网格在窄面板下会自动折行（`minmax` / 媒体查询），不需要自己写死宽度。
- **插件创建后没生效**：Agent 创建 / 更新的插件和导入的插件默认禁用（`status: disabled`），需要用户在插件管理面板审查后手动点击「启用」。
- **API 版本不兼容**：加载失败提示 `要求插件 API「…」，当前内核 API 为 1.0.0，不兼容`；按当前 API 版本修改插件记录的 `apiVersion` 或调整代码后重新保存 / 启用。
- **加载失败**：启用后加载失败会进入 `status: error`，插件记录仍保留；在插件管理面板查看错误，或让 Agent 用 `get_plugin` 读取后用 `update_plugin` 修正，再由用户重新启用。
- **修改不生效**：Agent 的工具列表在插件增删 / 重载后由内核自动刷新（`kernel.toolEpoch` + `agentToolsTokensCache` 清空）；如界面未刷新可调用 `ctx.agent.refreshTools()`。
- **插件存储数据**：禁用插件不会删除 `ctx.storage` 数据；删除插件也不会自动清除，可在删除前用 `ctx.storage.clear()` 或手动清理 `localStorage`。
- **API 文档 404**：在线版路径为 `<站点>/static/plugin-api.md`；本地版 `server.py` 已为 `.md` 配置 `text/markdown`。

---

## 11. 版本

- 插件 API 版本：`1.0.0`
- 内核：`static/plugin_core.js`（`window.PlotKernel` / `PlotKernelRuntime`）
- 内置插件与插件管理：`static/plugin_builtin.js`（`window.PlotPluginUI` / `window.PlotEditorPlugins`）
- 功能插件：`static/plugin_features.js`（`builtin:items` / `builtin:music` / `builtin:achievements` / `builtin:pinyin`，`window.PlotFeaturePlugins`）；通过 `window.PlotEditorFeatures` 控制编辑器页签、校验与输出方式（`pinyin` 开关控制纯文本 / 拼音分词编辑与打字机 / 拼音分词输出）
- 小游戏插件：`static/plugin_minigames.js`（`window.PlotMinigames`）；自定义游戏保存在浏览器本地，文件清单 `static/games/manifest.json` 默认为空

---

## 12. 自定义 HTML 小游戏插件（`builtin:minigames`）

### 12.1 使用方式

在剧情节点正文里写指令：

```text
#(sgm,my-game)
#(sgm,my-game,0)
```

- 第一个参数是玩家创建的小游戏 id（或别名）；其余参数按顺序传给小游戏页面（`arg0`、`arg1`…）。
- 小游戏全部由玩家在编辑器顶栏「小游戏」里创建，项目本身不内置任何小游戏；`static/games/manifest.json` 默认为空，仅用于声明文件型小游戏。
- 网页游玩进入该节点时会先逐字输出正文，遇到 `#(sgm,…)` 且前文输出完成后再弹出独立的 HTML 小游戏页面（iframe 覆盖层）；小游戏结束或退出后自动写回变量，继续当前节点后续正文与选项 / 结局 / 自动出口。
- 顶栏「小游戏」打开小游戏管理：新建 / 编辑 / 删除自定义小游戏、试玩、复制指令或插入到选中节点；自定义游戏保存在浏览器本地。
- 插件禁用时顶栏「小游戏」按钮、指令类型里的 `#(sgm,…)` 与相关校验一并隐藏，游玩时已写的 `#(sgm,…)` 会跳过并记录提示；重新启用后恢复。

### 12.2 新建小游戏

在「小游戏」管理里点「新建小游戏」，填写：

- `id`：小游戏 id，只能包含字母、数字、点、下划线和连字符（1–64 位）。
- `HTML 页面代码`：完整 HTML 页面，保存在浏览器本地，运行时通过 iframe `srcdoc` 加载；页面读取 `window.__PLOT_MINIGAME_PARAMS__`（`URLSearchParams`）或改写后的 `location.search` 获取 `embedded`、`game`、`session`、`theme`、`preview`、`args`、`arg0`…。
- `页面地址`（可选）：填写后改用该 URL 加载（忽略 HTML 代码），适合放在 `static/games/` 或同源的独立页面。
- `别名` / `标签` / `宽度` / `高度` / `说明`：用于列表展示与 `#(sgm,别名)` 查找。
- `参数`（可选）：逗号分隔的参数名列表。声明后，剧情正文里编辑 `#(sgm,…)` 时才会显示对应的参数输入框；未声明且指令本身没有参数时不显示参数控件。参数名只能包含字母、数字、下划线且不能以数字开头（如 `difficulty_mode`），参数值只能包含字母、数字、下划线（如 `hard_mode`）；不能使用连字符或空格。
- 结果变量设置：`winVar`（默认 `is_game_{key}_win`）、`scoreVar`（默认 `minigame_{key}_score`）、`argWinVar`（可选）与 `variables`（JSON 对象，结果字段路径 → 剧情变量名映射）。在编辑器里填写 id 后，这些字段里的 `{key}` 会自动填成该 id 的安全变量名（如 `my-game` → `my_game`）；留空使用默认值。模板占位符支持 `{key}`、`{id}`、`{sgm}`、`{arg0}`… 以及声明的参数名（如 `{difficulty_mode}`）；结果变量名只能包含字母、数字、下划线且不能以数字开头，不能包含连字符。

### 12.3 清单与页面

`static/games/manifest.json` 默认为空，仅在你想用文件方式提供小游戏时追加条目：

```json
{
  "games": [
    {
      "id": "my-game",
      "name": "我的小游戏",
      "file": "my-game.html",
      "aliases": ["my"],
      "winVar": "is_game_{key}_win",
      "scoreVar": "minigame_{key}_score",
      "variables": { "minigame_{key}_moves": "moves" }
    }
  ]
}
```

- 清单里的 `winVar` / `scoreVar` / `variables` 仍支持模板占位符 `{key}`（指令第一个参数）、`{id}`（游戏 id）、`{arg0}` 以及声明的参数名（如 `{difficulty_mode}`）；结果变量名只能包含字母、数字、下划线且不能以数字开头；通过编辑器保存的自定义小游戏会直接把 `{key}` 填成当前 id 的变量名。
- 每个小游戏页面读取 URL 参数 `embedded`、`game`、`session`、`theme`、`preview`、`args`、`arg0`…。
- 清单条目与本地自定义小游戏 id 重复时，自定义小游戏会被跳过。

### 12.4 页面通信协议

小游戏页面通过 `window.parent.postMessage(message, '*')` 与编辑器通信：

```js
// 页面加载完成
window.parent.postMessage({ source: 'plot-minigame', type: 'ready', session }, '*');
// 进度提示（可选）
window.parent.postMessage({ source: 'plot-minigame', type: 'progress', session, text: '第 2 关' }, '*');
// 玩家主动退出
window.parent.postMessage({ source: 'plot-minigame', type: 'cancel', session, message: '玩家退出了小游戏' }, '*');
// 游戏结束
window.parent.postMessage({
  source: 'plot-minigame', type: 'result', session,
  result: { win: true, score: 920, moves: 11, seconds: 24.5 },
}, '*');
```

- 父页面会校验 `event.source === iframe.contentWindow` 与 `session`，并兼容 `plot-minigame-ready` / `plot-minigame-result` 类型。
- `result` 支持 `win`（或 `success` / `passed`）、`score`、`message`、`variables`（额外变量）以及任意自定义字段；`variables` 映射从清单或自定义小游戏的 `variables` 读取。
- 取消或加载失败不会阻塞剧情：`win` 记为 `false`，并在游玩事件日志里写一条 warning。

### 12.5 服务 API

```js
const off = ctx.minigames.register({
  id: 'my-mini', name: '我的小游戏', html: '<!doctype html>…',
  aliases: ['9'], winVar: 'is_game_{key}_win', scoreVar: 'minigame_{key}_score',
});
ctx.effect(() => off());
```

`ctx.minigames` 提供 `list()`、`get(key)`、`resolve(key)`、`openPreview(key, params)`、`openManager()`、`listCustom()`、`saveCustom(def)`、`deleteCustom(id)`、`register(def)`、`registerAction(def)`、`reload(force)`、`resultVariables(key, params, result)`。

- `list()` 返回摘要数组：每项含 `id / name / description / params / aliases / tags / version / width / height / source / custom / editable / inline / hasHtml / htmlSize / url / urlOmitted / urlSize / directive / resultVars / argMapping`；**不含 `html`**，过长的 `url`（如 data URL）会被省略并标记 `urlOmitted: true`。需要完整 HTML / URL 请用 `get(key)`。
- `get(key)` 返回完整定义（含 `url`、`html`、`htmlSize` 等），支持按 id / 别名解析；未找到返回 `null`。
- `registerAction(def)` 给目录卡片追加操作按钮，返回注销函数：`{ id, label, title?, className?, when?(game), onClick(info) }`；`info` 含 `{ game, directive, selectedNodeId, preview(params), copyDirective(), insertDirective(params, position), insertDirectiveToNode(nodeId, params, position), refresh(), toast(message, kind) }`。
- `resultVariables(key, params, result)` 按小游戏定义计算结果变量；也支持 `resultVariables(key, result)` 或 `resultVariables(key, { params, result })`。例如 `resultVariables('my_game', { win: true, score: 88 })` → `{ is_game_my_game_win: true, minigame_my_game_score: 88 }`。
- `saveCustom(def)` 支持 `{ id, name, description, version, width, height, aliases, params, tags, winVar, scoreVar, argWinVar, variables, html }` 或 `{ url }`，保存到浏览器本地并触发校验；与清单或插件注册的游戏 id 重复时抛错。
- `register(def)` 运行时注册：`file` / `url` 或 `html` 均可；返回注销函数。

### 12.6 自定义指令处理器

```js
const off = ctx.play.registerDirectiveHandler('sgm', async (event, api) => {
  const key = event.args[0];
  // 这里可以打开自己的界面 / 请求 / 等待玩家操作
  api.mergeVars({ [`is_game_${key}_win`]: true });
  api.addNote('info', `完成了小游戏 ${key}`);
  return { handled: true, variables: { [`is_game_${key}_win`]: true } };
});
ctx.effect(() => off());
```

插件注册的处理器优先于 `builtin:minigames` 的默认 `sgm` 处理；请只在自己要接管的指令名上注册。通过 `ctx.play.registerDirectiveHandler(name, handler)` 注册的自定义指令名会被编辑器校验器自动识别为已知指令，网页游玩运行时也会把 `#(name,args…)` 分发给对应处理器；若处理器在运行时未注册（例如插件被禁用），游玩事件日志会给出「没有已启用的处理器」警告。

### 12.7 工具与校验

- 工具：`list_minigames`、`get_minigame`、`get_minigame_template`、`create_minigame`、`update_minigame`、`delete_minigame`、`insert_minigame_directive`、`reload_minigames`。`list_minigames` 返回摘要（`description`、`params`、`directive` 模板、`resultVars`、`argMapping`、`htmlSize`、`url` / `urlOmitted` / `urlSize`，**不含 HTML**，过长的 data URL 会省略）；`get_minigame` 返回完整定义（含 HTML）；`get_minigame_template` 返回带 ready / 计分 / result 提交示例的 HTML 模板；`create_minigame` / `update_minigame` 直接保存自定义小游戏（可写完整 HTML）；`update_minigame` / `delete_minigame` 只能修改或删除自定义小游戏，清单 / 插件注册的小游戏不可改。小游戏的结果变量会通过 `ctx.editor.declareDynamicVars` 自动声明，避免校验器把它们误报为未赋值变量。
- 命令：`minigames.catalog`（打开小游戏管理）、`minigames.reload`（重载清单与本地自定义小游戏）。
- 校验：`editor/collect-issues` 会扫描节点正文与随机正文里的 `#(sgm,…)`，引用了不存在的小游戏时给出 warning。
- 提示词段：`minigames`（order 70）会把当前可用小游戏列表追加到内置 Agent 的系统提示词。
