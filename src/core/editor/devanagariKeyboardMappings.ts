/**
 * devanagariKeyboardMappings.ts - Hindi (Devanagari) Virtual Keyboard Layout & Contextual Vowels
 * Reuses KeyDefinition / KeyOutput / ContextualVowel types from gurmukhiKeyboardMappings.ts.
 */

import { KeyDefinition, KeyOutput, isContextualVowel } from './gurmukhiKeyboardMappings';

export function isDevanagariConsonant(char: string): boolean {
  if (!char) return false;
  const cp = char.codePointAt(0);
  if (!cp) return false;
  // Devanagari consonants: U+0915 (क) .. U+0939 (ह), and extended nukta consonants U+0958..U+095F
  return (cp >= 0x0915 && cp <= 0x0939) || (cp >= 0x0958 && cp <= 0x095f);
}

export function isDevanagariDependentVowel(char: string): boolean {
  if (!char) return false;
  const cp = char.codePointAt(0);
  return cp !== undefined && cp >= 0x093e && cp <= 0x094c;
}

export function resolveDevanagariContextualInput(
  output: KeyOutput,
  textBeforeCaret: string
): { textToInsert: string; replaceLength: number } {
  if (!isContextualVowel(output)) {
    return { textToInsert: output, replaceLength: 0 };
  }

  const trimmedRight = textBeforeCaret || '';
  if (trimmedRight.length === 0) {
    return { textToInsert: output.independent, replaceLength: 0 };
  }

  const lastChar = trimmedRight.slice(-1);
  // Check if preceded by a consonant or consonant + nukta (U+093C)
  if (isDevanagariConsonant(lastChar)) {
    return { textToInsert: output.dependent, replaceLength: 0 };
  }
  if (lastChar === '\u093C' && trimmedRight.length >= 2) {
    const prev = trimmedRight.slice(-2, -1);
    if (isDevanagariConsonant(prev)) {
      return { textToInsert: output.dependent, replaceLength: 0 };
    }
  }

  return { textToInsert: output.independent, replaceLength: 0 };
}

export const DEVANAGARI_KEYBOARD_ROWS: KeyDefinition[][] = [
  // Row 1: Complete Devanagari Numeral Row (१..०), Symbols (Shift), Latin Numerals (Alt)
  [
    { code: 'Backquote', label: '`', shiftLabel: '~', normal: '\u093C', shift: '\u0901', displayNormal: '़', displayShift: 'ँ', alt: 'ॐ', displayAlt: 'ॐ' },
    { code: 'Digit1', label: '1', shiftLabel: '!', normal: '१', shift: '!', alt: '1', displayAlt: '1' },
    { code: 'Digit2', label: '2', shiftLabel: '@', normal: '२', shift: '@', alt: '2', displayAlt: '2' },
    { code: 'Digit3', label: '3', shiftLabel: '#', normal: '३', shift: '#', alt: '3', displayAlt: '3' },
    { code: 'Digit4', label: '4', shiftLabel: '$', normal: '४', shift: '$', alt: '4', displayAlt: '4' },
    { code: 'Digit5', label: '5', shiftLabel: '%', normal: '५', shift: '%', alt: '5', displayAlt: '5' },
    { code: 'Digit6', label: '6', shiftLabel: '^', normal: '६', shift: '^', alt: '6', displayAlt: '6' },
    { code: 'Digit7', label: '7', shiftLabel: '&', normal: '७', shift: '&', alt: '7', displayAlt: '7' },
    { code: 'Digit8', label: '8', shiftLabel: '*', normal: '८', shift: '*', alt: '8', displayAlt: '8' },
    { code: 'Digit9', label: '9', shiftLabel: '(', normal: '९', shift: '(', alt: '9', displayAlt: '9' },
    { code: 'Digit0', label: '0', shiftLabel: ')', normal: '०', shift: ')', alt: '0', displayAlt: '0' },
    { code: 'Minus', label: '-', shiftLabel: '_', normal: '-', shift: '\u0903', displayShift: 'ः', alt: '_', displayAlt: '_' },
    { code: 'Equal', label: '=', shiftLabel: '+', normal: { independent: 'ऋ', dependent: '\u0943' }, shift: '+', displayNormal: 'ऋ', alt: '=', displayAlt: '=' },
    { code: 'Backspace', label: 'Backspace', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.5] min-w-[64px]' },
  ],
  // Row 2: Top alpha row
  [
    { code: 'Tab', label: 'Tab', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.3] min-w-[58px]' },
    { code: 'KeyQ', label: 'q', normal: { independent: 'औ', dependent: '\u094C' }, shift: 'त्र', displayNormal: 'औ', displayShift: 'त्र', alt: 'क़', displayAlt: 'क़' },
    { code: 'KeyW', label: 'w', normal: { independent: 'ऐ', dependent: '\u0948' }, shift: 'श्र', displayNormal: 'ऐ', displayShift: 'श्र', alt: 'ऑ', displayAlt: 'ऑ' },
    { code: 'KeyE', label: 'e', normal: { independent: 'ए', dependent: '\u0947' }, shift: { independent: 'ऐ', dependent: '\u0948' }, displayNormal: 'ए', displayShift: 'ऐ', alt: 'ऍ', displayAlt: 'ऍ' },
    { code: 'KeyR', label: 'r', normal: 'र', shift: 'ड़', alt: 'ढ़', displayAlt: 'ढ़' },
    { code: 'KeyT', label: 't', normal: 'त', shift: 'थ', alt: 'ट', displayAlt: 'ट' },
    { code: 'KeyY', label: 'y', normal: 'य', shift: 'ठ', alt: 'ञ', displayAlt: 'ञ' },
    { code: 'KeyU', label: 'u', normal: { independent: 'उ', dependent: '\u0941' }, shift: { independent: 'ऊ', dependent: '\u0942' }, displayNormal: 'उ', displayShift: 'ऊ' },
    { code: 'KeyI', label: 'i', normal: { independent: 'इ', dependent: '\u093F' }, shift: { independent: 'ई', dependent: '\u0940' }, displayNormal: 'इ', displayShift: 'ई' },
    { code: 'KeyO', label: 'o', normal: { independent: 'ओ', dependent: '\u094B' }, shift: { independent: 'औ', dependent: '\u094C' }, displayNormal: 'ओ', displayShift: 'औ' },
    { code: 'KeyP', label: 'p', normal: 'प', shift: 'फ', alt: 'फ़', displayAlt: 'फ़' },
    { code: 'BracketLeft', label: '[', shiftLabel: '{', normal: 'ड', shift: 'ढ', alt: '[', displayAlt: '[' },
    { code: 'BracketRight', label: ']', shiftLabel: '}', normal: 'ञ', shift: 'ङ', alt: ']', displayAlt: ']' },
    { code: 'Backslash', label: '\\', shiftLabel: '|', normal: '\\', shift: '|', displayNormal: '\\', displayShift: '|', widthClass: 'flex-[1.2]' },
  ],
  // Row 3: Home row
  [
    { code: 'CapsLock', label: 'Caps Lock', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.6] min-w-[66px]' },
    { code: 'KeyA', label: 'a', normal: 'अ', shift: { independent: 'आ', dependent: '\u093E' }, displayNormal: 'अ', displayShift: 'आ' },
    { code: 'KeyS', label: 's', normal: 'स', shift: 'श', alt: 'ष', displayAlt: 'ष' },
    { code: 'KeyD', label: 'd', normal: 'द', shift: 'ध', alt: 'ड', displayAlt: 'ड' },
    { code: 'KeyF', label: 'f', normal: '\u094D', shift: 'फ़', displayNormal: '्', alt: '\u0902', displayAlt: 'ं' },
    { code: 'KeyG', label: 'g', normal: 'ग', shift: 'घ', alt: 'ग़', displayAlt: 'ग़' },
    { code: 'KeyH', label: 'h', normal: 'ह', shift: '\u0903', displayShift: 'ः' },
    { code: 'KeyJ', label: 'j', normal: 'ज', shift: 'झ', alt: 'ज़', displayAlt: 'ज़' },
    { code: 'KeyK', label: 'k', normal: 'क', shift: 'ख', alt: 'ख़', displayAlt: 'ख़' },
    { code: 'KeyL', label: 'l', normal: 'ल', shift: 'ळ', alt: 'ऌ', displayAlt: 'ऌ' },
    { code: 'Semicolon', label: ';', shiftLabel: ':', normal: ';', shift: ':' },
    { code: 'Quote', label: "'", shiftLabel: '"', normal: "'", shift: '"', alt: 'ट', displayAlt: 'ट' },
    { code: 'Enter', label: 'Enter', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.8] min-w-[70px]' },
  ],
  // Row 4: Bottom alpha row
  [
    { code: 'ShiftLeft', label: 'Shift', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.5] min-w-[60px]' },
    { code: 'KeyZ', label: 'z', normal: 'ज़', shift: 'झ', alt: 'ज्ञ', displayAlt: 'ज्ञ' },
    { code: 'KeyX', label: 'x', normal: 'क्ष', shift: 'ष', alt: 'श्र', displayAlt: 'श्र' },
    { code: 'KeyC', label: 'c', normal: 'च', shift: 'छ' },
    { code: 'KeyV', label: 'v', normal: 'व', shift: 'ट', alt: 'ठ', displayAlt: 'ठ' },
    { code: 'KeyB', label: 'b', normal: 'ब', shift: 'भ' },
    { code: 'KeyN', label: 'n', normal: 'न', shift: 'ण', alt: '\u0902', displayAlt: 'ं' },
    { code: 'KeyM', label: 'm', normal: 'म', shift: '\u0902', displayShift: 'ं', alt: '\u0901', displayAlt: 'ँ' },
    { code: 'Comma', label: ',', shiftLabel: '<', normal: ',', shift: '<' },
    { code: 'Period', label: '.', shiftLabel: '>', normal: '।', shift: '॥', alt: '.', displayAlt: '.' },
    { code: 'Slash', label: '/', shiftLabel: '?', normal: '/', shift: '?' },
    { code: 'ShiftRight', label: 'Shift', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.9] min-w-[74px]' },
  ],
  // Row 5: Modifiers, Space, Delete, Arrows, Escape
  [
    { code: 'ControlLeft', label: 'Ctrl', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.2]' },
    { code: 'AltLeft', label: 'Alt', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.2]' },
    { code: 'Space', label: 'Space', normal: ' ', shift: ' ', isSpecial: true, widthClass: 'flex-[4.5] min-w-[160px]' },
    { code: 'AltRight', label: 'AltGr', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.2]' },
    { code: 'Delete', label: 'Del', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.1]' },
    { code: 'ArrowLeft', label: '←', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[0.9]' },
    { code: 'ArrowUp', label: '↑', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[0.9]' },
    { code: 'ArrowDown', label: '↓', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[0.9]' },
    { code: 'ArrowRight', label: '→', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[0.9]' },
    { code: 'Escape', label: 'Esc', normal: '', shift: '', isSpecial: true, widthClass: 'flex-[1.1]' },
  ],
];

export const DEVANAGARI_KEY_CODE_MAP: Map<string, KeyDefinition> = new Map();
for (const row of DEVANAGARI_KEYBOARD_ROWS) {
  for (const key of row) {
    DEVANAGARI_KEY_CODE_MAP.set(key.code, key);
  }
}
