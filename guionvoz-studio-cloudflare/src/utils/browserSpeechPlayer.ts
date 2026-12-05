import type { Participant, TimelineSegment, VoiceName } from '../shared/types';

export interface BrowserSpeechCallbacks {
  onTimeUpdate: (seconds: number) => void;
  onPlayStateChange: (playing: boolean) => void;
  onEnded: () => void;
  onError: (message: string) => void;
}

const VOICE_PITCH_MAP: Record<VoiceName, number> = {
  Kore: 1.03,
  Puck: 1.08,
  Charon: 0.9,
  Fenrir: 0.94,
  Zephyr: 1.0,
};

function detectLikelyLang(text: string): 'es' | 'en' {
  if (/[áéíóúñü¿¡]/i.test(text)) return 'es';
  const esHits = (
    text.match(
      /\b(el|la|los|las|de|del|que|en|y|por|para|con|una|un|como|pero|muy|hola|buenos|gracias)\b/gi
    ) ?? []
  ).length;
  const enHits = (
    text.match(
      /\b(the|and|for|that|with|you|this|from|have|about|would|hello|please|thank)\b/gi
    ) ?? []
  ).length;
  return esHits > enHits ? 'es' : 'en';
}

function stripBracketsForSpeech(text: string): string {
  return text
    .replace(/[\[\]]/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function isBrowserSpeechSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    'speechSynthesis' in window &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  );
}

/**
 * Self-contained controller for playing timeline segments sequentially via the
 * browser's native Web Speech API (`window.speechSynthesis`) + Web Audio API chimes
 * for bracket markers, preserving user-only speed rates and synchronized progress.
 */
export class BrowserSpeechController {
  private audioCtx: AudioContext | null = null;
  private playbackToken = 0;
  private playing = false;
  private currentSegIdx = 0;
  private segments: TimelineSegment[] = [];
  private participants: Participant[] = [];
  private volume = 1;
  private callbacks: BrowserSpeechCallbacks;
  private rafId: number | null = null;
  private pauseTimerId: ReturnType<typeof setTimeout> | null = null;
  private safetyTimerId: ReturnType<typeof setTimeout> | null = null;

  constructor(callbacks: BrowserSpeechCallbacks) {
    this.callbacks = callbacks;
  }

  load(segments: TimelineSegment[], participants: Participant[]) {
    this.stop();
    this.segments = segments;
    this.participants = participants;
    this.currentSegIdx = 0;
  }

  setVolume(vol: number) {
    this.volume = Math.max(0, Math.min(1, vol));
  }

  isPlaying(): boolean {
    return this.playing;
  }

  private ensureAudioContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctx) return null;
    if (!this.audioCtx) {
      this.audioCtx = new Ctx();
    }
    if (this.audioCtx.state === 'suspended') {
      void this.audioCtx.resume().catch(() => undefined);
    }
    return this.audioCtx;
  }

  private clearTimers() {
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.pauseTimerId !== null) {
      clearTimeout(this.pauseTimerId);
      this.pauseTimerId = null;
    }
    if (this.safetyTimerId !== null) {
      clearTimeout(this.safetyTimerId);
      this.safetyTimerId = null;
    }
  }

  stop() {
    this.playbackToken++;
    this.playing = false;
    this.clearTimers();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // Ignore cancel errors
      }
    }
    this.callbacks.onPlayStateChange(false);
  }

  pause() {
    if (!this.playing) return;
    this.stop();
  }

  playFromTime(seconds: number) {
    if (this.segments.length === 0) return;
    let idx = this.segments.findIndex(
      (s) => seconds >= s.startTime && seconds < s.endTime
    );
    if (idx < 0) {
      idx = seconds >= this.segments[this.segments.length - 1].endTime ? 0 : 0;
      for (let i = 0; i < this.segments.length; i++) {
        if (this.segments[i].startTime >= seconds) {
          idx = i;
          break;
        }
      }
    }
    this.playSegmentAt(idx);
  }

  playSegmentAt(segIndex: number) {
    if (!isBrowserSpeechSupported()) {
      this.callbacks.onError(
        'Este navegador no soporta síntesis de voz nativa (Web Speech API).'
      );
      return;
    }

    if (this.segments.length === 0) return;
    const clampedIdx = Math.max(0, Math.min(this.segments.length - 1, segIndex));

    this.playbackToken++;
    const token = this.playbackToken;
    this.clearTimers();
    try {
      window.speechSynthesis.cancel();
    } catch {
      // Ignore
    }

    this.ensureAudioContext();
    this.currentSegIdx = clampedIdx;
    this.playing = true;
    this.callbacks.onPlayStateChange(true);
    this.speakCurrent(token);
  }

  private playChime(token: number, seg: TimelineSegment) {
    const ctx = this.ensureAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }
    const vol = Math.max(0.05, this.volume * 0.4);

    if (ctx && this.volume > 0) {
      const now = ctx.currentTime;
      const playTone = (startOffset: number, dur: number, freq: number) => {
        try {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.setValueAtTime(freq, now + startOffset);
          gain.gain.setValueAtTime(0.0001, now + startOffset);
          gain.gain.linearRampToValueAtTime(vol, now + startOffset + 0.015);
          gain.gain.linearRampToValueAtTime(0.0001, now + startOffset + dur);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + startOffset);
          osc.stop(now + startOffset + dur + 0.02);
        } catch {
          // Ignore audio errors
        }
      };
      playTone(0.02, 0.12, 784); // G5
      playTone(0.15, 0.16, 1046.5); // C6
    }

    this.callbacks.onTimeUpdate(seg.startTime);
    const durMs = Math.max(380, (seg.endTime - seg.startTime) * 1000);
    this.pauseTimerId = setTimeout(() => {
      if (this.playbackToken !== token || !this.playing) return;
      this.advanceToNext(token, seg);
    }, durMs);
  }

  private pickVoice(
    participantId: string | null,
    text: string
  ): { voice: SpeechSynthesisVoice | null; langCode: string; pitch: number } {
    const langShort = detectLikelyLang(text);
    const langCode = langShort === 'es' ? 'es-ES' : 'en-US';
    const partIndex = this.participants.findIndex((p) => p.id === participantId);
    const participant = partIndex >= 0 ? this.participants[partIndex] : undefined;
    const pitch = participant ? VOICE_PITCH_MAP[participant.voice] ?? 1.0 : 1.0;

    let voices: SpeechSynthesisVoice[] = [];
    try {
      voices = window.speechSynthesis.getVoices();
    } catch {
      voices = [];
    }
    if (voices.length === 0) {
      return { voice: null, langCode, pitch };
    }

    const langMatches = voices.filter((v) =>
      v.lang.toLowerCase().startsWith(langShort)
    );
    const pool = langMatches.length > 0 ? langMatches : voices;
    const picked = pool[Math.max(0, partIndex) % pool.length] ?? null;
    return {
      voice: picked,
      langCode: picked?.lang || langCode,
      pitch,
    };
  }

  private speakCurrent(token: number) {
    if (this.playbackToken !== token || !this.playing) return;
    const seg = this.segments[this.currentSegIdx];
    if (!seg) {
      this.finishAll(token);
      return;
    }

    if (seg.type === 'marker') {
      this.playChime(token, seg);
      return;
    }

    const spokenText = stripBracketsForSpeech(seg.text);
    if (!spokenText) {
      this.advanceToNext(token, seg);
      return;
    }

    const { voice, langCode, pitch } = this.pickVoice(
      seg.participantId,
      spokenText
    );
    const utterance = new SpeechSynthesisUtterance(spokenText);
    utterance.lang = langCode;
    if (voice) utterance.voice = voice;
    utterance.rate = Math.max(0.5, Math.min(1.5, seg.appliedSpeed));
    utterance.pitch = pitch;
    utterance.volume = this.volume;

    const estimatedMs = Math.max(800, (seg.endTime - seg.startTime) * 1000);
    const startedAtMs = performance.now();
    this.callbacks.onTimeUpdate(seg.startTime);

    const tick = () => {
      if (this.playbackToken !== token || !this.playing) return;
      const elapsedSec = (performance.now() - startedAtMs) / 1000;
      const span = Math.max(0.2, seg.endTime - seg.startTime);
      const clampedTime = Math.min(seg.endTime - 0.05, seg.startTime + elapsedSec);
      this.callbacks.onTimeUpdate(Math.max(seg.startTime, clampedTime));
      if (elapsedSec < span * 2.2) {
        this.rafId = requestAnimationFrame(tick);
      }
    };
    this.rafId = requestAnimationFrame(tick);

    let completed = false;
    const handleDone = () => {
      if (completed || this.playbackToken !== token || !this.playing) return;
      completed = true;
      this.clearTimers();
      this.advanceToNext(token, seg);
    };

    utterance.onboundary = (evt) => {
      if (completed || this.playbackToken !== token || !this.playing) return;
      if (typeof evt.charIndex === 'number' && spokenText.length > 0) {
        const ratio = Math.min(1, Math.max(0, evt.charIndex / spokenText.length));
        const pos = seg.startTime + ratio * (seg.endTime - seg.startTime);
        this.callbacks.onTimeUpdate(pos);
      }
    };

    utterance.onend = () => {
      handleDone();
    };

    utterance.onerror = (evt) => {
      if (completed || this.playbackToken !== token) return;
      // Ignore expected interruptions triggered by cancel()/seek/pause
      if (evt.error === 'interrupted' || evt.error === 'canceled') return;
      // If synthesis audio hardware is unavailable (e.g., silent sandbox), fall back cleanly to timed pacing
      this.safetyTimerId = setTimeout(handleDone, Math.max(500, estimatedMs));
    };

    // Safety timer prevents stuck playback if an OS speech daemon silently drops `onend`
    this.safetyTimerId = setTimeout(
      handleDone,
      Math.max(4500, estimatedMs * 2.4)
    );

    try {
      window.speechSynthesis.speak(utterance);
    } catch {
      this.safetyTimerId = setTimeout(handleDone, estimatedMs);
    }
  }

  private advanceToNext(token: number, prevSeg: TimelineSegment) {
    if (this.playbackToken !== token || !this.playing) return;
    const nextIdx = this.currentSegIdx + 1;
    if (nextIdx >= this.segments.length) {
      this.finishAll(token, prevSeg.endTime);
      return;
    }

    const nextSeg = this.segments[nextIdx];
    const gapMs = Math.max(120, (nextSeg.startTime - prevSeg.endTime) * 1000);
    this.callbacks.onTimeUpdate(prevSeg.endTime);

    this.pauseTimerId = setTimeout(() => {
      if (this.playbackToken !== token || !this.playing) return;
      this.currentSegIdx = nextIdx;
      this.speakCurrent(token);
    }, gapMs);
  }

  private finishAll(token: number, finalTime?: number) {
    if (this.playbackToken !== token) return;
    this.clearTimers();
    this.playing = false;
    const endSec =
      finalTime ??
      this.segments[this.segments.length - 1]?.endTime ??
      0;
    this.callbacks.onTimeUpdate(endSec);
    this.callbacks.onPlayStateChange(false);
    this.callbacks.onEnded();
  }
}
