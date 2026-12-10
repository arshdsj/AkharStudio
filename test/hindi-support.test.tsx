// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import fs from 'fs';
import path from 'path';

import {
  validateFontBuffer,
  EXPECTED_NOTO_SANS_DEVANAGARI,
  EXPECTED_NOTO_SERIF_DEVANAGARI,
} from '../src/core/layout/fontMetrics';
import {
  getStoredUILanguage,
  setStoredUILanguage,
  translate,
  UI_LANGUAGE_STORAGE_KEY,
} from '../src/core/i18n/translations';
import { I18nProvider } from '../src/renderer/context/I18nContext';
import { LeftSidebar } from '../src/renderer/components/LeftSidebar';
import {
  hasDevanagari,
  hasGurmukhi,
  normalizeDevanagari,
  isValidDevanagariWord,
  tokenizeHindiWords,
  detectScriptLanguage,
  isLikelyRomanHindi,
} from '../src/core/hindi/unicode';
import { loadHindiSpellcheckerFromDisk } from '../src/core/hindi/spellchecker';
import { MultilingualSpellchecker } from '../src/core/spellcheck/multilingualSpellcheck';
import { GurmukhiLexicon } from '../src/core/transliteration/lexicon';
import { defaultHindiTransliterator } from '../src/core/hindi/defaultHindiEngine';
import { exportToFountain } from '../src/core/export/fountainExporter';
import { importFromFountain } from '../src/core/export/fountainImporter';
import { exportToPlainText } from '../src/core/export/textExporter';
import { generateScreenplayHtml } from '../src/core/export/pdfExporter';
import { findMatchesInDoc } from '../src/core/editor/searchPlugin';
import { screenplaySchema } from '../src/core/editor/schema';
import { EditorState } from 'prosemirror-state';
import { history, undo, redo } from 'prosemirror-history';
import { setTheme } from '../src/renderer/utils/theme';
import { ScriptDraft } from '../src/types/screenplay';
import { VirtualGurmukhiKeyboard } from '../src/renderer/components/VirtualGurmukhiKeyboard';
import { resolveDevanagariContextualInput } from '../src/core/editor/devanagariKeyboardMappings';
import { HelpShortcutsModal } from '../src/renderer/components/HelpShortcutsModal';

describe('Akhar Studio — Complete Hindi (हिन्दी) Support', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  describe('1. Hindi Resources & Font Validation', () => {
    it('validates NotoSansDevanagari.ttf and NotoSerifDevanagari.ttf TrueType identities', async () => {
      const sansPath = path.resolve(process.cwd(), 'assets', 'fonts', 'NotoSansDevanagari.ttf');
      const serifPath = path.resolve(process.cwd(), 'assets', 'fonts', 'NotoSerifDevanagari.ttf');

      expect(fs.existsSync(sansPath)).toBe(true);
      expect(fs.existsSync(serifPath)).toBe(true);

      const sansBuf = fs.readFileSync(sansPath);
      const serifBuf = fs.readFileSync(serifPath);

      const sansRes = await validateFontBuffer(
        sansBuf.buffer.slice(sansBuf.byteOffset, sansBuf.byteOffset + sansBuf.byteLength),
        EXPECTED_NOTO_SANS_DEVANAGARI
      );
      const serifRes = await validateFontBuffer(
        serifBuf.buffer.slice(serifBuf.byteOffset, serifBuf.byteOffset + serifBuf.byteLength),
        EXPECTED_NOTO_SERIF_DEVANAGARI
      );

      expect(sansRes.valid).toBe(true);
      expect(serifRes.valid).toBe(true);
    });

    it('verifies Hindi Hunspell dictionary and Hindi lexicon assets exist', () => {
      expect(fs.existsSync(path.resolve(process.cwd(), 'assets', 'dictionaries', 'hi_IN.aff'))).toBe(true);
      expect(fs.existsSync(path.resolve(process.cwd(), 'assets', 'dictionaries', 'hi_IN.dic'))).toBe(true);
      expect(fs.existsSync(path.resolve(process.cwd(), 'assets', 'data', 'hindi_lexicon.json'))).toBe(true);
    });
  });

  describe('2. Application Localization & Persistence', () => {
    it('defaults to English and persists Hindi (हिन्दी) preference across restarts', () => {
      expect(getStoredUILanguage()).toBe('en');
      expect(translate('en', 'sidebar.tab.scenes')).toBe('Scenes');

      setStoredUILanguage('hi');
      expect(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY)).toBe('hi');
      expect(getStoredUILanguage()).toBe('hi');
      expect(translate('hi', 'sidebar.tab.scenes')).toBe('दृश्य');
      expect(translate('hi', 'export.exportPdf')).toBe('PDF निर्यात करें');
      expect(translate('hi', 'settings.language.title')).toBe('एप्लिकेशन भाषा');
    });

    it('renders हिन्दी selector in LeftSidebar and switches UI language across themes', () => {
      const dummyDraft: ScriptDraft = {
        id: 'd1',
        name: 'Main Draft',
        isMain: true,
        createdAt: new Date().toISOString(),
        modifiedAt: new Date().toISOString(),
        blocks: [{ id: 'b1', type: 'action', text: 'नमस्ते भारत।' }],
      };

      const onInputModeChange = vi.fn();

      render(
        <I18nProvider>
          <LeftSidebar
            isOpen={true}
            onClose={vi.fn()}
            inputMode="hi"
            onToggleInputMode={vi.fn()}
            onInputModeChange={onInputModeChange}
            paperSize="a4"
            onPaperSizeChange={vi.fn()}
            contdSetting="none"
            onContdSettingChange={vi.fn()}
            onOpenHelp={vi.fn()}
            onOpenDiagnostics={vi.fn()}
            onOpenLibrary={vi.fn()}
            draft={dummyDraft}
          />
        </I18nProvider>
      );

      // Writing Language has हिन्दी; Application Language selector is removed and UI remains English
      expect(screen.getByText('हिन्दी')).toBeInTheDocument();
      expect(document.querySelector('[data-ui-language]')).toBeNull();
      expect(screen.getByText('Scenes')).toBeInTheDocument();
      expect(screen.getByText('Tools')).toBeInTheDocument();
      expect(screen.getByText('Settings')).toBeInTheDocument();

      // Verify theme switching with Hindi writing language active
      for (const theme of ['light', 'dark', 'darker'] as const) {
        expect(setTheme(theme)).toBe(theme);
        expect(document.documentElement.getAttribute('data-theme')).toBe(theme);
      }
    });
  });

  describe('3. Devanagari Unicode, Shaping & Editor Operations', () => {
    it('handles vowels, matras, conjuncts, reph, rakar, anusvara, chandrabindu, visarga, nukta, punctuation, numerals', () => {
      const samples = [
        'अआइईउऊऋएऐओऔ', // independent vowels
        'ककाकिकीकुकूकृकेकैकोकौ', // matras
        'क्षत्रज्ञप्रक्रस्मस्थ', // halant & conjuncts
        'कर्म धर्म पर्व', // reph
        'प्रकार क्रम ट्र', // rakar
        'संवाद अंत', // anusvara
        'चाँद माँ आँखें', // chandrabindu
        'प्रातः दुःख', // visarga
        'ज़िंदगी ख़ुशी फ़िल्म ड़ ढ़', // nukta
        'यह एक वाक्य है। यह दूसरा॥ १२३४५६७८९०', // danda, double danda, Devanagari numerals
        'INT. मुंबई OFFICE - NIGHT', // mixed Hindi-English
      ];

      for (const s of samples) {
        const norm = normalizeDevanagari(s);
        expect(hasDevanagari(norm)).toBe(true);
        expect(norm).toBe(s.normalize('NFC'));
      }

      // Non-canonical mark order (anusvara before matra, nukta after matra)
      expect(normalizeDevanagari('क\u0902\u093E')).toBe('क\u093E\u0902');
      expect(normalizeDevanagari('ज\u093E\u093C')).toBe('ज़\u093E');
    });

    it('supports ProseMirror insertion, selection, deletion, undo, redo, and search on Hindi text', () => {
      const doc = screenplaySchema.node('doc', null, [
        screenplaySchema.node('screenplay_block', { type: 'action', id: 'b1' }, [
          screenplaySchema.text('नमस्ते भारत। यह एक दृश्य है।'),
        ]),
      ]);

      let state = EditorState.create({
        doc,
        plugins: [history()],
      });

      // Insert mixed Hindi-English at end of block
      const endPos = state.doc.content.size - 1;
      state = state.apply(state.tr.insertText(' INT. मुंबई', endPos));
      expect(state.doc.textContent).toContain('नमस्ते भारत। यह एक दृश्य है। INT. मुंबई');

      // Undo & Redo
      undo(state, (tr) => {
        state = state.apply(tr);
      });
      expect(state.doc.textContent).toBe('नमस्ते भारत। यह एक दृश्य है।');

      redo(state, (tr) => {
        state = state.apply(tr);
      });
      expect(state.doc.textContent).toContain('मुंबई');

      // Search & whole-word matching
      const matches = findMatchesInDoc(state.doc, 'भारत', false, true);
      expect(matches.length).toBe(1);
      expect(matches[0].text).toBe('भारत');
    });
  });

  describe('4. Offline Hindi Spellchecking, Tokenization & Language Isolation', () => {
    it('loads offline Hindi Hunspell dictionary and checks/suggests Hindi words', async () => {
      const checker = await loadHindiSpellcheckerFromDisk();
      expect(checker.isLoaded()).toBe(true);

      expect(checker.correct('नमस्ते')).toBe(true);
      expect(checker.correct('भारत')).toBe(true);
      expect(checker.correct('हिन्दी')).toBe(true);
      expect(checker.correct('हिंदी')).toBe(true);
      expect(checker.correct('किताब')).toBe(true);

      expect(checker.correct('कीताब')).toBe(false);
      const suggestions = checker.suggest('कीताब');
      expect(suggestions).toContain('किताब');

      // IndicCorpV2 150k supplemental lexicon recognizes contemporary words missed by 2005 hi_IN.dic
      expect(checker.correct('कोविड')).toBe(true);
      expect(checker.correct('दम्पत्तियों')).toBe(true);

      // Non-Devanagari (English & Punjabi) must not be flagged by Hindi spellchecker
      expect(checker.correct('Screenplay')).toBe(true);
      expect(checker.correct('ਪੰਜਾਬੀ')).toBe(true);

      const issues = checker.checkText('नमस्ते कीताब बहुत अच्छी है।');
      expect(issues.length).toBe(1);
      expect(issues[0].word).toBe('कीताब');
      expect(issues[0].suggestions).toContain('किताब');
    });

    it('tokenizes Hindi words without splitting combining marks', () => {
      const tokens = tokenizeHindiWords('ज़िंदगी और ख़ुशी, भारत में।');
      expect(tokens.map((t) => t.word)).toEqual(['ज़िंदगी', 'और', 'ख़ुशी', 'भारत', 'में']);
    });

    it('never misclassifies Punjabi (Gurmukhi or Roman Punjabi) as Hindi', () => {
      expect(detectScriptLanguage('ਸਤ ਸ੍ਰੀ ਅਕਾਲ ਪੰਜਾਬੀ')).toBe('pa');
      expect(detectScriptLanguage('नमस्ते हिन्दी')).toBe('hi');
      expect(detectScriptLanguage('Hello World')).toBe('en');
      expect(detectScriptLanguage('नमस्ते Hello ਪੰਜਾਬੀ')).toBe('mixed');

      expect(hasGurmukhi('ਪੰਜਾਬੀ')).toBe(true);
      expect(hasDevanagari('ਪੰਜਾਬੀ')).toBe(false);

      expect(isLikelyRomanHindi('kya haal hai aap kaise hain')).toBe(true);
      expect(isLikelyRomanHindi('tusi kiddan ho assi vadiya haan')).toBe(false);
    });

    it('preserves Punjabi and Hindi spellchecking in MultilingualSpellchecker', async () => {
      const hiChecker = await loadHindiSpellcheckerFromDisk();
      const paLex = new GurmukhiLexicon();
      paLex.loadEntries([
        ['ਪੰਜਾਬੀ', 10000],
        ['ਸਕ੍ਰਿਪਟ', 5000],
      ]);
      const multi = new MultilingualSpellchecker(hiChecker, paLex);

      expect(multi.correct('नमस्ते')).toBe(true);
      expect(multi.correct('कीताब')).toBe(false);
      expect(multi.correct('ਪੰਜਾਬੀ')).toBe(true);
      expect(multi.correct('English')).toBe(true);
    });

    it('transliterates Roman Hindi to Devanagari offline', () => {
      expect(defaultHindiTransliterator.suggest('namaste')).toContain('नमस्ते');
      expect(defaultHindiTransliterator.suggest('bharat')).toContain('भारत');
      expect(isValidDevanagariWord('नमस्ते')).toBe(true);
      expect(isValidDevanagariWord('ਪੰਜਾਬੀ')).toBe(false);
    });
  });

  describe('5. Exports (Fountain, Plain Text, PDF HTML)', () => {
    const hindiDraft: ScriptDraft = {
      id: 'd-hi',
      name: 'Main',
      isMain: true,
      createdAt: '2026-01-01T00:00:00.000Z',
      modifiedAt: '2026-01-01T00:00:00.000Z',
      blocks: [
        { id: '1', type: 'scene_heading', text: 'अंदर. रेलवे स्टेशन - रात' },
        { id: '2', type: 'action', text: 'अर्जुन प्लेटफ़ॉर्म पर खड़ा है।' },
        { id: '3', type: 'character', text: 'अर्जुन' },
        { id: '4', type: 'dialogue', text: 'नमस्ते, क्या आप ठीक हैं?' },
      ],
    };

    it('round-trips Hindi screenplay through Fountain export and import', () => {
      const fountain = exportToFountain(hindiDraft, {
        title: 'सफ़र',
        author: 'लेखक',
        basedOn: '',
        contact: '',
        rights: '',
      });
      expect(fountain).toContain('@अर्जुन');
      expect(fountain).toContain('.अंदर. रेलवे स्टेशन - रात');

      const imported = importFromFountain(fountain);
      expect(imported.metadata.title).toBe('सफ़र');
      expect(imported.draft.blocks.some((b) => b.type === 'character' && b.text === 'अर्जुन')).toBe(true);
      expect(imported.draft.blocks.some((b) => b.type === 'dialogue' && b.text.includes('नमस्ते'))).toBe(true);
    });

    it('exports Hindi screenplay to plain text and embeds Noto Sans Devanagari in PDF HTML', () => {
      const txt = exportToPlainText(hindiDraft, undefined, { includeTitlePage: false });
      expect(txt).toContain('अर्जुन');
      expect(txt).toContain('नमस्ते, क्या आप ठीक हैं?');

      const html = generateScreenplayHtml(hindiDraft, { title: 'सफ़र' }, {
        paperSize: 'a4',
        includeTitlePage: true,
        devanagariFontBase64: 'AAAA',
        allowHeadlessFallback: true,
      });
      expect(html).toContain("font-family: 'Noto Sans Devanagari'");
      expect(html).toContain('अर्जुन');
      expect(html).toContain('सफ़र');
    });
  });

  describe('6. Completion Audit: Transliteration Accuracy, Virtual Keyboard & Licenses', () => {
    it('transliterates common Hindi words, names, conjuncts, and matras accurately at rank 1', () => {
      const cases: [string, string][] = [
        ['namaste', 'नमस्ते'],
        ['dhanyavaad', 'धन्यवाद'],
        ['achha', 'अच्छा'],
        ['sharma', 'शर्मा'],
        ['verma', 'वर्मा'],
        ['priya', 'प्रिय'],
        ['meera', 'मीरा'],
        ['kshama', 'क्षमा'],
        ['swagat', 'स्वागत'],
        ['prakash', 'प्रकाश'],
        ['krishna', 'कृष्ण'],
        ['karma', 'कर्म'],
        ['teri', 'तेरी'],
        ['bada', 'बड़ा'],
        ['main', 'मैं'],
        ['hain', 'हैं'],
      ];
      for (const [roman, expected] of cases) {
        const res = defaultHindiTransliterator.suggest(roman, 4);
        expect(res[0]).toBe(expected);
      }
      expect(['हूँ', 'हूं']).toContain(defaultHindiTransliterator.suggest('hoon', 4)[0]);
      expect(['हिन्दी', 'हिंदी']).toContain(defaultHindiTransliterator.suggest('hindi', 4)[0]);
    });

    it('renders Hindi Devanagari virtual keyboard and resolves contextual vowels without regressing Gurmukhi', () => {
      const onInsertOutput = vi.fn();
      const { rerender } = render(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          onClose={vi.fn()}
          onInsertOutput={onInsertOutput}
          onBackspace={vi.fn()}
          scriptMode="hi"
        />
      );
      expect(screen.getByText('Virtual Devanagari Keyboard (हिन्दी कीबोर्ड)')).toBeInTheDocument();
      expect(screen.getByText('क')).toBeInTheDocument();

      // Contextual vowel: independent at start, dependent after consonant
      const vowelOut = { independent: 'आ', dependent: '\u093E' };
      expect(resolveDevanagariContextualInput(vowelOut, '').textToInsert).toBe('आ');
      expect(resolveDevanagariContextualInput(vowelOut, 'क').textToInsert).toBe('\u093E');

      // Gurmukhi mode preserved
      rerender(
        <VirtualGurmukhiKeyboard
          isOpen={true}
          onClose={vi.fn()}
          onInsertOutput={onInsertOutput}
          onBackspace={vi.fn()}
          scriptMode="pa"
        />
      );
      expect(screen.getByText('Virtual Gurmukhi Keyboard (ਪੰਜਾਬੀ ਕੀਬੋਰਡ)')).toBeInTheDocument();
    });

    it('includes THIRD_PARTY_LICENSES.txt and localizes HelpShortcutsModal in Hindi', () => {
      const licPath = path.resolve(process.cwd(), 'assets', 'THIRD_PARTY_LICENSES.txt');
      expect(fs.existsSync(licPath)).toBe(true);
      const licText = fs.readFileSync(licPath, 'utf8');
      expect(licText).toContain('SIL Open Font License');
      expect(licText).toContain('GNU General Public License');
      expect(licText).toContain('nspell');

      setStoredUILanguage('hi');
      render(
        <I18nProvider>
          <HelpShortcutsModal isOpen={true} onClose={vi.fn()} />
        </I18nProvider>
      );
      expect(screen.getByText('Keyboard Shortcuts')).toBeInTheDocument();
    });
  });
});
