# PlotEditor · 可视化剧情编辑器

**PlotEditor 是一个开源的浏览器剧情编辑器**：面向视觉小说、文字冒险与互动叙事创作，用拖线剧情树和表单写分支剧情、中文分词 / 拼音、条件 / 变量 / 效果、道具 / 音乐 / 成就与自定义 HTML 小游戏；实时校验、直接在网页里试玩，导出结构化的 `plot.json` 脚本文件夹，还能一键发布为可离线游玩、可直接部署的独立网页。不需要安装游戏引擎，也不需要手写 JSON。

**在线体验：** <https://luofu231.github.io/PlotEditor/>（无需安装，数据保存在浏览器本地）　**本地运行：** `python server.py` 或双击 `启动剧情编辑器.bat`　**插件 API：** [static/plugin-api.md](static/plugin-api.md)　**MCP：** [让外部 Agent 连接编辑器](#让外部-agent-通过-mcp-连接编辑器ploteditor-作为-mcp-服务器)

## 适合谁

| 你是 | 用它做什么 |
| --- | --- |
| 视觉小说 / 文字冒险 / 互动叙事作者 | 不写 JSON，直接搭剧情树、写正文、配拼音与选项条件，边写边试玩。 |
| 独立游戏开发者 / Mod 作者 | 编辑并导出标准脚本文件夹（`plot.json`、`items.json`、`music.json`、`achievements.json`），接入自己的游戏或叙事运行时。 |
| 想把作品直接发给读者的人 | 点「发布」生成独立单文件网页或发布文件夹，读者双击 `index.html` 就能离线游玩，也可以直接上传到任意静态托管。 |
| 想用 AI 从零写剧本的人 | 内置 Agent 可对话创建 / 修改整份脚本、自动校验并修复；也可让外部 Agent 通过 MCP 驱动编辑器。 |
| 插件 / 工具开发者 | 「一切皆插件」内核 + 完整 API 文档，可扩展指令、游玩处理器、Agent 工具、命令、停靠标签页、工具栏与编辑器 UI。 |

## 核心能力

- **分支剧情可视化编辑**：剧情树拖线改出口、拖到空白新建节点，检查器编辑正文 / 选项 / 条件 / 效果 / 随机正文 / 参数；支持多脚本标签页、撤回 / 回退、节点查找、自动布局与小地图。
- **中文分词与拼音（内置插件，默认关闭）**：关闭时正文使用纯文本编辑（每行一段），预览与游玩使用逐字打字机输出；启用内置插件「拼音与分词」（`builtin:pinyin`）后，正文按词分块并自动生成拼音，支持单句 / 整段视图、逐块修改拼音，预览与游玩按「先逐字敲出拼音，再显示对应分词」输出。本地与在线版使用同一套 jieba + pypinyin 实现。
- **完整的剧情资源**：道具（物品 / 文档 / 卡牌盒 / 消耗品）、音乐曲库、成就与解锁条件；支持 `#(get,…)`、`#(msc,…)`、`#(ach,…)` 等剧情指令。
- **直接在网页里游玩**：逐字 / 逐句打字输出（`#(stc,…)`、`#(sts,…)`），条件选项、随机正文、变量 / 道具 / 成就 / 音乐全部真实生效，可导出游玩记录 JSON。
- **自定义 HTML 小游戏**：在正文写 `#(sgm,<游戏id>,<参数…>)`，游玩到该处时弹出独立 HTML 游戏页面，结果自动写回剧情变量；项目本身不内置任何小游戏。
- **一切皆插件**：内核只负责加载 / 卸载 / 依赖 / 服务容器 / 事件总线；道具、音乐、成就、小游戏与拼音输出都是可单独启停的内置插件，Agent 也能自己写插件。用户插件拥有与内置插件同等的 UI 权限，可以新增停靠标签页、工具栏按钮，并修改编辑器界面（UI 插件）。
- **内置 AI 助手**：支持 OpenAI 兼容 / Responses / Anthropic 协议，流式回复、思考过程、工具调用、上下文管理、撤销与自动校验修复；可按脚本保存对话。
- **双向 MCP**：内置 Agent 可连接外部 MCP 服务器；PlotEditor 本身也能作为 MCP 服务器，让 Claude Desktop、Cursor、VS Code Copilot 等外部 Agent 通过 22 个工具从零构建脚本。
- **实时校验**：悬空 `to_id`、缺失节点、重复 id、空正文、未定义变量、未配对正文 / 拼音、未知指令等问题实时提示，支持跳转定位。
- **一键发布**：顶栏「发布」把当前脚本打包成可独立运行的网页作品，可先在新标签页预览，再下载单文件 HTML、下载 ZIP 或直接写入所选文件夹；剧情、道具、音乐、成就与内嵌小游戏全部打包进发布版，不依赖编辑器、服务器或网络。
- **两种运行方式**：GitHub Pages 在线静态版（浏览器本地存储）或本地 Python 后端（磁盘脚本目录、自动备份、内置 MCP HTTP 端点）。

![从零到发布：新建示例脚本、查看节点、一键发布并预览游玩](docs/demos/from-zero-to-publish.gif)

<details>
<summary><strong>导出的 <code>plot.json</code> 长什么样？</strong>（节选自内置示例的 <code>bell</code> 节点）</summary>

```json
    "bell": {
      "text": [
        "#(stl,l) 远处'的'钟楼'亮'起'一盏灯'。",
        "yuanchu'de'zhonglou'liang'qi'yizhandeng'。"
      ],
      "random_texts": [
        {
          "condition": "bell_ring == false",
          "text": [
            "钟声'在'空荡'的'街道'上'回荡'，'一下'，'又'一下'。",
            "zhongsheng'zai'kongdang'de'jiedao'shang'huidang'，'yixia'，'you'yixia'。",
            "你'循'着'声音'抬起'头'。",
            "ni'xun'zhe'shengyin'taiqi'tou'。"
          ]
        },
        {
          "condition": "bell_ring == true",
          "text": [
            "钟声'仍'未'停歇'，'这'一次'你'听'清'了'它'的'方向'。",
            "zhongsheng'reng'wei'tingxie'，'zhe'yici'ni'ting'qing'le'ta'de'fangxiang'。"
          ]
        }
      ],
      "choices": [
        {
          "text": "继续向前。",
          "to_id": "platform"
        },
        {
          "text": "回头看一眼。",
          "to_id": "start"
        }
      ],
      "effects": [
        {
          "op": "set",
          "key": "bell_ring",
          "value": true
        },
        {
          "op": "add",
          "key": "times",
          "value": 1
        }
      ]
    },
```

完整导出是一个脚本文件夹：`plot.json`、`items.json`、`music.json`、`achievements.json`（UTF-8 BOM + CRLF + 2 空格缩进）。

</details>

## 快速导航

[从零到发布](#从零到发布) · [发布作品](#发布作品) · [AI 助手](#ai-助手agent) · [MCP 接入](#让外部-agent-通过-mcp-连接编辑器ploteditor-作为-mcp-服务器) · [插件系统](#插件系统) · [启动](#启动) · [在线版](#github-pages-静态模式在线版) · [界面与功能](#界面与功能) · [格式与指令](#正文与拼音格式) · [条件与效果](#条件与效果) · [文件说明](#文件说明)

## 从零到发布

1. **打开编辑器**：访问在线体验，或在本地运行 `python server.py`（Windows 可双击 `启动剧情编辑器.bat`）。
2. **新建脚本**：点顶栏「新建脚本」，输入名称；想先看效果就勾选「载入示例脚本」，否则从空白开始。已有脚本文件夹可点「打开脚本」→「从脚本文件夹导入为新脚本」。
3. **搭剧情树**：在「剧情树」页双击空白新增节点，或从选项右侧圆点拖到另一张卡片改连线、拖到空白处新建并连接；也可以右键 →「整理」自动布局。
4. **写内容**：选中节点后在右侧检查器编辑正文 / 选项 / 条件 / 效果。正文输入 `#` 会打开函数选择窗口，变量占位也是其中一个函数 `#(par,变量名)`（其他如 `#(msc,1)`、`#(get,key)`、`#(ach,first_ending)`）；点击变量占位令牌可用搜索框换变量，也可在检查器编辑隐藏底栏、随机正文等全部字段。
5. **配资源**：在「道具」「音乐」「成就」页维护对应 JSON（也可从同名单文件导入）；「变量」页汇总所有实际用到的变量及读写位置。
6. **检查问题**：切到「问题」页查看实时校验结果，点击「跳转 ↗」或按 `F8` 定位到出错字段，直到没有错误 / 警告。
7. **保存**：本地模式点「保存」写入 `data/scripts/<id>/`（自动备份到 `backups/`）；在线静态模式点「保存」写入浏览器 `localStorage`。
8. **导出脚本**：点顶栏「导出」→「选择文件夹导出」，把 `plot.json`、`items.json`、`music.json`、`achievements.json` 一起写入所选文件夹（浏览器不支持时用「下载 ZIP」）。
9. **直接游玩并导出游玩数据**：点顶栏「▶ 游玩」直接运行当前脚本（从起点节点开始，按条件 / 效果 / 随机正文 / 选项推进）；正文默认按逐字、逐句打字输出（遵守 `#(stc,…)` 每字毫秒与 `#(sts,…)` 句末停顿，默认 31 / 186 ms）；启用内置「拼音与分词」插件后改为先逐字敲出拼音，再显示对应分词。输出完成后才显示选项，按空格 / 回车可跳过当前打字；启用小游戏插件时，遇到 `#(sgm,…)` 会在前文输出完成后进入小游戏页面。右侧实时显示变量、道具、成就、音乐与访问路径。走到结局或随时点「导出游玩数据」即可下载本次游玩记录 JSON。
10. **发布作品**：点顶栏「发布」，填写作品标题、作者与简介后，可以「预览」、下载单文件 HTML、下载 ZIP 或「选择文件夹导出」完整发布包，详见下一节。

## 发布作品

顶栏右上角的「发布」按钮把当前脚本变成一个**不依赖 PlotEditor 的独立作品**，有两种用法：

- **下载 HTML**：生成单个 `.html` 文件，剧情、道具、音乐（含音频文件）、成就、小游戏页面和播放器样式 / 脚本全部内嵌。把它发给别人，双击用浏览器打开即可离线游玩（`file://` 也能跑），也可以直接上传到任意静态网站托管。
- **下载 ZIP / 选择文件夹导出**：生成一个发布文件夹，包含：

  | 文件 | 说明 |
  | --- | --- |
  | `index.html` | 独立可玩的发布版页面（同「下载 HTML」，含内嵌的音乐音频） |
  | `plot.json`、`items.json`、`music.json`、`achievements.json` | 当前脚本的源数据（UTF-8 BOM + CRLF + 2 空格缩进） |
  | `release.json` | 发布信息：标题 / 作者 / 简介、启用功能、内容统计与小游戏清单 |
  | `README.txt` | 给读者的游玩说明与文件夹内容清单 |

发布版打开后先显示封面（标题、作者、简介与「开始游戏」），随后进入**只面向玩家的纯净游玩页**：没有右侧变量 / 道具 / 成就 / 音乐 / 路径调试面板，也不显示步数、节点 id 或「导出游玩数据」等编辑器信息；保留逐字 / 逐句打字输出、条件选项、随机正文、道具 / 成就提示、背景音乐与自定义小游戏，顶栏只留「重新开始」和「返回封面」。发布时会固定当前的功能插件开关（例如禁用道具插件后，发布版不会出现道具与 `#(get,…)` 处理；启用「拼音与分词」插件后，发布版使用先拼音后分词的输出方式）。

音乐在网页试玩和发布版中都会真正播放：`music.json` 的 `file` 支持相对路径（本地版从项目目录 / 当前脚本目录读取，在线版从站点静态目录读取）以及 `http(s)://` 或 `data:audio/...` 音频地址；`#(msc,编号)` 立即切歌、`#(msc,0)` 停止，开局按 `default_track` 自动播放。发布时会尝试把每首曲目的音频文件内嵌进 `index.html`（data URL），因此单文件 HTML 离线也能听到音乐；如果某首曲目的音频文件找不到，发布时会提示警告，且发布版中该曲目不会播放。

发布前会自动校验：存在错误时禁止发布，只有警告时仍可发布。小游戏会尽量内嵌到发布页面里；如果小游戏是跨域外链且无法在发布时抓取，则会保留 URL（发布后需联网访问该地址，从本地 `file://` 打开可能无法加载）。

> 在线静态版（GitHub Pages）和本地 Python 后端都支持发布；本地版会把发布文件写入你选择的文件夹。

## AI 助手（Agent）

右侧「AI 助手」标签页支持用自然语言从零编写和修改整份脚本，修改过程实时可见：

- **全权管理编辑器**：内置编辑工具共 21 个（12 个基础编辑工具 + 9 个随道具 / 音乐 / 成就功能插件启停的资源工具），覆盖脚本新建 / 切换 / 重命名、节点、正文、选项、变量、道具、音乐与成就；另有 9 个插件管理工具与 8 个随小游戏插件启停的小游戏工具。Agent 可以直接编写 / 修改 / 删除自定义 HTML 小游戏。正文自动按分段规则切句并生成分词与拼音，每一步立即反映在剧情树、检查器与问题页，修改后自动校验并把错误反馈给 Agent 继续修复，所有修改可 `Ctrl+Z` 撤回。
- **插件化架构，Agent 也能写插件**：内核只负责插件加载 / 卸载 / 依赖 / 服务容器 / 事件总线，其余能力全部由内置插件提供；Agent 额外拥有 9 个插件管理工具，可以读取插件 API 文档、创建 / 更新 / 调试 / 删除 / 启用 / 重载用户插件，新插件注册的工具会立即出现在 Agent 工具列表里，详见下文「插件系统」。Agent 发出的敏感请求（启用 / 删除用户插件）会以请求卡片出现在对话中，等待你点击「同意」或「拒绝」；请求挂起期间仍可点「停止」取消。
- **遵循用户限制**：设置里填写「用户限制 / 自定义规则」，会以最高优先级追加到系统提示词，Agent 在管理编辑器时必须遵守。
- **多协议与流式输出**：支持 OpenAI 兼容 Chat Completions、OpenAI Responses API 与 Anthropic Messages API，内置 DeepSeek / OpenAI / Kimi / 通义千问 / Claude / 本地 Ollama 预设；回复支持 Markdown 渲染与逐行淡入。
- **思考过程展示**：实时显示思考内容、工具调用卡片与自动校验；思考中自动展开，结束后自动折叠，用户手动展开过的会保持展开，展开后标题吸顶贴齐消息区顶部，折叠后顶部仍停在折叠按键处。
- **上下文与对话管理**：输入框上方以圆环 + 百分比显示上下文占用，上限可在设置中调整（2k–256k），超出预算时自动裁剪最早消息；对话按脚本分别保存在浏览器 `localStorage`，切换脚本或刷新页面后自动恢复；输入框随内容自动增高。
- **支持 MCP 扩展（双向）**：内置 Agent 可连接多个外部 MCP 服务器（Streamable HTTP，并自动回退兼容旧版 HTTP+SSE），支持自定义请求头；连接后自动发现 `tools/list` 并把远端工具并入 Agent 工具列表（名称形如 `mcp__服务器__工具`），调用 `tools/call` 的结果与错误会显示在工具卡片中。反过来，PlotEditor 自身也可作为 MCP 服务器（`mcp_server.py` 或 `server.py` 的 `/mcp` 端点），让 Claude Desktop / Cursor / VS Code Copilot 等外部 Agent 调用 22 个编辑工具从零构建脚本，详见下文。
- **使用方式**：打开任意脚本（或直接让 Agent 自动新建「AI 剧本 N」）→ 点「AI 助手」→「设置」填写协议、Base URL、API Key 与模型（需要时在下方添加 MCP 服务器）→ 在输入框描述需求，例如「写一个从雨夜车站开始的短篇故事，两个选项、两个结局」。

### 接入 MCP 服务器

Agent 支持通过 MCP（Model Context Protocol）连接外部工具服务器，由浏览器直接与远程 MCP 服务器通信：

1. 点「AI 助手」面板顶部「设置」→ 滚到「MCP 服务器」→ 点「＋ 添加 MCP 服务器」。
2. 填写服务器信息：
   - **名称**：例如 `filesystem`，会成为工具名前缀 `mcp__filesystem__…`。
   - **地址**：MCP 服务器的 HTTP 端点，例如 `https://example.com/mcp` 或本机 `http://127.0.0.1:8000/mcp`。
   - **请求头**（可选）：JSON 对象，例如 `{"Authorization":"Bearer <token>"}`，会附加到每个 MCP 请求上。
3. 点「测试」确认连接成功并看到服务器提供的工具列表，再点「保存」。保存后 Agent 会自动连接并拉取工具，状态栏显示 `模型 · MCP N 个服务器 / M 个工具`。

支持两种传输方式，自动选择：

- **Streamable HTTP**（推荐）：向填写的地址 `POST` JSON-RPC，响应可以是 `application/json` 或 `text/event-stream`；自动携带 `Mcp-Session-Id` 与 `MCP-Protocol-Version` 请求头，关闭连接时发送 `DELETE`。
- **旧版 HTTP+SSE**：Streamable HTTP 连接失败时自动回退——先 `GET` 地址获取 `endpoint` 事件，再 `POST` 到该 endpoint，响应通过 SSE 的 `message` 事件返回。

连接流程为 `initialize` → `notifications/initialized` → `tools/list`（自动处理分页，最多 200 个工具）；模型调用时执行 `tools/call`，返回的文本、图片、音频、资源与 `structuredContent` 会显示在工具卡片里，`isError` 视为失败反馈给模型。发现到的工具名格式为 `mcp__<服务器名>__<工具名>`（非字母数字字符替换为 `_`，重名自动加 `_2` 后缀），并自动计入系统提示词与上下文 token 估算。

注意事项：

- 编辑器（包括 GitHub Pages 在线版）从**浏览器直接连接** MCP 服务器，服务器必须允许跨域（CORS）：允许 `POST` / `GET` / `DELETE` / `OPTIONS`，允许 `Content-Type`、`Authorization`、`Mcp-Session-Id`、`MCP-Protocol-Version` 请求头，并暴露 `Mcp-Session-Id` 响应头。
- MCP 常见的 `stdio`（本地子进程）方式浏览器无法直接启动，需要先用代理转成 HTTP，例如用 [supergateway](https://github.com/supercorp-ai/supergateway)：
  ```powershell
  npx -y supergateway --stdio "npx -y @modelcontextprotocol/server-filesystem C:\path\to\dir" --port 8000
  ```
  然后把代理输出的地址（通常是 `http://127.0.0.1:8000/mcp`）填进「地址」。
- 某个 MCP 服务器连接失败不会阻塞普通对话：失败原因会显示在设置行内，下一次发送消息时会自动重试，且错误提示不会重复刷屏。

### 让外部 Agent 通过 MCP 连接编辑器（PlotEditor 作为 MCP 服务器）

除了内置 Agent 连接外部 MCP 服务器，PlotEditor 本身也提供一个 **MCP 服务器**：Claude Desktop、Cursor、VS Code Copilot、Codex 等任何支持 MCP 的外部客户端都可以直接调用编辑器的 22 个工具，从零创建脚本、写节点、建道具 / 成就 / 曲目并校验，全程不需要打开内置 Agent（也不需要配置模型 API Key）。

**方式一：stdio（推荐给桌面客户端，由客户端自动拉起子进程）**

```json
{
  "mcpServers": {
    "plot-editor": {
      "command": "python",
      "args": ["C:/path/to/PlotEditor/mcp_server.py"]
    }
  }
}
```

上面的 `args` 只是示例，**路径必须换成你电脑上 `mcp_server.py` 的真实绝对路径**（客户端启动子进程时工作目录不一定是仓库，写相对路径经常找不到文件）：

- Windows 推荐用正斜杠写路径（如 `C:/path/to/PlotEditor/mcp_server.py`），可以避免 JSON 里反斜杠转义写错；macOS / Linux 写 `/path/to/PlotEditor/mcp_server.py`。
- `command` 也不一定是 `python`：Windows 上如果 `python` 不在 PATH 或指向 Microsoft Store 别名，可改成 `"command": "py", "args": ["-3", "C:/path/to/PlotEditor/mcp_server.py"]`，或直接填 `python.exe` 的绝对路径；macOS / Linux 通常写 `python3`。
- 不同客户端的配置字段不一样：Claude Desktop、Cursor 用 `mcpServers`；VS Code Copilot 的 `.vscode/mcp.json` 用 `servers` 且需要 `"type": "stdio"`：

  ```json
  {
    "servers": {
      "plot-editor": {
        "type": "stdio",
        "command": "python",
        "args": ["C:/path/to/PlotEditor/mcp_server.py"]
      }
    }
  }
  ```

- 默认读写仓库的 `data/` 多脚本目录（与 `python server.py` 同一份数据）；数据在别处时在 `args` 里加 `--data-dir C:/path/to/data`，或加 `--plot C:/path/to/plot.json` 进入单文件模式。
- 脚本只依赖 Python 标准库（拼音 / 分词可选依赖 `pypinyin`、`jieba`），不需要 `pip install` 本项目。
- 如果不想在客户端里写本机路径，可以用下面的方式二（HTTP）：客户端只需要填 URL，但需要先启动本地服务。

**方式二：Streamable HTTP（编辑器后端已经启动时可直接连接）**

- 运行 `python server.py` 后，后端会同时暴露 `http://127.0.0.1:<端口>/mcp`（默认 `http://127.0.0.1:8765/mcp`，端口顺延以启动输出为准），客户端填这个地址即可；该端点支持 CORS、`OPTIONS` 与 `DELETE`。
- 也可以单独启动只提供 MCP 的服务（不启动编辑器页面）：`python mcp_server.py --http`（默认 `127.0.0.1:8766`，可用 `--host` / `--port` 调整）。

```json
{
  "mcpServers": {
    "plot-editor": {
      "url": "http://127.0.0.1:8765/mcp"
    }
  }
}
```

VS Code 的 `.vscode/mcp.json` 则写成 `"servers": { "plot-editor": { "type": "http", "url": "http://127.0.0.1:8765/mcp" } }`；端口如果顺延，以 `server.py` 启动时打印的地址为准。

**可用工具（22 个）**

- 脚本：`list_scripts`、`create_script`（`example=false` 建空脚本 / `true` 复制示例）、`open_script`、`rename_script`、`delete_script`。
- 节点：`get_script`、`create_node`、`update_node`、`delete_node`、`rename_node`、`set_start_node`、`update_variable`、`validate_script`。
- 道具 / 成就 / 曲目：`create_item`、`update_item`、`delete_item`、`create_achievement`、`update_achievement`、`delete_achievement`、`create_music_track`、`update_music_track`、`delete_music_track`。

服务器会在 `initialize` 响应的 `instructions` 里附上完整写作规范（节点字段、指令、条件与效果语法、推荐流程），也随工具描述一起提供；外部 Agent 只要先调用 `list_scripts` / `create_script` / `get_script`，再创建节点与资源、最后调用 `validate_script` 自检，就能从零完成一份可玩脚本。正文会像编辑器里一样自动切句、分词并生成拼音，每次写操作都会备份并立即落盘。

注意事项：

- 只有本地 Python 后端能提供 MCP 服务；GitHub Pages 在线静态版没有后端，无法作为 MCP 服务器（但内置 Agent 仍可在浏览器里连接其他 MCP 服务器）。
- 外部 Agent 修改的是磁盘文件，编辑器页面不会自动刷新：不要同时在页面里编辑并保存同一个脚本，编辑完成后刷新页面或重新打开脚本即可看到最新内容。
- 默认只监听 `127.0.0.1` 且没有鉴权；如果把 `--host` 改成 `0.0.0.0`，同一网络里的任何人都能读写甚至删除脚本，请只在可信环境使用。

## 插件系统

PlotEditor 模仿 DeepSeek Harness / Cordis 的插件化思路：**内核只做插件加载 / 卸载 / 依赖 / 服务容器 / 事件总线**，编辑器里的一切能力都由插件提供，并且内置 Agent 也能自己写插件。

### 架构

- **内核**：`static/plugin_core.js`（`window.PlotKernel`）——服务容器（`provide / require / override`）、事件总线（`on / once / emit / emitSync`）、插件生命周期（`registerBuiltin / registerUser / loadPlugin / unloadPlugin / reloadPlugin / setPluginEnabled`）、依赖检查与环检测、自动回滚副作用（服务、工具、命令、提示词、面板、停靠标签页、工具栏按钮、注入样式、DOM 挂载与界面修改、事件监听）。
- **内置插件**：`static/plugin_builtin.js`——`core:storage`、`core:ui`、`core:tools`、`core:prompts`、`core:commands`、`core:editor`、`core:mcp`、`core:agent`、`core:play`、`builtin:editor-tools`、`builtin:plugin-manager`、`builtin:plugin-tools`；`static/plugin_features.js` 提供可禁用的 `builtin:items`（道具）、`builtin:music`（音乐）、`builtin:achievements`（成就）与 `builtin:pinyin`（拼音与分词输出，默认禁用）；`static/plugin_minigames.js` 提供可禁用的 `builtin:minigames`（HTML 小游戏）。核心插件只暴露通用脚本与游玩能力，道具 / 音乐 / 成就的数据读写、Agent 工具与提示词、`get_script` 资源数据与游玩操作都由对应功能插件自己提供。核心插件受保护、不能禁用或删除，其余内置功能插件都可以在插件管理里单独启用 / 禁用。
- **统一工具注册表**：12 个基础编辑工具（含脚本列出 / 新建 / 打开 / 重命名）+ 9 个功能资源工具（道具 / 成就 / 音乐，随对应功能插件启停）+ 9 个插件管理工具 + 8 个小游戏工具（列出 / 读取 / 创建 / 更新 / 删除 / 插入指令 / 重载，随小游戏插件启停）、MCP 远端工具与用户插件注册的工具全部进入 `tools` 服务；内置 Agent 的模型工具列表、工具 token 估算与工具执行都从注册表读取，禁用对应功能插件后其工具会一并移除。
- **插件管理**：顶栏拼图图标按钮打开「插件管理」：查看内置 / 用户插件、启用 / 禁用、重载、编辑、删除、新建插件、导入 / 导出插件 JSON、查看 API 文档；用户插件保存在 `data/plugins/<id>.json`（本地服务）或浏览器 `localStorage`（在线版），禁用或删除时会立即回滚它注册的一切。插件记录可声明 `apiVersion`（semver 范围，默认 `^1.0.0`），与当前内核 API 不兼容时加载失败并给出明确错误；Agent 创建 / 更新的插件和导入的插件默认禁用，Agent 会在对话中发出启用请求，需你审查代码并点击「同意」后才会启用（也可在插件管理面板手动启用）。
- **UI 插件（用户插件与内置插件同等权限）**：插件（包括用户插件）可以通过 `ctx.registerTab(def)` 或 `ctx.ui.registerTab(def)` 向编辑器停靠系统新增标签页（支持中心 / 左 / 右 / 底部停靠、浮动、拖拽重排与布局记忆），也可以通过 `ctx.ui` 添加顶栏按钮（`registerToolbarButton`）、注入样式（`addStyle`）、向工具栏 / 状态栏 / 停靠区等槽位挂载 DOM（`mount`），或对现有编辑器界面增删类名 / 属性 / 内联样式 / CSS 变量（`addClass` / `setAttribute` / `setStyle` / `setCSSVar`）。所有界面扩展都走 `ctx.ui`，插件卸载、禁用或重载时自动清理并恢复原状。内置小游戏 / 功能插件与用户插件使用同一套 `core:ui` 服务和停靠系统，不再有权限差异。
- **插件 API 文档**：完整接口说明见 [static/plugin-api.md](static/plugin-api.md)（在线版 `https://luofu231.github.io/PlotEditor/static/plugin-api.md`），也可在插件管理里点「API 文档」直接阅读。文档覆盖 `ctx` 接口、14 个服务、全部事件、工具 / 提示词 / 命令 / 面板 / 标签页 / UI 插件写法、权限约定、示例插件与调试方法。

### 内置 Agent 自写插件

Agent 额外拥有 9 个插件管理工具：`list_plugins`、`get_plugin`、`get_plugin_api`、`get_plugin_logs`、`create_plugin`、`update_plugin`、`delete_plugin`、`enable_plugin`、`reload_plugins`。你可以直接对 Agent 说「帮我写一个统计正文字数的插件并加进工具」，Agent 会先读取 API 文档，再提交插件代码并做语法 / API 版本预检；出于安全考虑，Agent 创建或更新的插件默认禁用且不会执行，随后会在对话中发出「启用插件」请求卡片（可展开查看插件信息与完整代码），你点击「同意」后才会加载并执行，点击「拒绝」则保持禁用（之后仍可在插件管理面板手动启用）。Agent 直接调用 `enable_plugin` 启用用户插件、或调用 `delete_plugin` 删除用户插件时，也会先发出同样的请求卡片等待你同意或拒绝，不能绕过你直接启用或删除用户插件。请求挂起期间可点「停止」取消。

### 示例插件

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
```

UI 插件示例（新增停靠标签页 + 顶栏按钮 + 注入样式）：

```js
function renderOverview(container) {
  const info = ctx.editor.getScriptInfo();
  const nodes = ctx.editor.getNodes();
  container.replaceChildren();
  const box = document.createElement('div');
  box.textContent = `脚本：${info.name}，节点 ${Object.keys(nodes).length} 个`;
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

ctx.ui.addStyle('.demo-overview { padding: 16px; line-height: 1.8; }');
```

更多示例（随机事件生成器、导出 Markdown、自定义校验规则、工具执行审计、UI 插件等）见 [static/plugin-api.md](static/plugin-api.md)。

### 可禁用的内置功能插件（`builtin:items` / `builtin:music` / `builtin:achievements` / `builtin:pinyin`）

道具、音乐、成就与 HTML 小游戏一样，都是独立的内置插件，可以在「插件管理」里单独禁用，不需要改代码或删数据：

- **禁用道具插件**：隐藏道具页签，编辑器不再校验 `#(get,…)` / `get` 效果 / `has_item(...)` 的道具引用；网页游玩时跳过 `#(get,…)` 与 `get` 效果（`has_item` 恒为假），事件日志会记录「道具插件未启用，已跳过」。Agent 的 `create_item` / `update_item` / `delete_item` 工具、道具提示词段、`get_script` 里的 `items` 数据与 `ctx.items` 服务一并移除。
- **禁用音乐插件**：隐藏音乐页签，不校验 `#(msc,…)`；网页游玩时跳过 `#(msc,…)`，默认曲目置为 0；Agent 的曲目工具、音乐提示词段、`get_script` 里的 `music` 数据与 `ctx.music` 服务一并移除。
- **禁用成就插件**：隐藏成就页签，不校验 `#(ach,…)`；网页游玩时跳过 `#(ach,…)` 并停止自动解锁 / 结局成就检查；Agent 的成就工具、成就提示词段、`get_script` 里的 `achievements` 数据与 `ctx.achievements` 服务一并移除。
- **禁用小游戏插件**：隐藏顶栏「小游戏」按钮，指令栏不再提供 `#(sgm,…)` 类型，编辑器跳过 `#(sgm,…)` 校验；已写好的指令在网页游玩时跳过并记录提示，Agent 的小游戏工具、提示词段、命令与 `minigames` 服务一并移除。
- **拼音与分词插件（默认禁用）**：禁用时正文为纯文本编辑，预览与游玩使用普通逐字打字机输出；启用后正文按词分块并生成拼音，支持单句 / 整段视图与逐块修改拼音，预览与游玩按 `code` 先逐字敲出拼音再显示对应分词。该插件不会删除或改写脚本里的拼音数据；发布版会固定发布时的启用状态。
- **数据保留**：禁用插件不会删除 `items.json` / `music.json` / `achievements.json` 或浏览器本地保存的自定义小游戏，重新启用后页签、按钮、校验、Agent 工具、提示词与游玩指令全部恢复；禁用状态保存在浏览器本地（`plotEditorPluginDisabledBuiltins`）。
- **插件实现**：`static/plugin_features.js` 里三个插件各自通过 `ctx.provide` 暴露资源 CRUD 与游玩操作，通过 `ctx.registerTool`、`ctx.registerPrompt` 注册自己的 Agent 工具与提示词，通过 `ctx.on('agent/collect-script', ...)` 为 `get_script` 追加资源数据，通过 `ctx.play.registerDirectiveHandler` 接管游玩指令，并用 `ctx.effect` 清理；禁用时内核自动回滚服务、工具、提示词与指令处理器，并通过 `window.PlotEditorFeatures.set(name, enabled)` 通知编辑器隐藏或恢复对应界面。`core:editor` / `core:play` 不再暴露道具 / 音乐 / 成就的读写接口与状态字段。

### 自定义 HTML 小游戏（`builtin:minigames`）

`static/plugin_minigames.js` 是插件化架构的一个完整示例：它只通过 `core:play` 的指令扩展点接入网页游玩，让小游戏成为玩家自定义的独立 HTML 页面，而不是写死在编辑器里。

- **在剧情里进入小游戏**：在节点正文写 `#(sgm,<游戏id>,<参数…>)`，例如 `#(sgm,my-game)`、`#(sgm,my-game,0)`。网页游玩时会先逐字输出正文，遇到 `#(sgm,…)` 且前文输出完成后弹出独立的小游戏页面；结束或退出后自动写回变量，继续当前节点后续正文与选项 / 结局 / 自动出口。
- **自定义小游戏**：顶栏「小游戏」打开小游戏管理，可以新建 / 编辑 / 删除玩家自己的 HTML 小游戏，填写 id、名称、别名、参数、标签、尺寸、说明与结果变量设置，并填写完整 HTML 页面代码（保存在浏览器本地）或页面地址；项目本身不内置任何小游戏。
- **参数输入**：在小游戏编辑器的「参数」里声明参数名（逗号分隔）后，剧情正文里编辑 `#(sgm,…)` 才会显示对应的参数输入框；没有声明参数且指令本身也没有参数时不显示参数控件。参数名只能包含字母、数字、下划线且不能以数字开头（如 `difficulty_mode`），参数值只能包含字母、数字、下划线（如 `hard_mode`）；不能使用连字符或空格。
- **结果变量**：默认写入 `is_game_<key>_win`（布尔）与 `minigame_<key>_score`（得分），可在「结果变量设置」里按 `variables` 映射写入 `moves` / `seconds` 等字段；`key` 是指令里的第一个参数。在小游戏编辑器里填写 id 后，通关变量 / 得分变量 / 参数通关变量 / 结果变量映射里的 `{key}` 会自动填成该 id 的安全变量名（如 `my-game` → `my_game`），留空则使用默认值。模板还支持 `{id}`、`{sgm}`、`{arg0}`… 以及声明的参数名（如 `{difficulty_mode}`）；结果变量名只能包含字母、数字、下划线且不能以数字开头，不能包含连字符。
- **独立页面**：每个小游戏是一份完整 HTML，可通过 `postMessage` 与编辑器通信；页面读取 `window.__PLOT_MINIGAME_PARAMS__`（`URLSearchParams`）或 `location.search` 获取 `embedded`、`game`、`session`、`theme`、`preview`、`args`、`arg0`…。
- **扩展方式**：除了在「小游戏」里创建，也可以在 `static/games/manifest.json` 里追加文件型条目、把 HTML 页面放进 `static/games/`；页面发送 `{ source: 'plot-minigame', type: 'ready' | 'progress' | 'cancel' | 'result', session, result }`。插件也可以用 `ctx.minigames.register({ id, name, file|url|html, aliases, params, winVar, scoreVar, variables })` 在运行时注册，或用 `ctx.minigames.saveCustom(def)` 保存到本地。
- **编辑器集成**：顶栏「小游戏」可试玩、复制指令、插入到选中节点；插件命令提供「打开小游戏管理」与「重载小游戏清单」；内置 Agent 拥有 `list_minigames`、`get_minigame`、`create_minigame`、`update_minigame`、`delete_minigame`、`insert_minigame_directive`、`reload_minigames` 工具，可以直接编写并保存完整 HTML 小游戏、修改或删除自定义小游戏；`editor/collect-issues` 会对未定义的小游戏 id 给出 warning。
- **自定义指令**：其他插件可以用 `ctx.play.registerDirectiveHandler('sgm', async (event, api) => ({ handled: true, variables: { ... } }))` 接管指令，记得在 `ctx.effect` 里注销。完整协议见 [static/plugin-api.md](static/plugin-api.md) 第 12 节。

### 本地版插件接口

- `GET /api/plugins`：列出 `data/plugins/*.json` 中的用户插件。
- `POST /api/plugins`：请求体 `{"plugin": {id, name, description, version, permissions, enabled, config, code}}`，校验 id 与代码后保存并返回 `{ok, plugin}`。
- `POST /api/plugins/delete`：请求体 `{"id": "插件id"}`，删除对应插件文件。
- `GET /static/plugin-api.md`：返回插件 API 文档（`text/markdown; charset=utf-8`）。

## 启动

后端只用 Python 标准库；拼音与分词使用本机已安装的 `pypinyin` 和 `jieba`（未安装时自动降级：缺 `pypinyin` 时拼音退回原文，缺 `jieba` 时退化为按字切分）。前端为原生 HTML / CSS / JS，无需构建。

如需本地生成拼音与中文分词，建议先安装可选依赖：

```powershell
pip install pypinyin jieba
```

Windows 下可直接双击 `启动剧情编辑器.bat`：脚本会自动查找 `python`（找不到时改用 `py -3`），启动本地服务并打开浏览器。关闭弹出的命令行窗口或按 `Ctrl+C` 即可停止服务。

也可以手动运行：

```powershell
python server.py
```

- 默认是多脚本模式，脚本存放在 `data/scripts/<id>/`（每个脚本各自拥有 `plot.json` / `items.json` / `music.json` / `achievements.json`），脚本索引为 `data/scripts/index.json`；启动后自动打开浏览器（默认端口 `8765`，被占用时自动顺延）。
- 首次启动不会自动创建脚本：界面中央显示「还没有打开脚本」，可点「新建脚本」（可选是否载入内置示例）或「打开脚本」。
- 指定数据目录：`python server.py --data-dir path\to\data`（仍为多脚本模式，脚本在 `data\scripts\` 下）。
- 单文件模式：`python server.py --plot path\to\plot.json`（只编辑这一个文件，`items.json` / `music.json` / `achievements.json` 默认从同目录读取，也可用 `--data-dir` 单独指定）。
- 启动脚本同样支持参数透传，例如 `启动剧情编辑器.bat --no-open --port 8799`。
- 不开浏览器 / 换端口：`--no-open --port 8799`
- 关闭服务：在终端按 `Ctrl+C`。

保存前会把上一份文件备份到 `backups/`（保留最近 20 份）；节点布局与视口等界面状态存在 `.workspace.json`（按脚本路径区分）。两者都不会提交。旧版根目录 `data/plot.json` 在首次启动多脚本模式时会自动迁移为「默认脚本」。

### 检查更新与自动更新

- 编辑器启动后会自动检查一次更新，也可以点顶栏「检查更新」手动检查。当前版本写在 `static/version.json`（同时记录更新仓库 `repo`），检查时优先读取 GitHub 最新 release，没有 release 时回退到最新 tag。
- 发现新版本会弹窗说明版本号与更新说明，**只有用户点击「立即更新」后才会执行**。本地版会从 GitHub 下载对应 tag 的源码包，校验路径与 `static/version.json` 版本后替换程序文件；`data/`、`backups/`、`.workspace.json` 和 `.git/` 会保留，被覆盖的旧文件备份到 `backups/update-<时间>/`。更新完成后本地服务会自动用原参数重启并刷新页面。
- 在线版（GitHub Pages）无法修改服务器文件，确认后会带缓存清除参数刷新页面以加载最新版本。
- 自动重启失败或设置了环境变量 `PLOT_EDITOR_NO_AUTO_RESTART=1` 时，更新文件仍会写入，只需手动关闭并重新启动本地服务后刷新页面。网络不可用或 GitHub API 限流时检查更新会提示失败，不影响正常编辑。
- 发布新版本时请把 `static/version.json` 的 `version` 同步改成与 tag 一致的版本号（例如 tag `v0.4.0` 对应 `0.4.0`）：更新器会校验更新包里的版本号，不一致会拒绝安装。`/api/health` 与 MCP 握手信息也会读取这里记录的版本。

## GitHub Pages 静态模式（在线版）

在线版发布在公开仓库 [LuoFu231/PlotEditor](https://github.com/LuoFu231/PlotEditor)，访问地址：<https://luofu231.github.io/PlotEditor/>。`.github/workflows/pages.yml` 会把 `static/` 组装成静态站点发布（`index.html` 放到站点根目录），**不包含 `plot.json` 与任何剧情数据**。

- 编辑器启动时先探测 `/api/health`：有本地 Python 后端就走原有接口；没有后端（Pages）自动进入静态模式。
- 静态模式同样支持多脚本，脚本（含道具 / 曲库 / 成就与工作区）全部保存在浏览器 `localStorage`（键 `plotEditorScripts`）。首次打开不会自动加载示例，界面中央显示「新建脚本 / 打开脚本」；新建时可勾选「载入示例脚本」体验内置示例（`static/example/`，5 个节点的完整小剧情）。「打开脚本」可切换已有脚本、重命名脚本、删除脚本，或从本地脚本文件夹导入为新脚本；顶栏「导入」从脚本文件夹导入为新脚本，「保存」存进浏览器本地，「导出」把当前脚本写入所选文件夹（或下载 ZIP）。
- 分词与拼音在浏览器里通过 Pyodide 运行 `static/py/tokenizer.py`（与本地 `server.py` 共用同一份 Python 实现），并安装 `static/vendor/` 里固定版本的 `jieba 0.42.1` 与 `pypinyin 0.53.0`，因此重新分词、生成拼音的结果与本地一致；首次使用会从 jsDelivr 加载 Pyodide 运行时（约数秒）。

## 界面与功能

- **剧情树**：卡片展示节点正文摘要、参数 / 随机正文 / 效果标记与选项（含条件、悬空目标标红），有问题的节点在卡片右上角显示错误 / 警告徽标。从选项右侧圆点拖到另一张卡片即可改连线；拖到空白处可新建节点并连接。卡片右下圆形手柄可新增并连接一条出口。双击空白或点左下角工具栏「＋」新增独立节点。点击卡片上的正文、选项、随机或效果标记时，检查器会同步展开对应分区（点击选项还会定位并高亮该条选项）；点击参数 / 隐藏底栏标记则展开基本设置。支持拖拽平移、鼠标滚轮以光标为锚点缩放、工具栏缩放按钮（`−` / `+`）与缩放比例显示；触控板双指滑动（细粒度滚动量）平移画面，双指捏合或 `Ctrl + 滚轮` 以光标为锚点缩放，水平滚轮或 `Shift + 滚轮` 横向平移，单指触摸拖动平移，与游戏内剧情树一致。缩放采用 CSS `zoom`（布局级缩放），放大后文字与连线保持清晰。左下角工具栏直接提供搜索节点（`Ctrl+K`）、自动整理布局、清除节点位置、自动布局与显示小地图开关。节点标题栏右侧箭头可折叠分支：折叠后，无法从其他可见节点到达的子节点会一并隐藏（若子节点还能从其他路径到达则保持显示），工具栏「展开折叠」可一键恢复全部折叠；折叠状态保存在浏览器本地。
- **函数与条件编辑**：正文中的函数直接图形化：`#(stc,…)`、`#(sts,…)`、`#(fcl,…)`、`#(bcl,…)` 等指令内联显示为紧凑令牌；点击令牌会在原地编辑。只有需要参数的函数才显示对应参数控件：`#(sgm,…)` 只提供一个输入框填写玩家自定义的小游戏 id（可附带逗号分隔的参数）。正文输入 `#` 会打开函数选择窗口；空白正文编辑器聚焦时光标从开头开始。条件文字表达式位于 Scratch 风格图形编辑器上方并双向同步，支持手动输入括号或用「分组 / 拆组」嵌套条件。
- **效果可视化编辑**：剧情节点的 `effects` 与消耗品使用效果均以 Scratch 风格积木编辑，将操作、目标变量 / 道具、值与值类型分块呈现；`toggle` / `get` 等无值操作隐藏值积木，效果条件继续使用图形化条件编辑器。
- **可移动 / 停靠面板**：剧情树 / 道具 / 音乐 / 成就 / 变量 / 问题 / 检查器 / AI 助手均可拖动标题栏停靠到左侧、右侧、底部、中间标签区或浮动为独立窗口；拖拽时在编辑区中央显示 VS2026 风格的紧凑停靠指引（左 / 标签 / 右 / 底部 / 浮动五向），悬停时实时预览落点区域，松手即可停靠。同一侧（左 / 右 / 底部）停靠两个以上面板时会像 VS2026 一样自动合并为区域标签页，点击标签切换、拖动标签重排或拖到其他区域 / 浮动；只停靠一个面板时保留标题栏。中间区域顶部第一行是脚本标签栏，面板标签栏（剧情树 / 道具 / 音乐 / 成就 / 变量 / 问题 / 检查器）位于其下方；面板标签可像 VS2026 文件标签一样左右拖动重排，拖出标签栏会浮动为独立窗口或按指引停靠到其他区域；把其他面板拖到标签栏上也能直接合并为标签页。标题栏按钮可一键浮动 / 停靠 / 放回标签栏，双击标题栏恢复默认；标签栏右侧的「视图 ▾」菜单列出全部面板及其所在位置，可随时切换或用 `⇤` 放回标签栏。浮动窗口可拖动标题栏移动，并可从四周 / 四角（含右下角）拉伸大小，点击自动置前。分屏条可拖动调整宽度 / 高度，双击恢复默认；面板布局与标签顺序保存在浏览器本地。
- **每个标签页独立缩放**：状态栏右侧提供当前标签页的缩放控件（`−` / 百分比 / `＋`），也可用 `Ctrl + 滚轮` 或 `Ctrl + +` / `Ctrl + -` 调整，`Ctrl + 0` 重置为 100%；每个标签页的缩放比例独立保存，刷新后恢复。剧情树标签的缩放即画布缩放，其余标签页缩放只影响自己的内容区域。
- **状态栏**：默认显示为深灰色，仅在加载、保存、分词 / 拼音生成等活动中变为紫色并带流动高亮动画。
- **单句 / 整段视图（启用「拼音与分词」插件后）**：关闭插件时正文使用纯文本编辑（每行一段，不生成分词与拼音）；启用后正文和每条随机正文都可独立切换「单句视图」与「整段视图」，视图选择会记住。单句视图中的随机正文按「随机正文序号.句序号」编号；整段视图编辑当前随机正文，应用时按所选规则（按句自动分行 / 按换行分段）拆分并生成拼音。两种视图都会把 `#(...)` 指令和变量占位显示为图形令牌并支持点击编辑。单句视图逐段展示分词 / 拼音逐块配对预览，单击预览块可直接修改该块拼音；点击预览旁的 ✎ 才展开该段的编辑界面，编辑界面可修改原文与拼音、执行「重新分词 + 拼音」（按英文逐字母、中文 jieba 分词、标点逐字、空格粘到下一块首，与仓库现有格式一致）、「按原分词生成拼音」（只重算 code、不改动分块）。整段视图把该段所有正文合并成一篇连续文本直接编辑，保留指令与变量占位令牌，长句阈值可调；按换行分段时会完整保留所有换行、空行和空白字符，不做裁剪。两种视图都显示并遵循该分段规则；问题页定位到随机正文的具体句子时，会自动切回单句视图并展开对应段落的编辑界面并定位到对应字段。
- **道具页**：标签栏提供独立的「道具」页，管理 `data/items.json` 中的道具名称、类型与描述。类型通过下拉框选择「物品 / 文档 / 卡牌盒 / 消耗品」；只有文档类型显示文档全文编辑（每行一条，与剧情正文共用函数渲染与指令栏，`#(stl,…)` 等以函数令牌显示并可就地编辑），卡牌盒不再需要额外勾选，消耗品类型可编辑使用效果（set / add / sub / toggle / get 及条件）。道具页同时列出该道具的引用位置（`#(get,id)` 指令、`effects` 的 `get`、`has_item(id)` 条件以及其他道具效果中的引用），点击节点引用可跳转到对应剧情节点分区。支持新增、删除、导入 `items.json`、导出和保存。本地模式保存到 `data/` 目录并自动备份；GitHub Pages 静态模式保存在浏览器 `localStorage`，可导出 `items.json`。
- **音乐页**：标签栏提供独立的「音乐」曲库，维护 `data/music.json` 的曲目编号、名称、音频路径与默认曲目；`file` 可以是项目内的相对路径（如 `assets/sounds/theme.ogg`），也可以是 `http(s)://` 或 `data:audio/...` 音频地址；支持导入 / 导出、增删曲目。游戏启动时读取曲库，剧情用 `#(msc,编号)` 切换，`#(msc,0)` 停止；网页试玩和发布版都会真正播放音频（本地版通过 `/api/music-file` 读取项目内的音频文件，发布版会把音频内嵌到页面）。编号在曲库内唯一且固定，新增或移除曲目后校验器会同步更新快捷指令和曲号检查。本地模式会备份曲库；Pages 静态模式使用 `localStorage` 并可导出 `music.json`。
- **成就页**：标签栏提供独立的「成就」页，维护 `data/achievements.json` 的成就编号、名称、描述、图标相对路径、自动解锁条件与 `ending`（达成任意结局解锁）标记；支持新增、删除、导入 / 导出、保存与条件表达式编辑。成就编号创建后固定，剧情中用 `#(ach,编号)` 解锁，校验器会检查编号是否存在；本地模式会备份成就表；Pages 静态模式使用 `localStorage` 并可导出 `achievements.json`。
- **多脚本与脚本标签页**：顶栏提供「新建脚本」「打开脚本」，中间区域顶部第一行是脚本标签栏（右侧「＋」也可新建脚本）。可同时打开多个脚本，点击标签即可切换；每个标签保留自己的未保存修改、撤销 / 回退历史、选中节点、视图位置与当前选择的面板标签页（剧情树 / 道具 / 音乐 / 成就 / 变量 / 问题各自独立），切走再切回不会丢失（未保存的标签会显示小圆点）。关闭标签时若有未保存修改会先确认；关闭当前标签会自动切换到相邻标签，全部关闭后回到空状态入口。已打开的脚本标签会记住，刷新页面后恢复。新建脚本可输入名称并勾选是否载入示例脚本（默认空白）；打开脚本可切换 / 重命名 / 删除已有脚本（已打开的脚本会直接切换标签），或从本地脚本文件夹导入为新脚本。没有打开脚本时中央显示空状态入口。
- **变量页**：只汇总当前脚本中实际出现过的变量（effects 写入、条件 / 变量占位读取），统计类型一致性与引用位置，可为变量补充说明 / 初始值（保存在工作区），并可直接查看该变量的所有读写点。输入变量名时的搜索候选列表在鼠标悬停时会显示完整条目文字，长变量名不会被截断遮住。
- **问题页**：实时校验悬空 `to_id`、缺失节点、重复 id、空正文、未定义变量、未配对正文 / 拼音、未知指令等，区分 error 与 warning；可按「全部 / 错误 / 警告」筛选。每条问题显示节点、段落 / 随机正文 / 选项 / 效果编号与具体字段，点「跳转 ↗」或按 `F8` 自动切换到对应节点与字段并高亮闪烁定位。
- **预览**：模拟游戏内播放（速度、对齐、前景 / 背景色、变量占位替换值、指令标签）；默认普通逐字打字机输出，启用「拼音与分词」插件后先敲拼音再显示分词。
 - **游玩**：点顶栏「▶ 游玩」直接运行当前脚本，无需离开编辑器或另配运行时。游玩从 `start_node` 开始，按节点 `effects`、`random_texts` 条件、正文 / 指令、`choices` 条件与 `to_id` 真实推进；正文默认按逐字、逐句打字输出（`#(stc,n)` 设置每字毫秒、`#(sts,n)` 设置句末停顿毫秒，默认 31 / 186），启用「拼音与分词」插件后先敲拼音再显示分词，输出期间隐藏选项，按空格 / 回车跳过当前打字；启用小游戏插件时遇到 `#(sgm,…)` 会在前文输出完成后进入小游戏页面。右侧状态栏实时列出变量、访问路径与已启用功能插件对应的道具（消耗品可使用、文档可查看）、成就、当前音乐，并提示不支持的指令。支持点击选项或按数字键 `1–9` 选择，空格 / 回车继续自动跳转，`Esc` 退出（中途退出会确认）。走到结局（无出口 / 无可用选项）或目标节点缺失 / 自动跳转成环时给出结局卡片。顶栏或结局卡片上的「导出游玩数据」会下载一份 JSON 记录（格式 `plot-editor-playdata`，含脚本信息、起止时间、总耗时、每一步的节点、正文、随机正文、指令、实际生效的 effects、选项与选择结果、当时的变量 / 道具 / 成就 / 音乐快照、事件、提示、道具使用记录与结局信息）。游玩只读取当前脚本，不会修改脚本内容或未保存状态。
- **导入 / 导出脚本**：不再单独导入导出 `plot.json`，而是以脚本文件夹为单位导入导出整个脚本（文件夹内包含 `plot.json`、`items.json`、`music.json`、`achievements.json`，均为 UTF-8 BOM + CRLF + 2 空格缩进）。导入时选择包含这些文件的文件夹（`plot.json` 必需，其余缺失按空白处理），多脚本模式下会创建为一个新脚本并打开，单文件模式下载入当前编辑器（需点「保存」写回）；导出时通过目录选择器把四个 JSON 直接写入目标文件夹（Chrome / Edge 等 Chromium 浏览器），不支持目录选择器的浏览器自动改为下载 ZIP。道具 / 音乐 / 成就页仍保留各自的单文件导入导出。
- **发布**：顶栏右上角「发布」按钮把当前脚本生成可直接游玩的独立网页作品。弹窗里可填写标题 / 作者 / 简介，查看节点与资源统计、校验结果（有错误时禁止发布）；支持「预览」（新标签页打开）、「下载 HTML」（单文件离线可玩）、「下载 ZIP」与「选择文件夹导出」（生成含 `index.html`、脚本 JSON、`release.json`、`README.txt` 的发布文件夹）。发布版内嵌剧情、道具、音乐（音频文件一并内嵌）、成就与内嵌小游戏，固定当前功能插件开关，不依赖编辑器或服务器；游玩页只保留面向玩家的正文、选项与背景音乐，不显示变量列表等调试信息。
- **AI 助手（Agent）**：右侧「AI 助手」标签页（默认与检查器同区）可以用自然语言对话驱动编辑。点面板内「设置」选择协议（OpenAI 兼容 Chat Completions / OpenAI Responses API / Anthropic Messages API）并填写 Base URL、API Key 与模型（内置 DeepSeek / OpenAI / OpenAI Responses / Kimi / 通义千问 / Claude / 本地 Ollama 预设，配置仅保存在本机浏览器 `localStorage`，请求由浏览器直接发往你填写的地址，需要接口允许跨域 CORS）。设置里可填写「用户限制 / 自定义规则」，它会追加到系统提示词并声明为最高优先级，Agent 在管理整个编辑器时必须遵守。回复支持流式输出并逐行淡入，Markdown 渲染标题、列表、代码块、引用、表格、粗体、行内代码与链接；思考过程实时展示（带旋转指示、等待占位与计时，思考中自动展开、结束后自动折叠，用户手动展开过的会保持展开，展开后标题吸顶并贴齐消息区顶部方便随时折叠，折叠时顶部仍停在折叠按键处（下方内容不足时才保持原位），内容不会被裁切），消息区自动跟随最新输出，手动向上滚动后不再被拉回底部并出现「↓ 最新」按钮；工具卡片可展开查看参数、结果与校验。Agent 通过内置编辑工具全权管理当前脚本与多脚本（12 个基础编辑工具：列出 / 新建 / 打开 / 重命名脚本、读取 / 校验脚本、创建 / 更新 / 删除 / 重命名节点、设置起点、更新变量说明与初始值；9 个随道具 / 音乐 / 成就功能插件启停的资源工具；9 个插件管理工具；8 个随小游戏插件启停的小游戏工具）：Agent 可以自己新建 / 切换 / 重命名脚本，读取 / 校验脚本，创建 / 更新 / 删除 / 重命名节点，设置起点，更新变量说明与初始值，创建 / 更新 / 删除道具 / 成就 / 曲目，以及直接编写 / 读取 / 更新 / 删除自定义 HTML 小游戏或插入 `#(sgm,…)` 指令（读取脚本时同时返回节点 id 列表、变量清单、变量说明与当前校验问题，脚本过大时可按 `node_ids` 分批读取），正文会自动按当前分段规则切句并生成分词与拼音，每一步都会立即反映在剧情树、检查器与问题页；工具描述与系统提示词按编辑器真实语义编写（指令参数、条件 / 效果语法、节点与资源字段），每次修改后自动运行校验并把错误反馈给 Agent 继续修复。对话记录按脚本分别保存在浏览器 `localStorage`，切换脚本标签或刷新页面后自动恢复对应脚本的对话与上下文。设置里还可以添加 MCP 服务器（Streamable HTTP / 旧版 HTTP+SSE，支持自定义请求头）：连接成功后自动拉取 `tools/list`，把远端工具以 `mcp__服务器__工具` 的名字并入 Agent 工具列表（系统提示词、工具定义 token 估算与上下文预算会同步计入）；模型调用时通过 `tools/call` 执行，结果（文本 / 图片 / 资源 / structuredContent）与错误会展示在工具卡片里。MCP 服务器由浏览器直接连接，需要服务器允许跨域（CORS）访问。输入框会随内容自动增高（最多约三分之一屏高，超出后内部滚动）。上下文用量以圆环 + 百分比显示在输入框上方，并列出估算 tokens / 上限与消息条数，上限可在设置中调整（2k–256k），估算包含系统提示词、用户限制、工具定义与历史消息，超出预算时自动裁剪最早的消息。没有打开脚本时会自动新建「AI 剧本 N」；每次工具修改都记入撤销历史（`Ctrl+Z` 可逐步撤回），请求进行中可点「停止」中断，「清空」可重置当前脚本的对话与上下文。Agent 发出的请求（启用 / 删除用户插件）会以请求卡片出现在对话中并挂起等待你点击「同意」或「拒绝」，卡片可展开查看插件信息与完整代码，请求记录会随对话保存（刷新页面后未处理的请求标记为已取消）；停止或拒绝会作为工具结果反馈给 Agent，Agent 不会绕过你的决定重复发起同一请求。
- **帮助**：顶栏左上角工具栏的帮助按钮，或按 `F1` 打开。
- **界面风格**：采用 Visual Studio 2026 风格控件与设计令牌（深色为默认）。顶栏左上角参考 VS2026 快捷工具栏，以纯 CSS 经典图标按钮分组展示常用操作：撤回 / 回退 · 保存 · 预览 / 游玩 · 导入 / 导出 · 重新加载 / 主题 / 帮助；检查器默认加宽，目录与内容区比例、面板留白与输入间距更紧凑，减少嵌套卡片。浅色主题可通过工具栏主题按钮切换，选择会保存在浏览器本地。全编辑器统一使用 Cascadia Code 字体（随编辑器打包 woff2 子集，中文回退到系统字体），许可证与版权声明位于 `static/fonts/LICENSE-CascadiaCode.txt`；界面图标均为手写内联 SVG 几何图形或 Unicode 字符，不使用 Visual Studio / Codicons 等专有图标资源。鼠标悬浮说明使用统一的自定义气泡（深色模式为深色圆角样式）。
- **撤回 / 回退**：编辑正文、选项、效果、变量、道具、曲库、变量说明与初始值、未应用的整段草稿，以及删除节点、连线、导入与布局调整均记录历史（约 80 步），可用顶栏图标按钮或 `Ctrl+Z` / `Ctrl+Y` 撤回 / 回退；输入框内撤回后会保留焦点与光标位置，未提交的局部输入（如条件构建器、节点 id 输入中）保留原生文字撤回；保存后未再修改时不会标记为未保存。
- **性能**：剧情树卡片与连线按节点签名增量复用，平移 / 缩放与边重绘合并到动画帧，检查器一次性挂载并延迟填充目标节点下拉；切换选中、编辑单个节点与平移画布均只更新受影响的部分。

## 常用快捷键

| 快捷键 | 作用 |
| --- | --- |
| `Ctrl+S` | 保存到磁盘 |
| `Ctrl+Z` / `Ctrl+Y` | 撤回 / 回退（`Ctrl+Shift+Z` 也可回退） |
| `Ctrl+K` | 查找节点（按 id / 正文） |
| `Ctrl+D` | 复制当前选中节点 |
| `Delete` | 删除选中节点（需确认） |
| `Tab` | 切换面板标签栏中的面板（位于脚本标签栏下方；默认：剧情树 / 道具 / 音乐 / 成就 / 变量 / 问题） |
| `Ctrl + 滚轮` / `Ctrl + +` / `Ctrl + -` | 缩放当前标签页 |
| `Ctrl + 0` | 将当前标签页缩放重置为 100% |
| `F1` | 打开帮助（快捷键与格式说明） |
| `F8` / `Shift+F8` | 跳到下一条 / 上一条问题并高亮定位 |
| 按住 `Space` 拖拽 | 平移画布（也可直接拖空白处或中键 / 右键拖拽） |
| 方向键 | 移动选中的节点（20px / 次） |
| `Esc` | 关闭弹窗 / 菜单，或取消当前连线 |

## 正文与拼音格式

`text` 是成对数组：`[正文, code, 正文, code, ...]`，`code` 与正文用单引号 `'` 分块一一对应。例如：

```json
"text": [
  "因为'是'冬日'的'清晨'，'J'a'n'u'a'r'y' W'a'l'l'的'全貌'。",
  "yinwei'shi'dongri'de'qingchen'，'J'a'n'u'a'r'y' W'a'l'l'de'quanmao'。"
]
```

- 英文逐字母成块；空格粘到**后一块**的块首；标点单独成块；括号等非中文字符逐字成块。
- `[#@](...)` 指令可嵌在正文行中，编辑器会识别并提示；整行只有指令（如 `#(get,id)`、`#(msc,1)`）时不进入正文队列。
- 支持的指令：`fcl/r,g,b`、`bcl/r,g,b`、`stc,n`、`sts,n`、`stl,l|m|r`、`cls`、`sgm,小游戏id[,参数…]`（玩家在顶栏「小游戏」里自定义的 HTML 小游戏）、`par,变量名`（变量占位）、`doc,b|e`、`get,id`、`msc,0` 或 `msc,曲库编号`、`ach,成就编号`（解锁成就，编号来自 `achievements.json`）。

## 条件与效果

- 条件文字表达式位于图形化编辑器上方，两者双向同步；图形化编辑器使用变量比较、道具持有状态、条件分组（括号嵌套）、满足 / 不满足、且 / 或逐条拼接，并可通过「分组 / 拆组」或直接编辑上方文字手动控制括号。遇到构建器暂不支持的旧表达式会保留原文，不会自动覆盖。
- 条件：顶层可用 `||` / `&&` 连接，原子形式为 `变量 == 值`、`!=`、`>=`、`<=`、`>`、`<`，或 `has_item(道具编号)` / `!has_item(道具编号)`；空条件恒真。道具编号来自 `items.json`，图形化编辑里可直接搜索道具编号或名称；旧格式 `has_item("编号")` 仍兼容。`has_item(id)` 当且仅当玩家当前持有该编号道具时成立。
- 效果：剧情节点变量效果为 `{ "op": "set" | "add" | "sub" | "toggle", "key": "变量名", "value": ... }`；发放道具为 `{ "op": "get", "key": "道具编号", "condition": "has_item(required_item)" }`，`condition` 可省略（无条件发放）。消耗品在道具对象的 `effects` 数组中使用相同结构；玩家在背包选择「使用道具」后执行效果并消耗该道具。条件成立时通过游戏统一的道具发放逻辑获得道具；重复获得不会重复入包。
- 变量占位是一个普通指令 `#(par,变量名)`：写进正文（界面里显示为图形令牌，逐块预览里显示为「变量占位」令牌），显示时整块替换成这个变量的当前值；变量名只能包含字母、数字、下划线，且不能以数字开头。点击令牌可以用搜索框换一个变量，或者在指令编辑里直接改；不再有节点级的 `parameter` 字段。

## 文件说明

- `server.py`：API 与静态服务、plot.json 读写 / 备份、条件 / 指令辅助，并挂载 `/mcp` 端点；提供 `/api/update/check` 与 `/api/update/apply` 更新接口。
- `updater.py`：检查 GitHub release / tag、下载并校验更新包、保留用户数据地替换程序文件；`static/version.json` 记录当前版本与更新仓库。
- `mcp_server.py`：PlotEditor 的 MCP 服务器（stdio / Streamable HTTP 两种传输），向外部 Agent 暴露 22 个脚本 / 节点 / 道具 / 成就 / 曲目工具与完整写作规范，可独立运行也可由 `server.py` 挂载。
- `static/py/tokenizer.py`：分词与拼音实现，本地服务与 Pages 静态模式共用。
 - `static/index.html`、`style.css`、`app.js`、`play.js`、`agent.js`、`agent_mcp.js`、`updater.js`：单页前端、游玩运行时（`play.js`，含打字机 / 拼音分词输出、背景音乐播放与指令处理）、AI 助手（`agent.js`，多协议流式工具调用 + Markdown 逐行淡入 + 上下文管理）、MCP 客户端（`agent_mcp.js`，Streamable HTTP / HTTP+SSE 工具发现与调用）与更新检查 / 自动更新界面（`updater.js`）。
- `static/publish.js`、`static/player.js`、`static/player.css`：发布功能。`publish.js` 在浏览器里收集当前脚本、功能开关与小游戏并生成独立发布页面；`player.js` / `player.css` 是发布版的最小独立播放器宿主与样式，会被内嵌进生成的 `index.html`，发布后的作品不需要这些源文件也能运行。
- `static/plugin_core.js`、`static/plugin_builtin.js`、`static/plugin-api.md`：插件内核（服务容器 / 事件总线 / 生命周期 / 自动回滚）、全部内置插件与插件管理界面、插件 API 文档；用户插件存于 `data/plugins/`（本地版）或 `localStorage`（在线版）。
- `static/vendor/`：Pages 静态模式使用的 `jieba` / `pypinyin` wheel（固定版本）。
- `static/example/`：示例数据（`plot.json`、`items.json`、`music.json`、`achievements.json`）；新建脚本勾选「载入示例脚本」时使用（静态模式从站点读取，本地模式由 `server.py` 复制到新脚本目录）。
- `docs/demos/`：README 顶部的演示 GIF。
- `启动剧情编辑器.bat`：Windows 一键启动脚本。
- `LICENSE`：MIT 许可证。
- `.github/workflows/pages.yml`：组装并发布 GitHub Pages。
- 本地数据目录 `data/scripts/<id>/`：每个脚本的 `plot.json`、`items.json`、`music.json`、`achievements.json`（每次保存前自动备份到 `backups/`），`data/scripts/index.json` 保存脚本列表与当前脚本；`.workspace.json` 保存各脚本的节点布局与变量说明。`data/`、`backups/`、`.workspace.json` 都不会提交。Pages 静态模式不会上传数据，脚本保存在浏览器本地（`localStorage`）并通过导出写入脚本文件夹（或下载 ZIP）。

## 许可证

本项目采用 [MIT License](LICENSE) 开源。
