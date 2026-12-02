/**
 * transliterationAdapter.ts - Transliteration Engine Adapters
 *
 * Provides:
 * 1. RealTransliterationAdapter: Plugs directly into the production offline Gurmukhi phonetic engine.
 * 2. DocumentedCustomEngineAdapter: A fully documented template for plugging in remote ML services,
 *    Web Workers, or custom language backends later without substituting fake or heuristic engines.
 */

import {
  ITransliterationAdapter,
  TransliterationResultDetails,
} from '../types/transliteration';
import { GurmukhiTransliterator } from '../core/transliteration/engine';
import { defaultTransliterator } from '../core/transliteration/defaultEngine';

/**
 * Production Real Offline Transliteration Adapter
 * Uses the bundled 100k curated Gurmukhi lexicon with in-memory prefix trie,
 * phonetic mapping tables, vowel conjunct logic, and user personalization.
 */
export class RealTransliterationAdapter implements ITransliterationAdapter {
  readonly name = 'Akhar Native Offline Gurmukhi Engine (v9.1)';
  private engine: GurmukhiTransliterator;
  private ready: boolean = true;

  constructor(customEngine?: GurmukhiTransliterator) {
    this.engine = customEngine || defaultTransliterator;
  }

  isReady(): boolean {
    return this.ready;
  }

  async initialize(): Promise<void> {
    this.ready = true;
  }

  suggest(romanInput: string, maxCandidates: number = 5): string[] {
    if (!romanInput || !romanInput.trim()) return [];
    return this.engine.suggest(romanInput, maxCandidates);
  }

  suggestWithDetails(romanInput: string, maxCandidates: number = 5): TransliterationResultDetails {
    const raw = this.engine.suggestWithDetails(romanInput, maxCandidates);
    return {
      candidates: raw.candidates,
      details: raw.details.map((d, index) => ({
        word: d.word,
        lexiconFrequency: d.lexiconFrequency,
        userBoost: d.userBoost,
        personalBoost: d.personalBoost,
        totalScore: d.lexiconFrequency + (d.userBoost || 0) + (d.personalBoost || 0),
        rank: index + 1,
      })),
      inputWord: romanInput,
      normalizedInput: romanInput.trim().toLowerCase(),
    };
  }

  recordSelection(candidate: string, romanInput?: string): void {
    this.engine.recordSelection(candidate, romanInput);
  }

  /**
   * Directly access the underlying GurmukhiTransliterator instance.
   */
  getUnderlyingEngine(): GurmukhiTransliterator {
    return this.engine;
  }
}

/**
 * Documented Custom Transliteration Engine Adapter
 *
 * Use this class as a guide/template when connecting an alternative engine
 * (e.g., an external AI/ML server, cloud transliteration endpoint, or custom WASM worker).
 *
 * Requirements & Contract:
 * - Sub-50ms latency budget for smooth typing.
 * - Input is raw Roman text typed by the writer.
 * - Output candidates must be valid Gurmukhi Unicode characters (U+0A00 to U+0A7F).
 * - Avoid fake/mock transliterations. If an external service is offline or not configured,
 *   signal unready status so the UI gracefully falls back or informs the user.
 */
export class DocumentedCustomEngineAdapter implements ITransliterationAdapter {
  readonly name = 'Documented Custom Transliteration Adapter Blueprint';
  private endpointUrl?: string;
  private apiKey?: string;
  private isConnected: boolean = false;

  constructor(options?: { endpointUrl?: string; apiKey?: string }) {
    this.endpointUrl = options?.endpointUrl;
    this.apiKey = options?.apiKey;
  }

  /**
   * Indicates whether the custom engine is online and ready to receive transliteration queries.
   */
  isReady(): boolean {
    return this.isConnected;
  }

  /**
   * Asynchronous handshake / dictionary download step.
   * Example: pinging a remote model server or initializing a Web Worker.
   */
  async initialize(): Promise<void> {
    if (!this.endpointUrl) {
      console.info(
        '[CustomTransliterationAdapter] No endpoint configured. Connect an engine by passing endpointUrl.'
      );
      this.isConnected = false;
      return;
    }

    try {
      // Example handshake:
      // const res = await fetch(`${this.endpointUrl}/health`);
      // this.isConnected = res.ok;
      this.isConnected = true;
    } catch (err) {
      console.warn('[CustomTransliterationAdapter] Failed to initialize connection:', err);
      this.isConnected = false;
    }
  }

  /**
   * Suggests Gurmukhi candidates for Roman input.
   * In this reference adapter, when disconnected, returns an empty array rather than fake data.
   */
  suggest(romanInput: string, _maxCandidates: number = 5): string[] {
    if (!this.isConnected || !romanInput) {
      return [];
    }

    // TODO: Wire your custom transliteration service here:
    // return myCustomService.transliterate(romanInput, maxCandidates);
    return [];
  }

  /**
   * Detailed breakdown for diagnostics and score inspection.
   */
  suggestWithDetails(romanInput: string, maxCandidates: number = 5): TransliterationResultDetails {
    const candidates = this.suggest(romanInput, maxCandidates);
    return {
      candidates,
      details: candidates.map((c, i) => ({
        word: c,
        lexiconFrequency: 0,
        userBoost: 0,
        rank: i + 1,
      })),
      inputWord: romanInput,
      normalizedInput: romanInput.toLowerCase(),
    };
  }

  /**
   * Feedback loop: records which candidate the user selected to improve future rank.
   */
  recordSelection(candidate: string, romanInput?: string): void {
    if (!this.isConnected) return;
    // TODO: Post selection telemetry to your custom backend
    // fetch(`${this.endpointUrl}/feedback`, { method: 'POST', body: JSON.stringify({ candidate, romanInput }) });
  }
}
