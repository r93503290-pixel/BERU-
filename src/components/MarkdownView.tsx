import React, { useState } from 'react';
import { Check, Code2, Copy, Download } from 'lucide-react';

import type { Citation } from '../types';
import { isSafeHttpUrl, tokenizeInlineMarkdown } from '../utils/markdownLinks';

interface MarkdownViewProps {
  content: string;
  citations?: Citation[];
  onOpenInCodeStudio?: (code: string, lang: string) => void;
  onToast?: (msg: string) => void;
}

function renderInline(text: string, citations?: Citation[]): React.ReactNode[] {
  const tokens = tokenizeInlineMarkdown(text);
  return tokens.map((tok, i) => {
    const key = i + 1;
    switch (tok.type) {
      case 'code':
        return (
          <code
            key={key}
            className="rounded bg-slate-200/80 px-1.5 py-0.5 font-mono text-[13px] text-slate-900 dark:bg-slate-800 dark:text-slate-100"
          >
            {tok.text}
          </code>
        );
      case 'bold':
        return (
          <strong key={key} className="font-semibold text-slate-900 dark:text-white">
            {tok.text}
          </strong>
        );
      case 'italic':
        return <em key={key}>{tok.text}</em>;
      case 'link':
        return (
          <a
            key={key}
            href={tok.href}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-indigo-600 underline decoration-indigo-400/50 underline-offset-2 hover:text-indigo-500 dark:text-indigo-400"
          >
            {tok.label}
          </a>
        );
      case 'citation': {
        const cite = tok.index >= 0 && citations ? citations[tok.index] : undefined;
        if (cite?.url && isSafeHttpUrl(cite.url)) {
          return (
            <a
              key={key}
              href={cite.url}
              target="_blank"
              rel="noopener noreferrer"
              title={cite.title || cite.url}
              className="font-mono text-xs text-indigo-600 underline decoration-indigo-400/50 underline-offset-2 hover:text-indigo-500 dark:text-indigo-400"
            >
              {tok.text}
            </a>
          );
        }
        return tok.text;
      }
      case 'text':
      default:
        return tok.text;
    }
  });
}

function renderProseBlock(text: string, blockKey: number, citations?: Citation[]): React.ReactNode {
  const lines = text.split('\n');
  const elements: React.ReactNode[] = [];
  let listItems: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let paraLines: string[] = [];
  let idx = 0;

  const flushPara = () => {
    if (!paraLines.length) return;
    idx += 1;
    elements.push(
      <p key={`p_${blockKey}_${idx}`} className="my-2 leading-relaxed">
        {paraLines.map((line, i) => (
          <React.Fragment key={i}>
            {i > 0 && <br />}
            {renderInline(line, citations)}
          </React.Fragment>
        ))}
      </p>
    );
    paraLines = [];
  };

  const flushList = () => {
    if (!listType || !listItems.length) return;
    idx += 1;
    const Tag = listType;
    elements.push(
      <Tag
        key={`l_${blockKey}_${idx}`}
        className={`my-2 space-y-1 pl-5 ${listType === 'ul' ? 'list-disc' : 'list-decimal'}`}
      >
        {listItems.map((item, i) => (
          <li key={i} className="leading-relaxed">
            {renderInline(item, citations)}
          </li>
        ))}
      </Tag>
    );
    listItems = [];
    listType = null;
  };

  for (const raw of lines) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim()) {
      flushPara();
      flushList();
      continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      flushPara();
      flushList();
      idx += 1;
      const lvl = h[1].length;
      const cls =
        lvl === 1
          ? 'mt-4 mb-2 text-lg font-bold'
          : lvl === 2
            ? 'mt-3.5 mb-1.5 text-base font-semibold'
            : 'mt-3 mb-1 text-sm font-semibold';
      elements.push(
        <div key={`h_${blockKey}_${idx}`} className={cls}>
          {renderInline(h[2], citations)}
        </div>
      );
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flushPara();
      flushList();
      idx += 1;
      elements.push(<hr key={`hr_${blockKey}_${idx}`} className="my-3 border-slate-200 dark:border-slate-800" />);
      continue;
    }
    const q = line.match(/^>\s?(.*)$/);
    if (q) {
      flushPara();
      flushList();
      idx += 1;
      elements.push(
        <blockquote
          key={`q_${blockKey}_${idx}`}
          className="my-2 rounded-lg border border-slate-200 bg-slate-100/70 px-3 py-2 text-sm text-slate-700 dark:border-slate-800 dark:bg-slate-900/60 dark:text-slate-300"
        >
          {renderInline(q[1], citations)}
        </blockquote>
      );
      continue;
    }
    const ul = line.match(/^\s*[-*+]\s+(.*)$/);
    if (ul) {
      flushPara();
      if (listType !== 'ul') {
        flushList();
        listType = 'ul';
      }
      listItems.push(ul[1]);
      continue;
    }
    const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
    if (ol) {
      flushPara();
      if (listType !== 'ol') {
        flushList();
        listType = 'ol';
      }
      listItems.push(ol[1]);
      continue;
    }
    flushList();
    paraLines.push(line);
  }
  flushPara();
  flushList();
  return <React.Fragment key={blockKey}>{elements}</React.Fragment>;
}

function CodeArtifact({
  code,
  lang,
  filename,
  onOpenInCodeStudio,
  onToast,
}: {
  code: string;
  lang: string;
  filename: string;
  onOpenInCodeStudio?: (code: string, lang: string) => void;
  onToast?: (msg: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopied(true);
    onToast?.('Copied code to clipboard');
    setTimeout(() => setCopied(false), 1400);
  };

  const handleDownload = () => {
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const canPreview = ['html', 'htm', 'svg', 'js', 'javascript', 'css', 'tsx', 'jsx'].includes(lang);

  return (
    <div className="my-3 overflow-hidden rounded-xl border border-slate-200 bg-slate-950 text-slate-100 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800 bg-slate-900/90 px-3 py-2 text-xs text-slate-300">
        <span className="font-mono truncate">{filename}</span>
        <div className="flex items-center gap-1.5">
          {onOpenInCodeStudio && canPreview && (
            <button
              type="button"
              onClick={() => onOpenInCodeStudio(code, lang)}
              className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 whitespace-nowrap"
            >
              <Code2 className="h-3.5 w-3.5" />
              Code Studio
            </button>
          )}
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 whitespace-nowrap"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-slate-800 px-2 py-1 text-xs font-medium text-slate-200 hover:bg-slate-700 whitespace-nowrap"
          >
            <Download className="h-3.5 w-3.5" />
            Save
          </button>
        </div>
      </div>
      <pre className="overflow-x-auto p-3.5 font-mono text-[13px] leading-relaxed text-slate-100">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export const MarkdownView: React.FC<MarkdownViewProps> = ({ content, citations, onOpenInCodeStudio, onToast }) => {
  const normalized = String(content || '').replace(/\r\n/g, '\n');
  const parts = normalized.split(/```/);
  let blockIndex = 0;

  return (
    <div className="text-[15px] text-slate-800 dark:text-slate-200">
      {parts.map((part, i) => {
        if (i % 2 === 1) {
          blockIndex += 1;
          const nl = part.indexOf('\n');
          const header = nl >= 0 ? part.slice(0, nl).trim() : '';
          const code = (nl >= 0 ? part.slice(nl + 1) : part).replace(/\n$/, '');
          const lang = (header.match(/^([a-z0-9_+-]+)/i)?.[1] || 'txt').toLowerCase();
          const explicit = header.match(/(?:filename\s*=|:)([^\s]+)/i)?.[1]?.replace(/^['"]|['"]$/g, '');
          const extMap: Record<string, string> = {
            javascript: 'js',
            typescript: 'ts',
            python: 'py',
            bash: 'sh',
            shell: 'sh',
            markdown: 'md',
            plaintext: 'txt',
          };
          const ext = extMap[lang] || lang || 'txt';
          const filename = (explicit || `beru-snippet-${blockIndex}.${ext}`)
            .split(/[\\/]/)
            .pop()!
            .replace(/[^a-z0-9_.-]/gi, '_')
            .slice(0, 80);
          return (
            <CodeArtifact
              key={`code_${i}`}
              code={code}
              lang={lang}
              filename={filename}
              onOpenInCodeStudio={onOpenInCodeStudio}
              onToast={onToast}
            />
          );
        }
        return renderProseBlock(part, i, citations);
      })}
    </div>
  );
};
