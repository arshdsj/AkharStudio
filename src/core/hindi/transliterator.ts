/**
 * transliterator.ts - Offline Phonetic Roman-to-Devanagari (Hindi) Transliteration Engine
 * Reuses GurmukhiLexicon Trie, CustomDictionary, and PersonalizationEngine.
 */

import { GurmukhiLexicon } from '../transliteration/lexicon';
import { CustomDictionary } from '../transliteration/customDictionary';
import { PersonalizationEngine } from '../transliteration/personalization';
import { isValidDevanagariWord, normalizeDevanagari } from './unicode';

const HINDI_CONSONANTS: Record<string, string[]> = {
  k: ['क', 'क़'],
  kh: ['ख', 'ख़'],
  g: ['ग', 'ग़'],
  gh: ['घ'],
  cch: ['च्छ'],
  ch: ['च', 'छ'],
  chh: ['छ', 'च्छ'],
  j: ['ज', 'ज़'],
  z: ['ज़', 'ज'],
  jh: ['झ'],
  t: ['त', 'ट'],
  th: ['थ', 'ठ'],
  d: ['द', 'ड', 'ड़'],
  dh: ['ध', 'ढ', 'ढ़'],
  n: ['न', 'ं', 'ँ', 'ण'],
  p: ['प'],
  ph: ['फ', 'फ़'],
  f: ['फ़', 'फ'],
  b: ['ब'],
  bh: ['भ'],
  m: ['म', 'ं'],
  y: ['य'],
  r: ['र', 'ड़'],
  l: ['ल'],
  v: ['व'],
  w: ['व'],
  s: ['स', 'श'],
  sh: ['श', 'ष'],
  h: ['ह', 'ः'],
  ksh: ['क्ष'],
  tr: ['त्र'],
  gy: ['ज्ञ'],
  q: ['क़'],
};

const HINDI_INDEP_VOWELS: Record<string, string[]> = {
  a: ['अ', 'आ'],
  aa: ['आ'],
  i: ['इ', 'ई'],
  ee: ['ई'],
  ii: ['ई'],
  u: ['उ', 'ऊ'],
  oo: ['ऊ'],
  uu: ['ऊ'],
  ri: ['ऋ'],
  e: ['ए', 'ऐ'],
  ai: ['ऐ'],
  o: ['ओ', 'औ'],
  au: ['औ'],
};

const HINDI_DEP_VOWELS: Record<string, string[]> = {
  a: ['', 'ा'],
  aa: ['ा'],
  i: ['ि', 'ी'],
  ee: ['ी'],
  ii: ['ी'],
  u: ['ु', 'ू', ''],
  oo: ['ू'],
  uu: ['ू'],
  ri: ['ृ'],
  e: ['े', 'ै'],
  ai: ['ै'],
  o: ['ो', 'ौ'],
  au: ['ौ'],
};

const HINDI_EXPLICIT_TOKENS: Record<string, string> = {
  '{DANDA}': '।',
  '{DOUBLE-DANDA}': '॥',
  '{CHANDRABINDU}': '\u0901',
  '{ANUSVARA}': '\u0902',
  '{VISARGA}': '\u0903',
  '{HALANT}': '\u094D',
  '{NUKTA}': '\u093C',
  '{OM}': 'ॐ',
};

const HINDI_CURATED_OVERRIDES: Record<string, string[]> = {
  achha: ['अच्छा'],
  accha: ['अच्छा'],
  sharma: ['शर्मा'],
  verma: ['वर्मा'],
  priya: ['प्रिय', 'प्रिया'],
  meera: ['मीरा'],
  kshama: ['क्षमा'],
  swagat: ['स्वागत'],
  prakash: ['प्रकाश'],
  krishna: ['कृष्ण', 'कृष्णा'],
  karma: ['कर्म'],
  teri: ['तेरी'],
  meri: ['मेरी'],
  bada: ['बड़ा'],
  badi: ['बड़ी'],
  bade: ['बड़े'],
  hoon: ['हूँ', 'हूं'],
  hun: ['हूँ', 'हूं'],
  main: ['मैं'],
  hain: ['हैं'],
  hindi: ['हिन्दी', 'हिंदी'],
  dhanyavaad: ['धन्यवाद'],
  dhanyawad: ['धन्यवाद'],
  namaste: ['नमस्ते'],
  zindagi: ['ज़िंदगी', 'ज़िन्दगी'],
  pyaar: ['प्यार'],
  pyar: ['प्यार'],
  duniya: ['दुनिया'],
  bahut: ['बहुत'],
  samay: ['समय'],
  arjun: ['अर्जुन'],
  kapoor: ['कपूर'],
  rahul: ['राहुल'],
  vikram: ['विक्रम'],
  shakti: ['शक्ति'],
  bhakti: ['भक्ति'],
  gyan: ['ज्ञान'],
  satya: ['सत्य'],
  dharma: ['धर्म'],
  theek: ['ठीक'],
  chhota: ['छोटा'],
  sooraj: ['सूरज'],
  phool: ['फूल'],
  paani: ['पानी'],
  kitab: ['किताब'],
};

const COMMON_CONSONANT_KEYS = Object.keys(HINDI_CONSONANTS).sort((a, b) => b.length - a.length);
const COMMON_INDEP_KEYS = Object.keys(HINDI_INDEP_VOWELS).sort((a, b) => b.length - a.length);
const COMMON_DEP_KEYS = Object.keys(HINDI_DEP_VOWELS).sort((a, b) => b.length - a.length);

export class HindiTransliterator {
  constructor(
    private lexicon: GurmukhiLexicon,
    private customDict?: CustomDictionary,
    private personalization?: PersonalizationEngine
  ) {}

  suggest(roman: string, maxResults = 6): string[] {
    if (!roman) return [];
    const trimmed = roman.trim();
    if (!trimmed) return [];

    if (HINDI_EXPLICIT_TOKENS[trimmed]) {
      return [HINDI_EXPLICIT_TOKENS[trimmed]];
    }

    const lower = trimmed.toLowerCase();
    const scored = new Map<string, number>();

    const addCandidate = (word: string, baseScore: number) => {
      const norm = normalizeDevanagari(word);
      if (!isValidDevanagariWord(norm)) return;
      const lexFreq = this.lexicon.getFrequency(norm);
      const personalBoost = this.personalization ? this.personalization.getBoost(norm, lower) : 0;
      const total = baseScore + lexFreq + personalBoost;
      const prev = scored.get(norm) ?? -Infinity;
      if (total > prev) scored.set(norm, total);
    };

    // 1. Custom dictionary exact match
    if (this.customDict) {
      const customMatches = this.customDict.getExactMatches(lower, 'hi-Deva');
      for (const m of customMatches) {
        if (isValidDevanagariWord(m)) {
          addCandidate(m, 1_000_000_000);
        }
      }
    }

    // 1.5 Curated Hindi spelling overrides (common words, names, conjuncts)
    const curated = HINDI_CURATED_OVERRIDES[lower];
    if (curated) {
      for (let i = 0; i < curated.length; i++) {
        addCandidate(curated[i], 500_000_000 - i * 1000);
      }
    }

    // 2. Phonetic beam search
    const rawCandidates = this.generatePhoneticCandidates(lower, 32);
    for (let i = 0; i < rawCandidates.length; i++) {
      const cand = rawCandidates[i];
      // Slight positional preference for natural phonetic order when not in lexicon
      addCandidate(cand, Math.max(0, 50 - i));
    }

    const sorted = Array.from(scored.entries())
      .sort((a, b) => b[1] - a[1])
      .map(([w]) => w);

    return sorted.slice(0, maxResults);
  }

  recordSelection(word: string, roman?: string): void {
    const norm = normalizeDevanagari(word);
    if (this.personalization && isValidDevanagariWord(norm)) {
      this.personalization.recordSelection(norm, roman);
    }
  }

  private generatePhoneticCandidates(roman: string, limit: number): string[] {
    type Beam = { text: string; pos: number; prevConsonant: boolean; penalty: number };
    let beams: Beam[] = [{ text: '', pos: 0, prevConsonant: false, penalty: 0 }];

    while (beams.length > 0 && beams[0].pos < roman.length) {
      const nextBeams: Beam[] = [];
      for (const b of beams) {
        if (b.pos >= roman.length) {
          nextBeams.push(b);
          continue;
        }
        const rem = roman.slice(b.pos);
        let matched = false;

        // Try consonant match
        for (const ck of COMMON_CONSONANT_KEYS) {
          if (rem.startsWith(ck)) {
            matched = true;
            const opts = HINDI_CONSONANTS[ck];
            for (let idx = 0; idx < opts.length; idx++) {
              const glyph = opts[idx];
              const isNasal = glyph === 'ं' || glyph === 'ँ';
              if (b.prevConsonant && !isNasal && !b.text.endsWith('\u094D')) {
                // Conjunct with halant OR implicit schwa
                nextBeams.push({
                  text: b.text + '\u094D' + glyph,
                  pos: b.pos + ck.length,
                  prevConsonant: true,
                  penalty: b.penalty + idx * 2,
                });
                nextBeams.push({
                  text: b.text + glyph,
                  pos: b.pos + ck.length,
                  prevConsonant: true,
                  penalty: b.penalty + idx * 2 + 1,
                });
              } else {
                nextBeams.push({
                  text: b.text + glyph,
                  pos: b.pos + ck.length,
                  prevConsonant: !isNasal,
                  penalty: b.penalty + idx * 2,
                });
              }
            }
            break;
          }
        }

        // Try vowel match
        if (b.prevConsonant) {
          for (const vk of COMMON_DEP_KEYS) {
            if (rem.startsWith(vk)) {
              matched = true;
              const opts = HINDI_DEP_VOWELS[vk];
              const extraPenalty = vk === 'ri' ? 6 : 0;
              for (let idx = 0; idx < opts.length; idx++) {
                nextBeams.push({
                  text: b.text + opts[idx],
                  pos: b.pos + vk.length,
                  prevConsonant: false,
                  penalty: b.penalty + idx * 2 + extraPenalty,
                });
              }
              if (vk !== 'ri') break;
            }
          }
        } else {
          for (const vk of COMMON_INDEP_KEYS) {
            if (rem.startsWith(vk)) {
              matched = true;
              const opts = HINDI_INDEP_VOWELS[vk];
              for (let idx = 0; idx < opts.length; idx++) {
                nextBeams.push({
                  text: b.text + opts[idx],
                  pos: b.pos + vk.length,
                  prevConsonant: false,
                  penalty: b.penalty + idx * 2,
                });
              }
              break;
            }
          }
        }

        if (!matched) {
          // Skip unknown character
          nextBeams.push({
            text: b.text,
            pos: b.pos + 1,
            prevConsonant: false,
            penalty: b.penalty + 5,
          });
        }
      }

      // Prune beams
      nextBeams.sort((a, b) => {
        if (a.pos !== b.pos) return b.pos - a.pos;
        const aLex = this.lexicon.isValidPrefix(a.text) ? 0 : 10;
        const bLex = this.lexicon.isValidPrefix(b.text) ? 0 : 10;
        return a.penalty + aLex - (b.penalty + bLex);
      });

      const seen = new Set<string>();
      beams = [];
      for (const b of nextBeams) {
        const key = `${b.pos}|${b.prevConsonant}|${b.text}`;
        if (!seen.has(key)) {
          seen.add(key);
          beams.push(b);
        }
        if (beams.length >= limit) break;
      }
    }

    return beams.map((b) => b.text);
  }
}
