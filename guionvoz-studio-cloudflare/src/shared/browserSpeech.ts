import { splitSentencesForDisplay } from './audioDsp';
import type {
  AudioGenerationResult,
  AudioMode,
  GeneratedAudioTrack,
  Participant,
  ReducedNarrativeConfig,
  ScriptDocument,
  ScriptItem,
  SpeedRate,
  SubPhraseTiming,
  TimelineSegment,
} from './types';

const MARKER_BEEP_DURATION_SEC = 0.42;
const INTER_TURN_PAUSE_SEC = 0.3;
const USER_COMBINED_PAUSE_SEC = 0.4;

/**
 * Estimates spoken duration in seconds for a text block at `effectiveSpeed`.
 * Used strictly for initial timeline layout and scrubber display in browser-native
 * Web Speech synthesis; during playback, real SpeechSynthesisUtterance start/end
 * events keep segment synchronization exact.
 */
export function estimateSpeechDurationSeconds(
  text: string,
  effectiveSpeed: number
): number {
  const clean = text
    .replace(/[\[\]]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return 0.6;
  const words = clean.split(' ').filter(Boolean).length;
  // Conversational speaking baseline ~2.4 words/sec (~144 wpm)
  const baseSeconds = Math.max(0.9, words / 2.4 + 0.35);
  const clampedSpeed = Math.max(0.4, Math.min(1.5, effectiveSpeed));
  return Number((baseSeconds / clampedSpeed).toFixed(2));
}

function buildEstimatedSubPhrases(
  text: string,
  startTime: number,
  duration: number
): SubPhraseTiming[] {
  const phrases = splitSentencesForDisplay(text);
  if (phrases.length <= 1) {
    return [
      {
        index: 0,
        text: text.trim(),
        startTime,
        endTime: startTime + duration,
      },
    ];
  }

  const weights = phrases.map((p) => Math.max(4, p.length));
  const totalWeight = weights.reduce((a, b) => a + b, 0);
  const result: SubPhraseTiming[] = [];
  let cursor = startTime;

  for (let i = 0; i < phrases.length; i++) {
    const segDur =
      i === phrases.length - 1
        ? startTime + duration - cursor
        : (duration * weights[i]) / totalWeight;
    const end = cursor + Math.max(0.15, segDur);
    result.push({
      index: i,
      text: phrases[i],
      startTime: cursor,
      endTime: end,
    });
    cursor = end;
  }
  return result;
}

/**
 * Pure timeline builder for Browser Web Speech mode (zero API quota needed).
 * Mirrors the exact 4-mode semantics of `buildTracksForMode`:
 *  - Mode A ('all'): original order, markers preserved as chimes, user-only speed applied.
 *  - Mode B ('user_individual'): strictly user spoken turns, one track per turn.
 *  - Mode C ('user_combined'): strictly user spoken turns combined in one timeline.
 *  - Mode D ('reduced_narrative'): uses reduced narrative items & settings.
 */
export function buildBrowserTracksForMode(params: {
  scriptId: string;
  mode: AudioMode;
  speed: SpeedRate;
  participants: Participant[];
  items: ScriptItem[];
  reducedNarrative: ReducedNarrativeConfig;
  fallbackReason?: string;
}): AudioGenerationResult {
  const {
    scriptId,
    mode,
    speed,
    participants,
    items,
    reducedNarrative,
    fallbackReason,
  } = params;
  const partMap = new Map(participants.map((p) => [p.id, p]));

  const tracks: GeneratedAudioTrack[] = [];

  if (mode === 'user_individual') {
    const userItems = items.filter(
      (it) =>
        it.type === 'spoken' &&
        it.participantId !== null &&
        partMap.get(it.participantId)?.isUser === true
    );

    userItems.forEach((item, idx) => {
      const participant = item.participantId
        ? partMap.get(item.participantId)
        : undefined;
      const dur = estimateSpeechDurationSeconds(item.text, speed);
      const seg: TimelineSegment = {
        id: `seg_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Yo',
        isUser: true,
        text: item.text,
        appliedSpeed: speed,
        startTime: 0,
        endTime: dur,
        subPhrases: buildEstimatedSubPhrases(item.text, 0, dur),
      };

      tracks.push({
        trackId: `browser_${scriptId}_ind_${idx}_${item.id}`,
        title: `Frase ${idx + 1}`,
        itemId: item.id,
        audioUrl: '',
        duration: dur,
        segments: [seg],
      });
    });

    return {
      scriptId,
      mode,
      speed,
      engineUsed: 'browser',
      fallbackReason,
      tracks,
      generatedAt: new Date().toISOString(),
    };
  }

  if (mode === 'user_combined') {
    const userItems = items.filter(
      (it) =>
        it.type === 'spoken' &&
        it.participantId !== null &&
        partMap.get(it.participantId)?.isUser === true
    );

    const segments: TimelineSegment[] = [];
    let cursor = 0;

    userItems.forEach((item, idx) => {
      const participant = item.participantId
        ? partMap.get(item.participantId)
        : undefined;
      const dur = estimateSpeechDurationSeconds(item.text, speed);
      segments.push({
        id: `seg_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Yo',
        isUser: true,
        text: item.text,
        appliedSpeed: speed,
        startTime: cursor,
        endTime: cursor + dur,
        subPhrases: buildEstimatedSubPhrases(item.text, cursor, dur),
      });
      cursor += dur;
      if (idx < userItems.length - 1) {
        cursor += USER_COMBINED_PAUSE_SEC;
      }
    });

    if (segments.length > 0) {
      tracks.push({
        trackId: `browser_${scriptId}_user_combined`,
        title: 'Todas mis frases (Audio del navegador)',
        audioUrl: '',
        duration: cursor,
        segments,
      });
    }

    return {
      scriptId,
      mode,
      speed,
      engineUsed: 'browser',
      fallbackReason,
      tracks,
      generatedAt: new Date().toISOString(),
    };
  }

  if (mode === 'reduced_narrative') {
    const userExists = participants.some((p) => p.isUser);
    if (!userExists) {
      throw new Error(
        'Selecciona primero cuál es tu participante ("Soy yo") en la lista de participantes para el repaso de frases.'
      );
    }

    const allItems = items.filter((item) => item.type !== 'non_script');
    const userItems = items.filter(
      (item) =>
        item.type === 'spoken' &&
        item.participantId !== null &&
        partMap.get(item.participantId)?.isUser === true
    );

    const segments: TimelineSegment[] = [];
    let cursor = 0;

    // --- PART 1: Full script at 1.0x ---
    allItems.forEach((item, idx) => {
      if (item.type === 'marker') {
        const label = item.markerLabel ?? item.text;
        segments.push({
          id: `seg_p1_${item.id}`,
          itemId: item.id,
          type: 'marker',
          participantId: null,
          participantName: null,
          isUser: false,
          text: label,
          appliedSpeed: 1,
          startTime: cursor,
          endTime: cursor + MARKER_BEEP_DURATION_SEC,
          subPhrases: [
            {
              index: 0,
              text: label,
              startTime: cursor,
              endTime: cursor + MARKER_BEEP_DURATION_SEC,
            },
          ],
        });
        cursor += MARKER_BEEP_DURATION_SEC;
        if (idx < allItems.length - 1) cursor += INTER_TURN_PAUSE_SEC;
        return;
      }

      const participant = item.participantId
        ? partMap.get(item.participantId)
        : undefined;
      const dur = estimateSpeechDurationSeconds(item.text, 1.0); // 1x normal speed

      segments.push({
        id: `seg_p1_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Participante',
        isUser: participant?.isUser === true,
        text: item.text,
        appliedSpeed: 1,
        startTime: cursor,
        endTime: cursor + dur,
        subPhrases: buildEstimatedSubPhrases(item.text, cursor, dur),
      });

      cursor += dur;
      if (idx < allItems.length - 1) {
        cursor += INTER_TURN_PAUSE_SEC;
      }
    });

    // Transition pause & review marker beep
    cursor += 0.6;
    const revMarkerText = '[Repaso de tus frases]';
    segments.push({
      id: 'seg_rev_marker',
      itemId: 'review_marker_transition',
      type: 'marker',
      participantId: null,
      participantName: null,
      isUser: false,
      text: revMarkerText,
      appliedSpeed: 1,
      startTime: cursor,
      endTime: cursor + MARKER_BEEP_DURATION_SEC,
      subPhrases: [
        {
          index: 0,
          text: revMarkerText,
          startTime: cursor,
          endTime: cursor + MARKER_BEEP_DURATION_SEC,
        },
      ],
    });
    cursor += MARKER_BEEP_DURATION_SEC + 0.6;

    // --- PART 2: User items at reduced speed with rehearsal pauses ---
    userItems.forEach((item) => {
      const participant = item.participantId
        ? partMap.get(item.participantId)
        : undefined;
      const dur = estimateSpeechDurationSeconds(item.text, speed);

      segments.push({
        id: `seg_p2_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Yo',
        isUser: true,
        text: item.text,
        appliedSpeed: speed,
        startTime: cursor,
        endTime: cursor + dur,
        subPhrases: buildEstimatedSubPhrases(item.text, cursor, dur),
      });

      cursor += dur;
      // Generous rehearsal pause for speaking out loud
      const rehearsalPauseSec = Math.max(1.8, dur * 0.85);
      cursor += rehearsalPauseSec;
    });

    if (segments.length > 0) {
      tracks.push({
        trackId: `browser_${scriptId}_reduced_narrative`,
        title: 'Guion a 1x + Repaso lento de tus frases',
        audioUrl: '',
        duration: cursor,
        segments,
      });
    }

    return {
      scriptId,
      mode,
      speed,
      engineUsed: 'browser',
      fallbackReason,
      tracks,
      generatedAt: new Date().toISOString(),
    };
  }

  // Mode A ('all')
  const sourceItems = items.filter((item) => item.type !== 'non_script');

  const segments: TimelineSegment[] = [];
  let cursor = 0;

  sourceItems.forEach((item, idx) => {
    if (item.type === 'marker') {
      const label = item.markerLabel ?? item.text;
      segments.push({
        id: `seg_${item.id}`,
        itemId: item.id,
        type: 'marker',
        participantId: null,
        participantName: null,
        isUser: false,
        text: label,
        appliedSpeed: 1,
        startTime: cursor,
        endTime: cursor + MARKER_BEEP_DURATION_SEC,
        subPhrases: [
          {
            index: 0,
            text: label,
            startTime: cursor,
            endTime: cursor + MARKER_BEEP_DURATION_SEC,
          },
        ],
      });
      cursor += MARKER_BEEP_DURATION_SEC;
      if (idx < sourceItems.length - 1) cursor += INTER_TURN_PAUSE_SEC;
      return;
    }

    const participant = item.participantId
      ? partMap.get(item.participantId)
      : undefined;
    const isUser = participant?.isUser === true;
    const effectiveSpeed = isUser ? speed : 1;
    const dur = estimateSpeechDurationSeconds(item.text, effectiveSpeed);

    segments.push({
      id: `seg_${item.id}`,
      itemId: item.id,
      type: 'spoken',
      participantId: participant?.id ?? null,
      participantName: participant?.name ?? 'Participante',
      isUser,
      text: item.text,
      appliedSpeed: effectiveSpeed,
      startTime: cursor,
      endTime: cursor + dur,
      subPhrases: buildEstimatedSubPhrases(item.text, cursor, dur),
    });

    cursor += dur;
    if (idx < sourceItems.length - 1) {
      cursor += INTER_TURN_PAUSE_SEC;
    }
  });

  if (segments.length > 0) {
    tracks.push({
      trackId: `browser_${scriptId}_${mode}`,
      title: 'Guion completo (Audio del navegador)',
      audioUrl: '',
      duration: cursor,
      segments,
    });
  }

  return {
    scriptId,
    mode,
    speed,
    engineUsed: 'browser',
    fallbackReason,
    tracks,
    generatedAt: new Date().toISOString(),
  };
}

export function buildBrowserAudioForScript(
  script: ScriptDocument,
  mode: AudioMode,
  speed: SpeedRate,
  fallbackReason?: string
): AudioGenerationResult {
  const userExists = script.participants.some((p) => p.isUser);
  if (
    !userExists &&
    (mode === 'user_individual' || mode === 'user_combined')
  ) {
    throw new Error(
      'Selecciona primero cuál es tu participante ("Soy yo") en la lista de participantes.'
    );
  }

  const res = buildBrowserTracksForMode({
    scriptId: script.id,
    mode,
    speed,
    participants: script.participants,
    items: script.items,
    reducedNarrative: script.reducedNarrative,
    fallbackReason,
  });

  if (res.tracks.length === 0) {
    throw new Error(
      mode === 'user_individual' || mode === 'user_combined'
        ? 'No hay intervenciones asignadas a tu participante en este guion.'
        : 'El guion no contiene intervenciones para generar audio.'
    );
  }

  return res;
}
