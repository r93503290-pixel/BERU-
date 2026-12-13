import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import { jsPDF } from 'jspdf';
import type { ChatMessage } from '../types';

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

function safeFileName(title: string, ext: string): string {
  const slug = (title || 'beru-chat')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${slug || 'beru-chat'}.${ext}`;
}

export function exportChatAsTxt(title: string, messages: ChatMessage[]): void {
  const lines = [
    `Beru AI Conversation: ${title || 'Untitled Chat'}`,
    `Exported: ${new Date().toISOString()}`,
    '='.repeat(60),
    '',
  ];
  for (const m of messages) {
    const label = m.role === 'user' ? 'YOU' : `BERU (${m.provider_name || 'AI'}${m.model ? ` · ${m.model}` : ''})`;
    lines.push(`[${label}]`);
    lines.push(m.content);
    if (m.citations?.length) {
      lines.push('');
      lines.push('Sources:');
      m.citations.forEach((c, idx) => lines.push(`  [${idx + 1}] ${c.title} - ${c.url}`));
    }
    lines.push('');
    lines.push('-'.repeat(40));
    lines.push('');
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/plain;charset=utf-8' });
  triggerDownload(blob, safeFileName(title, 'txt'));
}

export function exportChatAsPdf(title: string, messages: ChatMessage[]): void {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 44;
  const maxWidth = pageWidth - margin * 2;
  let y = 52;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 48) {
      doc.addPage();
      y = 52;
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(title || 'Beru AI Conversation', margin, y);
  y += 20;

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100);
  doc.text(`Exported ${new Date().toLocaleString()}`, margin, y);
  doc.setTextColor(20);
  y += 24;

  for (const m of messages) {
    ensureSpace(36);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    const header = m.role === 'user' ? 'You' : `Beru (${m.provider_name || 'AI'})`;
    doc.text(header, margin, y);
    y += 15;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(10);
    const wrapped = doc.splitTextToSize(m.content || '', maxWidth) as string[];
    for (const line of wrapped) {
      ensureSpace(14);
      doc.text(line, margin, y);
      y += 14;
    }
    y += 12;
  }

  doc.save(safeFileName(title, 'pdf'));
}

export async function exportChatAsDocx(title: string, messages: ChatMessage[]): Promise<void> {
  const children: Paragraph[] = [
    new Paragraph({
      text: title || 'Beru AI Conversation',
      heading: HeadingLevel.HEADING_1,
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `Exported ${new Date().toLocaleString()}`,
          italics: true,
          color: '64748B',
          size: 20,
        }),
      ],
      spacing: { after: 280 },
    }),
  ];

  for (const m of messages) {
    const label = m.role === 'user' ? 'You' : `Beru (${m.provider_name || 'AI'}${m.model ? ` · ${m.model}` : ''})`;
    children.push(
      new Paragraph({
        children: [new TextRun({ text: label, bold: true, size: 22 })],
        spacing: { before: 160, after: 80 },
      })
    );
    for (const para of String(m.content || '').split('\n')) {
      children.push(
        new Paragraph({
          children: [new TextRun({ text: para, size: 22 })],
          spacing: { after: 80 },
        })
      );
    }
  }

  const doc = new Document({ sections: [{ properties: {}, children }] });
  const blob = await Packer.toBlob(doc);
  triggerDownload(blob, safeFileName(title, 'docx'));
}
