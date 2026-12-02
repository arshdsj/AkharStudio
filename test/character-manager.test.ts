import { describe, it, expect } from 'vitest';
import {
  extractCharactersFromDraft,
  filterCharacters,
  getCharacterAvatarInitial,
  resolveSwatchForColor,
  HIGHLIGHT_PALETTE,
} from '../src/core/model/characterManager';
import { ScriptDraft } from '../src/types/screenplay';

describe('characterManager', () => {
  const createMockDraft = (): ScriptDraft => ({
    id: 'draft-1',
    name: 'Draft 1',
    isMain: true,
    createdAt: new Date().toISOString(),
    modifiedAt: new Date().toISOString(),
    blocks: [
      { id: 'b1', type: 'scene_heading', text: 'EXT. VILLAGE - DAY' },
      { id: 'b2', type: 'character', text: 'BUTA SINGH' },
      { id: 'b3', type: 'parenthetical', text: '(whispering)' },
      { id: 'b4', type: 'dialogue', text: 'Sat sri akal ji.' },
      { id: 'b5', type: 'dialogue', text: 'Kive ho?' },
      { id: 'b6', type: 'character', text: 'SARPANCH' },
      { id: 'b7', type: 'dialogue', text: 'Theek aan.' },
      { id: 'b8', type: 'character', text: 'BUTA SINGH (CONT\'D)' },
      { id: 'b9', type: 'dialogue', text: 'Hor sunao.' },
      { id: 'b10', type: 'scene_heading', text: 'INT. HOUSE - NIGHT' },
      { id: 'b11', type: 'character', text: 'ਗੁਰਪ੍ਰੀਤ' },
      { id: 'b12', type: 'dialogue', text: 'ਹਾਂਜੀ।' },
    ],
  });

  describe('extractCharactersFromDraft', () => {
    it('extracts unique normalized characters with spoken line counts in draft appearance order', () => {
      const draft = createMockDraft();
      const chars = extractCharactersFromDraft(draft);

      expect(chars).toHaveLength(3);
      expect(chars[0].id).toBe('BUTA SINGH');
      // 1 parenthetical + 2 dialogues + 1 dialogue under CONT'D = 4 lines
      expect(chars[0].lineCount).toBe(4);

      expect(chars[1].id).toBe('SARPANCH');
      expect(chars[1].lineCount).toBe(1);

      expect(chars[2].id).toBe('ਗੁਰਪ੍ਰੀਤ');
      expect(chars[2].lineCount).toBe(1);
    });

    it('assigns rotating default colors from HIGHLIGHT_PALETTE', () => {
      const draft = createMockDraft();
      const chars = extractCharactersFromDraft(draft);

      expect(chars[0].defaultColor).toBe(HIGHLIGHT_PALETTE[0].color);
      expect(chars[0].defaultSwatch).toBe(HIGHLIGHT_PALETTE[0].swatch);

      expect(chars[1].defaultColor).toBe(HIGHLIGHT_PALETTE[1].color);
      expect(chars[1].defaultSwatch).toBe(HIGHLIGHT_PALETTE[1].swatch);

      expect(chars[2].defaultColor).toBe(HIGHLIGHT_PALETTE[2].color);
      expect(chars[2].defaultSwatch).toBe(HIGHLIGHT_PALETTE[2].swatch);
    });

    it('respects custom characterColors overrides when provided', () => {
      const draft = createMockDraft();
      const chars = extractCharactersFromDraft(draft, {
        'BUTA SINGH': HIGHLIGHT_PALETTE[4].color, // Violet
      });

      expect(chars[0].assignedColor).toBe(HIGHLIGHT_PALETTE[4].color);
      expect(chars[0].assignedSwatch).toBe(HIGHLIGHT_PALETTE[4].swatch);

      // Others keep defaults
      expect(chars[1].assignedColor).toBe(HIGHLIGHT_PALETTE[1].color);
    });
  });

  describe('getCharacterAvatarInitial', () => {
    it('produces Gurmukhi grapheme cluster initials for Roman Punjabi and Gurmukhi names', () => {
      expect(['ਬੂ', 'ਬੁ']).toContain(getCharacterAvatarInitial('BUTA SINGH'));
      expect(getCharacterAvatarInitial('SARPANCH')).toBe('ਸ');
      expect(getCharacterAvatarInitial('GURPREET')).toBe('ਗੁ');
      expect(getCharacterAvatarInitial('ਗੁਰਪ੍ਰੀਤ')).toBe('ਗੁ');
      expect(getCharacterAvatarInitial('ਡਾਕਟਰ')).toBe('ਡਾ');
    });

    it('falls back to raw initial for non-convertible strings', () => {
      expect(getCharacterAvatarInitial('123')).toBe('1');
      expect(getCharacterAvatarInitial('?')).toBe('?');
    });

    it('handles empty names gracefully', () => {
      expect(getCharacterAvatarInitial('')).toBe('?');
      expect(getCharacterAvatarInitial('   ')).toBe('?');
    });
  });

  describe('resolveSwatchForColor', () => {
    it('matches palette colors by rgba or hex value', () => {
      expect(resolveSwatchForColor('rgba(96, 165, 250, 0.35)')).toBe('#60a5fa');
      expect(resolveSwatchForColor('#fb923c')).toBe('#fb923c');
      expect(resolveSwatchForColor('rgba(74, 222, 128, 0.35)')).toBe('#4ade80');
    });

    it('falls back to custom hex or default swatch when not matched', () => {
      expect(resolveSwatchForColor('#123456')).toBe('#123456');
      expect(resolveSwatchForColor('unknown')).toBe(HIGHLIGHT_PALETTE[0].swatch);
    });
  });

  describe('filterCharacters', () => {
    it('filters characters case-insensitively by Latin name and Gurmukhi transliteration', () => {
      const draft = createMockDraft();
      const chars = extractCharactersFromDraft(draft);

      // Direct match
      const r1 = filterCharacters(chars, 'sarpanch');
      expect(r1).toHaveLength(1);
      expect(r1[0].id).toBe('SARPANCH');

      // Transliterated search (typing 'gurpreet' finds 'ਗੁਰਪ੍ਰੀਤ')
      const r2 = filterCharacters(chars, 'gurpreet');
      expect(r2.some((c) => c.id === 'ਗੁਰਪ੍ਰੀਤ')).toBe(true);

      // Empty search returns all
      expect(filterCharacters(chars, '')).toHaveLength(3);
    });
  });
});
