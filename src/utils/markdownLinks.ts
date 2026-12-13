/* ============================================================
   SAFE INLINE MARKDOWN & URL LINK TOKENIZER
   Supports `code`, **bold**, *italic*, [label](https://...) with
   balanced parentheses, clickable bare http(s):// URLs, and [n] refs.
   Rejects unsafe schemes (javascript:, data:, vbscript:).
   ============================================================ */

export type InlineMarkdownToken =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'italic'; text: string }
  | { type: 'link'; label: string; href: string }
  | { type: 'citation'; text: string; index: number };

export function isSafeHttpUrl(url: string): boolean {
  const trimmed = String(url || '').trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * Trims trailing sentence punctuation and unmatched closing brackets from bare URLs
 * while preserving balanced parentheses (e.g., Wikipedia links like /wiki/Beru_(AI)).
 */
export function trimBareUrlTrailing(rawUrl: string): { url: string; trailing: string } {
  let url = rawUrl;
  let trailing = '';

  while (url.length > 0) {
    const lastChar = url[url.length - 1];
    if (lastChar === '.' || lastChar === ',' || lastChar === ';' || lastChar === ':' || lastChar === '!' || lastChar === '?') {
      trailing = lastChar + trailing;
      url = url.slice(0, -1);
      continue;
    }
    if (lastChar === ')' || lastChar === ']') {
      const openChar = lastChar === ')' ? '(' : '[';
      const opens = (url.match(new RegExp(`\\${openChar}`, 'g')) || []).length;
      const closes = (url.match(new RegExp(`\\${lastChar}`, 'g')) || []).length;
      if (closes > opens) {
        trailing = lastChar + trailing;
        url = url.slice(0, -1);
        continue;
      }
    }
    break;
  }

  return { url, trailing };
}

export function tokenizeInlineMarkdown(text: string): InlineMarkdownToken[] {
  const input = String(text || '');
  if (!input) return [];

  const tokens: InlineMarkdownToken[] = [];
  // Order matters: backtick code -> bold -> italic -> markdown link (with balanced parens) -> bare http(s) URL -> [n] citation
  const pattern =
    /(`[^`]+`|\*\*[^*\n]+?\*\*|\*[^*\n]+?\*|\[[^\]]+\]\(https?:\/\/(?:[^\s()]+|\([^\s()]*\))+\)|https?:\/\/[^\s<>[\]"']+|\[\d+\])/g;

  let last = 0;
  let match: RegExpExecArray | null;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > last) {
      tokens.push({ type: 'text', text: input.slice(last, match.index) });
    }
    const raw = match[0];

    if (raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2) {
      tokens.push({ type: 'code', text: raw.slice(1, -1) });
    } else if (raw.startsWith('**') && raw.endsWith('**') && raw.length >= 4) {
      tokens.push({ type: 'bold', text: raw.slice(2, -2) });
    } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length >= 2) {
      tokens.push({ type: 'italic', text: raw.slice(1, -1) });
    } else if (raw.startsWith('[')) {
      const linkMatch = raw.match(/^\[([^\]]+)\]\((https?:\/\/(?:[^\s()]+|\([^\s()]*\))+)\)$/);
      if (linkMatch && isSafeHttpUrl(linkMatch[2])) {
        tokens.push({ type: 'link', label: linkMatch[1], href: linkMatch[2] });
      } else {
        const citeMatch = raw.match(/^\[(\d+)\]$/);
        if (citeMatch) {
          tokens.push({ type: 'citation', text: raw, index: Number(citeMatch[1]) - 1 });
        } else {
          tokens.push({ type: 'text', text: raw });
        }
      }
    } else if (/^https?:\/\//i.test(raw)) {
      const { url, trailing } = trimBareUrlTrailing(raw);
      if (url && isSafeHttpUrl(url)) {
        tokens.push({ type: 'link', label: url, href: url });
      } else {
        tokens.push({ type: 'text', text: url });
      }
      if (trailing) {
        tokens.push({ type: 'text', text: trailing });
      }
    } else {
      tokens.push({ type: 'text', text: raw });
    }

    last = pattern.lastIndex;
  }

  if (last < input.length) {
    tokens.push({ type: 'text', text: input.slice(last) });
  }

  return tokens;
}
