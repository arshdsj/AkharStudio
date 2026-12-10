/**
 * customDictionary.ts - Local-First Offline Custom Dictionary (Punjabi & Hindi)
 * Manages language-scoped Roman trigger/alias -> target script mappings,
 * TSV import/export, local persistence, and conflict prevention.
 */

export type CustomDictionaryLanguage = 'pa-Guru' | 'hi-Deva';

export function normalizeCustomDictLanguage(raw: unknown): CustomDictionaryLanguage {
  if (raw === 'hi-Deva' || raw === 'hi') {
    return 'hi-Deva';
  }
  return 'pa-Guru';
}

export interface CustomDictionaryEntry {
  id: string;
  gurmukhi: string; // Target script word (Gurmukhi for pa-Guru, Devanagari for hi-Deva)
  aliases: string[]; // lowercased Roman triggers
  language?: CustomDictionaryLanguage; // Defaults to 'pa-Guru' for backwards compatibility
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface TSVImportResult {
  added: number;
  updated: number;
  errors: string[];
  totalRows: number;
}

export class CustomDictionary {
  public static STORAGE_KEY = 'punjabi_custom_dict';
  public static MIGRATION_FLAG_KEY = 'punjabi_custom_dict_migrated';
  private entries: Map<string, CustomDictionaryEntry> = new Map();
  // Reverse lookup: normalized Roman alias -> entry ID
  private aliasMap: Map<string, string> = new Map();
  private listeners: Set<(entries: CustomDictionaryEntry[]) => void> = new Set();

  constructor() {
    this.load();
  }

  /**
   * Subscribe to custom dictionary changes. Returns an unsubscribe function.
   */
  public subscribe(listener: (entries: CustomDictionaryEntry[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notify(): void {
    const all = this.getAllEntries();
    for (const listener of this.listeners) {
      try {
        listener(all);
      } catch (e) {
        console.warn('CustomDictionary listener error:', e);
      }
    }
  }

  /**
   * Normalize Roman trigger: trimmed, lowercased
   */
  public static normalizeRoman(alias: string): string {
    return alias.trim().toLowerCase();
  }

  /**
   * Normalize Gurmukhi text: trimmed, canonical NFC
   */
  public static normalizeGurmukhi(text: string): string {
    return text.trim().normalize('NFC');
  }

  /**
   * Validates and sanitizes a legacy custom dictionary entry.
   * Returns null if malformed or unusable.
   */
  public static sanitizeLegacyEntry(raw: any): CustomDictionaryEntry | null {
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.gurmukhi !== 'string') return null;
    const normGurmukhi = CustomDictionary.normalizeGurmukhi(raw.gurmukhi);
    if (!normGurmukhi) return null;

    let rawAliases: any[] = [];
    if (Array.isArray(raw.aliases)) {
      rawAliases = raw.aliases;
    } else if (typeof raw.aliases === 'string') {
      rawAliases = raw.aliases.split(/[,;|]/);
    }
    const normAliases = Array.from(
      new Set(
        rawAliases
          .filter((a) => typeof a === 'string')
          .map((a) => CustomDictionary.normalizeRoman(a))
          .filter((a) => a.length > 0)
      )
    );
    if (normAliases.length === 0) return null;

    const now = Date.now();
    const id =
      typeof raw.id === 'string' && raw.id.trim()
        ? raw.id.trim()
        : `custom_${now}_${Math.random().toString(36).slice(2, 8)}`;

    return {
      id,
      gurmukhi: normGurmukhi,
      aliases: normAliases,
      language: normalizeCustomDictLanguage(raw.language),
      notes: typeof raw.notes === 'string' && raw.notes.trim() ? raw.notes.trim() : undefined,
      createdAt: typeof raw.createdAt === 'number' && !isNaN(raw.createdAt) ? raw.createdAt : now,
      updatedAt: typeof raw.updatedAt === 'number' && !isNaN(raw.updatedAt) ? raw.updatedAt : now,
    };
  }

  /**
   * Synchronize with SQLite database and perform idempotent migration from localStorage.
   */
  public async syncWithDatabase(): Promise<void> {
    const electronAPI = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
    if (!electronAPI || !electronAPI.getCustomDictionaryEntries) {
      return;
    }

    try {
      // 1. Fetch current authoritative entries from SQLite
      let dbEntries: CustomDictionaryEntry[] = await electronAPI.getCustomDictionaryEntries();

      // 2. Check if migration from localStorage is needed
      let legacyRaw: string | null = null;
      if (typeof localStorage !== 'undefined') {
        try {
          legacyRaw = localStorage.getItem(CustomDictionary.STORAGE_KEY);
        } catch {
          // ignore
        }
      }

      const migrationDone =
        typeof localStorage !== 'undefined' &&
        localStorage.getItem(CustomDictionary.MIGRATION_FLAG_KEY) === 'true';

      if (legacyRaw && !migrationDone) {
        try {
          const parsed = JSON.parse(legacyRaw);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const validLegacyEntries: CustomDictionaryEntry[] = [];
            for (const item of parsed) {
              const sanitized = CustomDictionary.sanitizeLegacyEntry(item);
              if (sanitized) {
                validLegacyEntries.push(sanitized);
              }
            }

            if (validLegacyEntries.length > 0 && electronAPI.saveCustomDictionaryBatch) {
              // Save to SQLite in batch (INSERT OR REPLACE prevents duplicates)
              await electronAPI.saveCustomDictionaryBatch(validLegacyEntries);

              // Re-fetch to verify database persistence before marking complete
              const verifiedEntries: CustomDictionaryEntry[] =
                await electronAPI.getCustomDictionaryEntries();
              if (verifiedEntries.length >= validLegacyEntries.length) {
                // Successfully verified in SQLite!
                localStorage.setItem(CustomDictionary.MIGRATION_FLAG_KEY, 'true');
                dbEntries = verifiedEntries;
              }
            } else {
              localStorage.setItem(CustomDictionary.MIGRATION_FLAG_KEY, 'true');
            }
          } else {
            localStorage.setItem(CustomDictionary.MIGRATION_FLAG_KEY, 'true');
          }
        } catch (err) {
          console.warn('Failed to parse legacy custom dictionary for migration:', err);
        }
      }

      // 3. Update in-memory state with SQLite authoritative entries
      if (dbEntries && Array.isArray(dbEntries)) {
        this.entries.clear();
        this.aliasMap.clear();
        for (const entry of dbEntries) {
          this.setInternal(entry);
        }
        this.save();
        this.notify();
      }
    } catch (err) {
      console.error('Failed to sync CustomDictionary with SQLite:', err);
    }
  }

  /**
   * Load entries from localStorage
   */
  public load(): void {
    this.entries.clear();
    this.aliasMap.clear();

    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(CustomDictionary.STORAGE_KEY);
        if (raw) {
          const list: CustomDictionaryEntry[] = JSON.parse(raw);
          for (const item of list) {
            this.setInternal(item);
          }
        }
      } catch (err) {
        console.warn('Failed to load custom dictionary from localStorage:', err);
      }
    }
    this.notify();
  }

  /**
   * Save entries to localStorage cache
   */
  public save(): void {
    if (typeof localStorage !== 'undefined') {
      try {
        const list = Array.from(this.entries.values());
        localStorage.setItem(CustomDictionary.STORAGE_KEY, JSON.stringify(list));
      } catch (err) {
        console.warn('Failed to save custom dictionary to localStorage:', err);
      }
    }
  }

  private aliasKey(language: CustomDictionaryLanguage, alias: string): string {
    return `${language}:${CustomDictionary.normalizeRoman(alias)}`;
  }

  private setInternal(entry: CustomDictionaryEntry): void {
    const normGurmukhi = CustomDictionary.normalizeGurmukhi(entry.gurmukhi);
    const normLanguage = normalizeCustomDictLanguage(entry.language);
    const normAliases = Array.from(
      new Set(
        entry.aliases
          .map((a) => CustomDictionary.normalizeRoman(a))
          .filter((a) => a.length > 0)
      )
    );

    const cleanEntry: CustomDictionaryEntry = {
      ...entry,
      gurmukhi: normGurmukhi,
      language: normLanguage,
      aliases: normAliases,
    };

    this.entries.set(cleanEntry.id, cleanEntry);
    for (const alias of normAliases) {
      this.aliasMap.set(this.aliasKey(normLanguage, alias), cleanEntry.id);
    }
  }

  /**
   * Find if an alias already exists in the dictionary for the given language
   */
  public findConflict(
    alias: string,
    excludeEntryId?: string,
    language: CustomDictionaryLanguage = 'pa-Guru'
  ): CustomDictionaryEntry | null {
    const normLanguage = normalizeCustomDictLanguage(language);
    const existingId = this.aliasMap.get(this.aliasKey(normLanguage, alias));
    if (!existingId || existingId === excludeEntryId) return null;
    return this.entries.get(existingId) || null;
  }

  /**
   * Add a new entry scoped to the specified language ('pa-Guru' | 'hi-Deva').
   * If allowOverwrite is false, throws an error if any alias already exists in that language.
   */
  public addEntry(
    gurmukhi: string,
    aliases: string[],
    notes?: string,
    allowOverwrite: boolean = false,
    language: CustomDictionaryLanguage = 'pa-Guru'
  ): CustomDictionaryEntry {
    const normLanguage = normalizeCustomDictLanguage(language);
    const normGurmukhi = CustomDictionary.normalizeGurmukhi(gurmukhi);
    if (!normGurmukhi) {
      throw new Error('Target word cannot be empty');
    }

    const normAliases = Array.from(
      new Set(
        aliases
          .map((a) => CustomDictionary.normalizeRoman(a))
          .filter((a) => a.length > 0)
      )
    );

    if (normAliases.length === 0) {
      throw new Error('At least one Roman trigger/alias is required');
    }

    // Check for alias conflicts within the same language only
    for (const alias of normAliases) {
      const conflict = this.findConflict(alias, undefined, normLanguage);
      if (conflict) {
        if (!allowOverwrite) {
          throw new Error(
            `Trigger "${alias}" is already assigned to "${conflict.gurmukhi}". Explicitly confirm to overwrite.`
          );
        } else {
          // Remove conflicting alias from other entry
          conflict.aliases = conflict.aliases.filter((a) => a !== alias);
          if (conflict.aliases.length === 0) {
            this.entries.delete(conflict.id);
          } else {
            conflict.updatedAt = Date.now();
          }
        }
      }
    }

    const now = Date.now();
    const entry: CustomDictionaryEntry = {
      id: `custom_${now}_${Math.random().toString(36).slice(2, 8)}`,
      gurmukhi: normGurmukhi,
      aliases: normAliases,
      language: normLanguage,
      notes: notes?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    };

    this.setInternal(entry);
    this.save();
    this.persistEntryToDatabase(entry);
    this.notify();
    return entry;
  }

  /**
   * Update an existing entry, preserving its language.
   */
  public updateEntry(
    id: string,
    gurmukhi: string,
    aliases: string[],
    notes?: string,
    allowOverwrite: boolean = false
  ): CustomDictionaryEntry {
    const existing = this.entries.get(id);
    if (!existing) {
      throw new Error(`Entry with id "${id}" not found`);
    }

    const entryLanguage = normalizeCustomDictLanguage(existing.language);
    const normGurmukhi = CustomDictionary.normalizeGurmukhi(gurmukhi);
    if (!normGurmukhi) {
      throw new Error('Target word cannot be empty');
    }

    const normAliases = Array.from(
      new Set(
        aliases
          .map((a) => CustomDictionary.normalizeRoman(a))
          .filter((a) => a.length > 0)
      )
    );

    if (normAliases.length === 0) {
      throw new Error('At least one Roman trigger/alias is required');
    }

    // Check conflicts within the entry's language only
    for (const alias of normAliases) {
      const conflict = this.findConflict(alias, id, entryLanguage);
      if (conflict) {
        if (!allowOverwrite) {
          throw new Error(
            `Trigger "${alias}" is already assigned to "${conflict.gurmukhi}". Explicitly confirm to overwrite.`
          );
        } else {
          conflict.aliases = conflict.aliases.filter((a) => a !== alias);
          if (conflict.aliases.length === 0) {
            this.entries.delete(conflict.id);
            this.persistDeleteToDatabase(conflict.id);
          } else {
            conflict.updatedAt = Date.now();
            this.persistEntryToDatabase(conflict);
          }
        }
      }
    }

    // Clear old aliases from map for this entry's language
    for (const oldAlias of existing.aliases) {
      const key = this.aliasKey(entryLanguage, oldAlias);
      if (this.aliasMap.get(key) === id) {
        this.aliasMap.delete(key);
      }
    }

    existing.gurmukhi = normGurmukhi;
    existing.aliases = normAliases;
    existing.language = entryLanguage;
    existing.notes = notes?.trim() || undefined;
    existing.updatedAt = Date.now();

    this.setInternal(existing);
    this.save();
    this.persistEntryToDatabase(existing);
    this.notify();
    return existing;
  }

  /**
   * Delete an entry by ID
   */
  public deleteEntry(id: string): boolean {
    const entry = this.entries.get(id);
    if (!entry) return false;

    const entryLanguage = normalizeCustomDictLanguage(entry.language);
    for (const alias of entry.aliases) {
      const key = this.aliasKey(entryLanguage, alias);
      if (this.aliasMap.get(key) === id) {
        this.aliasMap.delete(key);
      }
    }
    this.entries.delete(id);
    this.save();
    this.persistDeleteToDatabase(id);
    this.notify();
    return true;
  }

  /**
   * Get an entry by ID
   */
  public getEntry(id: string): CustomDictionaryEntry | null {
    return this.entries.get(id) || null;
  }

  /**
   * Restore a previously deleted entry (e.g. for Undo)
   */
  public restoreEntry(entry: CustomDictionaryEntry): void {
    this.setInternal(entry);
    this.save();
    this.persistEntryToDatabase(entry);
    this.notify();
  }

  private persistEntryToDatabase(entry: CustomDictionaryEntry): void {
    const electronAPI = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
    if (electronAPI?.saveCustomDictionaryEntry) {
      electronAPI.saveCustomDictionaryEntry(entry).catch((err: any) => {
        console.error('Failed to persist custom dictionary entry to SQLite:', err);
      });
    }
  }

  private persistDeleteToDatabase(id: string): void {
    const electronAPI = typeof window !== 'undefined' ? (window as any).electronAPI : undefined;
    if (electronAPI?.deleteCustomDictionaryEntry) {
      electronAPI.deleteCustomDictionaryEntry(id).catch((err: any) => {
        console.error('Failed to delete custom dictionary entry from SQLite:', err);
      });
    }
  }

  /**
   * Get all entries, optionally filtered by language ('pa-Guru' | 'hi-Deva').
   */
  public getAllEntries(language?: CustomDictionaryLanguage): CustomDictionaryEntry[] {
    const all = Array.from(this.entries.values());
    const filtered = language
      ? all.filter((e) => normalizeCustomDictLanguage(e.language) === language)
      : all;
    const locale = language === 'hi-Deva' ? 'hi' : 'pa';
    return filtered.sort((a, b) => a.gurmukhi.localeCompare(b.gurmukhi, locale));
  }

  /**
   * Get exact match target candidate(s) for a Roman input scoped to a language.
   * Returns [] for English ('en') so neither script's dictionary leaks into English mode.
   */
  public getExactMatches(
    roman: string,
    language: CustomDictionaryLanguage | 'en' = 'pa-Guru'
  ): string[] {
    if (language === 'en') return [];
    const normLanguage = normalizeCustomDictLanguage(language);
    const entryId = this.aliasMap.get(this.aliasKey(normLanguage, roman));
    if (!entryId) return [];
    const entry = this.entries.get(entryId);
    return entry ? [entry.gurmukhi] : [];
  }

  /**
   * Export all entries to UTF-8 TSV format.
   * Format: roman_triggers\tgurmukhi\tnotes
   */
  public exportTSV(): string {
    const header = 'triggers\tgurmukhi\tnotes\n';
    const rows = Array.from(this.entries.values()).map((entry) => {
      const triggers = entry.aliases.join(', ');
      const gurmukhi = entry.gurmukhi;
      const notes = entry.notes ? entry.notes.replace(/[\t\n\r]/g, ' ') : '';
      return `${triggers}\t${gurmukhi}\t${notes}`;
    });
    return header + rows.join('\n');
  }

  /**
   * Import entries from a TSV string.
   * Validates line by line; logs malformed rows without losing valid ones.
   */
  public importTSV(tsvString: string, overwriteConflicts: boolean = true): TSVImportResult {
    const lines = tsvString.split(/\r?\n/);
    const result: TSVImportResult = {
      added: 0,
      updated: 0,
      errors: [],
      totalRows: 0,
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/[\r\n]/g, '');
      if (!line.trim() || line.trim().startsWith('#')) continue; // Skip empty lines and comments

      // Detect header
      if (i === 0 && line.toLowerCase().includes('triggers') && line.toLowerCase().includes('gurmukhi')) {
        continue;
      }

      result.totalRows++;
      const cols = line.split('\t');
      if (cols.length < 2) {
        result.errors.push(`Line ${i + 1}: Malformed row (must have at least 2 tab-separated columns): "${line}"`);
        continue;
      }

      const rawTriggers = cols[0].trim();
      const rawGurmukhi = cols[1].trim();
      const rawNotes = cols[2]?.trim() || '';

      const aliases = rawTriggers
        .split(/[,;|]/)
        .map((a) => a.trim())
        .filter((a) => a.length > 0);

      const normGurmukhi = CustomDictionary.normalizeGurmukhi(rawGurmukhi);

      if (!normGurmukhi) {
        result.errors.push(`Line ${i + 1}: Gurmukhi word is missing`);
        continue;
      }
      if (aliases.length === 0) {
        result.errors.push(`Line ${i + 1}: No valid Roman triggers found for "${normGurmukhi}"`);
        continue;
      }

      try {
        // Check if an entry with this Gurmukhi word already exists
        const existingEntry = Array.from(this.entries.values()).find(
          (e) => e.gurmukhi === normGurmukhi
        );

        if (existingEntry) {
          const mergedAliases = Array.from(new Set([...existingEntry.aliases, ...aliases]));
          this.updateEntry(
            existingEntry.id,
            existingEntry.gurmukhi,
            mergedAliases,
            rawNotes || existingEntry.notes,
            overwriteConflicts
          );
          result.updated++;
        } else {
          this.addEntry(normGurmukhi, aliases, rawNotes, overwriteConflicts);
          result.added++;
        }
      } catch (err) {
        result.errors.push(`Line ${i + 1}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    return result;
  }
}
