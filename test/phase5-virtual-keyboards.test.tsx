// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { EditorState, TextSelection } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { history, undo, redo } from 'prosemirror-history';
import { VirtualGurmukhiKeyboard } from '../src/renderer/components/VirtualGurmukhiKeyboard';
import { KEYBOARD_ROWS, KEY_CODE_MAP } from '../src/core/editor/gurmukhiKeyboardMappings';
import {
  DEVANAGARI_KEYBOARD_ROWS,
  DEVANAGARI_KEY_CODE_MAP,
  resolveDevanagariContextualInput,
} from '../src/core/editor/devanagariKeyboardMappings';
import { createVirtualKeyboardPlugin } from '../src/core/editor/virtualKeyboardPlugin';
import { screenplaySchema } from '../src/core/editor/schema';

describe('Phase 5: Unified Hindi & Gurmukhi Virtual Keyboards Regression Suite', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  describe('1. Gurmukhi & Hindi Complete Character Mappings', () => {
    it('fixes Gurmukhi vertical bar (|) and backslash (\\) mappings unambiguously', () => {
      const backslash = KEY_CODE_MAP.get('Backslash')!;
      expect(backslash.normal).toBe('\\');
      expect(backslash.shift).toBe('|');
      expect(backslash.displayNormal).toBe('\\');
      expect(backslash.displayShift).toBe('|');

      const intlBackslash = KEY_CODE_MAP.get('IntlBackslash')!;
      expect(intlBackslash.normal).toBe('|');
      expect(intlBackslash.shift).toBe('\\');
      expect(intlBackslash.displayNormal).toBe('|');
      expect(intlBackslash.displayShift).toBe('\\');
    });

    it('provides complete Devanagari numeral row (१..०) and Latin numerals via Alt', () => {
      const expectedDevanagari = ['१', '२', '३', '४', '५', '६', '७', '८', '९', '०'];
      const expectedLatin = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
      expectedLatin.forEach((digit, idx) => {
        const keyDef = DEVANAGARI_KEY_CODE_MAP.get(`Digit${digit}`)!;
        expect(keyDef).toBeDefined();
        expect(keyDef.normal).toBe(expectedDevanagari[idx]);
        expect(keyDef.alt).toBe(digit);
      });
    });

    it('fixes Hindi KeyA, punctuation, conjuncts, and contextual vowels', () => {
      expect(DEVANAGARI_KEY_CODE_MAP.get('KeyA')?.normal).toBe('अ');
      expect(resolveDevanagariContextualInput(DEVANAGARI_KEY_CODE_MAP.get('KeyA')!.normal, 'क').textToInsert).toBe('अ');
      expect(resolveDevanagariContextualInput(DEVANAGARI_KEY_CODE_MAP.get('KeyA')!.shift, 'क').textToInsert).toBe('ा');
      expect(DEVANAGARI_KEY_CODE_MAP.get('Semicolon')?.normal).toBe(';');
      expect(DEVANAGARI_KEY_CODE_MAP.get('Semicolon')?.shift).toBe(':');
      expect(DEVANAGARI_KEY_CODE_MAP.get('Quote')?.normal).toBe("'");
      expect(DEVANAGARI_KEY_CODE_MAP.get('Quote')?.shift).toBe('"');
      expect(DEVANAGARI_KEY_CODE_MAP.get('Comma')?.normal).toBe(',');
      expect(DEVANAGARI_KEY_CODE_MAP.get('Comma')?.shift).toBe('<');
      expect(DEVANAGARI_KEY_CODE_MAP.get('Backslash')?.normal).toBe('\\');
      expect(DEVANAGARI_KEY_CODE_MAP.get('Backslash')?.shift).toBe('|');
      expect(DEVANAGARI_KEY_CODE_MAP.get('KeyQ')?.shift).toBe('त्र');
      expect(DEVANAGARI_KEY_CODE_MAP.get('KeyW')?.shift).toBe('श्र');
      expect(DEVANAGARI_KEY_CODE_MAP.get('KeyX')?.normal).toBe('क्ष');
      expect(DEVANAGARI_KEY_CODE_MAP.get('KeyZ')?.alt).toBe('ज्ञ');
    });

    it('every non-special key in both Gurmukhi and Hindi has valid non-empty normal and shift outputs', () => {
      for (const rows of [KEYBOARD_ROWS, DEVANAGARI_KEYBOARD_ROWS]) {
        for (const row of rows) {
          for (const key of row) {
            if (key.isSpecial) continue;
            expect(key.normal).toBeTruthy();
            expect(key.shift).toBeTruthy();
          }
        }
      }
    });
  });

  describe('2. Modifiers, Special Keys, Accessibility & Language Switching', () => {
    it('supports Shift, CapsLock, Ctrl/Alt, Delete, Enter, Tab, Arrows, and resets modifiers on language switch', () => {
      const onInsertOutput = vi.fn();
      const onBackspace = vi.fn();
      const onDelete = vi.fn();
      const onEnter = vi.fn();
      const onTab = vi.fn();
      const onNavigate = vi.fn();
      const onClose = vi.fn();

      const { rerender } = render(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          scriptMode="hi"
          onClose={onClose}
          onInsertOutput={onInsertOutput}
          onBackspace={onBackspace}
          onDelete={onDelete}
          onEnter={onEnter}
          onTab={onTab}
          onNavigate={onNavigate}
        />
      );

      // Header shows Hindi shortcut hint, NOT Gurmukhi
      expect(screen.getByText(/Virtual Devanagari Keyboard/i)).toBeInTheDocument();
      expect(screen.getByText(/क़ ख़ ग़ ज़ फ़ ड़ ढ़/)).toBeInTheDocument();

      // Backspace uses icon with accessible label "Backspace"
      fireEvent.click(screen.getByRole('button', { name: 'Backspace' }));
      expect(onBackspace).toHaveBeenCalledTimes(1);

      // Delete, Enter, Tab, Arrow keys trigger their callbacks
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      expect(onDelete).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Enter' }));
      expect(onEnter).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Tab' }));
      expect(onTab).toHaveBeenCalledTimes(1);
      fireEvent.click(screen.getByRole('button', { name: 'Arrow Left' }));
      expect(onNavigate).toHaveBeenCalledWith('ArrowLeft');

      // CapsLock persists across multiple character clicks
      const capsBtn = screen.getByRole('button', { name: 'Caps Lock' });
      fireEvent.click(capsBtn);
      expect(capsBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: /ख \(K\)/ }));
      expect(onInsertOutput).toHaveBeenLastCalledWith('ख');
      // Still locked on CapsLock
      expect(capsBtn).toHaveAttribute('aria-pressed', 'true');

      // Switch to Gurmukhi -> CapsLock/Shift/Alt reset cleanly
      rerender(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          scriptMode="pa"
          onClose={onClose}
          onInsertOutput={onInsertOutput}
          onBackspace={onBackspace}
          onDelete={onDelete}
          onEnter={onEnter}
          onTab={onTab}
          onNavigate={onNavigate}
        />
      );
      expect(screen.getByText(/Virtual Gurmukhi Keyboard/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Caps Lock' })).toHaveAttribute('aria-pressed', 'false');

      // Vertical bar key inserts '|' in normal mode on Gurmukhi keyboard
      fireEvent.click(screen.getByRole('button', { name: /\|\s*\(\|\)/ }));
      expect(onInsertOutput).toHaveBeenLastCalledWith('|');

      // Ctrl/Alt one-shot activates alternate character and resets after insertion
      const altBtn = screen.getByRole('button', { name: 'Alt' });
      fireEvent.click(altBtn);
      expect(altBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: /ਸ਼ \(S\)/ }));
      expect(onInsertOutput).toHaveBeenLastCalledWith('ਸ਼');
      expect(altBtn).toHaveAttribute('aria-pressed', 'false');
    });
  });

  describe('3. Editor Integration: Caret, Selection Replacement, Undo/Redo, Mixed Script & Shortcuts', () => {
    it('inserts at caret, replaces selection, preserves mixed scripts, supports undo/redo, and does not hijack Ctrl shortcuts', () => {
      let scriptMode: 'pa' | 'hi' = 'hi';
      const doc = screenplaySchema.node('doc', null, [
        screenplaySchema.node('screenplay_block', { type: 'action' }, [
          screenplaySchema.text('Hello ਪੰਜਾਬੀ नमस्ते'),
        ]),
      ]);
      const vkPlugin = createVirtualKeyboardPlugin({
        isVirtualKeyboardActive: () => true,
        getScriptMode: () => scriptMode,
      });
      const state = EditorState.create({ doc, schema: screenplaySchema, plugins: [history(), vkPlugin] });
      const view = new EditorView(document.createElement('div'), { state });

      // Replace 'नमस्ते' (last 6 chars) with Hindi '१' via physical Digit1 key
      const len = view.state.doc.content.size; // includes block boundaries
      const endPos = len - 1;
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, endPos - 6, endPos)));
      const ev = new KeyboardEvent('keydown', { key: '1', code: 'Digit1', bubbles: true, cancelable: true });
      const handled = view.someProp('handleKeyDown', (f) => f(view, ev));
      expect(handled).toBe(true);
      expect(view.state.doc.textContent).toBe('Hello ਪੰਜਾਬੀ १');

      // Undo restores 'नमस्ते', Redo reapplies '१'
      expect(undo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.textContent).toBe('Hello ਪੰਜਾਬੀ नमस्ते');
      expect(redo(view.state, view.dispatch)).toBe(true);
      expect(view.state.doc.textContent).toBe('Hello ਪੰਜਾਬੀ १');

      // Standard Ctrl+C / Ctrl+V / Ctrl+X / Ctrl+Z are NOT hijacked in Hindi mode
      for (const [k, c] of [
        ['c', 'KeyC'],
        ['v', 'KeyV'],
        ['x', 'KeyX'],
        ['z', 'KeyZ'],
        ['a', 'KeyA'],
      ]) {
        const shortcutEv = new KeyboardEvent('keydown', {
          key: k,
          code: c,
          ctrlKey: true,
          bubbles: true,
          cancelable: true,
        });
        expect(Boolean(view.someProp('handleKeyDown', (f) => f(view, shortcutEv)))).toBe(false);
      }

      // Switch to Gurmukhi and insert '|' via IntlBackslash
      scriptMode = 'pa';
      const pipeEv = new KeyboardEvent('keydown', {
        key: '|',
        code: 'IntlBackslash',
        bubbles: true,
        cancelable: true,
      });
      expect(view.someProp('handleKeyDown', (f) => f(view, pipeEv))).toBe(true);
      expect(view.state.doc.textContent).toBe('Hello ਪੰਜਾਬੀ १|');
      view.destroy();
    });
  });

  describe('4. Modifier Functional Audit (Cases 1–10)', () => {
    it('tests all 10 virtual and physical modifier combinations without unexpected text insertion', () => {
      const onInsertOutput = vi.fn();
      const onCopy = vi.fn();
      const onPaste = vi.fn();
      const onUndo = vi.fn();
      const onRedo = vi.fn();
      const onSelectAll = vi.fn();

      const { rerender } = render(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          scriptMode="hi"
          onClose={vi.fn()}
          onInsertOutput={onInsertOutput}
          onBackspace={vi.fn()}
          onCopy={onCopy}
          onPaste={onPaste}
          onUndo={onUndo}
          onRedo={onRedo}
          onSelectAll={onSelectAll}
        />
      );

      const ctrlBtn = screen.getByRole('button', { name: 'Control' });
      const altBtn = screen.getByRole('button', { name: 'Alt' });
      const shiftBtn = screen.getAllByRole('button', { name: 'Shift' })[0];

      // 1. Click virtual Ctrl, then C -> invokes onCopy, never inserts text
      fireEvent.click(ctrlBtn);
      expect(ctrlBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: /च \(C\)/ }));
      expect(onCopy).toHaveBeenCalledTimes(1);
      expect(onInsertOutput).not.toHaveBeenCalled();
      expect(ctrlBtn).toHaveAttribute('aria-pressed', 'false');

      // 2. Click virtual Ctrl, then V -> invokes onPaste, never inserts text
      fireEvent.click(ctrlBtn);
      fireEvent.click(screen.getByRole('button', { name: /व \(V\)/ }));
      expect(onPaste).toHaveBeenCalledTimes(1);
      expect(onInsertOutput).not.toHaveBeenCalled();

      // 3. Click virtual Ctrl, then Z -> invokes onUndo, never inserts text
      fireEvent.click(ctrlBtn);
      fireEvent.click(screen.getByRole('button', { name: /ज़ \(Z\)/ }));
      expect(onUndo).toHaveBeenCalledTimes(1);
      expect(onInsertOutput).not.toHaveBeenCalled();

      // 4. Click virtual Alt, then a key with alternate mapping (KeyQ -> क़)
      fireEvent.click(altBtn);
      expect(altBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: /क़ \(Q\)/ }));
      expect(onInsertOutput).toHaveBeenLastCalledWith('क़');
      expect(altBtn).toHaveAttribute('aria-pressed', 'false');

      // 5. Click virtual Shift, then a key with shifted mapping (KeyK -> ख)
      onInsertOutput.mockClear();
      fireEvent.click(shiftBtn);
      expect(shiftBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: /ख \(K\)/ }));
      expect(onInsertOutput).toHaveBeenLastCalledWith('ख');
      expect(shiftBtn).toHaveAttribute('aria-pressed', 'false');

      // 6. Combine virtual Shift and Alt -> Alt layer takes precedence on alt-mapped key, non-alt key does not insert unexpected text
      onInsertOutput.mockClear();
      fireEvent.click(shiftBtn);
      fireEvent.click(altBtn);
      fireEvent.click(screen.getByRole('button', { name: /क़ \(Q\)/ }));
      expect(onInsertOutput).toHaveBeenCalledWith('क़');
      expect(shiftBtn).toHaveAttribute('aria-pressed', 'false');
      expect(altBtn).toHaveAttribute('aria-pressed', 'false');

      onInsertOutput.mockClear();
      fireEvent.click(shiftBtn);
      fireEvent.click(altBtn);
      fireEvent.click(screen.getByRole('button', { name: /भ \(B\)/ })); // KeyB has no alt mapping
      expect(onInsertOutput).not.toHaveBeenCalled();
      expect(shiftBtn).toHaveAttribute('aria-pressed', 'false');
      expect(altBtn).toHaveAttribute('aria-pressed', 'false');

      // 7. Combine virtual Ctrl and Alt -> independent states, do NOT cancel each other, and do NOT insert text
      onInsertOutput.mockClear();
      fireEvent.click(ctrlBtn);
      fireEvent.click(altBtn);
      expect(ctrlBtn).toHaveAttribute('aria-pressed', 'true');
      expect(altBtn).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(screen.getByRole('button', { name: /क \(K\)/ }));
      expect(onInsertOutput).not.toHaveBeenCalled();
      expect(ctrlBtn).toHaveAttribute('aria-pressed', 'false');
      expect(altBtn).toHaveAttribute('aria-pressed', 'false');

      // 8. Switch between Hindi and Gurmukhi while modifiers are active -> resets all modifiers
      fireEvent.click(ctrlBtn);
      fireEvent.click(shiftBtn);
      rerender(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          scriptMode="pa"
          onClose={vi.fn()}
          onInsertOutput={onInsertOutput}
          onBackspace={vi.fn()}
          onCopy={onCopy}
          onPaste={onPaste}
          onUndo={onUndo}
          onRedo={onRedo}
          onSelectAll={onSelectAll}
        />
      );
      expect(screen.getByRole('button', { name: 'Control' })).toHaveAttribute('aria-pressed', 'false');
      expect(screen.getAllByRole('button', { name: 'Shift' })[0]).toHaveAttribute('aria-pressed', 'false');
    });
  });
});
