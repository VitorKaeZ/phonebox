// Message part normalization, SSE event folding, and A2UI v1.0 surface state helpers.
// Aligned 1:1 with gvi_painel-atlas-chat/src/atlas/chat/{parse,parts,surfaces}.ts and src/a2ui/protocol.ts.

export const A2UI_VERSION = '1.0';
export const GENERIC_PART_TYPES = new Set([
  'script',
  'skill-search',
  'board-card',
  'entry-review',
  'scheduled-action',
  'calendar-event',
  'agent-run',
]);

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);

export function normalizePointer(pointer) {
  if (!pointer || pointer === '/') return '/';
  return pointer.startsWith('/') ? pointer : `/${pointer}`;
}

export function isSafePointer(pointer) {
  const norm = normalizePointer(pointer);
  if (norm === '/') return true;
  const segments = norm.slice(1).split('/');
  if (segments.length > 24) return false;
  return segments.every((seg) => seg.length > 0 && !FORBIDDEN_SEGMENTS.has(seg));
}

export function getPointer(data, pointer) {
  if (!isSafePointer(pointer)) return undefined;
  const norm = normalizePointer(pointer);
  if (norm === '/') return data;
  const segments = norm.slice(1).split('/');
  let cur = data;
  for (const raw of segments) {
    if (cur == null || typeof cur !== 'object') return undefined;
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    cur = cur[key];
  }
  return cur;
}

export function setPointer(data, pointer, value) {
  if (!isSafePointer(pointer)) return data;
  const norm = normalizePointer(pointer);
  if (norm === '/') {
    return value && typeof value === 'object' && !Array.isArray(value) ? { ...value } : data;
  }
  const clone = typeof structuredClone === 'function' ? structuredClone(data) : JSON.parse(JSON.stringify(data || {}));
  const segments = norm.slice(1).split('/');
  let cur = clone;
  for (let i = 0; i < segments.length - 1; i++) {
    const key = segments[i].replace(/~1/g, '/').replace(/~0/g, '~');
    const next = cur[key];
    if (next == null || typeof next !== 'object' || Array.isArray(next)) cur[key] = {};
    cur = cur[key];
  }
  const last = segments[segments.length - 1].replace(/~1/g, '/').replace(/~0/g, '~');
  cur[last] = value;
  return clone;
}

export function isPathBinding(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && typeof value['@path'] === 'string' && Object.keys(value).length === 1);
}

export function isActionCall(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const call = value['@call'];
  return Boolean(call && typeof call === 'object' && !Array.isArray(call) && typeof call.name === 'string');
}

export function resolveValue(value, dataModel) {
  return isPathBinding(value) ? getPointer(dataModel, value['@path']) : value;
}

export function resolveRecord(record, dataModel) {
  const out = {};
  for (const [key, val] of Object.entries(record || {})) {
    if (isPathBinding(val)) out[key] = getPointer(dataModel, val['@path']);
    else if (Array.isArray(val)) out[key] = val.map((item) => resolveValue(item, dataModel));
    else if (val && typeof val === 'object') out[key] = resolveRecord(val, dataModel);
    else out[key] = val;
  }
  return out;
}

export function applyA2uiMessage(prev, msg) {
  if (!msg || typeof msg !== 'object') return prev;
  if (msg.createSurface) {
    const c = msg.createSurface;
    return {
      surfaceId: c.surfaceId,
      catalogId: c.catalogId || 'https://gvi.solutions/a2ui/catalogs/base/v1',
      title: c.title,
      components: prev?.surfaceId === c.surfaceId ? { ...prev.components } : {},
      dataModel: prev?.surfaceId === c.surfaceId ? { ...prev.dataModel } : {},
      deleted: false,
    };
  }
  if (msg.updateComponents) {
    const u = msg.updateComponents;
    const base = prev ?? { surfaceId: u.surfaceId, catalogId: 'https://gvi.solutions/a2ui/catalogs/base/v1', components: {}, dataModel: {} };
    const next = { ...base.components };
    for (const comp of u.components || []) {
      if (comp && typeof comp.id === 'string') next[comp.id] = comp;
    }
    return { ...base, components: next };
  }
  if (msg.updateDataModel) {
    const u = msg.updateDataModel;
    const base = prev ?? { surfaceId: u.surfaceId, catalogId: 'https://gvi.solutions/a2ui/catalogs/base/v1', components: {}, dataModel: {} };
    return { ...base, dataModel: setPointer(base.dataModel || {}, u.path || '/', u.value) };
  }
  if (msg.deleteSurface) {
    return prev ? { ...prev, deleted: true } : null;
  }
  return prev;
}

export function sandboxVisualOf(surface) {
  const root = surface?.components?.root;
  if (!root || root.component !== 'SandboxVisual') return null;
  const status = root.status === 'ready' || root.status === 'failed' ? root.status : 'generating';
  return {
    title: typeof root.title === 'string' ? root.title : (surface.title || 'Visual'),
    status,
    html: typeof root.html === 'string' ? root.html : null,
    error: typeof root.error === 'string' ? root.error : null,
  };
}

export function inferSurfaceLayout(surface) {
  if (!surface || !surface.components) return 'inline';
  const comps = Object.values(surface.components);
  if (comps.length >= 9) return 'side-panel';
  for (const c of comps) {
    if (c.component === 'Table' || c.component === 'Chart' || c.component === 'Tabs') return 'side-panel';
    if (c.component === 'Grid' && (c.columns ?? 3) >= 3 && (c.children?.length ?? 0) >= 3) return 'side-panel';
  }
  return 'inline';
}

export function isSidePanelSurface(part) {
  return part?.type === 'ui-surface' && !part.surface?.deleted && !sandboxVisualOf(part.surface) && inferSurfaceLayout(part.surface) === 'side-panel';
}

export function latestSidePanelSurface(messages) {
  for (let m = messages.length - 1; m >= 0; m--) {
    const parts = messages[m].parts || [];
    for (let p = parts.length - 1; p >= 0; p--) {
      if (isSidePanelSurface(parts[p])) return parts[p];
    }
  }
  return null;
}

export function textOf(parts) {
  return (parts || [])
    .filter((p) => p && p.type === 'text' && typeof p.text === 'string')
    .map((p) => p.text)
    .join('\n\n')
    .trim();
}

function normalizePersistedPart(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const type = raw.type;
  if (type === 'text') return typeof raw.text === 'string' ? { type: 'text', text: raw.text } : null;
  if (type === 'pending-action' || type === 'pending_action') {
    return {
      type: 'pending-action',
      id: String(raw.id || raw.actionId || ''),
      tool: String(raw.tool || raw.name || 'acao'),
      effect: raw.effect || null,
      rationale: raw.rationale || raw.reason || raw.description || null,
      args: raw.args && typeof raw.args === 'object' ? raw.args : {},
    };
  }
  if (type === 'ui-surface' || type === 'ui_surface') {
    if (raw.surface) return { type: 'ui-surface', id: String(raw.id || raw.surface.surfaceId || 'surface'), surface: raw.surface };
    if (Array.isArray(raw.messages)) {
      let surface = null;
      for (const m of raw.messages) surface = applyA2uiMessage(surface, m);
      if (surface) return { type: 'ui-surface', id: String(raw.id || surface.surfaceId), surface };
    }
    return null;
  }
  if (type === 'visual') {
    return {
      type: 'visual',
      id: String(raw.id || 'visual'),
      title: String(raw.title || 'Visual'),
      status: raw.status || (raw.html ? 'ready' : 'generating'),
      html: typeof raw.html === 'string' ? raw.html : null,
      error: raw.error || null,
    };
  }
  if (type === 'sources') {
    const list = Array.isArray(raw.sources) ? raw.sources : Array.isArray(raw.items) ? raw.items : [];
    return { type: 'sources', sources: list };
  }
  if (type === 'file') {
    const f = raw.file || raw;
    return { type: 'file', file: { id: String(f.id || ''), filename: String(f.filename || f.name || 'arquivo'), size: Number(f.size || 0) } };
  }
  if (type === 'step') return { type: 'step', tool: String(raw.tool || raw.name || 'passo'), detail: raw.detail || null };
  if (type === 'tool') return { type: 'tool', name: String(raw.name || raw.tool || 'ferramenta') };
  if (type === 'work') return { type: 'work', elapsedMs: Number(raw.elapsedMs || 0) };
  if (type === 'memory') return { type: 'memory', action: raw.action === 'forget' ? 'forget' : 'remember', facts: Array.isArray(raw.facts) ? raw.facts : [] };
  if (type === 'skill') return { type: 'skill', action: raw.action || 'used', name: String(raw.name || '') };
  if (GENERIC_PART_TYPES.has(type)) return raw;
  return { type: 'unknown', raw };
}

export function normalizeMessages(rawMessages) {
  if (!Array.isArray(rawMessages)) return [];
  return rawMessages.map((m, idx) => {
    const role = String(m.role || '').toLowerCase() === 'user' ? 'user' : 'assistant';
    let parts = [];
    if (Array.isArray(m.parts) && m.parts.length) {
      parts = m.parts.map(normalizePersistedPart).filter(Boolean);
    } else if (typeof m.content === 'string' && m.content) {
      parts = [{ type: 'text', text: m.content }];
    } else if (typeof m.text === 'string' && m.text) {
      parts = [{ type: 'text', text: m.text }];
    }
    return {
      id: String(m.id || `msg-${idx}`),
      role,
      parts,
      streaming: false,
      error: m.error || null,
      createdAt: m.createdAt || m.created_at || null,
    };
  });
}

/** Applies one SSE frame onto an in-progress assistant message (mutating a cloned parts array). */
export function applySseEvent(message, event, data) {
  const parts = [...(message.parts || [])];
  const appendText = (chunk) => {
    if (!chunk || typeof chunk !== 'string') return;
    const last = parts[parts.length - 1];
    if (last && last.type === 'text') {
      parts[parts.length - 1] = { ...last, text: last.text + chunk };
    } else {
      parts.push({ type: 'text', text: chunk });
    }
  };

  if (event === 'delta' || event === 'text' || event === 'token') {
    const chunk = typeof data === 'string' ? data : (data?.delta ?? data?.text ?? data?.content ?? '');
    appendText(chunk);
    return { ...message, parts };
  }

  if (event === 'step') {
    parts.push({ type: 'step', tool: String(data?.tool || data?.name || 'passo'), detail: data?.detail || null });
    return { ...message, parts };
  }

  if (event === 'tool' || event === 'tool_call') {
    parts.push({ type: 'tool', name: String(data?.name || data?.tool || 'ferramenta') });
    return { ...message, parts };
  }

  if (event === 'sources') {
    const list = Array.isArray(data) ? data : (data?.sources || []);
    const idx = parts.findIndex((p) => p.type === 'sources');
    if (idx >= 0) parts[idx] = { type: 'sources', sources: list };
    else parts.push({ type: 'sources', sources: list });
    return { ...message, parts };
  }

  if (event === 'file') {
    const f = data?.file || data;
    if (f) parts.push({ type: 'file', file: { id: String(f.id || ''), filename: String(f.filename || f.name || 'arquivo'), size: Number(f.size || 0) } });
    return { ...message, parts };
  }

  if (event === 'memory') {
    parts.push({ type: 'memory', action: data?.action === 'forget' ? 'forget' : 'remember', facts: Array.isArray(data?.facts) ? data.facts : [] });
    return { ...message, parts };
  }

  if (event === 'skill') {
    parts.push({ type: 'skill', action: data?.action || 'used', name: String(data?.name || '') });
    return { ...message, parts };
  }

  if (event === 'pending-action' || event === 'pending_action') {
    const id = String(data?.id || data?.actionId || `pa-${Date.now()}`);
    const part = {
      type: 'pending-action',
      id,
      tool: String(data?.tool || data?.name || 'acao'),
      effect: data?.effect || null,
      rationale: data?.rationale || data?.reason || data?.description || null,
      args: data?.args && typeof data.args === 'object' ? data.args : {},
    };
    const idx = parts.findIndex((p) => p.type === 'pending-action' && p.id === id);
    if (idx >= 0) parts[idx] = part;
    else parts.push(part);
    return { ...message, parts };
  }

  if (event === 'ui-surface' || event === 'ui_surface' || event === 'a2ui') {
    const incoming = data?.message || data;
    const surfaceId = String(
      data?.surfaceId
      || data?.surface?.surfaceId
      || incoming?.createSurface?.surfaceId
      || incoming?.updateComponents?.surfaceId
      || incoming?.updateDataModel?.surfaceId
      || incoming?.deleteSurface?.surfaceId
      || 'surface',
    );
    const idx = parts.findIndex((p) => p.type === 'ui-surface' && p.id === surfaceId);
    let nextSurface = data?.surface || (idx >= 0 ? parts[idx].surface : null);
    if (!data?.surface) {
      if (Array.isArray(data?.messages)) {
        for (const m of data.messages) nextSurface = applyA2uiMessage(nextSurface, m);
      } else {
        nextSurface = applyA2uiMessage(nextSurface, incoming);
      }
    }
    if (nextSurface) {
      const part = { type: 'ui-surface', id: surfaceId, surface: nextSurface };
      if (idx >= 0) parts[idx] = part;
      else parts.push(part);
    }
    return { ...message, parts };
  }

  if (event === 'visual') {
    const id = String(data?.id || 'visual');
    const part = {
      type: 'visual',
      id,
      title: String(data?.title || 'Visual'),
      status: data?.status || (data?.html ? 'ready' : 'generating'),
      html: typeof data?.html === 'string' ? data.html : null,
      error: data?.error || null,
    };
    const idx = parts.findIndex((p) => p.type === 'visual' && p.id === id);
    if (idx >= 0) parts[idx] = part;
    else parts.push(part);
    return { ...message, parts };
  }

  if (GENERIC_PART_TYPES.has(event) && data && typeof data === 'object') {
    const id = data.id ? String(data.id) : null;
    const part = { ...data, type: event };
    const idx = id ? parts.findIndex((p) => p.type === event && p.id === id) : -1;
    if (idx >= 0) parts[idx] = part;
    else parts.push(part);
    return { ...message, parts };
  }

  if (event === 'error') {
    const msg = typeof data === 'string' ? data : (data?.error || data?.message || 'Erro durante a resposta do Atlas.');
    return { ...message, parts, error: msg, streaming: false };
  }

  if (event === 'done') {
    return { ...message, parts, streaming: false };
  }

  return message;
}
