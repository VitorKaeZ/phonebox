// AtlasOS Message, SafeMarkdown, VisualFrame, A2UI v1.0, PendingActionCard, Part Cards & Composer.
// Implements ALL THREE Security Locks from 2026-11-28-atlas-panel-conversation-design.md:
//   Lock 1: SafeMarkdown NEVER parses raw HTML; VisualFrame runs in opaque sandbox via postMessage only.
//   Lock 2: Closed A2UI conversation action list: ONLY 'os.navigate' (internal /path) and 'chat.reply'.
//   Lock 3: PendingActionCard checks server status and lets atlas_api decide/execute writes.

import { atlasApi } from './api.js';
import {
  A2UI_VERSION,
  GENERIC_PART_TYPES,
  isActionCall,
  isPathBinding,
  isSidePanelSurface,
  resolveRecord,
  resolveValue,
  sandboxVisualOf,
  setPointer,
  textOf,
} from './parse.js';
import { readVisualMessage, themedVisualHtml } from './theme.js';

const SAFE_LINK = /^(https:|mailto:)/i;
const SAFE_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,/i;
const MAX_REPLY = 4000;

export function el(tag, cls, ...children) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  for (const ch of children) {
    if (ch == null || ch === false) continue;
    node.append(typeof ch === 'string' || typeof ch === 'number' ? document.createTextNode(String(ch)) : ch);
  }
  return node;
}

// ============================================================ Lock 1a: SafeMarkdown (zero raw HTML)
function renderInline(text) {
  const frag = document.createDocumentFragment();
  const re = /(`[^`]+`|!\[[^\]]*\]\([^)]+\)|\[[^\]]+\]\([^)]+\)|\*\*[^*]+\*\*|__[^_]+__|~~[^~]+~~|\*[^*]+\*)/g;
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) frag.append(document.createTextNode(text.slice(last, m.index)));
    const tok = m[0];
    if (tok.startsWith('`')) {
      frag.append(el('code', 'at-code', tok.slice(1, -1)));
    } else if (tok.startsWith('![')) {
      const inner = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(tok);
      if (inner && SAFE_IMAGE.test(inner[2].trim())) {
        const img = el('img', 'at-md-img');
        img.src = inner[2].trim();
        img.alt = inner[1];
        img.loading = 'lazy';
        img.decoding = 'async';
        frag.append(img);
      }
    } else if (tok.startsWith('[')) {
      const inner = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(tok);
      if (inner) {
        const url = inner[2].trim();
        if (SAFE_LINK.test(url)) {
          const a = el('a', 'at-link', inner[1]);
          a.href = url;
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          frag.append(a);
        } else {
          frag.append(document.createTextNode(inner[1]));
        }
      }
    } else if (tok.startsWith('**') || tok.startsWith('__')) {
      frag.append(el('strong', null, tok.slice(2, -2)));
    } else if (tok.startsWith('~~')) {
      frag.append(el('del', null, tok.slice(2, -2)));
    } else if (tok.startsWith('*')) {
      frag.append(el('em', null, tok.slice(1, -1)));
    }
    last = re.lastIndex;
  }
  if (last < text.length) frag.append(document.createTextNode(text.slice(last)));
  return frag;
}

export function renderSafeMarkdown(text) {
  const wrap = el('div', 'at-md');
  if (!text) return wrap;
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    // Fenced code block
    if (/^```/.test(line.trim())) {
      const buf = [];
      i++;
      while (i < lines.length && !/^```/.test(lines[i].trim())) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      wrap.append(el('pre', 'at-pre', el('code', null, buf.join('\n'))));
      continue;
    }

    // Heading
    const hm = /^(#{1,4})\s+(.*)$/.exec(line);
    if (hm) {
      const lvl = Math.min(4, hm[1].length);
      wrap.append(el(`h${lvl}`, `at-h${lvl}`, renderInline(hm[2])));
      i++;
      continue;
    }

    // GFM Table
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])) {
      const splitRow = (r) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const headers = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thead = el('thead', null, el('tr', null, ...headers.map((h) => el('th', null, renderInline(h)))));
      const tbody = el('tbody', null, ...bodyRows.map((r) => el('tr', null, ...headers.map((_, idx) => el('td', null, renderInline(r[idx] || ''))))));
      wrap.append(el('div', 'at-tbl-wrap', el('table', 'at-tbl', thead, tbody)));
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const q = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        q.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      wrap.append(el('blockquote', 'at-quote', renderInline(q.join(' '))));
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const ul = el('ul', 'at-ul');
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        ul.append(el('li', null, renderInline(lines[i].replace(/^\s*[-*+]\s+/, ''))));
        i++;
      }
      wrap.append(ul);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const ol = el('ol', 'at-ol');
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        ol.append(el('li', null, renderInline(lines[i].replace(/^\s*\d+\.\s+/, ''))));
        i++;
      }
      wrap.append(ol);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---|___|\*\*\*)\s*$/.test(line)) {
      wrap.append(el('hr', 'at-hr'));
      i++;
      continue;
    }

    // Paragraph
    const para = [line];
    i++;
    while (
      i < lines.length
      && lines[i].trim()
      && !/^(```|#{1,4}\s|\s*[-*+]\s|\s*\d+\.\s|\s*>\s?)/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    wrap.append(el('p', 'at-p', renderInline(para.join('\n'))));
  }
  return wrap;
}

// ============================================================ Lock 1b: Opaque VisualFrame
const activeVisualListeners = new WeakMap();

export function renderVisualView(visual) {
  if (visual.status === 'generating') {
    return el('p', 'at-progress at-pulse', `Gerando visual · ${visual.title || 'Visual'}…`);
  }
  if (visual.status === 'failed' || !visual.html) {
    return el('p', 'at-visual-fallback', `O visual “${visual.title || 'Visual'}” não pôde ser mostrado.`);
  }
  const wrap = el('div', 'at-visual-wrap');
  const frame = document.createElement('iframe');
  frame.className = 'at-visual-frame';
  frame.title = visual.title || 'Visual do Atlas';
  frame.src = 'atlas/visual-frame.html';
  frame.setAttribute('sandbox', 'allow-scripts allow-popups');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.loading = 'lazy';
  frame.style.height = '340px';

  const onMessage = (event) => {
    if (!frame.isConnected) {
      window.removeEventListener('message', onMessage);
      return;
    }
    if (!frame.contentWindow || event.source !== frame.contentWindow) return;
    const msg = readVisualMessage(event.data);
    if (!msg) return;
    if (msg.type === 'ready') {
      frame.contentWindow.postMessage({ source: 'atlas-panel', type: 'render', html: themedVisualHtml(visual.html) }, '*');
    } else if (msg.type === 'height') {
      const h = Math.min(1400, Math.max(160, Math.ceil(msg.value)));
      frame.style.height = `${h}px`;
    } else if (msg.type === 'error') {
      // Never render error text coming from agent HTML
      wrap.replaceChildren(el('p', 'at-visual-fallback', `O visual “${visual.title || 'Visual'}” não pôde ser mostrado.`));
      window.removeEventListener('message', onMessage);
    }
  };
  window.addEventListener('message', onMessage);
  activeVisualListeners.set(frame, onMessage);
  wrap.append(frame);
  return wrap;
}

// ============================================================ Lock 2: Closed A2UI Conversation Actions
export function isInternalPath(to) {
  return (
    typeof to === 'string'
    && to.startsWith('/')
    && !to.includes('//')
    && !to.includes('\\')
    && !/[\u0000-\u001f\u007f]/.test(to)
  );
}

export function runConversationAction(action, handlers) {
  const name = action?.action?.name;
  const args = action?.action?.arguments || {};
  if (name === 'os.navigate' && isInternalPath(args.to)) {
    handlers?.navigate?.(args.to);
    return true;
  }
  if (name === 'chat.reply' && typeof args.text === 'string' && args.text.trim()) {
    handlers?.reply?.(args.text.trim().slice(0, MAX_REPLY));
    return true;
  }
  console.warn(`Atlas surface action ignored (closed list): ${String(name).slice(0, 64)}`);
  return false;
}

// ============================================================ A2UI v1.0 SurfaceRenderer
export function renderA2uiSurface(surface, handlers) {
  if (!surface || surface.deleted || !surface.components?.root) return null;
  const container = el('div', 'at-surface');
  let localModel = surface.dataModel || {};
  const activeTabs = {};

  const fireAction = (sourceComponentId, actionProp) => {
    if (!isActionCall(actionProp)) return;
    const call = actionProp['@call'];
    const resolvedArgs = resolveRecord(call.arguments || {}, localModel);
    runConversationAction(
      {
        version: A2UI_VERSION,
        action: {
          name: call.name,
          surfaceId: surface.surfaceId,
          sourceComponentId,
          arguments: resolvedArgs,
          timestamp: new Date().toISOString(),
        },
      },
      handlers,
    );
  };

  const renderTree = () => {
    const dm = localModel;
    const renderNode = (id, visited) => {
      if (visited.has(id)) return null;
      const comp = surface.components[id];
      if (!comp) return null;
      const nextVisited = new Set(visited);
      nextVisited.add(id);
      const kids = Array.isArray(comp.children) ? comp.children.filter((x) => typeof x === 'string') : [];
      const mountKids = () => kids.map((cid) => renderNode(cid, nextVisited)).filter(Boolean);

      switch (comp.component) {
        case 'Column':
          return el('div', 'at-sf-col', ...mountKids());
        case 'Row':
          return el('div', 'at-sf-row', ...mountKids());
        case 'Grid': {
          const cols = typeof comp.columns === 'number' ? Math.max(1, Math.min(4, comp.columns)) : 3;
          const g = el('div', 'at-sf-grid', ...mountKids());
          g.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
          return g;
        }
        case 'Card': {
          const title = comp.title ? String(resolveValue(comp.title, dm) ?? '') : '';
          return el('div', 'at-sf-card', title ? el('div', 'at-sf-card-t', title) : null, ...mountKids());
        }
        case 'Tabs': {
          const tabs = Array.isArray(comp.tabs) ? comp.tabs : [];
          const curId = activeTabs[comp.id] ?? tabs[0]?.id ?? tabs[0]?.label ?? '';
          const curTab = tabs.find((t) => (t.id ?? t.label) === curId) || tabs[0];
          const tabKids = curTab ? (curTab.child ? [curTab.child] : Array.isArray(curTab.children) ? curTab.children : []) : [];
          const bar = el('div', 'at-sf-tabs', ...tabs.map((tab) => {
            const tid = tab.id ?? tab.label;
            const btn = el('button', 'at-sf-tab' + (tid === (curTab?.id ?? curTab?.label) ? ' on' : ''), tab.label || tid);
            btn.type = 'button';
            btn.onclick = () => { activeTabs[comp.id] = tid; renderTree(); };
            return btn;
          }));
          return el('div', 'at-sf-col', bar, el('div', 'at-sf-col', ...tabKids.map((cid) => renderNode(cid, nextVisited)).filter(Boolean)));
        }
        case 'List': {
          const raw = resolveValue(comp.items, dm);
          const items = Array.isArray(raw) ? raw : [];
          return el('ul', 'at-sf-list', ...items.map((item) => {
            if (typeof item === 'string' || typeof item === 'number') return el('li', 'at-sf-li', String(item));
            const rec = item && typeof item === 'object' ? item : {};
            return el('li', 'at-sf-li at-sf-li-obj',
              el('div', 'at-min0',
                el('div', 'at-sf-li-t', String(rec.title ?? rec.label ?? '')),
                rec.subtitle ? el('div', 'at-sf-li-s', String(rec.subtitle)) : null,
              ),
              rec.meta ? el('span', 'at-sf-li-m', String(rec.meta)) : null,
            );
          }));
        }
        case 'Divider':
          return el('hr', 'at-hr');
        case 'Text': {
          const txt = String(resolveValue(comp.text, dm) ?? '');
          const variant = String(comp.variant ?? 'body');
          return el('div', `at-sf-txt at-sf-txt-${variant}`, txt);
        }
        case 'Badge': {
          const label = String(resolveValue(comp.label ?? comp.text, dm) ?? '');
          const tone = String(resolveValue(comp.tone, dm) ?? 'primary');
          return el('span', `at-badge at-tone-${tone}`, label);
        }
        case 'Metric': {
          const label = String(resolveValue(comp.label, dm) ?? '');
          const val = String(resolveValue(comp.value, dm) ?? '');
          const unit = typeof comp.unit === 'string' ? ` ${comp.unit}` : '';
          const delta = comp.delta ? String(resolveValue(comp.delta, dm) ?? '') : '';
          const tone = String(comp.tone ?? 'neutral');
          return el('div', 'at-sf-metric',
            el('span', 'at-sf-m-l', label),
            el('span', `at-sf-m-v at-val-${tone}`, `${val}${unit}`),
            delta ? el('span', 'at-sf-m-d', delta) : null,
          );
        }
        case 'Alert': {
          const title = comp.title ? String(resolveValue(comp.title, dm) ?? '') : '';
          const msg = String(resolveValue(comp.message, dm) ?? '');
          const tone = String(comp.tone ?? 'neutral');
          return el('div', `at-sf-alert at-tone-${tone}`, title ? el('strong', null, title) : null, el('span', null, msg));
        }
        case 'ProgressBar': {
          const pct = Math.max(0, Math.min(100, Number(resolveValue(comp.value, dm) ?? 0)));
          const fill = el('div', 'at-sf-prog-f');
          fill.style.width = `${pct}%`;
          return el('div', 'at-sf-prog', fill);
        }
        case 'Chart': {
          const title = comp.title ? String(resolveValue(comp.title, dm) ?? '') : '';
          const unit = typeof comp.unit === 'string' ? ` ${comp.unit}` : '';
          const raw = resolveValue(comp.data, dm);
          const data = Array.isArray(raw) ? raw : [];
          const maxV = Math.max(1, ...data.map((d) => Number(d?.value) || 0));
          return el('div', 'at-sf-card',
            title ? el('div', 'at-sf-m-l', title) : null,
            ...data.map((d) => {
              const bar = el('div', 'at-sf-prog-f');
              bar.style.width = `${Math.round(((Number(d?.value) || 0) / maxV) * 100)}%`;
              return el('div', 'at-sf-chart-row',
                el('span', 'at-trunc', String(d?.label ?? '')),
                el('div', 'at-sf-prog', bar),
                el('span', 'at-mono-r', `${d?.value ?? 0}${unit}`),
              );
            }),
          );
        }
        case 'Table': {
          const cols = Array.isArray(comp.columns) ? comp.columns : [];
          const raw = resolveValue(comp.rows, dm);
          const rows = Array.isArray(raw) ? raw : [];
          return el('div', 'at-tbl-wrap',
            el('table', 'at-tbl',
              el('thead', null, el('tr', null, ...cols.map((c) => el('th', c.align === 'right' ? 'r' : '', String(c.label || c.key))))),
              el('tbody', null, ...rows.map((r) => el('tr', null, ...cols.map((c) => el('td', c.align === 'right' ? 'r' : '', String(r?.[c.key] ?? '')))))),
            ),
          );
        }
        case 'TextField':
        case 'DatePicker': {
          const label = typeof comp.label === 'string' ? comp.label : '';
          const path = isPathBinding(comp.value) ? comp.value['@path'] : null;
          const inp = document.createElement('input');
          inp.type = comp.component === 'DatePicker' ? 'date' : 'text';
          inp.className = 'at-input';
          inp.value = String(resolveValue(comp.value, dm) ?? '');
          if (typeof comp.placeholder === 'string') inp.placeholder = comp.placeholder;
          inp.oninput = () => { if (path) localModel = setPointer(localModel, path, inp.value); };
          return el('label', 'at-field', label ? el('span', 'at-sf-m-l', label) : null, inp);
        }
        case 'TextArea': {
          const label = typeof comp.label === 'string' ? comp.label : '';
          const path = isPathBinding(comp.value) ? comp.value['@path'] : null;
          const ta = document.createElement('textarea');
          ta.className = 'at-input';
          ta.rows = typeof comp.rows === 'number' ? Math.max(2, Math.min(8, comp.rows)) : 3;
          ta.value = String(resolveValue(comp.value, dm) ?? '');
          ta.oninput = () => { if (path) localModel = setPointer(localModel, path, ta.value); };
          return el('label', 'at-field', label ? el('span', 'at-sf-m-l', label) : null, ta);
        }
        case 'Select':
        case 'ChoicePicker': {
          const label = typeof comp.label === 'string' ? comp.label : '';
          const path = isPathBinding(comp.value) ? comp.value['@path'] : null;
          const curVal = String(resolveValue(comp.value, dm) ?? '');
          const opts = Array.isArray(comp.options) ? comp.options : [];
          return el('div', 'at-field',
            label ? el('span', 'at-sf-m-l', label) : null,
            el('div', 'at-sf-row', ...opts.map((opt) => {
              const btn = el('button', 'at-chip' + (opt.value === curVal ? ' on' : ''), opt.label || opt.value);
              btn.type = 'button';
              btn.onclick = () => { if (path) { localModel = setPointer(localModel, path, opt.value); renderTree(); } };
              return btn;
            })),
          );
        }
        case 'Slider': {
          const label = typeof comp.label === 'string' ? comp.label : '';
          const path = isPathBinding(comp.value) ? comp.value['@path'] : null;
          const val = Number(resolveValue(comp.value, dm) ?? 50);
          const inp = document.createElement('input');
          inp.type = 'range';
          inp.min = String(comp.min ?? 0);
          inp.max = String(comp.max ?? 100);
          inp.step = String(comp.step ?? 1);
          inp.value = String(val);
          inp.className = 'at-range';
          const out = el('span', 'at-mono-r', String(val));
          inp.oninput = () => {
            out.textContent = inp.value;
            if (path) localModel = setPointer(localModel, path, Number(inp.value));
          };
          return el('label', 'at-field',
            el('div', 'at-sf-row-between', label ? el('span', 'at-sf-m-l', label) : el('span'), out),
            inp,
          );
        }
        case 'Checkbox':
        case 'Switch': {
          const label = typeof comp.label === 'string' ? comp.label : '';
          const path = isPathBinding(comp.value) ? comp.value['@path'] : null;
          const checked = Boolean(resolveValue(comp.value, dm));
          const inp = document.createElement('input');
          inp.type = 'checkbox';
          inp.checked = checked;
          inp.onchange = () => { if (path) localModel = setPointer(localModel, path, inp.checked); };
          return el('label', 'at-check', inp, el('span', null, label));
        }
        case 'Button': {
          const label = String(resolveValue(comp.label ?? comp.text, dm) ?? 'Ação');
          const primary = comp.variant === 'primary' || comp.tone === 'primary';
          const btn = el('button', 'at-btn' + (primary ? ' primary' : ''), label);
          btn.type = 'button';
          btn.onclick = () => fireAction(comp.id, comp.action ?? comp.onClick);
          return btn;
        }
        default:
          return kids.length ? el('div', 'at-sf-col', ...mountKids()) : null;
      }
    };

    const rootNode = renderNode('root', new Set());
    container.replaceChildren(...(rootNode ? [rootNode] : []));
  };

  renderTree();
  return container;
}

// ============================================================ Lock 3: PendingActionCard
const EFFECT_LABELS = { READ: 'só lê', WRITE: 'escreve', DELETE: 'apaga', EXTERNAL: 'mexe num sistema externo' };
const STATE_LABELS = { confirmed: 'Confirmada.', rejected: 'Recusada.', expired: 'Expirou sem resposta.' };
const toolName = (tool) => String(tool || 'ação').replace(/^mcp_/, '').replace(/_/g, ' ');

export function renderPendingActionCard(part, onReply) {
  const label = toolName(part.tool);
  const effect = part.effect ? EFFECT_LABELS[part.effect] : null;
  const card = el('div', 'at-pa-card');
  let state = 'pending';
  let errText = null;

  const argLines = Object.entries(part.args || {})
    .slice(0, 4)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`.slice(0, 160));

  const draw = () => {
    const open = state === 'pending' || state === 'sending';
    const foot = open
      ? el('div', 'at-sf-row',
          (() => {
            const b = el('button', 'at-btn primary', state === 'sending' ? 'Enviando…' : 'Confirmar');
            b.type = 'button';
            b.disabled = state === 'sending';
            b.onclick = () => decide('confirm');
            return b;
          })(),
          (() => {
            const b = el('button', 'at-btn', 'Cancelar');
            b.type = 'button';
            b.disabled = state === 'sending';
            b.onclick = () => decide('reject');
            return b;
          })(),
        )
      : el('p', 'at-pa-status', STATE_LABELS[state] || state);

    card.replaceChildren(
      el('p', 'at-pa-head', `O Atlas quer `, el('strong', null, label), effect ? ` (${effect}).` : '.'),
      part.rationale ? el('p', 'at-pa-rat', part.rationale) : null,
      argLines.length ? el('ul', 'at-pa-args', ...argLines.map((l) => el('li', null, l))) : null,
      foot,
      errText ? el('p', 'at-err', errText) : null,
    );
  };

  const decide = async (kind) => {
    state = 'sending';
    errText = null;
    draw();
    try {
      if (kind === 'confirm') {
        const outcome = await atlasApi.confirmPendingAction(part.id);
        state = 'confirmed';
        errText = outcome?.error || null;
        onReply?.(`Confirmei: ${label}.`);
      } else {
        await atlasApi.rejectPendingAction(part.id);
        state = 'rejected';
        onReply?.(`Recusei: ${label}.`);
      }
    } catch (_) {
      const next = await atlasApi.pendingActionStatus(part.id).catch(() => 'pending');
      state = next;
      if (next === 'pending') errText = 'Não foi possível responder agora. Tente de novo.';
    }
    draw();
  };

  draw();
  if (part.id) {
    atlasApi.pendingActionStatus(part.id).then((next) => {
      if (state === 'pending' && next !== 'pending') {
        state = next;
        draw();
      }
    }).catch(() => {});
  }
  return card;
}

// ============================================================ Part Cards
const TOOL_LABELS = {
  list_boards: 'consultando Quadros',
  search_cards: 'procurando nos Quadros',
  get_card: 'lendo um card',
  buscar_na_web: 'pesquisando na web',
  ler_pagina: 'lendo uma página',
  buscar_documentos: 'procurando nos documentos',
  list_events: 'consultando a agenda',
  find_free_time: 'procurando horário livre',
  delegate: 'chamando um agente',
  query_finance: 'consultando as finanças',
};

const toolLabel = (t) => TOOL_LABELS[t] || `usando ${toolName(t)}`;

function progressSteps(parts) {
  const out = [];
  for (const p of parts || []) {
    if (p.type === 'step') out.push(`${toolLabel(p.tool)}${p.detail ? ` “${String(p.detail).slice(0, 80)}”` : ''}`);
    else if (p.type === 'tool') out.push(toolLabel(p.name));
    else if (p.type === 'agent-run' && Array.isArray(p.activity)) {
      for (const a of p.activity) out.push(`${toolLabel(a.tool)}${a.detail ? ` “${String(a.detail).slice(0, 80)}”` : ''}`);
    }
  }
  return out;
}

function renderProgressLine(parts, streaming) {
  const steps = progressSteps(parts);
  if (!steps.length) return null;
  if (streaming) return el('p', 'at-progress at-pulse', `${steps[steps.length - 1]}…`);
  return el('details', 'at-steps',
    el('summary', null, `Passos (${steps.length})`),
    el('ol', null, ...steps.map((s) => el('li', null, s))),
  );
}

function domainOf(uri) {
  try {
    const u = new URL(uri);
    return u.protocol === 'https:' ? u.hostname.replace(/^www\./, '') : null;
  } catch (_) {
    return null;
  }
}

function renderSources(sources) {
  const safe = (sources || []).filter((s) => s && domainOf(s.uri));
  if (!safe.length) return null;
  return el('ul', 'at-sources', ...safe.map((s) => {
    const dom = domainOf(s.uri);
    const a = el('a', 'at-src-pill', el('span', 'at-trunc', s.title || dom), el('span', 'at-src-dom', dom));
    a.href = s.uri;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    return el('li', null, a);
  }));
}

function formatBytes(size) {
  const n = Number(size) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`;
}

function renderFileCard(file) {
  const a = el('a', 'at-file-card',
    el('span', 'at-trunc', file.filename || 'arquivo'),
    el('span', 'at-mono-r', formatBytes(file.size)),
    el('span', null, '↓'),
  );
  a.href = atlasApi.fileUrl(file.id);
  a.download = file.filename || 'arquivo';
  return a;
}

function renderGenericCard(part) {
  let title = 'Bloco do Atlas';
  let summary = 'Este bloco ainda não tem cartão no painel.';
  if (part.type === 'script') { title = `Script ${part.script || ''}`; summary = part.timedOut ? 'tempo esgotado' : part.ok ? 'concluído' : 'terminou com erro'; }
  else if (part.type === 'skill-search') { title = 'Skills encontradas'; summary = `${(part.results || []).length} resultado(s)`; }
  else if (part.type === 'board-card') { title = part.title || 'Card'; summary = `${part.boardName || ''} · ${part.listName || ''}`; }
  else if (part.type === 'entry-review') { title = 'Documentos de gasto'; summary = `${(part.documentIds || []).length} documento(s) para revisar`; }
  else if (part.type === 'scheduled-action') { title = part.name || 'Agendamento'; summary = part.summary || ''; }
  else if (part.type === 'calendar-event') { title = part.title || 'Evento'; summary = part.startAt ? new Date(part.startAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }) : ''; }
  else if (part.type === 'agent-run') { title = part.description || 'Agente'; summary = ({ running: 'trabalhando', done: 'concluiu', incomplete: 'parou antes de terminar', failed: 'falhou' })[part.status] || ''; }
  return el('div', 'at-generic-card',
    el('div', 'at-generic-t', title),
    summary ? el('div', 'at-generic-s', summary) : null,
  );
}

// ============================================================ MessageView
export function renderMessage(message, opts = {}) {
  const { surfaces = 'inline', onReply, onNavigate, onListen, onOpenSurface } = opts;
  if (message.role === 'user') {
    return el('div', 'at-msg at-msg-user', textOf(message.parts));
  }
  const handlers = { navigate: onNavigate || (() => {}), reply: onReply || (() => {}) };
  const article = el('article', 'at-msg at-msg-assistant');
  article.setAttribute('aria-label', 'Resposta do Atlas');

  const prog = renderProgressLine(message.parts, message.streaming);
  if (prog) article.append(prog);

  let sourcesPart = null;
  for (const part of message.parts || []) {
    if (!part) continue;
    if (part.type === 'text') {
      article.append(renderSafeMarkdown(part.text));
    } else if (part.type === 'file') {
      article.append(renderFileCard(part.file));
    } else if (part.type === 'memory') {
      article.append(el('p', 'at-meta-line', `${part.action === 'remember' ? 'Anotei' : 'Esqueci'}: ${(part.facts || []).join('; ')}`));
    } else if (part.type === 'skill') {
      const verb = ({ used: 'Usei a skill', created: 'Criei a skill', installed: 'Instalei a skill' })[part.action] || 'Skill';
      article.append(el('p', 'at-meta-line', `${verb} ${part.name || ''}`));
    } else if (part.type === 'pending-action') {
      article.append(renderPendingActionCard(part, handlers.reply));
    } else if (part.type === 'visual') {
      article.append(renderVisualView(part));
    } else if (part.type === 'ui-surface') {
      if (part.surface?.deleted) continue;
      const visual = sandboxVisualOf(part.surface);
      if (visual) {
        article.append(renderVisualView(visual));
      } else if (surfaces === 'adaptive' && isSidePanelSurface(part)) {
        const title = part.surface.title || 'painel';
        const btn = el('button', 'at-btn at-open-side', `◫ Abrir ${title} ao lado`);
        btn.type = 'button';
        btn.onclick = () => onOpenSurface?.(part.id);
        article.append(btn);
      } else {
        const sf = renderA2uiSurface(part.surface, handlers);
        if (sf) article.append(sf);
      }
    } else if (part.type === 'sources') {
      sourcesPart = part;
    } else if (part.type === 'step' || part.type === 'tool' || part.type === 'work') {
      continue;
    } else if (GENERIC_PART_TYPES.has(part.type) || part.type === 'unknown') {
      article.append(renderGenericCard(part));
    }
  }

  if (sourcesPart) {
    const sl = renderSources(sourcesPart.sources);
    if (sl) article.append(sl);
  }

  if (message.streaming && !textOf(message.parts) && !prog) {
    article.append(el('p', 'at-progress at-pulse', 'Atlas pensando…'));
  }

  if (message.error) {
    article.append(el('p', 'at-err', message.error));
  }

  const txt = textOf(message.parts);
  if (!message.streaming && txt && onListen) {
    const btn = el('button', 'at-listen-btn', '🔊 ouvir');
    btn.type = 'button';
    btn.setAttribute('aria-label', 'Ouvir esta resposta');
    btn.onclick = () => onListen(txt);
    article.append(btn);
  }

  return article;
}

// ============================================================ Composer
export function createComposer({ placeholder = 'Escreva para o Atlas…', onSend, onStop, onToggleLive }) {
  const form = el('form', 'at-composer');
  const input = document.createElement('textarea');
  input.className = 'at-comp-input';
  input.rows = 1;
  input.placeholder = placeholder;
  input.autocomplete = 'off';

  const micBtn = el('button', 'at-icon-btn at-mic-btn', '🎙️');
  micBtn.type = 'button';
  micBtn.title = 'Voz ao vivo (Spec 2)';
  micBtn.setAttribute('aria-label', 'Voz ao vivo');
  micBtn.onclick = () => onToggleLive?.();

  const sendBtn = el('button', 'at-btn primary at-send-btn', 'Enviar');
  sendBtn.type = 'submit';

  const stopBtn = el('button', 'at-btn danger at-stop-btn', 'Parar');
  stopBtn.type = 'button';
  stopBtn.hidden = true;
  stopBtn.onclick = () => onStop?.();

  const submit = () => {
    const txt = input.value.trim();
    if (!txt) return;
    input.value = '';
    input.style.height = 'auto';
    onSend?.(txt);
  };

  form.onsubmit = (e) => { e.preventDefault(); submit(); };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = `${Math.min(110, input.scrollHeight)}px`;
  });

  form.append(input, micBtn, sendBtn, stopBtn);

  return {
    root: form,
    input,
    update({ streaming, liveState }) {
      sendBtn.hidden = Boolean(streaming);
      stopBtn.hidden = !streaming;
      input.disabled = Boolean(streaming);
      const liveOn = liveState && liveState.state !== 'idle' && liveState.state !== 'error';
      micBtn.classList.toggle('live-on', Boolean(liveOn));
      micBtn.title = liveOn ? 'Encerrar voz ao vivo' : 'Voz ao vivo';
    },
  };
}
