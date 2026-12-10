import React from 'react';
import { AppSettings } from '../../types/settings';
import { PaperSize, ProjectLanguage } from '../../types/screenplay';
import { ThemeMode } from '../utils/theme';

interface GeneralSectionProps {
  settings: AppSettings;
  lastSavedAt?: number;
  highlightedRowId?: string | null;
  onUpdateGeneral: <K extends keyof AppSettings['general']>(
    key: K,
    value: AppSettings['general'][K]
  ) => void;
  onSaveNow?: () => void;
}

function formatSavedTime(timestamp?: number): string {
  if (!timestamp) return 'just now';
  if (Date.now() - timestamp < 60000) return 'just now';
  return new Date(timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export const GeneralSection: React.FC<GeneralSectionProps> = ({
  settings,
  lastSavedAt,
  highlightedRowId,
  onUpdateGeneral,
  onSaveNow,
}) => {
  const { general } = settings;

  const themeOptions: {
    id: ThemeMode;
    label: string;
    desc: string;
    canvas: string;
    nav: string;
    page: string;
    ink: string;
  }[] = [
    {
      id: 'dark',
      label: 'Dark',
      desc: 'The standard dark theme.',
      canvas: 'var(--st-thumb-dark-canvas)',
      nav: 'var(--st-thumb-dark-chrome)',
      page: 'var(--st-thumb-dark-page)',
      ink: 'var(--st-thumb-dark-ink)',
    },
    {
      id: 'darker',
      label: 'Darker',
      desc: 'Dark, with deeper blacks. Easier in a dim room.',
      canvas: 'var(--st-thumb-darker-canvas)',
      nav: 'var(--st-thumb-darker-chrome)',
      page: 'var(--st-thumb-darker-page)',
      ink: 'var(--st-thumb-darker-ink)',
    },
    {
      id: 'light',
      label: 'Light',
      desc: 'A bright interface with a white writing page.',
      canvas: 'var(--st-thumb-light-canvas)',
      nav: 'var(--st-thumb-light-chrome)',
      page: 'var(--st-thumb-light-page)',
      ink: 'var(--st-thumb-light-ink)',
    },
  ];

  return (
    <div>
      {/* Appearance */}
      <section className="st-section" aria-labelledby="st-gen-appearance">
        <h3 id="st-gen-appearance" className="st-section__label">
          Appearance
        </h3>

        <div
          id="setting-general-theme"
          className={`st-theme-grid ${highlightedRowId === 'setting-general-theme' ? 'st-row--flash' : ''}`}
          role="radiogroup"
          aria-label="Theme"
        >
          {themeOptions.map((opt) => {
            const disabled = general.matchSystem && opt.id === 'light';
            const checked = general.theme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={checked}
                disabled={disabled}
                className="st-theme-tile"
                onClick={() => onUpdateGeneral('theme', opt.id)}
              >
                <div className="st-theme-thumb" style={{ background: opt.canvas }} aria-hidden="true">
                  <div className="st-theme-thumb__nav" style={{ background: opt.nav }} />
                  <div className="st-theme-thumb__canvas">
                    <div className="st-theme-thumb__page" style={{ background: opt.page }}>
                      <div className="st-theme-thumb__line" style={{ background: opt.ink, width: '68%' }} />
                      <div className="st-theme-thumb__line" style={{ background: opt.ink, width: '90%' }} />
                      <div className="st-theme-thumb__line" style={{ background: opt.ink, width: '55%' }} />
                      <div className="st-theme-thumb__line" style={{ background: opt.ink, width: '80%' }} />
                    </div>
                  </div>
                </div>
                <div className="st-row__title">{opt.label}</div>
                <div className="st-row__desc">
                  {disabled ? 'Used automatically when your system is in light mode.' : opt.desc}
                </div>
              </button>
            );
          })}
        </div>

        <div
          id="setting-general-match-system"
          className={`st-row ${highlightedRowId === 'setting-general-match-system' ? 'st-row--flash' : ''}`}
        >
          <div>
            <label htmlFor="st-match-system" className="st-row__title">
              Match system appearance
            </label>
            <div className="st-row__desc" id="st-match-system-desc">
              Switch between light and dark automatically with your operating system.
            </div>
          </div>
          <input
            id="st-match-system"
            type="checkbox"
            role="switch"
            className="ds-switch"
            aria-describedby="st-match-system-desc"
            checked={general.matchSystem}
            onChange={(e) => onUpdateGeneral('matchSystem', e.target.checked)}
          />
        </div>
      </section>

      {/* Paper Format */}
      <section className="st-section" aria-labelledby="st-gen-paper">
        <h3 id="st-gen-paper" className="st-section__label">
          Paper format
        </h3>
        <div className="st-row__desc mb-3">
          A4 is the default. Changing size re-flows pagination, so page numbers may shift.
        </div>
        <div
          id="setting-general-paper"
          className={`ds-choices ${highlightedRowId === 'setting-general-paper' ? 'st-row--flash' : ''}`}
          role="radiogroup"
          aria-label="Paper format"
        >
          {(
            [
              { id: 'a4' as PaperSize, name: 'A4', meta: '210 × 297 mm' },
              { id: 'letter' as PaperSize, name: 'US Letter', meta: '8.5 × 11 in' },
            ] as const
          ).map((paper) => (
            <button
              key={paper.id}
              type="button"
              role="radio"
              aria-checked={general.paperSize === paper.id}
              className="ds-choice"
              onClick={() => onUpdateGeneral('paperSize', paper.id)}
            >
              <span className="ds-choice__name">{paper.name}</span>
              <span className="ds-choice__meta">{paper.meta}</span>
            </button>
          ))}
        </div>
      </section>

      {/* Default Language */}
      <section className="st-section" aria-labelledby="st-gen-language">
        <h3 id="st-gen-language" className="st-section__label">
          Default language
        </h3>
        <div
          id="setting-general-language"
          className={`st-row ${highlightedRowId === 'setting-general-language' ? 'st-row--flash' : ''}`}
        >
          <div>
            <div className="st-row__title">Default language</div>
            <div className="st-row__desc">
              Applied when creating new projects. Existing projects keep their own language.
            </div>
          </div>
          <div className="ds-seg shrink-0" role="radiogroup" aria-label="Default language" style={{ width: '260px' }}>
            {(
              [
                { value: 'pa-Guru' as ProjectLanguage, label: 'ਪੰਜਾਬੀ', cls: 'gurmukhi' },
                { value: 'hi-Deva' as ProjectLanguage, label: 'हिन्दी', cls: 'devanagari' },
                { value: 'en' as ProjectLanguage, label: 'English', cls: '' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                role="radio"
                aria-checked={general.defaultLanguage === opt.value}
                className={`ds-seg__item ${opt.cls}`}
                onClick={() => onUpdateGeneral('defaultLanguage', opt.value)}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {/* Editor */}
      <section className="st-section" aria-labelledby="st-gen-editor">
        <h3 id="st-gen-editor" className="st-section__label">
          Editor
        </h3>
        <div
          id="setting-general-wordcount"
          className={`st-row ${highlightedRowId === 'setting-general-wordcount' ? 'st-row--flash' : ''}`}
        >
          <div>
            <label htmlFor="st-word-count" className="st-row__title">
              Show word count
            </label>
            <div className="st-row__desc" id="st-word-count-desc">
              In the bottom-right status bar.
            </div>
          </div>
          <input
            id="st-word-count"
            type="checkbox"
            role="switch"
            className="ds-switch"
            aria-describedby="st-word-count-desc"
            checked={general.showWordCount}
            onChange={(e) => onUpdateGeneral('showWordCount', e.target.checked)}
          />
        </div>
      </section>

      {/* Interface */}
      <section className="st-section" aria-labelledby="st-gen-interface">
        <h3 id="st-gen-interface" className="st-section__label">
          Interface
        </h3>
        <div
          id="setting-general-hints"
          className={`st-row ${highlightedRowId === 'setting-general-hints' ? 'st-row--flash' : ''}`}
        >
          <div>
            <label htmlFor="st-hide-hints" className="st-row__title">
              Hide persistent interface hints
            </label>
            <div className="st-row__desc" id="st-hide-hints-desc">
              Hide instructional labels and shortcut hints that are always visible in the editor. Hover tooltips and interactive controls remain available.
            </div>
          </div>
          <input
            id="st-hide-hints"
            type="checkbox"
            role="switch"
            className="ds-switch"
            aria-describedby="st-hide-hints-desc"
            checked={general.hidePersistentHints}
            onChange={(e) => onUpdateGeneral('hidePersistentHints', e.target.checked)}
          />
        </div>
      </section>

      {/* Saving */}
      <section className="st-section" aria-labelledby="st-gen-saving">
        <h3 id="st-gen-saving" className="st-section__label">
          Saving
        </h3>
        <div
          id="setting-general-autosave"
          className={`st-row ${highlightedRowId === 'setting-general-autosave' ? 'st-row--flash' : ''}`}
        >
          <div>
            <label htmlFor="st-autosave" className="st-row__title">
              Autosave
            </label>
            <div className="st-row__desc" id="st-autosave-desc">
              Saves as you write, locally.
            </div>
          </div>
          <input
            id="st-autosave"
            type="checkbox"
            role="switch"
            className="ds-switch"
            aria-describedby="st-autosave-desc"
            checked={general.autosaveEnabled}
            onChange={(e) => onUpdateGeneral('autosaveEnabled', e.target.checked)}
          />
        </div>
        <div className="mt-2 text-xs">
          {general.autosaveEnabled ? (
            <span style={{ color: 'var(--text-secondary)' }}>
              <span style={{ color: '#34d399', fontWeight: 500 }}>Saved</span> {formatSavedTime(lastSavedAt)} · stored locally
            </span>
          ) : (
            <span style={{ color: 'var(--text-danger)' }}>
              Autosave is off ·{' '}
              {onSaveNow && (
                <button type="button" className="au-link" onClick={onSaveNow}>
                  Save now
                </button>
              )}
            </span>
          )}
        </div>
      </section>
    </div>
  );
};
