import { jsPDF } from 'jspdf';
import type { ResearchReportRun } from '../types';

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
  const slug = (title || 'beru-research')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);
  return `${slug || 'beru-research'}.${ext}`;
}

export function buildResearchMarkdownDocument(run: ResearchReportRun): string {
  const lines: string[] = [
    `# ${run.query}`,
    '',
    `- Provider: ${run.providerName || 'AI'} (${run.model || 'auto'})`,
    `- Sources checked: ${run.sources.length}`,
    `- Elapsed: ${(Math.max(0, run.elapsedMs) / 1000).toFixed(1)}s`,
    `- Estimated cost: $${Number(run.estimatedCostUsd || 0).toFixed(4)}`,
    `- Generated: ${new Date(run.updatedAt || Date.now()).toISOString()}`,
    '',
    run.reportMarkdown || '',
  ];

  if (run.unreadableSources && run.unreadableSources.length > 0) {
    lines.push('', '## Sources That Could Not Be Read', '');
    for (const item of run.unreadableSources) {
      lines.push(`- ${item.title || item.url} (${item.url}) — ${item.reason}`);
    }
  }

  if (run.sources && run.sources.length > 0) {
    lines.push('', '## Sources', '');
    run.sources.forEach((s, idx) => {
      const dateNote = s.publishedAt ? ` · ${s.publishedAt}` : '';
      lines.push(`${idx + 1}. [${s.title || s.url}](${s.url}) (${s.domain || s.source || 'web'}${dateNote})`);
    });
  }

  if (run.followUps && run.followUps.length > 0) {
    lines.push('', '## Follow-up Q&A', '');
    for (const f of run.followUps) {
      lines.push(`**${f.role === 'user' ? 'Question' : 'Beru'}:** ${f.content}`, '');
    }
  }

  return lines.join('\n');
}

export function exportResearchAsMarkdown(run: ResearchReportRun): void {
  const md = buildResearchMarkdownDocument(run);
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  triggerDownload(blob, safeFileName(run.query, 'md'));
}

function wrapCanvasText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width > maxWidth) {
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth && chunk) {
            lines.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        current = chunk;
      } else {
        current = word;
      }
    }
  }
  if (current) lines.push(current);
  return lines.length ? lines : [''];
}

function exportUnicodePdfViaCanvas(docText: string, filename: string): void {
  const pdf = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidthPt = pdf.internal.pageSize.getWidth();
  const pageHeightPt = pdf.internal.pageSize.getHeight();
  const scale = 2;
  const widthPx = Math.round(pageWidthPt * scale);
  const heightPx = Math.round(pageHeightPt * scale);
  const marginPx = 76;
  const maxWidthPx = widthPx - marginPx * 2;
  const bottomMarginPx = 76;

  const createPageCanvas = (): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
    const canvas = document.createElement('canvas');
    canvas.width = widthPx;
    canvas.height = heightPx;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, widthPx, heightPx);
    ctx.fillStyle = '#0f172a';
    ctx.textBaseline = 'top';
    return { canvas, ctx };
  };

  let { canvas, ctx } = createPageCanvas();
  let y = marginPx;
  let pageCount = 0;

  const commitPage = () => {
    const imgData = canvas.toDataURL('image/png');
    if (pageCount > 0) pdf.addPage();
    pdf.addImage(imgData, 'PNG', 0, 0, pageWidthPt, pageHeightPt);
    pageCount += 1;
  };

  const ensureLineSpace = (lineHeight: number) => {
    if (y + lineHeight > heightPx - bottomMarginPx) {
      commitPage();
      ({ canvas, ctx } = createPageCanvas());
      y = marginPx;
    }
  };

  const fontStack = '"Noto Sans Bengali", "Hind Siliguri", "Noto Sans", system-ui, sans-serif';
  const rawLines = docText.replace(/\r\n/g, '\n').split('\n');

  for (const raw of rawLines) {
    const trimmed = raw.trim();
    if (!trimmed) {
      y += 14;
      continue;
    }
    let fontSize = 22;
    let weight = '400';
    let color = '#1e293b';
    let cleanText = trimmed.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1 ($2)');
    cleanText = cleanText.replace(/\*\*([^*]+)\*\*/g, '$1');

    if (trimmed.startsWith('# ')) {
      fontSize = 34;
      weight = '700';
      color = '#0f172a';
      cleanText = cleanText.slice(2);
      y += 10;
    } else if (trimmed.startsWith('## ')) {
      fontSize = 27;
      weight = '700';
      color = '#312e81';
      cleanText = cleanText.slice(3);
      y += 12;
    } else if (trimmed.startsWith('### ')) {
      fontSize = 24;
      weight = '600';
      color = '#1e293b';
      cleanText = cleanText.slice(4);
      y += 8;
    }

    ctx.font = `${weight} ${fontSize}px ${fontStack}`;
    ctx.fillStyle = color;
    const lineHeight = Math.round(fontSize * 1.48);
    const wrapped = wrapCanvasText(ctx, cleanText, maxWidthPx);
    for (const line of wrapped) {
      ensureLineSpace(lineHeight);
      ctx.fillText(line, marginPx, y);
      y += lineHeight;
    }
    y += 4;
  }

  commitPage();
  pdf.save(filename);
}

export function exportResearchAsPdf(run: ResearchReportRun): void {
  const filename = safeFileName(run.query, 'pdf');
  const fullMarkdown = buildResearchMarkdownDocument(run);
  const hasNonAscii = /[^\u0000-\u00ff]/.test(fullMarkdown);

  if (hasNonAscii && typeof document !== 'undefined') {
    exportUnicodePdfViaCanvas(fullMarkdown, filename);
    return;
  }

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 44;
  const maxWidth = pageWidth - margin * 2;
  let y = 50;

  const ensureSpace = (needed: number) => {
    if (y + needed > pageHeight - 48) {
      doc.addPage();
      y = 50;
    }
  };

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  const titleLines = doc.splitTextToSize(run.query || 'Beru Deep Research Report', maxWidth) as string[];
  for (const line of titleLines) {
    ensureSpace(18);
    doc.text(line, margin, y);
    y += 18;
  }

  y += 4;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(100);
  doc.text(
    `${run.providerName || 'AI'} · ${run.model || 'auto'} · ${run.sources.length} sources · $${Number(
      run.estimatedCostUsd || 0
    ).toFixed(4)}`,
    margin,
    y
  );
  doc.setTextColor(20);
  y += 22;

  const cleanBody = (run.reportMarkdown || '')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1');

  for (const rawLine of cleanBody.split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      y += 8;
      continue;
    }
    const isHeading = /^#{1,3}\s+/.test(trimmed);
    const display = trimmed.replace(/^#{1,3}\s+/, '');
    doc.setFont('helvetica', isHeading ? 'bold' : 'normal');
    doc.setFontSize(isHeading ? 11.5 : 10);
    const wrapped = doc.splitTextToSize(display, maxWidth) as string[];
    for (const line of wrapped) {
      ensureSpace(14);
      doc.text(line, margin, y);
      y += 14;
    }
  }

  if (run.sources.length > 0) {
    ensureSpace(32);
    y += 12;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.text('Sources', margin, y);
    y += 16;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    run.sources.forEach((s, idx) => {
      const text = `[${idx + 1}] ${s.title || s.url} — ${s.url}`;
      const wrapped = doc.splitTextToSize(text, maxWidth) as string[];
      for (const line of wrapped) {
        ensureSpace(12);
        doc.text(line, margin, y);
        y += 12;
      }
      y += 2;
    });
  }

  doc.save(filename);
}
