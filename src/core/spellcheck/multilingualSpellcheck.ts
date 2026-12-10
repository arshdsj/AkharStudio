/**
 * multilingualSpellcheck.ts - Script-aware Offline Spellchecker
 * Routes Devanagari words to HindiSpellchecker (Hunspell hi_IN),
 * Gurmukhi words to GurmukhiLexicon (preserving Punjabi spellchecking),
 * and keeps English/punctuation untouched without cross-script misclassification.
 */

import { HindiSpellchecker, SpellcheckIssue } from '../hindi/spellchecker';
import {
  hasDevanagari,
  hasGurmukhi,
  normalizeDevanagari,
  tokenizeHindiWords,
} from '../hindi/unicode';
import { GurmukhiLexicon, isValidGurmukhiWord } from '../transliteration/lexicon';

export interface MultilingualSpellcheckIssue extends SpellcheckIssue {
  language: 'hi' | 'pa';
}

export class MultilingualSpellchecker {
  constructor(
    private hindiChecker: HindiSpellchecker | null,
    private punjabiLexicon: GurmukhiLexicon | null
  ) {}

  setHindiChecker(checker: HindiSpellchecker | null): void {
    this.hindiChecker = checker;
  }

  setPunjabiLexicon(lexicon: GurmukhiLexicon | null): void {
    this.punjabiLexicon = lexicon;
  }

  /**
   * Checks a single word using the script-appropriate dictionary.
   * Never classifies Gurmukhi (Punjabi) as Hindi or vice versa.
   */
  correct(word: string): boolean {
    if (!word) return true;
    const trimmed = word.trim();
    if (!trimmed) return true;

    if (hasGurmukhi(trimmed) && !hasDevanagari(trimmed)) {
      if (!isValidGurmukhiWord(trimmed)) return false;
      if (!this.punjabiLexicon || this.punjabiLexicon.totalWords === 0) return true;
      return this.punjabiLexicon.getFrequency(trimmed.normalize('NFC')) > 0;
    }

    if (hasDevanagari(trimmed) && !hasGurmukhi(trimmed)) {
      if (!this.hindiChecker || !this.hindiChecker.isLoaded()) return true;
      return this.hindiChecker.correct(normalizeDevanagari(trimmed));
    }

    return true;
  }

  suggest(word: string, maxSuggestions = 5): string[] {
    if (!word) return [];
    const trimmed = word.trim();
    if (hasDevanagari(trimmed) && !hasGurmukhi(trimmed) && this.hindiChecker) {
      return this.hindiChecker.suggest(trimmed, maxSuggestions);
    }
    return [];
  }

  checkText(text: string, maxSuggestions = 5): MultilingualSpellcheckIssue[] {
    if (!text) return [];
    const issues: MultilingualSpellcheckIssue[] = [];

    // 1. Check Hindi (Devanagari) words
    if (this.hindiChecker && this.hindiChecker.isLoaded() && hasDevanagari(text)) {
      const hiTokens = tokenizeHindiWords(text);
      for (const tok of hiTokens) {
        if (!this.hindiChecker.correct(tok.word)) {
          issues.push({
            ...tok,
            language: 'hi',
            suggestions: this.hindiChecker.suggest(tok.word, maxSuggestions),
          });
        }
      }
    }

    // 2. Check Punjabi (Gurmukhi) words if lexicon is available
    if (this.punjabiLexicon && this.punjabiLexicon.totalWords > 0 && hasGurmukhi(text)) {
      const paRegex = /[\u0A00-\u0A7F]+/g;
      let m: RegExpExecArray | null;
      while ((m = paRegex.exec(text)) !== null) {
        const w = m[0].normalize('NFC');
        if (!/^[\u0A66-\u0A6F]+$/.test(w) && !this.correct(w)) {
          issues.push({
            word: w,
            start: m.index,
            end: m.index + m[0].length,
            language: 'pa',
            suggestions: [],
          });
        }
      }
    }

    return issues.sort((a, b) => a.start - b.start);
  }
}
