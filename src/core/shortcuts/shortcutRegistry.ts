/**
 * shortcutRegistry.ts - Authoritative Akhar Studio Keyboard Shortcut Registry
 * Uses the application's real shortcuts across menus, editor keymaps, and UI.
 */

import { ShortcutOverrides } from '../../types/settings';

export interface ShortcutDefinition {
  id: string;
  label: string;
  keys: string; // Platform-neutral notation: Mod+Ctrl+Alt+Shift+Key
  locked?: boolean;
}

export interface ShortcutGroup {
  group: string;
  items: ShortcutDefinition[];
}

export const AKHAR_SHORTCUT_REGISTRY: ShortcutGroup[] = [
  {
    group: 'File',
    items: [
      { id: 'file.new', label: 'New Project', keys: 'Mod+N' },
      { id: 'file.open', label: 'Open...', keys: 'Mod+O' },
      { id: 'file.save', label: 'Save', keys: 'Mod+S' },
      { id: 'file.saveAs', label: 'Save As...', keys: 'Mod+Shift+S' },
      { id: 'file.exportPdf', label: 'Export PDF...', keys: 'Mod+E' },
    ],
  },
  {
    group: 'Edit',
    items: [
      { id: 'edit.undo', label: 'Undo', keys: 'Mod+Z' },
      { id: 'edit.redo', label: 'Redo', keys: 'Mod+Shift+Z' },
      { id: 'edit.cut', label: 'Cut', keys: 'Mod+X', locked: true },
      { id: 'edit.copy', label: 'Copy', keys: 'Mod+C', locked: true },
      { id: 'edit.paste', label: 'Paste', keys: 'Mod+V', locked: true },
      { id: 'edit.selectAll', label: 'Select All', keys: 'Mod+A', locked: true },
      { id: 'edit.find', label: 'Find & Replace', keys: 'Mod+F' },
    ],
  },
  {
    group: 'Screenplay Elements',
    items: [
      { id: 'element.sceneHeading', label: 'Scene Heading', keys: 'Mod+1' },
      { id: 'element.action', label: 'Action', keys: 'Mod+2' },
      { id: 'element.character', label: 'Character', keys: 'Mod+3' },
      { id: 'element.parenthetical', label: 'Parenthetical', keys: 'Mod+4' },
      { id: 'element.dialogue', label: 'Dialogue', keys: 'Mod+5' },
      { id: 'element.shot', label: 'Shot', keys: 'Mod+6' },
      { id: 'element.transition', label: 'Transition', keys: 'Mod+7' },
    ],
  },
  {
    group: 'Formatting',
    items: [
      { id: 'format.bold', label: 'Bold', keys: 'Mod+B' },
      { id: 'format.italic', label: 'Italic', keys: 'Mod+I' },
      { id: 'format.underline', label: 'Underline', keys: 'Mod+U' },
    ],
  },
  {
    group: 'View & Navigation',
    items: [
      { id: 'view.toggleSidebar', label: 'Toggle Left Sidebar', keys: 'Mod+\\' },
      { id: 'view.settings', label: 'Settings', keys: 'Mod+,', locked: true },
    ],
  },
];

export function resolveShortcut(
  id: string,
  overrides?: ShortcutOverrides
): string {
  if (overrides && Object.prototype.hasOwnProperty.call(overrides, id)) {
    return overrides[id] ?? '';
  }
  for (const group of AKHAR_SHORTCUT_REGISTRY) {
    const found = group.items.find((i) => i.id === id);
    if (found) return found.keys;
  }
  return '';
}

export function findShortcutById(id: string): ShortcutDefinition | undefined {
  for (const group of AKHAR_SHORTCUT_REGISTRY) {
    const found = group.items.find((i) => i.id === id);
    if (found) return found;
  }
  return undefined;
}

/**
 * Normalizes a KeyboardEvent into canonical Mod+Ctrl+Alt+Shift+Key notation.
 * Returns null if only modifier keys were pressed.
 */
export function eventToCanonicalShortcut(e: KeyboardEvent, isMac: boolean): string | null {
  const modifierKeys = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'OS']);
  if (modifierKeys.has(e.key)) return null;

  const parts: string[] = [];
  const hasMod = isMac ? e.metaKey : e.ctrlKey;
  if (hasMod) parts.push('Mod');
  if (isMac && e.ctrlKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey) parts.push('Shift');

  let keyName = '';
  if (e.code.startsWith('Key') && e.code.length === 4) {
    keyName = e.code.slice(3).toUpperCase();
  } else if (e.code.startsWith('Digit') && e.code.length === 6) {
    keyName = e.code.slice(5);
  } else if (e.code === 'Backslash') {
    keyName = '\\';
  } else if (e.code === 'Comma') {
    keyName = ',';
  } else if (e.code === 'Period') {
    keyName = '.';
  } else if (e.code === 'Slash') {
    keyName = '/';
  } else if (e.code === 'Space') {
    keyName = 'Space';
  } else if (/^F\d{1,2}$/.test(e.code)) {
    keyName = e.code;
  } else if (e.key && e.key.length === 1) {
    keyName = e.key.toUpperCase();
  } else {
    keyName = e.key;
  }

  parts.push(keyName);
  return parts.join('+');
}

/**
 * Validates that a shortcut combination is safe (includes Mod, Ctrl, or Alt, unless F-key or Tab).
 */
export function validateShortcutCombo(combo: string): string | null {
  if (!combo) return null;
  const parts = combo.split('+');
  const key = parts[parts.length - 1];
  const hasMod = parts.includes('Mod') || parts.includes('Ctrl') || parts.includes('Alt');
  const isFunctionOrTab = /^F\d{1,2}$/.test(key) || key === 'Tab';
  if (!hasMod && !isFunctionOrTab) {
    return 'Add a modifier key (⌘/Ctrl, Ctrl, or ⌥/Alt) so the shortcut does not type a character.';
  }
  return null;
}

/**
 * Formats canonical shortcut tokens into platform-specific display chips.
 */
export function formatShortcutTokens(combo: string, isMac: boolean): string[] {
  if (!combo) return [];
  return combo.split('+').map((part) => {
    if (part === 'Mod') return isMac ? '⌘' : 'Ctrl';
    if (part === 'Ctrl') return isMac ? '⌃' : 'Ctrl';
    if (part === 'Alt') return isMac ? '⌥' : 'Alt';
    if (part === 'Shift') return isMac ? '⇧' : 'Shift';
    return part;
  });
}

/**
 * Checks if a canonical shortcut string conflicts with any other registered command.
 */
export function findShortcutConflict(
  combo: string,
  targetId: string,
  overrides: ShortcutOverrides
): ShortcutDefinition | null {
  if (!combo) return null;
  for (const group of AKHAR_SHORTCUT_REGISTRY) {
    for (const item of group.items) {
      if (item.id === targetId) continue;
      const current = resolveShortcut(item.id, overrides);
      if (current && current.toLowerCase() === combo.toLowerCase()) {
        return item;
      }
    }
  }
  return null;
}
