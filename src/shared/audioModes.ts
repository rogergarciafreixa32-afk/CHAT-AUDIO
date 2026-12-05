import {
  alignSubPhrasesToPcm,
  concatPcmSamples,
  encodeWavBuffer,
  generateBeepSamples,
  generateSilenceSamples,
  parseWavBuffer,
  SAMPLE_RATE,
  timeStretchWSOLA,
} from './audioDsp';
import type {
  AudioMode,
  Participant,
  ReducedNarrativeConfig,
  ScriptItem,
  SpeedRate,
  TimelineSegment,
} from './types';

export interface BuiltTrackData {
  trackKey: string;
  title: string;
  itemId?: string;
  wavBuffer: Uint8Array;
  duration: number;
  segments: TimelineSegment[];
}

export type ClipResolver = (
  item: ScriptItem,
  participant: Participant | null
) => Promise<Uint8Array>;

function getParticipantMap(participants: Participant[]): Map<string, Participant> {
  const map = new Map<string, Participant>();
  for (const p of participants) {
    map.set(p.id, p);
  }
  return map;
}

/**
 * Pure audio timeline & WAV assembler for Modes A, B, C, and D.
 * Guarantees:
 *  - Mode A ('all'): original order, all participants, bracket markers -> beep (never spoken),
 *    speed applied EXCLUSIVELY to user's interventions (others stay at 1.0x).
 *  - Mode B ('user_individual'): strictly user's spoken interventions only, one WAV per intervention
 *    (multi-line interventions are NEVER split), speed applied to all generated tracks.
 *  - Mode C ('user_combined'): strictly user's spoken interventions only, combined into one WAV
 *    preserving original order and multi-line unity, speed applied to all phrases.
 *  - Mode D ('reduced_narrative'): uses reduced items + config, preserves markers if enabled,
 *    applies speed only to user items, and builds exact synchronized timeline segments.
 */
export async function buildTracksForMode(params: {
  mode: AudioMode;
  speed: SpeedRate;
  participants: Participant[];
  items: ScriptItem[];
  reducedNarrative: ReducedNarrativeConfig;
  resolveClipWav: ClipResolver;
}): Promise<BuiltTrackData[]> {
  const { mode, speed, participants, items, reducedNarrative, resolveClipWav } =
    params;
  const partMap = getParticipantMap(participants);

  if (mode === 'user_individual') {
    const userItems = items.filter((item) => {
      if (item.type !== 'spoken' || !item.participantId) return false;
      return partMap.get(item.participantId)?.isUser === true;
    });

    const tracks: BuiltTrackData[] = [];
    for (let idx = 0; idx < userItems.length; idx++) {
      const item = userItems[idx];
      const participant = item.participantId
        ? (partMap.get(item.participantId) ?? null)
        : null;
      const rawWav = await resolveClipWav(item, participant);
      const parsed = parseWavBuffer(rawWav);
      const processed =
        speed !== 1
          ? timeStretchWSOLA(parsed.samples, speed, SAMPLE_RATE)
          : parsed.samples;

      const duration = processed.length / SAMPLE_RATE;
      const subPhrases = alignSubPhrasesToPcm(
        processed,
        item.text,
        SAMPLE_RATE,
        0
      );

      const segment: TimelineSegment = {
        id: `seg_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Yo',
        isUser: true,
        text: item.text,
        appliedSpeed: speed,
        startTime: 0,
        endTime: duration,
        subPhrases,
      };

      tracks.push({
        trackKey: `ind_${idx}_${item.id}`,
        title: `Frase ${idx + 1}`,
        itemId: item.id,
        wavBuffer: encodeWavBuffer(processed, SAMPLE_RATE),
        duration,
        segments: [segment],
      });
    }

    return tracks;
  }

  if (mode === 'user_combined') {
    const userItems = items.filter((item) => {
      if (item.type !== 'spoken' || !item.participantId) return false;
      return partMap.get(item.participantId)?.isUser === true;
    });

    const pcmChunks: Int16Array[] = [];
    const segments: TimelineSegment[] = [];
    let currentSamples = 0;
    const pauseSamples = generateSilenceSamples(450, SAMPLE_RATE);

    for (let idx = 0; idx < userItems.length; idx++) {
      const item = userItems[idx];
      const participant = item.participantId
        ? (partMap.get(item.participantId) ?? null)
        : null;
      const rawWav = await resolveClipWav(item, participant);
      const parsed = parseWavBuffer(rawWav);
      const processed =
        speed !== 1
          ? timeStretchWSOLA(parsed.samples, speed, SAMPLE_RATE)
          : parsed.samples;

      const startSec = currentSamples / SAMPLE_RATE;
      const itemDur = processed.length / SAMPLE_RATE;
      const subPhrases = alignSubPhrasesToPcm(
        processed,
        item.text,
        SAMPLE_RATE,
        startSec
      );

      pcmChunks.push(processed);
      currentSamples += processed.length;

      segments.push({
        id: `seg_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Yo',
        isUser: true,
        text: item.text,
        appliedSpeed: speed,
        startTime: startSec,
        endTime: startSec + itemDur,
        subPhrases,
      });

      if (idx < userItems.length - 1) {
        pcmChunks.push(pauseSamples);
        currentSamples += pauseSamples.length;
      }
    }

    const fullSamples = concatPcmSamples(pcmChunks);
    const totalDuration = fullSamples.length / SAMPLE_RATE;

    return [
      {
        trackKey: 'user_combined',
        title: 'Todas mis frases (Audio único)',
        wavBuffer: encodeWavBuffer(fullSamples, SAMPLE_RATE),
        duration: totalDuration,
        segments,
      },
    ];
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

    const pcmChunks: Int16Array[] = [];
    const segments: TimelineSegment[] = [];
    let currentSamples = 0;
    const turnPause = generateSilenceSamples(320, SAMPLE_RATE);
    const sectionPause = generateSilenceSamples(700, SAMPLE_RATE);

    // --- PART 1: Full script at 1.0x ---
    for (let idx = 0; idx < allItems.length; idx++) {
      const item = allItems[idx];
      if (item.type === 'marker') {
        const beep = generateBeepSamples(SAMPLE_RATE);
        const startSec = currentSamples / SAMPLE_RATE;
        const dur = beep.length / SAMPLE_RATE;
        pcmChunks.push(beep);
        currentSamples += beep.length;
        segments.push({
          id: `seg_p1_${item.id}`,
          itemId: item.id,
          type: 'marker',
          participantId: null,
          participantName: null,
          isUser: false,
          text: item.markerLabel ?? item.text,
          appliedSpeed: 1,
          startTime: startSec,
          endTime: startSec + dur,
          subPhrases: [
            {
              index: 0,
              text: item.markerLabel ?? item.text,
              startTime: startSec,
              endTime: startSec + dur,
            },
          ],
        });
        if (idx < allItems.length - 1) {
          pcmChunks.push(turnPause);
          currentSamples += turnPause.length;
        }
        continue;
      }

      const participant = item.participantId
        ? (partMap.get(item.participantId) ?? null)
        : null;
      const rawWav = await resolveClipWav(item, participant);
      const parsed = parseWavBuffer(rawWav);
      const processed = parsed.samples; // 1x normal speed

      const startSec = currentSamples / SAMPLE_RATE;
      const dur = processed.length / SAMPLE_RATE;
      const subPhrases = alignSubPhrasesToPcm(
        processed,
        item.text,
        SAMPLE_RATE,
        startSec
      );

      pcmChunks.push(processed);
      currentSamples += processed.length;
      segments.push({
        id: `seg_p1_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Participante',
        isUser: participant?.isUser === true,
        text: item.text,
        appliedSpeed: 1,
        startTime: startSec,
        endTime: startSec + dur,
        subPhrases,
      });

      if (idx < allItems.length - 1) {
        pcmChunks.push(turnPause);
        currentSamples += turnPause.length;
      }
    }

    // Transition marker beep & pause before Part 2
    pcmChunks.push(sectionPause);
    currentSamples += sectionPause.length;
    const reviewBeep = generateBeepSamples(SAMPLE_RATE);
    const revStartSec = currentSamples / SAMPLE_RATE;
    const revDur = reviewBeep.length / SAMPLE_RATE;
    pcmChunks.push(reviewBeep);
    currentSamples += reviewBeep.length;
    segments.push({
      id: 'seg_rev_marker',
      itemId: 'review_marker_transition',
      type: 'marker',
      participantId: null,
      participantName: null,
      isUser: false,
      text: '[Repaso de tus frases]',
      appliedSpeed: 1,
      startTime: revStartSec,
      endTime: revStartSec + revDur,
      subPhrases: [
        {
          index: 0,
          text: '[Repaso de tus frases]',
          startTime: revStartSec,
          endTime: revStartSec + revDur,
        },
      ],
    });
    pcmChunks.push(sectionPause);
    currentSamples += sectionPause.length;

    // --- PART 2: User items at reduced speed with rehearsal pauses ---
    for (let idx = 0; idx < userItems.length; idx++) {
      const item = userItems[idx];
      const participant = item.participantId
        ? (partMap.get(item.participantId) ?? null)
        : null;
      const rawWav = await resolveClipWav(item, participant);
      const parsed = parseWavBuffer(rawWav);
      const processed =
        speed !== 1
          ? timeStretchWSOLA(parsed.samples, speed, SAMPLE_RATE)
          : parsed.samples;

      const startSec = currentSamples / SAMPLE_RATE;
      const dur = processed.length / SAMPLE_RATE;
      const subPhrases = alignSubPhrasesToPcm(
        processed,
        item.text,
        SAMPLE_RATE,
        startSec
      );

      pcmChunks.push(processed);
      currentSamples += processed.length;
      segments.push({
        id: `seg_p2_${item.id}`,
        itemId: item.id,
        type: 'spoken',
        participantId: participant?.id ?? null,
        participantName: participant?.name ?? 'Yo',
        isUser: true,
        text: item.text,
        appliedSpeed: speed,
        startTime: startSec,
        endTime: startSec + dur,
        subPhrases,
      });

      // Generous rehearsal pause for speaking out loud
      const rehearsalPauseMs = Math.max(1800, Math.round(dur * 1000 * 0.9));
      const rehearsalPause = generateSilenceSamples(rehearsalPauseMs, SAMPLE_RATE);
      pcmChunks.push(rehearsalPause);
      currentSamples += rehearsalPause.length;
    }

    const fullSamples = concatPcmSamples(pcmChunks);
    const totalDuration = fullSamples.length / SAMPLE_RATE;

    return [
      {
        trackKey: 'reduced_narrative',
        title: 'Guion a 1x + Repaso lento de tus frases',
        wavBuffer: encodeWavBuffer(fullSamples, SAMPLE_RATE),
        duration: totalDuration,
        segments,
      },
    ];
  }

  // Mode A ('all')
  const sourceItems = items.filter((item) => item.type !== 'non_script');

  const pcmChunks: Int16Array[] = [];
  const segments: TimelineSegment[] = [];
  let currentSamples = 0;
  const turnPause = generateSilenceSamples(320, SAMPLE_RATE);

  for (let idx = 0; idx < sourceItems.length; idx++) {
    const item = sourceItems[idx];

    if (item.type === 'marker') {
      const beep = generateBeepSamples(SAMPLE_RATE);
      const startSec = currentSamples / SAMPLE_RATE;
      const dur = beep.length / SAMPLE_RATE;

      pcmChunks.push(beep);
      currentSamples += beep.length;

      segments.push({
        id: `seg_${item.id}`,
        itemId: item.id,
        type: 'marker',
        participantId: null,
        participantName: null,
        isUser: false,
        text: item.markerLabel ?? item.text,
        appliedSpeed: 1,
        startTime: startSec,
        endTime: startSec + dur,
        subPhrases: [
          {
            index: 0,
            text: item.markerLabel ?? item.text,
            startTime: startSec,
            endTime: startSec + dur,
          },
        ],
      });

      if (idx < sourceItems.length - 1) {
        pcmChunks.push(turnPause);
        currentSamples += turnPause.length;
      }
      continue;
    }

    const participant = item.participantId
      ? (partMap.get(item.participantId) ?? null)
      : null;
    const isUser = participant?.isUser === true;
    // CRITICAL RULE: In Mode A (and Mode D), speed ONLY affects the user's phrases!
    const effectiveSpeed = isUser ? speed : 1;

    const rawWav = await resolveClipWav(item, participant);
    const parsed = parseWavBuffer(rawWav);
    const processed =
      effectiveSpeed !== 1
        ? timeStretchWSOLA(parsed.samples, effectiveSpeed, SAMPLE_RATE)
        : parsed.samples;

    const startSec = currentSamples / SAMPLE_RATE;
    const dur = processed.length / SAMPLE_RATE;
    const subPhrases = alignSubPhrasesToPcm(
      processed,
      item.text,
      SAMPLE_RATE,
      startSec
    );

    pcmChunks.push(processed);
    currentSamples += processed.length;

    segments.push({
      id: `seg_${item.id}`,
      itemId: item.id,
      type: 'spoken',
      participantId: participant?.id ?? null,
      participantName: participant?.name ?? 'Participante',
      isUser,
      text: item.text,
      appliedSpeed: effectiveSpeed,
      startTime: startSec,
      endTime: startSec + dur,
      subPhrases,
    });

    if (idx < sourceItems.length - 1) {
      pcmChunks.push(turnPause);
      currentSamples += turnPause.length;
    }
  }

  const fullSamples = concatPcmSamples(pcmChunks);
  const totalDuration = fullSamples.length / SAMPLE_RATE;

  return [
    {
      trackKey: 'all_combined',
      title: 'Guion completo (Todas las intervenciones)',
      wavBuffer: encodeWavBuffer(fullSamples, SAMPLE_RATE),
      duration: totalDuration,
      segments,
    },
  ];
}
