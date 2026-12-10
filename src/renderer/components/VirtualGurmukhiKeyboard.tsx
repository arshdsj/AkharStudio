/**
 * VirtualGurmukhiKeyboard.tsx - Unified Offline On-Screen Keyboard (Gurmukhi & Devanagari)
 * Presentation layer powered by vkb.js / vkb.css / vkb-tokens.css.
 */

import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  KEYBOARD_ROWS,
  KeyDefinition,
  KeyOutput,
  isContextualVowel,
} from '../../core/editor/gurmukhiKeyboardMappings';
import { DEVANAGARI_KEYBOARD_ROWS } from '../../core/editor/devanagariKeyboardMappings';
import { useHidePersistentHints } from '../hooks/useHidePersistentHints';
import '../utils/motion.js';
import './vkb.js';
import type { VkbInstance, VkbKey, VkbLayout, VkbMode, VkbMods } from '../../types/vkb';

interface VirtualGurmukhiKeyboardProps {
  isOpen: boolean;
  onClose: () => void;
  onInsertOutput: (output: KeyOutput) => void;
  onInsertText?: (text: string) => void;
  onBackspace: () => void;
  onDelete?: () => void;
  onEnter?: () => void;
  onTab?: () => void;
  onNavigate?: (direction: 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown') => void;
  onUndo?: () => void;
  onRedo?: () => void;
  onCopy?: () => void;
  onCut?: () => void;
  onPaste?: () => void;
  onSelectAll?: () => void;
  onKeepFocus?: () => void;
  externalShift?: boolean;
  onShiftChange?: (isShift: boolean) => void;
  externalAltOrCtrl?: boolean;
  onAltOrCtrlChange?: (isAltOrCtrl: boolean) => void;
  onMeasuredHeight?: (height: number) => void;
  scriptMode?: 'pa' | 'hi';
  hidePersistentHints?: boolean;
}

function resolvePrimaryGlyph(output: KeyOutput, display?: string): string {
  if (display) return display;
  return typeof output === 'string' ? output : output.independent;
}

function resolveSecondaryGlyph(output: KeyOutput, alt?: KeyOutput): string {
  if (isContextualVowel(output)) return output.dependent;
  if (alt !== undefined) {
    return typeof alt === 'string' ? alt : alt.independent;
  }
  return '';
}

function mapKeyToVkbKey(keyDef: KeyDefinition, scriptMode: 'pa' | 'hi'): VkbKey {
  if (keyDef.code === 'Space') {
    return { t: 'space', id: keyDef.code, w: 18, aria: 'Space' };
  }

  if (keyDef.isSpecial) {
    switch (keyDef.code) {
      case 'Backspace':
        return { t: 'fn', id: keyDef.code, w: 6, icon: 'back', al: 'r', aria: 'Backspace' };
      case 'Tab':
        return { t: 'fn', id: keyDef.code, w: 6, label: 'Tab', al: 'l', aria: 'Tab' };
      case 'CapsLock':
        return { t: 'fn', id: keyDef.code, w: 6, label: 'Caps', mod: 'caps', al: 'l', aria: 'Caps Lock' };
      case 'Enter':
        return { t: 'fn', id: keyDef.code, w: 8, icon: 'enter', al: 'r', aria: 'Enter' };
      case 'ShiftLeft':
        return {
          t: 'fn',
          id: keyDef.code,
          // Devanagari Row 4 has 10 char keys (no IntlBackslash), so ShiftLeft=8 + ShiftRight=10 keeps 58 cols
          w: scriptMode === 'hi' ? 8 : 7,
          icon: 'shift',
          label: 'Shift',
          mod: 'shift',
          al: 'l',
          aria: 'Shift',
        };
      case 'ShiftRight':
        return {
          t: 'fn',
          id: keyDef.code,
          w: scriptMode === 'hi' ? 10 : 7,
          icon: 'shift',
          label: 'Shift',
          mod: 'shift',
          al: 'r',
          aria: 'Shift',
        };
      case 'ControlLeft':
      case 'ControlRight':
        return { t: 'fn', id: keyDef.code, w: 5, label: 'Ctrl', mod: 'ctrl', aria: 'Control' };
      case 'AltLeft':
        return { t: 'fn', id: keyDef.code, w: 5, label: 'Alt', mod: 'alt', aria: 'Alt' };
      case 'AltRight':
        return { t: 'fn', id: keyDef.code, w: 5, label: 'AltGr', mod: 'altgr', aria: 'AltGr' };
      case 'Delete':
        return { t: 'fn', id: keyDef.code, w: 4, label: 'Del', aria: 'Delete' };
      case 'ArrowLeft':
        return { t: 'fn', id: keyDef.code, w: 4, icon: 'left', aria: 'Arrow Left' };
      case 'ArrowUp':
        return { t: 'fn', id: keyDef.code, w: 4, icon: 'up', aria: 'Arrow Up' };
      case 'ArrowDown':
        return { t: 'fn', id: keyDef.code, w: 4, icon: 'down', aria: 'Arrow Down' };
      case 'ArrowRight':
        return { t: 'fn', id: keyDef.code, w: 4, icon: 'right', aria: 'Arrow Right' };
      case 'Escape':
        return { t: 'fn', id: keyDef.code, w: 5, label: 'Esc', aria: 'Escape' };
      default:
        return { t: 'fn', id: keyDef.code, w: 4, label: keyDef.label, aria: keyDef.label };
    }
  }

  const normalMain = resolvePrimaryGlyph(keyDef.normal, keyDef.displayNormal);
  const normalSub = resolveSecondaryGlyph(keyDef.normal, keyDef.alt);
  const shiftMain = resolvePrimaryGlyph(keyDef.shift, keyDef.displayShift);
  const shiftSub = resolveSecondaryGlyph(keyDef.shift, keyDef.alt);
  const altPair: [string, string] | null =
    keyDef.alt !== undefined
      ? [
          resolvePrimaryGlyph(keyDef.alt, keyDef.displayAlt),
          isContextualVowel(keyDef.alt) ? keyDef.alt.dependent : '',
        ]
      : null;

  return {
    t: 'char',
    id: keyDef.code,
    h: keyDef.label,
    hs: keyDef.shiftLabel ?? null,
    n: [normalMain, normalSub],
    s: [shiftMain, shiftSub],
    a: altPair,
    w: 4,
  };
}

function mapRowsToVkbLayout(rows: KeyDefinition[][], scriptMode: 'pa' | 'hi'): VkbLayout {
  return {
    rows: rows.map((row) => row.map((keyDef) => mapKeyToVkbKey(keyDef, scriptMode))),
  };
}

export const VirtualGurmukhiKeyboard: React.FC<VirtualGurmukhiKeyboardProps> = ({
  isOpen,
  onClose,
  onInsertOutput,
  onInsertText,
  onBackspace,
  onDelete,
  onEnter,
  onTab,
  onNavigate,
  onUndo,
  onRedo,
  onCopy,
  onCut,
  onPaste,
  onSelectAll,
  onKeepFocus,
  externalShift,
  onShiftChange,
  externalAltOrCtrl,
  onAltOrCtrlChange,
  onMeasuredHeight,
  scriptMode = 'pa',
  hidePersistentHints,
}) => {
  const shouldHideHints = useHidePersistentHints(hidePersistentHints);
  const activeRows = scriptMode === 'hi' ? DEVANAGARI_KEYBOARD_ROWS : KEYBOARD_ROWS;
  const containerRef = useRef<HTMLDivElement>(null);
  const vkbRef = useRef<VkbInstance | null>(null);

  const [internalShift, setInternalShift] = useState<boolean>(false);
  const [isCapsLock, setIsCapsLock] = useState<boolean>(false);
  const [internalCtrl, setInternalCtrl] = useState<boolean>(false);
  const [internalAlt, setInternalAlt] = useState<boolean>(false);

  const isShift = externalShift !== undefined ? externalShift : internalShift;
  const isCtrl = internalCtrl;
  const isAlt =
    externalAltOrCtrl !== undefined
      ? (externalAltOrCtrl && !internalCtrl) || internalAlt
      : internalAlt;
  const effectiveShift = isShift !== isCapsLock;

  // Reset modifier states when switching keyboard languages so state never leaks
  useEffect(() => {
    setInternalShift(false);
    setIsCapsLock(false);
    setInternalCtrl(false);
    setInternalAlt(false);
    onShiftChange?.(false);
    onAltOrCtrlChange?.(false);
  }, [scriptMode, onShiftChange, onAltOrCtrlChange]);

  const updateShift = useCallback(
    (newShift: boolean) => {
      setInternalShift(newShift);
      onShiftChange?.(newShift);
    },
    [onShiftChange]
  );

  const updateCtrl = useCallback(
    (newCtrl: boolean) => {
      setInternalCtrl(newCtrl);
      onAltOrCtrlChange?.(newCtrl || internalAlt);
    },
    [internalAlt, onAltOrCtrlChange]
  );

  const updateAlt = useCallback(
    (newAlt: boolean) => {
      setInternalAlt(newAlt);
      onAltOrCtrlChange?.(newAlt || internalCtrl);
    },
    [internalCtrl, onAltOrCtrlChange]
  );

  const handleKeyClick = useCallback(
    (keyDef: KeyDefinition) => {
      if (keyDef.code === 'Backspace') {
        onBackspace();
        onKeepFocus?.();
        return;
      }
      if (keyDef.code === 'Delete') {
        onDelete?.();
        onKeepFocus?.();
        return;
      }
      if (keyDef.code === 'Enter') {
        onEnter?.();
        onKeepFocus?.();
        return;
      }
      if (keyDef.code === 'Tab') {
        onTab?.();
        onKeepFocus?.();
        return;
      }
      if (
        keyDef.code === 'ArrowLeft' ||
        keyDef.code === 'ArrowRight' ||
        keyDef.code === 'ArrowUp' ||
        keyDef.code === 'ArrowDown'
      ) {
        onNavigate?.(keyDef.code);
        onKeepFocus?.();
        return;
      }
      if (keyDef.code === 'CapsLock') {
        setIsCapsLock((prev) => !prev);
        onKeepFocus?.();
        return;
      }
      if (keyDef.code === 'ShiftLeft' || keyDef.code === 'ShiftRight') {
        updateShift(!isShift);
        onKeepFocus?.();
        return;
      }
      if (keyDef.code.startsWith('Control')) {
        updateCtrl(!isCtrl);
        onKeepFocus?.();
        return;
      }
      if (keyDef.code.startsWith('Alt')) {
        updateAlt(!isAlt);
        onKeepFocus?.();
        return;
      }
      if (keyDef.code === 'Escape') {
        onClose();
        return;
      }

      // 2. Virtual Ctrl: invokes editor shortcuts; never inserts text
      if (isCtrl) {
        if (!isAlt) {
          if (keyDef.code === 'KeyC') onCopy?.();
          else if (keyDef.code === 'KeyV') onPaste?.();
          else if (keyDef.code === 'KeyX') onCut?.();
          else if (keyDef.code === 'KeyZ') onUndo?.();
          else if (keyDef.code === 'KeyY') onRedo?.();
          else if (keyDef.code === 'KeyA') onSelectAll?.();
        }
        updateCtrl(false);
        if (isAlt) updateAlt(false);
        if (isShift) updateShift(false);
        onKeepFocus?.();
        return;
      }

      if (keyDef.code === 'Space') {
        if (onInsertOutput) {
          onInsertOutput(' ');
        } else if (onInsertText) {
          onInsertText(' ');
        }
        if (isShift) updateShift(false);
        if (isAlt) updateAlt(false);
        onKeepFocus?.();
        return;
      }

      // 3. Virtual Alt/AltGr: alternate character layer only (never falls back to normal text)
      if (isAlt) {
        if (keyDef.alt !== undefined) {
          if (onInsertOutput) {
            onInsertOutput(keyDef.alt);
          } else if (onInsertText) {
            onInsertText(typeof keyDef.alt === 'string' ? keyDef.alt : keyDef.alt.independent);
          }
        }
        updateAlt(false);
        if (isShift) updateShift(false);
        onKeepFocus?.();
        return;
      }

      const output = effectiveShift ? keyDef.shift : keyDef.normal;

      if (output) {
        if (onInsertOutput) {
          onInsertOutput(output);
        } else if (onInsertText) {
          onInsertText(typeof output === 'string' ? output : output.independent);
        }
        // One-shot on-screen Shift resets after inserting a character; CapsLock remains locked
        if (isShift) updateShift(false);
        onKeepFocus?.();
      }
    },
    [
      onBackspace,
      onKeepFocus,
      onDelete,
      onEnter,
      onTab,
      onNavigate,
      updateShift,
      isShift,
      updateCtrl,
      isCtrl,
      updateAlt,
      isAlt,
      onClose,
      onCopy,
      onPaste,
      onCut,
      onUndo,
      onRedo,
      onSelectAll,
      onInsertOutput,
      onInsertText,
      effectiveShift,
    ]
  );

  const activeRowsRef = useRef(activeRows);
  activeRowsRef.current = activeRows;
  const handleKeyClickRef = useRef(handleKeyClick);
  handleKeyClickRef.current = handleKeyClick;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // Mount VKB once into containerRef
  useEffect(() => {
    const host = containerRef.current;
    if (!host || !window.VKB) return;
    host.innerHTML = '';

    const instance = window.VKB.mount(host, {
      layout: mapRowsToVkbLayout(activeRowsRef.current, scriptMode),
      lang: scriptMode,
      title: 'Virtual Keyboard',
      mode: 'normal',
      mods: null,
      showSecondary: true,
      open: isOpen,
      modeLabels: {
        close: 'Close',
      },
      onKey: ({ id }) => {
        for (const row of activeRowsRef.current) {
          const found = row.find((k) => k.code === id);
          if (found) {
            handleKeyClickRef.current(found);
            return;
          }
        }
      },
      onClose: () => {
        onCloseRef.current();
      },
    });

    vkbRef.current = instance;

    return () => {
      vkbRef.current = null;
      host.innerHTML = '';
    };
    // Mount once; updates are pushed via setLayout / setMode / open / close
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync layout when scriptMode changes
  useEffect(() => {
    if (!vkbRef.current) return;
    vkbRef.current.setLayout(mapRowsToVkbLayout(activeRows, scriptMode), scriptMode);
  }, [activeRows, scriptMode]);

  // Sync open/close state with VKB Motion lifecycle
  useEffect(() => {
    if (!vkbRef.current) return;
    if (isOpen) {
      vkbRef.current.open();
    } else {
      vkbRef.current.close();
      vkbRef.current.el.querySelectorAll('[data-pressed]').forEach((node) => {
        node.removeAttribute('data-pressed');
      });
    }
  }, [isOpen]);

  // Sync mode and modifier lighting via setMode()
  useEffect(() => {
    if (!vkbRef.current) return;
    const vkbMode: VkbMode = isAlt && !isCtrl ? 'alt' : effectiveShift ? 'shift' : 'normal';
    const vkbMods: VkbMods = {
      shift: isShift,
      alt: isAlt,
      altgr: isAlt,
      caps: isCapsLock,
      ctrl: isCtrl,
    };
    vkbRef.current.setMode(vkbMode, vkbMods);

    // Ensure char keys expose screen-reader names via aria-label (README §1)
    vkbRef.current.el.querySelectorAll<HTMLButtonElement>('.vkb-key[data-k]').forEach((btn) => {
      const mainEl = btn.querySelector('.vkb-key__main');
      if (!mainEl) return;
      const hintEl = btn.querySelector('.vkb-key__hint');
      const mainText = mainEl.textContent || '';
      const hintText = hintEl?.textContent || '';
      btn.setAttribute(
        'aria-label',
        hintText ? `${mainText} (${hintText.toUpperCase()})` : mainText
      );
    });
  }, [isAlt, isCtrl, effectiveShift, isShift, isCapsLock, scriptMode]);

  // Respect Hide tooltips setting on the close button (the only tooltip in VKB)
  useEffect(() => {
    if (!vkbRef.current) return;
    const closeBtn = vkbRef.current.el.querySelector('[data-vclose]');
    if (!closeBtn) return;
    if (shouldHideHints) {
      closeBtn.removeAttribute('title');
    } else {
      closeBtn.setAttribute('title', 'Close');
    }
  }, [shouldHideHints, scriptMode]);

  // Physical keyboard listeners: mode sync, Esc to close, and press()/release() feedback
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;

      vkbRef.current?.press(e.code);

      if (e.key === 'Shift') {
        updateShift(true);
      }
      if (e.key === 'CapsLock') {
        setIsCapsLock(Boolean(e.getModifierState?.('CapsLock')));
      }
      if (e.key === 'Control') {
        updateCtrl(true);
      }
      if (e.key === 'Alt') {
        updateAlt(true);
      }
      if (e.key === 'Escape') {
        onClose();
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (!isOpen) return;

      vkbRef.current?.release(e.code);

      if (e.key === 'Shift') {
        updateShift(false);
      }
      if (e.key === 'Control') {
        updateCtrl(false);
      }
      if (e.key === 'Alt') {
        updateAlt(false);
      }
    };

    const handleBlur = () => {
      vkbRef.current?.el.querySelectorAll('[data-pressed]').forEach((node) => {
        node.removeAttribute('data-pressed');
      });
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleBlur);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleBlur);
    };
  }, [isOpen, updateShift, updateCtrl, updateAlt, onClose]);

  // Measure keyboard height accurately using ResizeObserver
  useEffect(() => {
    const vkbEl = vkbRef.current?.el || containerRef.current;
    if (!vkbEl) return;

    const updateHeight = () => {
      const height = vkbEl.offsetHeight;
      if (height > 0 && onMeasuredHeight) {
        onMeasuredHeight(height);
      }
    };

    updateHeight();

    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        for (const entry of entries) {
          const h = entry.borderBoxSize?.[0]?.blockSize ?? entry.contentRect.height;
          if (h > 0 && onMeasuredHeight) {
            onMeasuredHeight(Math.round(h));
          }
        }
      });
      ro.observe(vkbEl);
      return () => ro.disconnect();
    }
  }, [onMeasuredHeight, isOpen]);

  const handlePreventFocusLoss = (e: React.SyntheticEvent) => {
    if ((e.target as HTMLElement)?.closest?.('[data-vclose]')) return;
    e.preventDefault();
  };

  return (
    <div
      ref={containerRef}
      onMouseDown={handlePreventFocusLoss}
      onPointerDown={handlePreventFocusLoss}
      style={{
        width: 'min(var(--vkb-width, 880px), 100%)',
        pointerEvents: isOpen ? 'auto' : 'none',
      }}
    />
  );
};
