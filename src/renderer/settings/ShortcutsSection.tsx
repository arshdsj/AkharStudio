import React, { useState, useEffect, useRef } from 'react';
import { Lock, RotateCcw } from 'lucide-react';
import { ShortcutOverrides } from '../../types/settings';
import {
  AKHAR_SHORTCUT_REGISTRY,
  ShortcutDefinition,
  resolveShortcut,
  formatShortcutTokens,
  eventToCanonicalShortcut,
  validateShortcutCombo,
  findShortcutConflict,
} from '../../core/shortcuts/shortcutRegistry';

interface ShortcutsSectionProps {
  overrides: ShortcutOverrides;
  isMac: boolean;
  onUpdateOverrides: (next: ShortcutOverrides) => void;
}

export const ShortcutsSection: React.FC<ShortcutsSectionProps> = ({
  overrides,
  isMac,
  onUpdateOverrides,
}) => {
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [conflictState, setConflictState] = useState<{
    targetId: string;
    combo: string;
    conflicting: ShortcutDefinition;
  } | null>(null);
  const [confirmRestoreAll, setConfirmRestoreAll] = useState(false);
  const [importFeedback, setImportFeedback] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const hasEdits = Object.keys(overrides).length > 0;

  useEffect(() => {
    if (!editingId) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      if (e.key === 'Escape') {
        setEditingId(null);
        setErrorMsg(null);
        setConflictState(null);
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        const next = { ...overrides, [editingId]: null };
        onUpdateOverrides(next);
        setEditingId(null);
        setErrorMsg(null);
        setConflictState(null);
        return;
      }

      const combo = eventToCanonicalShortcut(e, isMac);
      if (!combo) return;

      const validationErr = validateShortcutCombo(combo);
      if (validationErr) {
        setErrorMsg(validationErr);
        return;
      }

      const conflict = findShortcutConflict(combo, editingId, overrides);
      if (conflict) {
        if (conflict.locked) {
          setErrorMsg(`${formatShortcutTokens(combo, isMac).join(' ')} is reserved for ${conflict.label} and can't be changed.`);
          return;
        }
        setErrorMsg(null);
        setConflictState({ targetId: editingId, combo, conflicting: conflict });
        return;
      }

      // Check if matches default; if so, remove override
      let defaultKeys = '';
      for (const g of AKHAR_SHORTCUT_REGISTRY) {
        const item = g.items.find((i) => i.id === editingId);
        if (item) {
          defaultKeys = item.keys;
          break;
        }
      }
      const next = { ...overrides };
      if (defaultKeys.toLowerCase() === combo.toLowerCase()) {
        delete next[editingId];
      } else {
        next[editingId] = combo;
      }
      onUpdateOverrides(next);
      setEditingId(null);
      setErrorMsg(null);
      setConflictState(null);
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [editingId, isMac, overrides, onUpdateOverrides]);

  const handleReassignConflict = () => {
    if (!conflictState) return;
    const next = { ...overrides };
    next[conflictState.conflicting.id] = null;
    next[conflictState.targetId] = conflictState.combo;
    onUpdateOverrides(next);
    setConflictState(null);
    setEditingId(null);
  };

  const handleResetRow = (id: string) => {
    const next = { ...overrides };
    delete next[id];
    onUpdateOverrides(next);
  };

  const handleExportShortcuts = () => {
    const payload = {
      app: 'akhar-studio',
      version: 1,
      overrides,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'akhar-studio-shortcuts.json';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || parsed.app !== 'akhar-studio' || typeof parsed.overrides !== 'object') {
        setImportFeedback('Invalid shortcut file format.');
        return;
      }
      const validIds = new Set(AKHAR_SHORTCUT_REGISTRY.flatMap((g) => g.items.map((i) => i.id)));
      const lockedIds = new Set(AKHAR_SHORTCUT_REGISTRY.flatMap((g) => g.items.filter((i) => i.locked).map((i) => i.id)));
      const next: ShortcutOverrides = { ...overrides };
      let applied = 0;
      for (const [id, val] of Object.entries(parsed.overrides)) {
        if (!validIds.has(id) || lockedIds.has(id)) continue;
        if (val === null || (typeof val === 'string' && !validateShortcutCombo(val))) {
          next[id] = val as string | null;
          applied++;
        }
      }
      onUpdateOverrides(next);
      setImportFeedback(`Imported ${applied} shortcut override(s).`);
      setTimeout(() => setImportFeedback(null), 2500);
    } catch {
      setImportFeedback('Could not parse shortcuts JSON file.');
    }
  };

  const normQuery = query.trim().toLowerCase();
  const filteredGroups = AKHAR_SHORTCUT_REGISTRY.map((group) => ({
    ...group,
    items: group.items.filter((item) => {
      if (!normQuery) return true;
      const resolved = resolveShortcut(item.id, overrides);
      const chips = formatShortcutTokens(resolved, isMac).join(' ').toLowerCase();
      return (
        item.label.toLowerCase().includes(normQuery) ||
        resolved.toLowerCase().includes(normQuery) ||
        chips.includes(normQuery)
      );
    }),
  })).filter((g) => g.items.length > 0);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <input
          type="search"
          className="st-input flex-1 min-w-[200px]"
          placeholder="Search shortcuts"
          aria-label="Search shortcuts"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept=".json,application/json"
          className="hidden"
          onChange={handleImportFile}
        />
        <button type="button" className="ds-btn" onClick={() => fileInputRef.current?.click()}>
          Import…
        </button>
        <button type="button" className="ds-btn" onClick={handleExportShortcuts}>
          Export…
        </button>
        <button
          type="button"
          className="ds-btn"
          disabled={!hasEdits}
          onClick={() => setConfirmRestoreAll(true)}
        >
          Restore defaults
        </button>
      </div>

      {importFeedback && (
        <div className="mb-3 text-xs" style={{ color: 'var(--text-secondary)' }}>
          {importFeedback}
        </div>
      )}

      {confirmRestoreAll && (
        <div
          role="alert"
          className="mb-4 p-3 rounded flex items-center justify-between gap-3"
          style={{ background: 'var(--surface-panel)', border: '1px solid var(--line-edge)' }}
        >
          <span className="text-xs" style={{ color: 'var(--text-primary)' }}>
            Reset all customized keyboard shortcuts back to their defaults?
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className="ds-btn" onClick={() => setConfirmRestoreAll(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="ds-btn ds-btn--primary"
              onClick={() => {
                onUpdateOverrides({});
                setConfirmRestoreAll(false);
              }}
            >
              Restore defaults
            </button>
          </div>
        </div>
      )}

      <p className="st-row__desc mb-4">
        Click a shortcut to change it. {hasEdits ? 'Customized shortcuts can be reset individually or all at once.' : 'All shortcuts are at their defaults.'} Shortcuts marked with a lock are fixed by the system.
      </p>

      {errorMsg && (
        <div role="alert" className="mb-3 text-xs" style={{ color: 'var(--text-danger)' }}>
          {errorMsg}
        </div>
      )}

      {conflictState && (
        <div
          role="alert"
          className="mb-4 p-3 rounded flex items-center justify-between gap-3"
          style={{ background: 'var(--surface-panel)', border: '1px solid var(--line-edge)' }}
        >
          <span className="text-xs" style={{ color: 'var(--text-primary)' }}>
            {formatShortcutTokens(conflictState.combo, isMac).join(' ')} is already assigned to <strong>{conflictState.conflicting.label}</strong>.
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button type="button" className="ds-btn" onClick={() => setConflictState(null)}>
              Cancel
            </button>
            <button type="button" className="ds-btn ds-btn--primary" onClick={handleReassignConflict}>
              Reassign
            </button>
          </div>
        </div>
      )}

      {filteredGroups.length === 0 ? (
        <div className="py-8 text-sm" style={{ color: 'var(--text-secondary)' }}>
          No shortcuts match &ldquo;{query}&rdquo;.
        </div>
      ) : (
        filteredGroups.map((group) => (
          <section key={group.group} className="st-section" aria-label={group.group}>
            <h3 className="st-section__label">{group.group}</h3>
            <div>
              {group.items.map((item) => {
                const isEditing = editingId === item.id;
                const isEdited = Object.prototype.hasOwnProperty.call(overrides, item.id);
                const resolved = resolveShortcut(item.id, overrides);
                const tokens = formatShortcutTokens(resolved, isMac);

                return (
                  <div
                    key={item.id}
                    className="st-row"
                    style={{ cursor: item.locked ? 'default' : 'pointer' }}
                    onClick={() => {
                      if (item.locked) return;
                      setErrorMsg(null);
                      setConflictState(null);
                      setEditingId(item.id);
                    }}
                  >
                    <div className="flex items-center gap-2">
                      <span className="st-row__title">{item.label}</span>
                      {isEdited && (
                        <span
                          className="text-[10px] px-1.5 py-0.5 rounded"
                          style={{ background: 'var(--surface-control)', color: 'var(--text-accent)' }}
                        >
                          Edited
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-2">
                      {isEdited && (
                        <button
                          type="button"
                          className="ds-icon-btn"
                          title="Reset to default"
                          aria-label={`Reset ${item.label} shortcut`}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleResetRow(item.id);
                          }}
                        >
                          <RotateCcw size={13} />
                        </button>
                      )}
                      {item.locked && (
                        <Lock size={13} aria-label="Locked system shortcut" style={{ color: 'var(--text-disabled)' }} />
                      )}
                      {isEditing ? (
                        <span className="text-xs px-2 py-1 rounded" style={{ background: 'var(--surface-control)', color: 'var(--text-accent)' }}>
                          Press new shortcut…
                        </span>
                      ) : tokens.length > 0 ? (
                        <span className="st-kbd-group">
                          {tokens.map((tok, i) => (
                            <kbd key={i} className="st-kbd">
                              {tok}
                            </kbd>
                          ))}
                        </span>
                      ) : (
                        <span className="text-xs" style={{ color: 'var(--text-disabled)' }}>
                          Not set
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        ))
      )}
    </div>
  );
};
