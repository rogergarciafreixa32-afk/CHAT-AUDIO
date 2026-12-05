import type {
  AnalyzedScriptCandidate,
  BracketMode,
  Participant,
  ParticipantColorKey,
  ScriptItem,
  ScriptSourceFormat,
  VoiceName,
} from './types';

export interface ParseScriptOptions {
  bracketMode?: BracketMode;
}

const COLOR_CYCLE: ParticipantColorKey[] = [
  'emerald',
  'amber',
  'rose',
  'sky',
  'violet',
];

const VOICE_CYCLE: VoiceName[] = [
  'Kore',
  'Puck',
  'Charon',
  'Zephyr',
  'Fenrir',
];

const USER_HINT_NAMES = new Set([
  'yo',
  'me',
  'user',
  'usuario',
  'tu',
  'tú',
  'candidate',
  'candidato',
  'candidata',
  'student',
  'alumno',
  'alumna',
  'speaker b',
  'participante 1',
]);

/**
 * Labels that frequently appear with colons in study documents, rubrics, and
 * PDF/DOCX briefs, which are metadata or instructions rather than spoken dialogue.
 */
const NON_SCRIPT_LABEL_SET = new Set([
  'instrucciones',
  'instrucción',
  'instructions',
  'instruction',
  'contexto',
  'context',
  'situación',
  'situation',
  'objetivo',
  'objetivos',
  'objective',
  'objectives',
  'duración',
  'duration',
  'tiempo',
  'time',
  'nivel',
  'level',
  'fecha',
  'date',
  'autor',
  'author',
  'nota',
  'notas',
  'note',
  'notes',
  'aviso',
  'observación',
  'observaciones',
  'vocabulario',
  'vocabulary',
  'expresiones clave',
  'key vocabulary',
  'key phrases',
  'frases útiles',
  'useful phrases',
  'tips',
  'consejos',
  'resumen',
  'summary',
  'descripción',
  'description',
  'participantes',
  'participants',
  'personajes',
  'characters',
  'roles',
  'tema',
  'topic',
  'título',
  'title',
  'subtítulo',
  'subtitle',
  'criterios',
  'criteria',
  'rúbrica',
  'rubric',
  'evaluación',
  'evaluation',
  'bibliografía',
  'referencias',
  'anexo',
  'comentario',
  'comentarios',
  'pistas',
  'hints',
  'solución',
  'respuesta modelo',
  'fin',
  'end',
]);

const NON_SCRIPT_PREFIX_RE =
  /^(?:instrucci[oó]n(?:es)?|contexto|situaci[oó]n|objetivos?|duraci[oó]n|nivel|notas?|observaci[oó]n(?:es)?|vocabulario|expresiones\s+clave|frases\s+[uú]tiles|consejos|resumen|descripci[oó]n|participantes|personajes|criterios|r[uú]brica|evaluaci[oó]n|preguntas?\s+de|respuestas?\s+modelo|pistas?|comentarios?|temas?|t[ií]tulos?|subt[ií]tulos?|gu[ií]a\s+de|fin\s+del?|cuadernillo|material|documento|manual|examen|prueba|m[oó]dulo|curso|portada|instructions?|context|situation|objectives?|duration|level|notes?|vocabulary|key\s+phrases|useful\s+phrases|summary|description|participants?|characters?|criteria|rubric|evaluation|tips?|hints?|comments?|topic|title|guide|workbook|exam|module|end\s+of)\b/i;

// Matches script boundary headings inside multi-script files
// Examples: "Guion 1", "GUION 2: En el aeropuerto", "Script 3", "# Diálogo 1", "Situación 4: Clínica"
const SCRIPT_BOUNDARY_RE =
  /^\s*(?:#{1,3}\s*)?(?:[-=*]{2,}\s*)?(?:\*{0,2})(guion|guión|script|diálogo|dialogo|dialogue|conversación|conversacion|conversation|roleplay|role-play|escena|escenario|scenario|situación|situacion|situation|speaking|caso|case|parte|part|ejercicio|exercise|actividad|activity|práctica|practica|practice|tema|topic|unidad|unit|modelo|ejemplo|example|sección|seccion|section|task|test|bloque\s+guion)\s+(?:#?\s*\d+|[IVXLCDM]+\b|[A-D](?=\s*(?:[:.\-–—]|$)))(?:\s*[:.\-–—]\s*(.*))?(?:\*{0,2})(?:\s*[-=*]{2,})?\s*$/i;

const MARKDOWN_H1_RE = /^\s*#\s+(.+?)\s*$/;
const HORIZONTAL_RULE_RE = /^\s*(?:-{3,}|={3,}|\*{3,})\s*$/;
const PAGE_NUMBER_RE = /^\s*(?:página|pagina|page|pág\.?|p\.)\s*\d+(?:\s*(?:de|of|\/)\s*\d+)?\s*$/i;
const BARE_NUMBER_RE = /^\s*\d{1,3}\s*$/;
const BULLET_LIST_RE = /^\s*(?:[-•*]|\d+[.)])\s+(.+)$/;

const STANDALONE_MARKER_RE = /^\s*(\[[^\]\n]{1,80}\])\s*$/;
const COLON_SPEAKER_RE =
  /^\s*(?:[-•]\s+)?(\*{0,2}[A-Za-zÁÉÍÓÚáéíóúÑñÜü][A-Za-zÁÉÍÓÚáéíóúÑñÜü0-9 .'\-()]{0,46}\*{0,2})\s*:\s*(.*)$/;
const DASH_SPEAKER_RE =
  /^\s*([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9 .'\-]{1,30})\s+[—–-]\s+(.+)$/;
const MD_HEADING_SPEAKER_RE =
  /^\s*#{2,4}\s+([A-Za-zÁÉÍÓÚáéíóúÑñÜü][A-Za-zÁÉÍÓÚáéíóúÑñÜü0-9 .'\-()]{0,42})\s*$/;
const ALL_CAPS_HEADER_RE =
  /^\s*([A-ZÁÉÍÓÚÑ][A-ZÁÉÍÓÚÑ0-9 .'\-()]{1,36})\s*$/;

export interface ParseScriptResult {
  participants: Participant[];
  items: ScriptItem[];
}

function makeId(prefix: string, index: number): string {
  return `${prefix}_${index}_${Math.random().toString(36).slice(2, 7)}`;
}

function normalizeSpeakerKey(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

function cleanSpeakerName(raw: string): string {
  return raw
    .trim()
    .replace(/^\*+|\*+$/g, '')
    .replace(/^[-•\d.)\s]+/, (m) => (/^[-•]\s+$/.test(m) ? '' : m))
    .replace(/\s+/g, ' ')
    .trim();
}

function isNonScriptLabel(cleanedName: string): boolean {
  const key = normalizeSpeakerKey(cleanedName).replace(/\s*\([^)]*\)$/, '');
  if (NON_SCRIPT_LABEL_SET.has(key)) return true;
  // Allow numbered speaker names like "Participante 1" or "Speaker A" while catching headers like "Notas del estudiante"
  if (/^(?:participante|participant|speaker|hablante|alumno|alumna|student|candidato|candidata|candidate)\s+(?:\d+|[a-z])$/i.test(key)) {
    return false;
  }
  return NON_SCRIPT_PREFIX_RE.test(key);
}

function isLikelySpeakerName(candidate: string): boolean {
  const cleaned = cleanSpeakerName(candidate);
  if (!cleaned || cleaned.length > 48) return false;
  if (/^https?$/i.test(cleaned)) return false;
  if (/^\d+$/.test(cleaned)) return false;
  if (!/[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ]/.test(cleaned)) return false;
  if (isNonScriptLabel(cleaned)) return false;
  const words = cleaned.split(/\s+/);
  if (words.length > 5) return false;
  if (/[.!?;,"“”]/.test(cleaned)) return false;
  return true;
}

interface LineMatch {
  kind:
    | 'standalone_marker'
    | 'non_script_line'
    | 'speaker_with_text'
    | 'speaker_header'
    | 'continuation';
  speakerName?: string;
  text?: string;
  markerLabel?: string;
}

function countBracketsDelta(line: string): number {
  let delta = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '[') delta++;
    else if (line[i] === ']') delta--;
  }
  return delta;
}

function lineHasBracketSpan(line: string): boolean {
  return /\[[^\]\n]+\]/.test(line) || line.trim().startsWith('[');
}

function classifyLine(
  line: string,
  nextLine?: string,
  options?: { bracketMode?: BracketMode; insideBracket?: boolean }
): LineMatch {
  const trimmed = line.trim();
  const bracketMode: BracketMode = options?.bracketMode ?? 'script';
  const isBracketLine =
    Boolean(options?.insideBracket) || trimmed.startsWith('[');

  if (bracketMode === 'script' && isBracketLine) {
    return { kind: 'continuation', text: line.trimEnd() };
  }

  if (PAGE_NUMBER_RE.test(trimmed) || BARE_NUMBER_RE.test(trimmed)) {
    return { kind: 'non_script_line', text: trimmed };
  }

  if (bracketMode === 'markers') {
    const markerOnly = line.match(STANDALONE_MARKER_RE);
    if (markerOnly) {
      return { kind: 'standalone_marker', markerLabel: markerOnly[1].trim() };
    }
  }

  const colonMatch = line.match(COLON_SPEAKER_RE);
  if (colonMatch) {
    const rawSpeaker = colonMatch[1];
    const rest = colonMatch[2];
    const cleaned = cleanSpeakerName(rawSpeaker);

    if (isNonScriptLabel(cleaned)) {
      return { kind: 'non_script_line', text: trimmed };
    }

    if (isLikelySpeakerName(cleaned)) {
      if (rest.trim().length > 0) {
        return {
          kind: 'speaker_with_text',
          speakerName: cleaned,
          text: rest.trim(),
        };
      }
      return {
        kind: 'speaker_header',
        speakerName: cleaned,
      };
    }
  }

  const dashMatch = line.match(DASH_SPEAKER_RE);
  if (dashMatch) {
    const cleaned = cleanSpeakerName(dashMatch[1]);
    if (isLikelySpeakerName(cleaned)) {
      return {
        kind: 'speaker_with_text',
        speakerName: cleaned,
        text: dashMatch[2].trim(),
      };
    }
  }

  const mdHeading = line.match(MD_HEADING_SPEAKER_RE);
  if (mdHeading) {
    const cleaned = cleanSpeakerName(mdHeading[1]);
    if (isNonScriptLabel(cleaned)) {
      return { kind: 'non_script_line', text: trimmed };
    }
    if (isLikelySpeakerName(cleaned)) {
      return { kind: 'speaker_header', speakerName: cleaned };
    }
  }

  const capsMatch = line.match(ALL_CAPS_HEADER_RE);
  if (
    capsMatch &&
    nextLine !== undefined &&
    nextLine.trim().length > 0 &&
    !STANDALONE_MARKER_RE.test(nextLine)
  ) {
    const cleaned = cleanSpeakerName(capsMatch[1]);
    if (isNonScriptLabel(cleaned)) {
      return { kind: 'non_script_line', text: trimmed };
    }
    if (isLikelySpeakerName(cleaned) && cleaned.split(/\s+/).length <= 3) {
      return { kind: 'speaker_header', speakerName: cleaned };
    }
  }

  return { kind: 'continuation', text: line.trimEnd() };
}

function expandInlineMarkers(
  participantId: string | null,
  rawBlockText: string,
  itemsOut: ScriptItem[],
  startOrder: number
): number {
  const inlineRe = /\[([^\]\n]{1,80})\]/g;
  let lastIndex = 0;
  let order = startOrder;
  let match: RegExpExecArray | null;
  let foundAny = false;

  while ((match = inlineRe.exec(rawBlockText)) !== null) {
    foundAny = true;
    const before = rawBlockText.slice(lastIndex, match.index).trim();
    if (before.length > 0) {
      itemsOut.push({
        id: makeId('item', order),
        order: order++,
        type: 'spoken',
        participantId,
        text: before,
      });
    }
    const label = `[${match[1].trim()}]`;
    itemsOut.push({
      id: makeId('item', order),
      order: order++,
      type: 'marker',
      participantId: null,
      text: label,
      markerLabel: label,
    });
    lastIndex = inlineRe.lastIndex;
  }

  if (!foundAny) {
    const trimmed = rawBlockText.trim();
    if (trimmed.length > 0) {
      itemsOut.push({
        id: makeId('item', order),
        order: order++,
        type: 'spoken',
        participantId,
        text: trimmed,
      });
    }
    return order;
  }

  const tail = rawBlockText.slice(lastIndex).trim();
  if (tail.length > 0) {
    itemsOut.push({
      id: makeId('item', order),
      order: order++,
      type: 'spoken',
      participantId,
      text: tail,
    });
  }

  return order;
}

export function guessUserParticipantId(participants: Participant[]): string | null {
  if (participants.length === 0) return null;
  const matched = participants.find((p) =>
    USER_HINT_NAMES.has(normalizeSpeakerKey(p.name))
  );
  if (matched) return matched.id;
  return participants[0].id;
}

export function parseScriptText(
  rawText: string,
  options: ParseScriptOptions = {}
): ParseScriptResult {
  const bracketMode: BracketMode = options.bracketMode ?? 'script';
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  const participantMap = new Map<string, Participant>();
  const participants: Participant[] = [];

  const getOrCreateParticipant = (name: string): Participant => {
    const key = normalizeSpeakerKey(name);
    const existing = participantMap.get(key);
    if (existing) return existing;

    const idx = participants.length;
    const participant: Participant = {
      id: makeId('part', idx),
      name: name.trim(),
      colorKey: COLOR_CYCLE[idx % COLOR_CYCLE.length],
      voice: VOICE_CYCLE[idx % VOICE_CYCLE.length],
      isUser: false,
    };
    participantMap.set(key, participant);
    participants.push(participant);
    return participant;
  };

  interface RawBlock {
    type: 'spoken' | 'marker' | 'non_script';
    participantId: string | null;
    lines: string[];
    markerLabel?: string;
    isBracketBlock?: boolean;
  }

  const blocks: RawBlock[] = [];
  let currentSpeakerId: string | null = null;
  let inNonScriptSection = false;
  let pendingBlankLines = 0;
  let bracketDepth = 0;

  // Detect whether this script contains explicit speaker labels
  let hasExplicitSpeakers = false;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    const nextTrimmed = lines[i + 1]?.trim();
    const m = classifyLine(lines[i], nextTrimmed, { bracketMode });
    if (m.kind === 'speaker_with_text' || m.kind === 'speaker_header') {
      hasExplicitSpeakers = true;
      break;
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();

    if (trimmed.length === 0) {
      pendingBlankLines++;
      if (pendingBlankLines >= 2) {
        bracketDepth = 0;
      }
      continue;
    }

    const wasInsideBracket = bracketDepth > 0;
    const lineOpensBracket = trimmed.startsWith('[');
    const lineHasBrackets =
      bracketMode === 'script' &&
      (wasInsideBracket || lineOpensBracket || lineHasBracketSpan(trimmed));

    const nextLine = lines[i + 1];
    const match = classifyLine(rawLine, nextLine, {
      bracketMode,
      insideBracket: wasInsideBracket,
    });

    // Update multi-line bracket depth carefully
    if (bracketMode === 'script') {
      bracketDepth = Math.max(0, bracketDepth + countBracketsDelta(trimmed));
    }

    if (match.kind === 'non_script_line') {
      inNonScriptSection = true;
      currentSpeakerId = null;
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'non_script' && pendingBlankLines === 0) {
        last.lines.push(trimmed);
      } else {
        blocks.push({
          type: 'non_script',
          participantId: null,
          lines: [trimmed],
        });
      }
      pendingBlankLines = 0;
      continue;
    }

    if (match.kind === 'standalone_marker' && match.markerLabel) {
      inNonScriptSection = false;
      blocks.push({
        type: 'marker',
        participantId: null,
        lines: [match.markerLabel],
        markerLabel: match.markerLabel,
      });
      pendingBlankLines = 0;
      continue;
    }

    if (match.kind === 'speaker_header' && match.speakerName) {
      inNonScriptSection = false;
      const p = getOrCreateParticipant(match.speakerName);
      currentSpeakerId = p.id;
      pendingBlankLines = 0;
      blocks.push({
        type: 'spoken',
        participantId: p.id,
        lines: [],
      });
      continue;
    }

    if (match.kind === 'speaker_with_text' && match.speakerName) {
      inNonScriptSection = false;
      const p = getOrCreateParticipant(match.speakerName);
      currentSpeakerId = p.id;
      pendingBlankLines = 0;
      blocks.push({
        type: 'spoken',
        participantId: p.id,
        lines: [match.text ?? ''],
      });
      continue;
    }

    // Continuation line
    // If bracketMode === 'script' and this line is inside or contains [...], NEVER exclude as non_script!
    if (lineHasBrackets) {
      inNonScriptSection = false;
      const lastBlock = blocks[blocks.length - 1];
      if (
        lastBlock &&
        lastBlock.type === 'spoken' &&
        (wasInsideBracket ||
          lastBlock.lines.length === 0 ||
          (pendingBlankLines === 0 && !lineOpensBracket))
      ) {
        if (pendingBlankLines > 0 && lastBlock.lines.length > 0) {
          lastBlock.lines.push('');
        }
        lastBlock.lines.push(trimmed);
      } else {
        const speakerId =
          currentSpeakerId ?? getOrCreateParticipant('Participante 1').id;
        blocks.push({
          type: 'spoken',
          participantId: speakerId,
          lines: [trimmed],
          isBracketBlock: lineOpensBracket,
        });
      }
      pendingBlankLines = 0;
      continue;
    }

    // If we are inside an explicit non-script block (e.g., "Instrucciones:\n...\n..."),
    // BEFORE the first speaker in a speaker-labeled script, or a post-blank bulleted note, classify as non_script!
    if (
      inNonScriptSection ||
      (hasExplicitSpeakers && !currentSpeakerId) ||
      (hasExplicitSpeakers && pendingBlankLines > 0 && BULLET_LIST_RE.test(trimmed))
    ) {
      inNonScriptSection = true;
      const last = blocks[blocks.length - 1];
      if (last && last.type === 'non_script') {
        if (pendingBlankLines > 0) last.lines.push('');
        last.lines.push(trimmed);
      } else {
        blocks.push({
          type: 'non_script',
          participantId: null,
          lines: [trimmed],
        });
      }
      pendingBlankLines = 0;
      continue;
    }

    const lastBlock = blocks[blocks.length - 1];
    if (lastBlock && lastBlock.type === 'spoken') {
      if (!hasExplicitSpeakers && pendingBlankLines > 0 && lastBlock.lines.length > 0) {
        const fallbackSpeaker = getOrCreateParticipant('Participante 1');
        currentSpeakerId = fallbackSpeaker.id;
        blocks.push({
          type: 'spoken',
          participantId: fallbackSpeaker.id,
          lines: [trimmed],
        });
      } else {
        if (pendingBlankLines > 0 && lastBlock.lines.length > 0) {
          lastBlock.lines.push('');
        }
        lastBlock.lines.push(trimmed);
      }
      pendingBlankLines = 0;
      continue;
    }

    if (!currentSpeakerId) {
      const introSpeaker = getOrCreateParticipant('Participante 1');
      currentSpeakerId = introSpeaker.id;
    }
    blocks.push({
      type: 'spoken',
      participantId: currentSpeakerId,
      lines: [trimmed],
    });
    pendingBlankLines = 0;
  }

  const items: ScriptItem[] = [];
  let order = 0;

  for (const block of blocks) {
    if (block.type === 'marker' && block.markerLabel) {
      items.push({
        id: makeId('item', order),
        order: order++,
        type: 'marker',
        participantId: null,
        text: block.markerLabel,
        markerLabel: block.markerLabel,
      });
      continue;
    }

    if (block.type === 'non_script') {
      const joined = block.lines.join('\n').trim();
      if (joined) {
        items.push({
          id: makeId('item', order),
          order: order++,
          type: 'non_script',
          participantId: null,
          text: joined,
        });
      }
      continue;
    }

    const joined = block.lines.join('\n').trim();
    if (!joined) continue;
    if (bracketMode === 'markers') {
      order = expandInlineMarkers(block.participantId, joined, items, order);
    } else {
      items.push({
        id: makeId('item', order),
        order: order++,
        type: 'spoken',
        participantId: block.participantId,
        text: joined,
      });
    }
  }

  const userId = guessUserParticipantId(participants);
  for (const p of participants) {
    p.isUser = p.id === userId;
  }

  return { participants, items };
}

/**
 * Splits a single document containing 1 or more scripts into separate
 * AnalyzedScriptCandidate entries while distinguishing script dialogue vs non-script prose.
 */
export function parseMultiScriptDocument(
  rawText: string,
  baseTitle: string,
  sourceFormat: ScriptSourceFormat,
  options: ParseScriptOptions = {}
): AnalyzedScriptCandidate[] {
  const bracketMode: BracketMode = options.bracketMode ?? 'script';
  const normalized = rawText.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');

  interface RawSection {
    title: string;
    lines: string[];
  }

  const sections: RawSection[] = [];
  let current: RawSection = { title: '', lines: [] };
  let preambleLines: string[] = [];

  const hasBoundaryHeadings = lines.some((l) => SCRIPT_BOUNDARY_RE.test(l));
  const h1Count = lines.filter((l) => MARKDOWN_H1_RE.test(l)).length;
  const hrCount = lines.filter((l) => HORIZONTAL_RULE_RE.test(l)).length;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    const boundaryMatch = line.match(SCRIPT_BOUNDARY_RE);
    if (boundaryMatch) {
      if (current.lines.some((l) => l.trim().length > 0)) {
        if (!current.title && sections.length === 0) {
          // Document preamble before first explicit "Guion 1" heading
          preambleLines = current.lines;
        } else {
          sections.push(current);
        }
      }
      const cleanHeading = trimmed
        .replace(/^#+\s*/, '')
        .replace(/^\*+|\*+$/g, '')
        .trim();
      current = { title: cleanHeading, lines: [] };
      continue;
    }

    if (!hasBoundaryHeadings && h1Count >= 2 && MARKDOWN_H1_RE.test(line)) {
      const m = line.match(MARKDOWN_H1_RE);
      if (current.lines.some((l) => l.trim().length > 0)) {
        if (!current.title && sections.length === 0) {
          preambleLines = current.lines;
        } else {
          sections.push(current);
        }
      }
      current = { title: (m?.[1] ?? '').trim(), lines: [] };
      continue;
    }

    if (!hasBoundaryHeadings && h1Count < 2 && hrCount >= 1 && HORIZONTAL_RULE_RE.test(line)) {
      if (current.lines.some((l) => l.trim().length > 0)) {
        sections.push(current);
        current = { title: '', lines: [] };
      }
      continue;
    }

    current.lines.push(line);
  }

  if (current.lines.some((l) => l.trim().length > 0)) {
    sections.push(current);
  }

  // If no multi-script splits were triggered, keep single section
  let preambleNonScriptText = '';
  if (sections.length === 0) {
    sections.push({ title: baseTitle, lines });
  } else if (preambleLines.length > 0) {
    const preRaw = preambleLines.join('\n').trim();
    const parsedPre = parseScriptText(preRaw, { bracketMode });
    const spokenInPre = parsedPre.items.filter(
      (it) => it.type === 'spoken' && it.participantId !== null
    );
    const hasRealDialogueInPreamble =
      parsedPre.participants.length >= 2 && spokenInPre.length >= 2;
    if (hasRealDialogueInPreamble) {
      sections.unshift({
        title: `${baseTitle} — Intro`,
        lines: preambleLines,
      });
    } else if (preRaw.length > 0) {
      preambleNonScriptText = preRaw;
    }
  }

  const candidates: AnalyzedScriptCandidate[] = [];

  for (let idx = 0; idx < sections.length; idx++) {
    const sec = sections[idx];
    const secText = sec.lines.join('\n').trim();
    if (!secText) continue;

    const parsed = parseScriptText(secText, { bracketMode });
    const hasAnyContent = parsed.items.some(
      (it) => it.type === 'spoken' || it.type === 'marker'
    );
    if (!hasAnyContent && sections.length > 1) {
      continue;
    }

    const title =
      sec.title ||
      (sections.length > 1 ? `${baseTitle} — Guion ${candidates.length + 1}` : baseTitle);

    let finalParticipants = parsed.participants;
    let finalItems = parsed.items;

    if (candidates.length === 0 && preambleNonScriptText) {
      if (bracketMode === 'script' && /\[[^\]]+\]/.test(preambleNonScriptText)) {
        const parsedPre = parseScriptText(preambleNonScriptText, { bracketMode });
        const hasSpokenPre = parsedPre.items.some((it) => it.type === 'spoken');
        if (hasSpokenPre) {
          const preSpeaker = parsedPre.participants[0];
          const targetSpeaker = finalParticipants[0] ?? preSpeaker;
          if (!finalParticipants.length && preSpeaker) {
            finalParticipants = [preSpeaker];
          }
          const remappedPre = parsedPre.items.map((it) =>
            it.type === 'spoken' && targetSpeaker
              ? { ...it, participantId: targetSpeaker.id }
              : it
          );
          finalItems = reindexItems([...remappedPre, ...parsed.items]);
        } else {
          finalItems = reindexItems([
            {
              id: makeId('item_pre', 0),
              order: 0,
              type: 'non_script',
              participantId: null,
              text: preambleNonScriptText,
            },
            ...parsed.items,
          ]);
        }
      } else {
        finalItems = reindexItems([
          {
            id: makeId('item_pre', 0),
            order: 0,
            type: 'non_script',
            participantId: null,
            text: preambleNonScriptText,
          },
          ...parsed.items,
        ]);
      }
    }

    candidates.push({
      tempId: `cand_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      title,
      sourceFormat,
      rawText:
        candidates.length === 0 && preambleNonScriptText
          ? `${preambleNonScriptText}\n\n${secText}`
          : secText,
      participants: finalParticipants,
      items: finalItems,
    });
  }

  if (candidates.length === 0) {
    const fallback = parseScriptText(normalized, { bracketMode });
    candidates.push({
      tempId: `cand_0_${Math.random().toString(36).slice(2, 6)}`,
      title: baseTitle,
      sourceFormat,
      rawText: normalized,
      participants: fallback.participants,
      items: fallback.items,
    });
  }

  return candidates;
}

export function reindexItems(items: ScriptItem[]): ScriptItem[] {
  return items.map((item, idx) => ({
    ...item,
    order: idx,
  }));
}

export function mergeWithNextItem(items: ScriptItem[], index: number): ScriptItem[] {
  if (index < 0 || index >= items.length - 1) return items;
  const current = items[index];
  const next = items[index + 1];
  if (current.type !== 'spoken' || next.type !== 'spoken') return items;

  const merged: ScriptItem = {
    ...current,
    text: `${current.text}\n${next.text}`,
  };
  const updated = [
    ...items.slice(0, index),
    merged,
    ...items.slice(index + 2),
  ];
  return reindexItems(updated);
}
