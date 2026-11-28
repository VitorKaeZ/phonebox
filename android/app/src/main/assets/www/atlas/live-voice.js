// Spec 2 (2026-11-28-atlas-panel-live-voice-design.md): Live Voice WebSocket session (/agent/api/atlas/live).
// Streams mic PCM16 16kHz -> atlas_api /api/live -> Gemini Live and plays 24kHz PCM responses through speechPlayer's
// shared DynamicsCompressorNode + GainNode chain. Handles graceful fallback when /api/live is not yet enabled on staging.

import { atlasApi } from './api.js';
import { speechPlayer } from './speech.js';

function downsampleTo16k(float32, inputRate) {
  const ratio = inputRate / 16000;
  const newLen = Math.max(1, Math.round(float32.length / ratio));
  const out = new Int16Array(newLen);
  for (let i = 0; i < newLen; i++) {
    const idx = Math.min(float32.length - 1, Math.round(i * ratio));
    const s = Math.max(-1, Math.min(1, float32[idx]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function base64FromBytes(bytes) {
  let bin = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    bin += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(bin);
}

function bytesFromBase64(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

class LiveVoiceController {
  constructor() {
    this.state = 'idle'; // 'idle' | 'connecting' | 'listening' | 'speaking' | 'error'
    this.error = null;
    this.muted = false;
    this.ws = null;
    this.mediaStream = null;
    this.micCtx = null;
    this.processor = null;
    this.nextPlayAt = 0;
    this.activeSources = [];
    this.listeners = new Set();
  }

  getState() {
    return { state: this.state, muted: this.muted, error: this.error };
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

  async toggle(conversationId) {
    if (this.state !== 'idle' && this.state !== 'error') {
      this.stop();
      return;
    }
    await this.start(conversationId);
  }

  setMuted(on) {
    this.muted = Boolean(on);
    this.emit();
  }

  async start(conversationId) {
    speechPlayer.stop();
    this.error = null;
    if (!navigator.mediaDevices?.getUserMedia) {
      this.state = 'error';
      this.error = 'Microfone requer HTTPS ou localhost no navegador.';
      this.emit();
      return;
    }
    this.state = 'connecting';
    this.emit();

    try {
      this.mediaStream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
    } catch (_) {
      this.state = 'error';
      this.error = 'Permissão de microfone negada.';
      this.emit();
      return;
    }

    const q = conversationId ? `?conversationId=${encodeURIComponent(conversationId)}` : '';
    const ws = new WebSocket(`${atlasApi.liveWsUrl()}${q}`);
    this.ws = ws;
    ws.binaryType = 'arraybuffer';

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.state = 'listening';
      this.emit();
      this.startMicCapture();
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data);
          if (msg.type === 'audio' && typeof msg.data === 'string') {
            this.playPcm24k(bytesFromBase64(msg.data));
          } else if (msg.type === 'interrupted') {
            this.clearPlayback();
            this.state = 'listening';
            this.emit();
          } else if (msg.type === 'error') {
            this.error = msg.message || msg.error || 'Erro na voz ao vivo.';
            this.stop(true);
          }
        } catch (_) {}
      } else if (ev.data instanceof ArrayBuffer) {
        this.playPcm24k(new Uint8Array(ev.data));
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.error = 'Voz ao vivo (/api/live) ainda não está ativa neste ambiente do Atlas.';
      this.stop(true);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      if (this.state === 'connecting' && !this.error) {
        this.error = 'Voz ao vivo (/api/live) ainda não está ativa neste ambiente do Atlas.';
        this.stop(true);
      } else if (this.state !== 'error') {
        this.stop(false);
      }
    };
  }

  startMicCapture() {
    if (!this.mediaStream) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    this.micCtx = new AC();
    const src = this.micCtx.createMediaStreamSource(this.mediaStream);
    // ScriptProcessor is broadly supported across Chrome and Android WebView (AudioWorklet can fail in older WebViews).
    const proc = this.micCtx.createScriptProcessor(4096, 1, 1);
    this.processor = proc;
    proc.onaudioprocess = (e) => {
      if (this.muted || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const input = e.inputBuffer.getChannelData(0);
      const pcm = downsampleTo16k(input, this.micCtx.sampleRate);
      const bytes = new Uint8Array(pcm.buffer);
      try {
        this.ws.send(JSON.stringify({ type: 'audio', mimeType: 'audio/pcm;rate=16000', data: base64FromBytes(bytes) }));
      } catch (_) {}
    };
    src.connect(proc);
    proc.connect(this.micCtx.destination);
  }

  playPcm24k(bytes) {
    if (bytes.byteLength < 2) return;
    const { ctx, input } = speechPlayer.getLimiterInput();
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const samples = Math.floor(bytes.byteLength / 2);
    const buffer = ctx.createBuffer(1, samples, 24000);
    const ch = buffer.getChannelData(0);
    for (let i = 0; i < samples; i++) ch[i] = view.getInt16(i * 2, true) / 32768;

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(input);
    const startAt = Math.max(ctx.currentTime + 0.02, this.nextPlayAt);
    this.nextPlayAt = startAt + buffer.duration;
    this.activeSources.push(src);
    if (this.state !== 'speaking') {
      this.state = 'speaking';
      this.emit();
    }
    src.onended = () => {
      this.activeSources = this.activeSources.filter((s) => s !== src);
      if (!this.activeSources.length && this.state === 'speaking') {
        this.state = 'listening';
        this.emit();
      }
    };
    src.start(startAt);
  }

  clearPlayback() {
    for (const s of this.activeSources) {
      try { s.onended = null; s.stop(); s.disconnect(); } catch (_) {}
    }
    this.activeSources = [];
    this.nextPlayAt = 0;
  }

  stop(keepError = false) {
    this.clearPlayback();
    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      try { ws.close(); } catch (_) {}
    }
    if (this.processor) {
      try { this.processor.disconnect(); } catch (_) {}
      this.processor = null;
    }
    if (this.micCtx) {
      try { this.micCtx.close(); } catch (_) {}
      this.micCtx = null;
    }
    if (this.mediaStream) {
      for (const tr of this.mediaStream.getTracks()) tr.stop();
      this.mediaStream = null;
    }
    this.muted = false;
    this.state = keepError && this.error ? 'error' : 'idle';
    if (!keepError) this.error = null;
    this.emit();
  }
}

export const liveVoice = new LiveVoiceController();
