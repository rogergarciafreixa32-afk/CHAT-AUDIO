import { buildTracksForMode } from '../shared/audioModes';
import { computeAudioSignature } from '../shared/audioSignature';
import type {
  AudioGenerationResult,
  AudioMode,
  GeneratedAudioTrack,
  ScriptDocument,
  ServerAudioEngine,
  SpeedRate,
} from '../shared/types';
import { hashBytes } from './bytes';
import { dbDeleteAudioTracks, dbPutAudio, dbUpdateScript } from './db';
import { synthesizeSpeechWithFallback } from './gemini';

/** Marker used in `GeneratedAudioTrack.audioUrl` for audio stored in this browser. */
export const LOCAL_AUDIO_PREFIX = 'idb:';

export const isLocalAudioUrl = (url: string | undefined | null): boolean =>
  typeof url === 'string' && url.startsWith(LOCAL_AUDIO_PREFIX);

export const audioResultKey = (mode: AudioMode, speed: SpeedRate) => `${mode}_${speed}`;

/**
 * Builds the WAV tracks for a mode/speed with Gemini and stores each one in
 * IndexedDB, linked to the script that owns it (`script.id`).
 */
export async function generateScriptAudio(params: {
  script: ScriptDocument;
  mode: AudioMode;
  speed: SpeedRate;
  engine?: 'auto' | ServerAudioEngine;
  onProgress?: (synthesizedClips: number) => void;
}): Promise<AudioGenerationResult> {
  const { script, mode, speed, engine = 'auto', onProgress } = params;

  const userExists = script.participants.some((p) => p.isUser);
  if (!userExists && (mode === 'user_individual' || mode === 'user_combined')) {
    throw new Error(
      'Selecciona primero cuál es tu participante ("Soy yo") en la lista de participantes.'
    );
  }

  let switchedToLiveDueToQuota = false;
  let fallbackReason: string | undefined;
  let usedLive = engine === 'gemini_live';
  let usedTts = false;
  let clipCount = 0;

  const builtTracks = await buildTracksForMode({
    mode,
    speed,
    participants: script.participants,
    items: script.items,
    reducedNarrative: script.reducedNarrative,
    resolveClipWav: async (item, participant) => {
      const res = await synthesizeSpeechWithFallback({
        text: item.text,
        voice: participant?.voice ?? 'Kore',
        styleHint: participant?.styleHint,
        engine,
        preferLiveDueToQuota: switchedToLiveDueToQuota,
        scriptId: script.id,
      });
      if (res.engineUsed === 'gemini_live') {
        usedLive = true;
        if (res.fallbackReason) {
          switchedToLiveDueToQuota = true;
          fallbackReason = res.fallbackReason;
        }
      } else {
        usedTts = true;
      }
      clipCount++;
      onProgress?.(clipCount);
      return res.wavBuffer;
    },
  });

  if (builtTracks.length === 0) {
    throw new Error(
      mode === 'user_individual' || mode === 'user_combined'
        ? 'No hay intervenciones asignadas a tu participante en este guion.'
        : 'El guion no contiene intervenciones para generar audio.'
    );
  }

  const tracks: GeneratedAudioTrack[] = [];

  for (const built of builtTracks) {
    const hash = (await hashBytes(built.wavBuffer)).slice(0, 20);
    const trackId = `${script.id}_${mode}_${built.trackKey}_${hash}`.replace(
      /[^a-zA-Z0-9_-]/g,
      '_'
    );
    await dbPutAudio(
      script.id,
      trackId,
      new Blob([built.wavBuffer as BlobPart], { type: 'audio/wav' })
    );
    tracks.push({
      trackId,
      title: built.title,
      itemId: built.itemId,
      audioUrl: `${LOCAL_AUDIO_PREFIX}${trackId}`,
      duration: built.duration,
      segments: built.segments,
    });
  }

  const engineUsed: ServerAudioEngine =
    engine === 'gemini_live' || (usedLive && !usedTts) || switchedToLiveDueToQuota
      ? 'gemini_live'
      : 'gemini_tts';

  const result: AudioGenerationResult = {
    scriptId: script.id,
    mode,
    speed,
    engineUsed,
    fallbackReason,
    tracks,
    generatedAt: new Date().toISOString(),
    sourceSignature: computeAudioSignature(script, mode),
  };

  await persistAudioResult(script.id, result);
  return result;
}

/**
 * Attaches an audio result to its script (`generatedAudio["mode_speed"]`) in one atomic
 * write, and frees the blobs of the result it replaces. Works for Gemini audio (with
 * stored WAV tracks) and for browser-voice results (timeline only).
 */
export async function persistAudioResult(
  scriptId: string,
  result: AudioGenerationResult
): Promise<ScriptDocument | null> {
  const key = audioResultKey(result.mode, result.speed);
  let staleTrackIds: string[] = [];

  const saved = await dbUpdateScript(scriptId, (current) => {
    const previous = current.generatedAudio?.[key];
    const newIds = new Set(result.tracks.map((t) => t.trackId));
    staleTrackIds = (previous?.tracks ?? [])
      .filter((t) => isLocalAudioUrl(t.audioUrl) && !newIds.has(t.trackId))
      .map((t) => t.trackId);
    return {
      ...current,
      generatedAudio: { ...(current.generatedAudio ?? {}), [key]: result },
    };
  });

  if (staleTrackIds.length > 0) {
    await dbDeleteAudioTracks(scriptId, staleTrackIds).catch(() => undefined);
  }
  return saved;
}
