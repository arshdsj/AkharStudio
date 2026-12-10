/**
 * unicode.ts - Devanagari (Hindi) Unicode Normalization, Tokenization & Script Detection
 * Ensures Gurmukhi (Punjabi) and Devanagari (Hindi) are never confused.
 */

export const DEVANAGARI_RANGE_REGEX = /[\u0900-\u097F]/;
export const GURMUKHI_RANGE_REGEX = /[\u0A00-\u0A7F]/;
export const LATIN_LETTER_REGEX = /[A-Za-z]/;

// Devanagari combining marks:
// Chandrabindu U+0901, Anusvara U+0902, Visarga U+0903
// Nukta U+093C, Vowel signs U+093E..U+094C, Virama/Halant U+094D, U+094E..U+094F, U+0955..U+0957, U+0962..U+0963
const DEVANAGARI_COMBINING_MARK_REGEX = /[\u0900-\u0903\u093A-\u094F\u0951-\u0957\u0962-\u0963]/;
const DEVANAGARI_WORD_CHAR_REGEX = /[\u0900-\u097F]/;

// Invalid Devanagari sequences: independent vowel followed by dependent vowel sign, or consecutive vowel signs
export const INVALID_DEVANAGARI_VOWEL_REGEX = /([\u0905-\u0914][\u093E-\u094C])|([\u093E-\u094C]{2,})/;

export function hasDevanagari(text: string): boolean {
  if (!text) return false;
  return DEVANAGARI_RANGE_REGEX.test(text);
}

export function hasGurmukhi(text: string): boolean {
  if (!text) return false;
  return GURMUKHI_RANGE_REGEX.test(text);
}

/**
 * Normalizes Devanagari text to Unicode NFC and fixes common non-canonical mark orderings
 * (e.g., anusvara/chandrabindu/visarga typed before a matra -> move after matra;
 * nukta typed after matra -> move before matra onto consonant).
 */
export function normalizeDevanagari(text: string): string {
  if (!text) return '';
  let out = text.normalize('NFC');
  // Move nukta (U+093C) before vowel sign if accidentally placed after vowel sign
  out = out.replace(/([\u093E-\u094C])(\u093C)/g, '$2$1');
  // Move anusvara/chandrabindu/visarga (U+0901..U+0903) after vowel sign (U+093E..U+094C)
  out = out.replace(/([\u0901-\u0903]+)([\u093E-\u094C])/g, '$2$1');
  return out;
}

export function isValidDevanagariWord(word: string): boolean {
  if (!word || typeof word !== 'string') return false;
  const normalized = normalizeDevanagari(word.trim());
  if (!normalized) return false;
  if (!DEVANAGARI_RANGE_REGEX.test(normalized)) return false;
  if (LATIN_LETTER_REGEX.test(normalized)) return false;
  if (GURMUKHI_RANGE_REGEX.test(normalized)) return false;
  if (INVALID_DEVANAGARI_VOWEL_REGEX.test(normalized)) return false;
  return true;
}

export interface WordToken {
  word: string;
  start: number;
  end: number;
}

/**
 * Tokenizes Hindi/Devanagari words accurately without splitting inside aksharas or combining marks.
 * Uses Intl.Segmenter('hi', { granularity: 'word' }) when available, with a safe Unicode fallback.
 */
export function tokenizeHindiWords(text: string): WordToken[] {
  if (!text) return [];
  const tokens: WordToken[] = [];

  if (typeof Intl !== 'undefined' && typeof (Intl as any).Segmenter === 'function') {
    const segmenter = new (Intl as any).Segmenter('hi', { granularity: 'word' });
    for (const seg of segmenter.segment(text)) {
      if (seg.isWordLike && DEVANAGARI_RANGE_REGEX.test(seg.segment)) {
        // Strip leading/trailing danda or punctuation if any leaked in
        const clean = seg.segment.replace(/^[\u0964\u0965\p{P}\s]+|[\u0964\u0965\p{P}\s]+$/gu, '');
        if (clean && DEVANAGARI_RANGE_REGEX.test(clean) && !/^[\u0966-\u096F]+$/.test(clean)) {
          const offset = seg.segment.indexOf(clean);
          tokens.push({
            word: clean,
            start: seg.index + offset,
            end: seg.index + offset + clean.length,
          });
        }
      }
    }
    return tokens;
  }

  // Fallback regex tokenizer that keeps Devanagari letters + combining marks intact
  const regex = /[\u0900-\u0963\u0970-\u097F]+/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    const word = match[0];
    if (word && !DEVANAGARI_COMBINING_MARK_REGEX.test(word[0])) {
      tokens.push({
        word,
        start: match.index,
        end: match.index + word.length,
      });
    }
  }
  return tokens;
}

/**
 * High-confidence Roman Hindi markers (excluding Punjabi-specific markers).
 */
export const ROMAN_HINDI_MARKERS = new Set([
  'hai', 'hain', 'hoon', 'hun', 'tha', 'thi', 'the', 'kya', 'kaise', 'kahan',
  'kyunki', 'lekin', 'magar', 'parantu', 'bahut', 'achha', 'accha', 'theek',
  'namaste', 'dhanyavaad', 'kripya', 'shukriya', 'zindagi', 'duniya', 'samay',
  'subah', 'shaam', 'raat', 'pyaar', 'aap', 'tum', 'hum', 'mera', 'meri',
  'mere', 'tera', 'teri', 'tere', 'hamara', 'hamari', 'tumhara', 'tumhari',
  'aapka', 'aapki', 'mujhe', 'tujhe', 'humein', 'unhein', 'kuch', 'sab',
  'abhi', 'yahan', 'wahan', 'kaun', 'nahi', 'nahin', 'haan', 'chalo', 'dekho',
  'suno', 'bolo', 'karo', 'raha', 'rahi', 'rahe', 'gaya', 'gayi', 'gaye',
]);

const PUNJABI_EXCLUSIVE_MARKERS = new Set([
  'tusi', 'tussi', 'assi', 'kiddan', 'vadiya', 'vadhiya', 'reha', 'rehe',
  'rehi', 'keha', 'jeha', 'saada', 'saade', 'saadi', 'tuada', 'tuade',
  'tuadi', 'mainu', 'tenu', 'sanu', 'ohnu', 'ihnu', 'kudi', 'kuri', 'munda',
  'pind', 'hanji', 'changa', 'changi', 'vich', 'naal', 'jadon', 'kadon',
  'kithe', 'kivein', 'dasso', 'gall', 'bebe', 'bapu', 'veer', 'bhaji', 'pra',
  'aaunda', 'jaaunda', 'ditta', 'ditti', 'kiti', 'kita', 'si', 'san',
]);

/**
 * Detects whether a given text is likely Roman Hindi.
 * Never classifies Gurmukhi or Roman Punjabi text as Hindi.
 */
export function isLikelyRomanHindi(text: string): boolean {
  if (!text || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;

  // Never classify Gurmukhi or already-Devanagari text as Roman Hindi
  if (hasGurmukhi(trimmed) || hasDevanagari(trimmed)) return false;

  const words = trimmed.toLowerCase().match(/\b[a-z]{2,}\b/g) || [];
  if (words.length === 0) return false;

  let hindiMatches = 0;
  let punjabiMatches = 0;
  for (const w of words) {
    if (PUNJABI_EXCLUSIVE_MARKERS.has(w)) punjabiMatches++;
    if (ROMAN_HINDI_MARKERS.has(w)) hindiMatches++;
  }

  // If Punjabi-exclusive markers are present and outnumber or tie Hindi markers, do not classify as Hindi
  if (punjabiMatches > 0 && punjabiMatches >= hindiMatches) return false;

  if (words.length <= 3 && hindiMatches >= 1) return true;
  if (hindiMatches >= 2) return true;
  if (words.length > 3 && hindiMatches / words.length >= 0.15) return true;

  return false;
}

/**
 * Classifies script/language of a Unicode text string.
 * Strictly separates Gurmukhi ('pa') and Devanagari ('hi').
 */
export function detectScriptLanguage(text: string): 'pa' | 'hi' | 'en' | 'mixed' {
  if (!text) return 'en';
  const paCount = (text.match(/[\u0A00-\u0A7F]/g) || []).length;
  const hiCount = (text.match(/[\u0900-\u097F]/g) || []).length;
  const enCount = (text.match(/[A-Za-z]/g) || []).length;

  const total = paCount + hiCount + enCount;
  if (total === 0) return 'en';

  if (paCount > 0 && hiCount === 0 && enCount === 0) return 'pa';
  if (hiCount > 0 && paCount === 0 && enCount === 0) return 'hi';
  if (enCount > 0 && paCount === 0 && hiCount === 0) return 'en';

  // Mixed scripts: check if one dominates >= 85%
  if (paCount / total >= 0.85) return 'pa';
  if (hiCount / total >= 0.85) return 'hi';
  if (enCount / total >= 0.85) return 'en';
  return 'mixed';
}

export function isDevanagariWordChar(ch: string): boolean {
  return DEVANAGARI_WORD_CHAR_REGEX.test(ch);
}
