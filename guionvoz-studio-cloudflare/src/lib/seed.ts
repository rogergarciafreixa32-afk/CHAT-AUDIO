import { parseScriptText } from '../shared/scriptParser';
import type { ScriptDocument } from '../shared/types';
import { buildDeterministicReducedItems } from './reducer';

export function buildSeedScripts(): ScriptDocument[] {
  const now = new Date().toISOString();

  const raw1 = `[Intro]
Entrevistador: Bienvenido a la sesión técnica de hoy.
Antes de revisar los diagramas, cuéntanos brevemente tu enfoque principal para sistemas de baja latencia.

Yo: Muchas gracias por la invitación.
Mi enfoque parte de medir la latencia de extremo a extremo desde el primer prototipo, evitando optimizaciones prematuras.
Primero priorizo una arquitectura limpia con caché determinista y separación clara entre lectura y escritura.

[Bloque 1: Resiliencia]
Entrevistador: Excelente punto.
¿Cómo manejas los picos de tráfico cuando un servicio externo responde lento?

Yo: Aplico límites de tiempo estrictos con reintentos exponenciales acotados.
Además, desacople las tareas pesadas mediante colas asíncronas para que la interfaz responda siempre en milisegundos.

[Cierre]
Entrevistador: Queda muy claro. Pasemos a la revisión práctica.`;

  const parsed1 = parseScriptText(raw1, { bracketMode: 'markers' });
  // Ensure "Yo" is marked as user and voices are distinct
  for (const p of parsed1.participants) {
    if (p.name.toLowerCase() === 'entrevistador') {
      p.isUser = false;
      p.voice = 'Charon';
    } else {
      p.isUser = true;
      p.voice = 'Kore';
    }
  }
  const userSet1 = new Set(
    parsed1.participants.filter((p) => p.isUser).map((p) => p.id)
  );

  const raw2 = `[Scene 1]
Moderator: Good morning everyone. Let's open our quarterly product alignment review.
Sarah, could you summarize the mobile adoption numbers first?

Sarah: Sure thing. Mobile practice sessions grew forty-two percent this quarter, driven mostly by iPhone Safari commuters.

Alex: That matches what we heard in user interviews.
People want to rehearse their lines on the train with clear pacing.
When their own speaking turns play slightly slower while the rest stays at normal speed, retention improves dramatically.

[Transition]
Moderator: Great insight, Alex. Let's review the next milestone.`;

  const parsed2 = parseScriptText(raw2, { bracketMode: 'markers' });
  for (const p of parsed2.participants) {
    if (p.name.toLowerCase() === 'alex') {
      p.isUser = true;
      p.voice = 'Puck';
    } else if (p.name.toLowerCase() === 'sarah') {
      p.isUser = false;
      p.voice = 'Zephyr';
    } else {
      p.isUser = false;
      p.voice = 'Charon';
    }
  }
  const userSet2 = new Set(
    parsed2.participants.filter((p) => p.isUser).map((p) => p.id)
  );

  return [
    {
      id: 'script_demo_entrevista',
      title: 'Entrevista Técnica — Arquitectura y Latencia',
      sourceFormat: 'demo',
      rawText: raw1,
      participants: parsed1.participants,
      items: parsed1.items,
      reducedNarrative: {
        scope: 'full_reduced',
        level: 'balanced',
        preserveMarkers: true,
        items: buildDeterministicReducedItems(
          parsed1.items,
          userSet1,
          'full_reduced',
          'balanced',
          true
        ),
        lastGeneratedAt: now,
      },
      createdAt: now,
      updatedAt: now,
    },
    {
      id: 'script_demo_product_qa',
      title: 'Product Alignment — Q&A Rehearsal',
      sourceFormat: 'demo',
      rawText: raw2,
      participants: parsed2.participants,
      items: parsed2.items,
      reducedNarrative: {
        scope: 'user_full_others_reduced',
        level: 'balanced',
        preserveMarkers: true,
        items: buildDeterministicReducedItems(
          parsed2.items,
          userSet2,
          'user_full_others_reduced',
          'balanced',
          true
        ),
        lastGeneratedAt: now,
      },
      createdAt: now,
      updatedAt: now,
    },
  ];
}
