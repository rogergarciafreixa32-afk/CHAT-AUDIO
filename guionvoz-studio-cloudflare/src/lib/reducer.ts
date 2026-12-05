import type {
  ReducedLevel,
  ReducedScope,
  ScriptItem,
} from '../shared/types';

/**
 * Deterministic extractive narrative reducer (never invents words outside the script).
 * Preserves speaker attribution, original order, and optional bracketed markers.
 */
export function buildDeterministicReducedItems(
  items: ScriptItem[],
  userParticipantIds: Set<string>,
  scope: ReducedScope,
  level: ReducedLevel,
  preserveMarkers: boolean
): ScriptItem[] {
  const keepFraction = level === 'light' ? 0.72 : level === 'balanced' ? 0.5 : 0.32;
  const result: ScriptItem[] = [];
  let order = 0;

  for (const item of items) {
    if (item.type === 'non_script') {
      continue;
    }

    if (item.type === 'marker') {
      if (preserveMarkers) {
        result.push({ ...item, order: order++ });
      }
      continue;
    }

    const isUser = item.participantId !== null && userParticipantIds.has(item.participantId);
    if (scope === 'user_only' && !isUser) {
      continue;
    }

    let finalText = item.text;
    const shouldReduce =
      scope === 'full_reduced' ||
      (scope === 'user_only' && isUser) ||
      (scope === 'user_full_others_reduced' && !isUser);

    if (shouldReduce) {
      const sentences = item.text
        .split(/(?<=[.!?…])\s+|\n+/)
        .map((s) => s.trim())
        .filter(Boolean);

      if (sentences.length > 1) {
        const keepCount = Math.max(1, Math.round(sentences.length * keepFraction));
        finalText = sentences.slice(0, keepCount).join(' ');
      } else {
        const words = item.text.trim().split(/\s+/);
        if (words.length > 10) {
          const keepWords = Math.max(6, Math.round(words.length * keepFraction));
          finalText = words.slice(0, keepWords).join(' ').replace(/[,;:]$/, '') + '.';
        }
      }
    }

    result.push({
      ...item,
      order: order++,
      text: finalText,
    });
  }

  return result;
}
