# PlotEditor 插件 API 文档

PlotEditor 采用 Cordis 风格的插件化架构：内核只负责**插件加载 / 卸载 / 依赖解析 / 服务容器 / 事件总线**；编辑器里的存储、界面、工具注册表、提示词、命令、编辑器 API、MCP 客户端、内置脚本编辑工具、插件管理器本身，全部是注册在内核上的插件。

内置 Agent 也可以读写本编辑器插件：通过 `get_plugin_api` 读取本文档，用 `create_plugin` / `update_plugin` 创建、修改、调试插件，插件注册的新工具会在下一次模型调用时自动出现在 Agent 的工具列表里。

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

保存后插件立即加载：`count_words` 出现在 Agent 工具列表和统一工具注册表 `PlotKernel.getService('tools')` 里；禁用或删除插件时，内核会按注册的逆序自动回滚它注册的所有服务、工具、命令、提示词与面板。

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
- **内置插件禁用列表**：保存在 `localStorage` 的 `plotEditorPluginDisabledBuiltins`（JSON 数组）。
- **插件私有存储**：`ctx.storage` 使用 `localStorage`，键前缀为 `plotEditorPluginData:<插件id>:`。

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

---

## 3. `ctx` 接口

每个插件获得独立的 `ctx`，所有通过 `ctx` 注册的副作用都会自动记录并在卸载 / 重载 / 加载失败时逆序回滚。

| 成员 | 说明 |
| --- | --- |
| `ctx.id` / `ctx.pluginId` | 当前插件 id |
| `ctx.apiVersion` | 插件 API 版本（当前 `1.0.0`） |
| `ctx.kernel` | 插件内核实例（`PlotKernel`） |
| `ctx.config` | 插件记录的 `config` 对象 |
| `ctx.log(...args)` | 带 `[plugin:<id>]` 前缀的日志 |
| `ctx.effect(fn)` | 注册清理函数，卸载时执行；返回立即执行并清理的 dispose 函数 |
| `ctx.provide(name, value, { override? })` | 提供服务；同名服务默认报错，传 `override: true` 可替换并在卸载时恢复旧值 |
| `ctx.has(name)` / `ctx.get(name)` / `ctx.require(name)` | 查询 / 获取服务；`require` 在缺少服务时抛错 |
| `ctx.on(event, handler)` / `ctx.once(...)` | 监听事件，返回取消函数；插件卸载时自动移除 |
| `ctx.emit(event, payload)` / `ctx.emitSync(...)` | 触发事件（异步 / 同步） |
| `ctx.registerTool(def)` | 注册工具（等价 `ctx.tools.register`） |
| `ctx.registerPrompt(def)` | 注册系统提示词段（等价 `ctx.prompts.register`） |
| `ctx.registerCommand(def)` | 注册命令（等价 `ctx.commands.register`） |
| `ctx.registerPanel(def)` | 注册面板（等价 `ctx.ui.registerPanel`） |
| `ctx.tools` | 工具注册表服务（自动记录本插件注册的工具） |
| `ctx.prompts` | 提示词注册表服务 |
| `ctx.commands` | 命令注册表服务 |
| `ctx.ui` | 界面服务（`registerPanel` 自动记录） |
| `ctx.editor` | 编辑器服务 |
| `ctx.mcp` | MCP 客户端服务 |
| `ctx.agent` | 内置 Agent 服务 |
| `ctx.plugins` | 插件管理器服务（可读写插件清单、调用命令） |
| `ctx.play` | 网页游玩运行时服务（需要 `core:play` 依赖） |
| `ctx.minigames` | 小游戏服务（需要 `builtin:minigames` 依赖） |
| `ctx.items` | 道具服务（需要 `builtin:items` 依赖） |
| `ctx.music` | 音乐服务（需要 `builtin:music` 依赖） |
| `ctx.achievements` | 成就服务（需要 `builtin:achievements` 依赖） |
| `ctx.storage` | 已绑定当前插件 id 的存储作用域 |

> 通过 `ctx.registerTool` / `ctx.registerPrompt` / `ctx.registerCommand` / `ctx.registerPanel` 注册时，内核会自动把 `source` 设为插件 id，并记入插件统计（服务 / 工具 / 命令 / 提示词 / 面板）。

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

| 方法 | 说明 |
| --- | --- |
| `toast(message, kind)` | 右下角通知，`kind` 可为 `ok` / `err` / 空 |
| `status(text)` | 设置底部状态栏文字 |
| `modal({ title, body, buttons, wide, onClose })` | 打开模态框；`body` 可以是 DOM 节点或字符串，`buttons` 是按钮 DOM 数组 |
| `confirm(title, message, okLabel, danger)` | 确认框，返回 `Promise<boolean>` |
| `registerPanel({ id, title, description, render })` | 注册插件面板，`render` 可返回 DOM 节点；返回取消函数 |
| `listPanels()` | 列出全部面板 |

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

- **只读**：`isReady()`、`getScriptInfo()`、`getData()`、`getNodes()`、`getNode(id)`、`getItems()`、`getMusic()`、`getAchievements()`、`getVariableMeta()`、`getIssues()`、`getSelection()`、`getScripts()`、`getValidation()`、`validate()`
- **节点**：`createNode(args)`、`updateNode(args)`、`deleteNode(id)`、`renameNode(id, newId)`、`setStartNode(id)`
- **变量 / 道具 / 成就 / 曲目**：`updateVariable(name, patch)`、`createItem/updateItem/deleteItem`、`createAchievement/updateAchievement/deleteAchievement`、`createMusicTrack/updateMusicTrack/deleteMusicTrack`
- **界面与脚本**：`selectNode(id)`、`fitView()`、`save()`、`reload()`、`listScripts()`、`createScript(opts)`、`openScript(id)`
- **工具函数 `ctx.editor.utils`**：`conditionSyntaxError(expr)`、`splitPassageToLines(text, mode, maxLen)`、`linesToPairs(lines, tokenize)`、`combinedRawText(textArray)`、`uniqueNodeId(base)`

节点 / 道具等写操作与内置 Agent 工具共用同一套实现（会记录撤销历史并触发校验）。编辑器尚未加载完成时调用会抛 `编辑器尚未初始化`。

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
| `save(record)` | 校验语法、保存并立即加载；返回 `{ ok, plugin, error }`，加载失败不抛异常 |
| `remove(id)` | 删除用户插件并回滚 |
| `setEnabled(id, enabled)` | 启用 / 禁用插件；返回 `{ ok, plugin, error }` |
| `reload(id, patch?)` / `reloadAll()` | 重载指定插件 / 全部可重载插件 |
| `readApiDoc()` | 读取本文档（失败时返回内嵌摘要） |

### 4.10 `play`（核心插件 `core:play`）

`ctx.play` 暴露网页游玩运行时状态与指令扩展点，供插件接入小游戏等交互。

| 方法 | 说明 |
| --- | --- |
| `isOpen()` / `isFinished()` | 当前是否有进行中的游玩 / 是否已结束 |
| `getInfo()` | `{ open, finished, nodeId, steps, visited, pendingDirective, vars, items, achievements, music, scriptMeta }` |
| `getScript()` / `getMeta()` / `getContext()` / `getCurrent()` / `getCurrentNodeId()` / `getSteps()` | 读取当前游玩脚本、上下文与节点 |
| `getVars()` / `getVar(key)` / `setVar(key, value)` / `mergeVars(vars)` | 读写剧情变量 |
| `grantItem(id, count)` / `unlockAchievement(id)` / `setMusic(id)` | 发放道具、解锁成就、切换音乐 |
| `addNote(kind, message)` / `notify(message, kind)` | 写入游玩事件日志 / 弹出通知 |
| `render(opts)` | 重新渲染游玩界面 |
| `registerDirectiveHandler(name, handler)` | 注册指令处理器，返回注销函数；`name` 如 `'sgm'` |
| `unregisterDirectiveHandler(name, handler)` / `listDirectiveHandlers()` / `hasDirectiveHandler(name)` | 注销 / 查询指令处理器 |

指令处理器签名为 `async (event, api) => result`：

- `event`：`{ type, directive, raw, args }`，例如 `#(sgm,my-game,0)` → `{ directive: 'sgm', raw: '#(sgm,my-game,0)', args: ['my-game', '0'] }`。
- `api`：`play`、`step`、`nodeId`、`getVars()`、`getVar()`、`setVar()`、`mergeVars()`、`grantItem()`、`unlockAchievement()`、`setMusic()`、`addNote()`、`notify()`、`render()`、`isCancelled()`。
- 返回 `{ handled: true, variables?, items?, achievements?, music?, note?, message? }`；指令按在正文中的位置执行，`event.lineIndex` 表示它前面已经排好的正文行数，运行时会先把该行正文逐词输出完再调用处理器（例如 `#(sgm,…)` 会在前文输出完成后才弹出小游戏），并等待 `Promise` 完成后再计算当前节点的选项并继续。
- 处理器返回前应把 `event.handled = true`（或返回 `handled: true`），否则未处理的指令仍会走原来的 warning 提示。
- 插件卸载时必须在 `ctx.effect(() => unregister())` 里注销处理器。

### 4.11 `items` / `music` / `achievements`（可禁用功能插件）

这三个服务分别由 `builtin:items`、`builtin:music`、`builtin:achievements` 提供，只在对应插件启用时存在；禁用后 `ctx.items` / `ctx.music` / `ctx.achievements` 为 `undefined`，相关页签、校验、Agent 工具与游玩指令一并停用。

| 服务 | 方法 | 说明 |
| --- | --- | --- |
| `items` | `list()` / `get(id)` / `exists(id)` / `grant(playCtx, id)` | 读取道具定义、查询存在性、在游玩上下文中发放道具 |
| `music` | `list()` / `get(id)` / `defaultTrack()` | 读取曲目列表、查询曲目、读取开局默认曲目编号 |
| `achievements` | `list()` / `get(id)` / `exists(id)` | 读取成就定义与查询存在性 |

这三个插件同时接管了 `get` / `msc` / `ach` 三个游玩指令处理器：通过 `ctx.play.registerDirectiveHandler` 注册，在 `ctx.effect` 里注销；禁用后游玩运行时会跳过对应指令并在事件日志里记录 warning。

---

## 5. 事件

| 事件 | 触发时机 | 载荷 |
| --- | --- | --- |
| `plugin/registered` | 用户插件登记 | `{ id }` |
| `plugin/loaded` | 插件加载成功 | `{ id }` |
| `plugin/unloaded` | 插件卸载 / 禁用 / 重载前 | `{ id, disabled? }` |
| `plugin/error` | 插件加载失败 | `{ id, error }` |
| `plugin/removed` | 插件记录被删除 | `{ id }` |
| `service/provided` | 服务被提供 | `{ name, owner, value }` |
| `service/removed` | 服务被移除 / 恢复 | `{ name, owner }` |
| `tools/registered` | 工具注册 | `{ name, tool }` |
| `tools/unregistered` | 工具注销 | `{ name, tool }` |
| `tools/pre-execute` | 工具执行前（可设 `blocked` / `blockedReason`） | `{ name, tool, args, signal }` |
| `tools/post-execute` | 工具执行后 | `{ name, tool, args, ok, result?, error? }` |
| `prompts/changed` | 提示词段增删 | `{}` |
| `commands/changed` | 命令增删 | `{}` |
| `ui/panels-changed` | 面板增删 | `{}` |
| `mcp/updated` | MCP 工具列表变化 | `{}` |
| `editor/collect-issues` | 编辑器校验中，插件可追加自定义问题 | `{ issues, push(severity, nodeId, section, message, extra?) }` |
| `editor/validated` | 编辑器校验完成 | `{ issues }` |
| `play/started` | 网页游玩开始 | `{ play }` |
| `play/closed` | 网页游玩关闭 / 重开 | `{ reason, play }` |

`editor/collect-issues` 示例（自定义校验规则）：

```js
ctx.on('editor/collect-issues', ({ push }) => {
  for (const [id, node] of Object.entries(ctx.editor.getNodes())) {
	const text = ctx.editor.utils.combinedRawText(node.text || []);
	if (text.length > 800) {
	  push('warning', id, 'text', '正文超过 800 字，建议拆成多段或分页。');
	}
  }
});
```

---

## 6. 权限与安全约定

- 插件代码运行在编辑器页面内，拥有与页面相同的权限；`permissions` 是**声明性**字段，用于说明用途与审查，当前不强制隔离。
- 不要读写 Agent 配置 / API Key / 其他敏感 localStorage 键（`plotEditorAgentConfig` 等）。
- 不要发起外部网络请求，除非用户明确要求并允许。
- 不要执行删除脚本、清空数据等破坏性操作，除非用户明确要求。
- 写操作优先走 `ctx.editor.*`，这样会记录撤销历史并触发校验。
- 插件加载失败会自动回滚；修改插件代码后检查返回的 `status` / `error`。
- 内置 Agent 写插件时同样受用户限制（Agent 设置里的「用户限制」）约束。

---

## 7. 内置插件一览

| id | 名称 | 作用 |
| --- | --- | --- |
| `core:storage` | 插件存储 | 按插件 id 隔离的 localStorage 作用域 |
| `core:ui` | 界面与面板 | toast / 状态栏 / 模态框 / 确认框 / 插件面板 |
| `core:tools` | 工具注册表 | 统一工具注册、调用、前 / 后置事件 |
| `core:prompts` | 提示词片段 | 按 order 拼接系统提示词 |
| `core:commands` | 命令注册表 | 具名命令注册与执行 |
| `core:editor` | 编辑器服务 | 脚本、节点、道具、音乐、成就、变量、校验、保存、脚本管理 |
| `core:mcp` | MCP 客户端 | 把 MCP 工具同步进工具注册表并追加 MCP 提示词 |
| `core:agent` | Agent 服务 | 内置 AI 助手的配置 / 状态 / 通知 / 设置入口 |
| `core:play` | 游玩运行时服务 | 暴露游玩状态、变量、道具、成就与指令扩展点 `ctx.play` |
| `builtin:items` | 道具（可禁用） | 道具页、道具校验、Agent 工具与 `#(get,id)` / `get` 效果 / `has_item` 条件 |
| `builtin:music` | 音乐（可禁用） | 音乐页、曲目校验、Agent 工具与 `#(msc,编号)` / 默认曲目 |
| `builtin:achievements` | 成就（可禁用） | 成就页、成就校验、Agent 工具与 `#(ach,id)` / 自动解锁 |
| `builtin:minigames` | HTML 小游戏（可禁用） | `#(sgm,<id>,<参数…>)` 进入玩家自定义的 HTML 小游戏页面并写回结果变量 |
| `builtin:editor-tools` | 脚本编辑工具 | 8 个基础脚本 / 节点 / 变量编辑工具与基础系统提示词 `base` |
| `builtin:plugin-manager` | 插件管理器 | 用户插件存储、启用 / 禁用、热重载与插件管理界面 |
| `builtin:plugin-tools` | 插件自写工具 | 给 Agent 的 8 个插件管理工具与 `plugins` 提示词段 |

内置插件通过 `PlotKernel.registerBuiltin({ id, name, description, version, protected, apply })` 注册；`protected: true` 的核心插件不能禁用 / 重载 / 删除，`protected: false` 的内置功能插件（道具 / 音乐 / 成就 / 小游戏）可以在插件管理里单独启用 / 禁用，禁用时内核会按注册逆序回滚其服务、工具、指令处理器与界面开关。

---

## 8. 内置 Agent 自写插件

内置 Agent 额外拥有以下工具（位于 `builtin:plugin-tools`）：

| 工具 | 说明 |
| --- | --- |
| `list_plugins` | 列出全部插件及状态、统计；`include_builtin: false` 只看用户插件 |
| `get_plugin` | 读取插件完整记录（含 `code`、`config`、`error`） |
| `get_plugin_api` | 读取本 API 文档 |
| `create_plugin` | 创建并立即加载用户插件（语法预检 + 执行） |
| `update_plugin` | 更新插件字段 / 代码并立即重载；失败返回错误供继续修复 |
| `delete_plugin` | 删除用户插件并回滚 |
| `enable_plugin` | 启用 / 禁用插件 |
| `reload_plugins` | 重载指定插件或全部可重载插件 |

Agent 工作流建议：

1. `get_plugin_api` 读接口文档；
2. `list_plugins` 看已有插件与工具名，避免重名；
3. `create_plugin` / `update_plugin` 提交代码；
4. 若返回 `status: error`，按 `error` 修正后再次 `update_plugin`；
5. 插件加载成功后，其工具立即出现在 Agent 工具列表，可直接调用验证。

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

---

## 10. 调试与常见问题

- **工具名重复**：`工具名重复：xxx（已由 ... 注册）`。先 `list_plugins` 或用 `ctx.tools.has(name)` 检查。
- **工具名不合法**：只能包含字母、数字、下划线，不能以数字开头，1–64 位。
- **提示词段 / 命令 / 面板 id 重复**：id 在整个注册表内唯一；卸载插件会自动清理。
- **编辑器尚未初始化**：插件在编辑器 `loadPlot()` 之前加载时调用 `ctx.editor.getNodes()` 会抛错；请用 `ctx.editor.isReady()` 判断，或监听事件后延迟调用。
- **语法错误**：`manager.save()` 保存前会用 `evaluatePluginSource` 做语法预检并抛出 `插件代码语法错误：…`。
- **加载失败**：`create_plugin` / `update_plugin` 返回错误，插件记录仍保留（`status: error`），修正代码后再次 `update_plugin` 即可。
- **修改不生效**：Agent 的工具列表在插件增删 / 重载后由内核自动刷新（`kernel.toolEpoch` + `agentToolsTokensCache` 清空）；如界面未刷新可调用 `ctx.agent.refreshTools()`。
- **插件存储数据**：禁用插件不会删除 `ctx.storage` 数据；删除插件也不会自动清除，可在删除前用 `ctx.storage.clear()` 或手动清理 `localStorage`。
- **API 文档 404**：在线版路径为 `<站点>/static/plugin-api.md`；本地版 `server.py` 已为 `.md` 配置 `text/markdown`。

---

## 11. 版本

- 插件 API 版本：`1.0.0`
- 内核：`static/plugin_core.js`（`window.PlotKernel` / `PlotKernelRuntime`）
- 内置插件与插件管理：`static/plugin_builtin.js`（`window.PlotPluginUI` / `window.PlotEditorPlugins`）
- 功能插件：`static/plugin_features.js`（`builtin:items` / `builtin:music` / `builtin:achievements`，`window.PlotFeaturePlugins`）；通过 `window.PlotEditorFeatures` 控制编辑器页签与校验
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
- 网页游玩进入该节点时会先逐词输出正文，遇到 `#(sgm,…)` 且前文输出完成后再弹出独立的 HTML 小游戏页面（iframe 覆盖层）；小游戏结束或退出后自动写回变量，继续当前节点后续正文与选项 / 结局 / 自动出口。
- 顶栏「小游戏」打开小游戏管理：新建 / 编辑 / 删除自定义小游戏、试玩、复制指令或插入到选中节点；自定义游戏保存在浏览器本地。
- 插件禁用时顶栏「小游戏」按钮、指令类型里的 `#(sgm,…)` 与相关校验一并隐藏，游玩时已写的 `#(sgm,…)` 会跳过并记录提示；重新启用后恢复。

### 12.2 新建小游戏

在「小游戏」管理里点「新建小游戏」，填写：

- `id`：小游戏 id，只能包含字母、数字、点、下划线和连字符（1–64 位）。
- `HTML 页面代码`：完整 HTML 页面，保存在浏览器本地，运行时通过 iframe `srcdoc` 加载；页面读取 `window.__PLOT_MINIGAME_PARAMS__`（`URLSearchParams`）或改写后的 `location.search` 获取 `embedded`、`game`、`session`、`theme`、`preview`、`args`、`arg0`…。
- `页面地址`（可选）：填写后改用该 URL 加载（忽略 HTML 代码），适合放在 `static/games/` 或同源的独立页面。
- `别名` / `标签` / `宽度` / `高度` / `说明`：用于列表展示与 `#(sgm,别名)` 查找。
- `参数`（可选）：逗号分隔的参数名列表。声明后，剧情正文里编辑 `#(sgm,…)` 时才会显示对应的参数输入框；未声明且指令本身没有参数时不显示参数控件。
- 结果变量设置：`winVar`（默认 `is_game_{key}_win`）、`scoreVar`（默认 `minigame_{key}_score`）、`argWinVar`（可选）与 `variables`（JSON 对象，结果字段路径 → 剧情变量名映射）。在编辑器里填写 id 后，这些字段里的 `{key}` 会自动填成该 id 的安全变量名（如 `my-game` → `my_game`）；留空使用默认值。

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

- 清单里的 `winVar` / `scoreVar` / `variables` 仍支持模板占位符 `{key}`（指令第一个参数）、`{id}`（游戏 id）、`{arg0}` 等；通过编辑器保存的自定义小游戏会直接把 `{key}` 填成当前 id 的变量名。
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

`ctx.minigames` 提供 `list()`、`get(key)`、`resolve(key)`、`openPreview(key, params)`、`openManager()`、`listCustom()`、`saveCustom(def)`、`deleteCustom(id)`、`register(def)`、`reload(force)`、`resultVariables(key, params, result)`。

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

插件注册的处理器优先于 `builtin:minigames` 的默认 `sgm` 处理；请只在自己要接管的指令名上注册。

### 12.7 工具与校验

- 工具：`list_minigames`、`insert_minigame_directive`、`reload_minigames`。
- 命令：`minigames.catalog`（打开小游戏管理）、`minigames.reload`（重载清单与本地自定义小游戏）。
- 校验：`editor/collect-issues` 会扫描节点正文与随机正文里的 `#(sgm,…)`，引用了不存在的小游戏时给出 warning。
- 提示词段：`minigames`（order 70）会把当前可用小游戏列表追加到内置 Agent 的系统提示词。
