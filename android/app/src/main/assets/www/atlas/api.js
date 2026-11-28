// Direct client to PhoneBoxAgent's /agent/api/atlas/* proxy (credentials stay strictly on the PC).
// Automatically uses the Android APK's native pinned-TLS bridge (atlasFetch / atlasStreamStart) when running
// inside the PhoneBox Android app, or standard browser fetch() when running in /panel/.
import { API, PANEL_HEADERS, bridge } from '../main.js';

const baseUrl = () => `${API}/atlas`;

function makeHeaders(extra = {}) {
  return { ...PANEL_HEADERS, ...extra };
}

// ============================================================ Android Native Bridge Transport
let nextReqId = 1;
const pendingFetches = new Map();
const pendingStreams = new Map();

if (typeof window !== 'undefined') {
  window.__pbAtlasResp = (reqId, jsonStr) => {
    const entry = pendingFetches.get(reqId);
    if (!entry) return;
    pendingFetches.delete(reqId);
    try {
      entry.resolve(JSON.parse(jsonStr));
    } catch (e) {
      entry.reject(e);
    }
  };
  window.__pbAtlasStream = (reqId, jsonStr) => {
    const entry = pendingStreams.get(reqId);
    if (!entry) return;
    let msg;
    try { msg = JSON.parse(jsonStr); } catch (_) { return; }
    if (msg.kind === 'frame') {
      let parsed = msg.data;
      try { parsed = JSON.parse(msg.data); } catch (_) {}
      entry.onFrame({ event: msg.event || 'message', data: parsed, id: msg.id || null });
    } else if (msg.kind === 'end') {
      pendingStreams.delete(reqId);
      entry.resolve(msg.status === 200);
    } else if (msg.kind === 'error') {
      pendingStreams.delete(reqId);
      const err = new Error(msg.message || `HTTP ${msg.status || 502}`);
      err.status = msg.status || 502;
      entry.reject(err);
    }
  };
}

function decodeBase64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes.buffer;
}

function nativeFetch(method, path, body = null, contentType = null, expectBinary = false, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new DOMException('Aborted', 'AbortError')); return; }
    const reqId = `af-${nextReqId++}`;
    pendingFetches.set(reqId, { resolve, reject });
    if (signal) {
      signal.addEventListener('abort', () => {
        if (pendingFetches.delete(reqId)) reject(new DOMException('Aborted', 'AbortError'));
      }, { once: true });
    }
    bridge.atlasFetch(reqId, method, `/api/atlas${path}`, body, contentType, Boolean(expectBinary));
  });
}

function nativeStream(method, path, body, lastEventId, onFrame, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { resolve(false); return; }
    const reqId = `as-${nextReqId++}`;
    pendingStreams.set(reqId, { onFrame, resolve, reject });
    if (signal) {
      signal.addEventListener('abort', () => {
        if (pendingStreams.delete(reqId)) {
          try { bridge.atlasStreamCancel(reqId); } catch (_) {}
          resolve(false);
        }
      }, { once: true });
    }
    bridge.atlasStreamStart(reqId, method, `/api/atlas${path}`, body, lastEventId || null);
  });
}

// ============================================================ Unified Request Helpers
async function requestJson(path, opts = {}) {
  const method = (opts.method || 'GET').toUpperCase();
  const bodyStr = typeof opts.body === 'string' ? opts.body : null;
  if (bridge?.atlasFetch) {
    const resp = await nativeFetch(method, path, bodyStr, opts.headers?.['Content-Type'] || (bodyStr ? 'application/json' : null), false, opts.signal);
    let data = null;
    if (resp.body) {
      try { data = JSON.parse(resp.body); } catch (_) { data = { raw: resp.body }; }
    }
    if (resp.status < 200 || resp.status >= 300) {
      const err = new Error(data?.error || data?.message || `HTTP ${resp.status}`);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  const res = await fetch(`${baseUrl()}${path}`, {
    cache: 'no-store',
    credentials: 'same-origin',
    ...opts,
    headers: makeHeaders(opts.headers),
  });
  const text = await res.text();
  let data = null;
  if (text) {
    try { data = JSON.parse(text); } catch (_) { data = { raw: text }; }
  }
  if (!res.ok) {
    const err = new Error(data?.error || data?.message || `HTTP ${res.status}`);
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

/** Parses an SSE ReadableStream emitting { event, data, id } frames without buffering. */
export async function consumeSse(response, onFrame, signal) {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let eventName = 'message';
  let eventId = null;
  let dataLines = [];

  const flush = () => {
    if (!dataLines.length) {
      eventName = 'message';
      eventId = null;
      return;
    }
    const raw = dataLines.join('\n');
    let parsed = raw;
    try { parsed = JSON.parse(raw); } catch (_) {}
    onFrame({ event: eventName, data: parsed, id: eventId });
    eventName = 'message';
    eventId = null;
    dataLines = [];
  };

  try {
    while (true) {
      if (signal?.aborted) break;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (line === '') {
          flush();
        } else if (line.startsWith(':')) {
          continue;
        } else if (line.startsWith('event:')) {
          eventName = line.slice(6).trim() || 'message';
        } else if (line.startsWith('id:')) {
          eventId = line.slice(3).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    if (buffer.trim()) {
      if (buffer.startsWith('data:')) dataLines.push(buffer.slice(5).trimStart());
      flush();
    }
  } finally {
    try { reader.releaseLock(); } catch (_) {}
  }
}

export const atlasApi = {
  status: () => requestJson('/status'),

  listConversations: (limit = 30, cursor = null) => {
    const q = new URLSearchParams({ limit: String(limit) });
    if (cursor) q.set('cursor', cursor);
    return requestJson(`/chat/conversations?${q.toString()}`);
  },

  getConversation: (id) => requestJson(`/chat/conversations/${encodeURIComponent(id)}`),

  createConversation: (title) =>
    requestJson('/chat/conversations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(title ? { title } : {}),
    }),

  deleteConversation: (id) =>
    requestJson(`/chat/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  async streamMessage(conversationId, body, onFrame, signal) {
    const path = `/chat/conversations/${encodeURIComponent(conversationId)}/stream`;
    const bodyStr = JSON.stringify(body);
    if (bridge?.atlasStreamStart) {
      await nativeStream('POST', path, bodyStr, null, onFrame, signal);
      return;
    }
    const res = await fetch(`${baseUrl()}${path}`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: makeHeaders({ 'Content-Type': 'application/json', Accept: 'text/event-stream' }),
      body: bodyStr,
      signal,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      let msg = `HTTP ${res.status}`;
      try { msg = JSON.parse(txt)?.error || msg; } catch (_) {}
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }
    await consumeSse(res, onFrame, signal);
  },

  async reconnectStream(conversationId, lastEventId, onFrame, signal) {
    const path = `/chat/conversations/${encodeURIComponent(conversationId)}/stream`;
    if (bridge?.atlasStreamStart) {
      try {
        return await nativeStream('GET', path, null, lastEventId, onFrame, signal);
      } catch (_) {
        return false;
      }
    }
    const headers = makeHeaders({ Accept: 'text/event-stream' });
    if (lastEventId) headers['Last-Event-ID'] = lastEventId;
    const res = await fetch(`${baseUrl()}${path}`, {
      method: 'GET',
      cache: 'no-store',
      credentials: 'same-origin',
      headers,
      signal,
    });
    if (res.status === 204 || res.status === 404) return false;
    if (!res.ok) return false;
    await consumeSse(res, onFrame, signal);
    return true;
  },

  stopConversation: (id) =>
    requestJson(`/chat/conversations/${encodeURIComponent(id)}/stop`, { method: 'POST' }),

  async synthesizeSpeech(text, signal) {
    const bodyStr = JSON.stringify({ text });
    if (bridge?.atlasFetch) {
      const resp = await nativeFetch('POST', '/chat/speech', bodyStr, 'application/json', true, signal);
      if (resp.status < 200 || resp.status >= 300) {
        const err = new Error(`TTS HTTP ${resp.status}`);
        err.status = resp.status;
        throw err;
      }
      return decodeBase64ToArrayBuffer(resp.body);
    }
    const res = await fetch(`${baseUrl()}/chat/speech`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'same-origin',
      headers: makeHeaders({ 'Content-Type': 'application/json' }),
      body: bodyStr,
      signal,
    });
    if (!res.ok) {
      const err = new Error(`TTS HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.arrayBuffer();
  },

  listModels: () => requestJson('/chat/models'),

  fileUrl: (fileId) => `${baseUrl()}/chat/files/${encodeURIComponent(fileId)}`,

  async listPendingActions() {
    try {
      const data = await requestJson('/pending-actions');
      return Array.isArray(data) ? data : (data?.actions || data?.items || []);
    } catch (e) {
      if (e.status === 404) {
        const legacy = await requestJson('/acoes-pendentes');
        return Array.isArray(legacy) ? legacy : (legacy?.acoes || legacy?.items || []);
      }
      throw e;
    }
  },

  async pendingActionStatus(id) {
    try {
      const data = await requestJson(`/pending-actions/${encodeURIComponent(id)}`);
      const st = data?.status || data?.state;
      if (st === 'confirmed' || st === 'rejected' || st === 'expired' || st === 'pending') return st;
      return 'pending';
    } catch (e) {
      if (e.status === 404) return 'expired';
      return 'pending';
    }
  },

  confirmPendingAction: (id) =>
    requestJson(`/pending-actions/${encodeURIComponent(id)}/confirm`, { method: 'POST' }),

  rejectPendingAction: (id) =>
    requestJson(`/pending-actions/${encodeURIComponent(id)}/reject`, { method: 'POST' }),

  getResumo: () => requestJson('/painel/resumo'),
  listAgents: () => requestJson('/agents'),
  listSchedules: () => requestJson('/agendamentos'),
  runSchedule: (id) => requestJson(`/agendamentos/${encodeURIComponent(id)}/executar`, { method: 'POST' }),
  toggleSchedule: (id, ativo) =>
    requestJson(`/agendamentos/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ativo }),
    }),

  liveWsUrl() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${proto}//${location.host}${baseUrl()}/live`;
  },
};
