import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeWavBuffer, SAMPLE_RATE } from './audioDsp';
import { buildTracksForMode } from './audioModes';
import {
  mergeWithNextItem,
  parseMultiScriptDocument,
  parseScriptText,
} from './scriptParser';

test('identifies multi-speaker turns, preserves multi-line interventions, and detects bracket markers without inventing text', () => {
  const sample = `[Zen 1]
Elena: Welcome to the architectural review.
We have two critical topics to cover today.

Yo: Thank you, Elena.
First, let's verify our latency metrics.
Second, let's check mobile playback.

[Transition]
Elena: Sounds great. [Pause] Let's begin with latency.`;

  const parsed = parseScriptText(sample, { bracketMode: 'markers' });

  assert.equal(parsed.participants.length, 2);
  assert.equal(parsed.participants[0].name, 'Elena');
  assert.equal(parsed.participants[1].name, 'Yo');
  assert.equal(parsed.participants[1].isUser, true);
  assert.equal(parsed.participants[0].isUser, false);

  assert.equal(parsed.items.length, 7);
  assert.equal(parsed.items[0].type, 'marker');
  assert.equal(parsed.items[0].markerLabel, '[Zen 1]');

  assert.equal(parsed.items[1].type, 'spoken');
  assert.equal(
    parsed.items[1].text,
    'Welcome to the architectural review.\nWe have two critical topics to cover today.'
  );

  assert.equal(parsed.items[2].type, 'spoken');
  assert.equal(parsed.items[2].participantId, parsed.participants[1].id);
  assert.equal(
    parsed.items[2].text,
    "Thank you, Elena.\nFirst, let's verify our latency metrics.\nSecond, let's check mobile playback."
  );

  assert.equal(parsed.items[3].type, 'marker');
  assert.equal(parsed.items[3].markerLabel, '[Transition]');
  assert.equal(parsed.items[4].text, 'Sounds great.');
  assert.equal(parsed.items[5].type, 'marker');
  assert.equal(parsed.items[5].markerLabel, '[Pause]');
  assert.equal(parsed.items[6].text, "Let's begin with latency.");
});

test('keeps multi-paragraph continuation belonging to same speaker when blank line separates paragraphs', () => {
  const sample = `MODERATOR
First paragraph of the moderator's introduction.

Second paragraph of the exact same moderator intervention.

CANDIDATE
My response starts here.`;

  const parsed = parseScriptText(sample);
  assert.equal(parsed.participants.length, 2);
  assert.equal(parsed.items.length, 2);
  assert.ok(parsed.items[0].text.includes('First paragraph'));
  assert.ok(parsed.items[0].text.includes('Second paragraph'));
  assert.equal(parsed.items[1].text, 'My response starts here.');
});

test('mergeWithNextItem combines two consecutive spoken items cleanly', () => {
  const parsed = parseScriptText('Ana: Line one\nAna: Line two');
  assert.equal(parsed.items.length, 2);
  const merged = mergeWithNextItem(parsed.items, 0);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].text, 'Line one\nLine two');
});

test('separates instructions, metadata, page numbers, and notes as non_script and excludes them from audio tracks', async () => {
  const docWithProse = `Cuadernillo Oficial de Speaking B2
Instrucciones: Lee el diálogo en voz alta con fluidez.
Nivel: B2
Contexto: Atención al cliente en hotel.

Recepcionista: Buenas tardes, ¿en qué puedo ayudarle?
Yo: Hola, tengo una reserva a nombre de García.

Notas para el estudiante:
- Usa fórmulas de cortesía.
- Cuida la entonación final.

Página 1 de 4`;

  const parsed = parseScriptText(docWithProse);

  // Only Recepcionista and Yo should be detected as participants (NOT Instrucciones, Nivel, Contexto, Notas para el estudiante)
  assert.deepEqual(
    parsed.participants.map((p) => p.name),
    ['Recepcionista', 'Yo']
  );

  const spoken = parsed.items.filter((i) => i.type === 'spoken');
  const nonScript = parsed.items.filter((i) => i.type === 'non_script');

  assert.equal(spoken.length, 2);
  assert.equal(spoken[0].text, 'Buenas tardes, ¿en qué puedo ayudarle?');
  assert.equal(spoken[1].text, 'Hola, tengo una reserva a nombre de García.');
  assert.ok(nonScript.length >= 2);

  // Verify Mode A excludes all non_script blocks
  const dummySamples = new Int16Array(Math.round(0.4 * SAMPLE_RATE));
  const dummyWav = encodeWavBuffer(dummySamples, SAMPLE_RATE);

  const modeATracks = await buildTracksForMode({
    mode: 'all',
    speed: 1,
    participants: parsed.participants,
    items: parsed.items,
    reducedNarrative: {
      scope: 'full_reduced',
      level: 'balanced',
      preserveMarkers: true,
      items: [],
    },
    resolveClipWav: async () => dummyWav,
  });

  assert.equal(modeATracks.length, 1);
  assert.equal(modeATracks[0].segments.length, 2);
  assert.ok(modeATracks[0].segments.every((seg) => seg.type !== 'non_script'));
});

test('splits a single document containing 4 distinct scripts into 4 independent candidates', () => {
  const fourScriptsDoc = `MATERIAL DE PRÁCTICA ORAL — 4 ESCENARIOS

Guion 1: En el aeropuerto
Instrucciones: Practica el embarque.
Agente: Su pasaporte, por favor.
Yo: Aquí lo tiene, voy en el vuelo de las diez.

Guion 2: Consulta médica
Contexto: Revisión general.
Doctora: ¿Desde cuándo tiene fiebre?
Yo: Empezó ayer por la tarde.

Guion 3: Entrevista técnica
Entrevistador: Háblame de tu último proyecto.
Yo: Diseñé la API de audio en tiempo real.

Guion 4: Debate sobre movilidad
Moderador: ¿Qué opinas del transporte eléctrico?
Yo: Reduce el ruido urbano y mejora la calidad del aire.`;

  const candidates = parseMultiScriptDocument(
    fourScriptsDoc,
    'Cuadernillo',
    'pdf'
  );

  assert.equal(candidates.length, 4);
  assert.equal(candidates[0].title, 'Guion 1: En el aeropuerto');
  assert.equal(candidates[1].title, 'Guion 2: Consulta médica');
  assert.equal(candidates[2].title, 'Guion 3: Entrevista técnica');
  assert.equal(candidates[3].title, 'Guion 4: Debate sobre movilidad');

  assert.deepEqual(
    candidates[0].participants.map((p) => p.name),
    ['Agente', 'Yo']
  );
  assert.deepEqual(
    candidates[1].participants.map((p) => p.name),
    ['Doctora', 'Yo']
  );
  assert.deepEqual(
    candidates[2].participants.map((p) => p.name),
    ['Entrevistador', 'Yo']
  );
  assert.deepEqual(
    candidates[3].participants.map((p) => p.name),
    ['Moderador', 'Yo']
  );

  assert.ok(candidates[0].items.some((i) => i.type === 'non_script'));
  assert.equal(
    candidates[0].items.filter((i) => i.type === 'spoken').length,
    2
  );
  assert.equal(
    candidates[3].items.filter((i) => i.type === 'spoken').length,
    2
  );
});

test('does not mistake ALL-CAPS cover titles with em-dashes for speakers or phantom 5th scripts', () => {
  const sampleDoc = `CUADERNILLO DE EXAMEN ORAL — NIVEL B2
Instrucciones generales: Lee el contexto antes de empezar. No memorices las notas de evaluación.

Escenario 1: Reserva en restaurante
Contexto: El cliente llama para cambiar una reserva de mesa.
Recepcionista: Restaurante El Mirador, ¿dígame?
Yo: Buenas tardes, llamaba para adelantar mi reserva de las nueve a las ocho.

Escenario 2: Visita al médico
Duración: 2 minutos.
Doctora: ¿Desde cuándo siente molestias en la garganta?
Yo: Empecé el martes por la noche y tengo algo de tos.

Escenario 3: Entrevista de trabajo
Entrevistador: ¿Cómo priorizas tareas cuando hay plazos ajustados?
Yo: Divido el trabajo por impacto y comunico riesgos desde el primer día.

Escenario 4: Debate urbano
Moderador: ¿Debería peatonalizarse todo el centro histórico?
Yo: Sí, mejora la calidad del aire y favorece al comercio local.`;

  const candidates = parseMultiScriptDocument(sampleDoc, 'Examen', 'pdf');
  assert.equal(candidates.length, 4);
  assert.equal(candidates[0].title, 'Escenario 1: Reserva en restaurante');
  assert.ok(
    candidates[0].items.some(
      (i) => i.type === 'non_script' && i.text.includes('CUADERNILLO DE EXAMEN ORAL')
    )
  );
  assert.deepEqual(
    candidates[0].participants.map((p) => p.name),
    ['Recepcionista', 'Yo']
  );
});

test('includes standalone, multi-line, and inline [...] texts as spoken script by default', () => {
  const docWithBrackets = `Guion 1: Presentación oral
Instrucciones: Lee todo el diálogo con claridad.

[Buenos días a todos. Hoy presentaré nuestra propuesta de movilidad sostenible.]

Moderador: Gracias. ¿Qué medidas priorizas en [la primera fase del proyecto]?
Yo: Priorizo el transporte público eléctrico.
[Además, podemos ampliar la red de carriles bici
en los barrios con mayor tráfico diario.]`;

  const candidates = parseMultiScriptDocument(docWithBrackets, 'Demo', 'txt');
  assert.equal(candidates.length, 1);
  const items = candidates[0].items;

  // No item should be converted into a beep marker by default
  assert.equal(items.filter((i) => i.type === 'marker').length, 0);

  const spoken = items.filter((i) => i.type === 'spoken');
  const nonScript = items.filter((i) => i.type === 'non_script');

  assert.equal(nonScript.length, 1);
  assert.ok(nonScript[0].text.includes('Instrucciones:'));

  // All 4 blocks including standalone [...], inline [...], and multi-line [...] must be spoken
  assert.equal(spoken.length, 4);
  assert.ok(spoken[0].text.includes('[Buenos días a todos.'));
  assert.ok(spoken[1].text.includes('[la primera fase del proyecto]'));
  assert.ok(spoken[3].text.includes('[Además, podemos ampliar la red de carriles bici'));
  assert.ok(spoken[3].text.includes('en los barrios con mayor tráfico diario.]'));
});



