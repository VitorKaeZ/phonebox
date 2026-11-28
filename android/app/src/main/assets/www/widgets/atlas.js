// Native PhoneBox AtlasOS Widget (W.atlas) — 100% aligned with GVI OS 3C + Spec 1 Conversation + Spec 2 Live Voice.
// Shares the EXACT same singleton atlasStore and speechPlayer as the Global Floating Mascot (zero duplicate mascot!).

import { W } from '../registry.js';
import { liveVoice } from '../atlas/live-voice.js';
import { navigateAtlasPath } from '../atlas/mascot.js';
import { createComposer, el, renderA2uiSurface, renderMessage } from '../atlas/render.js';
import { speechPlayer } from '../atlas/speech.js';
import { atlasStore } from '../atlas/store.js';
import { MASCOTS, PALETTES, atlasPrefs } from '../atlas/theme.js';

const TABS = [
  { id: 'chat', label: 'Conversar' },
  { id: 'today', label: 'Hoje' },
  { id: 'approvals', label: 'Aprovações' },
  { id: 'agents', label: 'Agentes' },
  { id: 'settings', label: 'Configuração' },
];

W.atlas = {
  needs: [],
  create(box, { o }) {
    box.classList.add('w-atlas');
    let activeTab = TABS.some((t) => t.id === o?.initialTab) ? o.initialTab : 'chat';
    let sidebarOpen = true;
    let sidePanelDismissed = false;
    let liveState = liveVoice.getState();
    let lastChatKey = '';

    // Prevent PhoneBox horizontal page swipe from fighting internal scrolling
    for (const ev of ['wheel']) {
      box.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    }

    // ---- Top navigation strip (GVI OS 3C style)
    const header = el('div', 'at-w-head');
    const brand = el('div', 'at-w-brand', el('span', 'at-w-dot'), el('b', null, 'AtlasOS'));
    const tabBar = el('div', 'at-w-tabs');
    const rightTools = el('div', 'at-w-tools');

    const modelSel = document.createElement('select');
    modelSel.className = 'at-select';
    modelSel.title = 'Modelo do Atlas';
    modelSel.onchange = () => atlasStore.setModel(modelSel.value);

    const soundBtn = el('button', 'at-icon-btn');
    soundBtn.type = 'button';
    soundBtn.onclick = () => atlasPrefs.setSoundEnabled(!atlasPrefs.get().soundEnabled);

    const volRange = document.createElement('input');
    volRange.type = 'range';
    volRange.min = '0';
    volRange.max = '100';
    volRange.step = '5';
    volRange.className = 'at-vol-mini';
    volRange.title = 'Volume da voz';
    volRange.oninput = () => atlasPrefs.setVolume(Number(volRange.value));

    const refreshBtn = el('button', 'at-icon-btn', '↻');
    refreshBtn.type = 'button';
    refreshBtn.title = 'Atualizar dados do Atlas';
    refreshBtn.onclick = () => {
      void atlasStore.refreshDashboard();
      void atlasStore.loadConversations(false);
    };

    rightTools.append(modelSel, soundBtn, volRange, refreshBtn);
    header.append(brand, tabBar, rightTools);

    const body = el('div', 'at-w-body');
    box.append(header, body);

    // ---- Persistent Chat view nodes (so input focus and scroll never flicker!)
    const chatRoot = el('div', 'at-chat-layout');
    const convAside = el('aside', 'at-conv-aside');
    const convTop = el('div', 'at-conv-top');
    const newConvBtn = el('button', 'at-btn primary at-full', '+ Nova conversa');
    newConvBtn.type = 'button';
    newConvBtn.onclick = () => { sidePanelDismissed = false; atlasStore.newConversation(); };
    convTop.append(newConvBtn);
    const convListEl = el('div', 'at-conv-list');
    convAside.append(convTop, convListEl);

    const chatMain = el('div', 'at-chat-main');
    const chatSubBar = el('div', 'at-chat-subbar');
    const toggleSidebarBtn = el('button', 'at-icon-btn', '☰');
    toggleSidebarBtn.type = 'button';
    toggleSidebarBtn.title = 'Mostrar/ocultar conversas';
    toggleSidebarBtn.onclick = () => {
      sidebarOpen = !sidebarOpen;
      chatRoot.classList.toggle('no-sidebar', !sidebarOpen);
    };
    const convTitleEl = el('span', 'at-conv-active-title', 'Nova conversa');
    chatSubBar.append(toggleSidebarBtn, convTitleEl);

    const liveStrip = el('div', 'at-live-bar');
    liveStrip.hidden = true;

    const msgListEl = el('div', 'at-chat-messages');
    const composer = createComposer({
      placeholder: 'Converse com o AtlasOS… (Enter envia, Shift+Enter quebra linha)',
      onSend: (txt) => atlasStore.sendMessage(txt, { origin: 'text' }),
      onStop: () => atlasStore.stop(),
      onToggleLive: () => liveVoice.toggle(atlasStore.getState().activeId),
    });
    chatMain.append(chatSubBar, liveStrip, msgListEl, composer.root);

    const sidePanel = el('aside', 'at-side-panel');
    sidePanel.hidden = true;
    chatRoot.append(convAside, chatMain, sidePanel);

    const otherView = el('div', 'at-tab-scroll');

    const switchTab = (tabId) => {
      activeTab = tabId;
      renderAll();
    };
    atlasStore.registerAtlasTabHandler(switchTab);

    const renderTabs = (st) => {
      const pendingN = (st.pendingActions || []).length;
      tabBar.replaceChildren(...TABS.map((t) => {
        const badge = t.id === 'approvals' && pendingN > 0 ? el('span', 'at-tab-badge', String(pendingN)) : null;
        const btn = el('button', 'at-w-tab' + (t.id === activeTab ? ' on' : ''), t.label, badge);
        btn.type = 'button';
        btn.onclick = () => switchTab(t.id);
        return btn;
      }));
    };

    const renderModelsAndPrefs = (st) => {
      const p = atlasPrefs.get();
      soundBtn.textContent = p.soundEnabled ? '🔊' : '🔇';
      soundBtn.classList.toggle('is-on', p.soundEnabled);
      soundBtn.title = p.soundEnabled ? 'Leitura em voz alta ativa' : 'Leitura em voz alta desligada';
      volRange.value = String(p.volume);
      volRange.style.opacity = p.soundEnabled ? '1' : '0.45';

      const desired = [{ id: '', label: 'Modelo padrão' }, ...(st.models || [])];
      if (modelSel.options.length !== desired.length) {
        modelSel.replaceChildren(...desired.map((m) => {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.label;
          return opt;
        }));
      }
      modelSel.value = st.selectedModel || '';
      modelSel.hidden = (st.models || []).length === 0;
    };

    const renderChatView = (st) => {
      if (!chatRoot.isConnected) body.replaceChildren(chatRoot);
      chatRoot.classList.toggle('no-sidebar', !sidebarOpen);

      // Live voice strip
      if (liveState.state === 'idle') {
        liveStrip.hidden = true;
      } else {
        liveStrip.hidden = false;
        if (liveState.state === 'error') {
          const ok = el('button', 'at-btn', 'OK');
          ok.type = 'button';
          ok.onclick = () => liveVoice.stop(false);
          liveStrip.replaceChildren(el('span', 'at-err', liveState.error || 'Voz ao vivo indisponível.'), ok);
        } else {
          const label = liveState.state === 'connecting' ? 'Conectando voz ao vivo…' : liveState.state === 'speaking' ? 'Atlas falando ao vivo…' : liveState.muted ? 'Microfone mutado' : 'Ouvindo você ao vivo…';
          const mute = el('button', 'at-btn', liveState.muted ? 'Desmutar' : 'Mutar');
          mute.type = 'button';
          mute.onclick = () => liveVoice.setMuted(!liveState.muted);
          const stop = el('button', 'at-btn danger', 'Encerrar');
          stop.type = 'button';
          stop.onclick = () => liveVoice.stop(false);
          liveStrip.replaceChildren(el('span', 'at-live-dot'), el('span', 'at-trunc', label), mute, stop);
        }
      }

      const activeConv = (st.conversations || []).find((c) => c.id === st.activeId);
      convTitleEl.textContent = activeConv?.title || (st.activeId ? 'Conversa ativa' : 'Nova conversa');

      // Sidebar conversation list
      const convItems = (st.conversations || []).map((c) => {
        const b = el('button', 'at-conv-item' + (c.id === st.activeId ? ' on' : ''),
          el('span', 'at-trunc', c.title || 'Sem título'),
        );
        b.type = 'button';
        b.onclick = () => { sidePanelDismissed = false; atlasStore.selectConversation(c.id); };
        return b;
      });
      if (st.nextCursor) {
        const more = el('button', 'at-btn at-full', st.loadingList ? 'Carregando…' : 'Carregar mais');
        more.type = 'button';
        more.disabled = st.loadingList;
        more.onclick = () => atlasStore.loadConversations(true);
        convItems.push(more);
      }
      if (!convItems.length) {
        convItems.push(el('p', 'at-empty', st.loadingList ? 'Carregando…' : 'Nenhuma conversa ainda.'));
      }
      convListEl.replaceChildren(...convItems);

      composer.update({ streaming: st.streaming, liveState });

      // Side-panel adaptive A2UI surface
      const sp = !sidePanelDismissed ? st.sidePanelSurface : null;
      if (sp) {
        sidePanel.hidden = false;
        const closeSp = el('button', 'at-icon-btn', '✕');
        closeSp.type = 'button';
        closeSp.onclick = () => { sidePanelDismissed = true; sidePanel.hidden = true; };
        const spHead = el('div', 'at-sp-head', el('b', 'at-trunc', sp.surface?.title || 'Painel'), closeSp);
        const spBody = el('div', 'at-sp-body', renderA2uiSurface(sp.surface, {
          navigate: navigateAtlasPath,
          reply: (txt) => atlasStore.sendMessage(txt, { origin: 'text' }),
        }));
        sidePanel.replaceChildren(spHead, spBody);
      } else {
        sidePanel.hidden = true;
      }

      // Messages list (diff-keyed to preserve scroll & iframes)
      const chatKey = JSON.stringify([
        st.activeId,
        st.loadingMessages,
        st.streaming,
        st.error,
        st.messages.map((m) => [m.id, m.streaming, m.error, m.parts]),
      ]);
      if (chatKey === lastChatKey) return;
      lastChatKey = chatKey;

      const nearBottom = msgListEl.scrollHeight - msgListEl.scrollTop - msgListEl.clientHeight < 90;
      if (st.loadingMessages && !st.messages.length) {
        msgListEl.replaceChildren(el('p', 'at-empty', 'Carregando mensagens…'));
      } else if (!st.messages.length) {
        const prompts = [
          'Resumo executivo do meu dia na GVI',
          'Quais ações aguardam minha aprovação?',
          'Mostre um panorama dos projetos e quadros ativos',
          'Verifique minha agenda e próximos compromissos',
        ];
        msgListEl.replaceChildren(
          el('div', 'at-welcome at-welcome-lg',
            el('h3', null, 'AtlasOS · Conversar'),
            el('p', 'at-welcome-s', 'Cliente direto do atlas_api. A mesma conversa sincroniza com o mascote flutuante em todas as telas.'),
            el('div', 'at-quick-list', ...prompts.map((p) => {
              const btn = el('button', 'at-chip', p);
              btn.type = 'button';
              btn.onclick = () => atlasStore.sendMessage(p, { origin: 'text' });
              return btn;
            })),
          ),
        );
      } else {
        const nodes = st.messages.map((msg) =>
          renderMessage(msg, {
            surfaces: 'adaptive',
            onReply: (txt) => atlasStore.sendMessage(txt, { origin: 'text' }),
            onNavigate: navigateAtlasPath,
            onListen: (txt) => speechPlayer.speakMessage(txt),
            onOpenSurface: (surfaceId) => { sidePanelDismissed = false; atlasStore.setSelectedSurface(surfaceId); },
          }),
        );
        if (st.error) nodes.push(el('p', 'at-err', st.error));
        msgListEl.replaceChildren(...nodes);
      }
      if (nearBottom) {
        requestAnimationFrame(() => { msgListEl.scrollTop = msgListEl.scrollHeight; });
      }
    };

    const renderTodayView = (st) => {
      if (!otherView.isConnected) body.replaceChildren(otherView);
      const r = st.resumo || {};
      const pending = st.pendingActions || [];
      const activeScheds = (st.schedules || []).filter((s) => s.ativo !== false);

      const kpis = el('div', 'at-kpi-grid',
        el('div', 'at-kpi', el('span', 'at-sf-m-l', 'Aprovações pendentes'), el('b', pending.length ? 'at-val-warning' : 'at-val-primary', String(pending.length))),
        el('div', 'at-kpi', el('span', 'at-sf-m-l', 'Conversas'), el('b', null, String((st.conversations || []).length))),
        el('div', 'at-kpi', el('span', 'at-sf-m-l', 'Agentes'), el('b', null, String((st.agents || []).length))),
        el('div', 'at-kpi', el('span', 'at-sf-m-l', 'Agendamentos ativos'), el('b', null, String(activeScheds.length))),
      );

      const summaryText = r.resumo || r.summary || r.mensagem || r.message || '';
      const resumoCard = el('div', 'at-card',
        el('div', 'at-card-h', 'Resumo operacional'),
        el('p', 'at-p', summaryText || (st.loadingDash ? 'Carregando resumo do Atlas…' : 'Tudo pronto. Peça um briefing completo em Conversar.')),
        el('div', 'at-sf-row',
          (() => {
            const b = el('button', 'at-btn primary', 'Pedir briefing no chat');
            b.type = 'button';
            b.onclick = () => { switchTab('chat'); atlasStore.sendMessage('Me dê um resumo completo do meu dia na GVI.'); };
            return b;
          })(),
          pending.length ? (() => {
            const b = el('button', 'at-btn', `Ver ${pending.length} aprovação(ões)`);
            b.type = 'button';
            b.onclick = () => switchTab('approvals');
            return b;
          })() : null,
        ),
      );

      const recentConvs = el('div', 'at-card',
        el('div', 'at-card-h', 'Conversas recentes'),
        ...(st.conversations || []).slice(0, 6).map((c) => {
          const row = el('button', 'at-list-row', el('span', 'at-trunc', c.title || 'Sem título'), el('span', 'at-mono-r', 'abrir →'));
          row.type = 'button';
          row.onclick = () => { switchTab('chat'); atlasStore.selectConversation(c.id); };
          return row;
        }),
      );

      otherView.replaceChildren(kpis, resumoCard, recentConvs);
    };

    const renderApprovalsView = (st) => {
      if (!otherView.isConnected) body.replaceChildren(otherView);
      const list = st.pendingActions || [];
      if (!list.length) {
        otherView.replaceChildren(el('div', 'at-card', el('div', 'at-card-h', 'Fila de aprovações'), el('p', 'at-empty', 'Nenhuma ação pendente de confirmação no momento.')));
        return;
      }
      otherView.replaceChildren(...list.map((item) => {
        const id = item.id || item.actionId;
        const tool = String(item.tool || item.acao || item.name || 'Ação').replace(/^mcp_/, '').replace(/_/g, ' ');
        const okBtn = el('button', 'at-btn primary', 'Confirmar');
        okBtn.type = 'button';
        okBtn.onclick = async () => {
          okBtn.disabled = true;
          try { await atlasStore.confirmPendingAction(id); } catch (_) { okBtn.disabled = false; }
        };
        const noBtn = el('button', 'at-btn danger', 'Recusar');
        noBtn.type = 'button';
        noBtn.onclick = async () => {
          noBtn.disabled = true;
          try { await atlasStore.rejectPendingAction(id); } catch (_) { noBtn.disabled = false; }
        };
        return el('div', 'at-pa-card',
          el('div', 'at-sf-row-between',
            el('strong', null, tool),
            item.effect ? el('span', 'at-badge at-tone-warning', item.effect) : null,
          ),
          item.rationale || item.descricao ? el('p', 'at-pa-rat', item.rationale || item.descricao) : null,
          el('div', 'at-sf-row', okBtn, noBtn),
        );
      }));
    };

    const renderAgentsView = (st) => {
      if (!otherView.isConnected) body.replaceChildren(otherView);
      const agentsCard = el('div', 'at-card',
        el('div', 'at-card-h', `Agentes (${(st.agents || []).length})`),
        ...(st.agents || []).length
          ? st.agents.map((a) => el('div', 'at-list-row static',
            el('div', 'at-min0',
              el('div', 'at-sf-li-t', a.name || a.nome || a.id || 'Agente'),
              a.description || a.descricao ? el('div', 'at-sf-li-s', a.description || a.descricao) : null,
            ),
            el('span', 'at-badge at-tone-primary', a.status || 'ativo'),
          ))
          : [el('p', 'at-empty', 'Nenhum agente retornado.')],
      );

      const schedCard = el('div', 'at-card',
        el('div', 'at-card-h', `Agendamentos (${(st.schedules || []).length})`),
        ...(st.schedules || []).length
          ? st.schedules.map((s) => {
            const active = s.ativo !== false;
            const runBtn = el('button', 'at-btn', 'Executar');
            runBtn.type = 'button';
            runBtn.onclick = () => atlasStore.runSchedule(s.id);
            const togBtn = el('button', 'at-btn', active ? 'Pausar' : 'Ativar');
            togBtn.type = 'button';
            togBtn.onclick = () => atlasStore.toggleSchedule(s.id, !active);
            return el('div', 'at-list-row static',
              el('div', 'at-min0',
                el('div', 'at-sf-li-t', s.nome || s.name || s.id),
                el('div', 'at-sf-li-s', s.cron || s.expressao || s.proximaExecucao || ''),
              ),
              el('div', 'at-sf-row', el('span', `at-badge ${active ? 'at-tone-primary' : 'at-tone-neutral'}`, active ? 'ativo' : 'pausado'), runBtn, togBtn),
            );
          })
          : [el('p', 'at-empty', 'Nenhum agendamento encontrado.')],
      );

      otherView.replaceChildren(agentsCard, schedCard);
    };

    const renderSettingsView = (st) => {
      if (!otherView.isConnected) body.replaceChildren(otherView);
      const p = atlasPrefs.get();

      // Voz (Spec 1 Phase 8)
      const soundCheck = document.createElement('input');
      soundCheck.type = 'checkbox';
      soundCheck.checked = p.soundEnabled;
      soundCheck.onchange = () => atlasPrefs.setSoundEnabled(soundCheck.checked);

      const vol = document.createElement('input');
      vol.type = 'range';
      vol.min = '0';
      vol.max = '100';
      vol.step = '5';
      vol.value = String(p.volume);
      vol.className = 'at-range';
      const volOut = el('span', 'at-mono-r', `${p.volume}%`);
      vol.oninput = () => {
        volOut.textContent = `${vol.value}%`;
        atlasPrefs.setVolume(Number(vol.value));
      };

      const testBtn = el('button', 'at-btn primary', '🔊 Testar voz');
      testBtn.type = 'button';
      testBtn.onclick = () => speechPlayer.testVoice();

      const stopVoiceBtn = el('button', 'at-btn', 'Parar áudio');
      stopVoiceBtn.type = 'button';
      stopVoiceBtn.onclick = () => speechPlayer.stop();

      const voiceCard = el('div', 'at-card',
        el('div', 'at-card-h', 'Voz do Atlas (TTS Callirrhoe + limitador Web Audio)'),
        el('label', 'at-check', soundCheck, el('span', null, 'Ler respostas em voz alta automaticamente (padrão desligado)')),
        el('div', 'at-field',
          el('div', 'at-sf-row-between', el('span', 'at-sf-m-l', 'Volume (curva quadrática, limitador -14 dB)'), volOut),
          vol,
        ),
        el('div', 'at-sf-row', testBtn, stopVoiceBtn),
      );

      // Mascote (único, flutuando sobre todas as telas)
      const mascotCard = el('div', 'at-card',
        el('div', 'at-card-h', 'Mascote holográfico global (ativo em todas as telas)'),
        el('div', 'at-choice-grid', ...MASCOTS.map((m) => {
          const b = el('button', 'at-choice' + (p.mascot === m.id ? ' on' : ''),
            el('strong', null, m.name),
            el('small', null, m.desc),
          );
          b.type = 'button';
          b.onclick = () => atlasPrefs.setMascot(m.id);
          return b;
        })),
      );

      // Paleta (GVI OS vs AtlasOS)
      const paletteCard = el('div', 'at-card',
        el('div', 'at-card-h', 'Paleta visual'),
        el('div', 'at-choice-grid', ...PALETTES.map((pal) => {
          const b = el('button', 'at-choice' + (p.palette === pal.id ? ' on' : ''),
            el('strong', null, pal.name),
            el('small', null, pal.desc),
          );
          b.type = 'button';
          b.onclick = () => atlasPrefs.setPalette(pal.id);
          return b;
        })),
      );

      // Conexão direta
      const connCard = el('div', 'at-card',
        el('div', 'at-card-h', 'Conexão direta com atlas_api'),
        el('p', 'at-p', st.status.configured ? `Conectado via proxy seguro no PhoneBoxAgent → ${st.status.baseUrl}` : (st.status.error || 'Aguardando status do proxy…')),
        el('p', 'at-sf-li-s', 'Chave e usuário atuante ficam apenas no PC (~/.config/desk_panel_feed/atlas.json + atlas-key). Rotas /api/admin/* são bloqueadas.'),
      );

      otherView.replaceChildren(voiceCard, mascotCard, paletteCard, connCard);
    };

    const renderAll = () => {
      const st = atlasStore.getState();
      renderTabs(st);
      renderModelsAndPrefs(st);
      if (activeTab === 'chat') renderChatView(st);
      else if (activeTab === 'today') renderTodayView(st);
      else if (activeTab === 'approvals') renderApprovalsView(st);
      else if (activeTab === 'agents') renderAgentsView(st);
      else renderSettingsView(st);
    };

    const unsubStore = atlasStore.subscribe(renderAll);
    const unsubPrefs = atlasPrefs.subscribe(renderAll);
    const unsubLive = liveVoice.subscribe((s) => { liveState = s; renderAll(); });

    void atlasStore.ensureBoot();
    renderAll();

    return {
      update() {},
      destroy() {
        unsubStore();
        unsubPrefs();
        unsubLive();
      },
    };
  },
};
