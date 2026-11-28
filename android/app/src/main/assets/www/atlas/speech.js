// Spec 1 Phase 8: Sentence-by-sentence TTS queue with Web Audio limiter + quadratic volume curve.
// Chain: AudioBufferSourceNode -> DynamicsCompressorNode(-14, 6, 12, 0.003, 0.25) -> GainNode((vol/100)^2) -> destination.
// Max 2 concurrent requests to POST /agent/api/atlas/chat/speech, strict FIFO playback, instant stop on cancel.

import { atlasApi } from './api.js';
import { splitIntoSpeechChunks } from './sentences.js';
import { atlasPrefs } from './theme.js';

const MAX_IN_FLIGHT = 2;

class AtlasSpeechPlayer {
  constructor() {
    this.ctx = null;
    this.compressor = null;
    this.gain = null;
    this.queue = []; // { id, text, status: 'queued'|'fetching'|'ready'|'playing', buffer, abort }
    this.inFlight = 0;
    this.activeSource = null;
    this.playing = false;
    this.epoch = 0;
    this.nextId = 1;
    this.listeners = new Set();

    atlasPrefs.subscribe((prefs) => {
      this.applyGain(prefs.volume);
      if (!prefs.soundEnabled && this.playing) {
        // Sound turned off -> stop immediately per spec
        this.stop();
      }
    });
  }

  subscribe(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit() {
    const state = { speaking: this.playing, queued: this.queue.length };
    for (const fn of this.listeners) {
      try { fn(state); } catch (e) { console.error(e); }
    }
  }

  isSpeaking() {
    return this.playing;
  }

  ensureAudio() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) throw new Error('Web Audio indisponível neste navegador.');
      this.ctx = new AC();
      this.compressor = this.ctx.createDynamicsCompressor();
      this.compressor.threshold.value = -14;
      this.compressor.knee.value = 6;
      this.compressor.ratio.value = 12;
      this.compressor.attack.value = 0.003;
      this.compressor.release.value = 0.25;
      this.gain = this.ctx.createGain();
      this.applyGain(atlasPrefs.get().volume);
      this.compressor.connect(this.gain);
      this.gain.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /** Exposes the shared compressor input so Live Voice playback shares the exact same limiter + volume chain. */
  getLimiterInput() {
    this.ensureAudio();
    return { ctx: this.ctx, input: this.compressor };
  }

  applyGain(volume) {
    if (!this.gain || !this.ctx) return;
    const v = Math.max(0, Math.min(100, Number(volume) || 0)) / 100;
    // Quadratic curve for natural loudness control
    const linear = v * v;
    this.gain.gain.setTargetAtTime(linear, this.ctx.currentTime, 0.02);
  }

  enqueueChunks(chunks) {
    if (!chunks || !chunks.length) return;
    this.ensureAudio();
    for (const text of chunks) {
      const clean = String(text || '').trim();
      if (!clean) continue;
      this.queue.push({ id: this.nextId++, text: clean, status: 'queued', buffer: null, abort: null });
    }
    this.pump();
  }

  /** Speaks a complete message immediately (used by per-message "ouvir" button — works even if auto-sound is OFF). */
  speakMessage(markdown) {
    this.stop();
    const chunks = splitIntoSpeechChunks(markdown);
    if (!chunks.length) return;
    this.enqueueChunks(chunks);
  }

  /** Tests the voice in Configuração › Voz (Spec 1 Phase 8). */
  testVoice() {
    this.stop();
    this.enqueueChunks(['Olá! Esta é a voz do Atlas no PhoneBox. O volume e o limitador estão calibrados.']);
  }

  stop() {
    this.epoch++;
    for (const item of this.queue) {
      try { item.abort?.abort(); } catch (_) {}
    }
    this.queue = [];
    this.inFlight = 0;
    if (this.activeSource) {
      try {
        this.activeSource.onended = null;
        this.activeSource.stop();
        this.activeSource.disconnect();
      } catch (_) {}
      this.activeSource = null;
    }
    if (this.playing) {
      this.playing = false;
      this.emit();
    }
  }

  pump() {
    const myEpoch = this.epoch;
    // Kick off up to MAX_IN_FLIGHT TTS requests ahead of playback
    while (this.inFlight < MAX_IN_FLIGHT) {
      const next = this.queue.find((q) => q.status === 'queued');
      if (!next) break;
      next.status = 'fetching';
      next.abort = new AbortController();
      this.inFlight++;
      this.fetchItem(next, myEpoch);
    }
    // Start playback if idle and head of queue is decoded
    if (!this.activeSource && this.queue.length > 0) {
      const head = this.queue[0];
      if (head.status === 'ready') {
        this.playHead(myEpoch);
      } else if (head.status === 'failed') {
        this.queue.shift();
        this.pump();
      }
    }
    if (!this.activeSource && this.queue.length === 0 && this.playing) {
      this.playing = false;
      this.emit();
    }
  }

  async fetchItem(item, myEpoch) {
    try {
      const wavBytes = await atlasApi.synthesizeSpeech(item.text, item.abort.signal);
      if (myEpoch !== this.epoch) return;
      const ctx = this.ensureAudio();
      const buffer = await ctx.decodeAudioData(wavBytes.slice(0));
      if (myEpoch !== this.epoch) return;
      item.buffer = buffer;
      item.status = 'ready';
    } catch (_) {
      if (myEpoch !== this.epoch) return;
      item.status = 'failed';
    } finally {
      if (myEpoch === this.epoch) {
        this.inFlight = Math.max(0, this.inFlight - 1);
        this.pump();
      }
    }
  }

  playHead(myEpoch) {
    const item = this.queue[0];
    if (!item || !item.buffer || myEpoch !== this.epoch) return;
    const ctx = this.ensureAudio();
    const src = ctx.createBufferSource();
    src.buffer = item.buffer;
    src.connect(this.compressor);
    item.status = 'playing';
    this.activeSource = src;
    if (!this.playing) {
      this.playing = true;
      this.emit();
    }
    src.onended = () => {
      if (myEpoch !== this.epoch) return;
      this.activeSource = null;
      this.queue.shift();
      this.pump();
    };
    try {
      src.start(0);
    } catch (_) {
      this.activeSource = null;
      this.queue.shift();
      this.pump();
    }
  }
}

export const speechPlayer = new AtlasSpeechPlayer();
