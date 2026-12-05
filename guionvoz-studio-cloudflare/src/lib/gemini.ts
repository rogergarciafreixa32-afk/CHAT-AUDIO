/**
 * Gemini client that runs 100% in the browser (no backend needed → deployable as a
 * static site on Cloudflare Pages).
 *
 *  - Uses the Google AI API keys the user stores in the web UI (see settings.ts).
 *  - Automatic KEY ROTATION: if a key hits its quota (429) or is invalid, the next
 *    saved key is tried transparently and becomes the active one.
 *  - Raw per-phrase WAV clips are cached in IndexedDB, scoped to the script that owns
 *    them, so changing speed/mode never spends quota twice.
 */
import { GoogleGenAI, Modality, ThinkingLevel, Type } from '@google/genai';
import { encodeWavBuffer, SAMPLE_RATE } from '../shared/audioDsp';
import { guessUserParticipantId } from '../shared/scriptParser';
import type {
  AnalyzedScriptCandidate,
  BracketMode,
  Participant,
  ParticipantColorKey,
  ReducedLevel,
  ReducedScope,
  ScriptItem,
  ScriptSourceFormat,
  ServerAudioEngine,
  VoiceName,
} from '../shared/types';
import {
  base64ToBytes,
  concatBytes,
  isRiffWave,
  pcm16leToInt16,
  randomId,
  sha256Hex,
} from './bytes';
import { dbGetClip, dbPutClip } from './db';
import {
  getKeysInTryOrder,
  setActiveApiKey,
  updateApiKeyStatus,
} from './settings';

export class GeminiApiError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 502, code = 'GEMINI_ERROR') {
    super(message);
    this.name = 'GeminiApiError';
    this.status = status;
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Key rotation
// ---------------------------------------------------------------------------

/** How long a rate-limited key is skipped in favour of the others. */
const QUOTA_COOLDOWN_MS = 10 * 60 * 1000;

const clientCache = new Map<string, GoogleGenAI>();

function getClientForKey(apiKey: string, apiVersion?: 'v1beta'): GoogleGenAI {
  const cacheKey = `${apiVersion ?? 'default'}::${apiKey}`;
  let client = clientCache.get(cacheKey);
  if (!client) {
    client = new GoogleGenAI({ apiKey, ...(apiVersion ? { apiVersion } : {}) });
    clientCache.set(cacheKey, client);
  }
  return client;
}

function rawMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Turns any SDK / network error into a GeminiApiError with a stable `code`. */
export function classifyGeminiError(err: unknown): GeminiApiError {
  if (err instanceof GeminiApiError) return err;
  const msg = rawMessage(err);
  const status = (err as { status?: number } | null)?.status;
  if (
    msg.includes('API_KEY_INVALID') ||
    msg.includes('API key not valid') ||
    msg.includes('PERMISSION_DENIED') ||
    msg.includes('UNAUTHENTICATED') ||
    status === 401 ||
    status === 403
  ) {
    return new GeminiApiError(
      'La clave de API de Google AI no es válida o carece de permisos. Revisa tus claves en «Claves de API».',
      403,
      'API_KEY_INVALID'
    );
  }
  if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429') || status === 429) {
    return new GeminiApiError(
      'Límite de cuota alcanzado en Gemini (429).',
      429,
      'QUOTA_EXHAUSTED'
    );
  }
  return new GeminiApiError(msg, 502, 'GEMINI_ERROR');
}

/**
 * Runs `task` with the first usable API key; on quota / invalid-key errors it moves on
 * to the next saved key (and makes the working one the active key). Any other error is
 * rethrown untouched so callers can map it with their own context.
 */
export async function withGeminiKey<T>(
  task: (ai: GoogleGenAI) => Promise<T>,
  options: { apiVersion?: 'v1beta' } = {}
): Promise<T> {
  const keys = getKeysInTryOrder();
  if (keys.length === 0) {
    throw new GeminiApiError(
      'Todavía no hay ninguna clave de API de Google AI. Añádela en «Claves de API» (barra superior).',
      400,
      'API_KEY_MISSING'
    );
  }

  let lastRotatable: GeminiApiError | null = null;
  let quotaCount = 0;
  let invalidCount = 0;

  for (let i = 0; i < keys.length; i++) {
    const entry = keys[i];
    try {
      const result = await task(getClientForKey(entry.key, options.apiVersion));
      updateApiKeyStatus(entry.id, { status: 'ok', cooldownUntil: undefined });
      if (i > 0) setActiveApiKey(entry.id);
      return result;
    } catch (err) {
      const classified = classifyGeminiError(err);
      if (classified.code === 'QUOTA_EXHAUSTED') {
        quotaCount++;
        updateApiKeyStatus(entry.id, {
          status: 'quota',
          cooldownUntil: Date.now() + QUOTA_COOLDOWN_MS,
        });
        lastRotatable = classified;
        continue;
      }
      if (classified.code === 'API_KEY_INVALID') {
        invalidCount++;
        updateApiKeyStatus(entry.id, { status: 'invalid' });
        lastRotatable = classified;
        continue;
      }
      throw err;
    }
  }

  if (quotaCount > 0) {
    throw new GeminiApiError(
      keys.length > 1
        ? `Todas tus claves de Gemini (${keys.length}) han alcanzado su límite de cuota. Añade otra clave en «Claves de API», espera unos minutos o usa el audio del navegador.`
        : 'Tu clave de Gemini ha alcanzado su límite de cuota. Añade otra clave en «Claves de API», espera unos minutos o usa el audio del navegador.',
      429,
      'QUOTA_EXHAUSTED'
    );
  }
  if (invalidCount === keys.length) {
    throw new GeminiApiError(
      keys.length > 1
        ? 'Ninguna de tus claves de API es válida. Revísalas en «Claves de API».'
        : 'Tu clave de API no es válida. Revísala en «Claves de API».',
      403,
      'API_KEY_INVALID'
    );
  }
  throw lastRotatable ?? new GeminiApiError('No se pudo usar ninguna clave de API.', 502);
}

/**
 * Drop-in replacement for the old server-side `getAiClient()`: every call goes through
 * key rotation. (Only `models.generateContent` is needed by the text features.)
 */
function getAiClient() {
  return {
    models: {
      generateContent: (params: Parameters<GoogleGenAI['models']['generateContent']>[0]) =>
        withGeminiKey((ai) => ai.models.generateContent(params)),
    },
  };
}

/** Validates a key without spending generation quota. */
export async function testGeminiKey(
  apiKey: string
): Promise<{ ok: boolean; message: string }> {
  try {
    const res = await fetch(
      'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1',
      { headers: { 'x-goog-api-key': apiKey.trim() } }
    );
    if (res.ok) return { ok: true, message: 'Clave válida.' };
    if (res.status === 429) {
      return { ok: true, message: 'Clave válida, pero ahora mismo está limitada por cuota.' };
    }
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      return { ok: false, message: 'Google rechazó esta clave (no válida o sin permisos).' };
    }
    return { ok: false, message: `Respuesta inesperada de Google (${res.status}).` };
  } catch {
    return {
      ok: false,
      message: 'No se pudo contactar con Google. Revisa tu conexión.',
    };
  }
}

// ---------------------------------------------------------------------------
// Speech helpers
// ---------------------------------------------------------------------------

function normalizeTextForSpeech(text: string): string {
  // Strip square brackets so bracketed script text is spoken naturally without
  // literal bracket announcements, and collapse internal line wraps into fluent speech.
  return text
    .replace(/[\[\]]/g, '')
    .replace(/\s*\n+\s*/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

async function withRetry<T>(
  fn: () => Promise<T>,
  maxAttempts = 3,
  retryQuota = true
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err: unknown) {
      lastErr = err;
      const msg = rawMessage(err);
      const isQuota = msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED');
      const isTransient =
        msg.includes('503') ||
        msg.includes('UNAVAILABLE') ||
        msg.includes('DEADLINE_EXCEEDED') ||
        msg.includes('ECONNRESET') ||
        (isQuota && retryQuota);
      if (!isTransient || attempt === maxAttempts) {
        break;
      }
      const delayMs = isQuota ? 2500 * attempt : 500 * attempt;
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
  throw lastErr;
}

/** With several keys we rotate immediately on 429 instead of waiting. */
function shouldRetryQuota(): boolean {
  return getKeysInTryOrder().length <= 1;
}

function ensureWav(bytes: Uint8Array): Uint8Array {
  if (isRiffWave(bytes)) return bytes;
  // Raw 16-bit little-endian PCM @24 kHz → wrap in a RIFF/WAV container
  return encodeWavBuffer(pcm16leToInt16(bytes), SAMPLE_RATE);
}

interface SpeechParams {
  text: string;
  voice: VoiceName;
  styleHint?: string;
  /** Script that owns the cached clip (audio is stored per script). */
  scriptId: string;
}

const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const LIVE_MODEL = 'gemini-4-live';

async function clipCacheHash(
  model: string,
  cleanText: string,
  params: SpeechParams
): Promise<string> {
  return sha256Hex(
    JSON.stringify({
      model,
      text: cleanText,
      voice: params.voice,
      style: params.styleHint ?? '',
    })
  );
}

async function blobToBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Synthesizes a single spoken intervention via Gemini TTS (`v1beta`), returning a
 * complete 24kHz mono 16-bit RIFF/WAV. Cached (per script) by content+voice hash.
 */
export async function synthesizeSpeechSegment(params: SpeechParams): Promise<Uint8Array> {
  const cleanText = normalizeTextForSpeech(params.text);
  if (!cleanText) {
    throw new GeminiApiError('El texto de la intervención está vacío.', 400, 'EMPTY_TEXT');
  }

  const hash = await clipCacheHash(TTS_MODEL, cleanText, params);
  const cached = await dbGetClip(params.scriptId, hash).catch(() => null);
  if (cached && cached.size > 44) return blobToBytes(cached);

  try {
    const wav = await withGeminiKey(
      (ai) =>
        withRetry(
          async () => {
            const response = await ai.models.generateContent({
              model: TTS_MODEL,
              contents: [
                {
                  role: 'user',
                  parts: [
                    {
                      text: cleanText,
                      speechMetadata: {
                        style:
                          params.styleHint?.trim() ||
                          'Natural, clear, well-paced speaking delivery',
                      },
                    },
                  ],
                },
              ],
              config: {
                responseModalities: ['AUDIO'],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: {
                      voiceName: params.voice,
                    },
                  },
                },
              },
            });

            const base64Audio =
              response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
            if (!base64Audio) {
              throw new GeminiApiError(
                'El servicio TTS de Gemini no devolvió datos de audio.',
                502,
                'EMPTY_TTS_RESPONSE'
              );
            }
            return ensureWav(base64ToBytes(base64Audio));
          },
          3,
          shouldRetryQuota()
        ),
      { apiVersion: 'v1beta' }
    );

    await dbPutClip(
      params.scriptId,
      hash,
      new Blob([wav as BlobPart], { type: 'audio/wav' })
    ).catch(() => undefined);
    return wav;
  } catch (err: unknown) {
    if (err instanceof GeminiApiError) {
      if (err.code === 'QUOTA_EXHAUSTED') {
        throw new GeminiApiError(
          err.message.includes('Todas') || err.message.includes('Tu clave')
            ? err.message
            : 'Límite de cuota alcanzado en Gemini TTS (429).',
          429,
          'QUOTA_EXHAUSTED'
        );
      }
      throw err;
    }
    const classified = classifyGeminiError(err);
    if (classified.code !== 'GEMINI_ERROR') throw classified;
    throw new GeminiApiError(
      `Error al sintetizar audio con Gemini TTS: ${rawMessage(err)}`,
      502,
      'TTS_FAILED'
    );
  }
}

function pcm24kToWav(pcmRaw: Uint8Array): Uint8Array {
  return encodeWavBuffer(pcm16leToInt16(pcmRaw), SAMPLE_RATE);
}

function mapLiveError(err: unknown): GeminiApiError {
  if (err instanceof GeminiApiError) return err;
  const classified = classifyGeminiError(err);
  if (classified.code === 'API_KEY_INVALID') {
    return new GeminiApiError(
      'La clave de API no es válida o carece de permisos para Gemini Live.',
      403,
      'API_KEY_INVALID'
    );
  }
  if (classified.code === 'QUOTA_EXHAUSTED') {
    return new GeminiApiError(
      'Límite de cuota alcanzado también en Gemini Live (429). Puedes usar el audio del navegador sin límites.',
      429,
      'QUOTA_EXHAUSTED'
    );
  }
  return new GeminiApiError(
    `Error al sintetizar audio con Gemini Live: ${rawMessage(err)}`,
    502,
    'LIVE_FAILED'
  );
}

function runLiveSession(
  liveAi: GoogleGenAI,
  cleanText: string,
  params: SpeechParams
): Promise<Uint8Array> {
  return new Promise<Uint8Array>((resolve, reject) => {
    const pcmChunks: Uint8Array[] = [];
    let settled = false;
    let promptSent = false;
    let sessionRef: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const finish = (err?: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutId);
      if (graceTimer) clearTimeout(graceTimer);
      try {
        sessionRef?.close();
      } catch {
        // Ignore close errors
      }

      if (err) {
        reject(mapLiveError(err));
        return;
      }

      const combined = concatBytes(pcmChunks);
      if (combined.length < 32) {
        reject(
          new GeminiApiError(
            'Gemini Live no devolvió suficiente audio PCM para este fragmento.',
            502,
            'EMPTY_LIVE_RESPONSE'
          )
        );
        return;
      }
      resolve(pcm24kToWav(combined));
    };

    const timeoutId = setTimeout(() => {
      if (pcmChunks.length > 0) {
        finish();
      } else {
        finish(
          new GeminiApiError(
            'Tiempo de espera agotado al sintetizar con Gemini Live.',
            504,
            'LIVE_TIMEOUT'
          )
        );
      }
    }, 25000);

    const sendPrompt = () => {
      if (promptSent || !sessionRef || settled) return;
      promptSent = true;
      const styleLine = params.styleHint?.trim()
        ? ` Delivery style: ${params.styleHint.trim()}.`
        : '';
      sessionRef.sendClientContent({
        turns: [
          {
            role: 'user',
            parts: [
              {
                text: `Read aloud ONLY the exact words inside <<<TEXT>>> verbatim, without adding anything else.${styleLine}\n<<<TEXT>>>\n${cleanText}\n<<<END>>>`,
              },
            ],
          },
        ],
        turnComplete: true,
      });
    };

    liveAi.live
      .connect({
        model: LIVE_MODEL,
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: params.voice,
              },
            },
          },
          systemInstruction:
            'You are a verbatim speech synthesizer. Read ONLY the exact text provided between <<<TEXT>>> and <<<END>>> aloud in its original language. Never translate, comment, greet, answer questions, or add extra words.',
        },
        callbacks: {
          onmessage: (msg) => {
            if (msg.setupComplete) {
              sendPrompt();
            }

            const parts = msg.serverContent?.modelTurn?.parts;
            if (Array.isArray(parts)) {
              for (const part of parts) {
                const b64 = part.inlineData?.data;
                if (b64) {
                  pcmChunks.push(base64ToBytes(b64));
                }
              }
            }

            if (msg.serverContent?.turnComplete) {
              finish();
            } else if (
              msg.serverContent?.generationComplete &&
              pcmChunks.length > 0 &&
              !graceTimer
            ) {
              graceTimer = setTimeout(() => finish(), 200);
            }
          },
          onerror: (evt) => {
            finish(new Error(evt?.message || 'Live WebSocket error'));
          },
          onclose: (evt) => {
            if (!settled) {
              if (pcmChunks.length > 0) {
                finish();
              } else {
                const reason = evt?.reason || `WebSocket closed (${evt?.code ?? 'unknown'})`;
                finish(new Error(reason));
              }
            }
          },
        },
      })
      .then((session) => {
        sessionRef = session;
        if (settled) {
          try {
            session.close();
          } catch {
            // ignore
          }
          return;
        }
        // Fallback in case setupComplete already fired or isn't emitted before connect resolves
        setTimeout(() => sendPrompt(), 80);
      })
      .catch((connectErr) => {
        finish(connectErr);
      });
  });
}

/**
 * Synthesizes a single spoken intervention via Gemini Live (`v1beta`), collecting the
 * 24kHz mono PCM stream and returning a standard RIFF/WAV. Cached per script.
 */
export async function synthesizeSpeechWithLive(params: SpeechParams): Promise<Uint8Array> {
  const cleanText = normalizeTextForSpeech(params.text);
  if (!cleanText) {
    throw new GeminiApiError('El texto de la intervención está vacío.', 400, 'EMPTY_TEXT');
  }

  const hash = await clipCacheHash(LIVE_MODEL, cleanText, params);
  const cached = await dbGetClip(params.scriptId, hash).catch(() => null);
  if (cached && cached.size > 44) return blobToBytes(cached);

  try {
    const wav = await withGeminiKey(
      (liveAi) =>
        withRetry(() => runLiveSession(liveAi, cleanText, params), 2, shouldRetryQuota()),
      { apiVersion: 'v1beta' }
    );
    await dbPutClip(
      params.scriptId,
      hash,
      new Blob([wav as BlobPart], { type: 'audio/wav' })
    ).catch(() => undefined);
    return wav;
  } catch (err: unknown) {
    throw mapLiveError(err);
  }
}

export async function synthesizeSpeechWithFallback(
  params: SpeechParams & {
    engine: 'auto' | ServerAudioEngine;
    preferLiveDueToQuota?: boolean;
  }
): Promise<{ wavBuffer: Uint8Array; engineUsed: ServerAudioEngine; fallbackReason?: string }> {
  if (params.engine === 'gemini_live' || params.preferLiveDueToQuota) {
    const wavBuffer = await synthesizeSpeechWithLive(params);
    return {
      wavBuffer,
      engineUsed: 'gemini_live',
      fallbackReason: params.preferLiveDueToQuota
        ? 'Límite de cuota alcanzado en Gemini TTS; continuando con Gemini Live.'
        : undefined,
    };
  }

  if (params.engine === 'gemini_tts') {
    const wavBuffer = await synthesizeSpeechSegment(params);
    return { wavBuffer, engineUsed: 'gemini_tts' };
  }

  // 'auto': try standard TTS first (all keys), then Gemini Live if TTS is exhausted
  try {
    const wavBuffer = await synthesizeSpeechSegment(params);
    return { wavBuffer, engineUsed: 'gemini_tts' };
  } catch (err: unknown) {
    const isQuotaOrTtsLimit =
      err instanceof GeminiApiError &&
      (err.code === 'QUOTA_EXHAUSTED' ||
        err.status === 429 ||
        err.code === 'EMPTY_TTS_RESPONSE' ||
        err.status >= 500);

    if (!isQuotaOrTtsLimit) {
      throw err;
    }

    const wavBuffer = await synthesizeSpeechWithLive(params);
    return {
      wavBuffer,
      engineUsed: 'gemini_live',
      fallbackReason:
        err.code === 'QUOTA_EXHAUSTED' || err.status === 429
          ? 'Límite de cuota alcanzado en Gemini TTS; audio generado automáticamente con Gemini Live.'
          : 'Gemini TTS no disponible temporalmente; audio generado automáticamente con Gemini Live.',
    };
  }
}

/**
 * Generates an AI-condensed version of the script for Mode D (Narrativa Reducida)
 * using gemini-4-hydrogen while strictly preserving item order, participant IDs,
 * and bracketed markers without inventing external facts.
 */
export async function reduceScriptWithGemini(params: {
  items: ScriptItem[];
  participants: Participant[];
  scope: ReducedScope;
  level: ReducedLevel;
  preserveMarkers: boolean;
}): Promise<ScriptItem[]> {
  const ai = getAiClient();
  const partMap = new Map(params.participants.map((p) => [p.id, p]));

  const spokenTargets = params.items.filter((item) => {
    if (item.type !== 'spoken') return false;
    const isUser = item.participantId
      ? partMap.get(item.participantId)?.isUser === true
      : false;
    if (params.scope === 'user_only') return isUser;
    if (params.scope === 'user_full_others_reduced') return !isUser;
    return true;
  });

  if (spokenTargets.length === 0) {
    return params.items.filter(
      (it) => it.type !== 'marker' || params.preserveMarkers
    );
  }

  const ratioDesc =
    params.level === 'light'
      ? 'roughly 70% of the original length (remove filler, keep almost all details)'
      : params.level === 'balanced'
        ? 'roughly 50% of the original length (keep core arguments and transitions)'
        : 'roughly 30% of the original length (distill to essential key takeaways only)';

  const payload = spokenTargets.map((item) => ({
    itemId: item.id,
    speaker: item.participantId
      ? (partMap.get(item.participantId)?.name ?? 'Speaker')
      : 'Speaker',
    text: item.text,
  }));

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: `Condense each spoken intervention below to ${ratioDesc}.
Rules:
1. Keep the exact same language as each original intervention.
2. Preserve the speaker's core meaning and key terminology directly from the original text.
3. Do NOT invent new ideas, speakers, or bracketed tags.
4. Return one entry per input itemId.

Items:
${JSON.stringify(payload, null, 2)}`,
    config: {
      systemInstruction:
        'You condense speaking scripts faithfully into reduced practice narratives without inventing content.',
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            itemId: { type: Type.STRING },
            reducedText: { type: Type.STRING },
          },
          required: ['itemId', 'reducedText'],
        },
      },
    },
  });

  const rawJson = (response.text ?? '[]').trim();
  const parsed = JSON.parse(rawJson) as { itemId: string; reducedText: string }[];
  const reducedById = new Map(
    parsed.map((entry) => [entry.itemId, entry.reducedText.trim()])
  );

  const result: ScriptItem[] = [];
  let order = 0;

  for (const item of params.items) {
    if (item.type === 'non_script') {
      continue;
    }

    if (item.type === 'marker') {
      if (params.preserveMarkers) {
        result.push({ ...item, order: order++ });
      }
      continue;
    }

    const isUser = item.participantId
      ? partMap.get(item.participantId)?.isUser === true
      : false;
    if (params.scope === 'user_only' && !isUser) {
      continue;
    }

    const updatedText =
      params.scope === 'user_full_others_reduced' && isUser
        ? item.text
        : reducedById.get(item.id) || item.text;

    result.push({
      ...item,
      order: order++,
      text: updatedText,
    });
  }

  return result;
}

const AI_COLOR_CYCLE: ParticipantColorKey[] = [
  'emerald',
  'amber',
  'rose',
  'sky',
  'violet',
];

const AI_VOICE_CYCLE: VoiceName[] = [
  'Kore',
  'Puck',
  'Charon',
  'Zephyr',
  'Fenrir',
];

function stripSpeakerPrefixFromLine(line: string, speakerName: string): string {
  const escaped = speakerName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Standalone speaker heading line (e.g. "MARÍA" or "## María" or "María:")
  const standaloneRe = new RegExp(
    `^\\s*(?:#{1,4}\\s*)?\\*{0,2}${escaped}\\*{0,2}\\s*:?\\s*$`,
    'i'
  );
  if (standaloneRe.test(line)) {
    return '';
  }
  // Inline prefix "María: texto..." or "- **María**: texto..." or "MARÍA — texto..."
  const prefixRe = new RegExp(
    `^\\s*(?:[-•]\\s+)?\\*{0,2}${escaped}\\*{0,2}\\s*(?::|[—–-])\\s*(.*)$`,
    'i'
  );
  const m = line.match(prefixRe);
  if (m) {
    return m[1].trim();
  }
  // Fallback generic colon speaker strip if model normalized punctuation slightly
  const genericColon = line.match(
    /^\s*(?:[-•]\s+)?\*{0,2}([A-Za-zÁÉÍÓÚáéíóúÑñÜü0-9 .'\-()]{1,42})\*{0,2}\s*:\s*(.*)$/
  );
  if (genericColon && genericColon[1].toLowerCase().includes(speakerName.toLowerCase())) {
    return genericColon[2].trim();
  }
  return line.trim();
}

function pushSpokenWithInlineMarkers(
  participantId: string | null,
  rawBlockText: string,
  itemsOut: ScriptItem[],
  startOrder: number
): number {
  const inlineRe = /\[([^\]\n]{1,80})\]/g;
  let lastIndex = 0;
  let order = startOrder;
  let match: RegExpExecArray | null;
  let foundAny = false;

  while ((match = inlineRe.exec(rawBlockText)) !== null) {
    foundAny = true;
    const before = rawBlockText.slice(lastIndex, match.index).trim();
    if (before.length > 0) {
      itemsOut.push({
        id: `ai_item_${order}_${randomId(2)}`,
        order: order++,
        type: 'spoken',
        participantId,
        text: before,
      });
    }
    const label = `[${match[1].trim()}]`;
    itemsOut.push({
      id: `ai_item_${order}_${randomId(2)}`,
      order: order++,
      type: 'marker',
      participantId: null,
      text: label,
      markerLabel: label,
    });
    lastIndex = inlineRe.lastIndex;
  }

  if (!foundAny) {
    const trimmed = rawBlockText.trim();
    if (trimmed.length > 0) {
      itemsOut.push({
        id: `ai_item_${order}_${randomId(2)}`,
        order: order++,
        type: 'spoken',
        participantId,
        text: trimmed,
      });
    }
    return order;
  }

  const tail = rawBlockText.slice(lastIndex).trim();
  if (tail.length > 0) {
    itemsOut.push({
      id: `ai_item_${order}_${randomId(2)}`,
      order: order++,
      type: 'spoken',
      participantId,
      text: tail,
    });
  }
  return order;
}

interface GeminiAnalyzedBlock {
  type: 'spoken' | 'marker' | 'non_script';
  speakerName?: string;
  markerLabel?: string;
  startLine: number;
  endLine: number;
}

interface GeminiAnalyzedScript {
  title: string;
  blocks: GeminiAnalyzedBlock[];
}

/**
 * Analyzes an imported document with gemini-4-hydrogen to:
 * 1) Split multiple independent scripts inside a single file (e.g., 4 scripts in one PDF/DOCX).
 * 2) Separate actual spoken dialogue + bracket markers from non-script prose (titles,
 *    instructions, rubrics, vocabulary notes, page numbers).
 * Uses exact line-index ranges so every word remains 100% verbatim from the source document.
 */
export async function analyzeDocumentWithGemini(params: {
  rawText: string;
  baseTitle: string;
  sourceFormat: ScriptSourceFormat;
  bracketMode?: BracketMode;
}): Promise<AnalyzedScriptCandidate[]> {
  const ai = getAiClient();
  const bracketMode: BracketMode = params.bracketMode ?? 'script';
  const normalized = params.rawText.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  if (lines.length === 0) {
    return [];
  }

  const numberedLines = lines
    .slice(0, 1400)
    .map((line, idx) => `L${idx}: ${line}`)
    .join('\n');

  const bracketRuleText =
    bracketMode === 'script'
      ? `   - "spoken": an actual spoken intervention by a participant (keep multi-line paragraphs of the same turn as ONE single block). IMPORTANT: Any text enclosed in square brackets [...] MUST ALWAYS be classified as "spoken" script (NEVER "non_script" and NEVER "marker"). Set "speakerName" to the exact participant name (or "Participante 1" if unlabeled).
   - "non_script": EVERYTHING that is NOT spoken dialogue AND NOT enclosed in [...] (document titles, "Guion 1 / Script 2" headers, instructions, context/situation descriptions, level/duration metadata, rubric criteria, vocabulary lists, bulleted study tips, page numbers, footers).`
      : `   - "spoken": an actual spoken intervention by a participant (keep multi-line paragraphs of the same turn as ONE single block). Set "speakerName" to the exact participant name.
   - "marker": a standalone bracketed cue like [Zen 1] or [Transition] that should play as a beep. Set "markerLabel".
   - "non_script": EVERYTHING that is NOT spoken dialogue (document titles, "Guion 1 / Script 2" headers, instructions, context/situation descriptions, level/duration metadata, rubric criteria, vocabulary lists, bulleted study tips, page numbers, footers).`;

  try {
    const response = await withRetry(
      () =>
        ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Analyze this speaking-study document (${lines.length} lines, indexed L0..L${Math.min(lines.length, 1400) - 1}).
Your job is two-fold:
1. Detect how many distinct speaking scripts/dialogues/scenarios exist in the document (for example, if there are 4 scripts, return 4 separate entries in the "scripts" array in document order).
2. Inside each script, classify line ranges cleanly into blocks using exact 0-based line indices ("startLine", "endLine" inclusive):
${bracketRuleText}

Critical rules:
- Never invent or rewrite text; only output valid line index ranges from L0..L${Math.min(lines.length, 1400) - 1}.
- Keep original chronological order without overlapping ranges.
- Omit completely blank lines or fold internal blank lines of the same multi-paragraph turn inside its startLine..endLine range.

Document:
${numberedLines}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction:
            'You are a precise linguistic document segmenter for speaking scripts. Separate multiple scripts in a single document and distinguish spoken dialogue from non-script instructions/metadata using exact line numbers.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              scripts: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    blocks: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          type: {
                            type: Type.STRING,
                            enum: ['spoken', 'marker', 'non_script'],
                          },
                          speakerName: { type: Type.STRING },
                          markerLabel: { type: Type.STRING },
                          startLine: { type: Type.INTEGER },
                          endLine: { type: Type.INTEGER },
                        },
                        required: ['type', 'startLine', 'endLine'],
                      },
                    },
                  },
                  required: ['title', 'blocks'],
                },
              },
            },
            required: ['scripts'],
          },
        },
      }),
      2
    );

    const parsedJson = JSON.parse((response.text ?? '{}').trim()) as {
      scripts?: GeminiAnalyzedScript[];
    };

    const rawScripts = Array.isArray(parsedJson.scripts) ? parsedJson.scripts : [];
    const candidates: AnalyzedScriptCandidate[] = [];

    for (let sIdx = 0; sIdx < rawScripts.length; sIdx++) {
      const s = rawScripts[sIdx];
      if (!Array.isArray(s.blocks) || s.blocks.length === 0) continue;

      const participantMap = new Map<string, Participant>();
      const participants: Participant[] = [];

      const getOrCreateParticipant = (rawName: string): Participant => {
        const cleaned = rawName.trim().replace(/\s+/g, ' ') || 'Participante 1';
        const key = cleaned.toLowerCase();
        const existing = participantMap.get(key);
        if (existing) return existing;
        const idx = participants.length;
        const part: Participant = {
          id: `ai_part_${sIdx}_${idx}_${randomId(2)}`,
          name: cleaned,
          colorKey: AI_COLOR_CYCLE[idx % AI_COLOR_CYCLE.length],
          voice: AI_VOICE_CYCLE[idx % AI_VOICE_CYCLE.length],
          isUser: false,
        };
        participantMap.set(key, part);
        participants.push(part);
        return part;
      };

      const items: ScriptItem[] = [];
      let order = 0;
      let minLine = lines.length;
      let maxLine = -1;
      let lastSpokenParticipantId: string | null = null;

      for (const blk of s.blocks) {
        const start = Math.max(0, Math.min(lines.length - 1, Number(blk.startLine)));
        const end = Math.max(start, Math.min(lines.length - 1, Number(blk.endLine)));
        if (!Number.isFinite(start) || !Number.isFinite(end)) continue;

        minLine = Math.min(minLine, start);
        maxLine = Math.max(maxLine, end);

        const sliceLines = lines.slice(start, end + 1);
        const rawSlice = sliceLines.join('\n').trim();
        if (!rawSlice) continue;

        if (blk.type === 'marker') {
          if (bracketMode === 'script') {
            const fallbackId: string =
              lastSpokenParticipantId ?? getOrCreateParticipant('Participante 1').id;
            lastSpokenParticipantId = fallbackId;
            items.push({
              id: `ai_item_${order}_${randomId(2)}`,
              order: order++,
              type: 'spoken',
              participantId: fallbackId,
              text: rawSlice,
            });
            continue;
          }
          const label =
            (blk.markerLabel?.trim() || rawSlice).startsWith('[')
              ? blk.markerLabel?.trim() || rawSlice
              : `[${(blk.markerLabel?.trim() || rawSlice).replace(/^\[|\]$/g, '')}]`;
          items.push({
            id: `ai_item_${order}_${randomId(2)}`,
            order: order++,
            type: 'marker',
            participantId: null,
            text: label,
            markerLabel: label,
          });
          continue;
        }

        if (blk.type === 'non_script') {
          if (bracketMode === 'script' && /\[[^\]]+\]/.test(rawSlice)) {
            // Safeguard: never let [...] text remain trapped inside a non_script block
            let nonScriptBuf: string[] = [];
            let bracketBuf: string[] = [];
            let depth = 0;
            const flushNonScript = () => {
              const txt = nonScriptBuf.join('\n').trim();
              if (txt) {
                items.push({
                  id: `ai_item_${order}_${randomId(2)}`,
                  order: order++,
                  type: 'non_script',
                  participantId: null,
                  text: txt,
                });
              }
              nonScriptBuf = [];
            };
            const flushBracketSpoken = () => {
              const txt = bracketBuf.join('\n').trim();
              if (txt) {
                const speakerId: string =
                  lastSpokenParticipantId ?? getOrCreateParticipant('Participante 1').id;
                lastSpokenParticipantId = speakerId;
                items.push({
                  id: `ai_item_${order}_${randomId(2)}`,
                  order: order++,
                  type: 'spoken',
                  participantId: speakerId,
                  text: txt,
                });
              }
              bracketBuf = [];
            };

            for (const line of sliceLines) {
              const t = line.trim();
              if (!t) continue;
              const wasInBracket = depth > 0;
              const hasInlineBracket = /\[[^\]\n]+\]/.test(t) || t.startsWith('[');
              for (const ch of t) {
                if (ch === '[') depth++;
                else if (ch === ']') depth--;
              }
              depth = Math.max(0, depth);
              if (wasInBracket || hasInlineBracket) {
                flushNonScript();
                bracketBuf.push(t);
                if (depth === 0) {
                  flushBracketSpoken();
                }
              } else {
                flushBracketSpoken();
                nonScriptBuf.push(t);
              }
            }
            flushNonScript();
            flushBracketSpoken();
            continue;
          }

          items.push({
            id: `ai_item_${order}_${randomId(2)}`,
            order: order++,
            type: 'non_script',
            participantId: null,
            text: rawSlice,
          });
          continue;
        }

        const speaker = getOrCreateParticipant(blk.speakerName || 'Participante 1');
        lastSpokenParticipantId = speaker.id;
        const processedLines = [...sliceLines];
        if (processedLines.length > 0) {
          processedLines[0] = stripSpeakerPrefixFromLine(
            processedLines[0],
            speaker.name
          );
        }
        const cleanedText = processedLines
          .filter((l, idx) => !(idx === 0 && l === ''))
          .join('\n')
          .trim();

        if (!cleanedText) continue;
        if (bracketMode === 'markers') {
          order = pushSpokenWithInlineMarkers(speaker.id, cleanedText, items, order);
        } else {
          items.push({
            id: `ai_item_${order}_${randomId(2)}`,
            order: order++,
            type: 'spoken',
            participantId: speaker.id,
            text: cleanedText,
          });
        }
      }

      const hasDialogueOrMarkers = items.some(
        (it) => it.type === 'spoken' || it.type === 'marker'
      );
      if (!hasDialogueOrMarkers) continue;

      const userId = guessUserParticipantId(participants);
      for (const p of participants) {
        p.isUser = p.id === userId;
      }

      const sectionRaw =
        minLine <= maxLine
          ? lines.slice(minLine, maxLine + 1).join('\n').trim()
          : '';

      candidates.push({
        tempId: `ai_cand_${sIdx}_${randomId(3)}`,
        title:
          s.title?.trim() ||
          (rawScripts.length > 1
            ? `${params.baseTitle} — Guion ${candidates.length + 1}`
            : params.baseTitle),
        sourceFormat: params.sourceFormat,
        rawText: sectionRaw || normalized,
        participants,
        items,
      });
    }

    return candidates;
  } catch (err: unknown) {
    if (err instanceof GeminiApiError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED') || msg.includes('403')) {
      throw new GeminiApiError(
        'La clave de API de Google AI no es válida o carece de permisos. Revisa tus claves en «Claves de API».',
        403,
        'API_KEY_INVALID'
      );
    }
    if (msg.includes('RESOURCE_EXHAUSTED') || msg.includes('429')) {
      throw new GeminiApiError(
        'Límite de cuota alcanzado en Gemini (429). Puedes usar el análisis estructural local o reintentar en unos segundos.',
        429,
        'QUOTA_EXHAUSTED'
      );
    }
    throw new GeminiApiError(
      `Error en el análisis inteligente con Gemini: ${msg}`,
      502,
      'GEMINI_ANALYZE_FAILED'
    );
  }
}
