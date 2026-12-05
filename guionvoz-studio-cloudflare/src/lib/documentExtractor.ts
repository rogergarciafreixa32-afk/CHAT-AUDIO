import mammoth from 'mammoth';
import type { ScriptSourceFormat } from '../shared/types';

export interface ExtractedDocument {
  text: string;
  sourceFormat: ScriptSourceFormat;
  suggestedTitle: string;
}

function extOf(filename: string): string {
  const idx = filename.lastIndexOf('.');
  return idx >= 0 ? filename.slice(idx).toLowerCase() : '';
}

function baseNameOf(filename: string, ext: string): string {
  const name = filename.split(/[\\/]/).pop() ?? filename;
  return (ext ? name.slice(0, name.length - ext.length) : name)
    .replace(/[_-]+/g, ' ')
    .trim();
}

async function extractPdfText(bytes: Uint8Array): Promise<string> {
  // Loaded on demand: pdf.js is large and only needed for PDF imports.
  const [pdfjsLib, workerModule] = await Promise.all([
    import('pdfjs-dist/legacy/build/pdf.mjs'),
    import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
  ]);
  pdfjsLib.GlobalWorkerOptions.workerSrc = (workerModule as { default: string }).default;

  const loadingTask = pdfjsLib.getDocument({
    data: bytes,
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });
  const pdfDoc = await loadingTask.promise;
  const pageTexts: string[] = [];

  for (let pageNum = 1; pageNum <= pdfDoc.numPages; pageNum++) {
    const page = await pdfDoc.getPage(pageNum);
    const textContent = await page.getTextContent();
    const lines: { y: number; items: { x: number; str: string }[] }[] = [];

    for (const rawItem of textContent.items) {
      if (!('str' in rawItem)) continue;
      const str = rawItem.str;
      if (!str && !rawItem.hasEOL) continue;
      const transform = rawItem.transform as number[];
      const x = transform[4] ?? 0;
      const y = Math.round((transform[5] ?? 0) * 10) / 10;

      let line = lines.find((l) => Math.abs(l.y - y) <= 2.5);
      if (!line) {
        line = { y, items: [] };
        lines.push(line);
      }
      line.items.push({ x, str });
    }

    // Sort top-to-bottom (higher Y first in PDF coordinate space)
    lines.sort((a, b) => b.y - a.y);

    const pageLines: string[] = [];
    let prevY: number | null = null;
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      const joined = line.items
        .map((it) => it.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!joined) continue;
      if (prevY !== null && Math.abs(prevY - line.y) > 18) {
        pageLines.push('');
      }
      pageLines.push(joined);
      prevY = line.y;
    }

    if (pageLines.length > 0) {
      pageTexts.push(pageLines.join('\n'));
    }
  }

  await loadingTask.destroy();
  return pageTexts.join('\n\n').trim();
}

/** Extracts the text of a PDF / DOCX / TXT / MD document given as raw bytes. */
export async function extractDocumentTextFromBytes(
  bytes: Uint8Array,
  originalFilename: string
): Promise<ExtractedDocument> {
  const ext = extOf(originalFilename);
  const suggestedTitle = baseNameOf(originalFilename, ext) || 'Guion importado';
  const decode = () => new TextDecoder('utf-8').decode(bytes).trim();

  if (ext === '.txt') {
    const text = decode();
    if (!text) throw new Error('El archivo TXT está vacío.');
    return { text, sourceFormat: 'txt', suggestedTitle };
  }

  if (ext === '.md' || ext === '.markdown') {
    const text = decode();
    if (!text) throw new Error('El archivo Markdown está vacío.');
    return { text, sourceFormat: 'md', suggestedTitle };
  }

  if (ext === '.docx') {
    const arrayBuffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength
    ) as ArrayBuffer;
    // The browser build of mammoth reads `arrayBuffer`; the Node build (used by the
    // unit tests) reads `buffer`.
    const input: Record<string, unknown> = { arrayBuffer };
    if (typeof Buffer !== 'undefined') input.buffer = Buffer.from(arrayBuffer);
    const result = await mammoth.extractRawText(input as { arrayBuffer: ArrayBuffer });
    const text = (result.value ?? '').trim();
    if (!text) {
      throw new Error('No se pudo extraer texto legible del archivo DOCX.');
    }
    return { text, sourceFormat: 'docx', suggestedTitle };
  }

  if (ext === '.pdf') {
    const fullText = await extractPdfText(bytes);
    if (!fullText) {
      throw new Error(
        'El PDF no contiene texto seleccionable (puede tratarse de un PDF escaneado como imagen).'
      );
    }
    return { text: fullText, sourceFormat: 'pdf', suggestedTitle };
  }

  throw new Error(
    `Formato no compatible (${ext || 'desconocido'}). Usa PDF, DOCX, TXT o Markdown (.md).`
  );
}

export async function extractDocumentText(file: File): Promise<ExtractedDocument> {
  if (file.size > 15 * 1024 * 1024) {
    throw new Error('El archivo supera el máximo de 15 MB.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return extractDocumentTextFromBytes(bytes, file.name);
}
