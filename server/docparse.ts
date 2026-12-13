/**
 * Server-side document text extraction for attachments.
 *
 * Previously only plain-text files were converted to `textContent`; PDFs were
 * forwarded as `dataUrl` and only worked on providers with native document
 * support (Gemini) or vision. This module extracts real text from PDF binaries
 * (and DOCX, which is a zip of XML) so EVERY provider can analyze documents.
 */
import { extractText, getDocumentProxy } from 'unpdf';

const MAX_EXTRACTED_CHARS = 40_000;

export interface ExtractedDocument {
  textContent: string;
  pageCount?: number;
  warning?: string;
}

/** Decode a `data:<mime>;base64,....` URL into raw bytes. */
export function parseDataUrlBytes(dataUrl: string): { mimeType: string; bytes: Uint8Array } | null {
  const m = dataUrl.match(/^data:([^;,]+)(;[^,]*)?,(.*)$/s);
  if (!m) return null;
  const mimeType = m[1] || 'application/octet-stream';
  const meta = m[2] || '';
  const payload = m[3] || '';
  try {
    const bytes = meta.includes(';base64')
      ? Uint8Array.from(Buffer.from(payload, 'base64'))
      : Uint8Array.from(Buffer.from(decodeURIComponent(payload), 'utf8'));
    return { mimeType, bytes };
  } catch {
    return null;
  }
}

/** Extract plain text from a PDF byte buffer. Returns '' if extraction fails. */
export async function extractPdfText(bytes: Uint8Array): Promise<ExtractedDocument> {
  try {
    const pdf = await getDocumentProxy(bytes);
    const { text, totalPages } = await extractText(pdf, { mergePages: true });
    const merged = (Array.isArray(text) ? text.join('\n\n') : String(text || '')).trim();
    if (!merged) {
      return {
        textContent: '',
        pageCount: totalPages,
        warning:
          'PDF contained no extractable text (it may be scanned images; image-only PDFs require a vision-capable provider).',
      };
    }
    return { textContent: merged.slice(0, MAX_EXTRACTED_CHARS), pageCount: totalPages };
  } catch (err) {
    return {
      textContent: '',
      warning: `PDF text extraction failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

/**
 * Extract text from a DOCX (Office Open XML) byte buffer without extra
 * dependencies: unzip `word/document.xml` and strip tags.
 */
export async function extractDocxText(bytes: Uint8Array): Promise<ExtractedDocument> {
  try {
    const { inflateRawSync } = await import('node:zlib');
    // Minimal ZIP reader: scan central directory for word/document.xml.
    const buf = Buffer.from(bytes);
    const name = 'word/document.xml';
    const idx = buf.indexOf(name);
    if (idx < 0) return { textContent: '', warning: 'DOCX did not contain word/document.xml.' };
    // Find the local file header preceding the name occurrence.
    let localHeader = -1;
    for (let i = idx; i >= 4; i--) {
      if (buf.readUInt32LE(i - 4) === 0x04034b50) {
        localHeader = i - 4;
        break;
      }
    }
    if (localHeader < 0) return { textContent: '', warning: 'DOCX local header not found.' };
    const compression = buf.readUInt16LE(localHeader + 8);
    const compressedSize = buf.readUInt32LE(localHeader + 18);
    const nameLen = buf.readUInt16LE(localHeader + 26);
    const extraLen = buf.readUInt16LE(localHeader + 28);
    const dataStart = localHeader + 30 + nameLen + extraLen;
    const compressed = buf.subarray(dataStart, compressedSize ? dataStart + compressedSize : undefined);
    const xml = (compression === 8 ? inflateRawSync(compressed) : compressed).toString('utf8');
    const text = xml
      .replace(/<w:tab[^>]*\/>/g, '\t')
      .replace(/<w:br[^>]*\/>/g, '\n')
      .replace(/<\/w:p>/g, '\n')
      .replace(/<[^>]+>/g, '')
      .replace(/&amp;/g, '&')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    return { textContent: text.slice(0, MAX_EXTRACTED_CHARS) };
  } catch (err) {
    return { textContent: '', warning: `DOCX extraction failed: ${err instanceof Error ? err.message : String(err)}` };
  }
}

const PDF_MIME = 'application/pdf';
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Extract text from an attachment data URL when the type is a supported binary document. */
export async function extractTextFromDataUrl(dataUrl: string, mimeType: string): Promise<ExtractedDocument | null> {
  const parsed = parseDataUrlBytes(dataUrl);
  if (!parsed) return null;
  const mime = (mimeType || parsed.mimeType || '').toLowerCase();
  const sniffPdf = parsed.bytes.length > 4 && parsed.bytes[0] === 0x25 && parsed.bytes[1] === 0x50 && parsed.bytes[2] === 0x44 && parsed.bytes[3] === 0x46; // %PDF
  if (mime === PDF_MIME || sniffPdf) return extractPdfText(parsed.bytes);
  if (mime === DOCX_MIME || mime.endsWith('.docx')) return extractDocxText(parsed.bytes);
  return null;
}
