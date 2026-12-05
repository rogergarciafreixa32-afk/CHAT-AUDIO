/**
 * Data layer of GuionVoz Studio.
 *
 * Same function names as the former REST client, but everything now runs in the
 * browser: scripts and audios are stored in IndexedDB (see ../lib/db.ts) and Gemini is
 * called directly with the API keys the user keeps in the web UI. There is no backend,
 * so the app deploys as a static site (Cloudflare Pages).
 */
import {
  audioResultKey,
  generateScriptAudio,
  isLocalAudioUrl,
  persistAudioResult,
} from '../lib/audioBuilder';
import { randomId } from '../lib/bytes';
import {
  dbDeleteAllAudioForScript,
  dbDeleteAudioTracks,
  dbDeleteClipsForScript,
  dbDeleteScript,
  dbGetMeta,
  dbGetScript,
  dbListScripts,
  dbPutScript,
  dbSetMeta,
  dbUpdateScript,
} from '../lib/db';
import { extractDocumentText } from '../lib/documentExtractor';
import {
  analyzeDocumentWithGemini,
  GeminiApiError,
  reduceScriptWithGemini,
} from '../lib/gemini';
import { buildDeterministicReducedItems } from '../lib/reducer';
import { buildSeedScripts } from '../lib/seed';
import { clearPlaybackProgressForScript, hasAnyApiKey } from '../lib/settings';
import { parseMultiScriptDocument, reindexItems } from '../shared/scriptParser';
import type {
  AnalyzeDocumentResult,
  AnalyzedScriptCandidate,
  AudioEnginePreference,
  AudioGenerationResult,
  AudioMode,
  BracketMode,
  ReducedLevel,
  ReducedScope,
  ScriptDocument,
  ScriptSourceFormat,
  SpeedRate,
} from '../shared/types';

export interface HealthStatus {
  ok: boolean;
  ttsConfigured: boolean;
  storageMode: string;
}

export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/** Keeps the `ApiError` contract the UI relies on (status + code for quota fallbacks). */
async function guard<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GeminiApiError) {
      throw new ApiError(err.message, err.status, err.code);
    }
    throw err;
  }
}

export function fetchHealth(): HealthStatus {
  return { ok: true, ttsConfigured: hasAnyApiKey(), storageMode: 'indexeddb' };
}

// ---------------------------------------------------------------------------
// Library
// ---------------------------------------------------------------------------

export async function fetchScripts(): Promise<ScriptDocument[]> {
  const seeded = await dbGetMeta<boolean>('seeded');
  if (!seeded) {
    const existing = await dbListScripts();
    if (existing.length === 0) {
      for (const seed of buildSeedScripts()) await dbPutScript(seed);
    }
    await dbSetMeta('seeded', true);
  }
  return dbListScripts();
}

/**
 * Saves user edits (title, participants, items, reduced narrative). Generated audio is
 * never taken from the client copy: it is owned by the stored script and only changes
 * through generate/delete audio, so a stale UI copy can never wipe saved audios.
 */
export async function saveScript(doc: ScriptDocument): Promise<ScriptDocument> {
  const saved = await dbUpdateScript(doc.id, (existing) => ({
    ...existing,
    title: doc.title?.trim() ? doc.title.trim() : existing.title,
    participants: Array.isArray(doc.participants) ? doc.participants : existing.participants,
    items: Array.isArray(doc.items) ? doc.items : existing.items,
    reducedNarrative: doc.reducedNarrative ?? existing.reducedNarrative,
    updatedAt: new Date().toISOString(),
  }));
  if (!saved) throw new ApiError('Guion no encontrado.', 404);
  return saved;
}

export async function deleteScript(id: string): Promise<void> {
  const deleted = await dbDeleteScript(id);
  if (!deleted) throw new ApiError('Guion no encontrado.', 404);
  clearPlaybackProgressForScript(id);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

function candidateToScriptDocument(
  candidate: AnalyzedScriptCandidate,
  timestampIso: string
): ScriptDocument {
  const cleanItems = reindexItems(candidate.items);
  const userIds = new Set(candidate.participants.filter((p) => p.isUser).map((p) => p.id));
  return {
    id: `script_${Date.now()}_${randomId(3)}`,
    title: candidate.title.trim() || 'Guion sin título',
    sourceFormat: candidate.sourceFormat || 'paste',
    rawText: candidate.rawText,
    participants: candidate.participants,
    items: cleanItems,
    reducedNarrative: {
      scope: 'full_reduced',
      level: 'balanced',
      preserveMarkers: true,
      items: buildDeterministicReducedItems(
        cleanItems,
        userIds,
        'full_reduced',
        'balanced',
        true
      ),
      lastGeneratedAt: timestampIso,
    },
    createdAt: timestampIso,
    updatedAt: timestampIso,
  };
}

async function analyzeRawText(
  rawText: string,
  baseTitle: string,
  sourceFormat: ScriptSourceFormat,
  options: { useAi?: boolean; bracketMode?: BracketMode }
): Promise<AnalyzeDocumentResult> {
  const bracketMode: BracketMode = options.bracketMode === 'markers' ? 'markers' : 'script';
  let scripts: AnalyzedScriptCandidate[];
  let analysisMethod: AnalyzeDocumentResult['analysisMethod'];

  if (options.useAi) {
    scripts = await guard(() =>
      analyzeDocumentWithGemini({ rawText, baseTitle, sourceFormat, bracketMode })
    );
    analysisMethod = 'ai';
  } else {
    scripts = parseMultiScriptDocument(rawText, baseTitle, sourceFormat, { bracketMode });
    analysisMethod = 'structural';
  }

  if (scripts.length === 0) {
    throw new ApiError('No se detectaron intervenciones válidas en el documento.', 400);
  }

  return {
    suggestedDocumentTitle: baseTitle,
    sourceFormat,
    rawText,
    analysisMethod,
    scripts,
  };
}

export async function analyzeImportFile(
  file: File,
  options: { title?: string; useAi?: boolean; bracketMode?: BracketMode } = {}
): Promise<AnalyzeDocumentResult> {
  let extracted;
  try {
    extracted = await extractDocumentText(file);
  } catch (err) {
    throw new ApiError(
      err instanceof Error ? err.message : 'No se pudo leer el archivo.',
      400
    );
  }
  const baseTitle = options.title?.trim() || extracted.suggestedTitle;
  return analyzeRawText(extracted.text, baseTitle, extracted.sourceFormat, options);
}

export async function analyzeImportText(
  rawText: string,
  options: { title?: string; useAi?: boolean; bracketMode?: BracketMode } = {}
): Promise<AnalyzeDocumentResult> {
  const text = rawText.trim();
  if (!text) {
    throw new ApiError(
      'Proporciona un archivo (PDF, DOCX, TXT, MD) o pega el texto del documento.',
      400
    );
  }
  const baseTitle = options.title?.trim() || 'Guion importado';
  return analyzeRawText(text, baseTitle, 'paste', options);
}

/** Saves the reviewed candidates keeping "Guion 1" at the top of the library. */
export async function commitAnalyzedScripts(
  scripts: AnalyzedScriptCandidate[]
): Promise<ScriptDocument[]> {
  if (!Array.isArray(scripts) || scripts.length === 0) {
    throw new ApiError('No hay guiones seleccionados para guardar.', 400);
  }

  const baseMs = Date.now();
  const saved: ScriptDocument[] = [];
  for (let i = scripts.length - 1; i >= 0; i--) {
    const cand = scripts[i];
    if (!cand || !Array.isArray(cand.items) || cand.items.length === 0) continue;
    const ts = new Date(baseMs + (scripts.length - i) * 10).toISOString();
    const doc = candidateToScriptDocument(cand, ts);
    await dbPutScript(doc);
    saved.unshift(doc);
  }

  if (saved.length === 0) {
    throw new ApiError('Ninguno de los guiones contenía intervenciones válidas.', 400);
  }
  return saved;
}

// ---------------------------------------------------------------------------
// Reduced narrative (Mode D)
// ---------------------------------------------------------------------------

export async function rebuildReducedNarrative(
  id: string,
  params: {
    scope: ReducedScope;
    level: ReducedLevel;
    preserveMarkers: boolean;
    method: 'extractive' | 'ai';
  }
): Promise<ScriptDocument> {
  const script = await dbGetScript(id);
  if (!script) throw new ApiError('Guion no encontrado.', 404);

  const { scope, level, preserveMarkers, method } = params;
  const userIds = new Set(script.participants.filter((p) => p.isUser).map((p) => p.id));

  const reducedItems =
    method === 'ai'
      ? await guard(() =>
          reduceScriptWithGemini({
            items: script.items,
            participants: script.participants,
            scope,
            level,
            preserveMarkers,
          })
        )
      : buildDeterministicReducedItems(script.items, userIds, scope, level, preserveMarkers);

  const saved = await dbUpdateScript(id, (current) => ({
    ...current,
    reducedNarrative: {
      scope,
      level,
      preserveMarkers,
      items: reducedItems,
      lastGeneratedAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  }));
  if (!saved) throw new ApiError('Guion no encontrado.', 404);
  return saved;
}

// ---------------------------------------------------------------------------
// Audio (stored per script)
// ---------------------------------------------------------------------------

export async function generateAudioForScript(
  id: string,
  mode: AudioMode,
  speed: SpeedRate,
  engine: Exclude<AudioEnginePreference, 'browser'> = 'auto',
  onProgress?: (synthesizedClips: number) => void
): Promise<AudioGenerationResult> {
  const script = await dbGetScript(id);
  if (!script) throw new ApiError('Guion no encontrado.', 404);
  return guard(() => generateScriptAudio({ script, mode, speed, engine, onProgress }));
}

/** Persists a browser-voice (Web Speech) timeline so it also survives closing the app. */
export async function saveBrowserAudioResult(
  result: AudioGenerationResult
): Promise<ScriptDocument | null> {
  return persistAudioResult(result.scriptId, result);
}

export async function deleteAudioForScript(
  id: string,
  mode?: AudioMode,
  speed?: SpeedRate
): Promise<ScriptDocument> {
  let removedTrackIds: string[] = [];
  const saved = await dbUpdateScript(id, (current) => {
    const all = { ...(current.generatedAudio ?? {}) };
    const keys =
      mode && speed ? [audioResultKey(mode, speed)] : Object.keys(all);
    removedTrackIds = keys.flatMap((k) =>
      (all[k]?.tracks ?? []).filter((t) => isLocalAudioUrl(t.audioUrl)).map((t) => t.trackId)
    );
    for (const k of keys) delete all[k];
    return { ...current, generatedAudio: all };
  });
  if (!saved) throw new ApiError('Guion no encontrado.', 404);
  await dbDeleteAudioTracks(id, removedTrackIds);
  if (!mode || !speed) {
    // "Delete all audio" also frees the per-phrase clip cache of this script.
    await dbDeleteAllAudioForScript(id);
    await dbDeleteClipsForScript(id);
  }
  return saved;
}

// ---------------------------------------------------------------------------
// Backup / portability
// ---------------------------------------------------------------------------

export async function exportWorkspaceBundle(): Promise<{
  version: number;
  exportedAt: string;
  scripts: ScriptDocument[];
}> {
  const scripts = await dbListScripts();
  return {
    version: 2,
    exportedAt: new Date().toISOString(),
    // Audio blobs live in this browser and are not part of the JSON backup.
    scripts: scripts.map((s) => ({ ...s, generatedAudio: {} })),
  };
}

export async function importWorkspaceBundle(
  scripts: ScriptDocument[]
): Promise<{ importedCount: number; scripts: ScriptDocument[] }> {
  if (!Array.isArray(scripts)) {
    throw new ApiError('Formato de respaldo inválido.', 400);
  }
  let importedCount = 0;
  for (const s of scripts) {
    if (!s?.id || !s?.title || !Array.isArray(s.items)) continue;
    const existing = await dbGetScript(s.id);
    await dbPutScript({
      ...s,
      // Keep audios already stored locally for the same script; never trust imported ones.
      generatedAudio: existing?.generatedAudio ?? {},
      updatedAt: new Date().toISOString(),
    });
    importedCount++;
  }
  return { importedCount, scripts: await dbListScripts() };
}
