/**
 * spellcheckPlugin.ts - Offline Multilingual Spellcheck Decorations Plugin
 *
 * Uses MultilingualSpellchecker to check Devanagari (Hindi Hunspell hi_IN)
 * and Gurmukhi (GurmukhiLexicon) words per-token, supporting mixed-script
 * documents without forcing a single language over the entire document.
 */

import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { MultilingualSpellchecker } from '../spellcheck/multilingualSpellcheck';
import { loadHindiSpellcheckerFromFetch } from '../hindi/spellchecker';
import { globalPunjabiLexicon } from '../transliteration/defaultEngine';

export const spellcheckPluginKey = new PluginKey('multilingualSpellcheckPlugin');

export const globalMultilingualSpellchecker = new MultilingualSpellchecker(
  null,
  globalPunjabiLexicon
);

let hindiLoadPromise: Promise<void> | null = null;

/**
 * Lazily loads the bundled offline Hindi Hunspell dictionary (/dictionaries/hi_IN.*)
 * once in browser/Electron contexts. Safe no-op if already loaded or in non-fetch envs.
 */
export function ensureHindiSpellcheckerLoaded(onLoaded?: () => void): Promise<void> {
  if (hindiLoadPromise) return hindiLoadPromise;
  if (typeof fetch !== 'function') {
    return Promise.resolve();
  }
  const promise = loadHindiSpellcheckerFromFetch()
    .then((checker) => {
      globalMultilingualSpellchecker.setHindiChecker(checker);
      onLoaded?.();
    })
    .catch(() => {
      // Offline asset may be absent in unit-test environments; keep graceful no-op
    });
  hindiLoadPromise = promise;
  return promise;
}

export interface SpellcheckPluginOptions {
  isEnabled: () => boolean;
  spellchecker?: MultilingualSpellchecker;
}

export function createSpellcheckPlugin(options: SpellcheckPluginOptions): Plugin {
  const checker = options.spellchecker ?? globalMultilingualSpellchecker;

  return new Plugin({
    key: spellcheckPluginKey,
    props: {
      decorations(state) {
        if (!options.isEnabled()) {
          return DecorationSet.empty;
        }

        const decorations: Decoration[] = [];
        state.doc.descendants((node, pos) => {
          if (!node.isTextblock || !node.textContent) return;
          const issues = checker.checkText(node.textContent, 3);
          for (const issue of issues) {
            const from = pos + 1 + issue.start;
            const to = pos + 1 + issue.end;
            if (from < to && to <= pos + node.nodeSize - 1) {
              decorations.push(
                Decoration.inline(from, to, {
                  class: 'akhar-spellcheck-error',
                  'data-spellcheck-lang': issue.language,
                  title:
                    issue.suggestions.length > 0
                      ? `Suggestions: ${issue.suggestions.join(', ')}`
                      : undefined,
                })
              );
            }
          }
        });

        return DecorationSet.create(state.doc, decorations);
      },
    },
  });
}
