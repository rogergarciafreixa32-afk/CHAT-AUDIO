import { fastHash } from '../lib/bytes';
import type { AudioMode, ScriptDocument } from './types';

/**
 * Fingerprint of everything that influences the generated audio for a given mode
 * (texts, who speaks, which voice/style, which participant is "me", reduced narrative).
 * Renaming the script or changing unrelated metadata does NOT change it.
 */
export function computeAudioSignature(
  script: Pick<ScriptDocument, 'participants' | 'items' | 'reducedNarrative'>,
  mode: AudioMode
): string {
  const participants = script.participants.map((p) => [
    p.id,
    p.voice,
    p.styleHint ?? '',
    p.isUser ? 1 : 0,
  ]);

  const userIds = new Set(script.participants.filter((p) => p.isUser).map((p) => p.id));

  const pack = (items: ScriptDocument['items']) =>
    items
      .filter((it) => it.type !== 'non_script')
      .map((it) => [it.id, it.type, it.participantId ?? '', it.text]);

  let payload: unknown;
  if (mode === 'reduced_narrative') {
    payload = {
      p: participants,
      r: pack(script.reducedNarrative.items),
      s: script.reducedNarrative.scope,
      m: script.reducedNarrative.preserveMarkers,
    };
  } else if (mode === 'user_individual' || mode === 'user_combined') {
    payload = {
      p: participants.filter((p) => userIds.has(String(p[0]))),
      i: pack(script.items).filter(
        (it) => it[1] === 'spoken' && userIds.has(String(it[2]))
      ),
    };
  } else {
    payload = { p: participants, i: pack(script.items) };
  }
  return fastHash(JSON.stringify(payload));
}
