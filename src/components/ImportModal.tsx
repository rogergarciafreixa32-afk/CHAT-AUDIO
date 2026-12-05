import {
  useEffect,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from 'react';
import {
  ArrowLeft,
  Bell,
  Check,
  FileUp,
  FileX2,
  GitMerge,
  Loader2,
  Scissors,
  Sparkles,
  Trash2,
  Type,
  X,
} from 'lucide-react';
import { reindexItems } from '../shared/scriptParser';
import type {
  AnalyzeDocumentResult,
  AnalyzedScriptCandidate,
  BracketMode,
  Participant,
  ScriptDocument,
  ScriptItem,
} from '../shared/types';
import {
  analyzeImportFile,
  analyzeImportText,
  commitAnalyzedScripts,
} from '../utils/api';

interface ImportModalProps {
  isOpen: boolean;
  ttsConfigured: boolean;
  onClose: () => void;
  onImportedScripts: (scripts: ScriptDocument[]) => void;
}

function mergeTwoCandidates(
  a: AnalyzedScriptCandidate,
  b: AnalyzedScriptCandidate
): AnalyzedScriptCandidate {
  const byKey = new Map<string, Participant>();
  const mergedParticipants: Participant[] = [];

  for (const p of a.participants) {
    byKey.set(p.name.trim().toLowerCase(), p);
    mergedParticipants.push(p);
  }

  const remapParticipantId = new Map<string, string>();
  for (const p of b.participants) {
    const key = p.name.trim().toLowerCase();
    const existing = byKey.get(key);
    if (existing) {
      remapParticipantId.set(p.id, existing.id);
    } else {
      byKey.set(key, p);
      mergedParticipants.push(p);
      remapParticipantId.set(p.id, p.id);
    }
  }

  const remappedBItems = b.items.map((it) => ({
    ...it,
    participantId: it.participantId
      ? (remapParticipantId.get(it.participantId) ?? it.participantId)
      : null,
  }));

  return {
    ...a,
    rawText: `${a.rawText}\n\n${b.rawText}`.trim(),
    participants: mergedParticipants,
    items: reindexItems([...a.items, ...remappedBItems]),
  };
}

export function ImportModal({
  isOpen,
  ttsConfigured,
  onClose,
  onImportedScripts,
}: ImportModalProps) {
  const [step, setStep] = useState<'upload' | 'review'>('upload');
  const [tab, setTab] = useState<'file' | 'paste'>('file');
  const [title, setTitle] = useState('');
  const [rawText, setRawText] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [useAi, setUseAi] = useState(ttsConfigured);
  const [bracketMode, setBracketMode] = useState<BracketMode>('script');
  const [isDragging, setIsDragging] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [analysis, setAnalysis] = useState<AnalyzeDocumentResult | null>(null);
  const [candidates, setCandidates] = useState<AnalyzedScriptCandidate[]>([]);
  const [activeCandIndex, setActiveCandIndex] = useState(0);

  useEffect(() => {
    if (isOpen && step === 'upload') {
      setUseAi(ttsConfigured);
    }
  }, [isOpen, step, ttsConfigured]);

  if (!isOpen) return null;

  const resetAndClose = () => {
    setStep('upload');
    setError(null);
    setSelectedFile(null);
    setTitle('');
    setRawText('');
    setAnalysis(null);
    setCandidates([]);
    setActiveCandIndex(0);
    onClose();
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setSelectedFile(file);
    setError(null);
    if (file && !title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
    }
  };

  const handleDrop = (e: DragEvent<HTMLLabelElement>) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0] ?? null;
    if (file) {
      setSelectedFile(file);
      setError(null);
      if (!title.trim()) {
        setTitle(file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' '));
      }
    }
  };

  const runAnalysis = async (
    aiFlag: boolean,
    nextBracketMode: BracketMode = bracketMode
  ) => {
    setError(null);

    if (tab === 'file') {
      if (!selectedFile) {
        setError('Selecciona un archivo PDF, DOCX, TXT o Markdown.');
        return;
      }
      setIsLoading(true);
      try {
        const res = await analyzeImportFile(selectedFile, {
          title,
          useAi: aiFlag,
          bracketMode: nextBracketMode,
        });
        if (!Array.isArray(res?.scripts) || res.scripts.length === 0) {
          throw new Error('No se detectaron guiones válidos en el archivo.');
        }
        setAnalysis(res);
        setCandidates(res.scripts);
        setActiveCandIndex(0);
        setStep('review');
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo analizar el archivo.'
        );
      } finally {
        setIsLoading(false);
      }
    } else {
      if (!rawText.trim()) {
        setError('Pega el contenido del documento antes de analizar.');
        return;
      }
      setIsLoading(true);
      try {
        const res = await analyzeImportText(rawText, {
          title,
          useAi: aiFlag,
          bracketMode: nextBracketMode,
        });
        if (!Array.isArray(res?.scripts) || res.scripts.length === 0) {
          throw new Error('No se detectaron guiones válidos en el texto.');
        }
        setAnalysis(res);
        setCandidates(res.scripts);
        setActiveCandIndex(0);
        setStep('review');
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo analizar el texto.'
        );
      } finally {
        setIsLoading(false);
      }
    }
  };

  const handleAnalyzeSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await runAnalysis(useAi, bracketMode);
  };

  const handleCommitAll = async () => {
    const list = Array.isArray(candidates) ? candidates : [];
    if (list.length === 0) return;
    setIsSaving(true);
    setError(null);
    try {
      const savedScripts = await commitAnalyzedScripts(list);
      onImportedScripts(savedScripts);
      resetAndClose();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'No se pudieron guardar los guiones en la biblioteca.'
      );
    } finally {
      setIsSaving(false);
    }
  };

  const safeCandidates = Array.isArray(candidates) ? candidates : [];
  const safeIndex =
    safeCandidates.length > 0
      ? Math.max(0, Math.min(activeCandIndex, safeCandidates.length - 1))
      : 0;
  const activeCand = safeCandidates[safeIndex] ?? null;

  const updateCandidate = (
    idx: number,
    updater: (cand: AnalyzedScriptCandidate) => AnalyzedScriptCandidate
  ) => {
    setCandidates((prev) =>
      (Array.isArray(prev) ? prev : []).map((c, i) => (i === idx ? updater(c) : c))
    );
  };

  const setItemClassification = (
    itemId: string,
    targetType: 'spoken' | 'non_script'
  ) => {
    if (!activeCand) return;
    updateCandidate(safeIndex, (cand) => {
      let participants = cand.participants;
      if (participants.length === 0) {
        participants = [
          {
            id: `part_fallback_${Date.now()}`,
            name: 'Participante 1',
            colorKey: 'emerald',
            voice: 'Kore',
            isUser: true,
          },
        ];
      }
      const defaultParticipantId = participants[0].id;
      const updatedItems: ScriptItem[] = cand.items.map((it) => {
        if (it.id !== itemId) return it;
        if (targetType === 'spoken') {
          return {
            ...it,
            type: 'spoken',
            participantId: it.participantId ?? defaultParticipantId,
            markerLabel: undefined,
          };
        }
        return {
          ...it,
          type: 'non_script',
          participantId: null,
          markerLabel: undefined,
        };
      });
      return {
        ...cand,
        participants,
        items: reindexItems(updatedItems),
      };
    });
  };

  const handleSplitCandidateAtItem = (itemIdx: number) => {
    if (!activeCand || itemIdx <= 0 || itemIdx >= activeCand.items.length) return;
    const headItems = activeCand.items.slice(0, itemIdx);
    const tailItems = activeCand.items.slice(itemIdx);
    const headHasValid = headItems.some(
      (i) => i.type === 'spoken' || i.type === 'marker'
    );
    const tailHasValid = tailItems.some(
      (i) => i.type === 'spoken' || i.type === 'marker'
    );
    if (!headHasValid || !tailHasValid) return;

    const firstCand: AnalyzedScriptCandidate = {
      ...activeCand,
      items: reindexItems(headItems),
    };
    const secondCand: AnalyzedScriptCandidate = {
      ...activeCand,
      tempId: `split_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      title: `${activeCand.title} (Parte ${safeCandidates.length + 1})`,
      participants: activeCand.participants.map((p) => ({ ...p })),
      items: reindexItems(tailItems),
    };

    setCandidates((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      return [
        ...list.slice(0, safeIndex),
        firstCand,
        secondCand,
        ...list.slice(safeIndex + 1),
      ];
    });
    setActiveCandIndex(safeIndex + 1);
  };

  const handleMergeWithNextCandidate = () => {
    if (safeIndex >= safeCandidates.length - 1) return;
    const merged = mergeTwoCandidates(
      safeCandidates[safeIndex],
      safeCandidates[safeIndex + 1]
    );
    setCandidates((prev) => {
      const list = Array.isArray(prev) ? prev : [];
      return [
        ...list.slice(0, safeIndex),
        merged,
        ...list.slice(safeIndex + 2),
      ];
    });
  };

  const handleDiscardCandidate = (idx: number) => {
    if (safeCandidates.length <= 1) return;
    setCandidates((prev) =>
      (Array.isArray(prev) ? prev : []).filter((_, i) => i !== idx)
    );
    setActiveCandIndex((prev) => Math.max(0, Math.min(prev, safeCandidates.length - 2)));
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/45 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="import-modal-title"
    >
      <div
        className={`w-full bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden flex flex-col ${
          step === 'review'
            ? 'max-w-3xl h-[92dvh] sm:h-[86dvh] max-h-[840px]'
            : 'max-w-xl max-h-[92dvh]'
        }`}
      >
        <div className="px-4 sm:px-6 py-3 sm:py-4 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="min-w-0">
            <h2
              id="import-modal-title"
              className="text-base sm:text-lg font-semibold text-slate-900"
            >
              {step === 'upload'
                ? 'Importar documento o guiones'
                : safeCandidates.length === 1
                  ? '1 guion detectado · Revisar clasificación'
                  : `${safeCandidates.length} guiones detectados · Revisar clasificación`}
            </h2>
            <p className="text-xs text-slate-600 mt-0.5 line-clamp-2 sm:line-clamp-none">
              {step === 'upload'
                ? 'Detecta varios guiones en un mismo archivo y separa diálogo vs texto informativo.'
                : 'Selecciona cada guion para revisar sus intervenciones y el texto informativo excluido.'}
            </p>
          </div>
          <button
            type="button"
            onClick={resetAndClose}
            aria-label="Cerrar ventana de importación"
            className="min-h-[40px] min-w-[40px] shrink-0 flex items-center justify-center rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {step === 'upload' ? (
          <form
            onSubmit={(e) => void handleAnalyzeSubmit(e)}
            className="p-4 sm:p-6 space-y-5 overflow-y-auto flex-1 min-h-0"
          >
            {/* Segmented source selector */}
            <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
              <button
                type="button"
                onClick={() => {
                  setTab('file');
                  setError(null);
                }}
                className={`inline-flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                  tab === 'file'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <FileUp className="w-4 h-4" />
                <span>Subir archivo</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setTab('paste');
                  setError(null);
                }}
                className={`inline-flex items-center justify-center gap-2 px-3 py-2 text-sm font-medium rounded-md transition-colors ${
                  tab === 'paste'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Type className="w-4 h-4" />
                <span>Pegar texto</span>
              </button>
            </div>

            <div>
              <label
                htmlFor="import-script-title"
                className="block text-sm font-medium text-slate-700 mb-1.5"
              >
                Nombre base del documento (opcional)
              </label>
              <input
                id="import-script-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ej. Cuadernillo Speaking B2 (4 guiones)"
                className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {tab === 'file' ? (
              <div>
                <label
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  className={`flex flex-col items-center justify-center gap-2 p-8 border-2 border-dashed rounded-xl cursor-pointer transition-colors ${
                    isDragging
                      ? 'border-indigo-500 bg-indigo-50/50'
                      : 'border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-slate-50'
                  }`}
                >
                  <FileUp className="w-7 h-7 text-indigo-600" />
                  <div className="text-center">
                    <p className="text-sm font-medium text-slate-900">
                      {selectedFile
                        ? selectedFile.name
                        : 'Arrastra tu documento o haz clic para seleccionarlo'}
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      PDF, DOCX, TXT o Markdown (.md) · Máximo 15 MB
                    </p>
                  </div>
                  <input
                    type="file"
                    accept=".pdf,.docx,.txt,.md,.markdown"
                    onChange={handleFileChange}
                    className="sr-only"
                  />
                </label>
              </div>
            ) : (
              <div>
                <label
                  htmlFor="import-script-raw"
                  className="block text-sm font-medium text-slate-700 mb-1.5"
                >
                  Contenido del documento
                </label>
                <textarea
                  id="import-script-raw"
                  rows={8}
                  value={rawText}
                  onChange={(e) => setRawText(e.target.value)}
                  placeholder={`Guion 1: En la clínica\nInstrucciones: Lee el diálogo manteniendo un tono natural.\n\nDoctor: Buenos días, ¿qué síntomas tiene?\nYo: Desde ayer tengo dolor de garganta.\n\nGuion 2: Entrevista de trabajo\n...`}
                  className="w-full px-3.5 py-2.5 text-sm border border-slate-200 rounded-lg font-sans leading-relaxed focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <p className="text-xs text-slate-500 mt-1.5">
                  Si el documento contiene varios guiones o texto de instrucciones, el analizador los separará automáticamente para que puedas revisarlos antes de guardar.
                </p>
              </div>
            )}

            <div className="space-y-2.5">
              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useAi}
                  onChange={(e) => setUseAi(e.target.checked)}
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <div className="text-xs leading-relaxed">
                  <span className="font-semibold text-slate-900 inline-flex items-center gap-1">
                    <Sparkles className="w-3.5 h-3.5 text-indigo-600" />
                    Análisis inteligente con Gemini IA
                  </span>
                  <p className="text-slate-600 mt-0.5">
                    Recomendado para PDFs o DOCX complejos: identifica automáticamente cuántos guiones hay y excluye instrucciones, rúbricas o vocabulario sin inventar ni alterar palabras.
                  </p>
                </div>
              </label>

              <label className="flex items-start gap-2.5 p-3 rounded-lg bg-slate-50 border border-slate-200 cursor-pointer">
                <input
                  type="checkbox"
                  checked={bracketMode === 'script'}
                  onChange={(e) =>
                    setBracketMode(e.target.checked ? 'script' : 'markers')
                  }
                  className="mt-0.5 w-4 h-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                />
                <div className="text-xs leading-relaxed">
                  <span className="font-semibold text-slate-900">
                    Incluir textos entre [ ] como guion hablado
                  </span>
                  <p className="text-slate-600 mt-0.5">
                    Mantiene cualquier texto entre corchetes dentro del guion para leerlo en el audio. Desactívalo si prefieres que los corchetes suenen como pitidos separadores.
                  </p>
                </div>
              </label>
            </div>

            {error && (
              <div
                role="alert"
                className="px-3.5 py-2.5 text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg space-y-2"
              >
                <p>{error}</p>
                {useAi && (
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => void runAnalysis(false)}
                    className="text-xs font-semibold text-indigo-700 underline underline-offset-2"
                  >
                    Analizar ahora con el motor estructural local (sin IA)
                  </button>
                )}
              </div>
            )}

            <div className="flex items-center justify-end gap-3 pt-2">
              <button
                type="button"
                onClick={resetAndClose}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={isLoading}
                className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60"
              >
                {isLoading && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>{isLoading ? 'Analizando...' : 'Analizar documento'}</span>
              </button>
            </div>
          </form>
        ) : (
          /* Step 2: Review detected scripts and script vs non-script classification */
          <div className="flex-1 min-h-0 flex flex-col">
            {/* Compact horizontal script selector strip */}
            <div className="px-4 sm:px-6 py-2.5 bg-slate-50 border-b border-slate-200 space-y-2 shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-slate-600">
                  Método:{' '}
                  <strong className="text-slate-900">
                    {analysis?.analysisMethod === 'ai'
                      ? 'Gemini IA'
                      : 'Motor estructural local'}
                  </strong>
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={isLoading}
                    onClick={() => {
                      const next: BracketMode =
                        bracketMode === 'script' ? 'markers' : 'script';
                      setBracketMode(next);
                      void runAnalysis(analysis?.analysisMethod === 'ai', next);
                    }}
                    className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 disabled:opacity-50"
                  >
                    {bracketMode === 'script'
                      ? 'Textos [ ]: como guion'
                      : 'Textos [ ]: como pitidos'}
                  </button>
                  {analysis?.analysisMethod === 'ai' ? (
                    <button
                      type="button"
                      disabled={isLoading}
                      onClick={() => void runAnalysis(false, bracketMode)}
                      className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100 disabled:opacity-50"
                    >
                      Probar motor estructural
                    </button>
                  ) : (
                    ttsConfigured && (
                      <button
                        type="button"
                        disabled={isLoading}
                        onClick={() => void runAnalysis(true, bracketMode)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-indigo-700 bg-indigo-50 border border-indigo-200 rounded-md hover:bg-indigo-100 disabled:opacity-50"
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>Reanalizar con Gemini IA</span>
                      </button>
                    )
                  )}
                </div>
              </div>

              {/* Single-row horizontal scrollable candidate tabs so text underneath always stays spacious */}
              <div className="flex items-stretch gap-2 overflow-x-auto pb-1">
                {safeCandidates.map((cand, idx) => {
                  const active = idx === safeIndex;
                  const candItems = Array.isArray(cand.items) ? cand.items : [];
                  const spokenCount = candItems.filter(
                    (i) => i.type === 'spoken'
                  ).length;
                  const excludedCount = candItems.filter(
                    (i) => i.type === 'non_script'
                  ).length;

                  return (
                    <button
                      key={cand.tempId}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setActiveCandIndex(idx)}
                      className={`shrink-0 px-3 py-2 rounded-lg border text-left transition-colors min-w-[148px] max-w-[230px] ${
                        active
                          ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                          : 'bg-white text-slate-800 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      <div className="text-xs font-semibold truncate">
                        {cand.title}
                      </div>
                      <div
                        className={`text-[11px] tabular-nums mt-0.5 ${
                          active ? 'text-indigo-50' : 'text-slate-600'
                        }`}
                      >
                        {spokenCount} frases
                        {excludedCount > 0
                          ? ` · ${excludedCount} no guion`
                          : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Active candidate blocks — spacious, full-contrast scrollable area */}
            {activeCand && (
              <div className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-6 space-y-4 bg-white">
                <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2.5 pb-3 border-b border-slate-100">
                  <div className="flex-1 min-w-0">
                    <label
                      htmlFor="review-cand-title"
                      className="block text-xs font-medium text-slate-600 mb-1"
                    >
                      Título de este guion ({safeIndex + 1} de{' '}
                      {safeCandidates.length})
                    </label>
                    <input
                      id="review-cand-title"
                      type="text"
                      value={activeCand.title}
                      onChange={(e) =>
                        updateCandidate(safeIndex, (c) => ({
                          ...c,
                          title: e.target.value,
                        }))
                      }
                      className="w-full px-3 py-2 text-sm font-medium text-slate-900 bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  {(safeIndex < safeCandidates.length - 1 ||
                    safeCandidates.length > 1) && (
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      {safeIndex < safeCandidates.length - 1 && (
                        <button
                          type="button"
                          onClick={handleMergeWithNextCandidate}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                        >
                          <GitMerge className="w-3.5 h-3.5" />
                          <span>Unir con siguiente</span>
                        </button>
                      )}
                      {safeCandidates.length > 1 && (
                        <button
                          type="button"
                          onClick={() => handleDiscardCandidate(safeIndex)}
                          className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-rose-700 bg-rose-50 border border-rose-200 rounded-lg hover:bg-rose-100"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Descartar guion</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-3">
                  {activeCand.items.map((item, itemIdx) => {
                    if (item.type === 'non_script') {
                      return (
                        <div
                          key={item.id}
                          className="p-3.5 rounded-lg border border-dashed border-slate-300 bg-slate-50 space-y-2"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700">
                              <FileX2 className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              No es guion · Excluido del audio
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setItemClassification(item.id, 'spoken')
                              }
                              className="px-2.5 py-1 text-xs font-medium text-indigo-700 bg-white border border-indigo-200 rounded-md hover:bg-indigo-50"
                            >
                              Incluir como guion
                            </button>
                          </div>
                          <p className="text-sm text-slate-700 whitespace-pre-line leading-relaxed">
                            {item.text}
                          </p>
                        </div>
                      );
                    }

                    if (item.type === 'marker') {
                      return (
                        <div
                          key={item.id}
                          className="p-3.5 rounded-lg border border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2"
                        >
                          <div className="flex items-center gap-2 text-xs">
                            <Bell className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                            <span className="font-mono font-semibold text-slate-900">
                              {item.markerLabel ?? item.text}
                            </span>
                            <span className="text-slate-600">· Pitido</span>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setItemClassification(item.id, 'spoken')
                              }
                              className="px-2.5 py-1 text-xs font-medium text-indigo-700 bg-white border border-indigo-200 rounded-md hover:bg-indigo-50"
                            >
                              Incluir como guion
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setItemClassification(item.id, 'non_script')
                              }
                              className="px-2.5 py-1 text-xs text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
                            >
                              No es guion
                            </button>
                          </div>
                        </div>
                      );
                    }

                    const speaker = activeCand.participants.find(
                      (p) => p.id === item.participantId
                    );
                    const isUser = speaker?.isUser === true;

                    return (
                      <div
                        key={item.id}
                        className={`p-3.5 rounded-lg border space-y-2 ${
                          isUser
                            ? 'bg-indigo-50/75 border-indigo-200'
                            : 'bg-white border-slate-200'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-semibold text-slate-900">
                              {speaker?.name ?? 'Participante'}
                            </span>
                            {isUser && (
                              <span className="font-semibold text-indigo-700">
                                · Tú
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5">
                            {itemIdx > 0 && (
                              <button
                                type="button"
                                onClick={() =>
                                  handleSplitCandidateAtItem(itemIdx)
                                }
                                title="Separar desde aquí como un nuevo guion independiente"
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
                              >
                                <Scissors className="w-3 h-3" />
                                <span>Dividir aquí</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() =>
                                setItemClassification(item.id, 'non_script')
                              }
                              className="px-2.5 py-1 text-xs text-slate-700 bg-white border border-slate-200 rounded-md hover:bg-slate-100"
                            >
                              No es guion
                            </button>
                          </div>
                        </div>
                        <p className="text-sm sm:text-[15px] text-slate-900 whitespace-pre-line leading-relaxed">
                          {item.text}
                        </p>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {error && (
              <div className="mx-4 sm:mx-6 mb-2 px-3.5 py-2.5 text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-lg shrink-0">
                {error}
              </div>
            )}

            <div className="px-4 sm:px-6 py-3 border-t border-slate-200 flex items-center justify-between gap-3 shrink-0 bg-white">
              <button
                type="button"
                onClick={() => {
                  setStep('upload');
                  setError(null);
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 shrink-0"
              >
                <ArrowLeft className="w-4 h-4" />
                <span>Volver</span>
              </button>

              <button
                type="button"
                disabled={isSaving || isLoading || safeCandidates.length === 0}
                onClick={() => void handleCommitAll()}
                className="inline-flex items-center justify-center gap-2 px-4 sm:px-5 py-2 min-h-[40px] text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700 disabled:opacity-60"
              >
                {isSaving ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Check className="w-4 h-4" />
                )}
                <span>
                  {isSaving
                    ? 'Guardando...'
                    : safeCandidates.length === 1
                      ? 'Guardar guion en la biblioteca'
                      : `Guardar ${safeCandidates.length} guiones`}
                </span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
