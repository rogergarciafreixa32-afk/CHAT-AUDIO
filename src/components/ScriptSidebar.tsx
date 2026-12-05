import { useState, type ChangeEvent } from 'react';
import {
  Check,
  Download,
  FileText,
  Pencil,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { ScriptDocument } from '../shared/types';
import { exportWorkspaceBundle } from '../utils/api';

interface ScriptSidebarProps {
  scripts: ScriptDocument[];
  activeScriptId: string | null;
  isOpenMobile: boolean;
  onCloseMobile: () => void;
  onSelectScript: (id: string) => void;
  onRenameScript: (id: string, newTitle: string) => Promise<void>;
  onDeleteScript: (id: string) => Promise<void>;
  onImportWorkspace: (scripts: ScriptDocument[]) => Promise<void>;
  onOpenGuide: () => void;
}

const FORMAT_LABELS: Record<ScriptDocument['sourceFormat'], string> = {
  pdf: 'PDF',
  docx: 'DOCX',
  txt: 'TXT',
  md: 'Markdown',
  paste: 'Texto',
  demo: 'Ejemplo',
};

export function ScriptSidebar({
  scripts,
  activeScriptId,
  isOpenMobile,
  onCloseMobile,
  onSelectScript,
  onRenameScript,
  onDeleteScript,
  onImportWorkspace,
  onOpenGuide,
}: ScriptSidebarProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftTitle, setDraftTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [syncMessage, setSyncMessage] = useState<string | null>(null);

  const startRename = (script: ScriptDocument) => {
    setEditingId(script.id);
    setDraftTitle(script.title);
  };

  const commitRename = async (id: string) => {
    const trimmed = draftTitle.trim();
    setEditingId(null);
    if (!trimmed) return;
    await onRenameScript(id, trimmed);
  };

  const handleWorkspaceFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as { scripts?: ScriptDocument[] } | ScriptDocument[];
      // Accepts both the new backup ({ scripts: [...] }) and a bare array (old data/scripts.json)
      const incoming = Array.isArray(parsed) ? parsed : parsed.scripts;
      if (!Array.isArray(incoming)) {
        setSyncMessage('Archivo de respaldo no válido.');
        return;
      }
      await onImportWorkspace(incoming);
      setSyncMessage('Biblioteca restaurada.');
    } catch {
      setSyncMessage('No se pudo leer el respaldo JSON.');
    }
  };

  const handleExport = async () => {
    try {
      const bundle = await exportWorkspaceBundle();
      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `guionvoz-copia-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 2000);
      setSyncMessage('Copia descargada.');
    } catch {
      setSyncMessage('No se pudo crear la copia.');
    }
  };

  const sidebarContent = (
    <div className="flex flex-col h-full bg-white border-r border-slate-200 w-72">
      <div className="px-4 py-3.5 border-b border-slate-200 flex items-center justify-between">
        <div>
          <h2 className="text-sm font-semibold text-slate-900">
            Biblioteca de guiones
          </h2>
          <p className="text-xs text-slate-500 tabular-nums">
            {scripts.length} {scripts.length === 1 ? 'guion guardado' : 'guiones guardados'}
          </p>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Cerrar biblioteca"
          className="lg:hidden min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
        {scripts.length === 0 ? (
          <div className="p-5 text-sm text-slate-500">
            No hay guiones todavía. Importa un PDF, DOCX, TXT o Markdown para empezar.
          </div>
        ) : (
          scripts.map((script) => {
            const isActive = script.id === activeScriptId;
            const spokenCount = script.items.filter(
              (i) => i.type === 'spoken'
            ).length;
            const isEditing = editingId === script.id;
            const isConfirmDelete = confirmDeleteId === script.id;

            return (
              <div
                key={script.id}
                className={`p-3.5 transition-colors ${
                  isActive ? 'bg-indigo-50/70' : 'hover:bg-slate-50'
                }`}
              >
                {isEditing ? (
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(e) => setDraftTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void commitRename(script.id);
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      aria-label="Nuevo nombre del guion"
                      autoFocus
                      className="flex-1 min-w-0 px-2.5 py-1.5 text-sm bg-white border border-indigo-300 rounded-md focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <button
                      type="button"
                      onClick={() => void commitRename(script.id)}
                      aria-label={`Guardar nombre de ${script.title}`}
                      className="p-1.5 rounded-md bg-indigo-600 text-white hover:bg-indigo-700"
                    >
                      <Check className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ) : (
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        onSelectScript(script.id);
                        onCloseMobile();
                      }}
                      className="flex-1 min-w-0 text-left focus:outline-none"
                    >
                      <div className="flex items-start gap-2">
                        <FileText
                          className={`w-4 h-4 shrink-0 mt-0.5 ${
                            isActive ? 'text-indigo-600' : 'text-slate-400'
                          }`}
                        />
                        <span
                          className={`text-sm font-medium line-clamp-2 leading-snug ${
                            isActive ? 'text-indigo-950' : 'text-slate-900'
                          }`}
                        >
                          {script.title}
                        </span>
                      </div>
                      <div className="mt-1 pl-6 flex items-center gap-1.5 text-xs text-slate-600 tabular-nums">
                        <span>{spokenCount} turnos</span>
                        <span aria-hidden="true">·</span>
                        <span>{script.participants.length} voces</span>
                        <span aria-hidden="true">·</span>
                        <span>{FORMAT_LABELS[script.sourceFormat]}</span>
                      </div>
                    </button>

                    <div className="flex items-center gap-0.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => startRename(script)}
                        aria-label={`Renombrar "${script.title}"`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setConfirmDeleteId(
                            isConfirmDelete ? null : script.id
                          )
                        }
                        aria-label={`Eliminar "${script.title}"`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}

                {isConfirmDelete && (
                  <div className="mt-2.5 pt-2.5 border-t border-rose-200 flex items-center justify-between gap-2 text-xs">
                    <span className="text-rose-700 font-medium">
                      ¿Eliminar guion?
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-1 rounded border border-slate-200 text-slate-600 hover:bg-white"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmDeleteId(null);
                          void onDeleteScript(script.id);
                        }}
                        className="px-2 py-1 rounded bg-rose-600 text-white hover:bg-rose-700"
                      >
                        Eliminar
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Multi-device backup / portability footer */}
      <div className="p-3.5 border-t border-slate-200 bg-slate-50/70 space-y-2">
        <p className="text-xs font-medium text-slate-700">
          Copia de seguridad
        </p>
        <p className="text-[11px] text-slate-500 leading-snug">
          Todo se guarda solo en este navegador (guiones y audios). La copia JSON incluye los guiones; los audios se descargan en WAV desde el reproductor.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void handleExport()}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar</span>
          </button>
          <label className="flex-1 inline-flex items-center justify-center gap-1.5 px-2.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors cursor-pointer whitespace-nowrap">
            <Upload className="w-3.5 h-3.5" />
            <span>Importar</span>
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => void handleWorkspaceFile(e)}
              className="sr-only"
            />
          </label>
        </div>
        {syncMessage && (
          <p className="text-xs text-indigo-700">{syncMessage}</p>
        )}
        <button
          type="button"
          onClick={() => {
            onCloseMobile();
            onOpenGuide();
          }}
          className="md:hidden w-full py-2 text-xs font-medium text-indigo-700 bg-indigo-50/80 border border-indigo-200 rounded-lg hover:bg-indigo-100"
        >
          Ayuda y despliegue
        </button>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop persistent sidebar */}
      <aside className="hidden lg:block shrink-0 h-[calc(100vh-3.5rem)] sticky top-14">
        {sidebarContent}
      </aside>

      {/* Mobile slide-over drawer */}
      {isOpenMobile && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <aside className="relative z-10 h-full max-w-[85vw]">
            {sidebarContent}
          </aside>
        </div>
      )}
    </>
  );
}
