import type { WorkspaceView } from '../types';

export const VALID_WORKSPACE_VIEWS: ReadonlySet<WorkspaceView> = new Set<WorkspaceView>([
  'chat',
  'agents',
  'history',
  'code',
  'voice',
  'voice-history',
  'research',
  'translate',
  'images',
  'automations',
  'insights',
  'api',
  'privacy',
  'settings',
]);

export function resolvePostSetupView(opts: {
  savedView?: string | null;
  forceChatView?: boolean;
  hasPersonalGeminiKey?: boolean;
}): WorkspaceView {
  if (opts.forceChatView || opts.hasPersonalGeminiKey === false) {
    return 'chat';
  }
  const candidate = (opts.savedView || '').trim() as WorkspaceView;
  if (candidate && VALID_WORKSPACE_VIEWS.has(candidate)) {
    return candidate;
  }
  return 'chat';
}

export function sanitizePostSetupWorkspaceStorage(
  storage: Pick<Storage, 'getItem' | 'setItem'> | null | undefined,
  userId: string
): void {
  if (!storage || !userId) return;
  const key = `beru_ws_${userId}`;
  try {
    const raw = storage.getItem(key);
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    parsed.view = 'chat';
    storage.setItem(key, JSON.stringify(parsed));
  } catch {
    // ignore storage errors
  }
}
