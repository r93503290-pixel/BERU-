import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Edit3,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GripVertical,
  Loader2,
  MessageSquare,
  MoreHorizontal,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { translate } from '../i18n';
import type { ConversationSummary, FolderItem } from '../types';

/** Closes a popover on outside pointer-down or Escape without touch/mouse event conflicts. */
function useDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);
  return ref;
}

const ChatRow: React.FC<{
  c: ConversationSummary;
  active: boolean;
  language: string;
  folders: FolderItem[];
  isDragging: boolean;
  indented?: boolean;
  onDragStart: (id: string, e: React.DragEvent<HTMLDivElement>) => void;
  onDragEnd: () => void;
  onOpen: (id: string) => void;
  onMove: (conversationId: string, folderId: string | null) => Promise<void> | void;
  onSummarize?: (id: string) => Promise<void> | void;
  onDelete: (id: string) => void;
}> = ({
  c,
  active,
  language,
  folders,
  isDragging,
  indented = false,
  onDragStart,
  onDragEnd,
  onOpen,
  onMove,
  onSummarize,
  onDelete,
}) => {
  const t = (k: string) => translate(language, k);
  const [menu, setMenu] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [summarizing, setSummarizing] = useState(false);
  const ref = useDismiss(menu, () => {
    setMenu(false);
    setMoveOpen(false);
  });

  const currentFolderId = c.folder_id || null;
  const summaryText = typeof c.summary === 'string' ? c.summary.trim() : '';

  return (
    <div className="relative" ref={ref}>
      <div
        draggable
        onDragStart={(e) => onDragStart(c.id, e)}
        onDragEnd={onDragEnd}
        className={`group flex items-start gap-1 rounded-lg py-1.5 pr-1 text-xs transition-opacity ${
          indented ? 'pl-1.5' : 'pl-1'
        } ${
          isDragging
            ? 'opacity-40 ring-1 ring-indigo-400/60'
            : active
              ? 'bg-slate-200/80 text-slate-950 dark:bg-slate-800 dark:text-white'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-900/60'
        }`}
      >
        <span
          className="mt-0.5 flex h-5 w-4 shrink-0 cursor-grab items-center justify-center text-slate-300 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 active:cursor-grabbing dark:text-slate-600"
          aria-hidden="true"
          title="Drag to move to folder"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </span>

        <button
          type="button"
          onClick={() => onOpen(c.id)}
          className="flex min-h-[28px] min-w-0 flex-1 items-start gap-2 py-0.5 text-left"
        >
          <MessageSquare className="mt-0.5 h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />
          <span className="min-w-0 flex-1">
            <span className={`block truncate ${active ? 'font-medium' : ''}`}>{c.title}</span>
            {summaryText && (
              <span
                className="mt-0.5 block line-clamp-2 text-[11px] leading-[1.35] text-slate-500 dark:text-slate-400"
                title={summaryText}
              >
                {summaryText}
              </span>
            )}
          </span>
        </button>

        <button
          type="button"
          aria-label={t('chatOptions')}
          aria-haspopup="menu"
          aria-expanded={menu}
          onClick={() => {
            setMenu((v) => !v);
            setMoveOpen(false);
          }}
          className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 opacity-75 transition-opacity hover:bg-slate-200/60 hover:text-slate-700 focus:opacity-100 dark:hover:bg-slate-800 dark:hover:text-white lg:opacity-0 lg:group-hover:opacity-100"
        >
          <MoreHorizontal className="h-4 w-4" />
        </button>
      </div>

      {menu && (
        <div
          role="menu"
          className="absolute right-1 top-full z-30 mt-1 w-52 rounded-xl border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-[#121620]"
        >
          {onSummarize && (
            <button
              type="button"
              role="menuitem"
              disabled={summarizing}
              onClick={async () => {
                setSummarizing(true);
                try {
                  await onSummarize(c.id);
                } finally {
                  setSummarizing(false);
                  setMenu(false);
                }
              }}
              className="mb-1 flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 disabled:opacity-60 dark:text-slate-200 dark:hover:bg-white/10"
            >
              {summarizing ? (
                <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-indigo-500" />
              ) : (
                <Sparkles className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
              )}
              <span className="min-w-0 flex-1 truncate">
                {summarizing ? t('summarizing') : t('refreshSummary')}
              </span>
            </button>
          )}

          {(folders.length > 0 || currentFolderId !== null) && (
            <div className="mb-1 border-b border-slate-100 pb-1 dark:border-white/10">
              <button
                type="button"
                role="menuitem"
                aria-expanded={moveOpen}
                onClick={() => setMoveOpen((v) => !v)}
                className="flex min-h-[34px] w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FolderInput className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{t('moveToProject')}</span>
                </span>
                <ChevronRight className={`h-3.5 w-3.5 shrink-0 transition-transform ${moveOpen ? 'rotate-90' : ''}`} />
              </button>

              {moveOpen && (
                <div className="mt-1 max-h-40 space-y-0.5 overflow-y-auto pl-2">
                  {currentFolderId !== null && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        void onMove(c.id, null);
                        setMenu(false);
                        setMoveOpen(false);
                      }}
                      className="flex min-h-[32px] w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-white/10"
                    >
                      <X className="h-3 w-3 shrink-0 opacity-60" />
                      <span className="truncate">{t('noProject')}</span>
                    </button>
                  )}
                  {folders.map((f) => {
                    const isCurrent = f.id === currentFolderId;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        role="menuitem"
                        disabled={isCurrent}
                        onClick={() => {
                          void onMove(c.id, f.id);
                          setMenu(false);
                          setMoveOpen(false);
                        }}
                        className={`flex min-h-[32px] w-full items-center justify-between gap-2 rounded-lg px-2 py-1 text-left text-xs ${
                          isCurrent
                            ? 'bg-indigo-50 font-medium text-indigo-600 dark:bg-indigo-500/15 dark:text-indigo-300'
                            : 'text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10'
                        }`}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Folder className="h-3 w-3 shrink-0 opacity-70" />
                          <span className="truncate">{f.name}</span>
                        </span>
                        {isCurrent && <Check className="h-3 w-3 shrink-0" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onDelete(c.id);
              setMenu(false);
            }}
            className="flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
          >
            <Trash2 className="h-3.5 w-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{t('deleteChat')}</span>
          </button>
        </div>
      )}
    </div>
  );
};

const FolderSectionRow: React.FC<{
  folder: FolderItem;
  chats: ConversationSummary[];
  expanded: boolean;
  selected: boolean;
  dropHighlighted: boolean;
  draggingChatId: string | null;
  activeChatId: string | null;
  language: string;
  allFolders: FolderItem[];
  onToggleExpand: () => void;
  onRename: (id: string, name: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onDragOverFolder: (folderId: string, e: React.DragEvent<HTMLDivElement>) => void;
  onDragLeaveFolder: (folderId: string, e: React.DragEvent<HTMLDivElement>) => void;
  onDropOnFolder: (folderId: string, e: React.DragEvent<HTMLDivElement>) => void;
  onChatDragStart: (id: string, e: React.DragEvent<HTMLDivElement>) => void;
  onChatDragEnd: () => void;
  onOpenChat: (id: string) => void;
  onMoveChat: (conversationId: string, folderId: string | null) => Promise<void> | void;
  onSummarizeChat?: (id: string) => Promise<void> | void;
  onDeleteChat: (id: string) => void;
}> = ({
  folder,
  chats,
  expanded,
  selected,
  dropHighlighted,
  draggingChatId,
  activeChatId,
  language,
  allFolders,
  onToggleExpand,
  onRename,
  onDelete,
  onDragOverFolder,
  onDragLeaveFolder,
  onDropOnFolder,
  onChatDragStart,
  onChatDragEnd,
  onOpenChat,
  onMoveChat,
  onSummarizeChat,
  onDeleteChat,
}) => {
  const t = (k: string) => translate(language, k);
  const [menuOpen, setMenuOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(folder.name);
  const [saving, setSaving] = useState(false);
  const menuRef = useDismiss(menuOpen, () => setMenuOpen(false));

  useEffect(() => {
    if (!editing) setDraftName(folder.name);
  }, [folder.name, editing]);

  const submitRename = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = draftName.trim();
    if (!clean || clean === folder.name) {
      setEditing(false);
      setDraftName(folder.name);
      return;
    }
    setSaving(true);
    try {
      await onRename(folder.id, clean);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      onDragOver={(e) => onDragOverFolder(folder.id, e)}
      onDragLeave={(e) => onDragLeaveFolder(folder.id, e)}
      onDrop={(e) => onDropOnFolder(folder.id, e)}
      className={`rounded-xl transition-colors ${
        dropHighlighted
          ? 'bg-indigo-50/90 ring-1 ring-indigo-500 dark:bg-indigo-500/15 dark:ring-indigo-400'
          : ''
      }`}
    >
      <div className="relative" ref={menuRef}>
        {editing ? (
          <form onSubmit={submitRename} className="flex items-center gap-1 px-1.5 py-1">
            <input
              type="text"
              autoFocus
              maxLength={48}
              value={draftName}
              disabled={saving}
              onChange={(e) => setDraftName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setEditing(false);
                  setDraftName(folder.name);
                }
              }}
              aria-label={t('projectNamePlaceholder')}
              className="min-w-0 flex-1 rounded-lg border border-indigo-400 bg-white px-2 py-1 text-xs text-slate-900 outline-none dark:bg-[#090B10] dark:text-white"
            />
            <button
              type="submit"
              disabled={saving || !draftName.trim()}
              aria-label="Save folder name"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Check className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                setEditing(false);
                setDraftName(folder.name);
              }}
              aria-label="Cancel rename"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-200/70 dark:hover:bg-white/10"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </form>
        ) : (
          <div
            className={`group flex items-center gap-1 rounded-lg px-1.5 py-1 text-xs ${
              selected && !dropHighlighted
                ? 'bg-slate-100 text-slate-900 dark:bg-white/[0.06] dark:text-white'
                : 'text-slate-700 hover:bg-slate-100/80 dark:text-slate-300 dark:hover:bg-white/[0.04]'
            }`}
          >
            <button
              type="button"
              onClick={onToggleExpand}
              aria-expanded={expanded}
              className="flex min-h-[30px] min-w-0 flex-1 items-center gap-1.5 text-left"
            >
              {expanded ? (
                <ChevronDown className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-slate-400" />
              )}
              {expanded || dropHighlighted ? (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" />
              ) : (
                <Folder className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
              )}
              <span className="min-w-0 flex-1 truncate font-medium">{folder.name}</span>
              <span className="shrink-0 font-mono text-[11px] text-slate-400 tabular-nums">
                {chats.length}
              </span>
            </button>

            <button
              type="button"
              aria-label={t('projectOptions')}
              aria-haspopup="menu"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((v) => !v)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 opacity-75 transition-opacity hover:bg-slate-200/60 hover:text-slate-700 focus:opacity-100 dark:hover:bg-slate-800 dark:hover:text-white lg:opacity-0 lg:group-hover:opacity-100"
            >
              <MoreHorizontal className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {menuOpen && (
          <div
            role="menu"
            className="absolute right-1 top-full z-30 mt-1 w-44 rounded-xl border border-slate-200 bg-white p-1 shadow-xl dark:border-slate-700 dark:bg-[#121620]"
          >
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                setEditing(true);
              }}
              className="flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-slate-700 hover:bg-slate-100 dark:text-slate-200 dark:hover:bg-white/10"
            >
              <Edit3 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t('renameProject')}</span>
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenuOpen(false);
                void onDelete(folder.id);
              }}
              className="flex min-h-[34px] w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
            >
              <Trash2 className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{t('deleteProject')}</span>
            </button>
          </div>
        )}
      </div>

      {expanded && (
        <div className="ml-3 border-l border-slate-200/80 pl-1.5 pb-1 dark:border-white/10">
          {chats.length === 0 ? (
            <p className="px-2 py-1.5 text-[11px] text-slate-400">
              {dropHighlighted ? 'Drop conversation here' : 'Drag conversations here'}
            </p>
          ) : (
            <div className="space-y-0.5">
              {chats.map((c) => (
                <ChatRow
                  key={c.id}
                  c={c}
                  active={activeChatId === c.id}
                  language={language}
                  folders={allFolders}
                  isDragging={draggingChatId === c.id}
                  indented
                  onDragStart={onChatDragStart}
                  onDragEnd={onChatDragEnd}
                  onOpen={onOpenChat}
                  onMove={onMoveChat}
                  onSummarize={onSummarizeChat}
                  onDelete={onDeleteChat}
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export interface SidebarChatsProps {
  language: string;
  conversations: ConversationSummary[];
  folders?: FolderItem[];
  selectedFolderId?: string | null;
  activeId: string | null;
  onSelectFolder?: (id: string | null) => void;
  onCreateFolder?: (name: string) => Promise<void>;
  onRenameFolder?: (id: string, name: string) => Promise<void>;
  onDeleteFolder?: (id: string) => Promise<void>;
  onMoveConversation?: (conversationId: string, folderId: string | null) => Promise<void>;
  onSummarize?: (id: string) => Promise<void>;
  onOpen: (id: string) => void;
  onDelete: (id: string) => void;
}

const UNFILED_TARGET = '__unfiled__';

/** Sidebar folders + draggable conversations organizer. */
export const SidebarChats: React.FC<SidebarChatsProps> = ({
  language,
  conversations,
  folders = [],
  selectedFolderId = null,
  activeId,
  onSelectFolder,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onMoveConversation,
  onSummarize,
  onOpen,
  onDelete,
}) => {
  const t = (k: string) => translate(language, k);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [creatingBusy, setCreatingBusy] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Record<string, boolean>>({});
  const [draggingChatId, setDraggingChatId] = useState<string | null>(null);
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null);
  const autoExpandTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearAutoExpand = () => {
    if (autoExpandTimerRef.current) {
      clearTimeout(autoExpandTimerRef.current);
      autoExpandTimerRef.current = null;
    }
  };

  useEffect(() => () => clearAutoExpand(), []);

  // Automatically expand a folder when selected or when its active conversation is opened
  useEffect(() => {
    if (selectedFolderId) {
      setExpandedFolders((prev) => (prev[selectedFolderId] ? prev : { ...prev, [selectedFolderId]: true }));
    }
  }, [selectedFolderId]);

  const { folderChatsMap, ungroupedChats } = useMemo(() => {
    const validIds = new Set(folders.map((f) => f.id));
    const map = new Map<string, ConversationSummary[]>();
    for (const f of folders) map.set(f.id, []);
    const ungrouped: ConversationSummary[] = [];

    for (const c of conversations) {
      if (c.folder_id && validIds.has(c.folder_id)) {
        map.get(c.folder_id)!.push(c);
      } else {
        ungrouped.push(c);
      }
    }
    return {
      folderChatsMap: map,
      ungroupedChats: ungrouped.slice(0, 30),
    };
  }, [conversations, folders]);

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newFolderName.trim();
    if (!clean || !onCreateFolder) return;
    setCreatingBusy(true);
    try {
      await onCreateFolder(clean);
      setNewFolderName('');
      setCreatingFolder(false);
    } finally {
      setCreatingBusy(false);
    }
  };

  const handleChatDragStart = (id: string, e: React.DragEvent<HTMLDivElement>) => {
    setDraggingChatId(id);
    try {
      e.dataTransfer.setData('text/plain', id);
      e.dataTransfer.effectAllowed = 'move';
    } catch {
      // ignore synthetic drag events without dataTransfer
    }
  };

  const handleChatDragEnd = () => {
    clearAutoExpand();
    setDraggingChatId(null);
    setDragOverTarget(null);
  };

  const resolveDraggedId = (e: React.DragEvent<HTMLElement>): string | null => {
    try {
      const transferred = e.dataTransfer.getData('text/plain');
      if (transferred) return transferred;
    } catch {
      // fallback to state
    }
    return draggingChatId;
  };

  const handleDragOverFolder = (folderId: string, e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch {
      // ignore
    }
    if (dragOverTarget !== folderId) {
      setDragOverTarget(folderId);
      clearAutoExpand();
      if (!expandedFolders[folderId]) {
        autoExpandTimerRef.current = setTimeout(() => {
          setExpandedFolders((prev) => ({ ...prev, [folderId]: true }));
        }, 420);
      }
    }
  };

  const handleDragLeaveFolder = (folderId: string, e: React.DragEvent<HTMLDivElement>) => {
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    if (dragOverTarget === folderId) {
      setDragOverTarget(null);
      clearAutoExpand();
    }
  };

  const handleDropOnFolder = async (folderId: string, e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    clearAutoExpand();
    const chatId = resolveDraggedId(e);
    setDragOverTarget(null);
    setDraggingChatId(null);
    if (!chatId || !onMoveConversation) return;
    const conv = conversations.find((c) => c.id === chatId);
    if (!conv || (conv.folder_id || null) === folderId) return;
    setExpandedFolders((prev) => ({ ...prev, [folderId]: true }));
    await onMoveConversation(chatId, folderId);
  };

  const handleDragOverUnfiled = (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    try {
      e.dataTransfer.dropEffect = 'move';
    } catch {
      // ignore
    }
    if (dragOverTarget !== UNFILED_TARGET) {
      clearAutoExpand();
      setDragOverTarget(UNFILED_TARGET);
    }
  };

  const handleDragLeaveUnfiled = (e: React.DragEvent<HTMLElement>) => {
    const related = e.relatedTarget as Node | null;
    if (related && e.currentTarget.contains(related)) return;
    if (dragOverTarget === UNFILED_TARGET) {
      setDragOverTarget(null);
    }
  };

  const handleDropOnUnfiled = async (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    clearAutoExpand();
    const chatId = resolveDraggedId(e);
    setDragOverTarget(null);
    setDraggingChatId(null);
    if (!chatId || !onMoveConversation) return;
    const conv = conversations.find((c) => c.id === chatId);
    if (!conv || !conv.folder_id) return;
    await onMoveConversation(chatId, null);
  };

  const handleMoveFromMenu = async (conversationId: string, folderId: string | null) => {
    if (!onMoveConversation) return;
    if (folderId) {
      setExpandedFolders((prev) => ({ ...prev, [folderId]: true }));
    }
    await onMoveConversation(conversationId, folderId);
  };

  return (
    <div className="mt-5 space-y-4 px-1">
      {/* Custom Folders Section */}
      {onCreateFolder && (
        <section aria-label={t('projects')}>
          <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t('projects')}
            </span>
            <button
              type="button"
              onClick={() => setCreatingFolder((v) => !v)}
              aria-label={t('newProject')}
              title={t('newProject')}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <FolderPlus className="h-3.5 w-3.5" />
            </button>
          </div>

          {creatingFolder && (
            <form onSubmit={handleCreateSubmit} className="mb-2 flex items-center gap-1 px-1">
              <input
                type="text"
                autoFocus
                maxLength={48}
                value={newFolderName}
                disabled={creatingBusy}
                onChange={(e) => setNewFolderName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setCreatingFolder(false);
                    setNewFolderName('');
                  }
                }}
                placeholder={t('projectNamePlaceholder')}
                className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-900 outline-none focus:border-indigo-500 dark:border-white/15 dark:bg-[#090B10] dark:text-white"
              />
              <button
                type="submit"
                disabled={creatingBusy || !newFolderName.trim()}
                aria-label="Create folder"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 text-white hover:bg-slate-800 disabled:opacity-40 dark:bg-white dark:text-slate-950"
              >
                <Check className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setCreatingFolder(false);
                  setNewFolderName('');
                }}
                aria-label="Cancel folder creation"
                className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-white/10"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </form>
          )}

          {folders.length === 0 ? (
            !creatingFolder && (
              <p className="px-1 py-1 text-[11px] text-slate-400">{t('projectsEmpty')}</p>
            )
          ) : (
            <div className="space-y-1">
              {folders.map((folder) => {
                const isExpanded = Boolean(expandedFolders[folder.id]);
                const chatsInFolder = folderChatsMap.get(folder.id) || [];
                return (
                  <FolderSectionRow
                    key={folder.id}
                    folder={folder}
                    chats={chatsInFolder}
                    expanded={isExpanded}
                    selected={selectedFolderId === folder.id}
                    dropHighlighted={dragOverTarget === folder.id}
                    draggingChatId={draggingChatId}
                    activeChatId={activeId}
                    language={language}
                    allFolders={folders}
                    onToggleExpand={() => {
                      const nextExpanded = !isExpanded;
                      setExpandedFolders((prev) => ({ ...prev, [folder.id]: nextExpanded }));
                      if (onSelectFolder) {
                        onSelectFolder(selectedFolderId === folder.id && !nextExpanded ? null : folder.id);
                      }
                    }}
                    onRename={async (id, name) => {
                      if (onRenameFolder) await onRenameFolder(id, name);
                    }}
                    onDelete={async (id) => {
                      if (onDeleteFolder) await onDeleteFolder(id);
                    }}
                    onDragOverFolder={handleDragOverFolder}
                    onDragLeaveFolder={handleDragLeaveFolder}
                    onDropOnFolder={handleDropOnFolder}
                    onChatDragStart={handleChatDragStart}
                    onChatDragEnd={handleChatDragEnd}
                    onOpenChat={onOpen}
                    onMoveChat={handleMoveFromMenu}
                    onSummarizeChat={onSummarize}
                    onDeleteChat={onDelete}
                  />
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Unfiled / Recent Chats Drop Zone */}
      <section
        aria-label={t('recentChats')}
        onDragOver={handleDragOverUnfiled}
        onDragLeave={handleDragLeaveUnfiled}
        onDrop={handleDropOnUnfiled}
        className={`rounded-xl transition-colors ${
          dragOverTarget === UNFILED_TARGET
            ? 'bg-indigo-50/80 p-1.5 ring-1 ring-indigo-500 dark:bg-indigo-500/15 dark:ring-indigo-400'
            : ''
        }`}
      >
        <div className="mb-1.5 flex items-center justify-between gap-2 px-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            {t('recentChats')}
          </span>
          {dragOverTarget === UNFILED_TARGET && (
            <span className="text-[11px] font-medium text-indigo-600 dark:text-indigo-300">
              Remove from folder
            </span>
          )}
        </div>
        {ungroupedChats.length === 0 ? (
          <p className="px-1 py-1 text-xs text-slate-400">
            {folders.length > 0 && conversations.length > 0
              ? 'All conversations are organized in folders.'
              : t('noConversations')}
          </p>
        ) : (
          <div className="space-y-0.5">
            {ungroupedChats.map((c) => (
              <ChatRow
                key={c.id}
                c={c}
                active={activeId === c.id}
                language={language}
                folders={folders}
                isDragging={draggingChatId === c.id}
                onDragStart={handleChatDragStart}
                onDragEnd={handleChatDragEnd}
                onOpen={onOpen}
                onMove={handleMoveFromMenu}
                onSummarize={onSummarize}
                onDelete={onDelete}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
};
