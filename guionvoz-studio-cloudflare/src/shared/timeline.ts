import type { SubPhraseTiming, TimelineSegment } from './types';

export interface ActiveTimelineMatch {
  segmentIndex: number;
  segment: TimelineSegment | null;
  subPhraseIndex: number;
  subPhrase: SubPhraseTiming | null;
}

/**
 * Resolves the exact active segment and sub-phrase for a given HTML5 audio `currentTime`.
 * Uses binary search for O(log N) deterministic lookup with zero timer drift.
 */
export function findActiveAtTime(
  segments: TimelineSegment[],
  currentTime: number
): ActiveTimelineMatch {
  if (segments.length === 0) {
    return {
      segmentIndex: -1,
      segment: null,
      subPhraseIndex: -1,
      subPhrase: null,
    };
  }

  const t = Math.max(0, currentTime);

  // If past end of last segment, clamp cleanly to last segment if near end
  const last = segments[segments.length - 1];
  if (t >= last.endTime) {
    const lastSubIdx = last.subPhrases.length - 1;
    return {
      segmentIndex: segments.length - 1,
      segment: last,
      subPhraseIndex: lastSubIdx,
      subPhrase: lastSubIdx >= 0 ? last.subPhrases[lastSubIdx] : null,
    };
  }

  let lo = 0;
  let hi = segments.length - 1;
  let foundIdx = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const seg = segments[mid];
    if (t < seg.startTime) {
      hi = mid - 1;
    } else if (t >= seg.endTime) {
      lo = mid + 1;
    } else {
      foundIdx = mid;
      break;
    }
    foundIdx = Math.min(segments.length - 1, Math.max(0, lo));
  }

  const seg = segments[foundIdx];
  let subIdx = -1;
  if (seg.subPhrases.length > 0) {
    subIdx = 0;
    for (let i = 0; i < seg.subPhrases.length; i++) {
      const sub = seg.subPhrases[i];
      if (t >= sub.startTime && t < sub.endTime) {
        subIdx = i;
        break;
      }
      if (t >= sub.endTime) {
        subIdx = i;
      }
    }
  }

  return {
    segmentIndex: foundIdx,
    segment: seg,
    subPhraseIndex: subIdx,
    subPhrase: subIdx >= 0 ? seg.subPhrases[subIdx] : null,
  };
}

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.floor(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}
