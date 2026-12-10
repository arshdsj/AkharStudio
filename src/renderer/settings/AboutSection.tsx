import React, { useState, useRef } from 'react';
import { Copy, Check } from 'lucide-react';
import iconPng from '../../../assets/icon.png';
import { APP_VERSION, APP_AUTHOR, APP_FULL_NAME } from '../../core/version';
import { SettingsHostContext } from '../../types/settings';
import { ProjectLanguage } from '../../types/screenplay';

interface AboutSectionProps {
  hostContext: SettingsHostContext | null;
  brandingLanguage?: ProjectLanguage;
}

type AboutGuideTab = 'typing' | 'flow' | 'marks';

const GUIDE_TABS: { id: AboutGuideTab; label: string }[] = [
  { id: 'typing', label: 'Typing' },
  { id: 'flow', label: 'Screenplay flow' },
  { id: 'marks', label: 'Mark tokens' },
];

const TYPING_EXAMPLES_PA: [string, string][] = [
  ['kitthe', 'ਕਿੱਥੇ'],
  ['putt', 'ਪੁੱਤ'],
  ['punjab', 'ਪੰਜਾਬ'],
  ['munda', 'ਮੁੰਡਾ'],
  ['kudi', 'ਕੁੜੀ'],
  ['zindagi', 'ਜ਼ਿੰਦਗੀ'],
];

const TYPING_EXAMPLES_HI: [string, string][] = [
  ['namaste', 'नमस्ते'],
  ['kahani', 'कहानी'],
  ['patkatha', 'पटकथा'],
  ['duniya', 'दुनिया'],
  ['pyaar', 'प्यार'],
  ['zindagi', 'ज़िंदगी'],
];

const FLOW_RULES: { when: string; key: string; then: string }[] = [
  { when: 'At the end of a Character line', key: 'Enter', then: 'Dialogue' },
  { when: 'At the end of a Dialogue line', key: 'Enter', then: 'Action' },
  { when: 'On an empty Action line', key: 'Tab', then: 'Opens the element picker' },
];

const MARK_TOKENS: { name: string; glyph: string; tokens: string[] }[] = [
  { name: 'Addak', glyph: 'ਕੱ', tokens: ['{ADDAK}', '{A}'] },
  { name: 'Tippi', glyph: 'ਕੰ', tokens: ['{TIPPI}', '{TP}'] },
  { name: 'Bindi', glyph: 'ਕਂ', tokens: ['{BINDI}', '{BD}'] },
  { name: 'Danda', glyph: '।', tokens: ['{DANDA}', '{DA}'] },
];

export const AboutSection: React.FC<AboutSectionProps> = ({
  hostContext,
  brandingLanguage = 'pa-Guru',
}) => {
  const [copied, setCopied] = useState(false);
  const [activeTab, setActiveTab] = useState<AboutGuideTab>('typing');
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const platformLabel =
    hostContext?.platform === 'mac'
      ? 'macOS'
      : hostContext?.platform === 'win'
      ? 'Windows'
      : 'Linux';

  const revealLabel =
    hostContext?.platform === 'win'
      ? 'Show in Explorer'
      : hostContext?.platform === 'linux'
      ? 'Show in Files'
      : 'Show in Finder';

  const handleCopyDetails = async () => {
    const details = `${APP_FULL_NAME} v${APP_VERSION} · ${platformLabel} · Data: ${hostContext?.dataPath || 'Local'}`;
    try {
      await navigator.clipboard.writeText(details);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // Clipboard may be unavailable in test environments
    }
  };

  const handleRevealDataFolder = () => {
    void window.electronAPI?.revealDataFolder?.();
  };

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight') nextIdx = (idx + 1) % GUIDE_TABS.length;
    else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + GUIDE_TABS.length) % GUIDE_TABS.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = GUIDE_TABS.length - 1;

    if (nextIdx !== null) {
      e.preventDefault();
      setActiveTab(GUIDE_TABS[nextIdx].id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <div className="st-about" data-brand-language={brandingLanguage}>
      {/* A. Hero */}
      <section className="st-hero">
        <img
          className="st-hero__icon"
          src={iconPng}
          alt=""
          width={88}
          height={88}
        />
        <div className="st-hero__txt">
          <div className="st-wm" aria-label={APP_FULL_NAME}>
            {brandingLanguage === 'hi-Deva' ? (
              <span className="st-wm__pa" lang="hi">अक्षर</span>
            ) : (
              <span className="st-wm__pa gurmukhi" lang="pa">ਅੱਖਰ</span>
            )}
            <span className="st-wm__en">Studio</span>
            <span className="st-ver">v{APP_VERSION}</span>
          </div>
          <span className="st-hero__tag">Punjabi &amp; Hindi Screenplay Studio</span>
          <p className="st-hero__desc">
            Desktop-first, local-first screenplay writing in Gurmukhi, Devanagari, and English.
          </p>
        </div>
      </section>

      {/* B. Version & Environment */}
      <section className="ds-section" aria-labelledby="st-about-details">
        <div className="st-sechead">
          <h3 id="st-about-details" className="st-section__label m-0">
            Version &amp; Environment
          </h3>
          <button
            type="button"
            className="ds-btn"
            onClick={handleCopyDetails}
          >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            <span>{copied ? 'Copied' : 'Copy details'}</span>
          </button>
        </div>

        <dl className="st-env">
          <dt>Version</dt>
          <dd>{APP_VERSION}</dd>
          <dd className="st-env__act" />

          <dt>Platform</dt>
          <dd>{platformLabel}</dd>
          <dd className="st-env__act" />

          {hostContext?.dataPath && (
            <>
              <dt>Data folder</dt>
              <dd title={hostContext.dataPath}>{hostContext.dataPath}</dd>
              <dd className="st-env__act">
                <button
                  type="button"
                  className="ds-btn ds-btn--quiet"
                  onClick={handleRevealDataFolder}
                >
                  {revealLabel}
                </button>
              </dd>
            </>
          )}
        </dl>
      </section>

      {/* C. Help & Resources */}
      <section className="ds-section st-learn" aria-labelledby="st-about-help">
        <h3 id="st-about-help" className="st-section__label m-0">
          Help &amp; Resources
        </h3>

        <div className="ds-seg" role="tablist" aria-label="Guide">
          {GUIDE_TABS.map((tab, idx) => {
            const isSelected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                ref={(el) => { tabRefs.current[idx] = el; }}
                type="button"
                role="tab"
                id={`st-about-tab-${tab.id}`}
                className="ds-seg__item"
                aria-selected={isSelected}
                aria-controls="st-about-guide-panel"
                tabIndex={isSelected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
              >
                {tab.label}
              </button>
            );
          })}
        </div>

        <div
          id="st-about-guide-panel"
          className="st-panel"
          role="tabpanel"
          aria-labelledby={`st-about-tab-${activeTab}`}
        >
          {activeTab === 'typing' && (
            <>
              <p className="st-panel__lead">
                {brandingLanguage === 'hi-Deva'
                  ? 'Phonetic Roman-to-Devanagari examples. Type the Roman letters; the Hindi word appears as you type.'
                  : 'Phonetic Roman-to-Gurmukhi examples. Type the Roman letters; the Gurmukhi word appears as you type.'}
              </p>
              <div className="st-ex">
                {(brandingLanguage === 'hi-Deva' ? TYPING_EXAMPLES_HI : TYPING_EXAMPLES_PA).map(([roman, word]) => (
                  <div key={roman} className="st-ex__item">
                    <span
                      className={brandingLanguage === 'hi-Deva' ? 'st-ex__pa' : 'st-ex__pa gurmukhi'}
                      lang={brandingLanguage === 'hi-Deva' ? 'hi' : 'pa'}
                    >
                      {word}
                    </span>
                    <span className="st-ex__ro">{roman}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {activeTab === 'flow' && (
            <>
              <p className="st-panel__lead">
                How the screenplay elements follow each other as you write.
              </p>
              <div className="st-flow">
                {FLOW_RULES.map((rule) => (
                  <div key={rule.when} className="st-flow__row">
                    <span className="st-flow__when">{rule.when}</span>
                    <span className="st-flow__then">
                      <kbd className="st-kbd">{rule.key}</kbd>
                      <span>→</span>
                      <b>{rule.then}</b>
                    </span>
                  </div>
                ))}
              </div>
            </>
          )}

          {activeTab === 'marks' && (
            <>
              <p className="st-panel__lead">
                Type a token to insert a mark explicitly. Either spelling works.
              </p>
              <div className="st-marks">
                {MARK_TOKENS.map((mark) => (
                  <div key={mark.name} className="st-marks__row">
                    <span className="st-marks__glyph gurmukhi" lang="pa" aria-hidden="true">
                      {mark.glyph}
                    </span>
                    <span className="st-marks__name">{mark.name}</span>
                    <span className="st-marks__tok">{mark.tokens.join('  /  ')}</span>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      </section>

      {/* D. Credits & Copyright */}
      <footer className="st-credit">
        <span>
          Created by <b>{APP_AUTHOR}</b>
        </span>
        <span>© {new Date().getFullYear()} {APP_FULL_NAME}</span>
      </footer>
    </div>
  );
};
