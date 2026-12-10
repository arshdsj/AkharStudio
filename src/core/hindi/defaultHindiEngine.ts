/**
 * defaultHindiEngine.ts - Preloaded Singleton Hindi Transliteration Engine
 * Loads the 80k Hindi lexicon for sub-millisecond offline Roman-to-Devanagari suggestions.
 */

import { GurmukhiLexicon } from '../transliteration/lexicon';
import { globalCustomDict, globalPersonalization } from '../transliteration/defaultEngine';
import { HindiTransliterator } from './transliterator';
import rawHindiLexiconData from '../../../assets/data/hindi_lexicon.json';

const globalHindiLexicon = new GurmukhiLexicon();
globalHindiLexicon.loadEntries(rawHindiLexiconData as [string, number][]);

export const defaultHindiTransliterator = new HindiTransliterator(
  globalHindiLexicon,
  globalCustomDict,
  globalPersonalization
);
