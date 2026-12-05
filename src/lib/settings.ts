/**
 * Browser-side settings: Google AI (Gemini) API keys + UI progress.
 *
 * The keys live ONLY in this browser's localStorage. They are never part of the
 * build, never committed, and never sent anywhere except to Google's API.
 */
import { useSyncExternalStore } from 'react';
import { randomId } from './bytes';
import type { AudioEnginePreference, AudioMode, SpeedRate } from '../shared/types';

// ---------------------------------------------------------------------------
// tiny safe localStorage wrapper (falls back to memory if blocked)
// ---------------------------------------------------------------------------

const memoryStore = new Map<string, string>();

function lsGet(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return memoryStore.get(key) ?? null;
  }
}

function lsSet(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    memoryStore.set(key, value);
  }
}

function lsGetJson<T>(key: string, fallback: T): T {
  const raw = lsGet(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// ---------------------------------------------------------------------------
// API keys
// ---------------------------------------------------------------------------

export interface ApiKeyEntry {
  id: string;
  label: string;
  key: string;
  addedAt: number;
  /** Epoch ms until which this key is considered rate-limited (skipped if others work). */
  cooldownUntil?: number;
  /** Last known status shown in the UI. */
  status?: 'ok' | 'quota' | 'invalid';
  statusAt?: number;
}

interface ApiKeyState {
  keys: ApiKeyEntry[];
  activeId: string | null;
}

const KEYS_STORAGE = 'guionvoz.apiKeys.v1';
const KEYS_EVENT = 'guionvoz:keys-changed';

function isPlaceholder(key: string): boolean {
  return !key || key === 'MY_GEMINI_API_KEY';
}

function readKeyState(): ApiKeyState {
  const parsed = lsGetJson<ApiKeyState>(KEYS_STORAGE, { keys: [], activeId: null });
  const keys = Array.isArray(parsed.keys)
    ? parsed.keys.filter((k) => k && typeof k.key === 'string' && !isPlaceholder(k.key))
    : [];
  const activeId =
    parsed.activeId && keys.some((k) => k.id === parsed.activeId)
      ? parsed.activeId
      : (keys[0]?.id ?? null);
  return { keys, activeId };
}

// Snapshot caching so useSyncExternalStore gets a stable reference between changes.
let keySnapshot: ApiKeyState = readKeyState();

function writeKeyState(next: ApiKeyState): void {
  lsSet(KEYS_STORAGE, JSON.stringify(next));
  keySnapshot = readKeyState();
  window.dispatchEvent(new Event(KEYS_EVENT));
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === KEYS_STORAGE) {
      keySnapshot = readKeyState();
      window.dispatchEvent(new Event(KEYS_EVENT));
    }
  });
}

function subscribeKeys(cb: () => void): () => void {
  window.addEventListener(KEYS_EVENT, cb);
  return () => window.removeEventListener(KEYS_EVENT, cb);
}

export function getApiKeyState(): ApiKeyState {
  return keySnapshot;
}

export function useApiKeyState(): ApiKeyState {
  return useSyncExternalStore(subscribeKeys, getApiKeyState, getApiKeyState);
}

export function hasAnyApiKey(): boolean {
  return keySnapshot.keys.length > 0;
}

export function addApiKey(rawKey: string, label?: string): ApiKeyEntry {
  const key = rawKey.trim();
  if (!key || isPlaceholder(key)) {
    throw new Error('Pega una clave de API válida de Google AI Studio.');
  }
  if (keySnapshot.keys.some((k) => k.key === key)) {
    throw new Error('Esa clave ya está guardada.');
  }
  const entry: ApiKeyEntry = {
    id: `key_${randomId(4)}`,
    label: label?.trim() || `Clave ${keySnapshot.keys.length + 1}`,
    key,
    addedAt: Date.now(),
  };
  writeKeyState({
    keys: [...keySnapshot.keys, entry],
    activeId: keySnapshot.activeId ?? entry.id,
  });
  return entry;
}

export function removeApiKey(id: string): void {
  const keys = keySnapshot.keys.filter((k) => k.id !== id);
  writeKeyState({
    keys,
    activeId:
      keySnapshot.activeId === id ? (keys[0]?.id ?? null) : keySnapshot.activeId,
  });
}

export function renameApiKey(id: string, label: string): void {
  writeKeyState({
    ...keySnapshot,
    keys: keySnapshot.keys.map((k) =>
      k.id === id ? { ...k, label: label.trim() || k.label } : k
    ),
  });
}

export function setActiveApiKey(id: string): void {
  if (!keySnapshot.keys.some((k) => k.id === id)) return;
  writeKeyState({
    keys: keySnapshot.keys.map((k) =>
      k.id === id ? { ...k, cooldownUntil: undefined } : k
    ),
    activeId: id,
  });
}

export function updateApiKeyStatus(
  id: string,
  patch: Partial<Pick<ApiKeyEntry, 'status' | 'cooldownUntil'>>
): void {
  writeKeyState({
    ...keySnapshot,
    keys: keySnapshot.keys.map((k) =>
      k.id === id ? { ...k, ...patch, statusAt: Date.now() } : k
    ),
  });
}

export function clearAllApiKeys(): void {
  writeKeyState({ keys: [], activeId: null });
}

/**
 * Keys in the order they should be tried: the active key first, then the rest in the
 * order they were added; keys in cooldown (recently rate-limited) go last but are
 * never discarded, because a per-minute limit may already have reset.
 */
export function getKeysInTryOrder(now = Date.now()): ApiKeyEntry[] {
  const { keys, activeId } = keySnapshot;
  const sorted = [...keys].sort((a, b) => {
    if (a.id === activeId) return -1;
    if (b.id === activeId) return 1;
    return 0;
  });
  const ready = sorted.filter((k) => !k.cooldownUntil || k.cooldownUntil <= now);
  const cooling = sorted.filter((k) => k.cooldownUntil && k.cooldownUntil > now);
  return [...ready, ...cooling];
}

export function maskKey(key: string): string {
  if (key.length <= 10) return '••••••';
  return `${key.slice(0, 4)}••••••${key.slice(-4)}`;
}

// ---------------------------------------------------------------------------
// UI progress (what you were doing when you closed the app)
// ---------------------------------------------------------------------------

export type WorkspaceSectionPref = 'script' | 'studio';

export interface UiPrefs {
  activeScriptId: string | null;
  section: WorkspaceSectionPref;
  mode: AudioMode;
  speed: SpeedRate;
  enginePref: AudioEnginePreference;
}

const UI_STORAGE = 'guionvoz.ui.v1';

const DEFAULT_PREFS: UiPrefs = {
  activeScriptId: null,
  section: 'script',
  mode: 'all',
  speed: 1,
  enginePref: 'auto',
};

export function loadUiPrefs(): UiPrefs {
  return { ...DEFAULT_PREFS, ...lsGetJson<Partial<UiPrefs>>(UI_STORAGE, {}) };
}

export function saveUiPrefs(patch: Partial<UiPrefs>): void {
  lsSet(UI_STORAGE, JSON.stringify({ ...loadUiPrefs(), ...patch }));
}

/** Per script / mode / speed: which track and second you were at. */
export interface PlaybackProgress {
  trackId: string;
  time: number;
  updatedAt: number;
}

const PLAYBACK_STORAGE = 'guionvoz.playback.v1';
const MAX_PLAYBACK_ENTRIES = 300;

export const playbackKey = (scriptId: string, mode: AudioMode, speed: SpeedRate) =>
  `${scriptId}|${mode}|${speed}`;

export function loadPlaybackProgress(
  scriptId: string,
  mode: AudioMode,
  speed: SpeedRate
): PlaybackProgress | null {
  const all = lsGetJson<Record<string, PlaybackProgress>>(PLAYBACK_STORAGE, {});
  return all[playbackKey(scriptId, mode, speed)] ?? null;
}

export function savePlaybackProgress(
  scriptId: string,
  mode: AudioMode,
  speed: SpeedRate,
  progress: Omit<PlaybackProgress, 'updatedAt'>
): void {
  const all = lsGetJson<Record<string, PlaybackProgress>>(PLAYBACK_STORAGE, {});
  all[playbackKey(scriptId, mode, speed)] = { ...progress, updatedAt: Date.now() };
  const entries = Object.entries(all);
  if (entries.length > MAX_PLAYBACK_ENTRIES) {
    entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
    lsSet(PLAYBACK_STORAGE, JSON.stringify(Object.fromEntries(entries.slice(0, MAX_PLAYBACK_ENTRIES))));
    return;
  }
  lsSet(PLAYBACK_STORAGE, JSON.stringify(all));
}

export function clearPlaybackProgressForScript(scriptId: string): void {
  const all = lsGetJson<Record<string, PlaybackProgress>>(PLAYBACK_STORAGE, {});
  const next = Object.fromEntries(
    Object.entries(all).filter(([k]) => !k.startsWith(`${scriptId}|`))
  );
  lsSet(PLAYBACK_STORAGE, JSON.stringify(next));
}
