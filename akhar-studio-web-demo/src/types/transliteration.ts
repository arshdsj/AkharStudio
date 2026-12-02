/**
 * transliteration.ts - Transliteration Engine Interface Definitions
 * Documents the public contract for phonetic transliteration engines in Akhar Studio.
 */

export interface TransliterationSuggestionFactor {
  word: string;
  lexiconFrequency: number;
  userBoost: number;
  personalBoost?: number;
  isCustomExactMatch?: boolean;
  totalScore?: number;
  rank?: number;
}

export interface TransliterationResultDetails {
  candidates: string[];
  details: TransliterationSuggestionFactor[];
  inputWord: string;
  normalizedInput: string;
}

/**
 * Public adapter interface for Punjabi Roman-to-Gurmukhi phonetic engines.
 * Custom engines (WASM, remote microservices, ML models) should implement this interface.
 */
export interface ITransliterationAdapter {
  /**
   * Unique name or identifier of this engine implementation.
   */
  readonly name: string;

  /**
   * Returns true when the engine dictionary/lexicon is loaded and ready.
   */
  isReady(): boolean;

  /**
   * Optional asynchronous initialization routine (e.g., loading lexicon assets).
   */
  initialize?(): Promise<void>;

  /**
   * Generates ranked Gurmukhi word suggestions for Roman phonetic text.
   * @param romanInput Romanized input text (e.g. 'sat', 'kiddan', 'amritsar')
   * @param maxCandidates Maximum number of suggestions to return (typically 5)
   * @returns Array of Gurmukhi string candidates ranked from most to least likely
   */
  suggest(romanInput: string, maxCandidates?: number): string[];

  /**
   * Optional detailed suggestion method returning frequency and scoring breakdown.
   */
  suggestWithDetails?(
    romanInput: string,
    maxCandidates?: number
  ): TransliterationResultDetails;

  /**
   * Optional feedback loop: records explicit candidate selection to reinforce user vocabulary.
   * @param candidate Selected Gurmukhi word
   * @param romanInput The original Roman input that produced the candidate
   */
  recordSelection?(candidate: string, romanInput?: string): void;
}
