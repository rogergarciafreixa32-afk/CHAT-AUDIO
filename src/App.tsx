import { useEffect, useState } from 'react';
import { AlertTriangle, BookOpen, Headphones, Loader2, Plus } from 'lucide-react';
import { ApiKeysModal } from './components/ApiKeysModal';
import { AudioStudio } from './components/AudioStudio';
import { GuideModal } from './components/GuideModal';
import { ImportModal } from './components/ImportModal';
import { ParticipantsEditor } from './components/ParticipantsEditor';
import { ScriptSidebar } from './components/ScriptSidebar';
import { TopBar, type WorkspaceSection } from './components/TopBar';
import { audioResultKey } from './lib/audioBuilder';
import { isPersistent, requestPersistentStorage } from './lib/db';
import { loadUiPrefs, saveUiPrefs, useApiKeyState } from './lib/settings';
import type { AudioGenerationResult, ScriptDocument } from './shared/types';
import {
  deleteScript,
  fetchScripts,
  importWorkspaceBundle,
  saveScript,
} from './utils/api';

export default function App() {
  const [scripts, setScripts] = useState<ScriptDocument[]>([]);
  const [activeScriptId, setActiveScriptId] = useState<string | null>(
    () => loadUiPrefs().activeScriptId
  );
  const [activeSection, setActiveSection] = useState<WorkspaceSection>(
    () => loadUiPrefs().section
  );
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [storageWarning, setStorageWarning] = useState(false);

  // Google AI keys live in the browser; the UI reacts as soon as one is added/removed.
  const { keys: apiKeys } = useApiKeyState();
  const ttsConfigured = apiKeys.length > 0;

  const [isImportOpen, setIsImportOpen] = useState(false);
  const [isGuideOpen, setIsGuideOpen] = useState(false);
  const [isApiKeysOpen, setIsApiKeysOpen] = useState(false);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const loadedScripts = await fetchScripts();
        if (!active) return;
        setScripts(loadedScripts);
        // Reopen the script you were working on (or the most recent one)
        setActiveScriptId((prev) =>
          prev && loadedScripts.some((s) => s.id === prev)
            ? prev
            : (loadedScripts[0]?.id ?? null)
        );
        // Ask the browser to keep our data even under storage pressure
        void requestPersistentStorage();
        if (!(await isPersistent())) setStorageWarning(true);
      } catch (err) {
        if (!active) return;
        setError(
          err instanceof Error
            ? err.message
            : 'No se pudo cargar la biblioteca de guiones.'
        );
      } finally {
        if (active) setIsLoading(false);
      }
    };
    void load();
    return () => {
      active = false;
    };
  }, []);

  const activeScript =
    scripts.find((s) => s.id === activeScriptId) ?? scripts[0] ?? null;

  // Remember where you were (script + section) between sessions
  useEffect(() => {
    if (isLoading) return;
    saveUiPrefs({ activeScriptId: activeScript?.id ?? null, section: activeSection });
  }, [isLoading, activeScript?.id, activeSection]);

  /** An audio result was stored inside its script: reflect it in the UI state. */
  const handleAudioSaved = (result: AudioGenerationResult) => {
    const key = audioResultKey(result.mode, result.speed);
    setScripts((prev) =>
      prev.map((s) =>
        s.id === result.scriptId
          ? { ...s, generatedAudio: { ...(s.generatedAudio ?? {}), [key]: result } }
          : s
      )
    );
  };

  const handleImportedScripts = (newScripts: ScriptDocument[]) => {
    if (newScripts.length === 0) return;
    setScripts((prev) => [...newScripts, ...prev]);
    setActiveScriptId(newScripts[0].id);
    setActiveSection('script');
  };

  const handleUpdateScript = async (updated: ScriptDocument) => {
    setScripts((prev) =>
      prev.map((s) => (s.id === updated.id ? updated : s))
    );
    try {
      const saved = await saveScript(updated);
      setScripts((prev) =>
        prev.map((s) => (s.id === saved.id ? saved : s))
      );
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Error al guardar los cambios.'
      );
    }
  };

  const handleRenameScript = async (id: string, newTitle: string) => {
    const target = scripts.find((s) => s.id === id);
    if (!target) return;
    await handleUpdateScript({ ...target, title: newTitle });
  };

  const handleDeleteScript = async (id: string) => {
    await deleteScript(id);
    setScripts((prev) => {
      const next = prev.filter((s) => s.id !== id);
      if (activeScriptId === id) {
        setActiveScriptId(next[0]?.id ?? null);
      }
      return next;
    });
  };

  const handleImportWorkspace = async (incoming: ScriptDocument[]) => {
    const res = await importWorkspaceBundle(incoming);
    setScripts(res.scripts);
    if (res.scripts.length > 0 && !activeScriptId) {
      setActiveScriptId(res.scripts[0].id);
    }
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F8F9FB] text-slate-900">
      <TopBar
        activeSection={activeSection}
        onSelectSection={setActiveSection}
        onOpenImport={() => setIsImportOpen(true)}
        onOpenGuide={() => setIsGuideOpen(true)}
        onOpenApiKeys={() => setIsApiKeysOpen(true)}
        hasApiKey={ttsConfigured}
        onToggleSidebar={() => setIsMobileSidebarOpen(true)}
      />

      <div className="flex-1 flex min-w-0">
        <ScriptSidebar
          scripts={scripts}
          activeScriptId={activeScript?.id ?? null}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          onSelectScript={(id) => {
            setActiveScriptId(id);
          }}
          onRenameScript={handleRenameScript}
          onDeleteScript={handleDeleteScript}
          onImportWorkspace={handleImportWorkspace}
          onOpenGuide={() => setIsGuideOpen(true)}
        />

        <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-8 py-6">
          <div className="max-w-5xl mx-auto">
            {/* Mobile compact section switcher */}
            <div className="md:hidden grid grid-cols-2 gap-1 p-1 bg-slate-200/75 rounded-lg mb-5">
              <button
                type="button"
                onClick={() => setActiveSection('script')}
                className={`inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-md transition-colors ${
                  activeSection === 'script'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                <BookOpen className="w-3.5 h-3.5" />
                <span>Guion y roles</span>
              </button>
              <button
                type="button"
                onClick={() => setActiveSection('studio')}
                className={`inline-flex items-center justify-center gap-1.5 py-2 text-xs font-semibold rounded-md transition-colors ${
                  activeSection === 'studio'
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600'
                }`}
              >
                <Headphones className="w-3.5 h-3.5" />
                <span>Audio y estudio</span>
              </button>
            </div>

            {storageWarning && (
              <div
                role="status"
                className="mb-5 px-4 py-3 bg-amber-50 border border-amber-200 rounded-xl text-sm text-amber-900 flex items-start gap-2.5"
              >
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  Este navegador no permite guardar datos de forma permanente (¿modo privado?). Tu trabajo solo se conservará mientras no cierres la pestaña. Usa «Exportar» en la barra lateral para guardar una copia.
                </span>
              </div>
            )}

            {error && (
              <div
                role="alert"
                className="mb-5 px-4 py-3 bg-rose-50 border border-rose-200 rounded-xl text-sm text-rose-800 flex items-center justify-between"
              >
                <span>{error}</span>
                <button
                  type="button"
                  onClick={() => setError(null)}
                  className="text-xs font-medium underline"
                >
                  Cerrar
                </button>
              </div>
            )}

            {isLoading ? (
              <div className="py-20 flex flex-col items-center justify-center gap-3 text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin text-indigo-600" />
                <p className="text-sm">Cargando biblioteca de guiones...</p>
              </div>
            ) : !activeScript ? (
              <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
                <h1 className="font-display text-xl font-bold text-slate-900">
                  Importa tu primer guion de speaking
                </h1>
                <p className="text-sm text-slate-600 max-w-md mx-auto">
                  Sube un archivo PDF, DOCX, TXT o Markdown o pega el texto directamente para detectar participantes, configurar tu rol y generar audios sincronizados.
                </p>
                <button
                  type="button"
                  onClick={() => setIsImportOpen(true)}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700"
                >
                  <Plus className="w-4 h-4" />
                  <span>Importar guion</span>
                </button>
              </div>
            ) : activeSection === 'script' ? (
              <ParticipantsEditor
                script={activeScript}
                onUpdateScript={handleUpdateScript}
                onGoToStudio={() => setActiveSection('studio')}
              />
            ) : (
              <AudioStudio
                key={activeScript.id}
                script={activeScript}
                ttsConfigured={ttsConfigured}
                onScriptUpdated={(updated) => {
                  setScripts((prev) =>
                    prev.map((s) => (s.id === updated.id ? updated : s))
                  );
                }}
                onAudioSaved={handleAudioSaved}
                onOpenApiKeys={() => setIsApiKeysOpen(true)}
              />
            )}
          </div>
        </main>
      </div>

      <ImportModal
        isOpen={isImportOpen}
        ttsConfigured={ttsConfigured}
        onClose={() => setIsImportOpen(false)}
        onImportedScripts={handleImportedScripts}
      />

      <GuideModal
        isOpen={isGuideOpen}
        onClose={() => setIsGuideOpen(false)}
        onOpenApiKeys={() => {
          setIsGuideOpen(false);
          setIsApiKeysOpen(true);
        }}
      />

      <ApiKeysModal
        isOpen={isApiKeysOpen}
        onClose={() => setIsApiKeysOpen(false)}
      />
    </div>
  );
}
