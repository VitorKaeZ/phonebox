// Singleton AtlasOS store shared between the Global Floating Mascot AND the Atlas › Conversar page.
// Spec 1: one active conversation shared seamlessly; streaming SSE + reconnect + stop + live TTS + dashboard data.

import { atlasApi } from './api.js';
import { applySseEvent, latestSidePanelSurface, normalizeMessages, textOf } from './parse.js';
import { createSpeechStreamExtractor } from './sentences.js';
import { speechPlayer } from './speech.js';
import { atlasPrefs } from './theme.js';

class AtlasStore {
  constructor() {
    this.status = { configured: null, baseUrl: null, error: null };
    this.conversations = [];
    this.nextCursor = null;
    this.loadingList = false;
    this.activeId = null;
    this.messages = [];
    this.loadingMessages = false;
    this.streaming = false;
    this.streamAbort = null;
    this.lastEventId = null;
    this.error = null;
    this.selectedSurfaceId = null;

    // Dashboard / operational layers (Hoje, Aprovações, Agentes)
    this.resumo = null;
    this.pendingActions = [];
    this.agents = [];
    this.schedules = [];
    this.models = [];
    this.selectedModel = '';
    this.loadingDash = false;
    this.dashUpdatedAt = 0;

    // Navigation hook registered by Atlas widget
    this.atlasTabHandler = null;
    this.listeners = new Set();
    this.booted = false;
  }

  getState() {
    return {
      status: this.status,
      conversations: this.conversations,
      nextCursor: this.nextCursor,
      loadingList: this.loadingList,
      activeId: this.activeId,
      messages: this.messages,
      loadingMessages: this.loadingMessages,
      streaming: this.streaming,
      error: this.error,
      selectedSurfaceId: this.selectedSurfaceId,
      sidePanelSurface: this.resolveSidePanelSurface(),
      resumo: this.resumo,
      pendingActions: this.pendingActions,
      agents: this.agents,
      schedules: this.schedules,
      models: this.models,
      selectedModel: this.selectedModel,
      loadingDash: this.loadingDash,
      dashUpdatedAt: this.dashUpdatedAt,
    };
  }

  resolveSidePanelSurface() {
    if (this.selectedSurfaceId) {
      for (let m = this.messages.length - 1; m >= 0; m--) {
        const found = (this.messages[m].parts || []).find((p) => p.type === 'ui-surface' && p.id === this.selectedSurfaceId && !p.surface?.deleted);
        if (found) return found;
      }
    }
    return latestSidePanelSurface(this.messages);
  }

  setSelectedSurface(id) {
    this.selectedSurfaceId = id;
    this.emit();
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    const snap = this.getState();
    for (const fn of this.listeners) {
      try { fn(snap); } catch (e) { console.error(e); }
    }
  }

  registerAtlasTabHandler(fn) {
    this.atlasTabHandler = fn;
  }

  openAtlasTab(tab) {
    if (this.atlasTabHandler) this.atlasTabHandler(tab);
  }

  async ensureBoot() {
    if (this.booted) return;
    this.booted = true;
    await Promise.allSettled([this.refreshStatus(), this.loadConversations(), this.refreshDashboard(), this.loadModels()]);
  }

  async refreshStatus() {
    try {
      const s = await atlasApi.status();
      this.status = { configured: Boolean(s.configured), baseUrl: s.baseUrl || null, error: null };
    } catch (e) {
      this.status = { configured: false, baseUrl: null, error: e.message };
    }
    this.emit();
  }

  async loadModels() {
    try {
      const data = await atlasApi.listModels();
      const list = Array.isArray(data) ? data : (data?.models || []);
      this.models = list.map((m) => (typeof m === 'string' ? { id: m, label: m } : { id: m.id || m.model || '', label: m.label || m.name || m.id || '' })).filter((m) => m.id);
      this.emit();
    } catch (_) {}
  }

  setModel(modelId) {
    this.selectedModel = modelId || '';
    this.emit();
  }

  async loadConversations(append = false) {
    if (this.loadingList) return;
    this.loadingList = true;
    this.emit();
    try {
      const data = await atlasApi.listConversations(30, append ? this.nextCursor : null);
      const items = Array.isArray(data) ? data : (data?.conversations || data?.items || []);
      this.conversations = append ? [...this.conversations, ...items] : items;
      this.nextCursor = data?.nextCursor || data?.next_cursor || null;
      if (!append && !this.activeId && items.length > 0) {
        await this.selectConversation(items[0].id);
      }
    } catch (e) {
      this.error = `Não foi possível listar conversas: ${e.message}`;
    } finally {
      this.loadingList = false;
      this.emit();
    }
  }

  async selectConversation(id) {
    if (!id) return;
    speechPlayer.stop();
    this.abortLocalStream();
    this.activeId = id;
    this.selectedSurfaceId = null;
    this.error = null;
    this.loadingMessages = true;
    this.emit();
    try {
      const data = await atlasApi.getConversation(id);
      const rawMsgs = Array.isArray(data) ? data : (data?.messages || []);
      this.messages = normalizeMessages(rawMsgs);
      // If the conversation is currently streaming on the server, try a clean reconnect
      if (data?.running || data?.streaming || data?.activeRun) {
        this.loadingMessages = false;
        this.emit();
        void this.tryReconnect(id);
        return;
      }
    } catch (e) {
      this.error = `Erro ao abrir conversa: ${e.message}`;
      this.messages = [];
    } finally {
      this.loadingMessages = false;
      this.emit();
    }
  }

  async newConversation() {
    speechPlayer.stop();
    this.abortLocalStream();
    this.activeId = null;
    this.messages = [];
    this.selectedSurfaceId = null;
    this.error = null;
    this.emit();
  }

  abortLocalStream() {
    if (this.streamAbort) {
      try { this.streamAbort.abort(); } catch (_) {}
      this.streamAbort = null;
    }
    this.streaming = false;
  }

  async stop() {
    speechPlayer.stop();
    const id = this.activeId;
    this.abortLocalStream();
    if (this.messages.length) {
      const last = this.messages[this.messages.length - 1];
      if (last.role === 'assistant' && last.streaming) {
        this.messages = [...this.messages.slice(0, -1), { ...last, streaming: false }];
      }
    }
    this.emit();
    if (id) {
      try { await atlasApi.stopConversation(id); } catch (_) {}
    }
  }

  async tryReconnect(id) {
    const abort = new AbortController();
    this.streamAbort = abort;
    this.streaming = true;
    const assistantMsg = { id: `live-${Date.now()}`, role: 'assistant', parts: [], streaming: true, error: null };
    this.messages = [...this.messages, assistantMsg];
    this.emit();

    try {
      const ok = await atlasApi.reconnectStream(
        id,
        this.lastEventId,
        ({ event, data, id: evId }) => {
          if (evId) this.lastEventId = evId;
          this.foldAssistantFrame(assistantMsg.id, event, data, null);
        },
        abort.signal,
      );
      if (!ok) {
        this.messages = this.messages.filter((m) => m.id !== assistantMsg.id);
      }
    } catch (_) {
    } finally {
      if (this.streamAbort === abort) {
        this.streamAbort = null;
        this.streaming = false;
        this.finalizeAssistant(assistantMsg.id);
        this.emit();
      }
    }
  }

  async sendMessage(text, opts = {}) {
    const clean = String(text || '').trim();
    if (!clean || this.streaming) return;
    speechPlayer.stop();
    this.error = null;

    let convId = this.activeId;
    if (!convId) {
      try {
        const created = await atlasApi.createConversation(clean.slice(0, 64));
        convId = created?.id || created?.conversation?.id;
        if (!convId) throw new Error('Conversa não retornou ID');
        this.activeId = convId;
        this.conversations = [{ id: convId, title: created?.title || clean.slice(0, 64), updatedAt: new Date().toISOString() }, ...this.conversations];
      } catch (e) {
        this.error = `Não foi possível criar conversa: ${e.message}`;
        this.emit();
        return;
      }
    }

    const userMsg = { id: `u-${Date.now()}`, role: 'user', parts: [{ type: 'text', text: clean }], streaming: false, error: null };
    const assistantId = `a-${Date.now() + 1}`;
    const assistantMsg = { id: assistantId, role: 'assistant', parts: [], streaming: true, error: null };
    this.messages = [...this.messages, userMsg, assistantMsg];
    this.streaming = true;
    const abort = new AbortController();
    this.streamAbort = abort;
    this.lastEventId = null;
    this.emit();

    const speechExtractor = createSpeechStreamExtractor();
    const body = { content: clean, origin: opts.origin || 'text' };
    if (this.selectedModel) body.model = this.selectedModel;

    try {
      await atlasApi.streamMessage(
        convId,
        body,
        ({ event, data, id: evId }) => {
          if (evId) this.lastEventId = evId;
          if (event === 'meta' && data?.title) {
            this.conversations = this.conversations.map((c) => (c.id === convId ? { ...c, title: data.title, updatedAt: new Date().toISOString() } : c));
          }
          this.foldAssistantFrame(assistantId, event, data, speechExtractor);
        },
        abort.signal,
      );
      if (atlasPrefs.get().soundEnabled && !abort.signal.aborted) {
        const msg = this.messages.find((m) => m.id === assistantId);
        if (msg) {
          const rest = speechExtractor.flush(textOf(msg.parts));
          if (rest.length) speechPlayer.enqueueChunks(rest);
        }
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        this.messages = this.messages.map((m) =>
          m.id === assistantId ? { ...m, streaming: false, error: m.error || e.message || 'Falha na conexão com o Atlas.' } : m,
        );
      }
    } finally {
      if (this.streamAbort === abort) {
        this.streamAbort = null;
        this.streaming = false;
        this.finalizeAssistant(assistantId);
        this.emit();
        void this.refreshDashboard();
      }
    }
  }

  foldAssistantFrame(assistantId, event, data, speechExtractor) {
    let updatedMsg = null;
    this.messages = this.messages.map((m) => {
      if (m.id !== assistantId) return m;
      updatedMsg = applySseEvent(m, event, data);
      return updatedMsg;
    });
    if (updatedMsg && speechExtractor && atlasPrefs.get().soundEnabled) {
      const fullText = textOf(updatedMsg.parts);
      if (event === 'done') {
        const tail = speechExtractor.flush(fullText);
        if (tail.length) speechPlayer.enqueueChunks(tail);
      } else if (event === 'delta' || event === 'text' || event === 'token') {
        const closed = speechExtractor.push(fullText);
        if (closed.length) speechPlayer.enqueueChunks(closed);
      }
    }
    this.emit();
  }

  finalizeAssistant(assistantId) {
    this.messages = this.messages.map((m) => (m.id === assistantId ? { ...m, streaming: false } : m));
  }

  async refreshDashboard() {
    if (this.loadingDash) return;
    this.loadingDash = true;
    this.emit();
    const [resumoRes, actionsRes, agentsRes, schedRes] = await Promise.allSettled([
      atlasApi.getResumo(),
      atlasApi.listPendingActions(),
      atlasApi.listAgents(),
      atlasApi.listSchedules(),
    ]);
    if (resumoRes.status === 'fulfilled') this.resumo = resumoRes.value;
    if (actionsRes.status === 'fulfilled') this.pendingActions = actionsRes.value || [];
    if (agentsRes.status === 'fulfilled') {
      const d = agentsRes.value;
      this.agents = Array.isArray(d) ? d : (d?.agents || d?.items || []);
    }
    if (schedRes.status === 'fulfilled') {
      const d = schedRes.value;
      this.schedules = Array.isArray(d) ? d : (d?.agendamentos || d?.schedules || d?.items || []);
    }
    this.dashUpdatedAt = Date.now();
    this.loadingDash = false;
    this.emit();
  }

  async confirmPendingAction(id) {
    const out = await atlasApi.confirmPendingAction(id);
    await this.refreshDashboard();
    return out;
  }

  async rejectPendingAction(id) {
    const out = await atlasApi.rejectPendingAction(id);
    await this.refreshDashboard();
    return out;
  }

  async runSchedule(id) {
    await atlasApi.runSchedule(id);
    await this.refreshDashboard();
  }

  async toggleSchedule(id, ativo) {
    await atlasApi.toggleSchedule(id, ativo);
    await this.refreshDashboard();
  }
}

export const atlasStore = new AtlasStore();
