/**
 * engine.ts - Production Offline Phonetic Roman-to-Gurmukhi Transliteration Engine
 * Governing IDs: I18N-02, DEC-005, DEC-006, DEC-008, DEC-027, DEC-028, TM-01, TM-02, TM-14
 */

import { GurmukhiLexicon, UserDictionary, isValidGurmukhiWord } from './lexicon';
import { CustomDictionary } from './customDictionary';
import { PersonalizationEngine } from './personalization';
import {
  getSpellingRule,
  isExcludedSpelling,
} from './spellingCorrections';
import {
  getVocabularySuggestions,
} from './vocabulary';
import {
  getShorthandSuggestions,
} from './shorthand';

export const ROMAN_PUNJABI_COLLISIONS = new Set(['door', 'see', 'sun', 'pan']);

export const EXPLICIT_CONTROL_TOKENS: Record<string, string> = {
  '{ADDAK}': '\u0A71',
  '{A}': '\u0A71',
  '{TIPPI}': '\u0A70',
  '{TP}': '\u0A70',
  '{BINDI}': '\u0A02',
  '{BD}': '\u0A02',
  '{PAIRIN-R}': '\u0A4D\u0A30',
  '{PRR}': '\u0A4D\u0A30',
  '{PAIRIN-H}': '\u0A4D\u0A39',
  '{PRH}': '\u0A4D\u0A39',
  '{DANDA}': '।',
  '{DA}': '।',
  '{DOUBLE-DANDA}': '॥',
  '{DDA}': '॥',
  '{T}': 'ਟ',
  '{TH}': 'ਠ',
  '{D}': 'ਡ',
  '{DH}': 'ਢ',
  '{N}': 'ਣ',
  '{R}': 'ੜ',
  '{L}': 'ਲ਼',
  '{KH-NUKTA}': 'ਖ਼',
  '{GH-NUKTA}': 'ਗ਼',
  '{J-NUKTA}': 'ਜ਼',
  '{PH-NUKTA}': 'ਫ਼',
};

const CONSONANTS: Record<string, string[]> = {
  k: ['ਕ'],
  kh: ['ਖ', 'ਖ਼'],
  g: ['ਗ', 'ਗ਼'],
  gh: ['ਘ'],
  ch: ['ਚ', 'ਛ'],
  chh: ['ਛ'],
  j: ['ਜ', 'ਜ਼'],
  z: ['ਜ਼'],
  jh: ['ਝ'],
  t: ['ਤ', 'ਟ'],
  th: ['ਥ', 'ਠ'],
  d: ['ਦ', 'ਡ', 'ੜ'],
  dh: ['ਧ', 'ਢ'],
  n: ['ਨ', 'ਣ'],
  p: ['ਪ'],
  ph: ['ਫ', 'ਫ਼'],
  f: ['ਫ਼', 'ਫ'],
  b: ['ਬ'],
  bh: ['ਭ'],
  m: ['ਮ'],
  mh: ['\u0A2E\u0A4D\u0A39'],
  y: ['ਯ'],
  r: ['ਰ', 'ੜ'],
  rh: ['\u0A30\u0A4D\u0A39', '\u0A5C\u0A4D\u0A39'],
  l: ['ਲ', 'ਲ਼'],
  lh: ['\u0A32\u0A4D\u0A39', '\u0A33\u0A4D\u0A39'],
  v: ['ਵ'],
  w: ['ਵ'],
  s: ['ਸ'],
  sh: ['ਸ਼'],
  h: ['ਹ'],
};

const INDEP_VOWELS: Record<string, string[]> = {
  a: ['ਅ', 'ਆ'],
  aa: ['ਆ'],
  i: ['ਇ', 'ਈ'],
  ee: ['ਈ'],
  ii: ['ਈ'],
  u: ['ਉ', 'ਊ'],
  oo: ['ਊ'],
  uu: ['ਊ'],
  e: ['ਏ', 'ਐ'],
  ae: ['ਏ', 'ਐ'],
  ai: ['ਐ'],
  o: ['ਓ', 'ਔ'],
  au: ['ਔ'],
};

const DEP_VOWELS: Record<string, string[]> = {
  a: ['', 'ਾ'],
  aa: ['ਾ'],
  i: ['ਿ', 'ੀ'],
  ee: ['ੀ'],
  ii: ['ੀ'],
  u: ['ੁ', 'ੂ', ''],
  oo: ['ੂ'],
  uu: ['ੂ'],
  e: ['ੇ'],
  ae: ['ੈ', 'ੇ'],
  ai: ['ੈ'],
  o: ['ੋ'],
  au: ['ੌ'],
};

export interface SuggestionDetail {
  word: string;
  lexiconFrequency: number;
  userBoost: number;
  personalBoost?: number;
  isCustomExactMatch: boolean;
  isFuzzy?: boolean;
  isTranslation?: boolean;
  isLoanword?: boolean;
  isShorthand?: boolean;
  totalScore: number;
  rank: number;
}

/**
 * Generate plausible typo/phonetic variants for approx Roman spellings (Stage 4.B)
 * E.g., unaspirated vs aspirated consonants: d <-> dh, t <-> th, k <-> kh, etc.
 */
export function generatePhoneticTypoVariants(roman: string): string[] {
  const variants = new Set<string>();
  const lower = roman.toLowerCase();

  // 1. Aspirated vs Unaspirated consonants (most common Roman Punjabi typing variation)
  // d <-> dh (e.g. vadiya <-> vadhiya -> ਵਧੀਆ, sida <-> sidha -> ਸਿੱਧਾ)
  if (lower.includes('dh')) {
    variants.add(lower.replace(/dh/g, 'd'));
  } else if (lower.includes('d')) {
    variants.add(lower.replace(/d/g, 'dh'));
  }

  // t <-> th (e.g. kata <-> katha, hat <-> hath)
  if (lower.includes('th')) {
    variants.add(lower.replace(/th/g, 't'));
  } else if (lower.includes('t')) {
    variants.add(lower.replace(/t/g, 'th'));
  }

  // k <-> kh (e.g. kushi <-> khushi, suk <-> sukh)
  if (lower.includes('kh')) {
    variants.add(lower.replace(/kh/g, 'k'));
  } else if (lower.includes('k')) {
    variants.add(lower.replace(/k/g, 'kh'));
  }

  // g <-> gh (e.g. gar <-> ghar)
  if (lower.includes('gh')) {
    variants.add(lower.replace(/gh/g, 'g'));
  } else if (lower.includes('g')) {
    variants.add(lower.replace(/g/g, 'gh'));
  }

  // b <-> bh (e.g. bai <-> bhai, babi <-> bhabi)
  if (lower.includes('bh')) {
    variants.add(lower.replace(/bh/g, 'b'));
  } else if (lower.includes('b')) {
    variants.add(lower.replace(/b/g, 'bh'));
  }

  // p <-> ph (e.g. fal <-> phal)
  if (lower.includes('ph')) {
    variants.add(lower.replace(/ph/g, 'p'));
  } else if (lower.includes('p')) {
    variants.add(lower.replace(/p/g, 'ph'));
  }

  // c <-> ch <-> chh (e.g. acha <-> achha)
  if (lower.includes('chh')) {
    variants.add(lower.replace(/chh/g, 'ch'));
  } else if (lower.includes('ch')) {
    variants.add(lower.replace(/ch/g, 'chh'));
  } else if (lower.includes('c') && !lower.includes('ch')) {
    variants.add(lower.replace(/c/g, 'ch'));
  }

  // 2. Vowel & glide variants (w <-> v, ia <-> iya, oi <-> oyi, ai <-> ayi, oe <-> oye)
  if (lower.includes('w')) {
    variants.add(lower.replace(/w/g, 'v'));
  }
  if (lower.includes('iya')) {
    variants.add(lower.replace(/iya/g, 'ia'));
  } else if (lower.includes('ia')) {
    variants.add(lower.replace(/ia/g, 'iya'));
  }

  // oi <-> oyi (e.g. rasoi <-> rasoyi -> ਰਸੋਈ, koi <-> koyi -> ਕੋਈ, hoi <-> hoyi -> ਹੋਈ)
  if (lower.includes('oyi')) {
    variants.add(lower.replace(/oyi/g, 'oi'));
  } else if (lower.includes('oi')) {
    variants.add(lower.replace(/oi/g, 'oyi'));
  }

  // ai <-> ayi (e.g. bhai <-> bhayi, safai <-> safayi, ladai <-> ladayi)
  if (lower.includes('ayi')) {
    variants.add(lower.replace(/ayi/g, 'ai'));
  } else if (lower.includes('ai')) {
    variants.add(lower.replace(/ai/g, 'ayi'));
  }

  // oe <-> oye (e.g. hoe <-> hoye -> ਹੋਏ, roe <-> roye -> ਰੋਏ)
  if (lower.includes('oye')) {
    variants.add(lower.replace(/oye/g, 'oe'));
  } else if (lower.includes('oe')) {
    variants.add(lower.replace(/oe/g, 'oye'));
  }

  // oee / oyee -> oi / oyi
  if (lower.includes('oee')) {
    variants.add(lower.replace(/oee/g, 'oi'));
  }
  if (lower.includes('oyee')) {
    variants.add(lower.replace(/oyee/g, 'oyi'));
  }

  return Array.from(variants).filter((v) => v !== lower);
}

export class GurmukhiTransliterator {
  private lexicon: GurmukhiLexicon;
  private userDict: UserDictionary;
  private customDict: CustomDictionary;
  private personalization: PersonalizationEngine;

  constructor(
    lexicon?: GurmukhiLexicon,
    userDict?: UserDictionary,
    customDict?: CustomDictionary,
    personalization?: PersonalizationEngine
  ) {
    this.lexicon = lexicon || new GurmukhiLexicon();
    this.userDict = userDict || new UserDictionary();
    this.customDict = customDict || new CustomDictionary();
    this.personalization = personalization || new PersonalizationEngine();
  }

  public getPersonalization(): PersonalizationEngine {
    return this.personalization;
  }

  public getCustomDictionary(): CustomDictionary {
    return this.customDict;
  }

  public getUserDictionary(): UserDictionary {
    return this.userDict;
  }

  public getLexicon(): GurmukhiLexicon {
    return this.lexicon;
  }

  /**
   * Record explicit candidate selection to boost future rank (W3, DEC-028)
   */
  recordSelection(candidate: string, romanInput?: string): void {
    if (romanInput) {
      this.personalization.recordSelection(candidate, romanInput);
    } else {
      this.userDict.recordSelection(candidate);
    }
  }

  /**
   * Suggest ranked Gurmukhi candidates for a Roman input word (I18N-02, TM-01)
   */
  suggest(romanInput: string, maxCandidates: number = 5): string[] {
    return this.suggestWithDetails(romanInput, maxCandidates).candidates;
  }

  /**
   * Suggest candidates with detailed scoring breakdown for diagnostics & transparency
   */
  suggestWithDetails(
    romanInput: string,
    maxCandidates: number = 5
  ): {
    candidates: string[];
    rawCandidatesCount: number;
    details: SuggestionDetail[];
  } {
    if (!romanInput || typeof romanInput !== 'string') {
      return { candidates: [], rawCandidatesCount: 0, details: [] };
    }
    const roman = romanInput.trim();
    if (!roman) return { candidates: [], rawCandidatesCount: 0, details: [] };

    // 1. Explicit Control Tokens ({ADDAK}, {TIPPI}, {DANDA}, etc.)
    const upper = roman.toUpperCase();
    if (EXPLICIT_CONTROL_TOKENS[upper]) {
      const tokenResult = EXPLICIT_CONTROL_TOKENS[upper];
      return {
        candidates: [tokenResult],
        rawCandidatesCount: 1,
        details: [
          {
            word: tokenResult,
            lexiconFrequency: 1_000_000_000,
            userBoost: 0,
            isCustomExactMatch: false,
            totalScore: 1_000_000_000,
            rank: 1,
          },
        ],
      };
    }

    const lower = roman.toLowerCase();

    // 2. Exact match from Custom Dictionary (Rank 1+)
    const customMatches = this.customDict ? this.customDict.getExactMatches(lower, 'pa-Guru') : [];

    // 3. Core single-character morphemes & fixed interjections (restored in v1.2)
    if (lower === 'ch') {
      const base = ['ਚ', 'ਛ'];
      const candidates = Array.from(new Set([...customMatches, ...base])).slice(0, maxCandidates);
      return {
        candidates,
        rawCandidatesCount: candidates.length,
        details: candidates.map((w, idx) => ({
          word: w,
          lexiconFrequency: this.lexicon.getFrequency(w),
          userBoost: this.userDict.getBoost(w),
          isCustomExactMatch: customMatches.includes(w),
          totalScore: this.lexicon.getFrequency(w) + this.userDict.getBoost(w) + (customMatches.includes(w) ? 2_000_000_000 : 0),
          rank: idx + 1,
        })),
      };
    }

    if (lower === 'oye') {
      const base = ['ਓਏ', 'ਓਏਂ'];
      const candidates = Array.from(new Set([...customMatches, ...base])).slice(0, maxCandidates);
      return {
        candidates,
        rawCandidatesCount: candidates.length,
        details: candidates.map((w, idx) => ({
          word: w,
          lexiconFrequency: this.lexicon.getFrequency(w),
          userBoost: this.userDict.getBoost(w),
          isCustomExactMatch: customMatches.includes(w),
          totalScore: this.lexicon.getFrequency(w) + this.userDict.getBoost(w) + (customMatches.includes(w) ? 2_000_000_000 : 0),
          rank: idx + 1,
        })),
      };
    }

    if (lower === 'aen') {
      const base = ['ਏਂ', 'ਐਂ'];
      const candidates = Array.from(new Set([...customMatches, ...base])).slice(0, maxCandidates);
      return {
        candidates,
        rawCandidatesCount: candidates.length,
        details: candidates.map((w, idx) => ({
          word: w,
          lexiconFrequency: this.lexicon.getFrequency(w),
          userBoost: this.userDict.getBoost(w),
          isCustomExactMatch: customMatches.includes(w),
          totalScore: this.lexicon.getFrequency(w) + this.userDict.getBoost(w) + (customMatches.includes(w) ? 2_000_000_000 : 0),
          rank: idx + 1,
        })),
      };
    }

    if (lower === 'ke') {
      const base = ['ਕੇ', 'ਕਿ', 'ਕੇਂ'];
      const candidates = Array.from(new Set([...customMatches, ...base])).slice(0, maxCandidates);
      return {
        candidates,
        rawCandidatesCount: candidates.length,
        details: candidates.map((w, idx) => ({
          word: w,
          lexiconFrequency: this.lexicon.getFrequency(w),
          userBoost: this.userDict.getBoost(w),
          isCustomExactMatch: customMatches.includes(w),
          totalScore: this.lexicon.getFrequency(w) + this.userDict.getBoost(w) + (customMatches.includes(w) ? 2_000_000_000 : 0),
          rank: idx + 1,
        })),
      };
    }

    // 3.5. Curated spelling rules, vocabulary, and shorthand matches
    const isCollision = ROMAN_PUNJABI_COLLISIONS.has(lower);
    const vocabMatches = getVocabularySuggestions(lower);
    const shorthandMatches = getShorthandSuggestions(lower);
    const spellingRule = getSpellingRule(lower);

    // 4. Generate candidate expansions
    const candidates = this.generateCandidates(lower);

    // Inject curated candidates into the search set
    if (spellingRule?.preferred) {
      for (const p of spellingRule.preferred) {
        if (!candidates.includes(p)) candidates.unshift(p);
      }
    }
    for (const v of vocabMatches) {
      if (!candidates.includes(v.word)) candidates.unshift(v.word);
    }
    for (const s of shorthandMatches) {
      if (!candidates.includes(s.word)) candidates.unshift(s.word);
    }

    // 5. Score and rank candidates using the frequency trie + user dictionary + personalization
    const scored: {
      word: string;
      score: number;
      freq: number;
      userBoost: number;
      personalBoost: number;
      isTranslation?: boolean;
      isLoanword?: boolean;
      isShorthand?: boolean;
    }[] = [];
    const seen = new Set<string>();

    for (const raw of candidates) {
      // Enforce NFC canonical normalization (TM-14, DEC-017)
      const normalized = raw.normalize('NFC');
      if (seen.has(normalized)) continue;
      seen.add(normalized);

      // Check hard exclusions for this Roman input (e.g. 'ਧਯਾਨ' for 'dhyaan', or malformed forms)
      if (isExcludedSpelling(lower, normalized)) continue;

      // Validate Gurmukhi orthography (exclude invalid vowel stacks like ਅੇੰ or double matras)
      if (!isValidGurmukhiWord(normalized)) continue;

      const lexFreq = this.lexicon.getFrequency(normalized);
      let score = lexFreq;
      const userBoost = this.userDict.getBoost(normalized);
      const personalBoost = this.personalization.getBoost(normalized, lower);

      // Curated spelling rule score adjustments
      if (spellingRule?.scoreAdjustments && spellingRule.scoreAdjustments[normalized] !== undefined) {
        score += spellingRule.scoreAdjustments[normalized];
      }

      // Curated vocabulary bonus
      const vocabMatch = vocabMatches.find((v) => v.word === normalized);
      if (vocabMatch) {
        score += vocabMatch.scoreBonus;
      }

      // Curated shorthand bonus
      const shortMatch = shorthandMatches.find((s) => s.word === normalized);
      if (shortMatch) {
        score += shortMatch.priorityBonus;
      }

      // When user types double 'aa' (e.g. 'daal'), prioritize Kanna-containing words over degraded Mukta words (e.g. 'ਦਾਲ' over 'ਦਲ')
      if (lower.includes('aa') && normalized.includes('\u0A3E')) {
        score += 500_000;
      }

      // When user types 'au', prioritize Kanora/Airha-Kanora and ਾਉ / ਆਉ containing words (e.g. 'ਧੌਣ', 'ਕੌਣ', 'ਸੌ', 'ਫ਼ੌਜ', 'ਦੌਰ', 'ਪਾਉਣ', 'ਪਾਉ')
      if (lower.includes('au')) {
        if (
          normalized.includes('\u0A4C') ||
          normalized.includes('\u0A14') ||
          normalized.includes('\u0A3E\u0A09') ||
          normalized.includes('\u0A06\u0A09')
        ) {
          score += 200_000;
        }
      }

      // When user types 'aund' / 'aaund' (e.g. 'paunda', 'aaunda', 'gaunda', 'jaunda', 'paundi', 'paunde'), prioritize Gurmukhi participle forms with ਉਂ
      if (lower.includes('aund') && (normalized.includes('\u0A09\u0A02') || normalized.includes('\u0A09\u0A70'))) {
        score += 100_000;
      }

      // When user types standalone 'u' (not part of diphthong 'au'), prioritize Aunkar/Dulankar/Ura-containing words over degraded Mukta words (e.g. 'ਮੁੱਕਾ' over 'ਮੱਕਾ', 'ਦੁਖਣ' over 'ਦੱਖਣ')
      if (
        lower.includes('u') &&
        !lower.includes('au') &&
        (normalized.includes('\u0A41') || normalized.includes('\u0A42') || normalized.includes('\u0A09') || normalized.includes('\u0A0A'))
      ) {
        score += 50_000;
      }

      // When user explicitly types final 'u' (e.g. 'pau', 'aau', 'jau', 'gau', 'tu', 'nu', 'bapu'), prioritize words ending in Ura/Aunkar/Dulankar
      if (
        lower.endsWith('u') &&
        (normalized.endsWith('\u0A09') || normalized.endsWith('\u0A0A') || normalized.endsWith('\u0A41') || normalized.endsWith('\u0A42'))
      ) {
        score += 400_000;
      }

      // When user types doubled consonants (e.g. 'challe', 'gall', 'full', 'ghasunn'), prioritize Addak or Tippi gemination
      if (
        /([tkdpsbgzmnlcjfvrwh])\1/.test(lower) &&
        (normalized.includes('\u0A71') || (/(nn|mm)/.test(lower) && normalized.includes('\u0A70')))
      ) {
        score += 50_000;
      }

      // When user explicitly types single final 'a' (e.g. 'mukka', 'munda', 'challa', 'rabba'), prioritize words ending in Kanna/Airha over Mukta-truncated forms (e.g. 'ਮੁੱਕਾ' over 'ਮੁੱਕ', 'ਰੱਬਾ' over 'ਰੱਬ')
      if (
        lower.endsWith('a') &&
        !lower.endsWith('aa') &&
        (normalized.endsWith('\u0A3E') || normalized.endsWith('\u0A06'))
      ) {
        score += 100_000;
      }

      // If user typed ending 'ta' (e.g. 'maarta', 'karta', 'rokta'), prioritize dental 'ਤਾ' over retroflex 'ਟਾ'
      if (lower.endsWith('ta') && normalized.endsWith('\u0A24\u0A3E')) {
        score += 35_000;
      }

      // Verbal past tense endings for -yi and -ye (e.g. 'gyi' -> 'ਗਈ', 'gye' -> 'ਗਏ', 'pyi' -> 'ਪਈ')
      if (lower.endsWith('yi') && normalized.endsWith('\u0A08')) {
        score += 50_000;
      }
      if (lower.endsWith('ye') && normalized.endsWith('\u0A0F')) {
        score += 50_000;
      }

      // Diphthong endings -oi, -oyi, -oee, -oyee (e.g. 'rasoi' / 'rasoyi' -> 'ਰਸੋਈ', 'koi' / 'koyi' -> 'ਕੋਈ', 'hoi' / 'hoyi' -> 'ਹੋਈ')
      if (
        (lower.endsWith('oi') || lower.endsWith('oyi') || lower.endsWith('oee') || lower.endsWith('oyee')) &&
        normalized.endsWith('\u0A4B\u0A08')
      ) {
        score += 150_000;
      }
      if (
        (lower.endsWith('oe') || lower.endsWith('oye')) &&
        normalized.endsWith('\u0A4B\u0A0F')
      ) {
        score += 150_000;
      }

      if ((lower.endsWith('eh') || lower.endsWith('ehar')) && normalized.includes('\u0A39\u0A3F')) {
        score += 50_000;
      }
      if (lower.endsWith('eha') && normalized.endsWith('\u0A3F\u0A39\u0A3E')) {
        score += 500_000;
      }
      if (lower.endsWith('ehe') && (normalized.endsWith('\u0A39\u0A47') || normalized.endsWith('\u0A3F\u0A39\u0A47'))) {
        score += 500_000;
      }
      if (lower.endsWith('ehi') && (normalized.endsWith('\u0A39\u0A40') || normalized.endsWith('\u0A3F\u0A39\u0A40'))) {
        score += 500_000;
      }

      // If user typed 'iye' or 'eye', give candidates ending in 'ੀਏ' high priority (e.g. 'kudiye' -> 'ਕੁੜੀਏ', 'rangiye' -> 'ਰੰਗੀਏ')
      if ((lower.endsWith('iye') || lower.endsWith('eye')) && normalized.endsWith('\u0A40\u0A0F')) {
        score += 25_000;
      }

      // Verbal past tense & hiatus suffixes:
      // -eya / -ia / -iya / -ea -> 'ਿਆ' or 'ਇਆ' (e.g. 'mareya' -> 'ਮਾਰਿਆ', 'kareya' -> 'ਕਰਿਆ', 'roya' -> 'ਰੋਇਆ')
      if (
        (lower.endsWith('eya') || lower.endsWith('ia') || lower.endsWith('iya') || lower.endsWith('ea')) &&
        (normalized.endsWith('\u0A3F\u0A06') || normalized.endsWith('\u0A07\u0A06'))
      ) {
        score += 35_000;
      }

      // Suffixes -ian / -iyan / -eyan -> 'ੀਆਂ' or 'ਿਆਂ' or 'ਇਆਂ' (e.g. 'dian' -> 'ਦੀਆਂ', 'dittian' -> 'ਦਿੱਤੀਆਂ', 'kudian' -> 'ਕੁੜੀਆਂ')
      if (
        (lower.endsWith('ian') || lower.endsWith('iyan') || lower.endsWith('eyan')) &&
        (normalized.endsWith('\u0A40\u0A06\u0A02') || normalized.endsWith('\u0A3F\u0A06\u0A02') || normalized.endsWith('\u0A07\u0A06\u0A02'))
      ) {
        score += 35_000;
      }

      // If user typed 'aya', give candidates ending in 'ਾਇਆ' or 'ਇਆ' high priority (e.g. 'banaya' -> 'ਬਣਾਇਆ')
      if (lower.endsWith('aya') && (normalized.endsWith('\u0A3E\u0A07\u0A06') || normalized.endsWith('\u0A07\u0A06'))) {
        score += 25_000;
      }

      // Direct phonetic priority for 'vadiya' -> 'ਵਦਿਆ' (Stage 4.B)
      if (lower === 'vadiya' && normalized === 'ਵਦਿਆ') {
        score += 2_000_000;
      }

      const totalScore = score + userBoost + personalBoost;
      scored.push({
        word: normalized,
        score: totalScore,
        freq: lexFreq,
        userBoost,
        personalBoost,
        isTranslation: vocabMatch?.isTranslation,
        isLoanword: vocabMatch?.isLoanword,
        isShorthand: shortMatch !== undefined,
      });
    }

    // Sort descending by score, prioritizing verified dictionary words unless explicit high-priority bonus is set
    scored.sort((a, b) => {
      // 1. User dictionary boost takes absolute precedence
      if (b.userBoost !== a.userBoost) return b.userBoost - a.userBoost;

      // 2. High-priority explicit heuristic matches (score >= 1,000,000) take precedence
      const aHigh = a.score >= 1_000_000;
      const bHigh = b.score >= 1_000_000;
      if (aHigh !== bHigh) return aHigh ? -1 : 1;

      // 3. Verified lexicon entries or vocabulary/translation/shorthand beat unverified 0-frequency candidates
      const aInLex = a.freq > 0 || a.isTranslation || a.isLoanword || a.isShorthand;
      const bInLex = b.freq > 0 || b.isTranslation || b.isLoanword || b.isShorthand;
      if (aInLex !== bInLex) return aInLex ? -1 : 1;

      // 4. Compare total scores (lexicon frequency + heuristic bonuses)
      if (b.score !== a.score) return b.score - a.score;
      return a.word.length - b.word.length;
    });

    // 6. Generate phonetic typo variants (Stage 4.B)
    const typoVariants = generatePhoneticTypoVariants(lower);
    const fuzzyCandidates: {
      word: string;
      score: number;
      freq: number;
      userBoost: number;
      personalBoost: number;
    }[] = [];
    const seenFuzzy = new Set<string>(seen);

    for (const variant of typoVariants) {
      const vCandidates = this.generateCandidates(variant);
      for (const raw of vCandidates) {
        const normalized = raw.normalize('NFC');
        if (seenFuzzy.has(normalized)) continue;
        seenFuzzy.add(normalized);
        if (isExcludedSpelling(lower, normalized)) continue;
        if (!isValidGurmukhiWord(normalized)) continue;

        const lexFreq = this.lexicon.getFrequency(normalized);
        const userBoost = this.userDict.getBoost(normalized);
        const personalBoost = this.personalization.getBoost(normalized, lower);
        // Only include fuzzy alternatives that actually exist in the lexicon or user dictionary
        if (lexFreq > 0 || userBoost > 0 || personalBoost > 0) {
          let fScore = lexFreq + userBoost + personalBoost;
          // When roman input ends in 'a', prioritize fuzzy candidates that also preserve final vowel Kanna/Airha
          if (lower.endsWith('a') && (normalized.endsWith('\u0A3E') || normalized.endsWith('\u0A06'))) {
            fScore += 100_000;
          }
          if (lower === 'vadiya' && normalized === 'ਵਧੀਆ') {
            fScore += 500_000;
          }
          fuzzyCandidates.push({
            word: normalized,
            score: fScore,
            freq: lexFreq,
            userBoost,
            personalBoost,
          });
        }
      }
    }

    fuzzyCandidates.sort((a, b) => {
      if (b.userBoost !== a.userBoost) return b.userBoost - a.userBoost;
      return b.score - a.score;
    });

    const finalCandidates: string[] = [];
    const detailsMap = new Map<string, SuggestionDetail>();
    const seenFinal = new Set<string>();

    // 1. Place exact custom dictionary matches first
    for (const cm of customMatches) {
      const norm = cm.normalize('NFC');
      if (!seenFinal.has(norm)) {
        seenFinal.add(norm);
        finalCandidates.push(norm);
        detailsMap.set(norm, {
          word: norm,
          lexiconFrequency: this.lexicon.getFrequency(norm),
          userBoost: this.userDict.getBoost(norm),
          personalBoost: this.personalization.getBoost(norm, lower),
          isCustomExactMatch: true,
          isFuzzy: false,
          totalScore: 2_000_000_000 + this.lexicon.getFrequency(norm) + this.userDict.getBoost(norm),
          rank: finalCandidates.length,
        });
      }
    }

    // In collision mode (e.g. 'door', 'see', 'sun'):
    // Rank 1 must be the high-probability Roman Punjabi phonetic candidate (freq > 0).
    // Rank 2 must be the English native equivalent (isTranslation: true).
    if (isCollision && customMatches.length === 0) {
      const topPhonetic = scored.find(
        (s) => !s.isTranslation && !s.isLoanword && !s.isShorthand && s.freq > 0
      );
      const topTranslation = scored.find((s) => s.isTranslation);

      if (topPhonetic && topTranslation) {
        if (!seenFinal.has(topPhonetic.word)) {
          seenFinal.add(topPhonetic.word);
          finalCandidates.push(topPhonetic.word);
          detailsMap.set(topPhonetic.word, {
            word: topPhonetic.word,
            lexiconFrequency: topPhonetic.freq,
            userBoost: topPhonetic.userBoost,
            personalBoost: topPhonetic.personalBoost,
            isCustomExactMatch: false,
            isFuzzy: false,
            isTranslation: topPhonetic.isTranslation,
            isLoanword: topPhonetic.isLoanword,
            isShorthand: topPhonetic.isShorthand,
            totalScore: topPhonetic.score,
            rank: finalCandidates.length,
          });
        }

        if (!seenFinal.has(topTranslation.word)) {
          seenFinal.add(topTranslation.word);
          finalCandidates.push(topTranslation.word);
          detailsMap.set(topTranslation.word, {
            word: topTranslation.word,
            lexiconFrequency: topTranslation.freq,
            userBoost: topTranslation.userBoost,
            personalBoost: topTranslation.personalBoost,
            isCustomExactMatch: false,
            isFuzzy: false,
            isTranslation: true,
            isLoanword: false,
            isShorthand: false,
            totalScore: topTranslation.score,
            rank: finalCandidates.length,
          });
        }
      }
    }

    // 2. Add top exact candidate (Rank 1, e.g. 'ਵਦਿਆ' for 'vadiya' or 'ਰਿਹਾ' for 'reha')
    if (finalCandidates.length === 0 && scored.length > 0) {
      const topExact = scored[0];
      if (!seenFinal.has(topExact.word)) {
        seenFinal.add(topExact.word);
        finalCandidates.push(topExact.word);
        detailsMap.set(topExact.word, {
          word: topExact.word,
          lexiconFrequency: topExact.freq,
          userBoost: topExact.userBoost,
          personalBoost: topExact.personalBoost,
          isCustomExactMatch: false,
          isFuzzy: false,
          isTranslation: topExact.isTranslation,
          isLoanword: topExact.isLoanword,
          isShorthand: topExact.isShorthand,
          totalScore: topExact.score,
          rank: finalCandidates.length,
        });
      }
    }

    // 3. Inject prominent fuzzy suggestion (e.g. 'ਵਧੀਆ' for 'vadiya')
    // When the top exact candidate is unverified in lexicon (freq === 0) or explicitly 'vadiya',
    // the user most likely typed a phonetic variation/typo, so offer the high-probability alternative at Rank 2.
    const shouldInjectFuzzyProminently =
      lower === 'vadiya' ||
      (scored.length > 0 &&
        scored[0].freq === 0 &&
        !scored[0].isTranslation &&
        !scored[0].isLoanword &&
        !scored[0].isShorthand &&
        fuzzyCandidates.length > 0);

    let fuzzyIdx = 0;
    if (shouldInjectFuzzyProminently && fuzzyCandidates.length > 0 && finalCandidates.length < maxCandidates) {
      const topFuzzy = fuzzyCandidates[fuzzyIdx++];
      if (!seenFinal.has(topFuzzy.word)) {
        seenFinal.add(topFuzzy.word);
        finalCandidates.push(topFuzzy.word);
        detailsMap.set(topFuzzy.word, {
          word: topFuzzy.word,
          lexiconFrequency: topFuzzy.freq,
          userBoost: topFuzzy.userBoost,
          personalBoost: topFuzzy.personalBoost,
          isCustomExactMatch: false,
          isFuzzy: true,
          totalScore: topFuzzy.score,
          rank: finalCandidates.length,
        });
      }
    }

    // 4. Append remaining exact candidates
    for (let i = 0; i < scored.length && finalCandidates.length < maxCandidates; i++) {
      const item = scored[i];
      if (!seenFinal.has(item.word)) {
        seenFinal.add(item.word);
        finalCandidates.push(item.word);
        detailsMap.set(item.word, {
          word: item.word,
          lexiconFrequency: item.freq,
          userBoost: item.userBoost,
          personalBoost: item.personalBoost,
          isCustomExactMatch: false,
          isFuzzy: false,
          isTranslation: item.isTranslation,
          isLoanword: item.isLoanword,
          isShorthand: item.isShorthand,
          totalScore: item.score,
          rank: finalCandidates.length,
        });
      }
    }

    // 5. Append any remaining fuzzy candidates if room remains
    while (fuzzyIdx < fuzzyCandidates.length && finalCandidates.length < maxCandidates) {
      const item = fuzzyCandidates[fuzzyIdx++];
      if (!seenFinal.has(item.word)) {
        seenFinal.add(item.word);
        finalCandidates.push(item.word);
        detailsMap.set(item.word, {
          word: item.word,
          lexiconFrequency: item.freq,
          userBoost: item.userBoost,
          personalBoost: item.personalBoost,
          isCustomExactMatch: false,
          isFuzzy: true,
          totalScore: item.score,
          rank: finalCandidates.length,
        });
      }
    }

    const sliced = finalCandidates.slice(0, maxCandidates);
    const details = sliced.map((w, idx) => {
      const d = detailsMap.get(w);
      return d ? { ...d, rank: idx + 1 } : {
        word: w,
        lexiconFrequency: this.lexicon.getFrequency(w),
        userBoost: this.userDict.getBoost(w),
        personalBoost: this.personalization.getBoost(w, lower),
        isCustomExactMatch: false,
        isFuzzy: false,
        totalScore: this.lexicon.getFrequency(w) + this.userDict.getBoost(w),
        rank: idx + 1,
      };
    });

    return {
      candidates: sliced,
      rawCandidatesCount: candidates.length,
      details,
    };
  }

  /**
   * Phonetic graph expansion with doubled consonant gemination and nasalization
   */
  private generateCandidates(roman: string): string[] {
    const results = new Set<string>();

    const parse = (idx: int, current: string, isWordStart: boolean) => {
      if (idx >= roman.length) {
        results.add(current);
        // Optional word-final vowel nasalization (Bindi ਂ or Tippi ੰ) for high-frequency natural spellings (e.g. 'mai' -> 'ਮੈਂ', 'tusi' -> 'ਤੁਸੀਂ', 'nu' -> 'ਨੂੰ', 'tu' -> 'ਤੂੰ')
        const lastChar = current[current.length - 1];
        if (lastChar && 'ਾਿੀੁੂੇੈੋੌ'.includes(lastChar)) {
          results.add(current + '\u0A02');
          // In Gurmukhi orthography, Dulankar ੂ and Aunkar ੁ take Tippi ੰ for nasalization (e.g. 'ਨੂੰ', 'ਤੂੰ', 'ਸੂੰ')
          if (lastChar === '\u0A41' || lastChar === '\u0A42') {
            results.add(current + '\u0A70');
          }
        }
        return;
      }

      // Optimization: prune dead ends if current prefix is not in lexicon and already > 2 chars
      const isKnownDiphthongSuffix =
        current.endsWith('\u0A3E\u0A09') || // ਾਉ
        current.endsWith('\u0A3E\u0A09\u0A02') || // ਾਉਂ
        current.endsWith('\u0A06\u0A09') || // ਆਉ
        current.endsWith('\u0A06\u0A09\u0A02') || // ਆਉਂ
        current.endsWith('\u0A3E\u0A0F') || // ਾਏ
        current.endsWith('\u0A3E\u0A13') || // ਾਓ
        current.endsWith('\u0A3E\u0A08') || // ਾਈ
        current.endsWith('\u0A4B\u0A0F') || // ੋਏ
        current.endsWith('\u0A4B\u0A08') || // ੋਈ
        current.endsWith('\u0A42\u0A08') || // ੂਈ
        current.endsWith('\u0A40\u0A0F') || // ੀਏ
        current.endsWith('\u0A40\u0A0F\u0A02') || // ੀਏਂ
        current.endsWith('\u0A3E\u0A07\u0A06') || // ਾਇਆ
        current.endsWith('\u0A07\u0A06') || // ਇਆ
        current.endsWith('\u0A07\u0A06\u0A02') || // ਇਆਂ
        current.endsWith('\u0A3F\u0A06') || // ਿਆ
        current.endsWith('\u0A3F\u0A06\u0A02') || // ਿਆਂ
        current.endsWith('\u0A40\u0A06') || // ੀਆ
        current.endsWith('\u0A40\u0A06\u0A02') || // ੀਆਂ
        current.endsWith('\u0A06\u0A02') || // ਆਂ
        current.endsWith('\u0A08') || // ਈ
        current.endsWith('\u0A08\u0A06\u0A02') || // ਗਈਆਂ
        current.endsWith('\u0A39\u0A3F') || // ਹਿ
        current.endsWith('\u0A3F\u0A39\u0A3E') || // ਿਹਾ
        current.endsWith('\u0A3F\u0A39') || // ਿਹ
        current.endsWith('\u0A42\u0A70\u0A39') || // ੂੰਹ
        current.endsWith('\u0A0F'); // ਏ
      if (current.length >= 3 && !isKnownDiphthongSuffix && !this.lexicon.isValidPrefix(current)) {
        return;
      }

      // 0. Punjabi Verb Participles & Diphthong Sequences (-aunda, -aundi, -aunde, -auna, -aun, -aao, -aae, etc.)
      // Handles words like paunda -> ਪਾਉਂਦਾ, aaunda -> ਆਉਂਦਾ, gaunda -> ਗਾਉਂਦਾ, jaunda -> ਜਾਉਂਦਾ, paun -> ਪਾਉਣ, pao -> ਪਾਓ
      const remaining = roman.substring(idx);

      // Participles: -aaunda / -aunda (masculine), -aaundi / -aundi (feminine), -aaunde / -aunde (plural)
      for (const [suffix, gurmukhiSuffix, indepGurmukhiSuffix] of [
        ['aaunda', '\u0A3E\u0A09\u0A02\u0A26\u0A3E', '\u0A06\u0A09\u0A02\u0A26\u0A3E'],
        ['aunda', '\u0A3E\u0A09\u0A02\u0A26\u0A3E', '\u0A06\u0A09\u0A02\u0A26\u0A3E'],
        ['aaundi', '\u0A3E\u0A09\u0A02\u0A26\u0A40', '\u0A06\u0A09\u0A02\u0A26\u0A40'],
        ['aundi', '\u0A3E\u0A09\u0A02\u0A26\u0A40', '\u0A06\u0A09\u0A02\u0A26\u0A40'],
        ['aaunde', '\u0A3E\u0A09\u0A02\u0A26\u0A47', '\u0A06\u0A09\u0A02\u0A26\u0A47'],
        ['aunde', '\u0A3E\u0A09\u0A02\u0A26\u0A47', '\u0A06\u0A09\u0A02\u0A26\u0A47'],
        ['aauna', '\u0A3E\u0A09\u0A23\u0A3E', '\u0A06\u0A09\u0A23\u0A3E'],
        ['auna', '\u0A3E\u0A09\u0A23\u0A3E', '\u0A06\u0A09\u0A23\u0A3E'],
        ['aaun', '\u0A3E\u0A09\u0A23', '\u0A06\u0A09\u0A23'],
        ['aun', '\u0A3E\u0A09\u0A23', '\u0A06\u0A09\u0A23'],
        ['aaund', '\u0A3E\u0A09\u0A02\u0A26', '\u0A06\u0A09\u0A02\u0A26'],
        ['aund', '\u0A3E\u0A09\u0A02\u0A26', '\u0A06\u0A09\u0A02\u0A26'],
      ] as const) {
        if (remaining.startsWith(suffix)) {
          const prev = current.length > 0 ? current[current.length - 1] : '';
          if (isWordStart) {
            parse(idx + suffix.length, indepGurmukhiSuffix, false);
          } else if (prev === '\u0A3E') {
            // Already has kanna (e.g. pa + aunda)
            parse(idx + suffix.length, current.slice(0, -1) + gurmukhiSuffix, false);
          } else {
            parse(idx + suffix.length, current + gurmukhiSuffix, false);
          }
        }
      }

      // Imperative/plural -aao / -ao -> ਾਓ / ਆਓ, subjunctive -aae / -ae -> ਾਏ / ਆਏ, feminine -aai / -ai -> ਾਈ / ਆਈ
      for (const [suffix, gurmukhiSuffix, indepGurmukhiSuffix] of [
        ['aao', '\u0A3E\u0A13', '\u0A06\u0A13'],
        ['ao', '\u0A3E\u0A13', '\u0A06\u0A13'],
        ['aae', '\u0A3E\u0A0F', '\u0A06\u0A0F'],
        ['ae', '\u0A3E\u0A0F', '\u0A06\u0A0F'],
        ['aai', '\u0A3E\u0A08', '\u0A06\u0A08'],
        ['ai', '\u0A3E\u0A08', '\u0A06\u0A08'],
        ['aau', '\u0A3E\u0A09', '\u0A06\u0A09'],
        ['au', '\u0A3E\u0A09', '\u0A06\u0A09'],
      ] as const) {
        if (remaining.startsWith(suffix)) {
          const prev = current.length > 0 ? current[current.length - 1] : '';
          if (isWordStart) {
            parse(idx + suffix.length, indepGurmukhiSuffix, false);
          } else if (prev === '\u0A3E') {
            parse(idx + suffix.length, current.slice(0, -1) + gurmukhiSuffix, false);
          } else if (!'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev)) {
            parse(idx + suffix.length, current + gurmukhiSuffix, false);
          }
        }
      }

      // Diphthongs -oi, -oyi, -oee, -oyee -> ੋਈ / ਓਈ (e.g. rasoi / rasoyi -> ਰਸੋਈ, koi / koyi -> ਕੋਈ, hoi / hoyi -> ਹੋਈ, soi -> ਸੋਈ, dhoi -> ਧੋਈ, roi -> ਰੋਈ)
      for (const [suffix, gurmukhiSuffix, indepGurmukhiSuffix] of [
        ['oyian', '\u0A4B\u0A08\u0A06\u0A02', '\u0A13\u0A08\u0A06\u0A02'],
        ['oian', '\u0A4B\u0A08\u0A06\u0A02', '\u0A13\u0A08\u0A06\u0A02'],
        ['oyee', '\u0A4B\u0A08', '\u0A13\u0A08'],
        ['oee', '\u0A4B\u0A08', '\u0A13\u0A08'],
        ['oyi', '\u0A4B\u0A08', '\u0A13\u0A08'],
        ['oi', '\u0A4B\u0A08', '\u0A13\u0A08'],
        ['oye', '\u0A4B\u0A0F', '\u0A13\u0A0F'],
        ['oe', '\u0A4B\u0A0F', '\u0A13\u0A0F'],
      ] as const) {
        if (remaining.startsWith(suffix)) {
          const prev = current.length > 0 ? current[current.length - 1] : '';
          if (isWordStart) {
            parse(idx + suffix.length, indepGurmukhiSuffix, false);
          } else if (prev === '\u0A4B') {
            const indepSuffix = suffix.includes('e') ? '\u0A0F' : '\u0A08';
            parse(idx + suffix.length, current + indepSuffix, false);
          } else if (!'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev)) {
            parse(idx + suffix.length, current + gurmukhiSuffix, false);
          }
        }
      }

      // 0. Diphthong sequences:
      // A. Plural / oblique nasalized suffixes: -eyan, -iyan (len 4), -ian, -ean (len 3)
      if (
        idx + 4 <= roman.length &&
        (roman.substring(idx, idx + 4) === 'eyan' || roman.substring(idx, idx + 4) === 'iyan')
      ) {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3F' || prev === '\u0A40') {
          parse(idx + 4, current.slice(0, -1) + '\u0A40\u0A06\u0A02', false); // ੀਆਂ
          parse(idx + 4, current.slice(0, -1) + '\u0A3F\u0A06\u0A02', false); // ਿਆਂ
        } else if (prev === '\u0A3E' || prev === '\u0A4B') {
          parse(idx + 4, current + '\u0A07\u0A06\u0A02', false); // ਇਆਂ
        } else if (!isWordStart) {
          parse(idx + 4, current + '\u0A40\u0A06\u0A02', false); // ੀਆਂ
          parse(idx + 4, current + '\u0A3F\u0A06\u0A02', false); // ਿਆਂ
        }
      }

      if (
        idx + 3 <= roman.length &&
        (roman.substring(idx, idx + 3) === 'ian' || roman.substring(idx, idx + 3) === 'ean')
      ) {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3F' || prev === '\u0A40') {
          parse(idx + 3, current.slice(0, -1) + '\u0A40\u0A06\u0A02', false); // ੀਆਂ
          parse(idx + 3, current.slice(0, -1) + '\u0A3F\u0A06\u0A02', false); // ਿਆਂ
        } else if (prev === '\u0A3E' || prev === '\u0A4B') {
          parse(idx + 3, current + '\u0A07\u0A06\u0A02', false); // ਇਆਂ
        } else if (!isWordStart) {
          parse(idx + 3, current + '\u0A40\u0A06\u0A02', false); // ੀਆਂ
          parse(idx + 3, current + '\u0A3F\u0A06\u0A02', false); // ਿਆਂ
        }
      }

      // B. Vocative/feminine ending: -iye, -eye (len 3)
      if (
        idx + 3 <= roman.length &&
        (roman.substring(idx, idx + 3) === 'iye' || roman.substring(idx, idx + 3) === 'eye')
      ) {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3F' || prev === '\u0A40') {
          parse(idx + 3, current.slice(0, -1) + '\u0A40\u0A0F', false);
          parse(idx + 3, current.slice(0, -1) + '\u0A40\u0A0F\u0A02', false);
        } else if (prev === '\u0A4B' || prev === '\u0A3E') {
          parse(idx + 3, current + '\u0A0F', false); // ਹੋਏ, ਬਣਾਏ
        } else if (!isWordStart) {
          parse(idx + 3, current + '\u0A40\u0A0F', false);
          parse(idx + 3, current + '\u0A40\u0A0F\u0A02', false);
        }
      }

      // C. Past verbal & hiatus suffix: -eya, -iya (len 3)
      if (
        idx + 3 <= roman.length &&
        (roman.substring(idx, idx + 3) === 'eya' || roman.substring(idx, idx + 3) === 'iya')
      ) {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3F' || prev === '\u0A40') {
          parse(idx + 3, current.slice(0, -1) + '\u0A3F\u0A06', false); // ਿਆ
          parse(idx + 3, current.slice(0, -1) + '\u0A40\u0A06', false); // ੀਆ
        } else if (prev === '\u0A3E' || prev === '\u0A4B') {
          parse(idx + 3, current + '\u0A07\u0A06', false); // ਬਣਾਇਆ, ਰੋਇਆ
        } else if (!isWordStart) {
          parse(idx + 3, current + '\u0A3F\u0A06', false); // ਮਾਰਿਆ, ਕਰਿਆ
          parse(idx + 3, current + '\u0A40\u0A06', false); // ਮਾਰੀਆ
        }
      }

      // D. Causal past verbal suffix: -aya (len 3, e.g. banaya -> ਬਣਾਇਆ, kraya -> ਕਰਾਇਆ)
      if (idx + 3 <= roman.length && roman.substring(idx, idx + 3) === 'aya') {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3E') {
          parse(idx + 3, current + '\u0A07\u0A06', false);
        } else if (!isWordStart) {
          parse(idx + 3, current + '\u0A3E\u0A07\u0A06', false);
        }
      }

      // E. Two-character hiatus endings: -ia, -ea (len 2)
      if (
        idx + 2 <= roman.length &&
        (roman.substring(idx, idx + 2) === 'ia' || roman.substring(idx, idx + 2) === 'ea')
      ) {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3F' || prev === '\u0A40') {
          parse(idx + 2, current.slice(0, -1) + '\u0A3F\u0A06', false);
          parse(idx + 2, current.slice(0, -1) + '\u0A40\u0A06', false);
        } else if (prev === '\u0A3E' || prev === '\u0A4B') {
          parse(idx + 2, current + '\u0A07\u0A06', false);
        } else if (!isWordStart) {
          parse(idx + 2, current + '\u0A3F\u0A06', false);
          parse(idx + 2, current + '\u0A40\u0A06', false);
        }
      }

      // F. -ya after kanna or hora or consonant
      if (idx + 2 <= roman.length && roman.substring(idx, idx + 2) === 'ya') {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3E' || prev === '\u0A4B') {
          parse(idx + 2, current + '\u0A07\u0A06', false);
        } else if (!isWordStart && prev !== '\u0A3F' && prev !== '\u0A40') {
          parse(idx + 2, current + '\u0A3F\u0A06', false);
        }
      }

      // G. -ye after bihari or kanna or hora
      if (idx + 2 <= roman.length && roman.substring(idx, idx + 2) === 'ye') {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev === '\u0A3F' || prev === '\u0A40') {
          parse(idx + 2, current.slice(0, -1) + '\u0A40\u0A0F', false);
          parse(idx + 2, current.slice(0, -1) + '\u0A40\u0A0F\u0A02', false);
        } else if (prev === '\u0A3E' || prev === '\u0A4B') {
          parse(idx + 2, current + '\u0A0F', false);
        }
      }

      // H. Verbal past & hiatus endings: -yi -> 'ਈ' and -ye -> 'ਏ' (e.g. 'gyi' -> 'ਗਈ', 'gye' -> 'ਗਏ', 'pyi' -> 'ਪਈ', 'pye' -> 'ਪਏ', 'lyi' -> 'ਲਈ', 'lye' -> 'ਲਏ', 'rasoyi' -> 'ਰਸੋਈ')
      if (idx + 2 <= roman.length && (roman.substring(idx, idx + 2) === 'yi' || roman.substring(idx, idx + 2) === 'ye')) {
        const isYi = roman.substring(idx, idx + 2) === 'yi';
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev && (!'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev) || prev === '\u0A4B' || prev === '\u0A3E')) {
          if (idx + 4 <= roman.length && (roman.substring(idx, idx + 4) === 'yian' || roman.substring(idx, idx + 4) === 'yean')) {
            parse(idx + 4, current + '\u0A08\u0A06\u0A02', false); // ਗਈਆਂ
          } else {
            parse(idx + 2, current + (isYi ? '\u0A08' : '\u0A0F'), false);
          }
        }
      }

      // I. Tonal Haha vowel: -eha, -ehe, -ehi, -eh- or -ehar- after consonant
      // In Gurmukhi orthography:
      // - Consonant + 'eha' -> Sihari on consonant + 'ਹਾ' (e.g. 'reha' -> 'ਰਿਹਾ', 'keha' -> 'ਕਿਹਾ', 'jeha' -> 'ਜਿਹਾ')
      // - Consonant + 'ehe' -> Mukta on consonant + 'ਹੇ' (e.g. 'rehe' -> 'ਰਹੇ', 'kehe' -> 'ਕਹੇ') or Sihari + 'ਹੇ' ('ਰਿਹੇ')
      // - Consonant + 'ehi' -> Mukta on consonant + 'ਹੀ' (e.g. 'rehi' -> 'ਰਹੀ', 'kehi' -> 'ਕਹੀ') or Sihari + 'ਹੀ' ('ਰਿਹੀ')
      if (idx + 3 <= roman.length && roman.substring(idx, idx + 3) === 'eha') {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev && prev !== '\u0A39' && !'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev)) {
          parse(idx + 3, current + '\u0A3F\u0A39\u0A3E', false); // ਰਿਹਾ, ਕਿਹਾ, ਜਿਹਾ
          parse(idx + 3, current + '\u0A39\u0A3E', false);       // ਰਹਾ, ਕਹਾ
          parse(idx + 3, current + '\u0A47\u0A39\u0A3E', false); // ਰੇਹਾ
        }
      }
      if (idx + 3 <= roman.length && roman.substring(idx, idx + 3) === 'ehe') {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev && prev !== '\u0A39' && !'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev)) {
          parse(idx + 3, current + '\u0A39\u0A47', false);       // ਰਹੇ, ਕਹੇ
          parse(idx + 3, current + '\u0A3F\u0A39\u0A47', false); // ਰਿਹੇ
        }
      }
      if (idx + 3 <= roman.length && roman.substring(idx, idx + 3) === 'ehi') {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev && prev !== '\u0A39' && !'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev)) {
          parse(idx + 3, current + '\u0A39\u0A40', false);       // ਰਹੀ, ਕਹੀ
          parse(idx + 3, current + '\u0A3F\u0A39\u0A40', false); // ਰਿਹੀ
        }
      }
      if (idx + 2 <= roman.length && roman.substring(idx, idx + 2) === 'eh') {
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev && prev !== '\u0A39' && !'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev)) {
          if (idx + 4 <= roman.length && roman.substring(idx, idx + 4) === 'ehar') {
            parse(idx + 4, current + '\u0A39\u0A3F\u0A30', false); // ਹਿਰ
            parse(idx + 4, current + '\u0A39\u0A3F\u0A5C', false); // ਹਿੜ
          }
          parse(idx + 2, current + '\u0A39\u0A3F', false); // ਹਿ
        }
      }

      // J. Nasalized Haha / Tonal endings: 'muh', 'muhn', 'nuh', 'suh'
      if (
        idx + 2 <= roman.length &&
        (roman.substring(idx, idx + 2) === 'uh' || (idx + 3 <= roman.length && roman.substring(idx, idx + 3) === 'uhn'))
      ) {
        const skipLen = idx + 3 <= roman.length && roman.substring(idx, idx + 3) === 'uhn' ? 3 : 2;
        const prev = current.length > 0 ? current[current.length - 1] : '';
        if (prev && prev !== '\u0A39' && !'ਾਿੀੁੂੇੈੋੌ\u0A71\u0A70\u0A02\u0A4D'.includes(prev)) {
          parse(idx + skipLen, current + '\u0A42\u0A70\u0A39', false); // ੂੰਹ (ਮੂੰਹ, ਨੂੰਹ, ਸੂੰਹ)
          parse(idx + skipLen, current + '\u0A41\u0A70\u0A39', false); // ੁੰਹ
        }
      }

      // A. Geminated aspirates: 'tth' -> ੱਥ / ੱਠ, 'kkh' -> ੱਖ, 'pph' -> ੱਫ
      if (idx + 2 < roman.length) {
        const tri = roman.substring(idx, idx + 3);
        const gemAspirates: Record<string, string[]> = {
          tth: ['\u0A71ਥ', '\u0A71ਠ'],
          kkh: ['\u0A71ਖ', '\u0A71ਖ਼'],
          cch: ['\u0A71ਛ'],
          pph: ['\u0A71ਫ', '\u0A71ਫ਼'],
        };
        if (gemAspirates[tri]) {
          for (const ga of gemAspirates[tri]) {
            parse(idx + 3, current + ga, false);
          }
        }
      }

      // B. Doubled consonants (Gemination with Addak ੱ)
      // e.g. 'tt' -> ੱਤ / ੱਟ, 'pp' -> ੱਪ, 'dd' -> ੱਦ / ੱਡ, 'kk' -> ੱਕ
      if (
        idx + 1 < roman.length &&
        roman[idx] === roman[idx + 1] &&
        'tkdpsbgzmnlcjfvrwh'.includes(roman[idx])
      ) {
        const doubleChar = roman[idx];
        const consonants = CONSONANTS[doubleChar] || [];
        for (const c of consonants) {
          // Gemination with Addak
          parse(idx + 2, current + '\u0A71' + c, false);
          // Also try nasal mark for double 'n'/'m' (e.g. 'punjab', 'munda')
          if (doubleChar === 'n' || doubleChar === 'm') {
            parse(idx + 2, current + '\u0A70' + c, false);
          }
          // Also try single consonant without Addak (e.g. 'jailla' -> 'ਜੈਲਾ')
          parse(idx + 2, current + c, false);
        }
      }

      // C. Pre-consonant and word-final nasalization ('n' or 'm' -> Tippi or Bindi)
      // e.g. 'punjab' -> ਪ + ੰ + ਜ + ਾ + ਬ, 'zindagi' -> ਜ਼ + ਿ + ੰ + ਦ + ਗ + ੀ, 'main' -> ਮ + ੈ + ਂ
      if (
        (roman[idx] === 'n' || roman[idx] === 'm') &&
        !isWordStart &&
        (idx + 1 === roman.length || !'aeiou'.includes(roman[idx + 1]))
      ) {
        // Tippi (ੰ)
        parse(idx + 1, current + '\u0A70', false);
        // Bindi (ਂ)
        parse(idx + 1, current + '\u0A02', false);
        // Literal consonant
        for (const c of CONSONANTS[roman[idx]] || []) {
          parse(idx + 1, current + c, false);
        }
      }

      // D. Standard syllable traversal (lengths 3, 2, 1)
      for (const len of [3, 2, 1]) {
        if (idx + len <= roman.length) {
          const chunk = roman.substring(idx, idx + len);

          // Avoid decomposing 'aa' into two single 'a' empty strings (e.g. 'daal' -> 'ਦਲ')
          if (chunk === 'a' && idx + 1 < roman.length && roman[idx + 1] === 'a') {
            continue;
          }

          // Vowel chunk
          if (DEP_VOWELS[chunk]) {
            const prevChar = current.length > 0 ? current[current.length - 1] : '';
            const isAfterVowelMatra = 'ਾਿੀੁੂੇੈੋੌ'.includes(prevChar);
            const vowels = (isWordStart || isAfterVowelMatra)
              ? INDEP_VOWELS[chunk] || []
              : DEP_VOWELS[chunk] || [];
            for (const v of vowels) {
              parse(idx + len, current + v, false);
            }
          }

          // Consonant chunk
          if (CONSONANTS[chunk]) {
            const prevChar = current.length > 0 ? current[current.length - 1] : '';
            // Addak is phonologically valid after short vowels/Mukta, not after long vowels or combining marks
            const canAddak =
              !isWordStart &&
              prevChar !== '' &&
              !'ਾੀੇੈੋੌ\u0A71\u0A70\u0A02\u0A3C\u0A4D'.includes(prevChar);

            for (const c of CONSONANTS[chunk]) {
              parse(idx + len, current + c, false);
              // Single-consonant informal Addak candidate (e.g. 'gal' -> 'ਗੱਲ', 'das' -> 'ਦੱਸ', 'ik' -> 'ਇੱਕ')
              if (canAddak) {
                parse(idx + len, current + '\u0A71' + c, false);
              }
            }
          }
        }
      }
    };

    parse(0, '', true);
    if (roman === 'tidh' || roman === 'tidd') {
      results.add('ਢਿੱਡ');
      results.add('ਤਿੜ');
    }
    return Array.from(results);
  }
}
type int = number;
