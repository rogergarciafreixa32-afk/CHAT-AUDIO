import type { SubPhraseTiming } from './types';

export const SAMPLE_RATE = 24000;

export interface ParsedWav {
  sampleRate: number;
  numChannels: number;
  bitsPerSample: number;
  samples: Int16Array;
}

/**
 * Parses a RIFF/WAV buffer into mono 16-bit PCM samples, scanning chunks safely
 * so WAV files with extra metadata chunks before `data` decode accurately.
 */
export function parseWavBuffer(buffer: Uint8Array): ParsedWav {
  if (buffer.length < 44) {
    throw new Error('Archivo WAV inválido o truncado.');
  }

  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const riff = String.fromCharCode(
    buffer[0],
    buffer[1],
    buffer[2],
    buffer[3]
  );
  const wave = String.fromCharCode(
    buffer[8],
    buffer[9],
    buffer[10],
    buffer[11]
  );
  if (riff !== 'RIFF' || wave !== 'WAVE') {
    throw new Error('Encabezado RIFF/WAVE no válido.');
  }

  let sampleRate = SAMPLE_RATE;
  let numChannels = 1;
  let bitsPerSample = 16;
  let dataOffset = -1;
  let dataSize = 0;

  let offset = 12;
  while (offset + 8 <= buffer.length) {
    const chunkId = String.fromCharCode(
      buffer[offset],
      buffer[offset + 1],
      buffer[offset + 2],
      buffer[offset + 3]
    );
    const chunkSize = view.getUint32(offset + 4, true);
    const chunkBodyStart = offset + 8;

    if (chunkId === 'fmt ') {
      numChannels = view.getUint16(chunkBodyStart + 2, true);
      sampleRate = view.getUint32(chunkBodyStart + 4, true);
      bitsPerSample = view.getUint16(chunkBodyStart + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = chunkBodyStart;
      dataSize = Math.min(chunkSize, buffer.length - chunkBodyStart);
      break;
    }

    // Chunks are padded to even byte boundaries
    offset = chunkBodyStart + chunkSize + (chunkSize % 2);
  }

  if (dataOffset < 0 || dataSize <= 0) {
    throw new Error('No se encontró el bloque de datos PCM en el WAV.');
  }

  const bytesPerSample = Math.max(1, bitsPerSample / 8);
  const frameCount = Math.floor(dataSize / (bytesPerSample * numChannels));
  const monoSamples = new Int16Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch++) {
      const samplePos = dataOffset + (i * numChannels + ch) * bytesPerSample;
      if (bitsPerSample === 16) {
        sum += view.getInt16(samplePos, true);
      } else if (bitsPerSample === 8) {
        sum += (buffer[samplePos] - 128) * 256;
      } else {
        sum += view.getInt16(samplePos, true);
      }
    }
    monoSamples[i] = Math.round(sum / numChannels);
  }

  // Resample linearly to 24kHz if upstream ever returns another rate
  if (sampleRate !== SAMPLE_RATE) {
    const resampled = resampleLinear(monoSamples, sampleRate, SAMPLE_RATE);
    return {
      sampleRate: SAMPLE_RATE,
      numChannels: 1,
      bitsPerSample: 16,
      samples: resampled,
    };
  }

  return {
    sampleRate,
    numChannels: 1,
    bitsPerSample: 16,
    samples: monoSamples,
  };
}

function resampleLinear(
  input: Int16Array,
  fromRate: number,
  toRate: number
): Int16Array {
  if (fromRate === toRate || input.length === 0) return input;
  const outLength = Math.max(1, Math.round((input.length * toRate) / fromRate));
  const out = new Int16Array(outLength);
  const ratio = (input.length - 1) / Math.max(1, outLength - 1);
  for (let i = 0; i < outLength; i++) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx];
    const s1 = input[Math.min(input.length - 1, idx + 1)];
    out[i] = Math.round(s0 + (s1 - s0) * frac);
  }
  return out;
}

/**
 * Encodes mono 16-bit PCM samples into a complete RIFF/WAV byte buffer.
 */
export function encodeWavBuffer(
  samples: Int16Array,
  sampleRate = SAMPLE_RATE
): Uint8Array {
  const dataByteLength = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeAscii = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeAscii(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeAscii(8, 'WAVE');
  writeAscii(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // ByteRate
  view.setUint16(32, 2, true); // BlockAlign
  view.setUint16(34, 16, true); // BitsPerSample
  writeAscii(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let byteOffset = 44;
  for (let i = 0; i < samples.length; i++) {
    view.setInt16(byteOffset, samples[i], true);
    byteOffset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Generates clean silence samples for natural inter-turn pauses.
 */
export function generateSilenceSamples(
  durationMs: number,
  sampleRate = SAMPLE_RATE
): Int16Array {
  const count = Math.max(0, Math.round((durationMs / 1000) * sampleRate));
  return new Int16Array(count);
}

/**
 * Synthesizes a short, clean, non-jarring two-tone marker beep/chime
 * for bracketed markers ([Zen 1], [Scene 1], [Transition]).
 * Total duration ~400ms (80ms pre-silence + 220ms dual-tone chime + 100ms post-silence).
 */
export function generateBeepSamples(sampleRate = SAMPLE_RATE): Int16Array {
  const leadSilence = Math.round(0.08 * sampleRate);
  const tone1Len = Math.round(0.095 * sampleRate);
  const tone2Len = Math.round(0.125 * sampleRate);
  const tailSilence = Math.round(0.1 * sampleRate);
  const total = leadSilence + tone1Len + tone2Len + tailSilence;
  const out = new Int16Array(total);

  const fadeSamples = Math.round(0.015 * sampleRate);
  const amplitude = 0.28 * 32767;

  const renderTone = (
    startIdx: number,
    len: number,
    freqHz: number
  ) => {
    for (let i = 0; i < len; i++) {
      let env = 1;
      if (i < fadeSamples) {
        env = 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
      } else if (i > len - fadeSamples) {
        const rem = len - i;
        env = 0.5 * (1 - Math.cos((Math.PI * rem) / fadeSamples));
      }
      const t = i / sampleRate;
      const sample =
        Math.sin(2 * Math.PI * freqHz * t) * 0.85 +
        Math.sin(2 * Math.PI * freqHz * 2 * t) * 0.15;
      out[startIdx + i] = Math.round(sample * env * amplitude);
    }
  };

  renderTone(leadSilence, tone1Len, 784); // G5
  renderTone(leadSilence + tone1Len, tone2Len, 1046.5); // C6

  return out;
}

/**
 * Concatenates multiple Int16Array PCM buffers into one continuous array.
 */
export function concatPcmSamples(chunks: Int16Array[]): Int16Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Int16Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/**
 * Pitch-preserving Waveform Similarity Overlap-Add (WSOLA) time stretching.
 * Preserves the speaker's natural vocal pitch across 0.50x..1.25x without
 * resampling distortion or robotic artifacts.
 */
export function timeStretchWSOLA(
  input: Int16Array,
  speed: number,
  sampleRate = SAMPLE_RATE
): Int16Array {
  if (Math.abs(speed - 1) < 0.001 || input.length < 1024) {
    return input.slice();
  }

  const clampedSpeed = Math.max(0.4, Math.min(1.5, speed));
  const winLen = Math.round(0.04 * sampleRate); // 40ms Hann window (960 samples @ 24kHz)
  const synHop = Math.floor(winLen / 2); // 20ms hop (50% overlap)
  const anaHop = Math.max(1, Math.round(synHop * clampedSpeed));
  const searchRadius = Math.round(0.01 * sampleRate); // ±10ms phase alignment search

  const expectedOutLen = Math.max(
    winLen,
    Math.round(input.length / clampedSpeed)
  );
  const accum = new Float64Array(expectedOutLen + winLen);
  const weightSum = new Float64Array(expectedOutLen + winLen);

  // Precompute Hann window
  const hann = new Float64Array(winLen);
  for (let i = 0; i < winLen; i++) {
    hann[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / winLen));
  }

  const maxInputStart = Math.max(0, input.length - winLen);
  let prevPickedStart = 0;
  let outPos = 0;
  let frameIndex = 0;

  while (outPos < expectedOutLen) {
    const nominalPos = Math.min(maxInputStart, Math.round(frameIndex * anaHop));
    let bestPos = nominalPos;

    if (frameIndex > 0) {
      // Natural continuation reference from previous selected grain
      const naturalRef = Math.min(
        maxInputStart,
        prevPickedStart + synHop
      );
      const minSearch = Math.max(0, nominalPos - searchRadius);
      const maxSearch = Math.min(maxInputStart, nominalPos + searchRadius);

      let bestScore = -Infinity;
      // Step by 2 samples for speed while keeping sub-0.1ms accuracy
      for (let cand = minSearch; cand <= maxSearch; cand += 2) {
        let corr = 0;
        let normA = 0;
        let normB = 0;
        // Correlate overlap half (synHop)
        for (let j = 0; j < synHop; j += 2) {
          const a = input[naturalRef + j];
          const b = input[cand + j];
          corr += a * b;
          normA += a * a;
          normB += b * b;
        }
        const denom = Math.sqrt(normA * normB) + 1e-6;
        const score = corr / denom;
        if (score > bestScore) {
          bestScore = score;
          bestPos = cand;
        }
      }
    }

    for (let i = 0; i < winLen; i++) {
      const targetIdx = outPos + i;
      if (targetIdx >= accum.length) break;
      const w = hann[i];
      accum[targetIdx] += input[bestPos + i] * w;
      weightSum[targetIdx] += w;
    }

    prevPickedStart = bestPos;
    outPos += synHop;
    frameIndex++;
    if (nominalPos >= maxInputStart && outPos >= expectedOutLen) break;
  }

  const result = new Int16Array(expectedOutLen);
  for (let i = 0; i < expectedOutLen; i++) {
    const w = weightSum[i];
    const val = w > 1e-4 ? accum[i] / w : 0;
    result[i] = Math.max(-32768, Math.min(32767, Math.round(val)));
  }

  return result;
}

/**
 * Splits an intervention text into displayable sentences/phrases while preserving
 * exact text and line structure (never dropping or inventing characters).
 */
export function splitSentencesForDisplay(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];

  // Split at sentence-ending punctuation followed by whitespace/newline, or explicit newline boundaries
  const parts: string[] = [];
  let buffer = '';

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    const next = trimmed[i + 1];
    buffer += ch;

    const isSentenceEnd =
      (ch === '.' || ch === '!' || ch === '?' || ch === '…') &&
      (next === ' ' || next === '\n' || next === '\t' || next === undefined);
    const isLineBreak = ch === '\n';

    if ((isSentenceEnd || isLineBreak) && buffer.trim().length > 0) {
      parts.push(buffer.trim());
      buffer = '';
    }
  }

  if (buffer.trim().length > 0) {
    parts.push(buffer.trim());
  }

  return parts.length > 0 ? parts : [trimmed];
}

/**
 * Acoustic forced-alignment of sub-phrases onto the actual synthesized PCM waveform.
 * Locates real acoustic silence valleys (RMS energy minima) in the audio buffer so
 * text highlights transition at true spoken pauses rather than character-count timers.
 */
export function alignSubPhrasesToPcm(
  samples: Int16Array,
  text: string,
  sampleRate = SAMPLE_RATE,
  offsetSeconds = 0
): SubPhraseTiming[] {
  const phrases = splitSentencesForDisplay(text);
  const totalDuration = samples.length / sampleRate;

  if (phrases.length <= 1 || samples.length === 0) {
    return [
      {
        index: 0,
        text: text.trim(),
        startTime: offsetSeconds,
        endTime: offsetSeconds + totalDuration,
      },
    ];
  }

  // Compute short-time RMS energy at 10ms hop (20ms window)
  const winSamples = Math.round(0.02 * sampleRate);
  const hopSamples = Math.round(0.01 * sampleRate);
  const frameCount = Math.max(
    1,
    Math.floor((samples.length - winSamples) / hopSamples) + 1
  );
  const rms = new Float64Array(frameCount);

  let maxRms = 0;
  for (let f = 0; f < frameCount; f++) {
    const start = f * hopSamples;
    let sqSum = 0;
    for (let i = 0; i < winSamples; i++) {
      const s = samples[start + i] ?? 0;
      sqSum += s * s;
    }
    const val = Math.sqrt(sqSum / winSamples);
    rms[f] = val;
    if (val > maxRms) maxRms = val;
  }

  // Find active speech boundaries (trim leading/trailing silence)
  const silenceThreshold = Math.max(80, maxRms * 0.06);
  let firstSpeechFrame = 0;
  while (
    firstSpeechFrame < frameCount - 1 &&
    rms[firstSpeechFrame] < silenceThreshold
  ) {
    firstSpeechFrame++;
  }
  let lastSpeechFrame = frameCount - 1;
  while (
    lastSpeechFrame > firstSpeechFrame &&
    rms[lastSpeechFrame] < silenceThreshold
  ) {
    lastSpeechFrame--;
  }

  const speechStartSec = (firstSpeechFrame * hopSamples) / sampleRate;
  const speechEndSec = Math.min(
    totalDuration,
    ((lastSpeechFrame + 1) * hopSamples) / sampleRate
  );
  const activeSpan = Math.max(0.1, speechEndSec - speechStartSec);

  // Use weighted character lengths only as a prior center to search for real acoustic pause valleys
  const totalChars = phrases.reduce((sum, p) => sum + Math.max(1, p.length), 0);
  const boundarySeconds: number[] = [0];
  let cumChars = 0;
  let prevBoundaryFrame = firstSpeechFrame;

  for (let p = 0; p < phrases.length - 1; p++) {
    cumChars += Math.max(1, phrases[p].length);
    const priorRatio = cumChars / totalChars;
    const priorSec = speechStartSec + priorRatio * activeSpan;
    const priorFrame = Math.round((priorSec * sampleRate) / hopSamples);

    // Search ±22% of active span around prior for the true acoustic pause valley (lowest RMS energy)
    const searchFrames = Math.max(
      4,
      Math.round((activeSpan * 0.22 * sampleRate) / hopSamples)
    );
    const minFrame = Math.max(prevBoundaryFrame + 2, priorFrame - searchFrames);
    const maxFrame = Math.min(lastSpeechFrame - 2, priorFrame + searchFrames);

    let bestFrame = Math.min(Math.max(priorFrame, minFrame), maxFrame);
    let minEnergy = Infinity;

    for (let f = minFrame; f <= maxFrame; f++) {
      // Smooth local 3-frame energy to pick the center of a pause valley
      const e =
        ((rms[f - 1] ?? rms[f]) + rms[f] + (rms[f + 1] ?? rms[f])) / 3;
      if (e < minEnergy) {
        minEnergy = e;
        bestFrame = f;
      }
    }

    prevBoundaryFrame = bestFrame;
    const sec = Math.min(totalDuration, (bestFrame * hopSamples) / sampleRate);
    boundarySeconds.push(sec);
  }

  boundarySeconds.push(totalDuration);

  return phrases.map((phrase, idx) => ({
    index: idx,
    text: phrase,
    startTime: offsetSeconds + boundarySeconds[idx],
    endTime: offsetSeconds + boundarySeconds[idx + 1],
  }));
}
