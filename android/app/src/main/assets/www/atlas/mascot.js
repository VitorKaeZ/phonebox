// Global Singleton Floating 3D Holographic Mascot Overlay (GVI OS 3C + Spec 1 + Spec 2).
// Mounted once on document.body OUTSIDE #pager so it stays active across ALL PhoneBox screens
// (Home, Atlas, Quadros, IA, GVI, CI/CD, PC, Discord, Mídia, Music, Atalhos) and stays open across page swipes.

import { PREVIEW, gotoPageRef } from '../main.js';
import { createHoloRenderer, drawFabMascotGlyph } from './holo.js';
import { liveVoice } from './live-voice.js';
import { createComposer, el, renderMessage } from './render.js';
import { speechPlayer } from './speech.js';
import { atlasStore } from './store.js';
import { MASCOTS, atlasPrefs } from './theme.js';

let mounted = false;

export function navigateAtlasPath(to) {
  const path = String(to || '').toLowerCase();
  if (path.startsWith('/quadros') || path.startsWith('/boards')) {
    gotoPageRef('boards');
    return;
  }
  if (path.startsWith('/ia') || path.startsWith('/claude')) {
    gotoPageRef('claude');
    return;
  }
  if (path.startsWith('/gvi')) {
    gotoPageRef('gvi');
    return;
  }
  if (path.startsWith('/pc')) {
    gotoPageRef('pc');
    return;
  }
  if (path.startsWith('/atlas/aprov')) {
    gotoPageRef('atlas');
    atlasStore.openAtlasTab('approvals');
    return;
  }
  if (path.startsWith('/atlas/agent') || path.startsWith('/atlas/agend')) {
    gotoPageRef('atlas');
    atlasStore.openAtlasTab('agents');
    return;
  }
  if (path.startsWith('/atlas/config')) {
    gotoPageRef('atlas');
    atlasStore.openAtlasTab('settings');
    return;
  }
  if (path.startsWith('/atlas/hoje') || path === '/atlas') {
    gotoPageRef('atlas');
    atlasStore.openAtlasTab('today');
    return;
  }
  gotoPageRef('atlas');
  atlasStore.openAtlasTab('chat');
}

export function mountGlobalAtlasMascot() {
  if (mounted || PREVIEW) return;
  mounted = true;

  const root = el('div', 'at-mascot-root');
  root.id = 'atlas-mascot-root';

  let open = false;
  let speaking = false;
  let liveState = liveVoice.getState();
  let lastMsgRenderKey = '';

  // ---- Floating FAB (58x58px bottom-right, zero pointer interception outside the button)
  const fab = el('button', 'at-fab');
  fab.type = 'button';
  fab.setAttribute('aria-label', 'Abrir assistente Atlas');
  fab.setAttribute('aria-expanded', 'false');
  const fabCanvas = document.createElement('canvas');
  fabCanvas.className = 'at-fab-canvas';
  fabCanvas.width = 116;
  fabCanvas.height = 116;
  const fabBadge = el('span', 'at-fab-badge');
  fabBadge.hidden = true;
  fab.append(fabCanvas, fabBadge);

  // ---- Floating Dialog (stays open across PhoneBox page swipes until explicitly closed)
  const dialog = el('section', 'at-mascot-dialog');
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', 'Conversa com o Atlas');
  dialog.hidden = true;

  // Prevent PhoneBox page-swipe gesture while interacting inside the mascot dialog
  for (const ev of ['touchstart', 'touchmove', 'pointerdown', 'wheel']) {
    dialog.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
    fab.addEventListener(ev, (e) => e.stopPropagation(), { passive: true });
  }

  // Stage header + 3D holographic canvas
  const stageWrap = el('div', 'at-m-stage');
  const holoCanvas = document.createElement('canvas');
  holoCanvas.className = 'at-m-canvas';
  const stageMeta = el('div', 'at-m-meta');
  const mascotTitle = el('b', 'at-m-name', 'Srta. Atlas');
  const mascotMood = el('span', 'at-m-mood', 'pronta');
  stageMeta.append(mascotTitle, mascotMood);

  // Header action buttons: Sound toggle, Volume slider, + Nova, Fullscreen, Close
  const soundBtn = el('button', 'at-icon-btn');
  soundBtn.type = 'button';
  soundBtn.title = 'Leitura em voz alta (padrão desligada)';
  soundBtn.onclick = () => atlasPrefs.setSoundEnabled(!atlasPrefs.get().soundEnabled);

  const volSlider = document.createElement('input');
  volSlider.type = 'range';
  volSlider.min = '0';
  volSlider.max = '100';
  volSlider.step = '5';
  volSlider.className = 'at-vol-mini';
  volSlider.title = 'Volume da voz';
  volSlider.setAttribute('aria-label', 'Volume da voz');
  volSlider.oninput = () => atlasPrefs.setVolume(Number(volSlider.value));

  const newBtn = el('button', 'at-icon-btn', '+');
  newBtn.type = 'button';
  newBtn.title = 'Nova conversa';
  newBtn.setAttribute('aria-label', 'Nova conversa');
  newBtn.onclick = () => atlasStore.newConversation();

  const expandBtn = el('button', 'at-icon-btn', '↗');
  expandBtn.type = 'button';
  expandBtn.title = 'Abrir em tela cheia (Atlas › Conversar)';
  expandBtn.setAttribute('aria-label', 'Abrir em tela cheia');
  expandBtn.onclick = () => {
    setOpen(false);
    gotoPageRef('atlas');
    atlasStore.openAtlasTab('chat');
  };

  const closeBtn = el('button', 'at-icon-btn', '✕');
  closeBtn.type = 'button';
  closeBtn.title = 'Fechar (Esc)';
  closeBtn.setAttribute('aria-label', 'Fechar');
  closeBtn.onclick = () => setOpen(false);

  const controls = el('div', 'at-m-controls', soundBtn, volSlider, newBtn, expandBtn, closeBtn);
  stageWrap.append(holoCanvas, stageMeta, controls);

  // Live voice status strip (Spec 2)
  const liveBar = el('div', 'at-live-bar');
  liveBar.hidden = true;

  // Shared conversation body
  const messagesEl = el('div', 'at-m-messages');

  // Shared composer
  const composer = createComposer({
    placeholder: 'Fale com o Atlas…',
    onSend: (txt) => atlasStore.sendMessage(txt, { origin: 'text' }),
    onStop: () => atlasStore.stop(),
    onToggleLive: () => liveVoice.toggle(atlasStore.getState().activeId),
  });

  dialog.append(stageWrap, liveBar, messagesEl, composer.root);
  root.append(dialog, fab);
  document.body.append(root);

  const currentMood = () => {
    if (speaking || liveState.state === 'speaking') return 'speaking';
    if (atlasStore.getState().streaming || liveState.state === 'connecting') return 'thinking';
    if (liveState.state === 'listening') return 'ready';
    return 'ready';
  };

  const holo = createHoloRenderer(holoCanvas, () => {
    const p = atlasPrefs.get();
    return { mascotId: p.mascot, paletteId: p.palette, mood: currentMood() };
  });

  dialog.addEventListener('pointermove', (e) => {
    const r = dialog.getBoundingClientRect();
    if (!r.width || !r.height) return;
    holo.setPointer(((e.clientX - r.left) / r.width) * 2 - 1, ((e.clientY - r.top) / r.height) * 2 - 1);
  });

  // FAB idle animation loop (low-cost 20fps while visible and closed)
  const fabCtx = fabCanvas.getContext('2d');
  let lastFabDraw = 0;
  const fabLoop = (now) => {
    if (!document.hidden && !open && now - lastFabDraw > 50) {
      lastFabDraw = now;
      const p = atlasPrefs.get();
      drawFabMascotGlyph(fabCtx, 116, p.mascot, p.palette, now * 0.001, currentMood());
    }
    requestAnimationFrame(fabLoop);
  };
  requestAnimationFrame(fabLoop);

  const setOpen = (next) => {
    if (open === next) return;
    open = next;
    dialog.hidden = !open;
    fab.setAttribute('aria-expanded', open ? 'true' : 'false');
    fab.classList.toggle('is-open', open);
    if (open) {
      dialog.classList.remove('at-jump-in');
      void dialog.offsetWidth;
      dialog.classList.add('at-jump-in');
      holo.start();
      void atlasStore.ensureBoot();
      renderAll();
      setTimeout(() => composer.input.focus(), 60);
    } else {
      holo.stop();
      // Spec 1: closing dialog while speaking stops TTS cleanly
      if (speechPlayer.isSpeaking()) speechPlayer.stop();
    }
  };

  fab.onclick = () => setOpen(!open);

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(false);
    }
  });

  const renderLiveBar = () => {
    if (liveState.state === 'idle') {
      liveBar.hidden = true;
      return;
    }
    liveBar.hidden = false;
    if (liveState.state === 'error') {
      const dismiss = el('button', 'at-btn', 'OK');
      dismiss.type = 'button';
      dismiss.onclick = () => liveVoice.stop(false);
      liveBar.replaceChildren(el('span', 'at-err', liveState.error || 'Voz ao vivo indisponível.'), dismiss);
      return;
    }
    const label = liveState.state === 'connecting'
      ? 'Conectando voz ao vivo…'
      : liveState.state === 'speaking'
        ? 'Atlas falando ao vivo…'
        : liveState.muted
          ? 'Microfone mutado'
          : 'Ouvindo você ao vivo…';
    const muteBtn = el('button', 'at-btn', liveState.muted ? 'Desmutar' : 'Mutar');
    muteBtn.type = 'button';
    muteBtn.onclick = () => liveVoice.setMuted(!liveState.muted);
    const endBtn = el('button', 'at-btn danger', 'Encerrar');
    endBtn.type = 'button';
    endBtn.onclick = () => liveVoice.stop(false);
    liveBar.replaceChildren(el('span', 'at-live-dot'), el('span', 'at-trunc', label), muteBtn, endBtn);
  };

  const renderPrefs = () => {
    const p = atlasPrefs.get();
    const mInfo = MASCOTS.find((m) => m.id === p.mascot) || MASCOTS[0];
    mascotTitle.textContent = mInfo.name;
    soundBtn.textContent = p.soundEnabled ? '🔊' : '🔇';
    soundBtn.classList.toggle('is-on', p.soundEnabled);
    soundBtn.title = p.soundEnabled ? 'Voz ativa (clique para silenciar)' : 'Voz desligada (clique para ativar)';
    volSlider.value = String(p.volume);
    volSlider.style.opacity = p.soundEnabled ? '1' : '0.45';
  };

  const renderAll = () => {
    const st = atlasStore.getState();
    const pendingCount = (st.pendingActions || []).length;
    fabBadge.hidden = pendingCount === 0;
    fabBadge.textContent = pendingCount > 9 ? '9+' : String(pendingCount);

    const mood = currentMood();
    mascotMood.textContent = mood === 'speaking' ? 'falando' : mood === 'thinking' ? 'pensando…' : pendingCount ? `${pendingCount} aprovação(ões)` : 'pronta';
    fab.classList.toggle('is-busy', mood === 'thinking' || mood === 'speaking');

    renderPrefs();
    renderLiveBar();
    composer.update({ streaming: st.streaming, liveState });

    if (!open) return;

    const renderKey = JSON.stringify([
      st.activeId,
      st.loadingMessages,
      st.streaming,
      st.error,
      st.messages.map((m) => [m.id, m.streaming, m.error, m.parts]),
    ]);
    if (renderKey === lastMsgRenderKey) return;
    lastMsgRenderKey = renderKey;

    const nearBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 90;
    if (st.loadingMessages && !st.messages.length) {
      messagesEl.replaceChildren(el('p', 'at-empty', 'Carregando conversa…'));
    } else if (!st.messages.length) {
      const quick = [
        'Resumo do meu dia na GVI',
        'O que precisa da minha aprovação?',
        'Como estão meus quadros e pendências?',
      ];
      messagesEl.replaceChildren(
        el('div', 'at-welcome',
          el('p', 'at-welcome-t', 'Conversa direta com o AtlasOS'),
          el('p', 'at-welcome-s', 'A mesma conversa continua em tela cheia na aba Atlas › Conversar.'),
          el('div', 'at-quick-list', ...quick.map((q) => {
            const b = el('button', 'at-chip', q);
            b.type = 'button';
            b.onclick = () => atlasStore.sendMessage(q, { origin: 'text' });
            return b;
          })),
        ),
      );
    } else {
      const nodes = st.messages.map((msg) =>
        renderMessage(msg, {
          surfaces: 'inline',
          onReply: (txt) => atlasStore.sendMessage(txt, { origin: 'text' }),
          onNavigate: (to) => { setOpen(false); navigateAtlasPath(to); },
          onListen: (txt) => speechPlayer.speakMessage(txt),
        }),
      );
      if (st.error) nodes.push(el('p', 'at-err', st.error));
      messagesEl.replaceChildren(...nodes);
    }
    if (nearBottom) {
      requestAnimationFrame(() => { messagesEl.scrollTop = messagesEl.scrollHeight; });
    }
  };

  atlasStore.subscribe(renderAll);
  atlasPrefs.subscribe(renderAll);
  speechPlayer.subscribe((s) => { speaking = s.speaking; renderAll(); });
  liveVoice.subscribe((s) => { liveState = s; renderAll(); });

  // Light initial boot so pending approval badge lights up across all screens
  setTimeout(() => { void atlasStore.ensureBoot(); }, 800);
  renderAll();
}
