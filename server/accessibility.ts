export interface AccessibilityBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
  centerX: number;
  centerY: number;
}

export interface AccessibilityNode {
  nodeId: string;
  className: string;
  text: string;
  contentDesc: string;
  resourceId: string;
  bounds: AccessibilityBounds;
  clickable: boolean;
  editable: boolean;
  scrollable: boolean;
  focused: boolean;
  enabled: boolean;
  depth?: number;
}

export interface AccessibilitySnapshot {
  packageName: string;
  source: string;
  capturedAt: number;
  screenWidth: number;
  screenHeight: number;
  nodes: AccessibilityNode[];
}

export interface ParsedScreenElement {
  index: number;
  nodeId: string;
  role: 'input' | 'button' | 'scrollable' | 'text';
  label: string;
  resourceId: string;
  bounds: AccessibilityBounds;
  clickable: boolean;
  editable: boolean;
  scrollable: boolean;
  focused: boolean;
}

export type AccessibilityActionKind =
  | 'tap'
  | 'long_press'
  | 'swipe'
  | 'scroll'
  | 'type_text'
  | 'back'
  | 'home';

export interface GestureCommand {
  action: AccessibilityActionKind;
  targetNodeId?: string;
  resourceId?: string;
  x?: number;
  y?: number;
  endX?: number;
  endY?: number;
  text?: string;
  reason: string;
}

const VALID_GESTURE_ACTIONS = new Set<AccessibilityActionKind>([
  'tap',
  'long_press',
  'swipe',
  'scroll',
  'type_text',
  'back',
  'home',
]);

const latestSnapshots = new Map<string, AccessibilitySnapshot>();

function flattenRootTree(root: unknown, out: unknown[], depth = 0): void {
  if (!root || typeof root !== 'object' || out.length >= 180 || depth > 25) return;
  const node = root as Record<string, unknown>;
  out.push({ ...node, depth });
  if (Array.isArray(node.children)) {
    for (const child of node.children) {
      if (out.length >= 180) break;
      flattenRootTree(child, out, depth + 1);
    }
  }
}

export function sanitizeSnapshot(raw: unknown): AccessibilitySnapshot {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  let rawNodes: unknown[] = [];
  if (Array.isArray(obj.nodes)) {
    rawNodes = obj.nodes.slice(0, 180);
  } else if (obj.root && typeof obj.root === 'object') {
    flattenRootTree(obj.root, rawNodes, 0);
  }
  const nodes: AccessibilityNode[] = [];

  for (let i = 0; i < rawNodes.length; i++) {
    const item = rawNodes[i];
    if (!item || typeof item !== 'object') continue;
    const n = item as Record<string, unknown>;
    const bRaw = n.bounds && typeof n.bounds === 'object' ? (n.bounds as Record<string, unknown>) : {};
    const left = Number(bRaw.left || 0);
    const top = Number(bRaw.top || 0);
    const right = Number(bRaw.right || left);
    const bottom = Number(bRaw.bottom || top);
    const centerX = Number.isFinite(Number(bRaw.centerX)) ? Number(bRaw.centerX) : Math.round((left + right) / 2);
    const centerY = Number.isFinite(Number(bRaw.centerY)) ? Number(bRaw.centerY) : Math.round((top + bottom) / 2);

    nodes.push({
      nodeId: String(n.nodeId || `n_${i}`).slice(0, 40),
      className: String(n.className || '').slice(0, 120),
      text: String(n.text || '').trim().slice(0, 240),
      contentDesc: String(n.contentDesc || '').trim().slice(0, 240),
      resourceId: String(n.resourceId || '').trim().slice(0, 140),
      bounds: { left, top, right, bottom, centerX, centerY },
      clickable: Boolean(n.clickable),
      editable: Boolean(n.editable),
      scrollable: Boolean(n.scrollable),
      focused: Boolean(n.focused),
      enabled: n.enabled !== false,
      depth: typeof n.depth === 'number' ? Math.max(0, Math.min(25, n.depth)) : 0,
    });
  }

  return {
    packageName: String(obj.packageName || 'unknown.app').slice(0, 140),
    source: String(obj.source || 'bridge').slice(0, 60),
    capturedAt: Number(obj.capturedAt) || Date.now(),
    screenWidth: Math.max(320, Math.min(4096, Number(obj.screenWidth) || 1080)),
    screenHeight: Math.max(480, Math.min(8192, Number(obj.screenHeight) || 2400)),
    nodes,
  };
}

export function setUserAccessibilitySnapshot(userId: string, raw: unknown): {
  snapshot: AccessibilitySnapshot;
  elements: ParsedScreenElement[];
  summary: string;
} {
  const snapshot = sanitizeSnapshot(raw);
  latestSnapshots.set(userId, snapshot);
  const parsed = parseAccessibilityTree(snapshot);
  return { snapshot, ...parsed };
}

export function getUserAccessibilitySnapshot(userId: string): {
  snapshot: AccessibilitySnapshot | null;
  elements: ParsedScreenElement[];
  summary: string;
} {
  const snapshot = latestSnapshots.get(userId) || null;
  if (!snapshot) return { snapshot: null, elements: [], summary: 'No active screen hierarchy captured yet.' };
  const parsed = parseAccessibilityTree(snapshot);
  return { snapshot, ...parsed };
}

export function parseAccessibilityTree(snapshot: AccessibilitySnapshot): {
  elements: ParsedScreenElement[];
  summary: string;
} {
  const elements: ParsedScreenElement[] = [];

  for (const n of snapshot.nodes) {
    if (!n.enabled) continue;
    const label = n.text || n.contentDesc || shortResourceId(n.resourceId);
    const interactive = n.clickable || n.editable || n.scrollable || n.focused;
    if (!interactive && !label) continue;

    const role: ParsedScreenElement['role'] = n.editable
      ? 'input'
      : n.clickable
        ? 'button'
        : n.scrollable
          ? 'scrollable'
          : 'text';

    elements.push({
      index: elements.length + 1,
      nodeId: n.nodeId,
      role,
      label: label || n.className.split('.').pop() || 'Element',
      resourceId: n.resourceId,
      bounds: n.bounds,
      clickable: n.clickable,
      editable: n.editable,
      scrollable: n.scrollable,
      focused: n.focused,
    });
  }

  const lines = elements.slice(0, 60).map(
    (el) =>
      `[${el.index}] (${el.nodeId}) ${el.role.toUpperCase()} "${el.label}" @ (${el.bounds.centerX},${el.bounds.centerY})${
        el.resourceId ? ` id=${el.resourceId}` : ''
      }`
  );
  const summary = `App: ${snapshot.packageName} (${snapshot.screenWidth}x${snapshot.screenHeight}) · ${elements.length} visible nodes\n${lines.join('\n')}`;

  return { elements, summary };
}

function shortResourceId(resId: string): string {
  if (!resId) return '';
  const idx = resId.lastIndexOf(':id/');
  return idx >= 0 ? resId.slice(idx + 4).replace(/_/g, ' ') : resId;
}

export function validateGestureCommand(raw: unknown, snapshot?: AccessibilitySnapshot | null): GestureCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const action = String(obj.action || '').trim().toLowerCase() as AccessibilityActionKind;
  if (!VALID_GESTURE_ACTIONS.has(action)) return null;

  let x = typeof obj.x === 'number' && Number.isFinite(obj.x) ? Math.round(obj.x) : undefined;
  let y = typeof obj.y === 'number' && Number.isFinite(obj.y) ? Math.round(obj.y) : undefined;
  const targetNodeId = typeof obj.targetNodeId === 'string' ? obj.targetNodeId.trim().slice(0, 40) : undefined;
  let resourceId = typeof obj.resourceId === 'string' ? obj.resourceId.trim().slice(0, 140) : undefined;

  if (targetNodeId && snapshot) {
    const matched = snapshot.nodes.find((n) => n.nodeId === targetNodeId);
    if (matched) {
      if (x === undefined) x = matched.bounds.centerX;
      if (y === undefined) y = matched.bounds.centerY;
      if (!resourceId && matched.resourceId) resourceId = matched.resourceId;
    }
  }

  if (action === 'tap' || action === 'long_press') {
    if (x === undefined || y === undefined) return null;
  }

  return {
    action,
    targetNodeId,
    resourceId,
    x,
    y,
    endX: typeof obj.endX === 'number' && Number.isFinite(obj.endX) ? Math.round(obj.endX) : undefined,
    endY: typeof obj.endY === 'number' && Number.isFinite(obj.endY) ? Math.round(obj.endY) : undefined,
    text: typeof obj.text === 'string' ? obj.text.slice(0, 1000) : undefined,
    reason: String(obj.reason || `${action} action`).slice(0, 200),
  };
}

export function heuristicPlanFromTree(
  prompt: string,
  elements: ParsedScreenElement[],
  snapshot: AccessibilitySnapshot
): { summary: string; commands: GestureCommand[] } {
  const lower = prompt.toLowerCase();
  const commands: GestureCommand[] = [];

  if (/\b(go back|navigate back|press back)\b/.test(lower)) {
    commands.push({ action: 'back', reason: 'Navigate back to previous screen' });
    return { summary: 'Dispatched system Back action.', commands };
  }
  if (/\b(go home|home screen|press home)\b/.test(lower)) {
    commands.push({ action: 'home', reason: 'Return to Android home screen' });
    return { summary: 'Dispatched system Home action.', commands };
  }
  if (/\b(scroll down|swipe down|next page|scroll)\b/.test(lower)) {
    const cx = Math.round(snapshot.screenWidth * 0.5);
    commands.push({
      action: 'scroll',
      x: cx,
      y: Math.round(snapshot.screenHeight * 0.72),
      endX: cx,
      endY: Math.round(snapshot.screenHeight * 0.28),
      reason: 'Scroll screen content downward',
    });
  } else if (/\b(scroll up|swipe up|top)\b/.test(lower)) {
    const cx = Math.round(snapshot.screenWidth * 0.5);
    commands.push({
      action: 'swipe',
      x: cx,
      y: Math.round(snapshot.screenHeight * 0.3),
      endX: cx,
      endY: Math.round(snapshot.screenHeight * 0.76),
      reason: 'Scroll screen content upward',
    });
  }

  // Extract explicit quoted text or type/search instruction
  const typeMatch = prompt.match(/(?:type|enter|write|input|search for)\s+["']?([^"'\n]+?)["']?(?:\s+(?:into|in|and)\b|$)/i);
  if (typeMatch) {
    const textToType = typeMatch[1].trim();
    const inputEl =
      elements.find((e) => e.editable && lower.includes(e.label.toLowerCase())) ||
      elements.find((e) => e.editable && e.focused) ||
      elements.find((e) => e.editable);
    if (inputEl && textToType) {
      commands.push({
        action: 'tap',
        targetNodeId: inputEl.nodeId,
        resourceId: inputEl.resourceId,
        x: inputEl.bounds.centerX,
        y: inputEl.bounds.centerY,
        reason: `Focus input "${inputEl.label}"`,
      });
      commands.push({
        action: 'type_text',
        targetNodeId: inputEl.nodeId,
        resourceId: inputEl.resourceId,
        text: textToType,
        reason: `Enter "${textToType}" into ${inputEl.label}`,
      });
    }
  }

  // Match clickable target by keyword overlap
  const targetTokens = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 2 && !['tap', 'click', 'press', 'open', 'the', 'and', 'then', 'button', 'on'].includes(w));

  let bestBtn: ParsedScreenElement | null = null;
  let bestScore = 0;
  for (const el of elements) {
    if (!el.clickable && !el.editable) continue;
    const hay = `${el.label} ${shortResourceId(el.resourceId)}`.toLowerCase();
    let score = 0;
    for (const tok of targetTokens) {
      if (hay.includes(tok)) score += tok.length;
    }
    if (score > bestScore) {
      bestScore = score;
      bestBtn = el;
    }
  }

  if (bestBtn && bestScore > 0 && (!commands.length || /\b(tap|click|press|send|submit|open|confirm)\b/.test(lower))) {
    commands.push({
      action: 'tap',
      targetNodeId: bestBtn.nodeId,
      resourceId: bestBtn.resourceId,
      x: bestBtn.bounds.centerX,
      y: bestBtn.bounds.centerY,
      reason: `Tap "${bestBtn.label}"`,
    });
  }

  if (!commands.length) {
    return {
      summary: 'No matching clickable or editable screen target was found for that command.',
      commands: [],
    };
  }

  return {
    summary: `Planned ${commands.length} accessibility action(s) on ${snapshot.packageName}.`,
    commands,
  };
}
