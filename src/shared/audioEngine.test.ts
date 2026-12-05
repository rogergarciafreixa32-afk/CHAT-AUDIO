import test from 'node:test';
import assert from 'node:assert/strict';
import {
  alignSubPhrasesToPcm,
  encodeWavBuffer,
  generateBeepSamples,
  parseWavBuffer,
  SAMPLE_RATE,
  timeStretchWSOLA,
} from './audioDsp';
import { buildTracksForMode } from './audioModes';
import { findActiveAtTime } from './timeline';
import type { Participant, ReducedNarrativeConfig, ScriptItem } from './types';

function makeSineWav(freqHz: number, durationSec: number): Uint8Array {
  const count = Math.round(durationSec * SAMPLE_RATE);
  const samples = new Int16Array(count);
  for (let i = 0; i < count; i++) {
    samples[i] = Math.round(
      0.5 * 32767 * Math.sin((2 * Math.PI * freqHz * i) / SAMPLE_RATE)
    );
  }
  return encodeWavBuffer(samples, SAMPLE_RATE);
}

function estimateZeroCrossingFreq(samples: Int16Array, sampleRate: number): number {
  let crossings = 0;
  // Measure middle 50% to avoid edge fade
  const start = Math.floor(samples.length * 0.25);
  const end = Math.floor(samples.length * 0.75);
  for (let i = start + 1; i < end; i++) {
    if (samples[i - 1] < 0 && samples[i] >= 0) {
      crossings++;
    }
  }
  const dur = (end - start) / sampleRate;
  return crossings / dur;
}

test('WSOLA time stretching changes duration accurately while preserving vocal pitch', () => {
  const wav = makeSineWav(220, 1.0);
  const parsed = parseWavBuffer(wav);

  const slowed = timeStretchWSOLA(parsed.samples, 0.75, SAMPLE_RATE);
  const slowedDur = slowed.length / SAMPLE_RATE;
  assert.ok(
    Math.abs(slowedDur - 1.0 / 0.75) < 0.03,
    `Expected ~1.333s, got ${slowedDur}`
  );
  const slowedFreq = estimateZeroCrossingFreq(slowed, SAMPLE_RATE);
  assert.ok(
    Math.abs(slowedFreq - 220) < 15,
    `Expected pitch preserved near 220Hz, got ${slowedFreq}Hz`
  );

  const sped = timeStretchWSOLA(parsed.samples, 1.25, SAMPLE_RATE);
  const spedDur = sped.length / SAMPLE_RATE;
  assert.ok(
    Math.abs(spedDur - 1.0 / 1.25) < 0.03,
    `Expected ~0.8s, got ${spedDur}`
  );
  const spedFreq = estimateZeroCrossingFreq(sped, SAMPLE_RATE);
  assert.ok(
    Math.abs(spedFreq - 220) < 15,
    `Expected pitch preserved near 220Hz, got ${spedFreq}Hz`
  );
});

test('Mode A slows ONLY user interventions while keeping other participants at 1.0x and inserts beeps for markers without TTS calls', async () => {
  const participants: Participant[] = [
    { id: 'p_other', name: 'Host', colorKey: 'emerald', voice: 'Kore', isUser: false },
    { id: 'p_user', name: 'Yo', colorKey: 'indigo', voice: 'Puck', isUser: true },
  ];
  const items: ScriptItem[] = [
    { id: 'i_mark', order: 0, type: 'marker', participantId: null, text: '[Zen 1]', markerLabel: '[Zen 1]' },
    { id: 'i_other', order: 1, type: 'spoken', participantId: 'p_other', text: 'First question from host.' },
    { id: 'i_user', order: 2, type: 'spoken', participantId: 'p_user', text: 'Line one of my answer.\nLine two of my answer.' },
  ];
  const reduced: ReducedNarrativeConfig = {
    scope: 'full_reduced',
    level: 'balanced',
    preserveMarkers: true,
    items,
  };

  const synthesizedTexts: string[] = [];
  const tracks = await buildTracksForMode({
    mode: 'all',
    speed: 0.5,
    participants,
    items,
    reducedNarrative: reduced,
    resolveClipWav: async (item) => {
      synthesizedTexts.push(item.text);
      return makeSineWav(260, 1.0); // Always 1.0s baseline
    },
  });

  // Marker MUST NOT be sent to TTS
  assert.deepEqual(synthesizedTexts, [
    'First question from host.',
    'Line one of my answer.\nLine two of my answer.',
  ]);
  assert.equal(tracks.length, 1);
  const segs = tracks[0].segments;
  assert.equal(segs.length, 3);

  // Segment 0: marker beep
  assert.equal(segs[0].type, 'marker');
  const expectedBeepDur = generateBeepSamples(SAMPLE_RATE).length / SAMPLE_RATE;
  assert.ok(Math.abs(segs[0].endTime - segs[0].startTime - expectedBeepDur) < 0.01);

  // Segment 1: other participant MUST remain at 1.0x (~1.0s)
  assert.equal(segs[1].isUser, false);
  assert.equal(segs[1].appliedSpeed, 1);
  assert.ok(Math.abs(segs[1].endTime - segs[1].startTime - 1.0) < 0.02);

  // Segment 2: user participant MUST be 0.5x (~2.0s)
  assert.equal(segs[2].isUser, true);
  assert.equal(segs[2].appliedSpeed, 0.5);
  assert.ok(Math.abs(segs[2].endTime - segs[2].startTime - 2.0) < 0.05);

  // Timeline lookup matches exact segments
  const matchOther = findActiveAtTime(segs, segs[1].startTime + 0.2);
  assert.equal(matchOther.segment?.itemId, 'i_other');
  const matchUser = findActiveAtTime(segs, segs[2].startTime + 0.5);
  assert.equal(matchUser.segment?.itemId, 'i_user');
});

test('Mode B & Mode C strictly exclude other speakers and markers and never split multi-line interventions', async () => {
  const participants: Participant[] = [
    { id: 'p_other', name: 'Host', colorKey: 'emerald', voice: 'Kore', isUser: false },
    { id: 'p_user', name: 'Yo', colorKey: 'indigo', voice: 'Puck', isUser: true },
  ];
  const items: ScriptItem[] = [
    { id: 'i_m1', order: 0, type: 'marker', participantId: null, text: '[Scene 1]', markerLabel: '[Scene 1]' },
    { id: 'i_o1', order: 1, type: 'spoken', participantId: 'p_other', text: 'Host speaks first.' },
    { id: 'i_u1', order: 2, type: 'spoken', participantId: 'p_user', text: 'User line A\nUser line B' },
    { id: 'i_o2', order: 3, type: 'spoken', participantId: 'p_other', text: 'Host speaks again.' },
    { id: 'i_u2', order: 4, type: 'spoken', participantId: 'p_user', text: 'User second turn.' },
  ];
  const reduced: ReducedNarrativeConfig = {
    scope: 'user_only',
    level: 'balanced',
    preserveMarkers: false,
    items: [],
  };

  // Mode B: individual files per user intervention (2 items, NOT 3!)
  const indTracks = await buildTracksForMode({
    mode: 'user_individual',
    speed: 0.75,
    participants,
    items,
    reducedNarrative: reduced,
    resolveClipWav: async () => makeSineWav(300, 0.9),
  });
  assert.equal(indTracks.length, 2);
  assert.equal(indTracks[0].itemId, 'i_u1');
  assert.equal(indTracks[0].segments[0].text, 'User line A\nUser line B');
  assert.equal(indTracks[1].itemId, 'i_u2');

  // Mode C: single combined audio of only user interventions
  const combinedTracks = await buildTracksForMode({
    mode: 'user_combined',
    speed: 0.75,
    participants,
    items,
    reducedNarrative: reduced,
    resolveClipWav: async () => makeSineWav(300, 0.9),
  });
  assert.equal(combinedTracks.length, 1);
  assert.equal(combinedTracks[0].segments.length, 2);
  assert.ok(combinedTracks[0].segments.every((s) => s.isUser));
});

test('alignSubPhrasesToPcm snaps boundary to real silence valley in audio', () => {
  // Build a 1.0s clip: 0.35s tone, 0.25s silence (center ~0.475s), 0.40s tone
  const n = SAMPLE_RATE;
  const samples = new Int16Array(n);
  for (let i = 0; i < Math.round(0.35 * n); i++) {
    samples[i] = Math.round(12000 * Math.sin((2 * Math.PI * 240 * i) / SAMPLE_RATE));
  }
  for (let i = Math.round(0.60 * n); i < n; i++) {
    samples[i] = Math.round(12000 * Math.sin((2 * Math.PI * 240 * i) / SAMPLE_RATE));
  }

  const subs = alignSubPhrasesToPcm(
    samples,
    'First short clause. Second longer clause follows.',
    SAMPLE_RATE,
    0
  );
  assert.equal(subs.length, 2);
  // Boundary between sub[0] and sub[1] should fall inside the real silence gap [0.34, 0.61]
  assert.ok(
    subs[0].endTime >= 0.33 && subs[0].endTime <= 0.62,
    `Expected boundary in silence gap [0.34, 0.61], got ${subs[0].endTime}`
  );
  assert.equal(subs[0].endTime, subs[1].startTime);
});
