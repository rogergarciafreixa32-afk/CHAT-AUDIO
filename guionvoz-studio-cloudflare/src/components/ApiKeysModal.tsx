import { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Plus,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { testGeminiKey } from '../lib/gemini';
import {
  addApiKey,
  maskKey,
  removeApiKey,
  renameApiKey,
  setActiveApiKey,
  updateApiKeyStatus,
  useApiKeyState,
  type ApiKeyEntry,
} from '../lib/settings';

interface ApiKeysModalProps {
  isOpen: boolean;
  onClose: () => void;
}

function StatusBadge({ entry, isActive }: { entry: ApiKeyEntry; isActive: boolean }) {
  const coolingDown = entry.cooldownUntil && entry.cooldownUntil > Date.now();
  if (entry.status === 'invalid') {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200">
        No válida
      </span>
    );
  }
  if (entry.status === 'quota' || coolingDown) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
        Límite alcanzado
      </span>
    );
  }
  if (isActive) {
    return (
      <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
        En uso
      </span>
    );
  }
  return null;
}

export function ApiKeysModal({ isOpen, onClose }: ApiKeysModalProps) {
  const { keys, activeId } = useApiKeyState();
  const [draftKey, setDraftKey] = useState('');
  const [draftLabel, setDraftLabel] = useState('');
  const [showDraft, setShowDraft] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  if (!isOpen) return null;

  const handleAdd = async () => {
    setMessage(null);
    try {
      const entry = addApiKey(draftKey, draftLabel);
      setDraftKey('');
      setDraftLabel('');
      setShowDraft(false);
      setTestingId(entry.id);
      const res = await testGeminiKey(entry.key);
      updateApiKeyStatus(entry.id, { status: res.ok ? 'ok' : 'invalid' });
      setMessage({
        kind: res.ok ? 'ok' : 'error',
        text: res.ok
          ? `«${entry.label}» guardada y verificada.`
          : `«${entry.label}» guardada, pero ${res.message.toLowerCase()}`,
      });
    } catch (err) {
      setMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'No se pudo guardar la clave.',
      });
    } finally {
      setTestingId(null);
    }
  };

  const handleTest = async (entry: ApiKeyEntry) => {
    setMessage(null);
    setTestingId(entry.id);
    const res = await testGeminiKey(entry.key);
    updateApiKeyStatus(entry.id, {
      status: res.ok ? 'ok' : 'invalid',
      cooldownUntil: res.ok && !res.message.includes('limitada') ? undefined : entry.cooldownUntil,
    });
    setMessage({ kind: res.ok ? 'ok' : 'error', text: `${entry.label}: ${res.message}` });
    setTestingId(null);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-4 bg-slate-900/45 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="apikeys-modal-title"
    >
      <div className="w-full max-w-xl max-h-[88vh] bg-white border border-slate-200 rounded-xl shadow-xl flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between shrink-0">
          <div>
            <h2 id="apikeys-modal-title" className="text-lg font-semibold text-slate-900">
              Claves de API de Google AI
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Si una clave llega a su límite, se usa la siguiente automáticamente.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Cerrar"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-5 text-sm text-slate-700">
          <div className="flex items-start gap-2.5 px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600 leading-relaxed">
            <ShieldCheck className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
            <p>
              Tus claves se guardan <strong>solo en este navegador</strong> y se envían únicamente a Google. No se incluyen en el código ni se suben a ningún servidor. En un ordenador compartido, bórralas al terminar.
            </p>
          </div>

          {/* Saved keys */}
          <section className="space-y-2.5" aria-label="Claves guardadas">
            <h3 className="text-sm font-semibold text-slate-900">
              Claves guardadas ({keys.length})
            </h3>
            {keys.length === 0 ? (
              <p className="text-xs text-slate-500">
                Todavía no hay ninguna. Añade la primera abajo.
              </p>
            ) : (
              <ul className="space-y-2">
                {keys.map((entry, idx) => {
                  const isActive = entry.id === activeId;
                  return (
                    <li
                      key={entry.id}
                      className={`p-3 rounded-lg border ${
                        isActive ? 'border-indigo-300 bg-indigo-50/50' : 'border-slate-200 bg-white'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <input
                              type="text"
                              defaultValue={entry.label}
                              aria-label="Nombre de la clave"
                              onBlur={(e) => renameApiKey(entry.id, e.target.value)}
                              className="text-sm font-semibold text-slate-900 bg-transparent border-b border-transparent hover:border-slate-300 focus:border-indigo-500 focus:outline-none min-w-0 w-32"
                            />
                            <StatusBadge entry={entry} isActive={isActive} />
                            <span className="text-[11px] text-slate-400 tabular-nums">
                              #{idx + 1}
                            </span>
                          </div>
                          <div className="font-mono text-xs text-slate-500 mt-0.5">
                            {maskKey(entry.key)}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isActive && (
                            <button
                              type="button"
                              onClick={() => setActiveApiKey(entry.id)}
                              className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
                            >
                              Usar esta
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => void handleTest(entry)}
                            disabled={testingId === entry.id}
                            className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50 disabled:opacity-60 inline-flex items-center gap-1"
                          >
                            {testingId === entry.id ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Check className="w-3.5 h-3.5" />
                            )}
                            Probar
                          </button>
                          {confirmDeleteId === entry.id ? (
                            <button
                              type="button"
                              onClick={() => {
                                removeApiKey(entry.id);
                                setConfirmDeleteId(null);
                              }}
                              className="px-2.5 py-1.5 text-xs font-semibold bg-rose-600 text-white rounded-lg hover:bg-rose-700"
                            >
                              ¿Borrar?
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(entry.id)}
                              aria-label={`Borrar ${entry.label}`}
                              className="min-h-[32px] min-w-[32px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {keys.length > 1 && (
              <p className="text-xs text-slate-500">
                Orden de uso: primero la «En uso»; si falla por cuota, se prueban las demás y la que funcione pasa a ser la activa.
              </p>
            )}
          </section>

          {/* Add key */}
          <section className="space-y-2.5 pt-1" aria-label="Añadir clave">
            <h3 className="text-sm font-semibold text-slate-900">Añadir otra clave</h3>
            <div className="space-y-2">
              <div className="relative">
                <input
                  type={showDraft ? 'text' : 'password'}
                  value={draftKey}
                  onChange={(e) => setDraftKey(e.target.value)}
                  placeholder="AIza…"
                  autoComplete="off"
                  spellCheck={false}
                  aria-label="Clave de API de Google AI"
                  className="w-full pl-3 pr-10 py-2.5 text-sm font-mono border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => setShowDraft((v) => !v)}
                  aria-label={showDraft ? 'Ocultar clave' : 'Mostrar clave'}
                  className="absolute right-1 top-1/2 -translate-y-1/2 min-h-[36px] min-w-[36px] flex items-center justify-center text-slate-400 hover:text-slate-700"
                >
                  {showDraft ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={draftLabel}
                  onChange={(e) => setDraftLabel(e.target.value)}
                  placeholder="Nombre (opcional), p. ej. «Cuenta personal»"
                  aria-label="Nombre de la clave"
                  className="flex-1 px-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500"
                />
                <button
                  type="button"
                  onClick={() => void handleAdd()}
                  disabled={!draftKey.trim() || testingId !== null}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2.5 min-h-[44px] rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  Guardar clave
                </button>
              </div>
            </div>
            <a
              href="https://aistudio.google.com/apikey"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-xs font-medium text-indigo-700 hover:text-indigo-900 underline underline-offset-2"
            >
              <KeyRound className="w-3.5 h-3.5" />
              Crear una clave en Google AI Studio
              <ExternalLink className="w-3 h-3" />
            </a>
          </section>

          {message && (
            <div
              role="status"
              className={`px-3.5 py-2.5 rounded-lg text-xs flex items-start gap-2 border ${
                message.kind === 'ok'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
              }`}
            >
              {message.kind === 'ok' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-px" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-px" />
              )}
              <span>{message.text}</span>
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-200 bg-slate-50 flex justify-end shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-lg hover:bg-indigo-700"
          >
            Hecho
          </button>
        </div>
      </div>
    </div>
  );
}
