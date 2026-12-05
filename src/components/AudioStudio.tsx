import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bell,
  ChevronLeft,
  ChevronRight,
  Cpu,
  Download,
  Gauge,
  Info,
  KeyRound,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { useLocalAudioUrl } from '../hooks/useLocalAudioUrl';
import { audioResultKey } from '../lib/audioBuilder';
import {
  loadPlaybackProgress,
  loadUiPrefs,
  savePlaybackProgress,
  saveUiPrefs,
} from '../lib/settings';
import { computeAudioSignature } from '../shared/audioSignature';
import { buildBrowserAudioForScript } from '../shared/browserSpeech';
import { findActiveAtTime, formatTime } from '../shared/timeline';
import {
  SPEED_OPTIONS,
  type AudioEnginePreference,
  type AudioEngineUsed,
  type AudioGenerationResult,
  type AudioMode,
  type ReducedLevel,
  type ReducedScope,
  type ScriptDocument,
  type ScriptItem,
  type SpeedRate,
} from '../shared/types';
import {
  ApiError,
  deleteAudioForScript,
  generateAudioForScript,
  rebuildReducedNarrative,
  saveBrowserAudioResult,
} from '../utils/api';
import {
  BrowserSpeechController,
  isBrowserSpeechSupported,
} from '../utils/browserSpeechPlayer';
import { getParticipantStyle } from '../utils/colors';

interface AudioStudioProps {
  script: ScriptDocument;
  ttsConfigured: boolean;
  onScriptUpdated: (updated: ScriptDocument) => void;
  /** Called after an audio result has been saved inside its script. */
  onAudioSaved: (result: AudioGenerationResult) => void;
  onOpenApiKeys: () => void;
}

const MODE_OPTIONS: { id: AudioMode; label: string; shortDesc: string }[] = [
  {
    id: 'all',
    label: 'Modo A · Todas las intervenciones',
    shortDesc:
      'Guion completo en orden original, pitidos en marcadores y velocidad solo en tus frases.',
  },
  {
    id: 'user_individual',
    label: 'Modo B · Solo mis frases (Individuales)',
    shortDesc:
      'Un archivo independiente por cada intervención tuya, sin frases de otros participantes.',
  },
  {
    id: 'user_combined',
    label: 'Modo C · Mis frases (Audio único)',
    shortDesc:
      'Todas tus intervenciones unidas en un único audio continuado en el orden del guion.',
  },
  {
    id: 'reduced_narrative',
    label: 'Modo D · Velocidad reducida (Práctica lenta)',
    shortDesc:
      'Todo el guion reproducido a velocidad reducida con pitidos de marcadores para estudio pausado.',
  },
];

const ENGINE_OPTIONS: {
  id: AudioEnginePreference;
  label: string;
  hint: string;
}[] = [
  {
    id: 'auto',
    label: 'Automático',
    hint: 'Gemini TTS → Live → Navegador',
  },
  {
    id: 'gemini_tts',
    label: 'Gemini TTS',
    hint: 'Voz de estudio WAV',
  },
  {
    id: 'gemini_live',
    label: 'Gemini Live',
    hint: 'Alternativa streaming WAV',
  },
  {
    id: 'browser',
    label: 'Audio del navegador',
    hint: 'Sin límite de cuota',
  },
];

const ENGINE_BADGE_LABELS: Record<AudioEngineUsed, string> = {
  gemini_tts: 'Gemini TTS',
  gemini_live: 'Gemini Live',
  browser: 'Audio del navegador',
};

function formatSpeedLabel(s: SpeedRate): string {
  if (s === 1) return '1x';
  return `${s.toFixed(2).replace('.', ',')}x`;
}

export function AudioStudio({
  script,
  ttsConfigured,
  onScriptUpdated,
  onAudioSaved,
  onOpenApiKeys,
}: AudioStudioProps) {
  // Mode / speed / engine are remembered between sessions.
  const [mode, setMode] = useState<AudioMode>(() => loadUiPrefs().mode);
  const [speed, setSpeed] = useState<SpeedRate>(() => {
    const saved = loadUiPrefs().speed;
    return (SPEED_OPTIONS as readonly number[]).includes(saved) ? saved : 1;
  });
  const [enginePref, setEnginePref] = useState<AudioEnginePreference>(
    () => loadUiPrefs().enginePref
  );
  const [genProgress, setGenProgress] = useState(0);
  const [generationResult, setGenerationResult] =
    useState<AudioGenerationResult | null>(null);
  const [activeTrackIndex, setActiveTrackIndex] = useState(0);
  const [isGenerating, setIsGenerating] = useState(false);
  const [isReducing, setIsReducing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Player state driven by either <audio> (Gemini TTS / Live WAV) or BrowserSpeechController
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const browserSpeechRef = useRef<BrowserSpeechController | null>(null);
  const rafRef = useRef<number | null>(null);
  const segmentRefs = useRef<Record<string, HTMLElement | null>>({});
  const lastScrolledSegRef = useRef<string | null>(null);
  const loadedSigRef = useRef<string>('');
  const pendingSeekRef = useRef<number | null>(null);
  const lastProgressSaveRef = useRef(0);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [audioDuration, setAudioDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [isMuted, setIsMuted] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);

  const partMap = useMemo(
    () => new Map(script.participants.map((p) => [p.id, p])),
    [script.participants]
  );

  // Initialize Web Speech controller once
  useEffect(() => {
    const controller = new BrowserSpeechController({
      onTimeUpdate: (sec) => setCurrentTime(sec),
      onPlayStateChange: (playing) => setIsPlaying(playing),
      onEnded: () => setIsPlaying(false),
      onError: (msg) => setError(msg),
    });
    browserSpeechRef.current = controller;
    return () => {
      controller.stop();
      browserSpeechRef.current = null;
    };
  }, []);

  const stopAllPlayback = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
    }
    browserSpeechRef.current?.stop();
    setIsPlaying(false);
  }, []);

  // Persist the studio selection so reopening the app keeps you where you were.
  useEffect(() => {
    saveUiPrefs({ mode, speed, enginePref });
  }, [mode, speed, enginePref]);

  // Load the audio saved INSIDE this script for the current mode & speed, and restore
  // the track + second where playback was left. Scripts keep their own audios, so
  // switching scripts never loses anything.
  useEffect(() => {
    const key = audioResultKey(mode, speed);
    const saved = script.generatedAudio?.[key];
    const hasSaved = Boolean(saved && saved.tracks && saved.tracks.length > 0);
    const sig = hasSaved ? `${script.id}|${key}|${saved!.generatedAt}` : `${script.id}|${key}|none`;
    if (loadedSigRef.current === sig) return;
    loadedSigRef.current = sig;

    if (hasSaved && saved) {
      const progress = loadPlaybackProgress(script.id, mode, speed);
      const idx = progress
        ? saved.tracks.findIndex((t) => t.trackId === progress.trackId)
        : -1;
      setGenerationResult(saved);
      setActiveTrackIndex(idx >= 0 ? idx : 0);
      const startAt = idx >= 0 && progress ? progress.time : 0;
      pendingSeekRef.current = startAt > 0 ? startAt : null;
      setCurrentTime(startAt);
    } else {
      pendingSeekRef.current = null;
      setGenerationResult(null);
      setActiveTrackIndex(0);
      setCurrentTime(0);
    }
  }, [script.id, script.generatedAudio, mode, speed]);

  const handleDeleteAudio = async () => {
    stopAllPlayback();
    setError(null);
    try {
      const updated = await deleteAudioForScript(script.id, mode, speed);
      onScriptUpdated(updated);
      setGenerationResult(null);
      setActiveTrackIndex(0);
      setCurrentTime(0);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo borrar el audio guardado.'
      );
    }
  };

  // Clear stale result when switching mode so preview shows exact target items cleanly
  const handleSelectMode = (nextMode: AudioMode) => {
    if (nextMode === mode) return;
    flushProgress();
    stopAllPlayback();
    setCurrentTime(0);
    setMode(nextMode);
    setGenerationResult(null);
    setActiveTrackIndex(0);
    setError(null);
  };

  const activeTracks =
    generationResult && generationResult.mode === mode
      ? generationResult.tracks
      : [];
  const activeTrack = activeTracks[activeTrackIndex] ?? null;
  const isBrowserEngine = generationResult?.engineUsed === 'browser';
  const localAudio = useLocalAudioUrl(script.id, isBrowserEngine ? null : activeTrack);

  // Warn when the script was edited after this audio was generated.
  const currentSignature = useMemo(
    () =>
      computeAudioSignature(
        {
          participants: script.participants,
          items: script.items,
          reducedNarrative: script.reducedNarrative,
        },
        mode
      ),
    [script.participants, script.items, script.reducedNarrative, mode]
  );
  const isAudioOutdated = Boolean(
    generationResult?.sourceSignature &&
      generationResult.sourceSignature !== currentSignature
  );

  // --- Playback progress persistence (track + second) -----------------------
  const progressRef = useRef({ trackId: '', time: 0, mode, speed, scriptId: script.id });
  progressRef.current = {
    trackId: activeTrack?.trackId ?? '',
    time: currentTime,
    mode,
    speed,
    scriptId: script.id,
  };

  function flushProgress() {
    const cur = progressRef.current;
    if (!cur.trackId) return;
    savePlaybackProgress(cur.scriptId, cur.mode, cur.speed, {
      trackId: cur.trackId,
      time: cur.time,
    });
    lastProgressSaveRef.current = Date.now();
  }

  // Throttled save while playing / seeking
  useEffect(() => {
    if (!activeTrack) return;
    if (Date.now() - lastProgressSaveRef.current < 1500) return;
    flushProgress();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentTime, activeTrack?.trackId]);

  // Save on pause, when the tab is hidden / closed, and when leaving the studio
  useEffect(() => {
    if (!isPlaying) flushProgress();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isPlaying]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === 'hidden') flushProgress();
    };
    document.addEventListener('visibilitychange', onHide);
    window.addEventListener('pagehide', flushProgress);
    return () => {
      document.removeEventListener('visibilitychange', onHide);
      window.removeEventListener('pagehide', flushProgress);
      flushProgress();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Keep BrowserSpeechController loaded with active track segments
  useEffect(() => {
    if (!activeTrack) {
      browserSpeechRef.current?.stop();
      return;
    }
    if (isBrowserEngine) {
      browserSpeechRef.current?.load(activeTrack.segments, script.participants);
      setAudioDuration(activeTrack.duration);
    } else {
      browserSpeechRef.current?.stop();
    }
  }, [activeTrack, isBrowserEngine, script.participants]);

  // Preview items before audio is generated (always strictly aligned with mode rules)
  const previewItems = useMemo<ScriptItem[]>(() => {
    if (mode === 'user_individual' || mode === 'user_combined') {
      return script.items.filter(
        (it) =>
          it.type === 'spoken' &&
          it.participantId !== null &&
          partMap.get(it.participantId)?.isUser === true
      );
    }
    if (mode === 'reduced_narrative') {
      return script.reducedNarrative.items.filter((it) => {
        if (it.type === 'non_script') return false;
        if (it.type === 'marker') return script.reducedNarrative.preserveMarkers;
        if (script.reducedNarrative.scope === 'user_only') {
          return (
            it.participantId !== null &&
            partMap.get(it.participantId)?.isUser === true
          );
        }
        return true;
      });
    }
    return script.items.filter((it) => it.type !== 'non_script');
  }, [mode, script.items, script.reducedNarrative, partMap]);

  const runAudioGeneration = useCallback(
    async (
      targetMode: AudioMode,
      targetSpeed: SpeedRate,
      targetEngine: AudioEnginePreference = enginePref
    ) => {
      setIsGenerating(true);
      setError(null);
      const prevSegItemId =
        activeTrack && activeTrack.segments.length > 0
          ? findActiveAtTime(activeTrack.segments, currentTime).segment?.itemId
          : undefined;

      stopAllPlayback();

      const applyGeneratedResult = (res: AudioGenerationResult) => {
        // The result is already saved inside the script; tell the load-effect it is
        // in sync so it does not reset the position we restore below.
        loadedSigRef.current = `${script.id}|${audioResultKey(res.mode, res.speed)}|${res.generatedAt}`;
        pendingSeekRef.current = null;
        setGenerationResult(res);
        setActiveTrackIndex((prev) =>
          Math.min(prev, Math.max(0, res.tracks.length - 1))
        );
        setCurrentTime(0);

        if (prevSegItemId && res.tracks[0]) {
          const matchingSeg = res.tracks[0].segments.find(
            (s) => s.itemId === prevSegItemId
          );
          if (matchingSeg) {
            setCurrentTime(matchingSeg.startTime);
            if (res.engineUsed !== 'browser') {
              requestAnimationFrame(() => {
                if (audioRef.current) {
                  audioRef.current.currentTime = matchingSeg.startTime;
                }
              });
            }
          }
        }
      };

      try {
        if (targetEngine === 'browser') {
          if (!isBrowserSpeechSupported()) {
            throw new Error(
              'Este navegador no soporta la API de síntesis de voz (Web Speech API).'
            );
          }
          const browserRes = {
            ...buildBrowserAudioForScript(script, targetMode, targetSpeed),
            sourceSignature: computeAudioSignature(script, targetMode),
          };
          await saveBrowserAudioResult(browserRes);
          applyGeneratedResult(browserRes);
          onAudioSaved(browserRes);
          return;
        }

        setGenProgress(0);
        const res = await generateAudioForScript(
          script.id,
          targetMode,
          targetSpeed,
          targetEngine,
          (n) => setGenProgress(n)
        );
        applyGeneratedResult(res);
        onAudioSaved(res);
      } catch (err) {
        const isQuotaOrUnavailable =
          err instanceof ApiError &&
          (err.code === 'QUOTA_EXHAUSTED' ||
            err.status === 429 ||
            err.code === 'API_KEY_MISSING' ||
            err.code === 'API_KEY_INVALID' ||
            err.code === 'LIVE_FAILED' ||
            err.code === 'TTS_FAILED' ||
            err.status >= 500);

        if (
          targetEngine === 'auto' &&
          isQuotaOrUnavailable &&
          isBrowserSpeechSupported()
        ) {
          try {
            const reason =
              err instanceof ApiError && err.code === 'API_KEY_MISSING'
                ? 'Aún no hay ninguna clave de API de Google AI; activado automáticamente el audio del navegador (sin límites).'
                : err instanceof ApiError && err.code === 'API_KEY_INVALID'
                  ? 'Tus claves de API no son válidas; activado automáticamente el audio del navegador (sin límites).'
                  : 'Se alcanzó el límite de cuota en todas tus claves de Gemini (TTS y Live); activado automáticamente el audio del navegador (sin límites).';
            const fallbackRes = {
              ...buildBrowserAudioForScript(script, targetMode, targetSpeed, reason),
              sourceSignature: computeAudioSignature(script, targetMode),
            };
            await saveBrowserAudioResult(fallbackRes);
            applyGeneratedResult(fallbackRes);
            onAudioSaved(fallbackRes);
            return;
          } catch (browserErr) {
            setError(
              browserErr instanceof Error
                ? browserErr.message
                : 'No se pudo generar el audio.'
            );
            return;
          }
        }

        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo generar el audio para este guion.'
        );
      } finally {
        setIsGenerating(false);
      }
    },
    [script, enginePref, activeTrack, currentTime, stopAllPlayback, onAudioSaved]
  );

  const handleSpeedSelect = (nextSpeed: SpeedRate) => {
    if (nextSpeed === speed) return;
    flushProgress();
    const alreadySaved = script.generatedAudio?.[audioResultKey(mode, nextSpeed)];
    stopAllPlayback();
    setSpeed(nextSpeed);
    // Audio already generated (and saved) for this speed is simply loaded;
    // otherwise a new one is generated like before.
    if (!alreadySaved && generationResult && generationResult.mode === mode) {
      void runAudioGeneration(mode, nextSpeed, enginePref);
    }
  };

  const handleEngineSelect = (nextEngine: AudioEnginePreference) => {
    setEnginePref(nextEngine);
    if (generationResult && generationResult.mode === mode) {
      void runAudioGeneration(mode, speed, nextEngine);
    }
  };

  const handleRebuildReduced = async (
    nextScope: ReducedScope,
    nextLevel: ReducedLevel,
    nextPreserveMarkers: boolean,
    method: 'extractive' | 'ai'
  ) => {
    setIsReducing(true);
    setError(null);
    try {
      const updated = await rebuildReducedNarrative(script.id, {
        scope: nextScope,
        level: nextLevel,
        preserveMarkers: nextPreserveMarkers,
        method,
      });
      onScriptUpdated(updated);
      if (mode === 'reduced_narrative') {
        setGenerationResult(null);
      }
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudo actualizar la narrativa reducida.'
      );
    } finally {
      setIsReducing(false);
    }
  };

  // High-precision rAF synchronization loop bound directly to HTMLAudioElement.currentTime
  useEffect(() => {
    if (isBrowserEngine) return;

    const tick = () => {
      const audio = audioRef.current;
      if (audio && !audio.paused) {
        setCurrentTime(audio.currentTime);
        rafRef.current = requestAnimationFrame(tick);
      }
    };

    if (isPlaying) {
      rafRef.current = requestAnimationFrame(tick);
    }

    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [isPlaying, isBrowserEngine, activeTrack?.trackId]);

  useEffect(() => {
    const effectiveVol = isMuted ? 0 : volume;
    if (audioRef.current) {
      audioRef.current.volume = effectiveVol;
    }
    browserSpeechRef.current?.setVolume(effectiveVol);
  }, [volume, isMuted]);

  const activeMatch = useMemo(() => {
    if (!activeTrack) return null;
    return findActiveAtTime(activeTrack.segments, currentTime);
  }, [activeTrack, currentTime]);

  // Smoothly auto-scroll strictly when the active segment changes
  useEffect(() => {
    if (!autoScroll || !isPlaying || !activeMatch?.segment) return;
    const segId = activeMatch.segment.id;
    if (lastScrolledSegRef.current === segId) return;
    lastScrolledSegRef.current = segId;
    const el = segmentRefs.current[segId];
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [activeMatch?.segment, autoScroll, isPlaying]);

  const effectiveTotalDuration = audioDuration || activeTrack?.duration || 0;

  const togglePlayPause = async () => {
    if (!activeTrack) return;

    if (isBrowserEngine) {
      const controller = browserSpeechRef.current;
      if (!controller) return;
      if (isPlaying) {
        controller.pause();
      } else {
        const startFrom =
          currentTime >= effectiveTotalDuration - 0.08 ? 0 : currentTime;
        controller.playFromTime(startFrom);
      }
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;
    if (audio.paused) {
      try {
        await audio.play();
        setIsPlaying(true);
      } catch (err) {
        setError(
          err instanceof Error
            ? `El navegador bloqueó la reproducción: ${err.message}`
            : 'Pulsa de nuevo para iniciar la reproducción.'
        );
      }
    } else {
      audio.pause();
      setIsPlaying(false);
      setCurrentTime(audio.currentTime);
    }
  };

  const seekToTime = (seconds: number) => {
    const clamped = Math.max(
      0,
      Math.min(seconds, audioDuration || activeTrack?.duration || 0)
    );
    setCurrentTime(clamped);

    if (isBrowserEngine) {
      if (isPlaying) {
        browserSpeechRef.current?.playFromTime(clamped);
      }
      return;
    }

    const audio = audioRef.current;
    if (audio) {
      audio.currentTime = clamped;
    }
  };

  const handleRestart = () => {
    seekToTime(0);
    lastScrolledSegRef.current = null;
  };

  const handlePrevSegment = () => {
    if (!activeTrack || activeTrack.segments.length === 0) return;
    if (mode === 'user_individual' && activeTrackIndex > 0) {
      stopAllPlayback();
      setActiveTrackIndex((i) => i - 1);
      setCurrentTime(0);
      return;
    }
    const idx = activeMatch?.segmentIndex ?? 0;
    const targetIdx = Math.max(0, idx - 1);
    seekToTime(activeTrack.segments[targetIdx].startTime);
  };

  const handleNextSegment = () => {
    if (!activeTrack || activeTrack.segments.length === 0) return;
    if (
      mode === 'user_individual' &&
      activeTrackIndex < activeTracks.length - 1
    ) {
      stopAllPlayback();
      setActiveTrackIndex((i) => i + 1);
      setCurrentTime(0);
      return;
    }
    const idx = activeMatch?.segmentIndex ?? 0;
    const targetIdx = Math.min(activeTrack.segments.length - 1, idx + 1);
    seekToTime(activeTrack.segments[targetIdx].startTime);
  };

  const speedExplainer =
    mode === 'user_individual' ||
    mode === 'user_combined' ||
    (mode === 'reduced_narrative' &&
      script.reducedNarrative.scope === 'user_only')
      ? `Velocidad aplicada a todas tus frases reproducidas (${formatSpeedLabel(speed)}).`
      : `Velocidad aplicada solo a tus frases (${formatSpeedLabel(speed)}). Los demás participantes mantienen 1x.`;

  return (
    <div className="space-y-6 pb-40 sm:pb-32">
      {/* Audio configuration surface */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h1 className="font-display text-xl font-bold text-slate-900 tracking-tight">
              {script.title}
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Elige un modo de audio, ajusta la velocidad de tus intervenciones y practica con seguimiento sincronizado.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {generationResult && (
              <button
                type="button"
                onClick={() => void handleDeleteAudio()}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 min-h-[44px] rounded-lg bg-slate-100 hover:bg-rose-50 text-slate-700 hover:text-rose-700 text-xs font-medium border border-slate-200 hover:border-rose-200 transition-colors whitespace-nowrap shrink-0"
                title="Borrar audio guardado"
              >
                <Trash2 className="w-4 h-4" />
                <span className="hidden sm:inline">Borrar audio</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => void runAudioGeneration(mode, speed, enginePref)}
              disabled={isGenerating}
              className="inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[44px] rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
            >
              {isGenerating ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <RefreshCw className="w-4 h-4" />
              )}
              <span>
                {isGenerating
                  ? genProgress > 0
                    ? `Generando… (${genProgress} ${genProgress === 1 ? 'frase' : 'frases'})`
                    : 'Generando audio...'
                  : activeTrack
                    ? 'Regenerar audio'
                    : 'Generar audio'}
              </span>
            </button>
          </div>
        </div>

        {!ttsConfigured && enginePref !== 'browser' && (
          <div className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-sm text-amber-900">
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <p>
                Aún no has añadido tu clave de <strong>Google AI</strong> para las voces de Gemini TTS/Live. En modo <strong>Automático</strong> o <strong>Audio del navegador</strong> puedes practicar igualmente al instante.
              </p>
            </div>
            <button
              type="button"
              onClick={onOpenApiKeys}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-900 underline underline-offset-2 whitespace-nowrap shrink-0 self-start sm:self-center"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Añadir clave de API
            </button>
          </div>
        )}

        {/* Mode selector (4 modes) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-2.5">
          {MODE_OPTIONS.map((opt) => {
            const active = mode === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectMode(opt.id)}
                className={`p-3.5 rounded-xl border text-left transition-all ${
                  active
                    ? 'bg-indigo-50/75 border-indigo-400 ring-1 ring-indigo-400'
                    : 'bg-slate-50/60 border-slate-200 hover:bg-slate-50 hover:border-slate-300'
                }`}
              >
                <div
                  className={`text-sm font-semibold ${
                    active ? 'text-indigo-950' : 'text-slate-900'
                  }`}
                >
                  {opt.label}
                </div>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                  {opt.shortDesc}
                </p>
              </button>
            );
          })}
        </div>

        {/* Speed selector */}
        <div className="pt-2 border-t border-slate-100 flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium text-slate-800">
            <Gauge className="w-4 h-4 text-indigo-600 shrink-0" />
            <span>Velocidad de tus frases</span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {SPEED_OPTIONS.map((s) => {
              const active = speed === s;
              return (
                <button
                  key={s}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleSpeedSelect(s)}
                  disabled={isGenerating}
                  className={`px-3 py-1.5 min-h-[36px] text-xs font-mono font-medium rounded-lg border transition-colors tabular-nums ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {formatSpeedLabel(s)}
                </button>
              );
            })}
          </div>
        </div>
        <p className="text-xs text-slate-600">{speedExplainer}</p>

        {/* Audio Engine selector (Auto / Gemini TTS / Gemini Live / Browser) */}
        <div className="pt-3 border-t border-slate-100 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-800">
              <Cpu className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Motor de voz</span>
            </div>
            <span className="text-xs text-slate-500">
              Si Gemini TTS alcanza su límite, cambia automáticamente a Gemini Live o al audio del navegador.
            </span>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
            {ENGINE_OPTIONS.map((opt) => {
              const active = enginePref === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  aria-pressed={active}
                  disabled={isGenerating}
                  onClick={() => handleEngineSelect(opt.id)}
                  className={`px-3 py-2.5 rounded-lg border text-left transition-colors disabled:opacity-60 ${
                    active
                      ? 'bg-indigo-50 border-indigo-400 text-indigo-950 ring-1 ring-indigo-300'
                      : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-semibold">{opt.label}</div>
                  <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                    {opt.hint}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Independent Mode D (Reduced Speed Practice) settings */}
        {mode === 'reduced_narrative' && (
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-1.5">
            <h2 className="text-sm font-semibold text-slate-900">
              Práctica a velocidad reducida con pausas
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              Primero se reproduce todo el guion a velocidad normal (1x) y a continuación se repiten exclusivamente tus frases a la velocidad reducida seleccionada arriba, incluyendo pausas amplias para que puedas decirlas en voz alta.
            </p>
          </div>
        )}

        {isAudioOutdated && (
          <div
            role="status"
            className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
          >
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
              <span>
                Has editado este guion después de generar este audio, así que puede no coincidir con el texto actual.
              </span>
            </div>
            <button
              type="button"
              disabled={isGenerating}
              onClick={() => void runAudioGeneration(mode, speed, enginePref)}
              className="font-semibold text-amber-900 underline underline-offset-2 whitespace-nowrap shrink-0 disabled:opacity-60 self-start sm:self-center"
            >
              Regenerar ahora
            </button>
          </div>
        )}

        {!isBrowserEngine && localAudio.missing && (
          <div
            role="status"
            className="px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-950 flex items-start gap-2"
          >
            <AlertCircle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <span>
              El archivo de audio guardado ya no está en este navegador (el navegador pudo limpiar datos). Pulsa «Regenerar audio» para crearlo de nuevo.
            </span>
          </div>
        )}

        {/* Active fallback info banner */}
        {generationResult?.fallbackReason && (
          <div
            role="status"
            className="px-4 py-3 bg-indigo-50 border border-indigo-200 rounded-lg text-xs text-indigo-950 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
          >
            <div className="flex items-start gap-2">
              <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
              <span>{generationResult.fallbackReason}</span>
            </div>
            <span className="font-semibold text-indigo-800 whitespace-nowrap shrink-0">
              Motor activo: {ENGINE_BADGE_LABELS[generationResult.engineUsed]}
            </span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="px-4 py-3 bg-rose-50 border border-rose-200 rounded-lg text-sm text-rose-800 space-y-2.5"
          >
            <div className="flex items-start gap-2.5">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
            {enginePref !== 'browser' && (
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {enginePref === 'gemini_tts' && (
                  <button
                    type="button"
                    onClick={() => {
                      setEnginePref('gemini_live');
                      void runAudioGeneration(mode, speed, 'gemini_live');
                    }}
                    className="px-3 py-1.5 text-xs font-semibold bg-white border border-rose-300 text-rose-900 rounded-lg hover:bg-rose-100"
                  >
                    Probar con Gemini Live
                  </button>
                )}
                <button
                  type="button"
                  onClick={onOpenApiKeys}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-white border border-rose-300 text-rose-900 rounded-lg hover:bg-rose-100"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  Claves de API
                </button>
                {isBrowserSpeechSupported() && (
                  <button
                    type="button"
                    onClick={() => {
                      setEnginePref('browser');
                      void runAudioGeneration(mode, speed, 'browser');
                    }}
                    className="px-3 py-1.5 text-xs font-semibold bg-rose-700 text-white rounded-lg hover:bg-rose-800"
                  >
                    Usar audio del navegador ahora
                  </button>
                )}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Mode B Individual track selector */}
      {mode === 'user_individual' && activeTracks.length > 0 && (
        <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-sm font-semibold text-slate-900 tabular-nums">
              Audios individuales de tus frases ({activeTrackIndex + 1} de{' '}
              {activeTracks.length})
            </h2>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={activeTrackIndex <= 0}
                onClick={() => {
                  stopAllPlayback();
                  setActiveTrackIndex((i) => Math.max(0, i - 1));
                  setCurrentTime(0);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[36px] text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <ChevronLeft className="w-4 h-4" />
                <span>Anterior</span>
              </button>
              <button
                type="button"
                disabled={activeTrackIndex >= activeTracks.length - 1}
                onClick={() => {
                  stopAllPlayback();
                  setActiveTrackIndex((i) =>
                    Math.min(activeTracks.length - 1, i + 1)
                  );
                  setCurrentTime(0);
                }}
                className="inline-flex items-center gap-1 px-3 py-1.5 min-h-[36px] text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-40"
              >
                <span>Siguiente</span>
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {activeTracks.map((trk, idx) => {
              const selected = idx === activeTrackIndex;
              const previewText = trk.segments[0]?.text ?? trk.title;
              return (
                <button
                  key={trk.trackId}
                  type="button"
                  onClick={() => {
                    stopAllPlayback();
                    setActiveTrackIndex(idx);
                    setCurrentTime(0);
                  }}
                  className={`p-3 rounded-lg border text-left transition-colors ${
                    selected
                      ? 'bg-indigo-50 border-indigo-400'
                      : 'bg-slate-50/60 border-slate-200 hover:bg-slate-100/70'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 text-xs font-semibold text-indigo-900">
                    <span>{trk.title}</span>
                    <span className="font-mono text-slate-500 tabular-nums">
                      {formatTime(trk.duration)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-800 mt-1.5 line-clamp-3 leading-relaxed">
                    {previewText}
                  </p>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Synchronized script reader / teleprompter */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-slate-900">
              {activeTrack
                ? 'Seguimiento sincronizado del texto'
                : 'Vista previa de las intervenciones incluidas en este modo'}
            </h2>
            {generationResult && activeTrack && (
              <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-slate-100 text-slate-700 border border-slate-200">
                {ENGINE_BADGE_LABELS[generationResult.engineUsed]}
              </span>
            )}
          </div>
          <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer">
            <input
              type="checkbox"
              checked={autoScroll}
              onChange={(e) => setAutoScroll(e.target.checked)}
              className="w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
            />
            <span>Desplazamiento automático</span>
          </label>
        </div>

        {activeTrack ? (
          <div className="space-y-3">
            {activeTrack.segments.map((seg, segIdx) => {
              const isSegActive = activeMatch?.segmentIndex === segIdx;

              if (seg.type === 'marker') {
                return (
                  <button
                    key={seg.id}
                    ref={(el) => {
                      segmentRefs.current[seg.id] = el;
                    }}
                    type="button"
                    onClick={() => seekToTime(seg.startTime)}
                    className={`w-full text-left px-4 py-3 rounded-xl border flex items-center justify-between gap-3 transition-all ${
                      isSegActive
                        ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-300/70'
                        : 'bg-slate-100/80 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Bell
                        className={`w-4 h-4 ${
                          isSegActive ? 'text-amber-700' : 'text-slate-500'
                        }`}
                      />
                      <span className="font-mono text-sm font-semibold text-slate-900">
                        {seg.text}
                      </span>
                      <span className="text-xs text-slate-500">
                        · Pitido separador
                      </span>
                    </div>
                    <span className="font-mono text-xs text-slate-500 tabular-nums">
                      {formatTime(seg.startTime)}
                    </span>
                  </button>
                );
              }

              const speaker = seg.participantId
                ? partMap.get(seg.participantId)
                : undefined;
              const style = getParticipantStyle(speaker?.colorKey, seg.isUser);

              return (
                <div
                  key={seg.id}
                  ref={(el) => {
                    segmentRefs.current[seg.id] = el;
                  }}
                  className={`p-5 rounded-xl border transition-all ${
                    isSegActive
                      ? seg.isUser
                        ? 'bg-indigo-50 border-indigo-500 ring-2 ring-indigo-300/60'
                        : 'bg-white border-slate-400 ring-2 ring-slate-200'
                      : seg.isUser
                        ? 'bg-indigo-50/55 border-indigo-200'
                        : 'bg-white border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between gap-3 mb-2.5">
                    <div className="flex items-center gap-2 text-xs">
                      <span className={`font-semibold ${style.nameText}`}>
                        {seg.participantName ?? 'Participante'}
                      </span>
                      {seg.isUser && (
                        <>
                          <span aria-hidden="true" className="text-slate-300">
                            ·
                          </span>
                          <span className="font-semibold text-indigo-700">
                            Tú
                          </span>
                        </>
                      )}
                      <span aria-hidden="true" className="text-slate-300">
                        ·
                      </span>
                      <span className="font-mono text-slate-500 tabular-nums">
                        {seg.appliedSpeed === 1
                          ? '1x'
                          : `${seg.appliedSpeed.toFixed(2).replace('.', ',')}x`}
                      </span>
                    </div>

                    <button
                      type="button"
                      onClick={() => seekToTime(seg.startTime)}
                      className="font-mono text-xs text-slate-500 hover:text-indigo-700 tabular-nums"
                    >
                      {formatTime(seg.startTime)} – {formatTime(seg.endTime)}
                    </button>
                  </div>

                  {/* Phrase-level synchronized spans */}
                  <div className="text-base leading-relaxed text-slate-900 space-y-1">
                    {seg.subPhrases.map((sub, subIdx) => {
                      const isSubActive =
                        isSegActive && activeMatch?.subPhraseIndex === subIdx;
                      return (
                        <button
                          key={`${seg.id}_sub_${sub.index}`}
                          type="button"
                          onClick={() => seekToTime(sub.startTime)}
                          className={`inline text-left rounded px-1 -mx-1 py-0.5 transition-colors mr-1.5 ${
                            isSubActive
                              ? seg.isUser
                                ? 'bg-indigo-600 text-white font-medium'
                                : 'bg-slate-900 text-white font-medium'
                              : 'hover:bg-slate-100/80'
                          }`}
                        >
                          {sub.text}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          /* Pre-generation preview matching exact mode filtering */
          <div className="space-y-3">
            {previewItems.length === 0 ? (
              <div className="p-6 bg-white border border-slate-200 rounded-xl text-sm text-slate-600">
                No hay frases disponibles para este modo. Revisa la asignación de tu participante en la pestaña de guion.
              </div>
            ) : (
              previewItems.map((item, idx) => {
                if (item.type === 'marker') {
                  return (
                    <div
                      key={item.id}
                      className="px-4 py-2.5 bg-slate-100/80 border border-slate-200 rounded-xl flex items-center gap-2.5"
                    >
                      <Bell className="w-4 h-4 text-amber-600" />
                      <span className="font-mono text-sm font-medium text-slate-800">
                        {item.markerLabel ?? item.text}
                      </span>
                      <span className="text-xs text-slate-500">
                        · Pitido en audio
                      </span>
                    </div>
                  );
                }
                const speaker = item.participantId
                  ? partMap.get(item.participantId)
                  : undefined;
                const isUser = speaker?.isUser === true;
                const style = getParticipantStyle(speaker?.colorKey, isUser);

                return (
                  <div
                    key={item.id}
                    className={`p-4 rounded-xl border ${
                      isUser
                        ? 'bg-indigo-50/75 border-indigo-200'
                        : 'bg-white border-slate-200'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-slate-400 tabular-nums">
                          #{idx + 1}
                        </span>
                        <span className={`font-semibold ${style.nameText}`}>
                          {speaker?.name ?? 'Participante'}
                        </span>
                        {isUser && (
                          <span className="font-medium text-indigo-700">
                            · Tú ({formatSpeedLabel(speed)})
                          </span>
                        )}
                        {!isUser && (
                          <span className="text-slate-500">· 1x</span>
                        )}
                      </div>
                    </div>
                    <p className="text-[15px] leading-relaxed text-slate-900 whitespace-pre-line">
                      {item.text}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        )}
      </section>

      {/* Hidden native HTMLAudioElement for Gemini TTS / Gemini Live WAV tracks */}
      {!isBrowserEngine && (
        <audio
          ref={audioRef}
          src={localAudio.url || undefined}
          playsInline
          preload="metadata"
          onLoadedMetadata={(e) => {
            const dur = e.currentTarget.duration;
            if (Number.isFinite(dur)) setAudioDuration(dur);
            if (pendingSeekRef.current !== null) {
              const target = Math.min(pendingSeekRef.current, Number.isFinite(dur) ? dur : pendingSeekRef.current);
              pendingSeekRef.current = null;
              e.currentTarget.currentTime = target;
              setCurrentTime(target);
            }
          }}
          onTimeUpdate={(e) => {
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onSeeked={(e) => {
            setCurrentTime(e.currentTarget.currentTime);
          }}
          onPlay={() => setIsPlaying(true)}
          onPause={() => setIsPlaying(false)}
          onEnded={() => {
            setIsPlaying(false);
            if (audioRef.current) {
              setCurrentTime(audioRef.current.duration || effectiveTotalDuration);
            }
          }}
          onError={() => {
            setIsPlaying(false);
            if (activeTrack && localAudio.url) {
              setError('No se pudo cargar el archivo de audio en el navegador.');
            }
          }}
        />
      )}

      {/* Accessible docked player bar */}
      {activeTrack && (
        <div
          role="region"
          aria-label="Reproductor de audio sincronizado"
          className="fixed bottom-0 left-0 right-0 lg:left-72 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 px-3 sm:px-6 py-2.5 pb-safe shadow-sm"
        >
          <div className="max-w-5xl mx-auto space-y-1.5">
            {/* Scrubber row */}
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-xs text-slate-600 tabular-nums w-10 text-right shrink-0">
                {formatTime(currentTime)}
              </span>
              <input
                type="range"
                min={0}
                max={Math.max(0.1, effectiveTotalDuration)}
                step={0.05}
                value={Math.min(currentTime, effectiveTotalDuration)}
                onChange={(e) => seekToTime(Number(e.target.value))}
                aria-label="Posición de reproducción"
                className="flex-1 h-2 accent-indigo-600 cursor-pointer"
              />
              <span className="font-mono text-xs text-slate-600 tabular-nums w-10 shrink-0">
                {formatTime(effectiveTotalDuration)}
              </span>
            </div>

            {/* Controls row */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1 sm:gap-2">
                <button
                  type="button"
                  onClick={handleRestart}
                  aria-label="Reiniciar audio"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <RotateCcw className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={handlePrevSegment}
                  aria-label="Intervención anterior"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <SkipBack className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => void togglePlayPause()}
                  aria-label={isPlaying ? 'Pausar audio' : 'Reproducir audio'}
                  className="min-h-[44px] min-w-[44px] px-4 flex items-center justify-center gap-2 rounded-lg bg-indigo-600 text-white hover:bg-indigo-700 transition-colors"
                >
                  {isPlaying ? (
                    <Pause className="w-4 h-4" />
                  ) : (
                    <Play className="w-4 h-4" />
                  )}
                  <span className="hidden sm:inline text-xs font-semibold">
                    {isPlaying ? 'Pausar' : 'Reproducir'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={handleNextSegment}
                  aria-label="Siguiente intervención"
                  className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                >
                  <SkipForward className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center gap-2 sm:gap-3">
                <span className="hidden md:inline text-xs text-slate-500 truncate max-w-[180px]">
                  {activeTrack.title}
                </span>

                {/* Volume control */}
                <div className="hidden sm:flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setIsMuted((m) => !m)}
                    aria-label={isMuted ? 'Activar sonido' : 'Silenciar'}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-100"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="w-4 h-4" />
                    ) : (
                      <Volume2 className="w-4 h-4" />
                    )}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={isMuted ? 0 : volume}
                    onChange={(e) => {
                      setIsMuted(false);
                      setVolume(Number(e.target.value));
                    }}
                    aria-label="Volumen"
                    className="w-20 h-1.5 accent-indigo-600 cursor-pointer"
                  />
                </div>

                {isBrowserEngine ? (
                  <span className="inline-flex items-center px-2.5 py-1.5 rounded-lg text-xs font-medium bg-indigo-50 text-indigo-800 border border-indigo-200 whitespace-nowrap">
                    Voz local del navegador
                  </span>
                ) : (
                  <a
                    href={localAudio.url ?? undefined}
                    download={`${script.title.replace(/[^a-zA-Z0-9_-]/g, '_')}_${mode}.wav`}
                    aria-label="Descargar archivo WAV"
                    className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[40px] text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Descargar WAV</span>
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

