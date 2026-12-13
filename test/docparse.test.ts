import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jsPDF } from 'jspdf';
import { extractPdfText, extractTextFromDataUrl, parseDataUrlBytes } from '../server/docparse.ts';

function makePdfDataUrl(lines: string[]): string {
  const doc = new jsPDF();
  let y = 10;
  for (const line of lines) {
    doc.text(line, 10, y);
    y += 10;
  }
  const dataUri = doc.output('datauristring'); // data:application/pdf;filename=...;base64,....
  const comma = dataUri.indexOf(',');
  return `data:application/pdf;base64,${dataUri.slice(comma + 1)}`;
}

test('parseDataUrlBytes decodes base64 data URLs', () => {
  const parsed = parseDataUrlBytes('data:application/pdf;base64,' + Buffer.from('%PDF-1.4 hello').toString('base64'));
  assert.ok(parsed);
  assert.equal(parsed.mimeType, 'application/pdf');
  assert.equal(Buffer.from(parsed.bytes).toString('utf8'), '%PDF-1.4 hello');
});

test('extractPdfText extracts real text from a generated PDF', async () => {
  const dataUrl = makePdfDataUrl(['Beru document analysis test', 'Second line of content 12345']);
  const parsed = parseDataUrlBytes(dataUrl);
  assert.ok(parsed);
  const out = await extractPdfText(parsed.bytes);
  assert.ok(out.textContent.includes('Beru document analysis test'), `got: ${out.textContent}`);
  assert.ok(out.textContent.includes('12345'), `got: ${out.textContent}`);
  assert.equal(out.pageCount, 1);
});

test('extractTextFromDataUrl routes PDFs and returns null for images', async () => {
  const pdf = makePdfDataUrl(['Hello PDF world']);
  const out = await extractTextFromDataUrl(pdf, 'application/pdf');
  assert.ok(out);
  assert.ok(out.textContent.includes('Hello PDF world'));

  const png = 'data:image/png;base64,' + Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString('base64');
  assert.equal(await extractTextFromDataUrl(png, 'image/png'), null);
});

test('extractPdfText reports failure instead of throwing on garbage', async () => {
  const out = await extractPdfText(Uint8Array.from(Buffer.from('this is not a pdf at all')));
  assert.equal(out.textContent, '');
  assert.ok(out.warning);
});
