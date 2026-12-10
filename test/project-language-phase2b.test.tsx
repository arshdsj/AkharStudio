/**
 * project-language-phase2b.test.tsx - Phase 2B Active Project Language Integration Tests
 */

// @vitest-environment jsdom

import React from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { EditorState } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { AkharStudioLogo } from '../src/renderer/components/AkharStudioLogo';
import { HeaderRow1 } from '../src/renderer/components/HeaderRow1';
import { WelcomeScreen } from '../src/renderer/components/WelcomeScreen';
import { AboutModal } from '../src/renderer/components/AboutModal';
import { TransliteratedInput } from '../src/renderer/components/TransliteratedInput';
import { FindBar } from '../src/renderer/components/FindBar';
import { VirtualGurmukhiKeyboard } from '../src/renderer/components/VirtualGurmukhiKeyboard';
import { PasteConvertModal } from '../src/renderer/components/PasteConvertModal';
import { I18nProvider } from '../src/renderer/context/I18nContext';
import { CloudAuthProvider } from '../src/renderer/context/CloudAuthContext';
import { createDefaultProject } from '../src/core/model/ProjectModel';
import { commitTransliterationCandidate, createTransliterationPlugin } from '../src/core/editor/transliterationPlugin';
import { createVirtualKeyboardPlugin } from '../src/core/editor/virtualKeyboardPlugin';
import { resolveDevanagariContextualInput } from '../src/core/editor/devanagariKeyboardMappings';
import { createSpellcheckPlugin, ensureHindiSpellcheckerLoaded } from '../src/core/editor/spellcheckPlugin';
import { FontMetricsProvider } from '../src/core/layout/fontMetrics';
import { defaultHindiTransliterator } from '../src/core/hindi/defaultHindiEngine';
import { defaultTransliterator } from '../src/core/transliteration/defaultEngine';
import { HindiSpellchecker } from '../src/core/hindi/spellchecker';
import { GurmukhiLexicon } from '../src/core/transliteration/lexicon';
import { MultilingualSpellchecker } from '../src/core/spellcheck/multilingualSpellcheck';
import { getCharacterAvatarInitial, filterCharacters } from '../src/core/model/characterManager';
import { generateScreenplayHtml, generateCharacterSheetHtml } from '../src/core/export/pdfExporter';
import { screenplaySchema } from '../src/core/editor/schema';
import { draftToProseMirrorDoc } from '../src/core/editor/documentAdapter';
import { ScriptDraft } from '../src/types/screenplay';

describe('Phase 2B: Active Project Language Integration', () => {
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('1. Deterministic Language-Based Branding', () => {
    it('renders static brand for pa-Guru, hi-Deva, and en without timed or click alternation', () => {
      vi.useFakeTimers();

      const { rerender, container } = render(<AkharStudioLogo language="pa-Guru" />);
      expect(container.textContent).toContain('ਅੱਖਰ');
      expect(container.textContent).toContain('Studio');
      const initialPrefix = container.querySelector('.akhar-logo-prefix-enter');
      expect(initialPrefix).toBeTruthy();

      // Clicking or advancing 120s timer must NOT alternate the logo
      fireEvent.click(container.firstChild as HTMLElement);
      vi.advanceTimersByTime(150_000);
      expect(container.textContent).toContain('ਅੱਖਰ');

      rerender(<AkharStudioLogo language="hi-Deva" />);
      expect(container.textContent).toContain('अक्षर');
      expect(container.textContent).toContain('Studio');
      const hiPrefix = container.querySelector('.akhar-logo-prefix-enter');
      expect(hiPrefix).toBeTruthy();
      expect(hiPrefix).not.toBe(initialPrefix);

      rerender(<AkharStudioLogo language="en" />);
      expect(container.textContent).toContain('Akhar');
      expect(container.textContent).toContain('Studio');
      const enPrefix = container.querySelector('.akhar-logo-prefix-enter');
      expect(enPrefix).toBeTruthy();
      expect(enPrefix).not.toBe(hiPrefix);
    });

    it('renders WelcomeScreen and AboutModal branding from brandingLanguage', () => {
      const noop = () => {};
      const { rerender } = render(
        <I18nProvider>
          <WelcomeScreen
            isOpen={true}
            brandingLanguage="hi-Deva"
            recentProjects={[]}
            onNewDatabaseProject={noop}
            onOpenExternalFile={noop}
            onOpenRecent={noop}
            onRestoreBackup={noop}
          />
        </I18nProvider>
      );
      expect(screen.getByText('अक्षर Studio')).toBeTruthy();

      rerender(
        <I18nProvider>
          <WelcomeScreen
            isOpen={true}
            brandingLanguage="en"
            recentProjects={[]}
            onNewDatabaseProject={noop}
            onOpenExternalFile={noop}
            onOpenRecent={noop}
            onRestoreBackup={noop}
          />
        </I18nProvider>
      );
      expect(screen.getByText('Akhar Studio')).toBeTruthy();

      const { container } = render(
        <I18nProvider>
          <AboutModal isOpen={true} onClose={noop} brandingLanguage="hi-Deva" />
        </I18nProvider>
      );
      expect(container.textContent).toContain('अक्षर');

      const { container: headerContainer } = render(
        <CloudAuthProvider>
          <I18nProvider>
            <HeaderRow1
              title="सफ़र"
              onTitleChange={noop}
              saveStatus="clean"
              currentFilePath={null}
              onOpenLibrary={noop}
              onOpenSearch={noop}
              onRetrySave={noop}
              brandingLanguage="hi-Deva"
            />
          </I18nProvider>
        </CloudAuthProvider>
      );
      expect(headerContainer.textContent).toContain('अक्षर');
    });
  });

  describe('2. Default Language Settings UI', () => {
    it('renders Default Language options in GeneralSection and updates on selection', async () => {
      const { GeneralSection } = await import('../src/renderer/settings/GeneralSection');
      const { DEFAULT_APP_SETTINGS } = await import('../src/core/settings/settingsDefaults');
      const onUpdateGeneral = vi.fn();

      render(
        <GeneralSection
          settings={DEFAULT_APP_SETTINGS}
          onUpdateGeneral={onUpdateGeneral}
        />
      );

      expect(document.querySelector('[data-ui-language]')).toBeNull();
      const langGroup = screen.getByRole('radiogroup', { name: /Default language/i });
      expect(langGroup).toBeTruthy();

      const hiBtn = screen.getByRole('radio', { name: 'हिन्दी' });
      fireEvent.click(hiBtn);
      expect(onUpdateGeneral).toHaveBeenCalledWith('defaultLanguage', 'hi-Deva');
    });
  });

  describe('3. Editor, TransliteratedInput, FindBar, & Virtual Keyboard Hindi Paths', () => {
    it('applies Hindi transliteration candidate using defaultHindiTransliterator', () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const draft: ScriptDraft = {
        id: 'd1',
        name: 'Master Draft',
        isMain: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z',
        blocks: [{ id: 'b1', type: 'dialogue', text: '' }],
      };

      const plugin = createTransliterationPlugin(
        defaultTransliterator,
        () => {},
        () => 'hi',
        undefined,
        () => false,
        defaultHindiTransliterator
      );

      const view = new EditorView(host, {
        state: EditorState.create({
          doc: draftToProseMirrorDoc(draft),
          schema: screenplaySchema,
          plugins: [plugin],
        }),
      });

      const spy = vi.spyOn(defaultHindiTransliterator, 'recordSelection');
      const tr = view.state.tr.setMeta(plugin.spec.key!, {
        isActive: true,
        romanBuffer: 'namaste',
        candidates: ['नमस्ते'],
        candidateDetails: [],
        selectedIndex: 0,
        anchorPos: 1,
        lastCommitted: null,
        mode: 'hi',
      });
      view.dispatch(tr);

      commitTransliterationCandidate(view, 'नमस्ते', defaultHindiTransliterator);
      expect(spy).toHaveBeenCalledWith('नमस्ते', 'namaste');
      expect(view.state.doc.textContent).toContain('नमस्ते');

      view.destroy();
      host.remove();
    });

    it('renders Hindi candidate popup in TransliteratedInput and FindBar when inputMode="hi"', () => {
      const ControlledInput = ({ mode }: { mode: 'pa' | 'hi' | 'en' }) => {
        const [val, setVal] = React.useState('');
        return (
          <TransliteratedInput
            value={val}
            onChange={setVal}
            inputMode={mode}
            ariaLabel="Test Input"
          />
        );
      };

      const { rerender } = render(<ControlledInput mode="hi" />);
      const input = screen.getByLabelText('Test Input') as HTMLInputElement;
      fireEvent.keyDown(input, { key: 'n' });
      fireEvent.keyDown(input, { key: 'a' });
      fireEvent.keyDown(input, { key: 'm' });
      fireEvent.keyDown(input, { key: 'a' });
      fireEvent.keyDown(input, { key: 's' });
      fireEvent.keyDown(input, { key: 't' });
      fireEvent.keyDown(input, { key: 'e' });

      expect(document.body.textContent).toContain('नमस्ते');

      // English mode suppresses transliteration popup
      rerender(<ControlledInput mode="en" />);
      expect(document.body.textContent).not.toContain('नमस्ते');

      // FindBar accepts inputMode="hi" and commits Hindi candidate on Space
      const ControlledFindBar = () => {
        const [q, setQ] = React.useState('');
        return (
          <I18nProvider>
            <FindBar
              isOpen={true}
              query={q}
              onQueryChange={setQ}
              replaceText=""
              onReplaceTextChange={() => {}}
              matchesCount={0}
              activeIndex={-1}
              caseSensitive={false}
              onToggleCaseSensitive={() => {}}
              wholeWord={false}
              onToggleWholeWord={() => {}}
              onFindNext={() => {}}
              onFindPrev={() => {}}
              onReplace={() => {}}
              onReplaceAll={() => {}}
              onClose={() => {}}
              inputMode="hi"
            />
          </I18nProvider>
        );
      };
      render(<ControlledFindBar />);
      const findInput = screen.getByLabelText('Search term in script') as HTMLInputElement;
      expect(findInput).toBeTruthy();
      fireEvent.keyDown(findInput, { key: 'n' });
      fireEvent.keyDown(findInput, { key: 'a' });
      fireEvent.keyDown(findInput, { key: 'm' });
      fireEvent.keyDown(findInput, { key: 'a' });
      fireEvent.keyDown(findInput, { key: 's' });
      fireEvent.keyDown(findInput, { key: 't' });
      fireEvent.keyDown(findInput, { key: 'e' });
      expect(document.body.textContent).toContain('नमस्ते');

      // Space commits the selected Hindi candidate into the input
      fireEvent.keyDown(findInput, { key: ' ' });
      expect(findInput.value).toContain('नमस्ते');

      // Verify contextual Devanagari vowel resolution
      const vowelAa = { independent: 'आ', dependent: '\u093E' };
      expect(resolveDevanagariContextualInput(vowelAa, '').textToInsert).toBe('आ');
      expect(resolveDevanagariContextualInput(vowelAa, 'क').textToInsert).toBe('\u093E');
      expect(resolveDevanagariContextualInput(vowelAa, 'क\u093C').textToInsert).toBe('\u093E');
    });

    it('switches VirtualGurmukhiKeyboard and plugin between Devanagari (hi) and Gurmukhi (pa)', () => {
      const { rerender } = render(
        <VirtualGurmukhiKeyboard
          scriptMode="hi"
          isOpen={true}
          onClose={() => {}}
          onInsertOutput={() => {}}
          onBackspace={() => {}}
        />
      );
      expect(screen.getByLabelText('Virtual Devanagari Keyboard')).toBeTruthy();

      rerender(
        <VirtualGurmukhiKeyboard
          scriptMode="pa"
          isOpen={true}
          onClose={() => {}}
          onInsertOutput={() => {}}
          onBackspace={() => {}}
        />
      );
      expect(screen.getByLabelText('Virtual Gurmukhi Keyboard')).toBeTruthy();

      // Verify plugin respects getScriptMode and inactive state (English)
      let active = true;
      let mode: 'pa' | 'hi' = 'hi';
      const vkPlugin = createVirtualKeyboardPlugin({
        isVirtualKeyboardActive: () => active,
        getScriptMode: () => mode,
      });
      const host = document.createElement('div');
      document.body.appendChild(host);
      const view = new EditorView(host, {
        state: EditorState.create({
          doc: draftToProseMirrorDoc(createDefaultProject('hi-Deva').drafts[0]),
          schema: screenplaySchema,
          plugins: [vkPlugin],
        }),
      });

      const handledHi = vkPlugin.props.handleKeyDown!.call(
        vkPlugin,
        view,
        new KeyboardEvent('keydown', { key: 'k', code: 'KeyK' })
      );
      expect(handledHi).toBe(true);
      expect(/[\u0900-\u097F]/.test(view.state.doc.textContent)).toBe(true);

      // When inactive (e.g. English mode), plugin must not intercept
      active = false;
      const handledEn = vkPlugin.props.handleKeyDown!.call(
        vkPlugin,
        view,
        new KeyboardEvent('keydown', { key: 'k', code: 'KeyK' })
      );
      expect(handledEn).toBe(false);

      view.destroy();
      host.remove();
    });
  });

  describe('4. Content Safety, Character Manager, & PasteConvertModal', () => {
    it('computes character initials and filters respecting ProjectLanguage without Punjabi fallback for Hindi', () => {
      expect(getCharacterAvatarInitial('अर्जुन', 'hi-Deva')).toBe('अ');
      expect(getCharacterAvatarInitial('ARJUN', 'en')).toBe('A');
      const hiInitial = getCharacterAvatarInitial('namaste', 'hi-Deva');
      expect(/[\u0900-\u097F]/.test(hiInitial)).toBe(true);

      const chars = [
        {
          id: 'c1',
          name: 'नमस्ते',
          rawName: 'नमस्ते',
          initial: 'न',
          lineCount: 1,
          defaultColor: '#fff',
          defaultSwatch: '#fff',
          assignedColor: '#fff',
          assignedSwatch: '#fff',
        },
      ];
      expect(filterCharacters(chars, 'namaste', 'hi-Deva')).toHaveLength(1);
    });

    it('converts Roman Hindi to Devanagari in PasteConvertModal only on explicit insert', () => {
      const onInsert = vi.fn();
      render(
        <PasteConvertModal
          isOpen={true}
          onClose={() => {}}
          onInsert={onInsert}
          initialText="namaste"
          projectLanguage="hi-Deva"
        />
      );
      expect(onInsert).not.toHaveBeenCalled();
      const textareas = document.querySelectorAll('textarea');
      expect(textareas.length).toBeGreaterThanOrEqual(2);
      expect(textareas[1].value).toContain('नमस्ते');
    });
  });

  describe('5. Multilingual Spellcheck Decorations & Hindi PDF Output', () => {
    it('emits per-word Hindi & Punjabi spellcheck decorations without forcing one script on mixed text', async () => {
      const aff = 'SET UTF-8\n';
      const dic = '1\nनमस्ते\n';
      const hindiChecker = new HindiSpellchecker(aff, dic);
      const paLexicon = new GurmukhiLexicon();
      paLexicon.loadEntries([['ਸਤ', 100]]);
      const multi = new MultilingualSpellchecker(hindiChecker, paLexicon);

      const plugin = createSpellcheckPlugin({
        isEnabled: () => true,
        spellchecker: multi,
      });

      const draft: ScriptDraft = {
        id: 'd1',
        name: 'Master Draft',
        isMain: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z',
        blocks: [{ id: 'b1', type: 'dialogue', text: 'नमस्ते ग़लतशब्द ਸਤ ਠੀਕਨਹੀਂ Hello' }],
      };
      const state = EditorState.create({
        doc: draftToProseMirrorDoc(draft),
        schema: screenplaySchema,
        plugins: [plugin],
      });

      const decos = plugin.props.decorations!.call(plugin, state) as any;
      const found = decos.find();
      expect(found.length).toBe(2);

      // Disabling spellcheck suppresses all decorations
      let enabled = true;
      const togglePlugin = createSpellcheckPlugin({
        isEnabled: () => enabled,
        spellchecker: multi,
      });
      const toggleState = EditorState.create({
        doc: draftToProseMirrorDoc(draft),
        schema: screenplaySchema,
        plugins: [togglePlugin],
      });
      expect((togglePlugin.props.decorations!.call(togglePlugin, toggleState) as any).find().length).toBe(2);
      enabled = false;
      expect((togglePlugin.props.decorations!.call(togglePlugin, toggleState) as any).find().length).toBe(0);

      // Dictionary fetch failure must not throw
      await expect(ensureHindiSpellcheckerLoaded()).resolves.toBeUndefined();

      // Devanagari line-box metrics use Noto Sans Devanagari ascent/descent
      const metricsProvider = new FontMetricsProvider();
      const latinMetrics = metricsProvider.getLineBoxMetricsForText('Hello', 12);
      const devaMetrics = metricsProvider.getLineBoxMetricsForText('नमस्ते', 12);
      expect(devaMetrics.lineBoxHeightPt).toBeGreaterThan(latinMetrics.lineBoxHeightPt);
    });

    it('embeds Noto Sans Devanagari and renders Hindi text & language-aware footer in PDF HTML', () => {
      const draft: ScriptDraft = {
        id: 'd1',
        name: 'Master Draft',
        isMain: true,
        createdAt: '2026-01-01T00:00:00.000Z',
        modifiedAt: '2026-01-01T00:00:00.000Z',
        blocks: [
          { id: 'b1', type: 'scene_heading', text: 'INT. कमरा - रात' },
          { id: 'b2', type: 'character', text: 'अर्जुन' },
          { id: 'b3', type: 'dialogue', text: 'नमस्ते दुनिया!' },
        ],
      };

      const screenplayHtml = generateScreenplayHtml(draft, { title: 'सफ़र' }, {
        paperSize: 'a4',
        includeTitlePage: true,
        devanagariFontBase64: 'AAAA',
        allowHeadlessFallback: true,
      });
      expect(screenplayHtml).toContain('Noto Sans Devanagari');
      expect(screenplayHtml).toContain('नमस्ते दुनिया!');

      const charHtml = generateCharacterSheetHtml(draft, { title: 'सफ़र' }, {
        paperSize: 'a4',
        includeTitlePage: false,
        devanagariFontBase64: 'AAAA',
        language: 'hi-Deva',
      });
      expect(charHtml).toContain('Noto Sans Devanagari');
      expect(charHtml).toContain('अक्षर Studio');
    });
  });
});
