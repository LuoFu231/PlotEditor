/* ============================================================================
 * Agent 对话编辑（多协议流式工具调用：OpenAI Chat Completions / Responses / Anthropic）
 * 右侧「AI 助手」面板用自然语言驱动脚本编辑：流式输出逐行淡入、Markdown 渲染、
 * 工具调用可展开查看参数 / 结果 / 校验，上下文长度可调且用量可视。
 * ========================================================================== */

const AGENT_CONFIG_KEY = 'plotEditorAgentConfig';
const AGENT_CHAT_KEY_PREFIX = 'plotEditorAgentChat:';
const AGENT_CHAT_NO_SCRIPT_KEY = `${AGENT_CHAT_KEY_PREFIX}__none__`;
const AGENT_CHAT_MAX_ENTRIES = 120;
const AGENT_RING_RADIUS = 15;
const AGENT_RING_CIRCUMFERENCE = 2 * Math.PI * AGENT_RING_RADIUS;
const AGENT_PROTOCOLS = ['openai', 'responses', 'anthropic'];
const AGENT_DEFAULT_CONTEXT_TOKENS = 32000;
const AGENT_MIN_CONTEXT_TOKENS = 2000;
const AGENT_MAX_CONTEXT_TOKENS = 256000;

const AGENT_PRESETS = [
  { label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'OpenAI Responses', protocol: 'responses', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { label: 'Kimi', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { label: '通义千问', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-plus' },
  { label: 'Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-5' },
  { label: '本地 Ollama', protocol: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' },
];

const AGENT_PROTOCOL_LABELS = {
  openai: 'OpenAI 兼容 Chat Completions',
  responses: 'OpenAI Responses API',
  anthropic: 'Anthropic Messages API',
};

const AGENT_TOOL_LABELS = {
  list_scripts: '列出脚本',
  create_script: '新建脚本',
  open_script: '打开脚本',
  rename_script: '重命名脚本',
  get_script: '读取脚本',
  validate_script: '校验脚本',
  create_node: '创建节点',
  update_node: '更新节点',
  delete_node: '删除节点',
  rename_node: '重命名节点',
  set_start_node: '设置起点',
  update_variable: '更新变量',
  create_item: '创建道具',
  update_item: '更新道具',
  delete_item: '删除道具',
  create_achievement: '创建成就',
  update_achievement: '更新成就',
  delete_achievement: '删除成就',
  create_music_track: '创建曲目',
  update_music_track: '更新曲目',
  delete_music_track: '删除曲目',
  list_minigames: '列出小游戏',
  get_minigame: '读取小游戏',
  create_minigame: '创建小游戏',
  update_minigame: '更新小游戏',
  delete_minigame: '删除小游戏',
  insert_minigame_directive: '插入小游戏指令',
  reload_minigames: '重载小游戏清单',
};

const AGENT_MUTATING_TOOLS = [
  'create_script', 'rename_script',
  'create_node', 'update_node', 'delete_node', 'rename_node', 'set_start_node', 'update_variable',
  'create_item', 'update_item', 'delete_item',
  'create_achievement', 'update_achievement', 'delete_achievement',
  'create_music_track', 'update_music_track', 'delete_music_track',
  'create_minigame', 'update_minigame', 'delete_minigame', 'insert_minigame_directive',
];

const AGENT_EFFECT_OPS = ['set', 'add', 'sub', 'toggle', 'get'];
const AGENT_MAX_TOOL_ROUNDS = 16;
const AGENT_MAX_VERIFY_ROUNDS = 2;
const AGENT_TOOL_RESULT_LIMIT = 18000;
const AGENT_SCRIPT_RESULT_BUDGET = 14000;
const AGENT_RETRY_LIMIT = 2;

const AGENT_CHOICE_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: '选项文字；留空且 to_id 非空 = 自动出口（有正文时显示「继续」，没有正文时自动跳转）' },
    to_id: { type: 'string', description: '跳转到的节点 id；留空 = 占位空行（不显示）' },
    condition: { type: 'string', description: '可选，显示条件。语法：变量 比较符 值（如 coins >= 2、flag == false、name == "阿明"），或当前启用的功能插件提供的条件函数（见对应插件提示词），可用 && || 与括号；不支持 !flag 这种写法。有随机正文的节点可以用内置变量 random_text（如 random_text == 2，只有抽中第 2 条随机正文时才显示这个选项）' },
  },
  required: ['text', 'to_id'],
};

const AGENT_EFFECT_SCHEMA = {
  type: 'object',
  properties: {
    op: { type: 'string', enum: AGENT_EFFECT_OPS, description: 'set 赋值 / add 增加（数字相加或字符串追加）/ sub 减少（数字相减）/ toggle 布尔取反；额外 op（如道具插件的 get）见对应功能插件提示词' },
    key: { type: 'string', description: '变量名（只能包含字母、数字、下划线，且不能以数字开头）；功能插件扩展 op 时填对应资源 id' },
    value: { description: 'set 必填（数字 / 布尔 / 字符串），add 填数字或字符串，sub 填数字；toggle 和 get 不需要 value' },
    condition: { type: 'string', description: '可选，满足条件才执行。语法同选项 condition' },
  },
  required: ['op', 'key'],
};

const AGENT_RANDOM_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: '随机正文（纯文本，多行用换行分隔；可包含指令）。满足条件（或无条件）的候选随机抽一条，追加在主正文 text 后面播放' },
    condition: { type: 'string', description: '可选，满足条件时才会抽到这段（语法同选项 condition；抽选之前判断，不能用 random_text）' },
    weight: { type: 'number', description: '可选，抽选权重（默认 1；概率 = 权重 ÷ 所有符合条件候选的权重之和；0 = 不会被抽到）' },
  },
  required: ['text'],
};

const AGENT_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_scripts',
      description: '列出编辑器里的所有脚本（id、名称、节点数、更新时间）以及当前打开的脚本。需要查看、切换或重命名脚本时先调用。',
      parameters: {
        type: 'object',
        properties: {},
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_script',
      description: '新建一个脚本并打开它。example=false 创建空白脚本（默认）；example=true 复制内置示例脚本。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '脚本名称（必填）' },
          example: { type: 'boolean', description: '可选，true = 复制内置示例脚本；默认 false = 空白脚本' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'open_script',
      description: '切换并打开一个已有脚本；之后所有工具都读写这个脚本。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '脚本 id（来自 list_scripts）' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_script',
      description: '修改脚本名称（脚本 id 不变）。省略 id 时重命名当前脚本。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '脚本 id；省略 = 当前脚本' },
          name: { type: 'string', description: '新名称（必填）' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_script',
      description: '读取当前脚本：节点正文（纯文本，变量占位写作 #(par,变量名)）、hide_bar、随机正文、选项、效果、node_ids、变量列表、当前校验问题；当前启用的功能插件会附带各自资源数据（如道具、成就、音乐）。编辑前或不确定现状时先调用；脚本很大时可用 node_ids 只读指定节点。',
      parameters: {
        type: 'object',
        properties: {
          node_ids: { type: 'array', items: { type: 'string' }, description: '可选，只返回这些节点 id 的内容（其余元数据仍会返回）' },
        },
        required: [],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_node',
      description: '创建新的剧情节点。正文会自动切句、分词并生成拼音；choices 可以指向稍后才创建的节点（返回的 missing_targets 会列出还没建的节点 id）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '节点 id，建议英文小写字母/数字/下划线，如 station_start；省略则自动生成' },
          text: { type: 'string', description: '节点正文（纯文本，不要写拼音或单引号分词；可包含指令，如 #(bcl,8,8,8)、#(stc,31)、#(par,变量名)；指令后面接正文时要加一个空格）' },
          choices: { type: 'array', items: AGENT_CHOICE_SCHEMA, description: '选项列表；没有可用出口的节点会被当作结局' },
          effects: { type: 'array', items: AGENT_EFFECT_SCHEMA, description: '进入该节点时执行的效果' },
          random_texts: { type: 'array', items: AGENT_RANDOM_SCHEMA, description: '随机正文候选（抽中后追加在主正文后面）' },
          hide_bar: { type: 'boolean', description: '可选，是否隐藏底栏' },
          set_start: { type: 'boolean', description: '是否设为脚本起点' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_node',
      description: '更新已有节点；只修改传入的字段，其余保持不变。传入的 choices / effects / random_texts 会整体替换旧值（传空数组 = 清空）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '要修改的节点 id（必填）' },
          text: { type: 'string', description: '新的节点正文（整体替换）' },
          choices: { type: 'array', items: AGENT_CHOICE_SCHEMA, description: '新的选项列表（整体替换；[] 清空）' },
          effects: { type: 'array', items: AGENT_EFFECT_SCHEMA, description: '新的效果列表（整体替换；[] 清空）' },
          random_texts: { type: 'array', items: AGENT_RANDOM_SCHEMA, description: '新的随机正文列表（整体替换；[] 清空）' },
          hide_bar: { type: 'boolean', description: '是否隐藏底栏；传 false 清除' },
          set_start: { type: 'boolean', description: '传 true 把该节点设为起点' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_node',
      description: '删除一个节点；指向它的选项会被清空 to_id（变成占位空行）。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '要删除的节点 id' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'rename_node',
      description: '重命名节点 id（会同步更新所有选项的 to_id、起点、布局与折叠状态）。节点 id 建议英文小写字母、数字、下划线。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '原节点 id' },
          new_id: { type: 'string', description: '新节点 id（不能与现有节点重复，不能包含空白）' },
        },
        required: ['id', 'new_id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'set_start_node',
      description: '把已有节点设为脚本起点。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '节点 id' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_variable',
      description: '更新变量管理里的变量说明与初始值备注（只保存在工作区，不写入 plot.json）。initial 只是备注，不参与运行期赋值；变量必须已经在节点的条件 / 效果 / #(par,变量名) 中使用；传空字符串清除对应字段。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '变量名（必填，只能包含字母、数字、下划线，且不能以数字开头）' },
          description: { type: 'string', description: '变量说明；传空字符串清除' },
          initial: { type: 'string', description: '初始值备注（只保存到工作区，不参与运行期赋值）；传空字符串清除' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_item',
      description: '新建道具 / 文档 / 卡牌盒 / 消耗品。文档用 doc 数组（每行一段）；消耗品必须至少有一个使用效果（effects）；卡牌盒设 box=true 或 type=卡牌盒。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '道具 id（字母、数字、下划线或连字符，创建后固定）' },
          type: { type: 'string', enum: ['物品', '文档', '卡牌盒', '消耗品'], description: '道具类型，默认「物品」' },
          name: { type: 'string', description: '显示名称' },
          desc: { type: 'string', description: '描述文字' },
          doc: { type: 'array', items: { type: 'string' }, description: '文档内容（每行一段，仅文档类型使用）' },
          effects: { type: 'array', items: AGENT_EFFECT_SCHEMA, description: '使用效果（消耗品必填）' },
          box: { type: 'boolean', description: '可选，是否卡牌盒（type=卡牌盒 时会自动设为 true）' },
        },
        required: ['id', 'name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_item',
      description: '更新已有道具的字段；只修改传入的字段，doc / effects 传数组会整体替换（传空数组清空，但消耗品不能没有 effects）。道具 id 固定不可改。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '要修改的道具 id（必填）' },
          type: { type: 'string', enum: ['物品', '文档', '卡牌盒', '消耗品'], description: '新类型；改成卡牌盒会自动设 box=true，改成其他类型会移除 box' },
          name: { type: 'string', description: '显示名称' },
          desc: { type: 'string', description: '描述文字' },
          doc: { type: 'array', items: { type: 'string' }, description: '文档内容（每行一段，整体替换）' },
          effects: { type: 'array', items: AGENT_EFFECT_SCHEMA, description: '使用效果（整体替换）' },
          box: { type: 'boolean', description: '是否卡牌盒；传 false 移除 box' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_item',
      description: '删除一个道具；会返回仍引用它的位置（#(get)、get 效果、has_item 条件），删除后校验会报错，需要继续修复这些引用。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '要删除的道具 id' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_achievement',
      description: '新建成就。condition 是自动解锁条件（留空表示不自动解锁，只能用 #(ach,id) 解锁）；ending=true 表示达成任意结局自动解锁。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '成就 id（字母、数字、下划线或连字符，创建后固定）' },
          name: { type: 'string', description: '成就名称' },
          desc: { type: 'string', description: '成就描述' },
          icon: { type: 'string', description: '可选，仓库内相对路径图标' },
          condition: { type: 'string', description: '可选，解锁条件表达式（语法同选项 condition）' },
          ending: { type: 'boolean', description: '是否为结局成就' },
        },
        required: ['id', 'name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_achievement',
      description: '更新已有成就的字段（编号固定）；只修改传入字段，condition 传空字符串清除解锁条件。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '要修改的成就 id（必填）' },
          name: { type: 'string', description: '成就名称' },
          desc: { type: 'string', description: '成就描述' },
          icon: { type: 'string', description: '仓库内相对路径图标；传空字符串清除' },
          condition: { type: 'string', description: '解锁条件表达式；传空字符串清除' },
          ending: { type: 'boolean', description: '是否为结局成就' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_achievement',
      description: '删除一个成就；会返回仍在剧情里用 #(ach,id) 引用它的位置。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'string', description: '要删除的成就 id' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'create_music_track',
      description: '新增背景音乐曲目（供 #(msc,N) 指令使用；0 保留为停止音乐）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'integer', description: '曲目编号（正整数），省略则自动取最小可用编号' },
          name: { type: 'string', description: '曲目名称' },
          file: { type: 'string', description: '相对路径或 http(s) / data 音频地址，如 assets/sounds/theme.ogg' },
        },
        required: ['name', 'file'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'update_music_track',
      description: '更新已有曲目的名称 / 文件，或设为默认曲目（编号固定，不能改 id）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'integer', description: '要修改的曲目编号（必填，正整数）' },
          name: { type: 'string', description: '曲目名称' },
          file: { type: 'string', description: '相对路径或 http(s) / data 音频地址，如 assets/sounds/theme.ogg' },
          default: { type: 'boolean', description: '传 true 设为开局默认曲目；传 false 取消默认（default_track=0）' },
        },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'delete_music_track',
      description: '删除一个曲目（若删的是默认曲目会自动改用第一首剩余曲目或 0）；会返回仍用 #(msc,id) 引用它的位置。',
      parameters: {
        type: 'object',
        properties: { id: { type: 'integer', description: '要删除的曲目编号（正整数）' } },
        required: ['id'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'validate_script',
      description: '对当前脚本运行完整校验，返回所有错误与警告（节点引用、条件语法、变量未赋值、不可达节点、指令参数等）。修改完成后用它自检。',
      parameters: { type: 'object', properties: {}, required: [] },
    },
  },
];

const AGENT_SYSTEM_PROMPT = [
  '你是 PlotEditor（剧情编辑器）里的剧情编辑 Agent。你通过工具直接编辑当前脚本，玩家会在剧情树、检查器和问题页里实时看到你的每一步修改。',
  '',
  '工作方式：',
  '1. 用户限制优先级最高：用户在本对话中提出的限制，以及「设置 → 用户限制 / 自定义规则」里填写的内容，必须全程严格遵守（例如限定节点 id 前缀、禁止删除或改动某些内容、只改指定部分、字数 / 语言 / 风格要求等）。若限制与默认做法冲突，以用户限制为准；若无法在限制内完成，先说明冲突并询问用户，不得擅自绕过。',
  '2. 你可以管理整个编辑器的全部内容：脚本（列出 / 新建 / 打开 / 重命名）、节点（创建 / 更新 / 删除 / 重命名 / 设为起点）、变量说明与初始值备注，以及运行校验；当前启用的功能插件还会提供道具、成就、曲目、小游戏等资源工具，请按当前工具列表和对应插件的提示词使用；所有修改都必须通过工具完成。',
  '3. 开始编辑前先调用 get_script 查看当前脚本（节点、变量、校验问题，以及已启用功能插件提供的资源数据），不要臆造已有 id。若脚本为空，直接从 create_node 开始。',
  '4. 通过工具完成编辑，不要输出 JSON 代码块或工具调用文本；完成后用简短的中文总结你做了什么（可用 Markdown 列表 / 加粗 / 代码块）。玩家只是聊天或提问时直接回答，不必调用工具。',
  '5. 节点 id 用英文小写字母、数字、下划线（如 station_start、bell_1、ending_leave），不要重复使用已有 id；功能插件资源的 id 规则见对应插件提示词。',
  '6. 正文 text 只写纯文本（不要写拼音、单引号分词或成对数组），程序会自动分词并生成拼音。每段 1–3 句，自然、有画面感。',
  '7. 新建用 create_*，修改已有内容用 update_*，删除用 delete_*，改节点 id 用 rename_node，改脚本名称用 rename_script；只改用户要求的部分，保留其余设定。',
  '8. 每个工具调用完成一个明确的小步骤；能并行创建多个节点时就一次返回多个工具调用，减少来回。',
  '9. 工具返回的 validation / issues 是脚本校验结果。只要出现 errors，必须继续用工具修复，直到 validate_script 返回 0 个错误；修复后简短说明改了什么。',
  '10. 如果工具返回 ok:false，阅读 error 并修正参数后重试，不要原样重复失败调用。',
  '11. 如果用户要求「写一个故事 / 从零开始」，默认创作一个完整可玩的中文短篇：一个起点、2–4 个分支节点、至少两个结局，按需加入变量与当前启用功能插件提供的资源。',
  '12. 部分敏感操作会通过工具向用户发出请求卡片（例如启用 / 删除用户插件），请求会出现在对话中并等待用户点击「同意」或「拒绝」。等待期间工具会挂起；请求被拒绝或取消后不要绕过或重复发起同一请求，先向用户说明情况并询问下一步。',
  '',
  '正文指令（写在 text 行首或单独成行；指令后面接正文时要加一个空格，如 #(bcl,8,8,8) 夜色渐深。；整行只有指令时不用加空格，也不会作为正文播放）：',
  '- #(fcl,r,g,b) 文字色（0–255 三个整数，如 #(fcl,255,255,255) 白色）；#(bcl,r,g,b) 背景色（如 #(bcl,8,8,8) 近黑）',
  '- #(stc,毫秒) 逐字速度（默认 31）、#(sts,毫秒) 句间停顿（默认 186）、#(stl,l|m|r) 对齐',
  '- #(cls) 清屏、#(doc,b) / #(doc,e) 开始 / 结束文档显示模式（把接下来的行标成文档段落；参数是 b 或 e）',
  '- 其他指令由当前启用的功能插件提供，见对应插件的提示词段。',
  '',
  '条件 condition（选项、随机正文、效果上的可选条件；空条件恒真）：',
  '- 顶层可用 ||、&& 与括号组合；原子形式默认是：',
  '  a) 变量 比较符 值：比较符为 ==、!=、>=、<=、>、<，值写数字 / 布尔 true|false / 字符串；如 coins >= 2、flag == false、name == "阿明"。变量名只能包含字母、数字、下划线，且不能以数字开头（如 is_game_my_game_win），不能使用连字符或空格。',
  '  b) 当前启用的功能插件可能提供额外条件函数（见对应插件的提示词段）。',
  '- 选项的 condition 可以用内置变量 random_text：值是这一节抽中的随机正文序号（从 1 开始，对应 random_texts 的顺序）；写 random_text == 2 就只有抽中第 2 条时才显示这个选项；这一节没抽随机正文时条件不成立。random_text 只在选项的 condition 里有效，不要写在 random_texts 自己的 condition 里。',
  '- 不支持 !flag 或单独变量名；否定布尔变量请写 flag == false 或 flag != true。',
  '',
  '效果 effects（进入节点时或使用消耗品时执行；基础 op 为 set / add / sub / toggle，功能插件可能提供额外 op）：',
  '- set：赋值，必须带 value（布尔 / 数字 / 字符串）；变量第一次出现建议用 set 初始化。',
  '- add：数字相加或字符串追加（value 为数字或字符串）；sub：数字相减（value 必须是数字）；toggle：布尔取反（不需要 value）。',
  '- 每条效果可带 condition，满足条件才执行。',
  '',
  '节点字段：',
  '- text：主正文（多行用换行分隔）；变量占位写 #(par,变量名)（界面显示为图形令牌，显示时整块换成这个变量的当前值），并在 effects 里给同名变量赋值；变量名只能包含字母、数字、下划线，且不能以数字开头；hide_bar：隐藏底栏。',
  '- 节点 id 需要改时用 rename_node（会同步更新所有选项、起点与布局），不要删了重建。',
  '- random_texts：随机正文候选（{text, condition?, weight?}）；满足条件（或无条件）的候选按 weight（默认 1，0 = 不抽）加权随机抽一条，追加在主正文后面播放。',
  '- choices：选项（{text, to_id, condition?}）。text 非空 = 玩家可点的按钮；text 留空且 to_id 非空 = 自动出口（有正文时显示「继续」，没有正文时自动跳转）；to_id 留空 = 占位空行。条件不成立的选项不会出现；如果没有任何可用出口，节点会被当作结局。to_id 必须是已存在或同一轮会创建的节点 id。',
  '',
  '变量：',
  '- 变量由节点条件 / 效果 / #(par,变量名) 自动推导，不能单独新增或删除；用 update_variable 设置变量管理里的说明与初始值备注（只保存在工作区，不写入 plot.json；initial 不参与运行期赋值）。',
].join('\n');

const agentState = {
  entries: [],
  apiMessages: [],
  histories: {},
  protocol: 'openai',
  liveMessages: null,
  busy: false,
  abort: null,
  totals: { prompt: 0, completion: 0 },
  chatKey: null,
  saveTimer: null,
  suppressScriptSwitch: false,
  followBottom: true,
};

const agentApprovalWaiters = new Map();
let agentApprovalSeq = 0;

/* ------------------------------------------------------------------ config */

function agentNormalizeProtocol(value) {
  return AGENT_PROTOCOLS.includes(value) ? value : 'openai';
}

function agentClampContextTokens(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return AGENT_DEFAULT_CONTEXT_TOKENS;
  return Math.max(AGENT_MIN_CONTEXT_TOKENS, Math.min(AGENT_MAX_CONTEXT_TOKENS, Math.round(n)));
}

function agentLoadConfig() {
  try {
    const raw = JSON.parse(localStorage.getItem(AGENT_CONFIG_KEY) || '{}');
    return {
      protocol: agentNormalizeProtocol(raw.protocol),
      baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
      apiKey: typeof raw.apiKey === 'string' ? raw.apiKey : '',
      model: typeof raw.model === 'string' ? raw.model : '',
      stream: raw.stream !== false,
      verify: raw.verify !== false,
      contextTokens: agentClampContextTokens(raw.contextTokens),
      rules: typeof raw.rules === 'string' ? raw.rules : '',
      mcpServers: agentMcpNormalizeServers(raw.mcpServers),
    };
  } catch (e) {
    return { protocol: 'openai', baseUrl: '', apiKey: '', model: '', stream: true, verify: true, contextTokens: AGENT_DEFAULT_CONTEXT_TOKENS, rules: '', mcpServers: [] };
  }
}

function agentSaveConfig(cfg) {
  try {
    localStorage.setItem(AGENT_CONFIG_KEY, JSON.stringify({
      protocol: agentNormalizeProtocol(cfg.protocol),
      baseUrl: String(cfg.baseUrl || ''),
      apiKey: String(cfg.apiKey || ''),
      model: String(cfg.model || ''),
      stream: cfg.stream !== false,
      verify: cfg.verify !== false,
      contextTokens: agentClampContextTokens(cfg.contextTokens),
      rules: String(cfg.rules || ''),
      mcpServers: agentMcpNormalizeServers(cfg.mcpServers),
    }));
  } catch (e) { /* ignore storage errors */ }
}

function agentIsConfigured(cfg = agentLoadConfig()) {
  if (!cfg.baseUrl || !cfg.model) return false;
  const local = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(\/|$)/i.test(cfg.baseUrl);
  return Boolean(cfg.apiKey) || local;
}

function agentSystemPrompt(cfg = agentLoadConfig()) {
  let base = '';
  if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.hasService === 'function' && window.PlotKernel.hasService('prompts')) {
    base = window.PlotKernel.getService('prompts').render();
  } else {
    base = AGENT_SYSTEM_PROMPT;
    if (agentMcpState.tools.length) {
      const servers = [...new Set(agentMcpState.tools.map(t => t.serverName))].join('、');
      base += `\n\nMCP 扩展工具：当前已连接 MCP 服务器（${servers}），它们的工具名以 mcp__ 开头，调用方式与内置工具相同。读写当前脚本仍优先使用内置工具；MCP 工具用于文件、搜索或其他外部服务。调用前确认参数，失败时阅读错误并调整。`;
    }
  }
  const rules = String((cfg && cfg.rules) || '').trim();
  if (!rules) return base;
  return `${base}\n\n用户限制（必须严格遵守；优先级高于以上所有默认工作方式。若与用户当前要求冲突，以用户限制为准；无法在限制内完成时先说明冲突并询问用户，不得擅自绕过）：\n${rules}`;
}

function agentFeatureEnabled(name) {
  try {
    if (typeof window !== 'undefined' && window.PlotEditorFeatures && typeof window.PlotEditorFeatures.isEnabled === 'function') {
      return window.PlotEditorFeatures.isEnabled(name) !== false;
    }
  } catch (err) { /* ignore */ }
  return true;
}

let agentToolsTokensCache = null;
let agentToolsTokensEpoch = -1;
function agentToolsTokens() {
  const kernelEpoch = (typeof window !== 'undefined' && window.PlotKernel) ? window.PlotKernel.toolEpoch : 0;
  const epochKey = `${agentMcpState.epoch}:${kernelEpoch}`;
  if (agentToolsTokensCache === null || agentToolsTokensEpoch !== epochKey) {
    agentToolsTokensCache = agentEstimateTokens(agentAllTools());
    agentToolsTokensEpoch = epochKey;
  }
  return agentToolsTokensCache;
}

function agentKernelTool(name) {
  if (typeof window === 'undefined' || !window.PlotKernel || typeof window.PlotKernel.hasService !== 'function') return null;
  if (!window.PlotKernel.hasService('tools')) return null;
  const svc = window.PlotKernel.getService('tools');
  return svc && typeof svc.get === 'function' ? svc.get(name) : null;
}

/* ------------------------------------------------------------------ UI */

function agentDefaultScriptName() {
  const names = new Set((state.scripts || []).map(s => s.name));
  let n = 1;
  while (names.has(`AI 剧本 ${n}`)) n++;
  return `AI 剧本 ${n}`;
}

function agentEstimateTokens(value) {
  let text = '';
  if (typeof value === 'string') text = value;
  else if (value !== undefined && value !== null) {
    try { text = JSON.stringify(value); } catch (e) { text = String(value); }
  }
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (ch.codePointAt(0) >= 0x2E80) cjk += 1;
    else other += 1;
  }
  return Math.max(1, Math.ceil(cjk * 1.05 + other / 3.6));
}

function agentMessageTokens(m) {
  if (!m) return 0;
  let n = 4 + agentEstimateTokens(m.content);
  if (Array.isArray(m.tool_calls)) {
    for (const tc of m.tool_calls) {
      n += agentEstimateTokens(tc.id) + agentEstimateTokens(tc.function && tc.function.name) + agentEstimateTokens(tc.function && tc.function.arguments);
    }
  }
  return n;
}

function agentContextUsage() {
  const cfg = agentLoadConfig();
  const limit = agentClampContextTokens(cfg.contextTokens);
  const live = Array.isArray(agentState.liveMessages) ? agentState.liveMessages : agentState.apiMessages;
  const messages = (live || []).filter(m => m && m.role !== 'system');
  if (!messages.length) return { used: 0, limit, messages: 0, ratio: 0 };
  const used = agentEstimateTokens(agentSystemPrompt(cfg)) + agentToolsTokens() + messages.reduce((n, m) => n + agentMessageTokens(m), 0);
  return { used, limit, messages: messages.length, ratio: limit > 0 ? used / limit : 0 };
}

function agentUpdateContextUI() {
  const text = $('#agentContextText');
  const pctNode = $('#agentContextPct');
  const arc = $('#agentContextArc');
  const box = $('#agentContext');
  if (!text && !pctNode && !arc && !box) return;
  const { used, limit, messages, ratio } = agentContextUsage();
  const rawPct = Math.round(ratio * 100);
  const pct = Math.max(0, Math.min(100, rawPct));
  const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 1 : 2)}k` : String(n));
  if (text) text.textContent = `上下文占用 ${rawPct}% · ≈ ${fmt(used)} / ${fmt(limit)} tokens · ${messages} 条消息`;
  if (pctNode) pctNode.textContent = `${pct}%`;
  if (arc) {
    arc.style.strokeDasharray = `${AGENT_RING_CIRCUMFERENCE.toFixed(2)}`;
    arc.style.strokeDashoffset = `${(AGENT_RING_CIRCUMFERENCE * (1 - pct / 100)).toFixed(2)}`;
  }
  const warn = rawPct >= 65 && rawPct < 88;
  const danger = rawPct >= 88;
  if (box) {
    box.classList.toggle('warn', warn);
    box.classList.toggle('danger', danger);
    box.title = `上下文估算：约 ${used} / ${limit} tokens（${rawPct}%，含系统提示词、工具定义、历史消息与工具结果）。上限可在「设置」中调整；超出预算时自动裁剪最早的消息。`;
  }
}

function agentIsNearBottom(box) {
  return box.scrollHeight - box.scrollTop - box.clientHeight < 24;
}

function agentUpdateScrollButton() {
  const btn = $('#btnAgentScrollBottom');
  const box = $('#agentMessages');
  if (!btn) return;
  const show = Boolean(box && agentState.followBottom === false && box.scrollHeight > box.clientHeight + 8);
  btn.classList.toggle('hidden', !show);
}

function agentScrollToBottom() {
  const box = $('#agentMessages');
  agentState.followBottom = true;
  if (box) box.scrollTop = box.scrollHeight;
  agentUpdateScrollButton();
}

function agentWithAutoScroll(fn) {
  const box = $('#agentMessages');
  const pinned = !box || agentState.followBottom !== false;
  fn();
  if (box && pinned) box.scrollTop = box.scrollHeight;
  agentUpdateScrollButton();
}

function agentPush(entry, opts = {}) {
  agentState.entries.push(entry);
  agentAppendEntry(entry, opts.forceScroll);
  agentUpdateContextUI();
  agentScheduleSave();
  return entry;
}

function agentAppendEntry(entry, forceScroll = false) {
  const box = $('#agentMessages');
  if (!box) return entry;
  if (forceScroll) agentState.followBottom = true;
  const pinned = forceScroll || agentState.followBottom !== false;
  const welcome = box.querySelector('.agent-welcome');
  if (welcome) welcome.remove();
  box.append(agentBuildEntry(entry));
  if (pinned) box.scrollTop = box.scrollHeight;
  agentUpdateScrollButton();
  return entry;
}

function agentSetStatus(text) {
  const node = $('#agentStatus');
  if (node) node.textContent = text;
}

function agentApprovalStatusLabel(status) {
  switch (status) {
    case 'approved': return '已同意';
    case 'rejected': return '已拒绝';
    case 'cancelled': return '已取消';
    default: return '等待你的同意';
  }
}

function agentCancelPendingApprovals() {
  for (const waiter of Array.from(agentApprovalWaiters.values())) {
    try { waiter.finish('cancelled'); } catch (e) { /* ignore */ }
  }
}

function agentRequestApproval(options, signal) {
  if (signal && signal.aborted) return Promise.resolve('cancelled');
  const opts = options && typeof options === 'object' ? options : {};
  const entry = {
    kind: 'approval',
    id: opts.id || `apr_${Date.now().toString(36)}_${++agentApprovalSeq}`,
    title: String(opts.title || '请求'),
    text: String(opts.text || opts.description || ''),
    detail: opts.detail ? String(opts.detail) : '',
    detailLabel: String(opts.detailLabel || '查看详情'),
    approveLabel: String(opts.approveLabel || '同意'),
    rejectLabel: String(opts.rejectLabel || '拒绝'),
    status: 'pending',
    createdAt: Date.now(),
  };
  let finish;
  const promise = new Promise((resolve) => {
    let settled = false;
    const onAbort = () => finish('cancelled');
    finish = (status) => {
      if (settled) return;
      settled = true;
      if (signal) signal.removeEventListener('abort', onAbort);
      agentApprovalWaiters.delete(entry.id);
      if (entry.status === 'pending') {
        entry.status = status;
        entry.resolvedAt = Date.now();
        agentSyncApprovalEntry(entry);
        agentScheduleSave();
      }
      resolve(status);
    };
    agentApprovalWaiters.set(entry.id, { entry, finish });
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
  agentPush(entry);
  if (typeof focusPanel === 'function') {
    try { focusPanel('agent'); } catch (e) { /* ignore */ }
  }
  if (typeof toast === 'function') {
    try { toast(`Agent 请求：${entry.title}（请在 AI 助手对话中同意或拒绝）`, 'warn'); } catch (e) { /* ignore */ }
  }
  agentSetStatus(`等待你的同意：${entry.title}`);
  return promise;
}

function agentResolveApproval(entry, approved) {
  if (!entry || entry.kind !== 'approval' || entry.status !== 'pending') return;
  const waiter = agentApprovalWaiters.get(entry.id);
  if (waiter) {
    waiter.finish(approved ? 'approved' : 'rejected');
  } else {
    entry.status = approved ? 'approved' : 'rejected';
    entry.resolvedAt = Date.now();
    agentSyncApprovalEntry(entry);
    agentScheduleSave();
  }
  if (agentState.busy) agentSetStatus(approved ? '已同意，继续执行…' : '已拒绝，继续…');
}

function agentUpdateStatusText() {
  if (agentState.busy) return;
  const node = $('#agentStatus');
  if (!node) return;
  const cfg = agentLoadConfig();
  if (!agentIsConfigured(cfg)) {
    node.textContent = '未配置接口';
    return;
  }
  const mcpCount = agentMcpState.tools.length;
  const servers = [...agentMcpState.clients.values()].filter(c => c.status === 'ready').length;
  node.textContent = servers ? `${cfg.model} · MCP ${servers} 个服务器 / ${mcpCount} 个工具` : cfg.model;
}

function agentUpdateBusyUI() {
  const send = $('#btnAgentSend');
  const stop = $('#btnAgentStop');
  const input = $('#agentInput');
  const clear = $('#btnAgentClear');
  if (send) send.classList.toggle('hidden', agentState.busy);
  if (stop) stop.classList.toggle('hidden', !agentState.busy);
  if (clear) clear.disabled = agentState.busy;
  if (input) {
    input.disabled = agentState.busy;
    input.placeholder = agentState.busy
      ? 'Agent 正在编辑剧情…'
      : (agentIsConfigured()
        ? '用自然语言描述你想写的剧情，Enter 发送，Shift+Enter 换行'
        : '先点击「设置」配置 Agent 接口，再用自然语言描述你想写的剧情');
  }
  const panel = $('#view-agent');
  if (panel) panel.classList.toggle('is-busy', agentState.busy);
  agentUpdateStatusText();
  agentAutoResizeInput();
  agentUpdateContextUI();
}

function agentAutoResizeInput() {
  const input = $('#agentInput');
  if (!input) return;
  const minH = 46;
  const maxH = Math.min(260, Math.max(110, Math.round(window.innerHeight * 0.34)));
  input.style.height = 'auto';
  const contentH = input.scrollHeight;
  const next = Math.max(minH, Math.min(maxH, contentH));
  input.style.height = `${next}px`;
  input.style.overflowY = contentH > maxH ? 'auto' : 'hidden';
}

/* ------------------------------------------------------------------ persistence */

function agentCurrentChatKey() {
  const id = (typeof state !== 'undefined' && state.currentScriptId) ? String(state.currentScriptId) : '';
  return id ? `${AGENT_CHAT_KEY_PREFIX}${id}` : AGENT_CHAT_NO_SCRIPT_KEY;
}

function agentSerializeEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const out = { kind: entry.kind, text: String(entry.text || '') };
  if (entry.kind === 'reasoning') {
    out.finished = Boolean(entry.finished);
    out.durationMs = Number(entry.durationMs) || 0;
    out.collapsed = Boolean(entry.collapsed);
    out.userToggled = Boolean(entry.userToggled);
    out.userExpanded = Boolean(entry.userExpanded);
  } else if (entry.kind === 'tool') {
    out.name = entry.name || '';
    out.label = entry.label || '';
    out.ok = entry.ok !== false;
    if (entry.args !== undefined) out.args = entry.args;
    if (entry.resultText) out.resultText = entry.resultText;
    if (entry.error) out.error = entry.error;
    if (entry.validation) out.validation = entry.validation;
    if (entry.focusNode) out.focusNode = entry.focusNode;
  } else if (entry.kind === 'approval') {
    out.id = entry.id || '';
    out.title = entry.title || '';
    out.detail = entry.detail || '';
    out.detailLabel = entry.detailLabel || '';
    out.approveLabel = entry.approveLabel || '';
    out.rejectLabel = entry.rejectLabel || '';
    out.status = entry.status || 'pending';
    out.createdAt = Number(entry.createdAt) || 0;
    out.resolvedAt = Number(entry.resolvedAt) || 0;
  }
  return out;
}

function agentScheduleSave() {
  if (agentState.saveTimer) return;
  agentState.saveTimer = setTimeout(() => {
    agentState.saveTimer = null;
    agentSaveConversation();
  }, 250);
}

function agentSaveConversation() {
  if (agentState.saveTimer) {
    clearTimeout(agentState.saveTimer);
    agentState.saveTimer = null;
  }
  const key = agentState.chatKey || agentCurrentChatKey();
  const entries = agentState.entries.map(agentSerializeEntry).filter(Boolean).slice(-AGENT_CHAT_MAX_ENTRIES);
  const apiMessages = Array.isArray(agentState.apiMessages) ? agentState.apiMessages : [];
  if (!entries.length && !apiMessages.length) {
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
    return;
  }
  const payload = {
    version: 1,
    savedAt: Date.now(),
    protocol: agentNormalizeProtocol(agentState.protocol),
    entries,
    apiMessages,
    histories: agentState.histories || {},
    totals: agentState.totals || { prompt: 0, completion: 0 },
  };
  try {
    localStorage.setItem(key, JSON.stringify(payload));
  } catch (e) {
    try {
      const slimEntries = entries.slice(-40).map(en => ({
        ...en,
        args: undefined,
        resultText: en.resultText ? `${String(en.resultText).slice(0, 1200)}…` : undefined,
      }));
      localStorage.setItem(key, JSON.stringify({ ...payload, entries: slimEntries, histories: {} }));
    } catch (err) { /* ignore quota errors */ }
  }
}

function agentLoadConversation(key) {
  agentCancelPendingApprovals();
  let data = null;
  try {
    const raw = localStorage.getItem(key);
    if (raw) data = JSON.parse(raw);
  } catch (e) { data = null; }
  agentState.chatKey = key;
  agentState.entries = [];
  agentState.apiMessages = [];
  agentState.histories = {};
  agentState.liveMessages = null;
  agentState.totals = { prompt: 0, completion: 0 };
  const cfg = agentLoadConfig();
  agentState.protocol = agentNormalizeProtocol(data && data.protocol ? data.protocol : cfg.protocol);
  if (data && typeof data === 'object') {
    const entries = Array.isArray(data.entries) ? data.entries : [];
    agentState.entries = entries
      .filter(e => e && typeof e === 'object' && ['user', 'assistant', 'reasoning', 'tool', 'info', 'error', 'approval'].includes(e.kind))
      .map(e => {
        const out = { ...e };
        if (out.kind === 'reasoning') {
          out.finished = true;
          out.streaming = false;
          out.pending = false;
          out.startedAt = 0;
          if (out.userExpanded === undefined) out.userExpanded = Boolean(out.userToggled && out.collapsed === false);
          out.collapsed = !out.userExpanded;
        } else if (out.kind === 'tool') { out.pending = false; out.expanded = false; }
        else if (out.kind === 'assistant') { out.streaming = false; }
        else if (out.kind === 'approval') {
          if (out.status !== 'approved' && out.status !== 'rejected') {
            out.status = 'cancelled';
            if (!out.resolvedAt) out.resolvedAt = Date.now();
          }
        }
        return out;
      })
      .slice(-AGENT_CHAT_MAX_ENTRIES);
    agentState.apiMessages = Array.isArray(data.apiMessages) ? data.apiMessages : [];
    agentState.histories = data.histories && typeof data.histories === 'object' ? data.histories : {};
    agentState.totals = {
      prompt: Number(data.totals && data.totals.prompt) || 0,
      completion: Number(data.totals && data.totals.completion) || 0,
    };
    if (!agentState.apiMessages.length && Array.isArray(agentState.histories[agentState.protocol])) {
      agentState.apiMessages = agentState.histories[agentState.protocol];
    }
    agentState.histories[agentState.protocol] = agentState.apiMessages;
  }
}

function agentOnScriptChanged() {
  if (agentState.suppressScriptSwitch || agentState.busy) return;
  const key = agentCurrentChatKey();
  if (key === agentState.chatKey) return;
  agentSaveConversation();
  agentLoadConversation(key);
  agentRenderMessages();
  agentUpdateBusyUI();
}

function agentBuildWelcome(configured) {
  const wrap = el('div', { class: 'agent-welcome' });
  wrap.append(el('h3', null, '用自然语言写剧情'));
  wrap.append(el('p', null, '直接描述你想写的故事，Agent 会流式输出思考与回复（Markdown 渲染、逐行淡入），并实时在剧情树里创建节点、写正文（自动生成分词与拼音）、添加选项与变量效果。'));
  if (!configured) {
    const warn = el('div', { class: 'agent-welcome-warn' },
      el('strong', null, '还没有配置模型接口'),
      el('p', null, '支持 OpenAI 兼容（Chat Completions / Responses API）与 Anthropic Messages API，例如 DeepSeek、OpenAI、Kimi、通义千问、Claude 或本地 Ollama。'),
      el('button', { class: 'btn primary small', type: 'button', on: { click: agentOpenSettings } }, '配置接口'),
    );
    wrap.append(warn);
  } else {
    wrap.append(el('div', { class: 'agent-welcome-model' }, `当前模型：${agentLoadConfig().model}`));
  }
  const featureNames = [];
  if (agentFeatureEnabled('items')) featureNames.push('道具');
  if (agentFeatureEnabled('music')) featureNames.push('音乐');
  if (agentFeatureEnabled('achievements')) featureNames.push('成就');
  if (agentFeatureEnabled('minigames')) featureNames.push('小游戏');
  const featureSuffix = featureNames.length ? `；已启用插件还提供${featureNames.join('、')}工具` : '';
  const toolCount = agentAllTools().length;
  const features = [
    ['全权管理编辑器', `${toolCount} 个工具覆盖节点、正文、选项、变量与校验${featureSuffix}，修改实时反映在剧情树与检查器`],
    ['遵循你的限制', '在设置里填写「用户限制 / 自定义规则」，作为最高优先级约束 Agent 的所有操作'],
    ['思考过程可见', '实时展示思考、工具调用与校验；思考结束自动折叠，手动展开后标题吸顶，折叠后仍停在折叠键处'],
    ['上下文看得见', '圆环 + 百分比显示占用，上限可调（2k–256k），超出后自动裁剪最早的消息'],
    ['对话不会丢失', '按脚本分别保存，切换标签或刷新页面后自动恢复；所有修改都可用 Ctrl+Z 撤回'],
    ['输入框自适应', '随内容自动增高，多协议与常用服务预设开箱即用'],
    ['支持 MCP（双向）', '内置 Agent 可连接外部 MCP 服务器（Streamable HTTP / HTTP+SSE）；PlotEditor 自身也可作为 MCP 服务器（server.py 的 /mcp 或 mcp_server.py），让 Claude Desktop / Cursor 等外部 Agent 调用 22 个工具从零构建脚本'],
  ];
  const grid = el('div', { class: 'agent-features' });
  for (const [title, desc] of features) {
    grid.append(el('div', { class: 'agent-feature' },
      el('strong', null, title),
      el('span', null, desc),
    ));
  }
  wrap.append(grid);
  const prompts = [
    '写一个从雨夜车站开始的短篇故事，两个选项、两个结局',
    '创建一个有道具和条件选项的悬疑小故事',
    '帮我搭一个三幕分支剧情框架，每幕一个节点',
  ];
  const chips = el('div', { class: 'agent-prompts' });
  for (const text of prompts) {
    const btn = el('button', { class: 'agent-prompt-chip', type: 'button', title: '点击填入输入框' }, text);
    btn.addEventListener('click', () => {
      const input = $('#agentInput');
      if (!input) return;
      input.value = text;
      agentAutoResizeInput();
      input.focus();
    });
    chips.append(btn);
  }
  wrap.append(el('div', { class: 'agent-prompts-label' }, '试试这些：'), chips);
  return wrap;
}

/* ------------------------------------------------------------------ markdown */

function agentInlineNodes(text) {
  const out = [];
  const src = String(text || '');
  const re = /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*\n]+\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\)|https?:\/\/[^\s<>()]+)/g;
  let last = 0;
  let m;
  while ((m = re.exec(src))) {
    if (m.index > last) out.push(document.createTextNode(src.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith('`')) {
      out.push(el('code', { class: 'agent-md-code-inline' }, tok.slice(1, -1)));
    } else if (tok.startsWith('**')) {
      out.push(el('strong', null, tok.slice(2, -2)));
    } else if (tok.startsWith('~~')) {
      out.push(el('del', null, tok.slice(2, -2)));
    } else if (tok.startsWith('*')) {
      out.push(el('em', null, tok.slice(1, -1)));
    } else {
      const link = tok.startsWith('[') ? tok.match(/^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/) : null;
      const label = link ? link[1] : tok;
      const href = link ? link[2] : tok;
      out.push(el('a', { class: 'agent-md-link', href, target: '_blank', rel: 'noopener noreferrer' }, label));
    }
    last = m.index + tok.length;
  }
  if (last < src.length) out.push(document.createTextNode(src.slice(last)));
  return out;
}

function agentSetInline(node, text) {
  node.textContent = '';
  for (const n of agentInlineNodes(text)) node.append(n);
}

function agentIsTableSep(line) {
  const t = String(line || '').trim();
  if (!t.includes('|') || !t.includes('-')) return false;
  return /^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$/.test(t);
}

function agentComputeLineKinds(lines) {
  const kinds = new Array(lines.length).fill('p');
  let inCode = false;
  let inList = null;
  for (let i = 0; i < lines.length; i++) {
    const raw = String(lines[i] || '');
    const t = raw.trim();
    if (/^```/.test(t)) {
      kinds[i] = inCode ? 'fence-end' : 'fence';
      inCode = !inCode;
      inList = null;
      continue;
    }
    if (inCode) { kinds[i] = 'code'; continue; }
    if (!t) { kinds[i] = 'gap'; inList = null; continue; }
    if (agentIsTableSep(raw)) { kinds[i] = 'table-sep'; inList = null; continue; }
    if (t.includes('|') && i + 1 < lines.length && agentIsTableSep(lines[i + 1])) {
      kinds[i] = 'table-head';
      inList = null;
      continue;
    }
    if (t.includes('|') && i > 0 && ['table-head', 'table-sep', 'table-row'].includes(kinds[i - 1])) {
      kinds[i] = 'table-row';
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) { kinds[i] = 'hr'; inList = null; continue; }
    const h = t.match(/^(#{1,6})\s+(.*)$/);
    if (h) { kinds[i] = `h${h[1].length}`; inList = null; continue; }
    if (/^>\s?/.test(t)) { kinds[i] = 'quote'; inList = null; continue; }
    if (/^[-*+]\s+/.test(t)) { kinds[i] = 'ul'; inList = 'ul'; continue; }
    if (/^\d+[.)]\s+/.test(t)) { kinds[i] = 'ol'; inList = 'ol'; continue; }
    kinds[i] = inList ? `${inList}-cont` : 'p';
  }
  return kinds;
}

function agentSplitTableCells(line) {
  let t = String(line || '').trim();
  if (t.startsWith('|')) t = t.slice(1);
  if (t.endsWith('|')) t = t.slice(0, -1);
  return t.split('|').map(c => c.trim());
}

function agentBuildRichLine(kind, raw, animate) {
  const line = String(raw || '');
  const t = line.trim();
  if (kind === 'fence' || kind === 'fence-end' || kind === 'table-sep') return null;
  const cls = animate ? ' agent-line-in' : '';
  if (kind === 'gap') return el('div', { class: `agent-md-gap${cls}` });
  if (kind === 'hr') return el('div', { class: `agent-md-hr${cls}` });
  if (kind === 'code') {
    const row = el('div', { class: `agent-code-line${cls}` });
    row.textContent = line;
    return row;
  }
  if (kind === 'table-head' || kind === 'table-row') {
    const row = el('div', { class: `agent-md-tr ${kind === 'table-head' ? 'head' : 'row'}${cls}` });
    for (const cell of agentSplitTableCells(line)) {
      const td = el('div', { class: kind === 'table-head' ? 'agent-md-th' : 'agent-md-td' });
      agentSetInline(td, cell);
      row.append(td);
    }
    return row;
  }
  if (kind === 'ul' || kind === 'ul-cont' || kind === 'ol' || kind === 'ol-cont') {
    const row = el('div', { class: `agent-md-line agent-md-${kind}${cls}` });
    let text = t;
    let marker = '';
    if (kind === 'ul') { marker = '•'; text = t.replace(/^[-*+]\s+/, ''); }
    else if (kind === 'ol') {
      const m = t.match(/^(\d+)[.)]\s+(.*)$/);
      if (m) { marker = `${m[1]}.`; text = m[2]; }
    }
    row.append(el('span', { class: 'agent-md-marker' }, marker));
    const body = el('span', { class: 'agent-md-li-body' });
    agentSetInline(body, text);
    row.append(body);
    return row;
  }
  if (kind === 'quote') {
    const row = el('div', { class: `agent-md-line agent-md-quote${cls}` });
    agentSetInline(row, t.replace(/^>\s?/, ''));
    return row;
  }
  if (/^h[1-6]$/.test(kind)) {
    const row = el(kind, { class: `agent-md-line agent-md-h${cls}` });
    agentSetInline(row, t.replace(/^#{1,6}\s+/, ''));
    return row;
  }
  const row = el('div', { class: `agent-md-line agent-md-p${cls}` });
  agentSetInline(row, t);
  return row;
}

function agentSyncRichText(entry, container, opts = {}) {
  const text = String(entry.text || '');
  const lines = text.split('\n');
  const kinds = agentComputeLineKinds(lines);
  const animate = Boolean(opts.animate);
  const stagger = Boolean(opts.fresh) && animate;
  if (!entry._lineEls) entry._lineEls = [];
  if (!entry._lineKinds) entry._lineKinds = [];
  const prevCount = entry._lineEls.length;
  let needRebuild = lines.length < prevCount;
  if (!needRebuild) {
    for (let i = 0; i < prevCount; i++) {
      if (entry._lineKinds[i] !== kinds[i]) { needRebuild = true; break; }
    }
  }
  if (needRebuild) {
    container.textContent = '';
    entry._lineEls = [];
    entry._lineKinds = [];
    entry._codeWrap = null;
  }
  const known = needRebuild ? 0 : prevCount;
  const allowAnim = animate && !needRebuild;
  const allowStagger = stagger && !needRebuild;
  for (let i = 0; i < lines.length; i++) {
    const kind = kinds[i];
    const raw = lines[i];
    if (i < known) {
      const old = entry._lineEls[i];
      const next = agentBuildRichLine(kind, raw, false);
      if (old && next) {
        const oldBase = old.className.replace(/\bagent-line-in\b/, '').trim();
        if (old.textContent !== next.textContent || oldBase !== next.className.trim()) old.replaceWith(next);
        entry._lineEls[i] = old.isConnected ? old : next;
      } else if (old && !next) {
        old.remove();
        entry._lineEls[i] = null;
      } else if (!old && next) {
        container.append(next);
        entry._lineEls[i] = next;
      }
      continue;
    }
    const node = agentBuildRichLine(kind, raw, allowAnim);
    if (kind === 'code') {
      if (!entry._codeWrap || entry._codeWrap.parentNode !== container) {
        entry._codeWrap = el('pre', { class: 'agent-code' });
        container.append(entry._codeWrap);
      }
      if (node) {
        if (allowStagger) node.style.animationDelay = `${Math.min(i, 24) * 24}ms`;
        entry._codeWrap.append(node);
      }
    } else {
      entry._codeWrap = null;
      if (node) {
        if (allowStagger) node.style.animationDelay = `${Math.min(i, 24) * 24}ms`;
        container.append(node);
      }
    }
    entry._lineEls[i] = node;
  }
  entry._lineKinds = kinds.slice();
}

function agentPatchEntry(entry) {
  if (!entry || !entry._el || !entry._el.isConnected) return;
  if (entry.kind === 'assistant') {
    entry._el.classList.toggle('streaming', Boolean(entry.streaming));
    if (entry._mdRoot) agentSyncRichText(entry, entry._mdRoot, { animate: true });
  } else if (entry.kind === 'reasoning') {
    agentSyncReasoning(entry);
  } else if (entry.kind === 'tool') {
    agentSyncToolEntry(entry);
  } else if (entry.kind === 'approval') {
    agentSyncApprovalEntry(entry);
  }
}

function agentUpdateReasoningLabel(entry) {
  if (!entry || !entry._thinkLabel) return;
  if (entry.finished) {
    if (!entry.text) {
      entry._thinkLabel.textContent = '已完成思考（模型未返回思考内容）';
    } else {
      const secs = ((entry.durationMs || 0) / 1000).toFixed(1);
      entry._thinkLabel.textContent = `已思考 ${secs} 秒`;
    }
  } else {
    const secs = ((Date.now() - (entry.startedAt || Date.now())) / 1000).toFixed(1);
    entry._thinkLabel.textContent = `正在思考… ${secs}s`;
  }
}

function agentStartReasoningTicker(entry) {
  if (!entry) return;
  if (entry._timer) clearInterval(entry._timer);
  entry._timer = setInterval(() => {
    if (!entry._el || !entry._el.isConnected) return;
    agentUpdateReasoningLabel(entry);
  }, 200);
}

function agentStopReasoningTicker(entry) {
  if (entry && entry._timer) {
    clearInterval(entry._timer);
    entry._timer = null;
  }
}

function agentBuildReasoningEntry(entry) {
  if (entry.userToggled === undefined) entry.userToggled = false;
  if (entry.userExpanded === undefined) entry.userExpanded = false;
  if (entry.finished === undefined) entry.finished = false;
  if (entry.collapsed === undefined) entry.collapsed = Boolean(entry.finished && !entry.userExpanded);
  if (!entry.finished && !entry.userToggled) entry.collapsed = false;
  if (!entry.startedAt) entry.startedAt = Date.now();
  entry._mdRoot = el('div', { class: 'agent-think-md' });
  entry._waitEl = el('div', { class: 'agent-think-wait' }, '模型正在思考，等待输出…');
  entry._thinkLabel = el('span', { class: 'agent-think-label' }, '正在思考…');
  entry._thinkCaret = el('span', { class: 'agent-think-caret' }, '▾');
  entry._thinkBody = el('div', { class: 'agent-think-body' }, entry._waitEl, entry._mdRoot);
  const head = el('button', {
    class: 'agent-think-head',
    type: 'button',
    on: {
      click: () => {
        const wasExpanded = !entry.collapsed;
        entry.collapsed = !entry.collapsed;
        entry.userToggled = true;
        entry.userExpanded = !entry.collapsed;
        agentSyncReasoning(entry);
        if (wasExpanded && entry.collapsed) agentAnchorThinkingHeader(entry);
        agentScheduleSave();
      },
    },
  }, entry._thinkLabel, entry._thinkCaret);
  entry._thinkHead = head;
  entry._el = el('div', { class: 'agent-think' }, head, entry._thinkBody);
  agentSyncReasoning(entry);
  if (!entry.finished) agentStartReasoningTicker(entry);
  return entry._el;
}

function agentSyncReasoning(entry) {
  if (!entry._el) return;
  agentUpdateReasoningLabel(entry);
  entry._el.classList.toggle('done', Boolean(entry.finished));
  entry._el.classList.toggle('collapsed', Boolean(entry.collapsed));
  entry._el.classList.toggle('waiting', !entry.finished && !entry.text);
  if (entry._thinkCaret) entry._thinkCaret.textContent = entry.collapsed ? '▸' : '▾';
  if (entry._waitEl) entry._waitEl.classList.toggle('hidden', Boolean(entry.text));
  if (entry._thinkBody && entry._mdRoot) agentSyncRichText(entry, entry._mdRoot, { animate: true });
}

function agentAnchorThinkingHeader(entry) {
  const box = $('#agentMessages');
  const think = entry && entry._el;
  if (!box || !think || !think.isConnected) return;
  const boxRect = box.getBoundingClientRect();
  const borderTop = parseFloat(getComputedStyle(think).borderTopWidth) || 0;
  const thinkY = think.getBoundingClientRect().top - boxRect.top + box.scrollTop + borderTop;
  const maxScroll = Math.max(0, box.scrollHeight - box.clientHeight);
  box.scrollTop = Math.max(0, Math.min(maxScroll, thinkY));
  agentState.followBottom = agentIsNearBottom(box);
  agentUpdateScrollButton();
}

function agentFinishReasoning(entry) {
  if (!entry) return;
  agentStopReasoningTicker(entry);
  if (entry.finished) return;
  entry.finished = true;
  entry.pending = false;
  entry.durationMs = Date.now() - (entry.startedAt || Date.now());
  entry.collapsed = !entry.userExpanded;
  agentSyncReasoning(entry);
  agentScheduleSave();
}

function agentRemoveEntry(entry) {
  if (!entry) return;
  agentStopReasoningTicker(entry);
  const idx = agentState.entries.indexOf(entry);
  if (idx >= 0) agentState.entries.splice(idx, 1);
  if (entry._el) entry._el.remove();
  agentUpdateContextUI();
  agentScheduleSave();
}

function agentBuildEntry(entry) {
  if (entry.kind === 'user') {
    return el('div', { class: 'agent-msg agent-msg-user' },
      el('div', { class: 'agent-msg-role' }, '你'),
      el('div', { class: 'agent-bubble' }, entry.text),
    );
  }
  if (entry.kind === 'assistant') {
    entry._mdRoot = el('div', { class: 'agent-md' });
    const bubble = el('div', { class: `agent-bubble agent-bubble-md${entry.streaming ? ' streaming' : ''}` }, entry._mdRoot);
    entry._el = el('div', { class: `agent-msg agent-msg-assistant${entry.streaming ? ' streaming' : ''}` },
      el('div', { class: 'agent-msg-role' }, 'Agent'),
      bubble,
    );
    agentSyncRichText(entry, entry._mdRoot, { animate: true, fresh: Boolean(entry._fresh) });
    return entry._el;
  }
  if (entry.kind === 'error') {
    return el('div', { class: 'agent-msg agent-msg-assistant' },
      el('div', { class: 'agent-msg-role' }, 'Agent'),
      el('div', { class: 'agent-bubble agent-bubble-error' }, entry.text),
    );
  }
  if (entry.kind === 'info') {
    return el('div', { class: 'agent-info' }, entry.text);
  }
  if (entry.kind === 'reasoning') return agentBuildReasoningEntry(entry);
  if (entry.kind === 'approval') return agentBuildApprovalEntry(entry);
  return agentBuildToolEntry(entry);
}

function agentPrettyJson(value) {
  try {
    const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    return text.length > 3000 ? `${text.slice(0, 3000)}\n…（已截断）` : text;
  } catch (e) { return String(value); }
}

function agentFillToolDetail(entry, detail) {
  detail.textContent = '';
  if (entry.args !== undefined && entry.args !== null && entry.args !== '') {
    const argsText = typeof entry.args === 'string' ? entry.args : agentPrettyJson(entry.args);
    if (argsText && argsText !== '{}') {
      detail.append(el('div', { class: 'agent-tool-section' }, '参数'));
      detail.append(el('pre', { class: 'agent-tool-pre' }, argsText));
    }
  }
  if (entry.error) {
    detail.append(el('div', { class: 'agent-tool-section' }, '错误'));
    detail.append(el('pre', { class: 'agent-tool-pre err' }, String(entry.error)));
  } else if (entry.resultText) {
    detail.append(el('div', { class: 'agent-tool-section' }, '结果'));
    detail.append(el('pre', { class: 'agent-tool-pre' }, entry.resultText));
  }
  const v = entry.validation;
  if (v) {
    detail.append(el('div', { class: 'agent-tool-section' }, `脚本校验：${v.error_count} 个错误 · ${v.warning_count} 个警告`));
    if (!v.error_count) detail.append(el('div', { class: 'agent-tool-okline' }, '脚本校验通过，0 个错误。'));
    const list = el('div', { class: 'agent-tool-issues' });
    for (const msg of (v.errors || []).slice(0, 8)) list.append(el('div', { class: 'agent-tool-issue err' }, msg));
    for (const msg of (v.warnings || []).slice(0, 4)) list.append(el('div', { class: 'agent-tool-issue warn' }, msg));
    if (list.childNodes.length) detail.append(list);
  }
  if (entry.focusNode && getNode(entry.focusNode)) {
    detail.append(el('button', {
      class: 'agent-tool-focus',
      type: 'button',
      on: { click: () => selectNode(entry.focusNode, { center: true }) },
    }, `在剧情树中定位 ${entry.focusNode}`));
  }
}

function agentSyncToolEntry(entry) {
  if (!entry._el || !entry._row) return;
  const pending = Boolean(entry.pending);
  const err = entry.ok === false;
  const issues = Boolean(entry.validation && entry.validation.error_count > 0);
  entry._row.className = `agent-tool${pending ? ' pending' : ''}${err ? ' err' : ''}${issues ? ' has-issues' : ''}${entry.expanded ? ' expanded' : ''}`;
  if (entry._icon) entry._icon.textContent = pending ? '…' : (err ? '✕' : '✓');
  if (entry._text) entry._text.textContent = entry.text || '';
  if (entry._caret) entry._caret.textContent = entry.expanded ? '▾' : '▸';
  if (entry._detail) {
    if (entry.expanded) agentFillToolDetail(entry, entry._detail);
    else entry._detail.textContent = '';
  }
}

function agentBuildApprovalEntry(entry) {
  entry._statusEl = el('span', { class: 'agent-approval-status' }, agentApprovalStatusLabel(entry.status || 'pending'));
  entry._approveBtn = el('button', {
    class: 'btn primary small',
    type: 'button',
    on: { click: () => agentResolveApproval(entry, true) },
  }, entry.approveLabel || '同意');
  entry._rejectBtn = el('button', {
    class: 'btn ghost small',
    type: 'button',
    on: { click: () => agentResolveApproval(entry, false) },
  }, entry.rejectLabel || '拒绝');
  entry._actions = el('div', { class: 'agent-approval-actions' }, entry._approveBtn, entry._rejectBtn);
  const card = el('div', { class: 'agent-approval' },
    el('div', { class: 'agent-approval-head' },
      el('span', { class: 'agent-approval-badge' }, '请求'),
      el('span', { class: 'agent-approval-title' }, entry.title || '请求'),
      entry._statusEl),
    entry.text ? el('div', { class: 'agent-approval-text' }, entry.text) : null,
  );
  if (entry.detail) {
    card.append(el('details', { class: 'agent-approval-details' },
      el('summary', null, entry.detailLabel || '查看详情'),
      el('pre', { class: 'agent-approval-pre' }, entry.detail)));
  }
  card.append(entry._actions);
  entry._el = card;
  agentSyncApprovalEntry(entry);
  return entry._el;
}

function agentSyncApprovalEntry(entry) {
  if (!entry || !entry._el) return;
  const status = entry.status || 'pending';
  const pending = status === 'pending';
  entry._el.className = `agent-approval ${status}`;
  if (entry._statusEl) entry._statusEl.textContent = agentApprovalStatusLabel(status);
  if (entry._actions) entry._actions.classList.toggle('hidden', !pending);
  if (entry._approveBtn) entry._approveBtn.disabled = !pending;
  if (entry._rejectBtn) entry._rejectBtn.disabled = !pending;
}

function agentBuildToolEntry(entry) {
  entry._icon = el('span', { class: 'agent-tool-icon' }, entry.pending ? '…' : (entry.ok === false ? '✕' : '✓'));
  entry._name = el('span', { class: 'agent-tool-name' }, entry.label || entry.name || '工具');
  entry._text = el('span', { class: 'agent-tool-text' }, entry.text || '');
  entry._caret = el('span', { class: 'agent-tool-caret' }, entry.expanded ? '▾' : '▸');
  entry._detail = el('div', { class: 'agent-tool-detail' });
  entry._row = el('button', {
    class: 'agent-tool',
    type: 'button',
    title: '点击展开参数 / 结果 / 校验',
    on: {
      click: () => {
        entry.expanded = !entry.expanded;
        agentSyncToolEntry(entry);
      },
    },
  }, entry._icon, entry._name, entry._text, entry._caret);
  entry._el = el('div', { class: 'agent-tool-card' }, entry._row, entry._detail);
  agentSyncToolEntry(entry);
  return entry._el;
}

function agentRenderMessages() {
  const box = $('#agentMessages');
  if (!box) return;
  const cfg = agentLoadConfig();
  const configured = agentIsConfigured(cfg);
  box.textContent = '';
  if (!agentState.entries.length) {
    box.append(agentBuildWelcome(configured));
  } else {
    for (const entry of agentState.entries) {
      agentStopReasoningTicker(entry);
      entry._el = null;
      entry._lineEls = null;
      entry._lineKinds = null;
      entry._codeWrap = null;
      const node = agentBuildEntry(entry);
      entry._el = node;
      if (entry.kind === 'assistant') entry._fresh = false;
      box.append(node);
    }
  }
  agentUpdateStatusText();
  agentUpdateContextUI();
  agentState.followBottom = true;
  requestAnimationFrame(() => {
    box.scrollTop = box.scrollHeight;
    agentUpdateScrollButton();
  });
  agentUpdateScrollButton();
}

function renderAgentPanel() {
  agentRenderMessages();
  agentUpdateBusyUI();
  agentAutoResizeInput();
}

function agentSyncProtocolHistory(protocol) {
  const p = agentNormalizeProtocol(protocol);
  if (agentState.protocol === p) return;
  if (agentState.protocol) agentState.histories[agentState.protocol] = agentState.apiMessages;
  agentState.protocol = p;
  agentState.apiMessages = agentState.histories[p] || [];
  agentState.liveMessages = null;
}

function agentOpenSettings() {
  const cfg = agentLoadConfig();
  const body = el('div', { class: 'agent-settings' });
  body.append(el('p', { class: 'muted small' },
    '支持 OpenAI 兼容（Chat Completions / Responses API）与 Anthropic Messages API，均带流式输出与工具调用；也支持连接 MCP 服务器扩展工具。配置只保存在本机浏览器的 localStorage，请求从浏览器直接发往你填写的接口地址。'));
  const protocolSelect = el('select', { class: 'agent-select' });
  for (const p of AGENT_PROTOCOLS) {
    protocolSelect.append(el('option', { value: p, selected: cfg.protocol === p }, AGENT_PROTOCOL_LABELS[p]));
  }
  const baseInput = el('input', { type: 'text', placeholder: 'https://api.deepseek.com/v1', value: cfg.baseUrl, spellcheck: 'false' });
  const keyInput = el('input', { type: 'password', placeholder: 'sk-...', value: cfg.apiKey, spellcheck: 'false', autocomplete: 'off' });
  const modelInput = el('input', { type: 'text', placeholder: 'deepseek-chat', value: cfg.model, spellcheck: 'false' });
  const presetRow = el('div', { class: 'agent-preset-row' });
  for (const preset of AGENT_PRESETS) {
    const btn = el('button', { class: 'btn small', type: 'button', title: `${AGENT_PROTOCOL_LABELS[preset.protocol]} · ${preset.baseUrl} · ${preset.model}` }, preset.label);
    btn.addEventListener('click', () => {
      protocolSelect.value = preset.protocol;
      baseInput.value = preset.baseUrl;
      modelInput.value = preset.model;
      if (preset.baseUrl.startsWith('http://localhost')) keyInput.value = '';
    });
    presetRow.append(btn);
  }
  const streamInput = el('input', { type: 'checkbox', checked: cfg.stream !== false });
  const verifyInput = el('input', { type: 'checkbox', checked: cfg.verify !== false });
  const rulesInput = el('textarea', {
    class: 'agent-rules-input',
    rows: '3',
    placeholder: '例如：不要删除或改动已有节点，只新增内容；新节点 id 一律以 story_ 开头；正文使用中文、每段不超过 80 字…',
    spellcheck: 'false',
  });
  rulesInput.value = cfg.rules || '';
  const ctxInput = el('input', { type: 'number', min: String(AGENT_MIN_CONTEXT_TOKENS), max: String(AGENT_MAX_CONTEXT_TOKENS), step: '1000', value: String(cfg.contextTokens), spellcheck: 'false' });
  const ctxRow = el('div', { class: 'agent-preset-row' });
  for (const preset of [8000, 16000, 32000, 64000, 128000, 200000]) {
    const btn = el('button', { class: 'btn small', type: 'button' }, `${preset / 1000}k`);
    btn.addEventListener('click', () => { ctxInput.value = String(preset); });
    ctxRow.append(btn);
  }
  body.append(
    el('label', { class: 'field-label' }, '接口协议'), protocolSelect,
    el('label', { class: 'field-label' }, '快速填充'), presetRow,
    el('label', { class: 'field-label' }, 'API 地址（Base URL）'), baseInput,
    el('label', { class: 'field-label' }, 'API Key'), keyInput,
    el('label', { class: 'field-label' }, '模型'), modelInput,
    el('label', { class: 'agent-check' }, streamInput, ' 流式输出（逐行淡入）'),
    el('label', { class: 'agent-check' }, verifyInput, ' 工具修改后自动校验并继续修复错误'),
    el('label', { class: 'field-label' }, '用户限制 / 自定义规则（可选，写入系统提示词并优先于默认规则遵守）'),
    rulesInput,
    el('label', { class: 'field-label' }, `上下文长度上限（tokens，${AGENT_MIN_CONTEXT_TOKENS}–${AGENT_MAX_CONTEXT_TOKENS}）`),
    el('div', { class: 'agent-context-setting' }, ctxInput, ctxRow),
    el('p', { class: 'muted small' }, '本地 Ollama 等无需鉴权的接口可以把 API Key 留空。用户限制会追加到系统提示词里，Agent 必须优先遵守；上下文超出上限时会自动裁剪最早的消息，用量显示在输入框下方。'),
  );
  const mcpServers = (cfg.mcpServers || []).map(s => ({
    id: s.id,
    name: s.name || '',
    url: s.url || '',
    headers: { ...(s.headers || {}) },
    enabled: s.enabled !== false,
    headersText: s.headers && Object.keys(s.headers).length ? JSON.stringify(s.headers) : '',
  }));
  const mcpList = el('div', { class: 'agent-mcp-list' });
  const rebuildMcpRows = () => {
    mcpList.textContent = '';
    if (!mcpServers.length) {
      mcpList.append(el('div', { class: 'agent-mcp-empty' }, '还没有 MCP 服务器。点击下方按钮添加。'));
    }
    mcpServers.forEach((srv, idx) => {
      const row = el('div', { class: 'agent-mcp-row' });
      const enabledInput = el('input', { type: 'checkbox', checked: srv.enabled !== false });
      enabledInput.addEventListener('change', () => { srv.enabled = enabledInput.checked; });
      const nameInput = el('input', { type: 'text', placeholder: '服务器名称（如 filesystem）', value: srv.name || '', spellcheck: 'false' });
      nameInput.addEventListener('input', () => { srv.name = nameInput.value; });
      const urlInput = el('input', { type: 'text', placeholder: 'https://example.com/mcp', value: srv.url || '', spellcheck: 'false' });
      urlInput.addEventListener('input', () => { srv.url = urlInput.value; });
      const headersInput = el('input', { type: 'text', placeholder: '可选请求头 JSON，如 {"Authorization":"Bearer xxx"}', value: srv.headersText || '', spellcheck: 'false' });
      headersInput.addEventListener('input', () => { srv.headersText = headersInput.value; });
      const status = el('span', { class: 'agent-mcp-status' });
      const setStatus = (text, kind = '') => {
        status.textContent = text;
        status.className = `agent-mcp-status${kind ? ` ${kind}` : ''}`;
      };
      const runtime = agentMcpState.clients.get(srv.id);
      if (runtime) {
        if (runtime.status === 'ready') setStatus(`已连接 · ${runtime.tools.length} 个工具`, 'ok');
        else if (runtime.status === 'connecting') setStatus('连接中…');
        else if (runtime.status === 'error') setStatus(`连接失败：${runtime.error}`, 'err');
      }
      const testBtn = el('button', { class: 'btn small', type: 'button' }, '测试');
      testBtn.addEventListener('click', async () => {
        let parsed;
        try {
          parsed = agentMcpParseDraftServer(srv, idx, headersInput.value);
        } catch (err) {
          const msg = err && err.message ? err.message : String(err);
          setStatus(msg, 'err');
          toast(msg, 'err');
          return;
        }
        setStatus('连接中…');
        testBtn.disabled = true;
        try {
          const res = await agentMcpTestServer(parsed);
          const names = res.tools.slice(0, 6).map(t => t.name).join('、');
          setStatus(`已连接 · ${res.tools.length} 个工具${names ? `：${names}${res.tools.length > 6 ? '…' : ''}` : ''}`, 'ok');
        } catch (err) {
          setStatus(`连接失败：${err && err.message ? err.message : err}`, 'err');
        } finally {
          testBtn.disabled = false;
        }
      });
      const removeBtn = el('button', { class: 'btn ghost small', type: 'button', title: '移除这个 MCP 服务器' }, '移除');
      removeBtn.addEventListener('click', () => {
        mcpServers.splice(idx, 1);
        rebuildMcpRows();
      });
      row.append(
        el('div', { class: 'agent-mcp-row-head' },
          el('label', { class: 'agent-check' }, enabledInput, ' 启用'),
          nameInput,
          removeBtn,
        ),
        urlInput,
        headersInput,
        el('div', { class: 'agent-mcp-row-foot' }, status, testBtn),
      );
      mcpList.append(row);
    });
  };
  rebuildMcpRows();
  const addMcpBtn = el('button', { class: 'btn small', type: 'button' }, '＋ 添加 MCP 服务器');
  addMcpBtn.addEventListener('click', () => {
    let n = mcpServers.length + 1;
    const usedIds = new Set(mcpServers.map(s => s.id));
    while (usedIds.has(`mcp_${n}`)) n++;
    mcpServers.push({ id: `mcp_${n}`, name: `MCP ${n}`, url: '', headers: {}, enabled: true, headersText: '' });
    rebuildMcpRows();
  });
  body.append(
    el('label', { class: 'field-label' }, 'MCP 服务器（可选，Streamable HTTP / HTTP+SSE）'),
    el('p', { class: 'muted small' }, '连接后服务器提供的工具会自动加入 Agent 工具列表（名称形如 mcp__服务器__工具）。浏览器直接连接需要服务器允许跨域（CORS）；工具调用与脚本修改一样会显示在对话里。'),
    mcpList,
    addMcpBtn,
  );
  const saveBtn = el('button', { class: 'btn primary', type: 'button' }, '保存');
  saveBtn.addEventListener('click', () => {
    const protocol = agentNormalizeProtocol(protocolSelect.value);
    const baseUrl = baseInput.value.trim().replace(/\/+$/, '');
    const apiKey = keyInput.value.trim();
    const model = modelInput.value.trim();
    const contextTokens = agentClampContextTokens(ctxInput.value);
    const rules = rulesInput.value.trim();
    if (!baseUrl || !model) {
      toast('请填写 API 地址和模型', 'err');
      return;
    }
    try {
      const u = new URL(baseUrl);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('bad protocol');
    } catch (e) {
      toast('API 地址需要是 http(s) 开头的完整 URL', 'err');
      baseInput.focus();
      return;
    }
    const parsedServers = [];
    try {
      for (let i = 0; i < mcpServers.length; i++) {
        const draft = mcpServers[i];
        if (!String(draft.url || '').trim()) {
          if (draft.enabled !== false) throw new Error(`MCP 服务器「${draft.name || `MCP ${i + 1}`}」缺少地址`);
          continue;
        }
        parsedServers.push(agentMcpParseDraftServer(draft, i, draft.headersText));
      }
    } catch (err) {
      toast(err && err.message ? err.message : String(err), 'err');
      return;
    }
    agentSaveConfig({ protocol, baseUrl, apiKey, model, stream: streamInput.checked, verify: verifyInput.checked, contextTokens, rules, mcpServers: parsedServers });
    agentSyncProtocolHistory(protocol);
    closeModal();
    renderAgentPanel();
    agentMcpReload(true);
    toast('Agent 设置已保存', 'ok');
  });
  openModal({
    title: 'Agent 设置',
    body,
    buttons: [
      el('button', { class: 'btn ghost', type: 'button', on: { click: closeModal } }, '取消'),
      saveBtn,
    ],
  });
  setTimeout(() => baseInput.focus(), 0);
}

/* ------------------------------------------------------------------ tools */

function agentNormalizeId(raw) {
  return String(raw ?? '').trim();
}

function agentBlurActive() {
  const active = document.activeElement;
  if (active && active !== document.body && typeof active.blur === 'function') active.blur();
}

function agentMarkDirty(label) {
  agentBlurActive();
  state.dirty = true;
  recordHistory(label, { forceNew: true });
  updateChrome();
}

function agentMissingTargets(choices) {
  const missing = [];
  for (const c of choices || []) {
    if (c && c.to_id && !getNode(c.to_id) && !missing.includes(c.to_id)) missing.push(c.to_id);
  }
  return missing;
}

function agentCheckCondition(cond, where) {
  if (typeof cond !== 'string' || !cond.trim()) return '';
  const trimmed = cond.trim();
  const err = conditionSyntaxError(trimmed);
  if (err) throw new Error(`${where} 条件语法错误：${err}`);
  if (agentFeatureEnabled('items')) {
    for (const itemId of conditionItemIds(trimmed)) {
      if (!hasItemDefinition(itemId)) throw new Error(`${where} 引用了不存在的道具「${itemId}」，请先用 create_item 创建道具`);
    }
  }
  return trimmed;
}

async function agentTextToPairs(text) {
  let source = text;
  if (Array.isArray(source)) source = source.map(String).join('\n');
  const str = String(source ?? '');
  if (!str.trim()) return ['', ''];
  const lines = splitPassageToLines(str, 'sentence', 0);
  if (!lines.length) return ['', ''];
  try {
    const pairs = await linesToPairs(lines, true);
    if (Array.isArray(pairs) && pairs.length) return pairs;
  } catch (err) {
    // 拼音引擎不可用时退化为纯文本配对，保证 Agent 编辑不中断
    return lines.flatMap(line => [isDirectiveOnlyLine(line) ? `${line}'` : line, '']);
  }
  return ['', ''];
}

function agentNormalizeChoices(list) {
  if (!Array.isArray(list)) throw new Error('choices 必须是数组');
  return list.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new Error(`choices[${i}] 必须是对象`);
    const choice = {
      text: String(raw.text ?? ''),
      to_id: String(raw.to_id ?? raw.to ?? '').trim(),
    };
    if (raw.condition !== undefined && raw.condition !== null && String(raw.condition).trim()) {
      choice.condition = agentCheckCondition(raw.condition, `choices[${i}]`);
    }
    return choice;
  });
}

function agentNormalizeEffects(list) {
  if (!Array.isArray(list)) throw new Error('effects 必须是数组');
  return list.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new Error(`effects[${i}] 必须是对象`);
    const op = String(raw.op ?? '').trim();
    if (!AGENT_EFFECT_OPS.includes(op)) throw new Error(`effects[${i}].op 无效：${op}（支持 set/add/sub/toggle/get）`);
    const key = String(raw.key ?? '').trim();
    if (!key) throw new Error(`effects[${i}].key 不能为空`);
    if (op !== 'get' && !isValidVarName(key)) {
      throw new Error(`effects[${i}].key 变量名「${key}」不合法：只能包含字母、数字、下划线，且不能以数字开头`);
    }
    const eff = { op, key };
    if (op === 'get') {
      if (agentFeatureEnabled('items') && !hasItemDefinition(key)) {
        throw new Error(`effects[${i}] 获得道具引用了不存在的道具「${key}」，请先用 create_item 创建道具`);
      }
    } else if (op !== 'toggle') {
      let value = raw.value;
      if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) value = Number(value);
      if (op === 'set') {
        if (value === undefined || value === null || !['boolean', 'number', 'string'].includes(typeof value)) {
          throw new Error(`effects[${i}].value 需要是数字、布尔值或字符串`);
        }
      } else if (op === 'add') {
        if (value === undefined || value === null || !['number', 'string'].includes(typeof value)) {
          throw new Error(`effects[${i}] 增加操作需要数字或字符串 value`);
        }
      } else if (op === 'sub') {
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`effects[${i}] 减少操作需要数字 value`);
      }
      eff.value = value;
    }
    if (raw.condition !== undefined && raw.condition !== null && String(raw.condition).trim()) {
      eff.condition = agentCheckCondition(raw.condition, `effects[${i}]`);
    }
    return eff;
  });
}

async function agentNormalizeRandomTexts(list) {
  if (!Array.isArray(list)) throw new Error('random_texts 必须是数组');
  const out = [];
  for (let i = 0; i < list.length; i++) {
    const raw = list[i];
    if (!raw || typeof raw !== 'object') throw new Error(`random_texts[${i}] 必须是对象`);
    const entry = { text: await agentTextToPairs(raw.text) };
    if (raw.condition !== undefined && raw.condition !== null && String(raw.condition).trim()) {
      entry.condition = agentCheckCondition(raw.condition, `random_texts[${i}]`);
    }
    if (raw.weight !== undefined && raw.weight !== null && raw.weight !== '') {
      const weight = Number(raw.weight);
      if (!Number.isFinite(weight) || weight < 0) throw new Error(`random_texts[${i}].weight 必须是非负数字`);
      entry.weight = weight;
    }
    out.push(entry);
  }
  return out;
}

async function agentPrepareNodeFields(args, existing) {
  const fields = {};
  if (args.text !== undefined || !existing) fields.text = await agentTextToPairs(args.text);
  if (args.choices !== undefined) fields.choices = agentNormalizeChoices(args.choices);
  if (args.effects !== undefined) fields.effects = agentNormalizeEffects(args.effects);
  if (args.random_texts !== undefined) fields.random_texts = await agentNormalizeRandomTexts(args.random_texts);
  if (args.parameter !== undefined) {
    throw new Error('parameter 字段已移除：变量占位改为在 text 里写 #(par,变量名)，并在 effects 里给同名变量赋值');
  }
  if (args.hide_bar !== undefined) fields.hide_bar = args.hide_bar === null ? false : Boolean(args.hide_bar);
  return fields;
}

function agentAfterNodeChange(label, opts = {}) {
  agentMarkDirty(label);
  ensurePositions(false);
  scheduleWorkspaceSave();
  validateAll();
  renderAllDerived();
  renderTree();
  if (opts.fit) fitViewToNodes();
  if (opts.focusNode && getNode(opts.focusNode)) selectNode(opts.focusNode);
  else renderInspector();
  updateSelInfo();
}

function agentAfterDataChange(kind, label) {
  agentBlurActive();
  if (kind === 'items') markItemsDirty(label);
  else if (kind === 'music') markMusicDirty(label);
  else if (kind === 'achievements') markAchDirty(label);
  validateAll();
  renderAllDerived();
  if (kind === 'items') renderItemsView();
  else if (kind === 'music') renderMusicView();
  else if (kind === 'achievements') renderAchievementsView();
  renderTree();
  if (state.selectedId && getNode(state.selectedId)) renderInspector();
}

async function agentToolCreateNode(args) {
  const nodes = state.data.nodes || (state.data.nodes = {});
  let id = agentNormalizeId(args.id);
  if (!id) id = uniqueNodeId('node');
  else if (nodes[id]) throw new Error(`节点「${id}」已存在；请用 update_node 修改它，或换一个 id`);
  const fields = await agentPrepareNodeFields(args, null);
  const node = { text: fields.text || ['', ''] };
  if (fields.hide_bar === true) node.hide_bar = true;
  if (fields.random_texts !== undefined) node.random_texts = fields.random_texts;
  if (fields.choices !== undefined) node.choices = fields.choices;
  if (fields.effects !== undefined) node.effects = fields.effects;
  nodes[id] = node;
  const wasStartEmpty = !state.data.start_node || !nodes[state.data.start_node];
  if (wasStartEmpty || args.set_start === true) state.data.start_node = id;
  agentAfterNodeChange(`Agent：创建节点 ${id}`, { focusNode: id, fit: true });
  const parts = [];
  if (node.text.length > 2) parts.push(`${node.text.length / 2} 段正文`);
  if (node.choices && node.choices.length) parts.push(`${node.choices.length} 个选项`);
  if (node.effects && node.effects.length) parts.push(`${node.effects.length} 个效果`);
  const result = { ok: true, node: id, focusNode: id, summary: `创建节点 ${id}${parts.length ? `（${parts.join('、')}）` : ''}` };
  const missing = agentMissingTargets(node.choices);
  if (missing.length) result.missing_targets = missing;
  return result;
}

async function agentToolUpdateNode(args) {
  const id = agentNormalizeId(args.id);
  const node = getNode(id);
  if (!node) throw new Error(`节点「${id}」不存在；请先用 get_script 查看现有节点 id`);
  const fields = await agentPrepareNodeFields(args, node);
  const changed = [];
  if (fields.text !== undefined) { node.text = fields.text; changed.push('正文'); }
  if (fields.choices !== undefined) { node.choices = fields.choices; changed.push('选项'); }
  if (fields.effects !== undefined) { node.effects = fields.effects; changed.push('效果'); }
  if (fields.random_texts !== undefined) { node.random_texts = fields.random_texts; changed.push('随机正文'); }
  if (fields.hide_bar !== undefined) {
    if (fields.hide_bar === true) { node.hide_bar = true; changed.push('隐藏底栏'); }
    else if ('hide_bar' in node) { delete node.hide_bar; changed.push('显示底栏'); }
  }
  if (args.set_start === true && state.data.start_node !== id) {
    state.data.start_node = id;
    changed.push('设为起点');
  }
  if (!changed.length) throw new Error('没有提供任何要修改的字段（text / choices / effects / random_texts / hide_bar / set_start）');
  agentAfterNodeChange(`Agent：更新节点 ${id}`, { focusNode: id });
  const result = { ok: true, node: id, focusNode: id, summary: `更新节点 ${id}：${changed.join('、')}` };
  const missing = agentMissingTargets(node.choices);
  if (missing.length) result.missing_targets = missing;
  return result;
}

function agentToolDeleteNode(args) {
  const id = agentNormalizeId(args.id);
  if (!getNode(id)) throw new Error(`节点「${id}」不存在`);
  for (const other of Object.values(state.data.nodes)) {
    if (!other || !Array.isArray(other.choices)) continue;
    for (const c of other.choices) {
      if (c && c.to_id === id) c.to_id = '';
    }
  }
  delete state.data.nodes[id];
  delete state.layout[id];
  if (state.collapsedNodes.delete(id)) saveCollapsedNodes();
  if (state.data.start_node === id) state.data.start_node = nodeIds()[0] || '';
  if (state.selectedId === id) state.selectedId = null;
  agentMarkDirty(`Agent：删除节点 ${id}`);
  ensurePositions(false);
  scheduleWorkspaceSave();
  validateAll();
  renderAllDerived();
  renderTree();
  renderInspector();
  return { ok: true, summary: `删除节点 ${id}` };
}

function agentToolRenameNode(args) {
  const oldId = agentNormalizeId(args.id);
  const newId = agentNormalizeId(args.new_id ?? args.newId ?? args.to);
  if (!getNode(oldId)) throw new Error(`节点「${oldId}」不存在；请先用 get_script 查看现有节点 id`);
  if (!newId) throw new Error('新节点 id 不能为空');
  if (newId === oldId) throw new Error('新旧节点 id 相同');
  if (/\s/.test(newId)) throw new Error('节点 id 不能包含空白字符');
  if (getNode(newId)) throw new Error(`节点「${newId}」已存在`);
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
  if (state.segmentEdit && state.segmentEdit.nodeId === oldId) state.segmentEdit.nodeId = newId;
  if (state.collapsedNodes.has(oldId)) {
    state.collapsedNodes.delete(oldId);
    state.collapsedNodes.add(newId);
    saveCollapsedNodes();
  }
  agentAfterNodeChange(`Agent：重命名节点 ${oldId} → ${newId}`, { focusNode: newId });
  return { ok: true, node: newId, previous_id: oldId, focusNode: newId, summary: `重命名节点 ${oldId} → ${newId}` };
}

function agentToolSetStartNode(args) {
  const id = agentNormalizeId(args.id);
  if (!getNode(id)) throw new Error(`节点「${id}」不存在`);
  state.data.start_node = id;
  agentAfterNodeChange(`Agent：设置起点 ${id}`, { focusNode: id });
  return { ok: true, node: id, focusNode: id, summary: `设置起点 ${id}` };
}

function agentToolUpdateVariable(args) {
  const name = String(args.name ?? '').trim();
  if (!name) throw new Error('变量名不能为空');
  if (!isValidVarName(name)) throw new Error('变量名只能包含字母、数字、下划线，且不能以数字开头');
  let analyze;
  try { analyze = analyzeVariables(); } catch (e) { analyze = null; }
  if (!analyze || !analyze.byName.has(name)) {
    throw new Error(`变量「${name}」尚未在节点条件 / 效果 / #(par,变量名) 中使用，变量管理里还看不到它；请先创建引用它的节点或效果`);
  }
  const changed = [];
  const next = { ...(state.varMeta[name] || {}) };
  if (args.description !== undefined) {
    const desc = String(args.description ?? '').trim();
    if (desc) next.description = desc;
    else delete next.description;
    changed.push(desc ? '说明' : '清除说明');
  }
  if (args.initial !== undefined) {
    const initial = String(args.initial ?? '').trim();
    if (initial) next.initial = initial;
    else delete next.initial;
    changed.push(initial ? '初始值备注' : '清除初始值备注');
  }
  if (!changed.length) throw new Error('没有提供任何要修改的字段（description / initial）');
  agentBlurActive();
  if (Object.keys(next).length) state.varMeta[name] = next;
  else delete state.varMeta[name];
  recordHistory(`Agent：更新变量 ${name}`, { forceNew: true });
  scheduleWorkspaceSave();
  state.varsSelected = name;
  refreshVarsView();
  return {
    ok: true,
    variable: name,
    meta: state.varMeta[name] || {},
    summary: `更新变量 ${name}：${changed.join('、')}`,
  };
}

function agentToolCreateItem(args) {
  const id = String(args.id ?? '').trim();
  if (!id) throw new Error('道具 id 不能为空');
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('道具 id 只能包含字母、数字、下划线或连字符');
  if (itemList().some(it => it && it.id === id)) throw new Error(`道具「${id}」已存在`);
  const type = String(args.type ?? '物品').trim() || '物品';
  if (!ITEM_TYPES.includes(type)) throw new Error(`道具类型无效：${type}（支持 ${ITEM_TYPES.join(' / ')}）`);
  const name = String(args.name ?? '').trim();
  if (!name) throw new Error('道具名称不能为空');
  const item = { id, type, name };
  if (args.desc !== undefined) item.desc = String(args.desc ?? '');
  if (args.doc !== undefined) {
    if (!Array.isArray(args.doc)) throw new Error('doc 必须是字符串数组');
    item.doc = args.doc.map(String);
  }
  if (args.effects !== undefined) item.effects = agentNormalizeEffects(args.effects);
  if (args.box !== undefined) item.box = Boolean(args.box);
  if (type === '消耗品' && (!item.effects || !item.effects.length)) throw new Error('消耗品至少需要一个使用效果（effects）');
  const list = itemList();
  list.push(item);
  try {
    validateItemsData(state.itemsData);
  } catch (err) {
    list.pop();
    throw new Error(`道具数据校验失败：${err.message}`);
  }
  state.selectedItemIndex = list.length - 1;
  agentAfterDataChange('items', `Agent：创建道具 ${id}`);
  return { ok: true, summary: `创建道具 ${id}（${type}·${name}）` };
}

function agentToolCreateAchievement(args) {
  const id = String(args.id ?? '').trim();
  if (!id) throw new Error('成就 id 不能为空');
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new Error('成就 id 只能包含字母、数字、下划线或连字符');
  if (achievementExists(id)) throw new Error(`成就「${id}」已存在`);
  const name = String(args.name ?? '').trim();
  if (!name) throw new Error('成就名称不能为空');
  const ach = {
    id,
    name,
    desc: String(args.desc ?? ''),
    icon: String(args.icon ?? ''),
    ending: Boolean(args.ending),
  };
  const cond = String(args.condition ?? '').trim();
  if (cond) ach.condition = agentCheckCondition(cond, 'condition');
  const list = achievementsList();
  list.push(ach);
  try {
    validateAchievementsData(state.achData);
  } catch (err) {
    list.pop();
    throw new Error(`成就数据校验失败：${err.message}`);
  }
  state.selectedAchIndex = list.length - 1;
  agentAfterDataChange('achievements', `Agent：创建成就 ${id}`);
  return { ok: true, summary: `创建成就 ${id}（${name}）` };
}

function agentToolCreateMusicTrack(args) {
  const tracks = musicTracks();
  let id;
  if (args.id === undefined || args.id === null || args.id === '') {
    let n = 1;
    const used = new Set(tracks.map(t => t.id));
    while (used.has(n)) n++;
    id = n;
  } else {
    id = Number(args.id);
    if (!Number.isInteger(id) || id < 1) throw new Error('曲目编号必须是大于 0 的整数');
    if (tracks.some(t => t.id === id)) throw new Error(`曲目编号 ${id} 已存在`);
  }
  const name = String(args.name ?? '').trim();
  const file = String(args.file ?? '').trim();
  if (!name) throw new Error('曲目名称不能为空');
  if (!file) throw new Error('曲目文件不能为空（例如 assets/sounds/theme.ogg）');
  if (typeof isMusicFileRef === 'function' ? !isMusicFileRef(file) : (/^(?:[a-z]+:|[\\/])/i.test(file) || file.split(/[\\/]/).includes('..'))) {
    throw new Error('曲目文件必须是相对路径（不能以 / 开头或包含 ..）或 http(s) / data 音频地址');
  }
  const prevDefault = state.musicData.default_track;
  const track = { id, name, file };
  tracks.push(track);
  if (!state.musicData.default_track) state.musicData.default_track = id;
  try {
    validateMusicData(state.musicData);
  } catch (err) {
    tracks.pop();
    state.musicData.default_track = prevDefault;
    throw new Error(`曲目数据校验失败：${err.message}`);
  }
  state.selectedMusicIndex = tracks.length - 1;
  agentAfterDataChange('music', `Agent：创建曲目 ${id}`);
  return { ok: true, summary: `创建曲目 ${id}（${name}）` };
}

function agentToolUpdateItem(args) {
  const id = String(args.id ?? '').trim();
  const list = itemList();
  const index = list.findIndex(it => it && it.id === id);
  if (index < 0) throw new Error(`道具「${id}」不存在；请先用 get_script 查看现有道具 id`);
  const prev = list[index];
  const next = { ...prev };
  const changed = [];
  if (args.type !== undefined) {
    const type = String(args.type ?? '').trim() || '物品';
    if (!ITEM_TYPES.includes(type)) throw new Error(`道具类型无效：${type}（支持 ${ITEM_TYPES.join(' / ')}）`);
    next.type = type;
    if (type === '卡牌盒') next.box = true;
    else delete next.box;
    changed.push('类型');
  }
  if (args.name !== undefined) {
    const name = String(args.name ?? '').trim();
    if (!name) throw new Error('道具名称不能为空');
    next.name = name;
    changed.push('名称');
  }
  if (args.desc !== undefined) { next.desc = String(args.desc ?? ''); changed.push('描述'); }
  if (args.doc !== undefined) {
    if (!Array.isArray(args.doc)) throw new Error('doc 必须是字符串数组');
    next.doc = args.doc.map(String);
    changed.push('文档');
  }
  if (args.effects !== undefined) { next.effects = agentNormalizeEffects(args.effects); changed.push('效果'); }
  if (args.box !== undefined) {
    if (Boolean(args.box)) next.box = true;
    else delete next.box;
    changed.push('卡牌盒标记');
  }
  if (!changed.length) throw new Error('没有提供任何要修改的字段（type / name / desc / doc / effects / box）');
  if (next.type === '消耗品' && (!Array.isArray(next.effects) || !next.effects.length)) throw new Error('消耗品至少需要一个使用效果（effects）');
  list[index] = next;
  try {
    validateItemsData(state.itemsData);
  } catch (err) {
    list[index] = prev;
    throw new Error(`道具数据校验失败：${err.message}`);
  }
  state.selectedItemIndex = index;
  agentAfterDataChange('items', `Agent：更新道具 ${id}`);
  return { ok: true, item: id, summary: `更新道具 ${id}：${changed.join('、')}` };
}

function agentToolDeleteItem(args) {
  const id = String(args.id ?? '').trim();
  const list = itemList();
  const index = list.findIndex(it => it && it.id === id);
  if (index < 0) throw new Error(`道具「${id}」不存在`);
  const refs = collectItemReferences(id).map(r => `${r.nodeId || r.itemId || ''} ${r.where || ''}`.trim()).filter(Boolean);
  list.splice(index, 1);
  state.selectedItemIndex = Math.min(index, list.length - 1);
  agentAfterDataChange('items', `Agent：删除道具 ${id}`);
  const result = { ok: true, summary: `删除道具 ${id}` };
  if (refs.length) {
    result.references = refs.slice(0, 12);
    result.note = '这些位置仍在引用被删的道具，请继续用工具修复（#(get) / get 效果 / has_item 条件）。';
  }
  return result;
}

function agentToolUpdateAchievement(args) {
  const id = String(args.id ?? '').trim();
  const list = achievementsList();
  const index = list.findIndex(a => a && a.id === id);
  if (index < 0) throw new Error(`成就「${id}」不存在；请先用 get_script 查看现有成就 id`);
  const prev = list[index];
  const next = { ...prev };
  const changed = [];
  if (args.name !== undefined) {
    const name = String(args.name ?? '').trim();
    if (!name) throw new Error('成就名称不能为空');
    next.name = name;
    changed.push('名称');
  }
  if (args.desc !== undefined) { next.desc = String(args.desc ?? ''); changed.push('描述'); }
  if (args.icon !== undefined) { next.icon = String(args.icon ?? '').trim(); changed.push('图标'); }
  if (args.condition !== undefined) {
    const cond = String(args.condition ?? '').trim();
    if (cond) next.condition = agentCheckCondition(cond, '成就 condition');
    else delete next.condition;
    changed.push('条件');
  }
  if (args.ending !== undefined) { next.ending = Boolean(args.ending); changed.push('结局标记'); }
  if (!changed.length) throw new Error('没有提供任何要修改的字段（name / desc / icon / condition / ending）');
  list[index] = next;
  try {
    validateAchievementsData(state.achData);
  } catch (err) {
    list[index] = prev;
    throw new Error(`成就数据校验失败：${err.message}`);
  }
  state.selectedAchIndex = index;
  agentAfterDataChange('achievements', `Agent：更新成就 ${id}`);
  return { ok: true, achievement: id, summary: `更新成就 ${id}：${changed.join('、')}` };
}

function agentToolDeleteAchievement(args) {
  const id = String(args.id ?? '').trim();
  const list = achievementsList();
  const index = list.findIndex(a => a && a.id === id);
  if (index < 0) throw new Error(`成就「${id}」不存在`);
  const refs = agentFindDirectiveUses('ach', id);
  list.splice(index, 1);
  state.selectedAchIndex = Math.min(index, list.length - 1);
  agentAfterDataChange('achievements', `Agent：删除成就 ${id}`);
  const result = { ok: true, summary: `删除成就 ${id}` };
  if (refs.length) {
    result.references = refs.slice(0, 12);
    result.note = '这些位置仍在用 #(ach,id) 解锁被删的成就，请继续用工具修复。';
  }
  return result;
}

function agentToolUpdateMusicTrack(args) {
  const id = Number(args.id);
  if (!Number.isInteger(id) || id < 1) throw new Error('曲目编号必须是大于 0 的整数');
  const tracks = musicTracks();
  const index = tracks.findIndex(t => t && t.id === id);
  if (index < 0) throw new Error(`曲目 ${id} 不存在；请先用 get_script 查看现有曲目编号`);
  const prevTrack = tracks[index];
  const prevDefault = state.musicData.default_track;
  const next = { ...prevTrack };
  const changed = [];
  if (args.name !== undefined) {
    const name = String(args.name ?? '').trim();
    if (!name) throw new Error('曲目名称不能为空');
    next.name = name;
    changed.push('曲名');
  }
  if (args.file !== undefined) {
    const file = String(args.file ?? '').trim();
    if (!file) throw new Error('曲目文件不能为空（例如 assets/sounds/theme.ogg）');
    if (typeof isMusicFileRef === 'function' ? !isMusicFileRef(file) : (/^(?:[a-z]+:|[\\/])/i.test(file) || file.split(/[\\/]/).includes('..'))) {
      throw new Error('曲目文件必须是相对路径（不能以 / 开头或包含 ..）或 http(s) / data 音频地址');
    }
    next.file = file;
    changed.push('文件');
  }
  if (args.default !== undefined) {
    const isDefault = Boolean(args.default);
    state.musicData.default_track = isDefault ? id : 0;
    changed.push(isDefault ? '设为默认曲目' : '取消默认曲目');
  }
  if (!changed.length) throw new Error('没有提供任何要修改的字段（name / file / default）');
  tracks[index] = next;
  try {
    validateMusicData(state.musicData);
  } catch (err) {
    tracks[index] = prevTrack;
    state.musicData.default_track = prevDefault;
    throw new Error(`曲目数据校验失败：${err.message}`);
  }
  state.selectedMusicIndex = index;
  agentAfterDataChange('music', `Agent：更新曲目 ${id}`);
  return { ok: true, track: id, summary: `更新曲目 ${id}：${changed.join('、')}` };
}

function agentToolDeleteMusicTrack(args) {
  const id = Number(args.id);
  if (!Number.isInteger(id) || id < 1) throw new Error('曲目编号必须是大于 0 的整数');
  const tracks = musicTracks();
  const index = tracks.findIndex(t => t && t.id === id);
  if (index < 0) throw new Error(`曲目 ${id} 不存在`);
  const refs = agentFindDirectiveUses('msc', String(id));
  const prevTrack = tracks[index];
  const prevDefault = state.musicData.default_track;
  tracks.splice(index, 1);
  if (state.musicData.default_track === id) state.musicData.default_track = tracks[0]?.id || 0;
  try {
    validateMusicData(state.musicData);
  } catch (err) {
    tracks.splice(index, 0, prevTrack);
    state.musicData.default_track = prevDefault;
    throw new Error(`曲目数据校验失败：${err.message}`);
  }
  state.selectedMusicIndex = Math.min(index, tracks.length - 1);
  agentAfterDataChange('music', `Agent：删除曲目 ${id}`);
  const result = { ok: true, summary: `删除曲目 ${id}` };
  if (refs.length) {
    result.references = refs.slice(0, 12);
    result.note = '这些位置仍在用 #(msc,id) 切换到被删的曲目，请继续用工具修复。';
  }
  return result;
}

function agentFindDirectiveUses(dirName, argValue) {
  const hits = [];
  const target = String(argValue);
  const scanLine = (line, where) => {
    if (typeof line !== 'string') return;
    const re = /[#@]\(([^)]*)\)/g;
    let m;
    while ((m = re.exec(line))) {
      const parts = m[1].split(',').map(s => s.trim());
      if (parts[0] === dirName && parts[1] === target) {
        hits.push(where);
        return;
      }
    }
  };
  for (const [nodeId, node] of Object.entries(state.data.nodes || {})) {
    if (!node || typeof node !== 'object') continue;
    if (Array.isArray(node.text)) node.text.forEach((line, i) => scanLine(line, `${nodeId} text[${i}]`));
    if (Array.isArray(node.random_texts)) {
      node.random_texts.forEach((rt, ri) => {
        if (rt && Array.isArray(rt.text)) rt.text.forEach((line, i) => scanLine(line, `${nodeId} random_texts[${ri}].text[${i}]`));
      });
    }
    if (Array.isArray(node.choices)) {
      node.choices.forEach((c, ci) => scanLine(c && c.text, `${nodeId} choices[${ci}].text`));
    }
  }
  return hits;
}

function agentVariableSummary() {
  let analyze;
  try { analyze = analyzeVariables(); } catch (e) { return []; }
  const out = [];
  for (const v of analyze.byName.values()) {
    const meta = state.varMeta && state.varMeta[v.name] ? state.varMeta[v.name] : {};
    const entry = {
      name: v.name,
      types: [...v.types],
      writes: v.writes.length,
      reads: v.reads.length,
    };
    if (meta.description) entry.description = meta.description;
    if (meta.initial !== undefined && meta.initial !== '') entry.initial = meta.initial;
    out.push(entry);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

async function agentToolListScripts() {
  const info = await listScripts();
  const scripts = Array.isArray(info && info.scripts) ? info.scripts : [];
  const active = (info && info.active) || (state && state.currentScriptId) || null;
  const activeMeta = scripts.find(s => s.id === active);
  const activeName = activeMeta ? activeMeta.name : (active ? (state.scriptName || active) : '');
  return {
    result: { ok: true, active, active_name: activeName || '', scripts },
    summary: scripts.length
      ? `共 ${scripts.length} 个脚本${activeName ? `，当前「${activeName}」` : ''}`
      : '还没有脚本',
  };
}

async function agentToolCreateScript(args = {}) {
  const name = String(args.name == null ? '' : args.name).trim();
  if (!name) throw new Error('脚本名称不能为空');
  const example = args.example === true;
  if (state.loaded) {
    try { await saveWorkspaceNow(); } catch (e) { /* ignore */ }
    try { if (typeof saveActiveTabSnapshot === 'function') saveActiveTabSnapshot(); } catch (e) { /* ignore */ }
  } else if (typeof cancelScheduledWorkspaceSave === 'function') {
    cancelScheduledWorkspaceSave();
  }
  try { if (typeof agentSaveConversation === 'function') agentSaveConversation(); } catch (e) { /* ignore */ }
  const id = await createScript({ name, example });
  await openCreatedScriptTab(id, name);
  if (typeof agentCurrentChatKey === 'function') agentState.chatKey = agentCurrentChatKey();
  return {
    result: { ok: true, script: { id, name }, active: id, example },
    summary: `已新建并打开脚本「${name}」（${id}）`,
  };
}

async function agentToolOpenScript(args = {}) {
  const id = String(args.id == null ? '' : args.id).trim();
  if (!id) throw new Error('缺少脚本 id');
  const info = await listScripts();
  const scripts = Array.isArray(info && info.scripts) ? info.scripts : [];
  state.scripts = scripts;
  const target = scripts.find(s => s.id === id);
  if (!target) throw new Error(`脚本「${id}」不存在；请先用 list_scripts 查看现有脚本`);
  if (state.currentScriptId === id) {
    return {
      result: { ok: true, active: id, script: target, already_open: true },
      summary: `脚本「${target.name || id}」已经打开`,
    };
  }
  try { if (typeof agentSaveConversation === 'function') agentSaveConversation(); } catch (e) { /* ignore */ }
  await openScriptTab(id, { name: target.name });
  if (typeof agentCurrentChatKey === 'function') agentState.chatKey = agentCurrentChatKey();
  return {
    result: { ok: true, active: id, script: target, node_count: target.nodeCount ?? 0 },
    summary: `已打开脚本「${state.scriptName || target.name || id}」`,
  };
}

async function agentToolRenameScript(args = {}) {
  const id = String(args.id == null ? '' : args.id).trim() || (state && state.currentScriptId) || '';
  if (!id) throw new Error('缺少脚本 id（当前也没有打开的脚本）');
  const name = String(args.name == null ? '' : args.name).trim();
  if (!name) throw new Error('脚本名称不能为空');
  const oldMeta = (state.scripts || []).find(s => s.id === id);
  const oldName = oldMeta ? oldMeta.name : (state.currentScriptId === id ? state.scriptName : id);
  await renameScript(id, name);
  return {
    result: { ok: true, script: { id, name }, old_name: oldName || id },
    summary: `脚本已重命名：${oldName || id} → ${name}`,
  };
}

function agentToolGetScript(args = {}) {
  const allNodes = {};
  for (const [id, node] of Object.entries(state.data.nodes || {})) {
    if (!node || typeof node !== 'object') continue;
    const out = { text: combinedRawText(node.text) };
    if (node.hide_bar) out.hide_bar = true;
    if (Array.isArray(node.random_texts) && node.random_texts.length) {
      out.random_texts = node.random_texts.map(rt => {
        const entry = { text: combinedRawText(rt && rt.text) };
        if (rt && rt.condition) entry.condition = rt.condition;
        if (rt && rt.weight !== undefined) entry.weight = rt.weight;
        return entry;
      });
    }
    if (Array.isArray(node.choices) && node.choices.length) {
      out.choices = node.choices.map(c => {
        const entry = { text: c && c.text !== undefined ? String(c.text) : '', to_id: c && c.to_id !== undefined ? String(c.to_id) : '' };
        if (c && c.condition) entry.condition = c.condition;
        return entry;
      });
    }
    if (Array.isArray(node.effects) && node.effects.length) out.effects = node.effects;
    allNodes[id] = out;
  }
  const allIds = Object.keys(allNodes);
  const issues = agentValidationSnapshot(false);
  const result = {
    script_name: state.scriptName || '',
    start_node: state.data.start_node || '',
    node_count: allIds.length,
    node_ids: allIds,
    nodes: {},
    variables: agentVariableSummary(),
    layout: JSON.parse(JSON.stringify(state.layout || {})),
    collapsed_nodes: [...(state.collapsedNodes || [])],
    issues,
  };
  const collectPayload = { data: result, summary: [] };
  if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.emitSync === 'function') {
    window.PlotKernel.emitSync('agent/collect-script', collectPayload);
  }
  const filter = Array.isArray(args.node_ids) ? args.node_ids.map(v => String(v ?? '').trim()).filter(Boolean) : [];
  let selectedIds = allIds;
  if (filter.length) {
    const wanted = new Set(filter);
    selectedIds = allIds.filter(id => wanted.has(id));
    const missing = filter.filter(id => !allNodes[id]);
    if (missing.length) result.missing_node_ids = missing;
  }
  for (const id of selectedIds) {
    result.nodes[id] = allNodes[id];
    if (JSON.stringify(result).length > AGENT_SCRIPT_RESULT_BUDGET) {
      delete result.nodes[id];
      if (!result.omitted_nodes) result.omitted_nodes = [];
      result.omitted_nodes.push(id);
    }
  }
  if (result.omitted_nodes && result.omitted_nodes.length) {
    result.note = '返回内容超过单次上限，部分节点已省略；可用 get_script({ node_ids: [...] }) 分批读取被省略的节点。';
  }
  const parts = [
    `${result.node_count} 个节点`,
    ...collectPayload.summary,
    `${result.variables.length} 个变量`,
  ];
  if (issues.error_count) parts.push(`${issues.error_count} 个错误`);
  else if (issues.warning_count) parts.push(`${issues.warning_count} 个警告`);
  return { result, summary: `读取脚本（${parts.join('、')}）` };
}

function agentValidationSnapshot(full = false) {
  try { validateAll(); } catch (e) { /* ignore */ }
  const issues = Array.isArray(state.issues) ? state.issues : [];
  const errors = [];
  const warnings = [];
  for (const it of issues) {
    if (!it) continue;
    const prefix = it.nodeId ? `[${it.nodeId}] ` : '';
    const line = `${prefix}${it.message || ''}`;
    if (it.severity === 'error') errors.push(line);
    else if (it.severity === 'warning') warnings.push(line);
  }
  return {
    error_count: errors.length,
    warning_count: warnings.length,
    errors: errors.slice(0, full ? 40 : 8),
    warnings: warnings.slice(0, full ? 20 : 4),
  };
}

function agentToolValidateScript() {
  const v = agentValidationSnapshot(true);
  return {
    result: { ok: v.error_count === 0, ...v },
    summary: v.error_count === 0
      ? `校验通过（${v.warning_count} 个警告）`
      : `校验发现 ${v.error_count} 个错误、${v.warning_count} 个警告`,
    validation: { ...v, errors: v.errors.slice(0, 8), warnings: v.warnings.slice(0, 4) },
  };
}

async function agentExecuteTool(name, args, signal) {
  agentBlurActive();
  const a = args && typeof args === 'object' ? args : {};
  if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.hasService === 'function' && window.PlotKernel.hasService('tools')) {
    const tools = window.PlotKernel.getService('tools');
    if (tools && typeof tools.has === 'function' && tools.has(name)) {
      return await tools.call(name, a, signal);
    }
    throw new Error(`工具不可用：${name}（对应插件可能已禁用）`);
  }
  const mcp = agentMcpState.toolByName.get(name);
  if (mcp) {
    const res = await agentMcpCallTool(mcp, a, signal);
    const formatted = agentMcpFormatResult(res);
    if (formatted.isError) throw new Error(formatted.output || `MCP 工具 ${mcp.toolName} 返回错误`);
    return {
      summary: `MCP · ${mcp.serverName} · ${mcp.toolName}`,
      result: { ok: true, server: mcp.serverName, tool: mcp.toolName, output: formatted.output },
    };
  }
  switch (name) {
    case 'list_scripts': return await agentToolListScripts();
    case 'create_script': return await agentToolCreateScript(a);
    case 'open_script': return await agentToolOpenScript(a);
    case 'rename_script': return await agentToolRenameScript(a);
    case 'get_script': return agentToolGetScript(a);
    case 'validate_script': return agentToolValidateScript();
    case 'create_node': return await agentToolCreateNode(a);
    case 'update_node': return await agentToolUpdateNode(a);
    case 'delete_node': return agentToolDeleteNode(a);
    case 'rename_node': return agentToolRenameNode(a);
    case 'set_start_node': return agentToolSetStartNode(a);
    case 'update_variable': return agentToolUpdateVariable(a);
    case 'create_item': return agentToolCreateItem(a);
    case 'update_item': return agentToolUpdateItem(a);
    case 'delete_item': return agentToolDeleteItem(a);
    case 'create_achievement': return agentToolCreateAchievement(a);
    case 'update_achievement': return agentToolUpdateAchievement(a);
    case 'delete_achievement': return agentToolDeleteAchievement(a);
    case 'create_music_track': return agentToolCreateMusicTrack(a);
    case 'update_music_track': return agentToolUpdateMusicTrack(a);
    case 'delete_music_track': return agentToolDeleteMusicTrack(a);
    case 'list_minigames':
    case 'get_minigame':
    case 'create_minigame':
    case 'update_minigame':
    case 'delete_minigame':
    case 'insert_minigame_directive':
    case 'reload_minigames':
      throw new Error(`工具不可用：${name}（小游戏插件未启用或未加载）`);
    default: throw new Error(`未知工具：${name}`);
  }
}

/* ------------------------------------------------------------------ loop */

function agentTruncate(str, limit) {
  if (str.length <= limit) return str;
  return `${str.slice(0, limit)}…（已截断，共 ${str.length} 字符）`;
}

function agentDescribeHttpError(status, detail) {
  if (status === 401 || status === 403) return `鉴权失败（HTTP ${status}），请检查 API Key 是否正确、是否有该模型权限`;
  if (status === 404) return `接口地址不存在（HTTP 404），请检查 Base URL 是否以 /v1 结尾`;
  if (status === 429) return '请求过于频繁或额度不足（HTTP 429）';
  if (status >= 500) return `模型服务暂时不可用（HTTP ${status}）`;
  return detail ? `请求失败（HTTP ${status}）：${detail}` : `请求失败（HTTP ${status}）`;
}

function agentSleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener('abort', () => {
        clearTimeout(timer);
        const err = new Error('aborted');
        err.name = 'AbortError';
        reject(err);
      }, { once: true });
    }
  });
}

async function agentFetchWithRetry(url, options, signal) {
  let attempt = 0;
  for (;;) {
    try {
      const res = await fetch(url, { ...options, signal });
      if (res.ok) return res;
      if ((res.status === 429 || res.status >= 500) && attempt < AGENT_RETRY_LIMIT) {
        attempt++;
        await agentSleep(600 * attempt * attempt, signal);
        continue;
      }
      const rawText = await res.text().catch(() => '');
      let detail = '';
      try {
        const json = JSON.parse(rawText);
        if (json && json.error) detail = typeof json.error === 'string' ? json.error : (json.error.message || '');
      } catch (e) { /* ignore */ }
      if (!detail) detail = rawText.slice(0, 300);
      const err = new Error(agentDescribeHttpError(res.status, detail));
      err.status = res.status;
      throw err;
    } catch (err) {
      if ((signal && signal.aborted) || (err && err.name === 'AbortError')) throw err;
      const status = err && err.status;
      const retryable = !status || status === 429 || status >= 500;
      if (retryable && attempt < AGENT_RETRY_LIMIT) {
        attempt++;
        await agentSleep(600 * attempt * attempt, signal);
        continue;
      }
      if (status) throw err;
      const msg = err && err.message ? err.message : '网络错误';
      throw new Error(`无法连接 ${url}：${msg}。请检查地址、网络，以及接口是否允许浏览器跨域（CORS）访问。`);
    }
  }
}

async function agentReadSse(res, signal, onEvent) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let eventName = '';
  let dataLines = [];
  const flush = () => {
    if (!dataLines.length) { eventName = ''; return; }
    const data = dataLines.join('\n');
    const name = eventName;
    dataLines = [];
    eventName = '';
    onEvent(name, data);
  };
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf('\n')) >= 0) {
        let line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 1);
        if (line.endsWith('\r')) line = line.slice(0, -1);
        if (!line) { flush(); continue; }
        if (line.startsWith(':')) continue;
        if (line.startsWith('event:')) { eventName = line.slice(6).trim(); continue; }
        if (line.startsWith('data:')) { dataLines.push(line.slice(5).replace(/^ /, '')); continue; }
      }
    }
    if (buffer.trim()) {
      const line = buffer.trim();
      if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
    }
    flush();
  } finally {
    try { reader.releaseLock(); } catch (e) { /* ignore */ }
  }
}

function agentSummarizeArgs(name, args) {
  if (!args || typeof args !== 'object') return '';
  if (name === 'get_script') {
    if (Array.isArray(args.node_ids) && args.node_ids.length) return `当前脚本 · ${args.node_ids.length} 个指定节点`;
    return '当前脚本';
  }
  if (name === 'rename_script') {
    return [args.id ? String(args.id) : '', args.name ? String(args.name) : ''].filter(Boolean).join(' → ');
  }
  if (name === 'open_script') {
    return args.id ? String(args.id) : '';
  }
  if (name === 'create_script') {
    return [args.name ? String(args.name) : '', args.example ? '示例' : '空白'].filter(Boolean).join(' · ');
  }
  if (name === 'rename_node') {
    return `${args.id || ''} → ${args.new_id ?? args.newId ?? args.to ?? ''}`.trim();
  }
  if (name === 'update_variable') {
    const parts = [args.name ? String(args.name) : ''].filter(Boolean);
    if (args.description !== undefined) parts.push('说明');
    if (args.initial !== undefined) parts.push('初始值备注');
    return parts.join(' · ');
  }
  if (['create_node', 'update_node', 'delete_node', 'set_start_node'].includes(name)) {
    const id = args.id ? String(args.id) : '（自动 id）';
    const extra = [];
    if (typeof args.text === 'string' && args.text.trim()) extra.push('正文');
    if (Array.isArray(args.choices)) extra.push(`${args.choices.length} 个选项`);
    if (Array.isArray(args.effects)) extra.push(`${args.effects.length} 个效果`);
    if (Array.isArray(args.random_texts)) extra.push(`${args.random_texts.length} 条随机正文`);
    return `${id}${extra.length ? ` · ${extra.join('、')}` : ''}`;
  }
  if (['create_item', 'update_item', 'create_achievement', 'update_achievement'].includes(name)) {
    return [args.id !== undefined && args.id !== '' ? args.id : '', args.name ? String(args.name) : ''].filter(Boolean).join(' · ');
  }
  if (['create_music_track', 'update_music_track'].includes(name)) {
    const parts = [];
    if (args.id !== undefined && args.id !== '') parts.push(`曲目 ${args.id}`);
    if (args.name) parts.push(String(args.name));
    return parts.join(' · ');
  }
  if (['delete_item', 'delete_achievement', 'delete_music_track', 'delete_minigame'].includes(name)) {
    return args.id !== undefined && args.id !== '' ? String(args.id) : '';
  }
  if (name === 'get_minigame') {
    return args.id !== undefined && args.id !== '' ? String(args.id) : '';
  }
  if (['create_minigame', 'update_minigame'].includes(name)) {
    const parts = [];
    if (args.id) parts.push(String(args.id));
    if (args.name) parts.push(String(args.name));
    if (args.html) parts.push('HTML');
    if (args.url) parts.push(String(args.url));
    return parts.join(' · ');
  }
  const kernelTool = agentKernelTool(name);
  if (agentMcpState.toolByName.has(name) || (kernelTool && kernelTool.source && kernelTool.source !== 'builtin:editor-tools')) {
    const parts = [];
    for (const [k, v] of Object.entries(args)) {
      if (parts.length >= 3) break;
      let text;
      if (typeof v === 'string') text = v;
      else if (v === null || v === undefined || typeof v === 'number' || typeof v === 'boolean') text = String(v);
      else {
        try { text = JSON.stringify(v); } catch (e) { text = String(v); }
      }
      if (text.length > 60) text = `${text.slice(0, 60)}…`;
      parts.push(`${k}=${text}`);
    }
    return parts.join(' · ');
  }
  return '';
}

function agentIsRealUserMessage(m) {
  return Boolean(m && m.role === 'user' && typeof m.content === 'string');
}

function agentTrimHistory(history, cfg) {
  const limit = agentClampContextTokens(cfg && cfg.contextTokens);
  const budget = Math.max(800, limit - Math.min(8192, Math.round(limit * 0.25)));
  const systemTokens = agentEstimateTokens(agentSystemPrompt(cfg)) + agentToolsTokens();
  let total = history.reduce((n, m) => n + agentMessageTokens(m), 0);
  let start = 0;
  let lastUser = -1;
  for (let i = history.length - 1; i >= 0; i--) {
    if (agentIsRealUserMessage(history[i])) { lastUser = i; break; }
  }
  while (start < lastUser && total + systemTokens > budget) {
    total -= agentMessageTokens(history[start]);
    start++;
  }
  while (start < history.length && !agentIsRealUserMessage(history[start])) start++;
  if (start >= history.length) return history.slice(lastUser >= 0 ? lastUser : Math.max(0, history.length - 1));
  return history.slice(start);
}

function agentPushUserMessage(history, text) {
  history.push({ role: 'user', content: text });
}

function agentPushAssistantMessage(protocol, history, turn) {
  if (protocol === 'anthropic') {
    const blocks = [];
    if (turn.reasoning) blocks.push({ type: 'thinking', thinking: turn.reasoning });
    if (turn.content) blocks.push({ type: 'text', text: turn.content });
    for (const tc of turn.toolCalls) {
      let input = {};
      try {
        const parsed = JSON.parse(tc.argsText || '{}');
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) input = parsed;
      } catch (e) { /* keep empty input */ }
      blocks.push({ type: 'tool_use', id: tc.callId || tc.id, name: tc.name, input });
    }
    if (!blocks.length) blocks.push({ type: 'text', text: '' });
    history.push({ role: 'assistant', content: blocks });
    return;
  }
  if (protocol === 'responses') {
    if (turn.content) history.push({ role: 'assistant', content: turn.content });
    for (const tc of turn.toolCalls) {
      const item = { type: 'function_call', call_id: tc.callId || tc.id, name: tc.name, arguments: tc.argsText || '{}' };
      if (tc.itemId) item.id = tc.itemId;
      history.push(item);
    }
    return;
  }
  const msg = { role: 'assistant', content: turn.content || '' };
  if (turn.toolCalls.length) {
    msg.tool_calls = turn.toolCalls.map(tc => ({
      id: tc.callId || tc.id,
      type: 'function',
      function: { name: tc.name, arguments: tc.argsText || '{}' },
    }));
  }
  history.push(msg);
}

function agentPushToolResults(protocol, history, results) {
  if (protocol === 'anthropic') {
    const blocks = results.map(r => ({
      type: 'tool_result',
      tool_use_id: r.callId || r.id,
      content: r.output,
      ...(r.ok === false ? { is_error: true } : {}),
    }));
    history.push({ role: 'user', content: blocks });
    return;
  }
  if (protocol === 'responses') {
    for (const r of results) {
      history.push({ type: 'function_call_output', call_id: r.callId || r.id, output: r.output });
    }
    return;
  }
  for (const r of results) {
    history.push({ role: 'tool', tool_call_id: r.callId || r.id, content: r.output });
  }
}

function agentBuildRequestBody(cfg, protocol, history, stream) {
  const systemPrompt = agentSystemPrompt(cfg);
  const tools = agentAllTools();
  if (protocol === 'anthropic') {
    return {
      model: cfg.model,
      max_tokens: 8192,
      system: systemPrompt,
      messages: history,
      tools: tools.map(t => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters })),
      stream,
    };
  }
  if (protocol === 'responses') {
    return {
      model: cfg.model,
      instructions: systemPrompt,
      input: history,
      tools: tools.map(t => ({ type: 'function', name: t.function.name, description: t.function.description, parameters: t.function.parameters })),
      stream,
    };
  }
  return {
    model: cfg.model,
    messages: [{ role: 'system', content: systemPrompt }, ...history],
    tools,
    tool_choice: 'auto',
    temperature: 0.7,
    stream,
  };
}

function agentParseTurnJson(protocol, json) {
  const turn = { content: '', reasoning: '', toolCalls: [], usage: null, finishReason: '' };
  if (protocol === 'anthropic') {
    if (json.error) throw new Error(json.error.message || 'Anthropic 接口返回错误');
    for (const block of (Array.isArray(json.content) ? json.content : [])) {
      if (!block) continue;
      if (block.type === 'text' && typeof block.text === 'string') turn.content += block.text;
      else if (block.type === 'thinking' && typeof block.thinking === 'string') turn.reasoning += block.thinking;
      else if (block.type === 'tool_use') {
        turn.toolCalls.push({
          id: block.id || `call_${Date.now()}_${turn.toolCalls.length}`,
          callId: block.id || '',
          itemId: '',
          name: block.name || '',
          argsText: JSON.stringify(block.input || {}),
        });
      }
    }
    if (json.usage) turn.usage = { prompt: Number(json.usage.input_tokens) || 0, completion: Number(json.usage.output_tokens) || 0 };
    turn.finishReason = json.stop_reason || '';
  } else if (protocol === 'responses') {
    if (json.error) throw new Error(json.error.message || 'Responses 接口返回错误');
    for (const item of (Array.isArray(json.output) ? json.output : [])) {
      if (!item) continue;
      if (item.type === 'message') {
        for (const part of (Array.isArray(item.content) ? item.content : [])) {
          if (part && (part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') turn.content += part.text;
        }
      } else if (item.type === 'reasoning') {
        for (const part of (Array.isArray(item.summary) ? item.summary : [])) if (part && typeof part.text === 'string') turn.reasoning += part.text;
        for (const part of (Array.isArray(item.content) ? item.content : [])) if (part && typeof part.text === 'string') turn.reasoning += part.text;
      } else if (item.type === 'function_call') {
        turn.toolCalls.push({
          id: item.call_id || item.id || `call_${Date.now()}_${turn.toolCalls.length}`,
          callId: item.call_id || item.id || '',
          itemId: item.id || '',
          name: item.name || '',
          argsText: typeof item.arguments === 'string' ? item.arguments : JSON.stringify(item.arguments || {}),
        });
      }
    }
    if (json.usage) turn.usage = { prompt: Number(json.usage.input_tokens) || 0, completion: Number(json.usage.output_tokens) || 0 };
    turn.finishReason = json.status || '';
  } else {
    if (json.error) throw new Error(typeof json.error === 'string' ? json.error : (json.error.message || '接口返回错误'));
    const choice = json.choices && json.choices[0];
    if (!choice) throw new Error('接口返回格式不是 Chat Completions（缺少 choices）。请确认协议与 Base URL 匹配。');
    const msg = choice.message || {};
    turn.content = typeof msg.content === 'string' ? msg.content : '';
    turn.reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
    for (const tc of (Array.isArray(msg.tool_calls) ? msg.tool_calls : [])) {
      const id = (tc && tc.id) || `call_${Date.now()}_${turn.toolCalls.length}`;
      turn.toolCalls.push({
        id,
        callId: id,
        itemId: '',
        name: tc && tc.function && tc.function.name ? tc.function.name : '',
        argsText: tc && tc.function && typeof tc.function.arguments === 'string'
          ? tc.function.arguments
          : JSON.stringify((tc && tc.function && tc.function.arguments) || {}),
      });
    }
    if (json.usage) turn.usage = { prompt: Number(json.usage.prompt_tokens) || 0, completion: Number(json.usage.completion_tokens) || 0 };
    turn.finishReason = choice.finish_reason || '';
  }
  return turn;
}

function agentHandleStreamEvent(protocol, event, obj, turn, handlers) {
  const type = obj.type || event || '';
  if (protocol === 'anthropic') {
    if (type === 'error') throw new Error((obj.error && obj.error.message) || '流式响应出错');
    if (type === 'message_start' && obj.message && obj.message.usage) {
      turn.usage = { prompt: Number(obj.message.usage.input_tokens) || 0, completion: 0 };
      return;
    }
    if (type === 'content_block_start' && obj.content_block) {
      const idx = typeof obj.index === 'number' ? obj.index : 0;
      const cb = obj.content_block;
      if (cb.type === 'tool_use') {
        turn.toolCalls[idx] = { id: cb.id || `call_${Date.now()}_${idx}`, callId: cb.id || '', itemId: '', name: cb.name || '', argsText: '' };
      } else if (cb.type === 'text' && typeof cb.text === 'string' && cb.text) {
        turn.content += cb.text;
        if (handlers.onText) handlers.onText(cb.text);
      } else if (cb.type === 'thinking' && typeof cb.thinking === 'string' && cb.thinking) {
        turn.reasoning += cb.thinking;
        if (handlers.onReasoning) handlers.onReasoning(cb.thinking);
      }
      return;
    }
    if (type === 'content_block_delta' && obj.delta) {
      const idx = typeof obj.index === 'number' ? obj.index : 0;
      const d = obj.delta;
      if (d.type === 'text_delta' && typeof d.text === 'string') {
        turn.content += d.text;
        if (handlers.onText) handlers.onText(d.text);
      } else if (d.type === 'thinking_delta' && typeof d.thinking === 'string') {
        turn.reasoning += d.thinking;
        if (handlers.onReasoning) handlers.onReasoning(d.thinking);
      } else if (d.type === 'input_json_delta' && typeof d.partial_json === 'string') {
        const tc = turn.toolCalls[idx];
        if (tc) tc.argsText += d.partial_json;
      }
      return;
    }
    if (type === 'message_delta') {
      if (obj.delta && obj.delta.stop_reason) turn.finishReason = obj.delta.stop_reason;
      if (obj.usage && typeof obj.usage.output_tokens === 'number') {
        turn.usage = turn.usage || { prompt: 0, completion: 0 };
        turn.usage.completion = Number(obj.usage.output_tokens) || 0;
      }
    }
    return;
  }
  if (protocol === 'responses') {
    if (type === 'error') throw new Error(obj.message || '流式响应出错');
    if (type === 'response.failed') {
      const msg = obj.response && obj.response.error && obj.response.error.message;
      throw new Error(msg || '模型响应失败（response.failed）');
    }
    if (type === 'response.output_text.delta' && typeof obj.delta === 'string') {
      turn.content += obj.delta;
      if (handlers.onText) handlers.onText(obj.delta);
      return;
    }
    if ((type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') && typeof obj.delta === 'string') {
      turn.reasoning += obj.delta;
      if (handlers.onReasoning) handlers.onReasoning(obj.delta);
      return;
    }
    if (type === 'response.output_item.added' && obj.item && obj.item.type === 'function_call') {
      const tc = {
        id: obj.item.call_id || obj.item.id || `call_${Date.now()}_${turn.toolCalls.length}`,
        callId: obj.item.call_id || obj.item.id || '',
        itemId: obj.item.id || '',
        name: obj.item.name || '',
        argsText: typeof obj.item.arguments === 'string' ? obj.item.arguments : '',
      };
      turn.toolCalls.push(tc);
      turn._fcByIndex = turn._fcByIndex || {};
      turn._fcByItemId = turn._fcByItemId || {};
      turn._fcByIndex[obj.output_index] = tc;
      if (tc.itemId) turn._fcByItemId[tc.itemId] = tc;
      return;
    }
    if (type === 'response.function_call_arguments.delta') {
      const tc = (turn._fcByItemId && obj.item_id && turn._fcByItemId[obj.item_id])
        || (turn._fcByIndex && turn._fcByIndex[obj.output_index]);
      if (tc && typeof obj.delta === 'string') tc.argsText += obj.delta;
      return;
    }
    if (type === 'response.output_item.done' && obj.item && obj.item.type === 'function_call') {
      let tc = (turn._fcByItemId && obj.item.id && turn._fcByItemId[obj.item.id])
        || (turn._fcByIndex && turn._fcByIndex[obj.output_index]);
      if (!tc) {
        tc = {
          id: obj.item.call_id || obj.item.id || `call_${Date.now()}_${turn.toolCalls.length}`,
          callId: obj.item.call_id || obj.item.id || '',
          itemId: obj.item.id || '',
          name: obj.item.name || '',
          argsText: '',
        };
        turn.toolCalls.push(tc);
      }
      if (obj.item.call_id) { tc.callId = obj.item.call_id; tc.id = tc.id || obj.item.call_id; }
      if (typeof obj.item.arguments === 'string' && obj.item.arguments) tc.argsText = obj.item.arguments;
      return;
    }
    if (type === 'response.completed' && obj.response) {
      const u = obj.response.usage;
      if (u) turn.usage = { prompt: Number(u.input_tokens) || 0, completion: Number(u.output_tokens) || 0 };
      turn.finishReason = obj.response.status || 'completed';
    }
    return;
  }
  if (obj.error) throw new Error(typeof obj.error === 'string' ? obj.error : (obj.error.message || '流式响应出错'));
  if (obj.usage) turn.usage = { prompt: Number(obj.usage.prompt_tokens) || 0, completion: Number(obj.usage.completion_tokens) || 0 };
  const choice = obj.choices && obj.choices[0];
  if (!choice) return;
  if (choice.finish_reason) turn.finishReason = choice.finish_reason;
  const delta = choice.delta || {};
  const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : (typeof delta.reasoning === 'string' ? delta.reasoning : '');
  if (reasoning) {
    turn.reasoning += reasoning;
    if (handlers.onReasoning) handlers.onReasoning(reasoning);
  }
  if (typeof delta.content === 'string' && delta.content) {
    turn.content += delta.content;
    if (handlers.onText) handlers.onText(delta.content);
  }
  if (Array.isArray(delta.tool_calls)) {
    for (const d of delta.tool_calls) {
      if (!d) continue;
      const idx = typeof d.index === 'number' ? d.index : 0;
      if (!turn.toolCalls[idx]) turn.toolCalls[idx] = { id: '', callId: '', itemId: '', name: '', argsText: '' };
      const tc = turn.toolCalls[idx];
      if (d.id) { tc.id = d.id; tc.callId = d.id; }
      if (d.function) {
        if (typeof d.function.name === 'string' && d.function.name) tc.name += d.function.name;
        if (typeof d.function.arguments === 'string') tc.argsText += d.function.arguments;
      }
    }
  }
}

async function agentRequestModel(cfg, history, signal, handlers) {
  const protocol = agentNormalizeProtocol(cfg.protocol);
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const path = protocol === 'responses' ? 'responses' : (protocol === 'anthropic' ? 'messages' : 'chat/completions');
  const url = `${base}/${path}`;
  const headers = { 'Content-Type': 'application/json' };
  if (protocol === 'anthropic') {
    if (cfg.apiKey) headers['x-api-key'] = cfg.apiKey;
    headers['anthropic-version'] = '2023-06-01';
    headers['anthropic-dangerous-direct-browser-access'] = 'true';
  } else if (cfg.apiKey) {
    headers.Authorization = `Bearer ${cfg.apiKey}`;
  }
  const stream = cfg.stream !== false;
  const body = agentBuildRequestBody(cfg, protocol, history, stream);
  const res = await agentFetchWithRetry(url, { method: 'POST', headers, body: JSON.stringify(body) }, signal);
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (!stream || ct.includes('application/json') || !res.body || typeof res.body.getReader !== 'function') {
    const rawText = await res.text();
    let json = null;
    try { json = rawText ? JSON.parse(rawText) : null; } catch (e) { json = null; }
    if (!json) throw new Error('接口返回的不是合法 JSON。');
    return agentParseTurnJson(protocol, json);
  }
  const turn = { content: '', reasoning: '', toolCalls: [], usage: null, finishReason: '' };
  await agentReadSse(res, signal, (event, data) => {
    if (data === '[DONE]') return;
    let obj = null;
    try { obj = JSON.parse(data); } catch (e) { return; }
    agentHandleStreamEvent(protocol, event, obj, turn, handlers);
  });
  turn.toolCalls = turn.toolCalls.filter(Boolean);
  return turn;
}

function agentUpdateStatusUsage(usage) {
  if (!usage) return;
  agentState.totals.prompt += Number(usage.prompt) || 0;
  agentState.totals.completion += Number(usage.completion) || 0;
}

async function agentRunTurn(userText) {
  const cfg = agentLoadConfig();
  const protocol = agentNormalizeProtocol(cfg.protocol);
  const controller = new AbortController();
  agentState.abort = controller;
  const history = agentState.apiMessages;
  agentState.liveMessages = history;
  agentPushUserMessage(history, userText);
  let trimNotified = false;
  const applyTrim = () => {
    const before = history.length;
    const trimmed = agentTrimHistory(history, cfg);
    if (trimmed.length < before) {
      history.splice(0, history.length, ...trimmed);
      if (!trimNotified) {
        trimNotified = true;
        agentPush({ kind: 'info', text: `上下文超出上限，已自动裁剪 ${before - trimmed.length} 条较早消息。` });
      }
    }
    agentUpdateContextUI();
  };
  applyTrim();
  let rounds = 0;
  let verifyRounds = 0;
  let finished = false;
  try {
    while (rounds < AGENT_MAX_TOOL_ROUNDS && !finished) {
      if (controller.signal.aborted) return;
      rounds++;
      agentSetStatus(`思考中…（第 ${rounds} 轮，等待 ${cfg.model} 响应）`);
      const reasoningEntry = { kind: 'reasoning', text: '', streaming: true, pending: true };
      agentPush(reasoningEntry);
      const assistantEntry = { kind: 'assistant', text: '', streaming: true, _fresh: false };
      let hasReasoning = false;
      let hasText = false;
      let reasoningDropped = false;
      const dropEmptyReasoning = () => {
        if (hasReasoning || reasoningDropped) return;
        reasoningDropped = true;
        agentRemoveEntry(reasoningEntry);
      };
      const handlers = {
        onReasoning: (delta) => {
          if (!delta) return;
          if (!hasReasoning) {
            hasReasoning = true;
            reasoningEntry.pending = false;
          }
          reasoningEntry.text += delta;
          agentWithAutoScroll(() => agentPatchEntry(reasoningEntry));
        },
        onText: (delta) => {
          if (!delta) return;
          if (hasReasoning && !reasoningEntry.finished) agentFinishReasoning(reasoningEntry);
          else if (!hasReasoning) dropEmptyReasoning();
          assistantEntry.text += delta;
          if (!hasText) {
            hasText = true;
            agentPush(assistantEntry);
          }
          agentWithAutoScroll(() => agentPatchEntry(assistantEntry));
        },
      };
      let turn;
      try {
        turn = await agentRequestModel(cfg, history, controller.signal, handlers);
      } catch (err) {
        if (hasReasoning) agentFinishReasoning(reasoningEntry);
        else dropEmptyReasoning();
        if (hasText) { assistantEntry.streaming = false; agentPatchEntry(assistantEntry); }
        if (controller.signal.aborted || (err && err.name === 'AbortError')) return;
        agentPush({ kind: 'error', text: `请求失败：${err && err.message ? err.message : err}` });
        return;
      }
      if (controller.signal.aborted) {
        if (hasReasoning) agentFinishReasoning(reasoningEntry);
        else dropEmptyReasoning();
        return;
      }
      if (turn.reasoning && !hasReasoning) {
        reasoningEntry.text = turn.reasoning;
        reasoningEntry.pending = false;
        hasReasoning = true;
      }
      if (hasReasoning) agentFinishReasoning(reasoningEntry);
      else dropEmptyReasoning();
      if (turn.content && !hasText) {
        assistantEntry.text = turn.content;
        assistantEntry._fresh = true;
        agentPush(assistantEntry);
        hasText = true;
      }
      if (hasText) {
        assistantEntry.streaming = false;
        agentPatchEntry(assistantEntry);
      }
      agentUpdateStatusUsage(turn.usage);
      const content = String(turn.content || '').trim();
      const toolCalls = (turn.toolCalls || []).filter(tc => tc && tc.name);
      agentPushAssistantMessage(protocol, history, { content, reasoning: turn.reasoning || '', toolCalls });
      if (!toolCalls.length) {
        if (!content && turn.finishReason && !['stop', 'end_turn', 'completed'].includes(turn.finishReason)) {
          agentPush({ kind: 'error', text: `模型没有返回内容（finish_reason=${turn.finishReason}），可能触发了长度或内容限制。` });
        }
        applyTrim();
        if (cfg.verify !== false && verifyRounds < AGENT_MAX_VERIFY_ROUNDS) {
          const v = agentValidationSnapshot(false);
          if (v.error_count > 0) {
            verifyRounds++;
            const lines = v.errors.slice(0, 8).map((e, i) => `${i + 1}. ${e}`).join('\n');
            agentPush({ kind: 'info', text: `自动校验发现 ${v.error_count} 个错误，继续让 Agent 修复（第 ${verifyRounds}/${AGENT_MAX_VERIFY_ROUNDS} 次）。` });
            agentPushUserMessage(history, `自动校验发现 ${v.error_count} 个错误（${v.warning_count} 个警告）。请继续用工具修复，完成后再次检查：\n${lines}`);
            applyTrim();
            continue;
          }
        }
        finished = true;
        break;
      }
      const results = [];
      for (const tc of toolCalls) {
        if (controller.signal.aborted) return;
        const name = tc.name;
        const kernelTool = agentKernelTool(name);
        const label = AGENT_TOOL_LABELS[name] || agentMcpLabelFor(name) || (kernelTool && kernelTool.label) || name || '工具';
        agentSetStatus(`执行工具：${label}…`);
        let args = {};
        let argError = '';
        try {
          const parsed = JSON.parse(tc.argsText || '{}');
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('参数必须是 JSON 对象');
          args = parsed;
        } catch (err) {
          argError = `工具参数不是合法的 JSON 对象：${err && err.message ? err.message : err}`;
        }
        const entry = agentPush({
          kind: 'tool', name, label,
          text: agentSummarizeArgs(name, args),
          args: argError ? (tc.argsText || '') : args,
          pending: true,
        });
        let ok = true;
        let result;
        try {
          if (argError) throw new Error(argError);
          const out = await agentExecuteTool(name, args, controller.signal);
          if (out && out.summary) entry.text = out.summary;
          if (out && out.focusNode) entry.focusNode = out.focusNode;
          result = out && out.result !== undefined ? out.result : { ok: true, summary: out && out.summary ? out.summary : '' };
        } catch (err) {
          ok = false;
          const msg = err && err.message ? err.message : String(err);
          result = { ok: false, error: msg };
          entry.text = msg;
          entry.error = msg;
        }
        entry.pending = false;
        entry.ok = ok;
        const mutating = AGENT_MUTATING_TOOLS.includes(name) || Boolean(agentKernelTool(name) && agentKernelTool(name).mutating);
        if (mutating || name === 'validate_script') {
          const validation = agentValidationSnapshot(false);
          entry.validation = validation;
          if (result && typeof result === 'object' && !Array.isArray(result)) {
            result.validation = {
              error_count: validation.error_count,
              warning_count: validation.warning_count,
              errors: validation.errors.slice(0, 5),
              warnings: validation.warnings.slice(0, 3),
            };
          }
          if (ok && validation.error_count > 0) entry.text = `${entry.text} · 校验 ${validation.error_count} 个错误`;
          else if (ok && mutating) entry.text = `${entry.text} · 校验通过`;
        }
        entry.resultText = agentPrettyJson(result);
        agentWithAutoScroll(() => agentPatchEntry(entry));
        results.push({
          callId: tc.callId || tc.id,
          id: tc.id,
          name,
          ok,
          output: agentTruncate(JSON.stringify(result), AGENT_TOOL_RESULT_LIMIT),
        });
        agentUpdateContextUI();
      }
      agentPushToolResults(protocol, history, results);
      applyTrim();
    }
    if (!finished && !controller.signal.aborted) {
      agentPush({ kind: 'info', text: `已达到单轮工具调用上限（${AGENT_MAX_TOOL_ROUNDS} 轮），先停在这里；可以继续发消息让 Agent 接着做。` });
      applyTrim();
    }
  } finally {
    agentState.liveMessages = null;
    agentState.apiMessages = history;
    agentUpdateContextUI();
    agentScheduleSave();
  }
}

async function agentSend() {
  if (agentState.busy) return;
  const input = $('#agentInput');
  if (!input) return;
  const text = input.value.trim();
  if (!text) { input.focus(); return; }
  if (!agentIsConfigured()) {
    agentPush({ kind: 'error', text: '还没有配置模型接口。点击上方「设置」填写 Base URL、API Key 和模型后再试。' });
    agentOpenSettings();
    return;
  }
  input.value = '';
  agentAutoResizeInput();
  agentState.followBottom = true;
  agentPush({ kind: 'user', text });
  agentState.busy = true;
  agentUpdateBusyUI();
  try {
    if (!state.loaded || (state.scriptMode && !state.currentScriptId)) {
      try {
        const name = agentDefaultScriptName();
        const id = await createScript({ name, example: false });
        await openCreatedScriptTab(id, name);
        const newKey = agentCurrentChatKey();
        if (newKey !== agentState.chatKey) {
          try { localStorage.removeItem(agentState.chatKey || ''); } catch (e) { /* ignore */ }
          agentState.chatKey = newKey;
        }
        agentPush({ kind: 'info', text: `已新建脚本「${name}」，开始编辑。` });
      } catch (err) {
        agentPush({ kind: 'error', text: `新建脚本失败：${err && err.message ? err.message : err}` });
        return;
      }
    }
    await agentMcpEnsureReady();
    await agentRunTurn(text);
  } catch (err) {
    if (!(err && err.name === 'AbortError')) {
      agentPush({ kind: 'error', text: `出错了：${err && err.message ? err.message : err}` });
    }
  } finally {
    agentCancelPendingApprovals();
    agentState.busy = false;
    agentState.abort = null;
    agentUpdateBusyUI();
    agentUpdateContextUI();
    agentScheduleSave();
    const box = $('#agentMessages');
    if (box && !box.childNodes.length) agentRenderMessages();
  }
}

function agentStop() {
  if (!agentState.busy) return;
  const controller = agentState.abort;
  if (controller) {
    try { controller.abort(); } catch (e) { /* ignore */ }
  }
  agentCancelPendingApprovals();
  agentPush({ kind: 'info', text: '已停止本次请求。已经应用的修改保留在脚本里，可以用 Ctrl+Z 撤回。' });
}

function agentClearConversation() {
  if (agentState.busy) return;
  agentCancelPendingApprovals();
  agentState.entries = [];
  agentState.apiMessages = [];
  agentState.histories = {};
  agentState.liveMessages = null;
  agentState.totals = { prompt: 0, completion: 0 };
  agentSaveConversation();
  agentRenderMessages();
  agentUpdateBusyUI();
  agentUpdateContextUI();
}

function agentInit() {
  const input = $('#agentInput');
  const send = $('#btnAgentSend');
  const stop = $('#btnAgentStop');
  const settings = $('#btnAgentSettings');
  const clear = $('#btnAgentClear');
  if (send) send.addEventListener('click', () => { agentSend(); });
  if (stop) stop.addEventListener('click', agentStop);
  if (settings) settings.addEventListener('click', agentOpenSettings);
  if (clear) clear.addEventListener('click', agentClearConversation);
  if (input) {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        agentSend();
      }
    });
    input.addEventListener('input', agentAutoResizeInput);
  }
  const messages = $('#agentMessages');
  if (messages) {
    messages.addEventListener('scroll', () => {
      agentState.followBottom = agentIsNearBottom(messages);
      agentUpdateScrollButton();
    });
  }
  const scrollBtn = $('#btnAgentScrollBottom');
  if (scrollBtn) scrollBtn.addEventListener('click', agentScrollToBottom);
  window.addEventListener('resize', agentAutoResizeInput);
  agentSyncProtocolHistory(agentLoadConfig().protocol);
  agentLoadConversation(agentCurrentChatKey());
  agentMcpReload();
  agentRenderMessages();
  agentUpdateBusyUI();
  agentAutoResizeInput();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', agentInit);
} else {
  agentInit();
}

