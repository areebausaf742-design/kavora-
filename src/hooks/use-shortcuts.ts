'use client';

import { useEffect, useRef } from 'react';

/** Semantic shortcut identifiers used across Kavora. */
export type ShortcutId =
  | 'command-palette'
  | 'toggle-sidebar'
  | 'new-chat'
  | 'toggle-workbench'
  | 'shortcuts-dialog'
  | 'settings-dialog'
  | 'toggle-extended'
  | 'stop-generation'
  | 'dictation';

/** Structured registry entry for a help modal / settings page. */
export interface ShortcutDefinition {
  id: ShortcutId;
  title: string;
  description: string;
  /** Logical key tokens, e.g. ['Mod', 'K'] or ['Mod', 'Shift', 'Backspace']. */
  keys: readonly string[];
  /** Human-readable display string (macOS style). */
  display: string;
  /** When true, the shortcut also fires while typing in inputs. */
  allowInInputs: boolean;
  category: string;
}

/**
 * Structured shortcut registry for a help modal.
 * `Mod` means Cmd on macOS and Ctrl elsewhere.
 */
export const SHORTCUT_REGISTRY: readonly ShortcutDefinition[] = [
  {
    id: 'command-palette',
    title: 'Open command palette',
    description: 'Open the command palette to search chats and run commands.',
    keys: ['Mod', 'K'],
    display: '⌘K',
    allowInInputs: true,
    category: 'Navigation',
  },
  {
    id: 'toggle-sidebar',
    title: 'Toggle sidebar',
    description: 'Show or hide the thread sidebar.',
    keys: ['Mod', 'B'],
    display: '⌘B',
    allowInInputs: false,
    category: 'Navigation',
  },
  {
    id: 'new-chat',
    title: 'New chat',
    description: 'Start a new conversation thread.',
    keys: ['Mod', 'N'],
    display: '⌘N',
    allowInInputs: false,
    category: 'Chat',
  },
  {
    id: 'toggle-workbench',
    title: 'Toggle workbench',
    description: 'Open or close the artifact workbench for this thread.',
    keys: ['Mod', '.'],
    display: '⌘.',
    allowInInputs: false,
    category: 'Workspace',
  },
  {
    id: 'shortcuts-dialog',
    title: 'Keyboard shortcuts',
    description: 'Open the keyboard shortcut reference dialog.',
    keys: ['Mod', '/'],
    display: '⌘/',
    allowInInputs: true,
    category: 'Navigation',
  },
  {
    id: 'settings-dialog',
    title: 'Settings',
    description: 'Open workspace settings, data, and shortcuts.',
    keys: ['Mod', ','],
    display: '⌘,',
    allowInInputs: true,
    category: 'Navigation',
  },
  {
    id: 'toggle-extended',
    title: 'Toggle extended thinking',
    description: 'Switch extended reasoning on or off for the next reply.',
    keys: ['Mod', 'Shift', 'E'],
    display: '⌘⇧E',
    allowInInputs: false,
    category: 'Chat',
  },
  {
    id: 'stop-generation',
    title: 'Stop generation',
    description: 'Stop the current streaming reply.',
    keys: ['Mod', 'Shift', 'Backspace'],
    display: '⌘⇧⌫',
    allowInInputs: true,
    category: 'Chat',
  },
  {
    id: 'dictation',
    title: 'Dictate by voice',
    description: 'Start or stop precise voice dictation into the message field.',
    keys: ['Mod', 'Shift', 'M'],
    display: '⌘⇧M',
    allowInInputs: true,
    category: 'Chat',
  },
];

/** Alias for the registry (convenience for help-modal consumers). */
export const SHORTCUTS = SHORTCUT_REGISTRY;

/** Lookup map from shortcut id to its registry entry. */
export const SHORTCUT_MAP: Record<ShortcutId, ShortcutDefinition> = {
  'command-palette': SHORTCUT_REGISTRY[0],
  'toggle-sidebar': SHORTCUT_REGISTRY[1],
  'new-chat': SHORTCUT_REGISTRY[2],
  'toggle-workbench': SHORTCUT_REGISTRY[3],
  'shortcuts-dialog': SHORTCUT_REGISTRY[4],
  'settings-dialog': SHORTCUT_REGISTRY[5],
  'toggle-extended': SHORTCUT_REGISTRY[6],
  'stop-generation': SHORTCUT_REGISTRY[7],
  dictation: SHORTCUT_REGISTRY[8],
};

/** Minimal event shape accepted by the pure matching helpers (testable without a DOM). */
export interface ShortcutEventLike {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  repeat?: boolean;
  defaultPrevented?: boolean;
  target?: EventTarget | null;
}

/** Handlers keyed by shortcut id. */
export type ShortcutHandlers = Partial<Record<ShortcutId, () => void>>;

export interface UseShortcutsOptions {
  /** When false, no shortcuts are registered. Defaults to true. */
  enabled?: boolean;
}

/**
 * Whether a DOM target is an editable field (input, textarea, select,
 * or contentEditable). Keystrokes inside these targets are ignored
 * unless the shortcut explicitly allows them.
 */
export function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const element = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    contentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
  };
  if (element.isContentEditable === true) return true;
  const contentEditableAttribute = element.getAttribute?.('contenteditable');
  const contentEditableValue =
    contentEditableAttribute ??
    (typeof element.contentEditable === 'string' ? element.contentEditable : undefined);
  if (
    contentEditableValue !== undefined &&
    contentEditableValue.toLowerCase() !== 'false' &&
    contentEditableValue.toLowerCase() !== 'inherit'
  ) {
    return true;
  }
  const tag = typeof element.tagName === 'string' ? element.tagName.toUpperCase() : '';
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}

/**
 * Pure key/modifier matching for a shortcut id.
 * `Mod` matches either Cmd (metaKey) or Ctrl (ctrlKey).
 * Does not consider repeat, defaultPrevented, or editable targets —
 * see `shouldHandleShortcut` for the full gate.
 */
export function matchesShortcut(event: ShortcutEventLike, shortcutId: ShortcutId): boolean {
  const hasMod = event.metaKey || event.ctrlKey;
  const key = event.key;
  switch (shortcutId) {
    case 'command-palette':
      return hasMod && !event.shiftKey && !event.altKey && key.toLowerCase() === 'k';
    case 'toggle-sidebar':
      return hasMod && !event.shiftKey && !event.altKey && key.toLowerCase() === 'b';
    case 'new-chat':
      return hasMod && !event.shiftKey && !event.altKey && key.toLowerCase() === 'n';
    case 'toggle-workbench':
      return hasMod && !event.shiftKey && !event.altKey && key === '.';
    case 'shortcuts-dialog':
      return hasMod && !event.shiftKey && !event.altKey && key === '/';
    case 'settings-dialog':
      return hasMod && !event.shiftKey && !event.altKey && key === ',';
    case 'toggle-extended':
      return hasMod && event.shiftKey && !event.altKey && key.toLowerCase() === 'e';
    case 'stop-generation':
      return hasMod && event.shiftKey && !event.altKey && key === 'Backspace';
    case 'dictation':
      return hasMod && event.shiftKey && !event.altKey && key.toLowerCase() === 'm';
    default:
      return false;
  }
}

/**
 * Full gate for a shortcut: key match + repeat/defaultPrevented guards +
 * editable-target filtering (unless the shortcut allows inputs).
 */
export function shouldHandleShortcut(event: ShortcutEventLike, shortcutId: ShortcutId): boolean {
  if (event.defaultPrevented) return false;
  if (event.repeat) return false;
  if (!matchesShortcut(event, shortcutId)) return false;
  const definition = SHORTCUT_MAP[shortcutId];
  if (!definition.allowInInputs && isEditableTarget(event.target ?? null)) return false;
  return true;
}

/** Find the first registry shortcut matching an event, or null. */
export function findMatchingShortcut(event: ShortcutEventLike): ShortcutId | null {
  for (const definition of SHORTCUT_REGISTRY) {
    if (shouldHandleShortcut(event, definition.id)) return definition.id;
  }
  return null;
}

/** Whether the current platform is macOS (for display formatting). */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** Format a registry display string for the given platform. */
export function formatShortcutDisplay(definition: ShortcutDefinition, isMac: boolean): string {
  if (isMac) return definition.display;
  return definition.display
    .replaceAll('⌘', 'Ctrl+')
    .replaceAll('⇧', 'Shift+')
    .replaceAll('⌫', 'Backspace');
}

/**
 * Register global keyboard shortcuts.
 *
 * Listens for `keydown` on `window` and invokes the matching handler
 * (preventing the browser default). Keystrokes inside inputs,
 * textareas, selects, and contentEditable regions are ignored unless
 * the shortcut's `allowInInputs` is true.
 */
export function useShortcuts(handlers: ShortcutHandlers, options?: UseShortcutsOptions): void {
  const enabled = options?.enabled ?? true;
  const handlersRef = useRef<ShortcutHandlers>(handlers);

  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      const id = findMatchingShortcut(event);
      if (!id) return;
      const handler = handlersRef.current[id];
      if (!handler) return;
      event.preventDefault();
      handler();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [enabled]);
}
