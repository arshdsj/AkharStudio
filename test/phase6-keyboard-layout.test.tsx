// @vitest-environment jsdom
import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';

import { App } from '../src/renderer/App';
import { I18nProvider } from '../src/renderer/context/I18nContext';
import { ScreenplayCanvas } from '../src/renderer/components/ScreenplayCanvas';
import { ScriptDraft, TitleMetadata } from '../src/types/screenplay';
import { ProseMirrorEditorHandle } from '../src/renderer/components/ProseMirrorEditor';

const makeDraft = (id = 'draft-1', blockCount = 12): ScriptDraft => ({
  id,
  name: 'Draft 1',
  isMain: true,
  createdAt: new Date().toISOString(),
  modifiedAt: new Date().toISOString(),
  blocks: Array.from({ length: blockCount }, (_, i) => ({
    id: `${id}-b-${i}`,
    type: i % 2 === 0 ? 'action' : 'dialogue',
    text: i % 2 === 0 ? `Action line ${i + 1} ਸਤਿ ਸ੍ਰੀ ਅकाल` : `Dialogue line ${i + 1} नमस्ते`,
  })),
});

const makeMetadata = (): TitleMetadata => ({
  title: 'Test Script',
  author: 'Test Author',
  basedOn: '',
  contact: '',
  rights: '',
});

describe('Phase 6: Virtual Keyboard Layout, Screen Anchoring & Scroll Preservation', () => {
  beforeEach(() => {
    localStorage.clear();
    // Skip welcome modal so editor workspace renders directly
    localStorage.setItem('akhar_has_seen_welcome', 'true');
  });

  afterEach(() => {
    cleanup();
  });

  it('keeps StatusChip, UndoRedoPill, LeftSidebar and toolbars stationary while only editor viewport resizes', () => {
    const { container } = render(
      <I18nProvider>
        <App />
      </I18nProvider>
    );

    const scroller = screen.getByTestId('screenplay-canvas-scroller');
    const dock = screen.getByTestId('virtual-keyboard-dock');
    const editorColumn = dock.parentElement!;
    const sidebar = container.querySelector('.ds-panel-container') as HTMLElement;
    const leftToolbar = container.querySelector('.left-formatting-toolbar') as HTMLElement;
    const rightToolbar = container.querySelector('.ds-rail-dock') as HTMLElement;
    const undoRedoPill = container.querySelector('.undo-redo-pill') as HTMLElement;
    const statusChip = screen
      .getByTitle(/Keyboard Shortcuts & Punjabi Typing Guide/i)
      .closest('div.fixed') as HTMLElement;

    // 1. Structural anchoring: dock and scroller share the same editor column, separate from sidebar & toolbars
    expect(editorColumn).toContainElement(scroller);
    expect(editorColumn).toContainElement(dock);
    expect(editorColumn).not.toContainElement(sidebar);
    expect(editorColumn).not.toContainElement(leftToolbar);
    expect(editorColumn).not.toContainElement(rightToolbar);
    expect(editorColumn).not.toContainElement(undoRedoPill);
    expect(dock.style.height).toBe('0px');

    const initialStatusBottom = statusChip.style.bottom;
    const initialUndoBottom = undoRedoPill.style.bottom;
    const initialLeftToolbarTop = leftToolbar.style.top;

    // 2. Open Gurmukhi virtual keyboard via LeftFormattingToolbar toggle
    const kbToggleBtn = screen.getByRole('button', { name: /Virtual Gurmukhi Keyboard/i });
    fireEvent.click(kbToggleBtn);

    expect(dock.style.height).not.toBe('0px');
    expect(screen.getByRole('region', { name: /Virtual Gurmukhi Keyboard/i })).toHaveAttribute(
      'aria-hidden',
      'false'
    );

    // Persistent controls must not move
    expect(statusChip.style.bottom).toBe(initialStatusBottom);
    expect(undoRedoPill.style.bottom).toBe(initialUndoBottom);
    expect(leftToolbar.style.top).toBe(initialLeftToolbarTop);

    // 3. Repeated open/close cycles must not accumulate offsets
    for (let i = 0; i < 3; i++) {
      fireEvent.click(kbToggleBtn); // close
      expect(dock.style.height).toBe('0px');
      fireEvent.click(kbToggleBtn); // open
      expect(dock.style.height).not.toBe('0px');
    }

    // Close via keyboard Close button
    fireEvent.click(screen.getByRole('button', { name: /Close Virtual Keyboard/i }));
    expect(dock.style.height).toBe('0px');
    expect(statusChip.style.bottom).toBe(initialStatusBottom);
    expect(undoRedoPill.style.bottom).toBe(initialUndoBottom);
  });

  it('collapses keyboard dock when switching to English mode and preserves anchoring on window resize', () => {
    render(
      <I18nProvider>
        <App />
      </I18nProvider>
    );
    const dock = screen.getByTestId('virtual-keyboard-dock');
    const kbToggleBtn = screen.getByRole('button', { name: /Virtual Gurmukhi Keyboard/i });

    fireEvent.click(kbToggleBtn);
    expect(dock.style.height).not.toBe('0px');

    // Simulate window resize while keyboard is open
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    expect(dock.style.height).not.toBe('0px');

    // Open sidebar and switch input language via Language radiogroup (Punjabi -> Hindi -> English)
    fireEvent.click(screen.getByRole('button', { name: /Expand Left Sidebar/i }));
    const radios = screen.getAllByRole('radio');
    // Find Hindi & English radio buttons in the language selector
    const hindiRadio = radios.find((el) => /हिन्दी|Hindi/i.test(el.textContent || ''));
    const englishRadio = radios.find((el) => /English/i.test(el.textContent || ''));
    expect(hindiRadio).toBeTruthy();
    expect(englishRadio).toBeTruthy();

    fireEvent.click(hindiRadio!); // pa -> hi
    expect(screen.getByRole('region', { name: /Virtual Devanagari Keyboard/i })).toHaveAttribute(
      'aria-hidden',
      'false'
    );
    expect(dock.style.height).not.toBe('0px');

    fireEvent.click(englishRadio!); // hi -> en
    expect(dock.style.height).toBe('0px');
  });

  it('scrolls minimally on open when caret is covered and does not restore/jump scrollTop on close', () => {
    const draft = makeDraft('scroll-draft', 8);
    const meta = makeMetadata();
    const editorRef = React.createRef<ProseMirrorEditorHandle>();

    const { rerender } = render(
      <div style={{ height: '800px', display: 'flex', flexDirection: 'column' }}>
        <ScreenplayCanvas
          ref={editorRef}
          draft={draft}
          metadata={meta}
          onMetadataChange={vi.fn()}
          onDraftChange={vi.fn()}
          contdSetting="on"
          inputMode="pa"
          isVirtualKeyboardOpen={false}
          keyboardHeight={296}
          onTriggerContdPrompt={vi.fn()}
          paperSize="letter"
          zoom={100}
          onFocusTitle={vi.fn()}
          onFocusBlock={vi.fn()}
        />
      </div>
    );

    const scroller = screen.getByTestId('screenplay-canvas-scroller') as HTMLDivElement;
    // Mock geometry: scroller bottom at 800, scrollTop = 240
    scroller.scrollTop = 240;
    scroller.scrollBy = vi.fn(({ top }: any) => {
      scroller.scrollTop += top || 0;
    }) as any;
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
      top: 84,
      bottom: 800,
      left: 0,
      right: 1280,
      width: 1280,
      height: 716,
      x: 0,
      y: 84,
      toJSON: () => ({}),
    });
    vi.spyOn(scroller.parentElement!, 'getBoundingClientRect').mockReturnValue({
      top: 84,
      bottom: 800,
      left: 0,
      right: 1280,
      width: 1280,
      height: 716,
      x: 0,
      y: 84,
      toJSON: () => ({}),
    });

    // Mock caret near bottom at initial scrollTop=240 (y = 700, moves up as scroller.scrollTop increases)
    const getSelectionSpy = vi.spyOn(window, 'getSelection').mockImplementation(() => ({
      rangeCount: 1,
      getRangeAt: () => ({
        getBoundingClientRect: () => {
          const scrolledDelta = scroller.scrollTop - 240;
          return {
            top: 680 - scrolledDelta,
            bottom: 700 - scrolledDelta,
            left: 200,
            right: 202,
            width: 2,
            height: 20,
          };
        },
      }),
    }) as any);

    rerender(
      <div style={{ height: '800px', display: 'flex', flexDirection: 'column' }}>
        <ScreenplayCanvas
          ref={editorRef}
          draft={draft}
          metadata={meta}
          onMetadataChange={vi.fn()}
          onDraftChange={vi.fn()}
          contdSetting="on"
          inputMode="pa"
          isVirtualKeyboardOpen={true}
          keyboardHeight={296}
          onTriggerContdPrompt={vi.fn()}
          paperSize="letter"
          zoom={100}
          onFocusTitle={vi.fn()}
          onFocusBlock={vi.fn()}
        />
      </div>
    );

    // Caret was below visible threshold (800 - 296 - 48 = 456), so it scrolled down minimally
    expect(scroller.scrollBy).toHaveBeenCalledTimes(1);
    expect(scroller.scrollTop).toBe(484);

    // Close keyboard -> should NOT restore pre-open scrollTop (240); stays at 484
    rerender(
      <div style={{ height: '800px', display: 'flex', flexDirection: 'column' }}>
        <ScreenplayCanvas
          ref={editorRef}
          draft={draft}
          metadata={meta}
          onMetadataChange={vi.fn()}
          onDraftChange={vi.fn()}
          contdSetting="on"
          inputMode="pa"
          isVirtualKeyboardOpen={false}
          keyboardHeight={0}
          onTriggerContdPrompt={vi.fn()}
          paperSize="letter"
          zoom={100}
          onFocusTitle={vi.fn()}
          onFocusBlock={vi.fn()}
        />
      </div>
    );

    expect(scroller.scrollTop).toBe(484);

    // Repeat open/close cycles (including Hindi) -> caret is now at y=456 <= threshold, so no accumulated scroll
    for (const mode of ['hi', 'pa'] as const) {
      rerender(
        <div style={{ height: '800px', display: 'flex', flexDirection: 'column' }}>
          <ScreenplayCanvas
            ref={editorRef}
            draft={draft}
            metadata={meta}
            onMetadataChange={vi.fn()}
            onDraftChange={vi.fn()}
            contdSetting="on"
            inputMode={mode}
            isVirtualKeyboardOpen={true}
            keyboardHeight={296}
            onTriggerContdPrompt={vi.fn()}
            paperSize="letter"
            zoom={100}
            onFocusTitle={vi.fn()}
            onFocusBlock={vi.fn()}
          />
        </div>
      );
      expect(scroller.scrollTop).toBe(484);

      rerender(
        <div style={{ height: '800px', display: 'flex', flexDirection: 'column' }}>
          <ScreenplayCanvas
            ref={editorRef}
            draft={draft}
            metadata={meta}
            onMetadataChange={vi.fn()}
            onDraftChange={vi.fn()}
            contdSetting="on"
            inputMode={mode}
            isVirtualKeyboardOpen={false}
            keyboardHeight={0}
            onTriggerContdPrompt={vi.fn()}
            paperSize="letter"
            zoom={100}
            onFocusTitle={vi.fn()}
            onFocusBlock={vi.fn()}
          />
        </div>
      );
      expect(scroller.scrollTop).toBe(484);
    }

    getSelectionSpy.mockRestore();
  });
});
