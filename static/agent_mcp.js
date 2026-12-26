/* ============================================================================
 * Agent MCP 客户端（Streamable HTTP / 旧版 HTTP+SSE）
 * 在浏览器里直接连接 MCP 服务器：initialize → tools/list → tools/call，
 * 把远端工具并入 Agent 工具列表（工具名形如 mcp__服务器__工具）。
 * ========================================================================== */

const AGENT_MCP_PROTOCOL_VERSION = '2025-06-18';
const AGENT_MCP_CLIENT_INFO = { name: 'PlotEditor', version: '0.6.0' };
function agentMcpClientInfo() {
  const info = window.PlotUpdater && typeof window.PlotUpdater.getVersionInfo === 'function'
    ? window.PlotUpdater.getVersionInfo()
    : null;
  return {
    name: AGENT_MCP_CLIENT_INFO.name,
    version: (info && info.version) || AGENT_MCP_CLIENT_INFO.version,
  };
}
const AGENT_MCP_CONNECT_TIMEOUT_MS = 15000;
const AGENT_MCP_CALL_TIMEOUT_MS = 60000;
const AGENT_MCP_MAX_TOOLS = 200;

const agentMcpState = {
  clients: new Map(),
  tools: [],
  toolByName: new Map(),
  epoch: 0,
  readyPromise: null,
  configSignature: '',
  lastFailureNotice: '',
};

function agentMcpError(message, extra) {
  const err = new Error(message);
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}

function agentMcpJsonRpcError(errObj) {
  if (!errObj) return '未知 JSON-RPC 错误';
  if (typeof errObj === 'string') return errObj;
  const code = errObj.code !== undefined ? ` (${errObj.code})` : '';
  return `${errObj.message || 'JSON-RPC 错误'}${code}`;
}

function agentMcpNormalizeHeaders(raw) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw)) {
    const key = String(k || '').trim();
    if (!key) continue;
    out[key] = String(v ?? '');
  }
  return out;
}

function agentMcpNormalizeServers(raw) {
  if (!Array.isArray(raw)) return [];
  const used = new Set();
  const out = [];
  let seq = 1;
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : '';
    if (!id || used.has(id)) {
      do { id = `mcp_${seq++}`; } while (used.has(id));
    }
    used.add(id);
    out.push({
      id,
      name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : `MCP ${out.length + 1}`,
      url: typeof item.url === 'string' ? item.url.trim() : '',
      headers: agentMcpNormalizeHeaders(item.headers),
      enabled: item.enabled !== false,
    });
  }
  return out;
}

function agentMcpParseHeadersText(text) {
  const raw = String(text || '').trim();
  if (!raw) return {};
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    throw new Error('MCP 请求头需要是合法的 JSON 对象，例如 {"Authorization":"Bearer xxx"}');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('MCP 请求头需要是 JSON 对象');
  return agentMcpNormalizeHeaders(parsed);
}

function agentMcpParseDraftServer(draft, index, headersText) {
  const url = String(draft.url || '').trim();
  const name = String(draft.name || '').trim() || `MCP ${index + 1}`;
  if (!url) throw new Error(`MCP 服务器「${name}」缺少地址`);
  let u;
  try {
    u = new URL(url);
  } catch (e) {
    throw new Error('MCP 服务器地址需要是 http(s) 开头的完整 URL');
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error('MCP 服务器地址需要是 http(s) 开头的完整 URL');
  const headers = agentMcpParseHeadersText(headersText);
  return {
    id: String(draft.id || `mcp_${index + 1}`),
    name,
    url,
    headers,
    enabled: draft.enabled !== false,
  };
}

function agentMcpMakeSignal(signal, timeoutMs) {
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = timeoutMs > 0 ? setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : null;
  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

function agentMcpAwaitPromise(promise, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    let done = false;
    const s = agentMcpMakeSignal(signal, timeoutMs);
    const finish = (fn, val) => {
      if (done) return;
      done = true;
      s.signal.removeEventListener('abort', onAbort);
      s.cleanup();
      fn(val);
    };
    const onAbort = () => {
      if (s.timedOut()) finish(reject, agentMcpError(`请求 MCP 服务器超时（${timeoutMs}ms）`));
      else finish(reject, agentMcpError('已停止 MCP 请求'));
    };
    if (s.signal.aborted) { onAbort(); return; }
    s.signal.addEventListener('abort', onAbort, { once: true });
    promise.then(v => finish(resolve, v), e => finish(reject, e));
  });
}

function agentMcpHeaders(client, extra = {}) {
  const headers = {};
  for (const [k, v] of Object.entries(client.headers || {})) {
    if (k && v !== undefined && v !== null) headers[k] = String(v);
  }
  for (const [k, v] of Object.entries(extra)) {
    if (v !== undefined && v !== null) headers[k] = String(v);
  }
  return headers;
}

async function agentMcpOpenSse(client, signal) {
  if (client.sseAbort) {
    try { client.sseAbort.abort(); } catch (e) { /* ignore */ }
  }
  const ctrl = new AbortController();
  client.sseAbort = ctrl;
  const onParentAbort = () => ctrl.abort();
  if (signal) {
    if (signal.aborted) ctrl.abort();
    else signal.addEventListener('abort', onParentAbort, { once: true });
  }
  client._parentSignal = signal || null;
  client._parentAbort = onParentAbort;
  let res;
  try {
    res = await fetch(client.url, {
      method: 'GET',
      headers: agentMcpHeaders(client, { Accept: 'text/event-stream' }),
      signal: ctrl.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw agentMcpError('连接 MCP 服务器超时或被中止');
    throw agentMcpError(`无法连接 ${client.url}：${err && err.message ? err.message : err}。请检查地址、网络，以及服务器是否允许浏览器跨域（CORS）访问。`);
  }
  if (!res.ok || !res.body) {
    const text = await res.text().catch(() => '');
    throw agentMcpError(`连接 MCP 服务器失败（HTTP ${res.status}）${text ? `：${text.slice(0, 200)}` : ''}`);
  }
  let endpointResolve;
  let endpointReject;
  const endpointPromise = new Promise((resolve, reject) => {
    endpointResolve = resolve;
    endpointReject = reject;
  });
  client.sseEndpointPromise = endpointPromise;
  client.sseEndpointReady = false;
  client.sseLoop = agentReadSse(res, ctrl.signal, (event, data) => {
    const name = String(event || '').trim();
    const trimmed = String(data || '').trim();
    if (!client.sseEndpointReady && (name === 'endpoint' || (name !== 'message' && trimmed && !trimmed.startsWith('{')))) {
      if (trimmed) {
        try { client.endpointUrl = new URL(trimmed, client.url).href; }
        catch (e) { client.endpointUrl = trimmed; }
        client.sseEndpointReady = true;
        endpointResolve(client.endpointUrl);
      }
      return;
    }
    let msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (msg && msg.id !== undefined && client.pending.has(msg.id)) {
      const p = client.pending.get(msg.id);
      client.pending.delete(msg.id);
      if (msg.error) p.reject(agentMcpError(`MCP 错误：${agentMcpJsonRpcError(msg.error)}`));
      else p.resolve(msg.result);
    }
  }).catch((err) => {
    if (ctrl.signal.aborted) return;
    const message = err && err.message ? err.message : String(err);
    if (!client.sseEndpointReady) endpointReject(agentMcpError(`MCP SSE 连接中断：${message}`));
    for (const p of client.pending.values()) p.reject(agentMcpError(`MCP SSE 连接中断：${message}`));
    client.pending.clear();
  });
  return endpointPromise;
}

async function agentMcpLegacyRequest(client, method, params, opts = {}) {
  const { notification = false, timeoutMs = AGENT_MCP_CONNECT_TIMEOUT_MS, signal } = opts;
  if (!client.endpointUrl) {
    if (!client.sseEndpointPromise) throw agentMcpError('MCP SSE 传输尚未建立');
    await agentMcpAwaitPromise(client.sseEndpointPromise, timeoutMs, signal);
  }
  const msg = { jsonrpc: '2.0', method };
  if (params !== undefined) msg.params = params;
  const id = notification ? null : client.nextId++;
  if (id !== null) msg.id = id;
  let pendingPromise = null;
  if (id !== null) {
    pendingPromise = new Promise((resolve, reject) => {
      client.pending.set(id, { resolve, reject });
    });
  }
  const s = agentMcpMakeSignal(signal, timeoutMs);
  const cleanupPending = () => { if (id !== null) client.pending.delete(id); };
  try {
    let res;
    try {
      res = await fetch(client.endpointUrl, {
        method: 'POST',
        headers: agentMcpHeaders(client, { 'Content-Type': 'application/json' }),
        body: JSON.stringify(msg),
        signal: s.signal,
      });
    } catch (err) {
      if (s.timedOut()) throw agentMcpError(`请求 MCP 服务器超时（${timeoutMs}ms）`);
      if (signal && signal.aborted) throw err;
      throw agentMcpError(`无法连接 MCP 服务器：${err && err.message ? err.message : err}。请检查服务器是否允许浏览器跨域（CORS）访问。`);
    }
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      throw agentMcpError(`MCP 服务器返回 HTTP ${res.status}${text ? `：${text.slice(0, 200)}` : ''}`, { status: res.status });
    }
    if (notification) return null;
    return await new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, val) => {
        if (done) return;
        done = true;
        s.signal.removeEventListener('abort', onAbort);
        cleanupPending();
        fn(val);
      };
      const onAbort = () => {
        if (s.timedOut()) finish(reject, agentMcpError(`请求 MCP 服务器超时（${timeoutMs}ms）`));
        else finish(reject, agentMcpError('已停止 MCP 请求'));
      };
      if (s.signal.aborted) { onAbort(); return; }
      s.signal.addEventListener('abort', onAbort, { once: true });
      pendingPromise.then(v => finish(resolve, v), e => finish(reject, e));
    });
  } finally {
    s.cleanup();
    cleanupPending();
  }
}

async function agentMcpHttpRequest(client, method, params, opts = {}) {
  const { notification = false, timeoutMs = AGENT_MCP_CONNECT_TIMEOUT_MS, signal } = opts;
  const id = notification ? null : client.nextId++;
  const msg = { jsonrpc: '2.0', method };
  if (params !== undefined) msg.params = params;
  if (id !== null) msg.id = id;
  const headers = agentMcpHeaders(client, {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  });
  if (client.sessionId) headers['Mcp-Session-Id'] = client.sessionId;
  if (client.protocolVersion) headers['MCP-Protocol-Version'] = client.protocolVersion;
  const s = agentMcpMakeSignal(signal, timeoutMs);
  let res;
  try {
    res = await fetch(client.url, { method: 'POST', headers, body: JSON.stringify(msg), signal: s.signal });
  } catch (err) {
    s.cleanup();
    if (s.timedOut()) throw agentMcpError(`连接 MCP 服务器超时（${timeoutMs}ms）`);
    if (signal && signal.aborted) throw err;
    throw agentMcpError(`无法连接 ${client.url}：${err && err.message ? err.message : err}。请检查地址、网络，以及服务器是否允许浏览器跨域（CORS）访问。`);
  }
  const sid = res.headers.get('mcp-session-id');
  if (sid) client.sessionId = sid;
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    s.cleanup();
    let detail = text.slice(0, 300);
    try {
      const j = JSON.parse(text);
      if (j && j.error) detail = typeof j.error === 'string' ? j.error : (j.error.message || detail);
    } catch (e) { /* ignore */ }
    throw agentMcpError(`MCP 服务器返回 HTTP ${res.status}${detail ? `：${detail}` : ''}`, { status: res.status });
  }
  if (notification) {
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
    s.cleanup();
    return null;
  }
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  try {
    if (ct.includes('text/event-stream')) {
      let found = false;
      let rpcError = '';
      let result;
      const DONE = { __mcpDone: true };
      try {
        await agentReadSse(res, s.signal, (event, data) => {
          if (data === '[DONE]') return;
          let obj;
          try { obj = JSON.parse(data); } catch (e) { return; }
          const items = Array.isArray(obj) ? obj : [obj];
          for (const item of items) {
            if (!item || item.id !== id) continue;
            if (item.error) {
              rpcError = agentMcpJsonRpcError(item.error);
              found = true;
              throw DONE;
            }
            result = item.result;
            found = true;
            throw DONE;
          }
        });
      } catch (err) {
        if (err !== DONE) throw err;
      }
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) { /* ignore */ }
      if (rpcError) throw agentMcpError(`MCP 错误：${rpcError}`);
      if (!found) throw agentMcpError('MCP 服务器关闭了响应流，但没有返回结果');
      return result;
    }
    const rawText = await res.text();
    if (!rawText.trim()) {
      if (notification) return null;
      throw agentMcpError('MCP 服务器返回了空响应');
    }
    let json;
    try {
      json = JSON.parse(rawText);
    } catch (e) {
      throw agentMcpError(`MCP 服务器返回的不是合法 JSON：${rawText.slice(0, 200)}`);
    }
    const items = Array.isArray(json) ? json : [json];
    const reply = items.find(item => item && item.id === id);
    if (!reply) throw agentMcpError('MCP 服务器响应缺少匹配的 id');
    if (reply.error) throw agentMcpError(`MCP 错误：${agentMcpJsonRpcError(reply.error)}`);
    return reply.result;
  } catch (err) {
    if (s.timedOut()) throw agentMcpError(`请求 MCP 服务器超时（${timeoutMs}ms）`);
    if (signal && signal.aborted) throw err;
    if (err && err.name === 'AbortError') throw agentMcpError('MCP 请求已中止');
    throw err;
  } finally {
    s.cleanup();
  }
}

function agentMcpRequestFor(client, method, params, opts = {}) {
  return client.transport === 'sse'
    ? agentMcpLegacyRequest(client, method, params, opts)
    : agentMcpHttpRequest(client, method, params, opts);
}

async function agentMcpListTools(client, signal) {
  const out = [];
  let cursor = '';
  for (let page = 0; page < 20; page++) {
    const res = await agentMcpRequestFor(client, 'tools/list', cursor ? { cursor } : {}, {
      timeoutMs: AGENT_MCP_CONNECT_TIMEOUT_MS,
      signal,
    });
    const list = res && Array.isArray(res.tools) ? res.tools : [];
    for (const tool of list) {
      if (tool && typeof tool.name === 'string' && tool.name.trim()) out.push(tool);
      if (out.length >= AGENT_MCP_MAX_TOOLS) break;
    }
    const next = res && typeof res.nextCursor === 'string' ? res.nextCursor : '';
    if (!next || next === cursor || out.length >= AGENT_MCP_MAX_TOOLS) break;
    cursor = next;
  }
  return out;
}

function agentMcpNewClient(server) {
  return {
    id: server.id,
    name: server.name || server.id || 'MCP',
    url: server.url,
    headers: server.headers || {},
    enabled: true,
    status: 'connecting',
    error: '',
    tools: [],
    transport: '',
    sessionId: '',
    protocolVersion: '',
    nextId: 1,
    pending: new Map(),
    sseAbort: null,
    sseEndpointPromise: null,
    sseEndpointReady: false,
    endpointUrl: '',
    sseLoop: null,
    serverInfo: null,
    capabilities: null,
    toolEntries: [],
  };
}

function agentMcpCloseClient(client) {
  if (!client) return;
  if (client.transport === 'http' && client.sessionId) {
    try {
      fetch(client.url, {
        method: 'DELETE',
        headers: agentMcpHeaders(client, {
          'Mcp-Session-Id': client.sessionId,
          'MCP-Protocol-Version': client.protocolVersion || AGENT_MCP_PROTOCOL_VERSION,
        }),
        keepalive: true,
      }).catch(() => {});
    } catch (e) { /* ignore */ }
  }
  try { if (client.sseAbort) client.sseAbort.abort(); } catch (e) { /* ignore */ }
  if (client._parentSignal && client._parentAbort) {
    try { client._parentSignal.removeEventListener('abort', client._parentAbort); } catch (e) { /* ignore */ }
  }
  for (const p of client.pending.values()) {
    try { p.reject(agentMcpError('MCP 连接已关闭')); } catch (e) { /* ignore */ }
  }
  client.pending.clear();
  client.tools = [];
  client.toolEntries = [];
}

async function agentMcpConnectClient(client, signal) {
  client.transport = 'http';
  client.nextId = 1;
  client.sessionId = '';
  client.protocolVersion = '';
  client.endpointUrl = '';
  client.sseEndpointPromise = null;
  client.sseEndpointReady = false;
  client.pending.clear();
  let init;
  try {
    init = await agentMcpHttpRequest(client, 'initialize', {
      protocolVersion: AGENT_MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: agentMcpClientInfo(),
    }, { timeoutMs: AGENT_MCP_CONNECT_TIMEOUT_MS, signal });
  } catch (err) {
    const status = err && err.status;
    if (status && ![400, 404, 405, 406, 415, 501].includes(status)) throw err;
    const httpMessage = err && err.message ? err.message : String(err);
    client.transport = 'sse';
    client.nextId = 1;
    client.sessionId = '';
    client.protocolVersion = '';
    try {
      await agentMcpOpenSse(client, signal);
      init = await agentMcpLegacyRequest(client, 'initialize', {
        protocolVersion: AGENT_MCP_PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: agentMcpClientInfo(),
      }, { timeoutMs: AGENT_MCP_CONNECT_TIMEOUT_MS, signal });
    } catch (err2) {
      throw agentMcpError(`Streamable HTTP 失败（${httpMessage}），HTTP+SSE 也失败（${err2 && err2.message ? err2.message : err2}）`);
    }
  }
  client.protocolVersion = (init && typeof init.protocolVersion === 'string' && init.protocolVersion) || AGENT_MCP_PROTOCOL_VERSION;
  client.serverInfo = init && init.serverInfo ? init.serverInfo : null;
  client.capabilities = init && init.capabilities ? init.capabilities : {};
  await agentMcpRequestFor(client, 'notifications/initialized', undefined, {
    notification: true,
    timeoutMs: AGENT_MCP_CONNECT_TIMEOUT_MS,
    signal,
  });
  client.tools = await agentMcpListTools(client, signal);
}

function agentMcpSlug(raw) {
  return String(raw || '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

function agentMcpServerSlug(server) {
  return agentMcpSlug(server.name) || agentMcpSlug(server.id) || 'server';
}

function agentMcpUniqueName(base, used) {
  const cleanBase = String(base || 'mcp_tool').slice(0, 64) || 'mcp_tool';
  let name = cleanBase;
  let n = 2;
  while (used.has(name)) {
    const suffix = `_${n++}`;
    name = `${cleanBase.slice(0, 64 - suffix.length)}${suffix}`;
  }
  return name;
}

function agentMcpInputSchema(schema) {
  let out = null;
  if (schema && typeof schema === 'object' && !Array.isArray(schema)) {
    try { out = JSON.parse(JSON.stringify(schema)); } catch (e) { out = null; }
  }
  if (!out || typeof out !== 'object' || Array.isArray(out)) out = { type: 'object', properties: {} };
  delete out.$schema;
  if (out.type !== 'object') out.type = 'object';
  if (!out.properties || typeof out.properties !== 'object' || Array.isArray(out.properties)) out.properties = {};
  return out;
}

function agentMcpToolDefs() {
  return agentMcpState.tools.map(m => ({
    type: 'function',
    function: {
      name: m.name,
      description: `[MCP · ${m.serverName}] ${m.tool.description || m.tool.title || m.tool.name}`,
      parameters: agentMcpInputSchema(m.tool.inputSchema),
    },
  }));
}

function agentAllTools() {
  if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.hasService === 'function' && window.PlotKernel.hasService('tools')) {
    const defs = window.PlotKernel.getService('tools').definitions();
    if (defs && defs.length) return defs;
  }
  if (!agentMcpState.tools.length) return AGENT_TOOLS;
  return AGENT_TOOLS.concat(agentMcpToolDefs());
}

function agentMcpRebuildIndex() {
  const used = new Set();
  const list = [];
  const byName = new Map();
  for (const client of agentMcpState.clients.values()) {
    client.toolEntries = [];
    if (client.status !== 'ready') continue;
    for (const tool of client.tools) {
      const base = `mcp__${agentMcpServerSlug(client)}__${agentMcpSlug(tool.name) || 'tool'}`;
      const name = agentMcpUniqueName(base, used);
      used.add(name);
      const mapping = {
        name,
        serverId: client.id,
        serverName: client.name,
        toolName: tool.name,
        tool,
      };
      list.push(mapping);
      byName.set(name, mapping);
      client.toolEntries.push(mapping);
    }
  }
  agentMcpState.tools = list;
  agentMcpState.toolByName = byName;
  agentMcpState.epoch++;
  agentToolsTokensCache = null;
  if (typeof window !== 'undefined' && window.PlotKernel && typeof window.PlotKernel.emitSync === 'function') {
    window.PlotKernel.emitSync('mcp/updated', {});
  }
}

function agentMcpSignature(servers) {
  return JSON.stringify((servers || []).map(s => ({
    id: s.id,
    name: s.name,
    url: s.url,
    headers: s.headers || {},
    enabled: s.enabled !== false,
  })));
}

async function agentMcpRunConnect(client) {
  client.status = 'connecting';
  client.error = '';
  try {
    await agentMcpConnectClient(client);
    client.status = 'ready';
    client.error = '';
    return true;
  } catch (err) {
    client.status = 'error';
    client.error = err && err.message ? err.message : String(err);
    agentMcpCloseClient(client);
    return false;
  }
}

function agentMcpReload(force = false) {
  const cfg = agentLoadConfig();
  const servers = (cfg.mcpServers || []).filter(s => s.enabled && s.url);
  const sig = agentMcpSignature(servers);
  if (!force && agentMcpState.readyPromise && agentMcpState.configSignature === sig) {
    return agentMcpState.readyPromise;
  }
  for (const client of agentMcpState.clients.values()) agentMcpCloseClient(client);
  agentMcpState.clients.clear();
  agentMcpState.configSignature = sig;
  agentMcpState.lastFailureNotice = '';
  agentMcpRebuildIndex();
  agentMcpState.readyPromise = (async () => {
    if (servers.length) {
      await Promise.all(servers.map(async (server) => {
        const client = agentMcpNewClient(server);
        agentMcpState.clients.set(client.id, client);
        await agentMcpRunConnect(client);
      }));
    }
    agentMcpRebuildIndex();
    agentUpdateContextUI();
    agentUpdateStatusText();
  })();
  return agentMcpState.readyPromise;
}

async function agentMcpRetryFailed() {
  const failed = [...agentMcpState.clients.values()].filter(c => c.status === 'error');
  if (!failed.length) return false;
  const results = await Promise.all(failed.map(c => agentMcpRunConnect(c)));
  if (results.some(Boolean)) {
    agentMcpRebuildIndex();
    agentUpdateContextUI();
    agentUpdateStatusText();
  }
  return results.some(Boolean);
}

async function agentMcpEnsureReady() {
  const cfg = agentLoadConfig();
  const servers = (cfg.mcpServers || []).filter(s => s.enabled && s.url);
  const sig = agentMcpSignature(servers);
  if (agentMcpState.configSignature !== sig || !agentMcpState.readyPromise) {
    agentMcpReload(true);
  }
  const pending = agentMcpState.readyPromise;
  if (pending) {
    const connecting = [...agentMcpState.clients.values()].some(c => c.status === 'connecting');
    if (connecting) agentSetStatus('连接 MCP 服务器…');
    await pending;
  }
  if (servers.length) {
    const failed = [...agentMcpState.clients.values()].filter(c => c.status === 'error');
    if (failed.length) {
      agentSetStatus('重试连接 MCP 服务器…');
      await agentMcpRetryFailed();
    }
  }
  const failedNow = [...agentMcpState.clients.values()].filter(c => c.status === 'error');
  if (failedNow.length) {
    const failSig = failedNow.map(c => `${c.id}:${c.error}`).join('|');
    if (failSig !== agentMcpState.lastFailureNotice) {
      agentMcpState.lastFailureNotice = failSig;
      agentPush({
        kind: 'info',
        text: `MCP 服务器连接失败：${failedNow.map(c => `${c.name}（${c.error}）`).join('；')}`,
      });
    }
  }
  agentUpdateStatusText();
}

async function agentMcpTestServer(server) {
  const client = agentMcpNewClient(server);
  try {
    await agentMcpConnectClient(client);
    return { ok: true, tools: client.tools.slice(), serverInfo: client.serverInfo };
  } finally {
    agentMcpCloseClient(client);
  }
}

async function agentMcpCallTool(mapping, args, signal) {
  const client = agentMcpState.clients.get(mapping && mapping.serverId);
  if (!client || client.status !== 'ready') {
    throw new Error(`MCP 服务器「${mapping ? mapping.serverName : ''}」未连接`);
  }
  return await agentMcpRequestFor(client, 'tools/call', {
    name: mapping.toolName,
    arguments: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
  }, {
    timeoutMs: AGENT_MCP_CALL_TIMEOUT_MS,
    signal,
  });
}

function agentMcpFormatResult(res) {
  const parts = [];
  if (res && typeof res === 'object') {
    for (const item of (Array.isArray(res.content) ? res.content : [])) {
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'text' && typeof item.text === 'string') {
        parts.push(item.text);
      } else if (item.type === 'image') {
        parts.push(`[image ${item.mimeType || 'image'}]`);
      } else if (item.type === 'audio') {
        parts.push(`[audio ${item.mimeType || 'audio'}]`);
      } else if (item.type === 'resource' && item.resource) {
        const r = item.resource;
        const head = `[resource ${r.uri || ''}${r.mimeType ? ` (${r.mimeType})` : ''}]`;
        parts.push(typeof r.text === 'string' ? `${head}\n${r.text}` : head);
      } else if (item.type === 'resource_link') {
        parts.push(`[resource_link ${item.uri || ''}${item.name ? ` ${item.name}` : ''}]`);
      } else if (typeof item.text === 'string') {
        parts.push(item.text);
      }
    }
    if (res.structuredContent !== undefined) {
      try {
        const structured = JSON.stringify(res.structuredContent);
        if (structured) parts.push(structured);
      } catch (e) { /* ignore */ }
    }
  }
  return { isError: Boolean(res && res.isError), output: parts.join('\n') };
}

function agentMcpLabelFor(name) {
  const mapping = agentMcpState.toolByName.get(name);
  return mapping ? `MCP · ${mapping.serverName} · ${mapping.toolName}` : '';
}
