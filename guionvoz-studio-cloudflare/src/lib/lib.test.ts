import test from 'node:test';
import assert from 'node:assert/strict';
import 'fake-indexeddb/auto';

// Minimal browser globals used by settings.ts
(globalThis as unknown as { window: EventTarget }).window = new EventTarget();

const { extractDocumentTextFromBytes } = await import('./documentExtractor');
const { buildDeterministicReducedItems } = await import('./reducer');
const { buildSeedScripts } = await import('./seed');
const db = await import('./db');
const settings = await import('./settings');
const gemini = await import('./gemini');
const { parseScriptText } = await import('../shared/scriptParser');
const { persistAudioResult } = await import('./audioBuilder');
const api = await import('../utils/api');

const enc = (s: string) => new TextEncoder().encode(s);

test('extractor handles TXT/MD and rejects unsupported formats', async () => {
  const txt = await extractDocumentTextFromBytes(enc('Ana: Hola\nYo: ¿Qué tal?'), 'mi_guion_demo.txt');
  assert.equal(txt.sourceFormat, 'txt');
  assert.equal(txt.suggestedTitle, 'mi guion demo');
  const md = await extractDocumentTextFromBytes(enc('### Ana\nHola'), 'g.md');
  assert.equal(md.sourceFormat, 'md');
  await assert.rejects(() => extractDocumentTextFromBytes(enc('abc'), 'file.exe'), /Formato no compatible/);
});

test('deterministic reducer keeps markers and drops other speakers for user_only', () => {
  const parsed = parseScriptText(
    '[Scene 1]\nHost: First sentence. Second sentence. Third sentence.\nYo: My first point. My second point. My third point.',
    { bracketMode: 'markers' }
  );
  const userSet = new Set(parsed.participants.filter((p) => p.isUser).map((p) => p.id));
  const reduced = buildDeterministicReducedItems(parsed.items, userSet, 'user_only', 'essential', true);
  assert.equal(reduced.length, 2);
  assert.equal(reduced[0].type, 'marker');
  assert.ok(reduced[1].text.includes('My first point.'));
});

test('each script owns its audio: switching scripts never loses it, deleting one keeps the other', async () => {
  const [a, b] = buildSeedScripts();
  await db.dbPutScript(a);
  await db.dbPutScript(b);

  const mkResult = (scriptId: string, trackId: string) => ({
    scriptId,
    mode: 'all' as const,
    speed: 1 as const,
    engineUsed: 'gemini_tts' as const,
    generatedAt: new Date().toISOString(),
    tracks: [{ trackId, title: 't', audioUrl: `idb:${trackId}`, duration: 1, segments: [] }],
  });

  await db.dbPutAudio(a.id, 'trackA', new Blob(['AAAA']));
  await db.dbPutAudio(b.id, 'trackB', new Blob(['BBBB']));
  await persistAudioResult(a.id, mkResult(a.id, 'trackA'));
  await persistAudioResult(b.id, mkResult(b.id, 'trackB'));

  // "Switch" scripts: both still hold their own audio
  const ra = await db.dbGetScript(a.id);
  const rb = await db.dbGetScript(b.id);
  assert.equal(ra?.generatedAudio?.['all_1']?.tracks[0].trackId, 'trackA');
  assert.equal(rb?.generatedAudio?.['all_1']?.tracks[0].trackId, 'trackB');
  assert.ok(await db.dbGetAudio(a.id, 'trackA'));
  assert.equal(await db.dbGetAudio(a.id, 'trackB'), null); // not shared across scripts

  // A stale UI copy saved by the client must NOT wipe stored audio
  await api.saveScript({ ...ra!, title: 'Renombrado', generatedAudio: {} });
  const afterEdit = await db.dbGetScript(a.id);
  assert.equal(afterEdit?.title, 'Renombrado');
  assert.ok(afterEdit?.generatedAudio?.['all_1']);

  // Regenerating replaces the old blob
  await db.dbPutAudio(a.id, 'trackA2', new Blob(['A2']));
  await persistAudioResult(a.id, mkResult(a.id, 'trackA2'));
  assert.equal(await db.dbGetAudio(a.id, 'trackA'), null);
  assert.ok(await db.dbGetAudio(a.id, 'trackA2'));

  // Deleting script A removes its audio only
  await api.deleteScript(a.id);
  assert.equal(await db.dbGetAudio(a.id, 'trackA2'), null);
  assert.ok(await db.dbGetAudio(b.id, 'trackB'));
});

test('API key rotation: quota on key 1 → key 2 is used and becomes active', async () => {
  settings.clearAllApiKeys();
  const k1 = settings.addApiKey('AIzaKEY_ONE_xxxxxxxxxxxx', 'Uno');
  const k2 = settings.addApiKey('AIzaKEY_TWO_xxxxxxxxxxxx', 'Dos');
  assert.equal(settings.getApiKeyState().activeId, k1.id);

  const used: string[] = [];
  const result = await gemini.withGeminiKey(async (ai) => {
    const key = (ai as unknown as { apiClient: { clientOptions: { apiKey: string } } }).apiClient.clientOptions.apiKey;
    used.push(key);
    if (key.includes('ONE')) throw new Error('429 RESOURCE_EXHAUSTED');
    return 'ok';
  });

  assert.equal(result, 'ok');
  assert.equal(used.length, 2);
  const state = settings.getApiKeyState();
  assert.equal(state.activeId, k2.id);
  assert.equal(state.keys.find((k) => k.id === k1.id)?.status, 'quota');
});

test('API key rotation: all keys exhausted → QUOTA_EXHAUSTED; no keys → API_KEY_MISSING', async () => {
  await assert.rejects(
    () => gemini.withGeminiKey(async () => { throw new Error('429'); }),
    (e: { code?: string }) => e.code === 'QUOTA_EXHAUSTED'
  );
  settings.clearAllApiKeys();
  await assert.rejects(
    () => gemini.withGeminiKey(async () => 'x'),
    (e: { code?: string }) => e.code === 'API_KEY_MISSING'
  );
});
