import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBrowserTracksForMode } from './browserSpeech';
import type { Participant, ReducedNarrativeConfig, ScriptItem } from './types';

const participants: Participant[] = [
  { id: 'p_other', name: 'Entrevistador', colorKey: 'emerald', voice: 'Kore', isUser: false },
  { id: 'p_user', name: 'Carlos', colorKey: 'indigo', voice: 'Puck', isUser: true },
];

const items: ScriptItem[] = [
  { id: 'i_ns', order: 0, type: 'non_script', participantId: null, text: 'Instrucciones' },
  { id: 'i_m1', order: 1, type: 'marker', participantId: null, text: '[Bloque 1]', markerLabel: '[Bloque 1]' },
  { id: 'i_o1', order: 2, type: 'spoken', participantId: 'p_other', text: 'Tell me about your recent project.' },
  { id: 'i_u1', order: 3, type: 'spoken', participantId: 'p_user', text: 'First sentence of my answer.\nSecond sentence here.' },
  { id: 'i_u2', order: 4, type: 'spoken', participantId: 'p_user', text: 'Final takeaway sentence.' },
];

const reduced: ReducedNarrativeConfig = {
  scope: 'user_full_others_reduced',
  level: 'balanced',
  preserveMarkers: true,
  items: [
    { id: 'i_m1', order: 0, type: 'marker', participantId: null, text: '[Bloque 1]', markerLabel: '[Bloque 1]' },
    { id: 'i_o1', order: 1, type: 'spoken', participantId: 'p_other', text: 'Tell me about your project.' },
    { id: 'i_u1', order: 2, type: 'spoken', participantId: 'p_user', text: 'First sentence of my answer.\nSecond sentence here.' },
  ],
};

test('Browser mode A applies speed strictly to user segments and preserves markers and non-script filtering', () => {
  const res = buildBrowserTracksForMode({
    scriptId: 's1',
    mode: 'all',
    speed: 0.75,
    participants,
    items,
    reducedNarrative: reduced,
  });

  assert.equal(res.engineUsed, 'browser');
  assert.equal(res.tracks.length, 1);
  const segs = res.tracks[0].segments;
  assert.equal(segs.length, 4); // non_script skipped
  assert.equal(segs[0].type, 'marker');
  assert.equal(segs[1].isUser, false);
  assert.equal(segs[1].appliedSpeed, 1);
  assert.equal(segs[2].isUser, true);
  assert.equal(segs[2].appliedSpeed, 0.75);
  assert.equal(segs[2].subPhrases.length, 2);
  assert.equal(segs[3].isUser, true);
  assert.equal(segs[3].appliedSpeed, 0.75);
});

test('Browser mode B creates one track per user intervention without splitting multi-line turns', () => {
  const res = buildBrowserTracksForMode({
    scriptId: 's1',
    mode: 'user_individual',
    speed: 0.5,
    participants,
    items,
    reducedNarrative: reduced,
  });

  assert.equal(res.tracks.length, 2);
  assert.equal(res.tracks[0].itemId, 'i_u1');
  assert.equal(res.tracks[0].segments[0].appliedSpeed, 0.5);
  assert.equal(res.tracks[1].itemId, 'i_u2');
});

test('Browser mode C combines only user turns in order', () => {
  const res = buildBrowserTracksForMode({
    scriptId: 's1',
    mode: 'user_combined',
    speed: 1.25,
    participants,
    items,
    reducedNarrative: reduced,
  });

  assert.equal(res.tracks.length, 1);
  assert.equal(res.tracks[0].segments.length, 2);
  assert.ok(res.tracks[0].segments.every((s) => s.isUser && s.appliedSpeed === 1.25));
});
