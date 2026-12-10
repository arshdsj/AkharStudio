/**
 * spellchecker.ts - Offline Hindi (Devanagari) Hunspell Spellchecker
 * Uses nspell (MIT) with hi_IN.aff / hi_IN.dic (Shreeshrii/hindi-hunspell via LibreOffice).
 */

import nspell from 'nspell';
import { hasDevanagari, normalizeDevanagari, tokenizeHindiWords, WordToken } from './unicode';

export interface SpellcheckIssue {
  word: string;
  start: number;
  end: number;
  suggestions: string[];
}

export class HindiSpellchecker {
  private instance: ReturnType<typeof nspell> | null = null;
  private personalWords: Set<string> = new Set();
  private supplementalVocab: Set<string> = new Set();

  constructor(affData?: string | Buffer, dicData?: string | Buffer, supplementalWords?: Iterable<string>) {
    if (affData && dicData) {
      this.load(affData, dicData);
    }
    if (supplementalWords) {
      this.loadSupplementalVocab(supplementalWords);
    }
  }

  loadSupplementalVocab(words: Iterable<string>): void {
    for (const w of words) {
      const norm = normalizeDevanagari(w.trim());
      if (norm) this.supplementalVocab.add(norm);
    }
  }

  load(affData: string | Buffer, dicData: string | Buffer): void {
    this.instance = nspell(affData, dicData);
    for (const w of this.personalWords) {
      this.instance.add(w);
    }
  }

  isLoaded(): boolean {
    return this.instance !== null;
  }

  addWord(word: string): void {
    const norm = normalizeDevanagari(word.trim());
    if (!norm) return;
    this.personalWords.add(norm);
    if (this.instance) {
      this.instance.add(norm);
    }
  }

  /**
   * Checks whether a single word is spelled correctly.
   * Non-Devanagari words (English, Punjabi, numbers, punctuation) return true
   * so Hindi spellcheck never flags other scripts.
   */
  correct(word: string): boolean {
    if (!word) return true;
    const norm = normalizeDevanagari(word.trim());
    if (!norm || !hasDevanagari(norm)) return true;
    if (/^[\u0966-\u096F\u0964\u0965]+$/.test(norm)) return true;
    if (this.personalWords.has(norm)) return true;
    if (this.supplementalVocab.has(norm)) return true;
    if (!this.instance) return true;
    return this.instance.correct(norm);
  }

  /**
   * Returns spelling suggestions for a misspelled Hindi word.
   */
  suggest(word: string, maxSuggestions = 5): string[] {
    if (!this.instance || !word) return [];
    const norm = normalizeDevanagari(word.trim());
    if (!norm || !hasDevanagari(norm)) return [];
    const raw = this.instance.suggest(norm);
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const s of raw) {
      const n = normalizeDevanagari(s);
      if (n && !seen.has(n)) {
        seen.add(n);
        deduped.push(n);
      }
      if (deduped.length >= maxSuggestions) break;
    }
    return deduped;
  }

  /**
   * Tokenizes text and checks all Hindi (Devanagari) words, returning issues with offsets and suggestions.
   */
  checkText(text: string, maxSuggestions = 5): SpellcheckIssue[] {
    if (!text || !this.instance) return [];
    const tokens: WordToken[] = tokenizeHindiWords(text);
    const issues: SpellcheckIssue[] = [];
    for (const tok of tokens) {
      if (!this.correct(tok.word)) {
        issues.push({
          word: tok.word,
          start: tok.start,
          end: tok.end,
          suggestions: this.suggest(tok.word, maxSuggestions),
        });
      }
    }
    return issues;
  }
}

let cachedGlobalSpellchecker: HindiSpellchecker | null = null;

/**
 * Loads the offline Hindi Hunspell dictionary from disk (Node / Electron / Vitest).
 */
export async function loadHindiSpellcheckerFromDisk(
  affPath?: string,
  dicPath?: string
): Promise<HindiSpellchecker> {
  if (cachedGlobalSpellchecker && cachedGlobalSpellchecker.isLoaded() && !affPath && !dicPath) {
    return cachedGlobalSpellchecker;
  }
  const fs = await import('fs');
  const path = await import('path');
  const baseDir = path.resolve(process.cwd(), 'assets', 'dictionaries');
  const resolvedAff = affPath || path.join(baseDir, 'hi_IN.aff');
  const resolvedDic = dicPath || path.join(baseDir, 'hi_IN.dic');
  const affBuf = fs.readFileSync(resolvedAff);
  const dicBuf = fs.readFileSync(resolvedDic);
  const checker = new HindiSpellchecker(affBuf, dicBuf);
  const lexPath = path.resolve(process.cwd(), 'assets', 'data', 'hindi_lexicon.json');
  if (fs.existsSync(lexPath)) {
    try {
      const entries = JSON.parse(fs.readFileSync(lexPath, 'utf8')) as [string, number][];
      checker.loadSupplementalVocab(entries.map((e) => e[0]));
    } catch {
      // Non-fatal if supplemental lexicon is absent or malformed
    }
  }
  if (!affPath && !dicPath) {
    cachedGlobalSpellchecker = checker;
  }
  return checker;
}

/**
 * Loads the offline Hindi Hunspell dictionary via fetch (Renderer / Web).
 */
export async function loadHindiSpellcheckerFromFetch(
  affUrl = '/dictionaries/hi_IN.aff',
  dicUrl = '/dictionaries/hi_IN.dic'
): Promise<HindiSpellchecker> {
  if (cachedGlobalSpellchecker && cachedGlobalSpellchecker.isLoaded()) {
    return cachedGlobalSpellchecker;
  }
  const [affRes, dicRes] = await Promise.all([fetch(affUrl), fetch(dicUrl)]);
  if (!affRes.ok || !dicRes.ok) {
    throw new Error(`Failed to fetch Hindi dictionary: ${affRes.status}/${dicRes.status}`);
  }
  const [affText, dicText] = await Promise.all([affRes.text(), dicRes.text()]);
  const checker = new HindiSpellchecker(affText, dicText);
  cachedGlobalSpellchecker = checker;
  return checker;
}

export function getCachedHindiSpellchecker(): HindiSpellchecker | null {
  return cachedGlobalSpellchecker;
}
