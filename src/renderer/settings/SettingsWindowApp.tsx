import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Search, X } from 'lucide-react';
import {
  AppSettings,
  SettingsCategory,
  SettingsHostContext,
  ShortcutOverrides,
  WriterDetails,
} from '../../types/settings';
import { BackupFrequency } from '../../types/backup';
import { DEFAULT_APP_SETTINGS, normalizeAppSettings } from '../../core/settings/settingsDefaults';
import { useModalTransition } from '../hooks/useModalTransition';
import { useCloudAuth } from '../context/CloudAuthContext';
import { AccountAvatar } from '../components/AccountAvatar';
import { AccountSection } from './AccountSection';
import { GeneralSection } from './GeneralSection';
import { WriterDetailsSection } from './WriterDetailsSection';
import { LibraryBackupsSection } from './LibraryBackupsSection';
import { BackupSection } from './BackupSection';
import { ShortcutsSection } from './ShortcutsSection';
import { DiagnosticsSection } from './DiagnosticsSection';
import { AboutSection } from './AboutSection';
import { AKHAR_SHORTCUT_REGISTRY } from '../../core/shortcuts/shortcutRegistry';

interface SearchIndexItem {
  id: string;
  label: string;
  category: SettingsCategory;
  categoryTitle: string;
  keywords: string;
}

const CATEGORY_TITLES: Record<SettingsCategory, string> = {
  account: 'Account',
  general: 'General',
  writer: 'Writer Details',
  library: 'Library & Backups',
  backup: 'Backup',
  shortcuts: 'Keyboard Shortcuts',
  diagnostics: 'Diagnostics',
  about: 'About',
};

const SEARCH_INDEX: SearchIndexItem[] = [
  { id: 'setting-account-avatar', label: 'Account avatar & style', category: 'account', categoryTitle: 'Account', keywords: 'avatar profile picture dicebear style randomise' },
  { id: 'setting-general-theme', label: 'Appearance & Theme (Dark, Darker, Light)', category: 'general', categoryTitle: 'General', keywords: 'theme dark darker light appearance' },
  { id: 'setting-general-match-system', label: 'Match system appearance', category: 'general', categoryTitle: 'General', keywords: 'system os light dark automatic' },
  { id: 'setting-general-paper', label: 'Paper format (A4, US Letter)', category: 'general', categoryTitle: 'General', keywords: 'paper format a4 letter page size' },
  { id: 'setting-general-language', label: 'Default language', category: 'general', categoryTitle: 'General', keywords: 'language punjabi gurmukhi hindi devanagari english' },
  { id: 'setting-general-wordcount', label: 'Show word count', category: 'general', categoryTitle: 'General', keywords: 'word count status bar editor' },
  { id: 'setting-general-hints', label: 'Hide persistent interface hints', category: 'general', categoryTitle: 'General', keywords: 'hide persistent interface hints labels suggestions tooltips' },
  { id: 'setting-general-autosave', label: 'Autosave', category: 'general', categoryTitle: 'General', keywords: 'autosave save local' },
  { id: 'setting-writer-autofill', label: 'Fill the title page automatically', category: 'writer', categoryTitle: 'Writer Details', keywords: 'writer title page autofill default' },
  { id: 'setting-writer-fullname', label: 'Full name', category: 'writer', categoryTitle: 'Writer Details', keywords: 'writer author full name gurmukhi hindi english' },
  { id: 'setting-library-open', label: 'Screenplay library', category: 'library', categoryTitle: 'Library & Backups', keywords: 'library projects screenplays open' },
  { id: 'setting-library-backup', label: 'Back up now', category: 'library', categoryTitle: 'Library & Backups', keywords: 'backup akharbackup database sqlite' },
  { id: 'setting-library-export', label: 'Export…', category: 'library', categoryTitle: 'Library & Backups', keywords: 'export pdf fountain text bundle' },
  { id: 'setting-library-restore', label: 'Restore from backup…', category: 'library', categoryTitle: 'Library & Backups', keywords: 'restore backup import' },
  { id: 'setting-backup-frequency', label: 'Automatic backup frequency', category: 'backup', categoryTitle: 'Backup', keywords: 'automatic backup schedule daily weekly hours disabled' },
  { id: 'setting-backup-status', label: 'Automatic backup status', category: 'backup', categoryTitle: 'Backup', keywords: 'backup status retained history last next' },
  { id: 'setting-backup-location', label: 'Backup destination & folder', category: 'backup', categoryTitle: 'Backup', keywords: 'backup folder location destination migrate' },
  { id: 'setting-backup-actions', label: 'Create backup now & restore', category: 'backup', categoryTitle: 'Backup', keywords: 'create backup now restore recovery passphrase encryption' },
  { id: 'setting-diagnostics', label: 'Diagnostic Console', category: 'diagnostics', categoryTitle: 'Diagnostics', keywords: 'diagnostics console telemetry transliteration record' },
  { id: 'setting-about', label: 'About Akhar Studio & Typing Guide', category: 'about', categoryTitle: 'About', keywords: 'about version credits help typing guide' },
  ...AKHAR_SHORTCUT_REGISTRY.flatMap((g) =>
    g.items.map((item) => ({
      id: `shortcut-${item.id}`,
      label: item.label,
      category: 'shortcuts' as SettingsCategory,
      categoryTitle: 'Keyboard Shortcuts',
      keywords: `shortcut key ${item.keys} ${g.group}`,
    }))
  ),
];

export interface SettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialCategory?: SettingsCategory;
  settings?: AppSettings;
  lastSavedAt?: number;
  onSettingsChange?: (next: AppSettings) => void;
  onSaveNow?: () => void;
  onOpenLibrary?: () => void;
  onOpenExport?: () => void;
  onRefreshLibrary?: () => void;
}

export const SettingsModal: React.FC<SettingsModalProps> = ({
  isOpen,
  onClose,
  initialCategory,
  settings: controlledSettings,
  lastSavedAt,
  onSettingsChange,
  onSaveNow,
  onOpenLibrary,
  onOpenExport,
  onRefreshLibrary,
}) => {
  const { mounted, scrimClassName } = useModalTransition(isOpen);
  const [internalSettings, setInternalSettings] = useState<AppSettings>(() => controlledSettings || DEFAULT_APP_SETTINGS);
  const settings = controlledSettings ?? internalSettings;
  const [activeCategory, setActiveCategory] = useState<SettingsCategory>(initialCategory || settings.lastVisitedCategory || 'general');
  const [hostContext, setHostContext] = useState<SettingsHostContext | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightedRowId, setHighlightedRowId] = useState<string | null>(null);
  const { authState, user, avatar } = useCloudAuth();

  const isMac = hostContext?.platform === 'mac' || (typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.userAgent));

  const refreshContext = useCallback(async () => {
    if (typeof window !== 'undefined' && window.electronAPI?.getSettingsHostContext) {
      try {
        const ctx = await window.electronAPI.getSettingsHostContext();
        setHostContext(ctx);
      } catch {
        // Ignore if unavailable
      }
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    if (initialCategory) {
      setActiveCategory(initialCategory);
    } else if (settings.lastVisitedCategory) {
      setActiveCategory(settings.lastVisitedCategory);
    }
    setSearchQuery('');
    void refreshContext();
  }, [isOpen, initialCategory, refreshContext]);

  useEffect(() => {
    if (controlledSettings) {
      setInternalSettings(controlledSettings);
    }
  }, [controlledSettings]);

  // Escape key handling: clear search first, otherwise close Settings popup
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (searchQuery) {
          e.preventDefault();
          setSearchQuery('');
        } else {
          e.preventDefault();
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, searchQuery, onClose]);

  const persistSettings = useCallback(
    async (next: AppSettings) => {
      setInternalSettings(next);
      onSettingsChange?.(next);
      if (typeof window !== 'undefined' && window.electronAPI?.saveAllSettings) {
        try {
          await window.electronAPI.saveAllSettings(next);
        } catch {
          // Ignore persistence errors in non-Electron tests
        }
      }
    },
    [onSettingsChange]
  );

  const handleSelectCategory = useCallback(
    (category: SettingsCategory) => {
      setActiveCategory(category);
      setSearchQuery('');
      const next = normalizeAppSettings({ ...settings, lastVisitedCategory: category });
      void persistSettings(next);
    },
    [settings, persistSettings]
  );

  const handleUpdateGeneral = useCallback(
    <K extends keyof AppSettings['general']>(key: K, value: AppSettings['general'][K]) => {
      const next: AppSettings = {
        ...settings,
        general: {
          ...settings.general,
          [key]: value,
        },
      };
      void persistSettings(next);
    },
    [settings, persistSettings]
  );

  const handleUpdateWriter = useCallback(
    (nextWriter: WriterDetails) => {
      const next: AppSettings = {
        ...settings,
        writer: nextWriter,
      };
      void persistSettings(next);
    },
    [settings, persistSettings]
  );

  const handleUpdateShortcuts = useCallback(
    (nextOverrides: ShortcutOverrides) => {
      const next: AppSettings = {
        ...settings,
        shortcuts: { overrides: nextOverrides },
      };
      void persistSettings(next);
    },
    [settings, persistSettings]
  );

  const handleUpdateBackupFrequency = useCallback(
    (frequency: BackupFrequency) => {
      const next: AppSettings = {
        ...settings,
        backup: { frequency },
      };
      void persistSettings(next);
    },
    [settings, persistSettings]
  );

  const searchResults = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return [];
    return SEARCH_INDEX.filter(
      (item) => item.label.toLowerCase().includes(q) || item.keywords.toLowerCase().includes(q)
    );
  }, [searchQuery]);

  const handleJumpToResult = (item: SearchIndexItem) => {
    setSearchQuery('');
    handleSelectCategory(item.category);
    setHighlightedRowId(item.id);
    setTimeout(() => {
      const el = document.getElementById(item.id);
      el?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }, 60);
    setTimeout(() => setHighlightedRowId(null), 1200);
  };

  if (!mounted) return null;

  const navItems: { id: SettingsCategory; label: string }[] = [
    { id: 'general', label: 'General' },
    { id: 'writer', label: 'Writer Details' },
    { id: 'library', label: 'Library & Backups' },
    { id: 'backup', label: 'Backup' },
    { id: 'shortcuts', label: 'Keyboard Shortcuts' },
    { id: 'diagnostics', label: 'Diagnostics' },
  ];

  const isSignedIn = authState === 'authenticated' && Boolean(user);

  return (
    <div
      className={scrimClassName}
      data-testid="settings-modal-scrim"
    >
      <div
        className="ds-dialog st-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-dialog-title"
        data-testid="settings-modal-dialog"
      >
        <div className="st-window">
          {/* Left Navigation Sidebar */}
          <aside className="st-nav" aria-label="Settings categories">
            <div className="st-search-wrap">
              <Search size={14} className="st-search-icon" aria-hidden="true" />
              <input
                type="text"
                className="st-search-input"
                placeholder="Search settings"
                aria-label="Search settings"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && searchQuery) {
                    e.stopPropagation();
                    setSearchQuery('');
                  }
                }}
              />
              {searchQuery && (
                <button
                  type="button"
                  className="st-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery('')}
                >
                  <X size={12} />
                </button>
              )}
            </div>

            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'account' && !searchQuery}
              className="st-account-tile"
              onClick={() => handleSelectCategory('account')}
            >
              <AccountAvatar
                descriptor={avatar}
                accountId={user?.id ?? null}
                size={32}
                shape="circle"
                decorative
              />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-medium truncate" style={{ color: 'var(--text-primary)' }}>
                  {isSignedIn ? user?.name || user?.email : 'Account'}
                </div>
                <div className="text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>
                  {isSignedIn ? user?.email : 'Not signed in'}
                </div>
              </div>
            </button>

            <div className="st-nav-sep" />

            <nav className="st-nav-list" role="tablist" aria-orientation="vertical">
              {navItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={activeCategory === item.id && !searchQuery}
                  className="st-nav-item"
                  onClick={() => handleSelectCategory(item.id)}
                >
                  {item.label}
                </button>
              ))}
            </nav>

            <div className="st-nav-spacer" />
            <div className="st-nav-sep" />

            <button
              type="button"
              role="tab"
              aria-selected={activeCategory === 'about' && !searchQuery}
              className="st-nav-item"
              onClick={() => handleSelectCategory('about')}
            >
              About
            </button>
          </aside>

          {/* Right Content Area */}
          <main className="st-main" role="tabpanel">
            <header className="st-header">
              <h2 id="settings-dialog-title" className="st-header__title">
                {searchQuery.trim() ? 'Search results' : CATEGORY_TITLES[activeCategory]}
              </h2>
              <button
                type="button"
                className="ds-icon-btn"
                aria-label="Close settings"
                title="Close (Esc)"
                onClick={onClose}
              >
                <X size={16} />
              </button>
            </header>

            <div className="st-content">
              {searchQuery.trim() ? (
                searchResults.length === 0 ? (
                  <div className="text-sm py-6" style={{ color: 'var(--text-secondary)' }}>
                    No settings match &ldquo;{searchQuery}&rdquo;.
                  </div>
                ) : (
                  <div>
                    {searchResults.map((res) => (
                      <button
                        key={res.id}
                        type="button"
                        className="st-row w-full text-left bg-transparent border-none cursor-pointer hover:opacity-90"
                        onClick={() => handleJumpToResult(res)}
                      >
                        <span className="st-row__title">{res.label}</span>
                        <span className="text-xs" style={{ color: 'var(--text-secondary)' }}>
                          {res.categoryTitle}
                        </span>
                      </button>
                    ))}
                  </div>
                )
              ) : activeCategory === 'account' ? (
                <AccountSection />
              ) : activeCategory === 'general' ? (
                <GeneralSection
                  settings={settings}
                  lastSavedAt={lastSavedAt}
                  highlightedRowId={highlightedRowId}
                  onUpdateGeneral={handleUpdateGeneral}
                  onSaveNow={onSaveNow}
                />
              ) : activeCategory === 'writer' ? (
                <WriterDetailsSection
                  settings={settings}
                  highlightedRowId={highlightedRowId}
                  onUpdateWriter={handleUpdateWriter}
                />
              ) : activeCategory === 'library' ? (
                <LibraryBackupsSection
                  hostContext={hostContext}
                  highlightedRowId={highlightedRowId}
                  onRefreshContext={refreshContext}
                  onOpenLibrary={() => {
                    onClose();
                    onOpenLibrary?.();
                  }}
                  onOpenExport={() => {
                    onClose();
                    onOpenExport?.();
                  }}
                  onRefreshLibrary={onRefreshLibrary}
                />
              ) : activeCategory === 'backup' ? (
                <BackupSection
                  settings={settings}
                  highlightedRowId={highlightedRowId}
                  onUpdateBackupFrequency={handleUpdateBackupFrequency}
                  onRefreshContext={refreshContext}
                  onRefreshLibrary={onRefreshLibrary}
                />
              ) : activeCategory === 'shortcuts' ? (
                <ShortcutsSection
                  overrides={settings.shortcuts.overrides}
                  isMac={isMac}
                  onUpdateOverrides={handleUpdateShortcuts}
                />
              ) : activeCategory === 'diagnostics' ? (
                <DiagnosticsSection />
              ) : (
                <AboutSection
                  hostContext={hostContext}
                  brandingLanguage={settings.general.defaultLanguage}
                />
              )}
            </div>
          </main>
        </div>
      </div>
    </div>
  );
};
