import { useState, type FormEvent } from 'react';
import {
  ArrowRight,
  Bell,
  FileX2,
  GitMerge,
  Plus,
  Scissors,
  Trash2,
  UserCheck,
  Users,
} from 'lucide-react';
import { mergeWithNextItem, reindexItems } from '../shared/scriptParser';
import {
  AVAILABLE_VOICES,
  type Participant,
  type ParticipantColorKey,
  type ScriptDocument,
  type ScriptItem,
  type VoiceName,
} from '../shared/types';
import { getParticipantStyle } from '../utils/colors';

interface ParticipantsEditorProps {
  script: ScriptDocument;
  onUpdateScript: (updated: ScriptDocument) => Promise<void>;
  onGoToStudio: () => void;
}

const COLORS: ParticipantColorKey[] = [
  'emerald',
  'amber',
  'rose',
  'sky',
  'violet',
];

export function ParticipantsEditor({
  script,
  onUpdateScript,
  onGoToStudio,
}: ParticipantsEditorProps) {
  const [newName, setNewName] = useState('');
  const [newVoice, setNewVoice] = useState<VoiceName>('Zephyr');
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [draftItemText, setDraftItemText] = useState('');

  const partMap = new Map(script.participants.map((p) => [p.id, p]));

  const updateParticipantsAndItems = async (
    participants: Participant[],
    items: ScriptItem[]
  ) => {
    await onUpdateScript({
      ...script,
      participants,
      items: reindexItems(items),
    });
  };

  const handleAddParticipant = async (e: FormEvent) => {
    e.preventDefault();
    const name = newName.trim();
    if (!name) return;
    const idx = script.participants.length;
    const next: Participant = {
      id: `part_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name,
      colorKey: COLORS[idx % COLORS.length],
      voice: newVoice,
      isUser: script.participants.length === 0,
    };
    setNewName('');
    await updateParticipantsAndItems(
      [...script.participants, next],
      script.items
    );
  };

  const handleRenameParticipant = async (id: string, name: string) => {
    const updated = script.participants.map((p) =>
      p.id === id ? { ...p, name } : p
    );
    await updateParticipantsAndItems(updated, script.items);
  };

  const handleVoiceChange = async (id: string, voice: VoiceName) => {
    const updated = script.participants.map((p) =>
      p.id === id ? { ...p, voice } : p
    );
    await updateParticipantsAndItems(updated, script.items);
  };

  const handleSetUser = async (id: string) => {
    const updated = script.participants.map((p) => ({
      ...p,
      isUser: p.id === id,
    }));
    await updateParticipantsAndItems(updated, script.items);
  };

  const handleDeleteParticipant = async (id: string) => {
    if (script.participants.length <= 1) return;
    const remaining = script.participants.filter((p) => p.id !== id);
    if (!remaining.some((p) => p.isUser) && remaining.length > 0) {
      remaining[0] = { ...remaining[0], isUser: true };
    }
    const fallbackId = remaining[0]?.id ?? null;
    const updatedItems = script.items.map((item) =>
      item.participantId === id ? { ...item, participantId: fallbackId } : item
    );
    await updateParticipantsAndItems(remaining, updatedItems);
  };

  const handleAssignItemParticipant = async (
    itemId: string,
    participantId: string
  ) => {
    const updatedItems = script.items.map((it) =>
      it.id === itemId
        ? { ...it, type: 'spoken' as const, participantId }
        : it
    );
    await updateParticipantsAndItems(script.participants, updatedItems);
  };

  const handleToggleItemType = async (item: ScriptItem) => {
    const nextType = item.type === 'marker' ? 'spoken' : 'marker';
    const defaultSpeakerId = script.participants[0]?.id ?? null;
    const updatedItems = script.items.map((it) => {
      if (it.id !== item.id) return it;
      if (nextType === 'marker') {
        const label = it.text.startsWith('[') ? it.text : `[${it.text}]`;
        return {
          ...it,
          type: 'marker' as const,
          participantId: null,
          markerLabel: label,
          text: label,
        };
      }
      return {
        ...it,
        type: 'spoken' as const,
        participantId: defaultSpeakerId,
        markerLabel: undefined,
      };
    });
    await updateParticipantsAndItems(script.participants, updatedItems);
  };

  const handleMergeWithNext = async (index: number) => {
    const merged = mergeWithNextItem(script.items, index);
    await updateParticipantsAndItems(script.participants, merged);
  };

  const handleSplitOnBlankOrNewline = async (index: number) => {
    const item = script.items[index];
    if (!item || item.type !== 'spoken') return;
    const lines = item.text.split('\n').filter((l) => l.trim().length > 0);
    if (lines.length < 2) return;
    const first = lines[0].trim();
    const rest = lines.slice(1).join('\n').trim();
    const newItem: ScriptItem = {
      id: `item_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      order: item.order + 1,
      type: 'spoken',
      participantId: item.participantId,
      text: rest,
    };
    const updated = [
      ...script.items.slice(0, index),
      { ...item, text: first },
      newItem,
      ...script.items.slice(index + 1),
    ];
    await updateParticipantsAndItems(script.participants, updated);
  };

  const handleDeleteItem = async (itemId: string) => {
    const updated = script.items.filter((it) => it.id !== itemId);
    await updateParticipantsAndItems(script.participants, updated);
  };

  const commitItemText = async (itemId: string) => {
    const trimmed = draftItemText.trim();
    setEditingItemId(null);
    if (!trimmed) return;
    const updated = script.items.map((it) =>
      it.id === itemId
        ? {
            ...it,
            text: trimmed,
            markerLabel: it.type === 'marker' ? trimmed : undefined,
          }
        : it
    );
    await updateParticipantsAndItems(script.participants, updated);
  };

  const handleMarkNonScript = async (item: ScriptItem, makeNonScript: boolean) => {
    const defaultSpeakerId = script.participants[0]?.id ?? null;
    const updatedItems = script.items.map((it) => {
      if (it.id !== item.id) return it;
      if (makeNonScript) {
        return {
          ...it,
          type: 'non_script' as const,
          participantId: null,
          markerLabel: undefined,
        };
      }
      return {
        ...it,
        type: 'spoken' as const,
        participantId: defaultSpeakerId,
        markerLabel: undefined,
      };
    });
    await updateParticipantsAndItems(script.participants, updatedItems);
  };

  const userSpokenCount = script.items.filter(
    (it) => it.type === 'spoken' && it.participantId && partMap.get(it.participantId)?.isUser
  ).length;
  const totalSpokenCount = script.items.filter((it) => it.type === 'spoken').length;
  const markerCount = script.items.filter((it) => it.type === 'marker').length;
  const nonScriptCount = script.items.filter((it) => it.type === 'non_script').length;

  return (
    <div className="space-y-8">
      {/* Header strip */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-slate-200">
        <div>
          <h1 className="font-display text-2xl font-bold text-slate-900 tracking-tight">
            {script.title}
          </h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-2 text-sm text-slate-600 tabular-nums">
            <span>{totalSpokenCount} intervenciones</span>
            <span aria-hidden="true">·</span>
            <span className="font-medium text-indigo-700">
              {userSpokenCount} tuyas resaltadas
            </span>
            <span aria-hidden="true">·</span>
            <span>{markerCount} marcadores de pitido</span>
            {nonScriptCount > 0 && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-slate-500">
                  {nonScriptCount} excluidos (no es guion)
                </span>
              </>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={onGoToStudio}
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[44px] rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors whitespace-nowrap shrink-0"
        >
          <span>Ir al estudio de audio</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>

      {/* Participants configuration section */}
      <section aria-labelledby="participants-heading" className="space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-4 h-4 text-slate-500" />
            <h2
              id="participants-heading"
              className="text-base font-semibold text-slate-900"
            >
              Configuración de participantes
            </h2>
          </div>

          <form
            onSubmit={(e) => void handleAddParticipant(e)}
            className="flex flex-wrap items-center gap-2"
          >
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Nuevo participante..."
              aria-label="Nombre del nuevo participante"
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <select
              value={newVoice}
              onChange={(e) => setNewVoice(e.target.value as VoiceName)}
              aria-label="Voz del nuevo participante"
              className="px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
            >
              {AVAILABLE_VOICES.map((v) => (
                <option key={v.id} value={v.id}>
                  Voz: {v.label} ({v.tone})
                </option>
              ))}
            </select>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-sm font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Añadir</span>
            </button>
          </form>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {script.participants.map((p) => {
            const count = script.items.filter(
              (it) => it.type === 'spoken' && it.participantId === p.id
            ).length;
            const style = getParticipantStyle(p.colorKey, p.isUser);

            return (
              <div
                key={p.id}
                className={`p-4 flex flex-col md:flex-row md:items-center justify-between gap-3 ${
                  p.isUser ? 'bg-indigo-50/50' : ''
                }`}
              >
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <div
                    className={`w-9 h-9 rounded-lg flex items-center justify-center text-sm font-semibold shrink-0 ${style.avatarBg} ${style.avatarText}`}
                  >
                    {p.name.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <input
                      type="text"
                      defaultValue={p.name}
                      onBlur={(e) => {
                        const val = e.target.value.trim();
                        if (val && val !== p.name) {
                          void handleRenameParticipant(p.id, val);
                        }
                      }}
                      aria-label={`Nombre del participante ${p.name}`}
                      className="w-full max-w-xs px-2.5 py-1 text-sm font-medium text-slate-900 bg-transparent border border-transparent hover:border-slate-200 focus:bg-white focus:border-indigo-400 rounded-md focus:outline-none"
                    />
                    <p className="px-2.5 text-xs text-slate-500 tabular-nums">
                      {count} {count === 1 ? 'intervención' : 'intervenciones'}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2.5">
                  <select
                    value={p.voice}
                    onChange={(e) =>
                      void handleVoiceChange(p.id, e.target.value as VoiceName)
                    }
                    aria-label={`Voz asignada a ${p.name}`}
                    className="px-3 py-2 text-xs font-medium bg-white border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  >
                    {AVAILABLE_VOICES.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label} · {v.tone}
                      </option>
                    ))}
                  </select>

                  <button
                    type="button"
                    aria-pressed={p.isUser}
                    onClick={() => void handleSetUser(p.id)}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[40px] text-xs font-medium rounded-lg border transition-colors whitespace-nowrap ${
                      p.isUser
                        ? 'bg-indigo-600 text-white border-indigo-600'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>{p.isUser ? 'Soy yo (Activo)' : 'Marcar como yo'}</span>
                  </button>

                  {script.participants.length > 1 && (
                    <button
                      type="button"
                      onClick={() => void handleDeleteParticipant(p.id)}
                      aria-label={`Eliminar participante ${p.name}`}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Ordered interventions verification & manual correction */}
      <section aria-labelledby="interventions-heading" className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <h2
              id="interventions-heading"
              className="text-base font-semibold text-slate-900"
            >
              Intervenciones en orden original
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Comprueba o reasigna cualquier intervención. Los saltos de línea internos pertenecen a la misma unidad.
            </p>
          </div>
        </div>

        <div className="space-y-3">
          {script.items.map((item, idx) => {
            if (item.type === 'non_script') {
              return (
                <div
                  key={item.id}
                  className="px-4 py-3 bg-slate-100/70 border border-dashed border-slate-300 rounded-xl space-y-2"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-slate-500">
                      <FileX2 className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                      <span className="font-medium text-slate-600">
                        No es guion · Excluido del audio
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void handleMarkNonScript(item, false)}
                        className="px-2.5 py-1 text-xs font-medium text-indigo-700 bg-white border border-indigo-200 rounded-md hover:bg-indigo-50"
                      >
                        Incluir en guion
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteItem(item.id)}
                        aria-label={`Eliminar bloque excluido ${idx + 1}`}
                        className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-sm leading-relaxed text-slate-700 whitespace-pre-line">
                    {item.text}
                  </p>
                </div>
              );
            }

            if (item.type === 'marker') {
              return (
                <div
                  key={item.id}
                  className="px-4 py-3 bg-slate-100/80 border border-slate-200 rounded-xl flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5">
                    <Bell className="w-4 h-4 text-amber-600 shrink-0" />
                    <span className="font-mono text-sm font-medium text-slate-900">
                      {item.markerLabel ?? item.text}
                    </span>
                    <span className="text-xs text-slate-500">
                      · Pitido separador (no se pronuncia)
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleItemType(item)}
                      className="px-2.5 py-1.5 text-xs font-medium text-slate-600 bg-white border border-slate-200 rounded-lg hover:bg-slate-50"
                    >
                      Convertir a texto hablado
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteItem(item.id)}
                      aria-label={`Eliminar marcador ${item.text}`}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            }

            const speaker = item.participantId
              ? partMap.get(item.participantId)
              : undefined;
            const isUser = speaker?.isUser === true;
            const style = getParticipantStyle(speaker?.colorKey, isUser);
            const nextIsSpoken = script.items[idx + 1]?.type === 'spoken';
            const hasMultipleLines = item.text.includes('\n');
            const isEditing = editingItemId === item.id;

            return (
              <div
                key={item.id}
                className={`p-4 rounded-xl border transition-colors ${
                  isUser
                    ? 'bg-indigo-50/75 border-indigo-200'
                    : 'bg-white border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                  <div className="flex items-center gap-2.5">
                    <span className="font-mono text-xs text-slate-400 tabular-nums">
                      #{idx + 1}
                    </span>
                    <select
                      value={item.participantId ?? ''}
                      onChange={(e) =>
                        void handleAssignItemParticipant(
                          item.id,
                          e.target.value
                        )
                      }
                      aria-label={`Participante de la intervención ${idx + 1}`}
                      className={`px-2.5 py-1 text-xs font-semibold rounded-md border focus:outline-none focus:ring-2 focus:ring-indigo-500 ${
                        isUser
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : `${style.cardBg} ${style.nameText} ${style.cardBorder}`
                      }`}
                    >
                      {script.participants.map((p) => (
                        <option
                          key={p.id}
                          value={p.id}
                          className="bg-white text-slate-900"
                        >
                          {p.name}
                          {p.isUser ? ' (Tú)' : ''}
                        </option>
                      ))}
                    </select>
                    {isUser && (
                      <span className="text-xs font-medium text-indigo-700">
                        Tu intervención
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    {hasMultipleLines && (
                      <button
                        type="button"
                        onClick={() => void handleSplitOnBlankOrNewline(idx)}
                        title="Dividir primera línea como intervención separada"
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                      >
                        <Scissors className="w-3 h-3" />
                        <span>Dividir</span>
                      </button>
                    )}
                    {nextIsSpoken && (
                      <button
                        type="button"
                        onClick={() => void handleMergeWithNext(idx)}
                        title="Unir con la intervención siguiente"
                        className="inline-flex items-center gap-1 px-2.5 py-1 text-xs text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                      >
                        <GitMerge className="w-3 h-3" />
                        <span>Unir siguiente</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleToggleItemType(item)}
                      className="px-2.5 py-1 text-xs text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                    >
                      Marcar como pitido
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleMarkNonScript(item, true)}
                      className="px-2.5 py-1 text-xs text-slate-600 bg-white border border-slate-200 rounded-md hover:bg-slate-50"
                    >
                      No es guion
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDeleteItem(item.id)}
                      aria-label={`Eliminar intervención ${idx + 1}`}
                      className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {isEditing ? (
                  <div className="space-y-2">
                    <textarea
                      rows={Math.max(2, item.text.split('\n').length)}
                      value={draftItemText}
                      onChange={(e) => setDraftItemText(e.target.value)}
                      className="w-full px-3 py-2 text-sm text-slate-900 bg-white border border-indigo-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <div className="flex items-center gap-2 justify-end">
                      <button
                        type="button"
                        onClick={() => setEditingItemId(null)}
                        className="px-3 py-1.5 text-xs text-slate-600 bg-white border border-slate-200 rounded-md"
                      >
                        Cancelar
                      </button>
                      <button
                        type="button"
                        onClick={() => void commitItemText(item.id)}
                        className="px-3 py-1.5 text-xs font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
                      >
                        Guardar texto
                      </button>
                    </div>
                  </div>
                ) : (
                  <div
                    onDoubleClick={() => {
                      setEditingItemId(item.id);
                      setDraftItemText(item.text);
                    }}
                    className="group flex items-start justify-between gap-3"
                  >
                    <p className="text-[15px] leading-relaxed text-slate-900 whitespace-pre-line">
                      {item.text}
                    </p>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingItemId(item.id);
                        setDraftItemText(item.text);
                      }}
                      className="text-xs text-slate-400 hover:text-indigo-600 shrink-0 px-2 py-1 rounded hover:bg-white"
                    >
                      Editar
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
