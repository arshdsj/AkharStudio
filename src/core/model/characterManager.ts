/**
 * characterManager.ts - Screenplay Character Detection & Highlighting Manager
 * Governing IDs: MODEL-01, MODEL-02, PHASE2-CHARS
 * Handles detection of screenplay characters, line counts, avatar initials,
 * palette color rotation, and search matching.
 */

import { ScriptDraft, ProjectLanguage } from '../../types/screenplay';
import { normalizeCharacterName } from '../editor/contd';
import { convertRomanPunjabiToGurmukhi } from '../transliteration/textConverter';
import { defaultTransliterator } from '../transliteration/defaultEngine';
import { defaultHindiTransliterator } from '../hindi/defaultHindiEngine';

export interface HighlightColorOption {
  id: string;
  name: string;
  color: string;
  swatch: string;
}

export const HIGHLIGHT_PALETTE: HighlightColorOption[] = [
  {
    id: 'blue',
    name: 'Blue',
    color: 'rgba(96, 165, 250, 0.35)',
    swatch: '#60a5fa',
  },
  {
    id: 'orange',
    name: 'Orange',
    color: 'rgba(251, 146, 60, 0.35)',
    swatch: '#fb923c',
  },
  {
    id: 'green',
    name: 'Green',
    color: 'rgba(74, 222, 128, 0.35)',
    swatch: '#4ade80',
  },
  {
    id: 'pink',
    name: 'Pink',
    color: 'rgba(244, 114, 182, 0.35)',
    swatch: '#f472b6',
  },
  {
    id: 'violet',
    name: 'Violet',
    color: 'rgba(167, 139, 250, 0.35)',
    swatch: '#a78bfa',
  },
  {
    id: 'cyan',
    name: 'Cyan',
    color: 'rgba(34, 211, 238, 0.35)',
    swatch: '#22d3ee',
  },
  {
    id: 'yellow',
    name: 'Yellow',
    color: 'rgba(250, 204, 21, 0.35)',
    swatch: '#facc15',
  },
];

export interface CharacterItem {
  id: string; // Normalized character name (uppercase, trimmed, no parentheticals)
  name: string; // Display name
  rawName: string; // First original raw cue
  initial: string; // Avatar initial (Gurmukhi grapheme cluster or Latin letter)
  lineCount: number; // Spoken dialogue count in the draft
  defaultColor: string; // Default rgba color from cycle
  defaultSwatch: string; // Default hex swatch from cycle
  assignedColor: string; // Current assigned rgba color
  assignedSwatch: string; // Current assigned hex swatch
}

/**
 * Extracts first grapheme cluster using Intl.Segmenter or fallback regex
 */
function extractFirstGrapheme(text: string): string {
  if (!text) return '';
  if (typeof Intl !== 'undefined' && 'Segmenter' in Intl) {
    try {
      const segmenter = new (Intl as any).Segmenter('pa', { granularity: 'grapheme' });
      const segments = [...segmenter.segment(text)];
      if (segments.length > 0 && segments[0].segment) {
        return segments[0].segment;
      }
    } catch {
      // Fallback below
    }
  }

  // Regex fallback for Gurmukhi or Devanagari consonant + vowel sign / marks
  const gurmukhiMatch = text.match(/^[\u0A05-\u0A39\u0A59-\u0A5E][\u0A3E-\u0A4C\u0A70\u0A71]*/);
  if (gurmukhiMatch) return gurmukhiMatch[0];

  const devanagariMatch = text.match(/^[\u0905-\u0939\u0958-\u095F][\u093E-\u094D\u0901-\u0903]*/);
  if (devanagariMatch) return devanagariMatch[0];

  return text.charAt(0);
}

/**
 * Computes avatar initial for a character name.
 * Preserves Gurmukhi/Devanagari initials directly; for Roman names, uses the
 * active project language without silently interpreting Hindi as Punjabi.
 */
export function getCharacterAvatarInitial(
  name: string,
  language: ProjectLanguage = 'pa-Guru'
): string {
  const clean = name.trim();
  if (!clean) return '?';

  // If already Gurmukhi or Devanagari
  if (/[\u0A00-\u0A7F]/.test(clean) || /[\u0900-\u097F]/.test(clean)) {
    return extractFirstGrapheme(clean);
  }

  if (language === 'en') {
    return clean.charAt(0).toUpperCase();
  }

  const firstWord = clean.split(/\s+/)[0] || clean;
  if (language === 'hi-Deva') {
    try {
      const suggestions = defaultHindiTransliterator.suggest(firstWord.toLowerCase(), 5);
      const bestDeva = suggestions.find((s) => /[\u0900-\u097F]/.test(s));
      if (bestDeva) {
        const g = extractFirstGrapheme(bestDeva);
        if (g) return g;
      }
    } catch {
      // Fallback to Latin initial
    }
    return clean.charAt(0).toUpperCase();
  }

  // Punjabi Roman name: check transliterator suggestions or converter
  try {
    const suggestions = defaultTransliterator.suggest(firstWord.toLowerCase(), 5);
    // Prefer suggestion with standard vowel matra (e.g. ਬੂਟਾ over ਬੁੱਤਾ)
    const bestGurmukhi =
      suggestions.find((s) => /[\u0A3E-\u0A4C]/.test(s) && /[\u0A00-\u0A7F]/.test(s)) ||
      suggestions.find((s) => /[\u0A00-\u0A7F]/.test(s));
    if (bestGurmukhi && /[\u0A00-\u0A7F]/.test(bestGurmukhi)) {
      const g = extractFirstGrapheme(bestGurmukhi);
      if (g) return g.replace(/\u0A71/g, '');
    }

    const converted = convertRomanPunjabiToGurmukhi(firstWord, defaultTransliterator, {
      preserveEnglish: true,
    });
    if (converted.convertedText && /[\u0A00-\u0A7F]/.test(converted.convertedText)) {
      const g = extractFirstGrapheme(converted.convertedText.trim());
      if (g) return g.replace(/\u0A71/g, '');
    }
  } catch {
    // Fallback to Latin initial
  }

  return clean.charAt(0).toUpperCase();
}

/**
 * Resolve swatch hex for a given rgba or hex color string
 */
export function resolveSwatchForColor(colorStr?: string): string {
  if (!colorStr || typeof colorStr !== 'string') return HIGHLIGHT_PALETTE[0].swatch;
  const found = HIGHLIGHT_PALETTE.find(
    (p) =>
      p.color.toLowerCase() === colorStr.toLowerCase() ||
      p.swatch.toLowerCase() === colorStr.toLowerCase()
  );
  if (found) return found.swatch;
  if (colorStr.startsWith('#')) return colorStr;
  return HIGHLIGHT_PALETTE[0].swatch;
}

/**
 * Scans screenplay draft and extracts all detected characters with line counts
 * and assigned highlight colors.
 */
export function extractCharactersFromDraft(
  draft: ScriptDraft,
  characterColors?: Record<string, string>
): CharacterItem[] {
  if (!draft || !draft.blocks || !Array.isArray(draft.blocks)) {
    return [];
  }

  const charMap = new Map<
    string,
    {
      id: string;
      rawName: string;
      lineCount: number;
      orderIndex: number;
    }
  >();

  let currentSpeaker: string | null = null;
  let appearanceCounter = 0;

  for (const block of draft.blocks) {
    if (block.type === 'scene_heading') {
      currentSpeaker = null;
    } else if (block.type === 'character') {
      const norm = normalizeCharacterName(block.text || '');
      if (norm) {
        currentSpeaker = norm;
        if (!charMap.has(norm)) {
          charMap.set(norm, {
            id: norm,
            rawName: block.text.trim(),
            lineCount: 0,
            orderIndex: appearanceCounter++,
          });
        }
      } else {
        currentSpeaker = null;
      }
    } else if (currentSpeaker && (block.type === 'dialogue' || block.type === 'parenthetical')) {
      const entry = charMap.get(currentSpeaker);
      if (entry) {
        entry.lineCount += 1;
      }
    } else if (block.type === 'action' || block.type === 'transition' || block.type === 'shot') {
      currentSpeaker = null;
    }
  }

  // Convert to CharacterItem array preserving draft appearance order
  const items = Array.from(charMap.values())
    .sort((a, b) => a.orderIndex - b.orderIndex)
    .map((entry, index) => {
      const paletteIndex = index % HIGHLIGHT_PALETTE.length;
      const paletteOption = HIGHLIGHT_PALETTE[paletteIndex];
      const defaultColor = paletteOption.color;
      const defaultSwatch = paletteOption.swatch;

      const customColor = characterColors ? characterColors[entry.id] : undefined;
      const assignedColor = customColor || defaultColor;
      const assignedSwatch = customColor ? resolveSwatchForColor(customColor) : defaultSwatch;

      return {
        id: entry.id,
        name: entry.id,
        rawName: entry.rawName,
        initial: getCharacterAvatarInitial(entry.id),
        lineCount: entry.lineCount,
        defaultColor,
        defaultSwatch,
        assignedColor,
        assignedSwatch,
      };
    });

  return items;
}

/**
 * Filter characters by search query with transliteration support
 */
export function filterCharacters(
  characters: CharacterItem[],
  query: string,
  language: ProjectLanguage = 'pa-Guru'
): CharacterItem[] {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return characters;

  const searchTerms = new Set<string>([trimmed]);

  if (language === 'hi-Deva') {
    try {
      const suggestions = defaultHindiTransliterator.suggest(trimmed, 5);
      for (const s of suggestions) {
        searchTerms.add(s.trim().toLowerCase());
      }
    } catch {
      // Ignore
    }
  } else if (language === 'pa-Guru') {
    try {
      const res = convertRomanPunjabiToGurmukhi(trimmed, defaultTransliterator, { preserveEnglish: false });
      if (res.convertedText) {
        searchTerms.add(res.convertedText.trim().toLowerCase());
      }
      for (const token of res.tokens) {
        if (token.suggestions) {
          for (const s of token.suggestions) {
            searchTerms.add(s.trim().toLowerCase());
          }
        }
      }
    } catch {
      // Ignore
    }

    try {
      const suggestions = defaultTransliterator.suggest(trimmed, 5);
      for (const s of suggestions) {
        searchTerms.add(s.trim().toLowerCase());
      }
    } catch {
      // Ignore
    }
  }

  const normalizeGurmukhiSubjoined = (s: string) => s.normalize('NFC').replace(/\u0A4D\u0A30/g, '\u0A30');

  return characters.filter((char) => {
    const nameLower = char.name.toLowerCase();
    const rawLower = char.rawName.toLowerCase();
    const nameFuzzy = normalizeGurmukhiSubjoined(nameLower);
    const rawFuzzy = normalizeGurmukhiSubjoined(rawLower);

    for (const term of searchTerms) {
      const termFuzzy = normalizeGurmukhiSubjoined(term);
      if (
        nameLower.includes(term) ||
        rawLower.includes(term) ||
        nameFuzzy.includes(termFuzzy) ||
        rawFuzzy.includes(termFuzzy)
      ) {
        return true;
      }
    }
    return false;
  });
}
