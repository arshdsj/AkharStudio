import React, { useState } from 'react';
import { AppSettings, WriterDetails, WriterTitlePageToggles } from '../../types/settings';
import {
  validateWriterEmail,
  validateWriterPhone,
  validateWriterWebsite,
} from '../../core/settings/settingsDefaults';
import { TransliteratedInput } from '../components/TransliteratedInput';

interface WriterDetailsSectionProps {
  settings: AppSettings;
  highlightedRowId?: string | null;
  onUpdateWriter: (nextWriter: WriterDetails) => void;
}

export const WriterDetailsSection: React.FC<WriterDetailsSectionProps> = ({
  settings,
  highlightedRowId,
  onUpdateWriter,
}) => {
  const { writer } = settings;
  const [errors, setErrors] = useState<{ email?: string | null; phone?: string | null; website?: string | null }>({});

  const updateField = <K extends keyof WriterDetails>(key: K, value: WriterDetails[K]) => {
    onUpdateWriter({ ...writer, [key]: value });
  };

  const updateAddress = (key: keyof WriterDetails['address'], value: string) => {
    onUpdateWriter({
      ...writer,
      address: { ...writer.address, [key]: value },
    });
  };

  const toggleTitlePageField = (key: keyof WriterTitlePageToggles, checked: boolean) => {
    onUpdateWriter({
      ...writer,
      titlePage: { ...writer.titlePage, [key]: checked },
    });
  };

  const disabled = !writer.autoFill;
  const currentYear = new Date().getFullYear();

  const addressLines: string[] = [];
  if (writer.address.street.trim()) addressLines.push(writer.address.street.trim());
  const cityState = [writer.address.city.trim(), writer.address.state.trim()].filter(Boolean).join(', ');
  if (cityState) addressLines.push(cityState);
  const postalCountry = [writer.address.postal.trim(), writer.address.country.trim()].filter(Boolean).join(' ');
  if (postalCountry) addressLines.push(postalCountry);

  const scriptLang = settings.general.defaultLanguage;
  const inputMode = scriptLang === 'hi-Deva' ? 'hi' : scriptLang === 'en' ? 'en' : 'pa';

  return (
    <div>
      <p className="st-row__desc mb-4" style={{ fontSize: 'var(--text-sm)' }}>
        Your details are used as the default title page on every new script. Existing scripts keep their own title page, and you can still edit each script&apos;s title page individually. Stored on this device.
      </p>

      <div
        id="setting-writer-autofill"
        className={`st-row mb-5 ${highlightedRowId === 'setting-writer-autofill' ? 'st-row--flash' : ''}`}
      >
        <div>
          <label htmlFor="st-writer-autofill" className="st-row__title">
            Fill the title page automatically
          </label>
          <div className="st-row__desc" id="st-writer-autofill-desc">
            New scripts start with these details.
          </div>
        </div>
        <input
          id="st-writer-autofill"
          type="checkbox"
          role="switch"
          className="ds-switch"
          aria-describedby="st-writer-autofill-desc"
          checked={writer.autoFill}
          onChange={(e) => updateField('autoFill', e.target.checked)}
        />
      </div>

      <div className="st-writer-layout">
        {/* Form Column */}
        <div className="st-writer-form" style={{ opacity: disabled ? 0.55 : 1 }}>
          <h4 className="st-section__label" style={{ marginBottom: 0 }}>
            Identity
          </h4>

          <div className="st-field" id="setting-writer-fullname">
            <div className="st-field__label-row">
              <label htmlFor="st-writer-fullname-input">Full name</label>
            </div>
            <div style={{ pointerEvents: disabled ? 'none' : 'auto' }}>
              <TransliteratedInput
                className="st-input"
                value={writer.fullName}
                onChange={(val) => updateField('fullName', val)}
                inputMode={inputMode}
                placeholder="Supports English, ਪੰਜਾਬੀ, हिन्दी, or mixed script"
                ariaLabel="Full name"
              />
            </div>
          </div>

          <div className="st-field-grid">
            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-prof-title">Professional title</label>
                <span className="st-field__opt">Optional</span>
              </div>
              <input
                id="st-writer-prof-title"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.professionalTitle}
                onChange={(e) => updateField('professionalTitle', e.target.value)}
                placeholder="Screenwriter & Director"
              />
            </div>

            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-company">Production house</label>
                <span className="st-field__opt">Optional</span>
              </div>
              <input
                id="st-writer-company"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.company}
                onChange={(e) => updateField('company', e.target.value)}
              />
            </div>
          </div>

          <h4 className="st-section__label mt-2" style={{ marginBottom: 0 }}>
            Contact
          </h4>

          <div className="st-field-grid">
            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-email">Email</label>
              </div>
              <input
                id="st-writer-email"
                type="email"
                className="st-input"
                disabled={disabled}
                aria-invalid={Boolean(errors.email)}
                value={writer.email}
                onChange={(e) => updateField('email', e.target.value)}
                onBlur={() => setErrors((prev) => ({ ...prev, email: validateWriterEmail(writer.email) }))}
              />
              {errors.email && <span className="st-field__error">{errors.email}</span>}
            </div>

            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-phone">Phone</label>
              </div>
              <input
                id="st-writer-phone"
                type="tel"
                className="st-input"
                disabled={disabled}
                aria-invalid={Boolean(errors.phone)}
                value={writer.phone}
                onChange={(e) => updateField('phone', e.target.value)}
                onBlur={() => setErrors((prev) => ({ ...prev, phone: validateWriterPhone(writer.phone) }))}
              />
              {errors.phone && <span className="st-field__error">{errors.phone}</span>}
            </div>
          </div>

          <div className="st-field">
            <div className="st-field__label-row">
              <label htmlFor="st-writer-website">Website or profile</label>
              <span className="st-field__opt">Optional</span>
            </div>
            <input
              id="st-writer-website"
              type="text"
              className="st-input"
              disabled={disabled}
              aria-invalid={Boolean(errors.website)}
              value={writer.website}
              onChange={(e) => updateField('website', e.target.value)}
              onBlur={() => setErrors((prev) => ({ ...prev, website: validateWriterWebsite(writer.website) }))}
            />
            {errors.website && <span className="st-field__error">{errors.website}</span>}
          </div>

          <h4 className="st-section__label mt-2" style={{ marginBottom: 0 }}>
            Address
          </h4>

          <div className="st-field">
            <div className="st-field__label-row">
              <label htmlFor="st-writer-street">Street address</label>
            </div>
            <input
              id="st-writer-street"
              type="text"
              className="st-input"
              disabled={disabled}
              value={writer.address.street}
              onChange={(e) => updateAddress('street', e.target.value)}
            />
          </div>

          <div className="st-field-grid">
            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-city">City</label>
              </div>
              <input
                id="st-writer-city"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.address.city}
                onChange={(e) => updateAddress('city', e.target.value)}
              />
            </div>

            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-state">State</label>
              </div>
              <input
                id="st-writer-state"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.address.state}
                onChange={(e) => updateAddress('state', e.target.value)}
              />
            </div>
          </div>

          <div className="st-field-grid">
            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-postal">PIN / Postal code</label>
              </div>
              <input
                id="st-writer-postal"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.address.postal}
                onChange={(e) => updateAddress('postal', e.target.value)}
              />
            </div>

            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-country">Country</label>
              </div>
              <input
                id="st-writer-country"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.address.country}
                onChange={(e) => updateAddress('country', e.target.value)}
              />
            </div>
          </div>

          <div className="st-field-grid">
            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-reg">Registration number</label>
                <span className="st-field__opt">Optional</span>
              </div>
              <input
                id="st-writer-reg"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.registration}
                onChange={(e) => updateField('registration', e.target.value)}
              />
            </div>

            <div className="st-field">
              <div className="st-field__label-row">
                <label htmlFor="st-writer-rep">Represented by</label>
                <span className="st-field__opt">Optional</span>
              </div>
              <input
                id="st-writer-rep"
                type="text"
                className="st-input"
                disabled={disabled}
                value={writer.representedBy}
                onChange={(e) => updateField('representedBy', e.target.value)}
              />
            </div>
          </div>
        </div>

        {/* Live Title Page Preview + Toggles */}
        <div className="st-preview-card">
          <h4 className="st-section__label">Title Page</h4>
          <div className="st-paper-preview" aria-label="Title page preview">
            {writer.autoFill ? (
              <>
                <div className="st-paper-preview__center">
                  <div className="st-paper-preview__title">UNTITLED SCRIPT</div>
                  {writer.titlePage.writtenBy && (
                    <>
                      <div style={{ color: 'var(--st-paper-ink-2)', fontSize: '7.5px' }}>Written by</div>
                      <div style={{ fontWeight: 600, marginTop: '2px' }}>
                        {writer.fullName.trim() || 'Your Name'}
                      </div>
                    </>
                  )}
                  {writer.titlePage.professionalTitle && writer.professionalTitle.trim() && (
                    <div style={{ color: 'var(--st-paper-ink-2)', marginTop: '2px' }}>
                      {writer.professionalTitle.trim()}
                    </div>
                  )}
                  {writer.titlePage.company && writer.company.trim() && (
                    <div style={{ color: 'var(--st-paper-ink-2)', marginTop: '2px' }}>
                      {writer.company.trim()}
                    </div>
                  )}
                </div>

                <div className="st-paper-preview__bottom">
                  <div style={{ minWidth: 0 }}>
                    {writer.titlePage.email && writer.email.trim() && !validateWriterEmail(writer.email) && (
                      <div className="truncate">{writer.email.trim()}</div>
                    )}
                    {writer.titlePage.phone && writer.phone.trim() && !validateWriterPhone(writer.phone) && (
                      <div>{writer.phone.trim()}</div>
                    )}
                    {writer.titlePage.address &&
                      addressLines.map((line, i) => (
                        <div key={i} className="truncate">
                          {line}
                        </div>
                      ))}
                    {writer.titlePage.registration && writer.registration.trim() && (
                      <div>Reg. {writer.registration.trim()}</div>
                    )}
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0, color: 'var(--st-paper-ink-2)' }}>
                    {writer.titlePage.copyright && (
                      <div>
                        © {currentYear}
                        {writer.fullName.trim() ? ` ${writer.fullName.trim()}` : ''}
                      </div>
                    )}
                  </div>
                </div>
              </>
            ) : (
              <div className="flex-1 flex items-center justify-center text-center" style={{ color: 'var(--st-paper-ink-2)' }}>
                Empty title page
              </div>
            )}
          </div>

          <div className="mt-3 space-y-1.5" style={{ opacity: disabled ? 0.55 : 1 }}>
            {(
              [
                ['writtenBy', '"Written by" credit'],
                ['professionalTitle', 'Professional title'],
                ['email', 'Email'],
                ['phone', 'Phone'],
                ['address', 'Address'],
                ['company', 'Production house'],
                ['registration', 'Registration number'],
                ['copyright', 'Copyright line'],
              ] as [keyof WriterTitlePageToggles, string][]
            ).map(([key, label]) => (
              <label key={key} className="flex items-center gap-2 text-xs cursor-pointer" style={{ color: 'var(--text-secondary)' }}>
                <input
                  type="checkbox"
                  disabled={disabled}
                  checked={writer.titlePage[key]}
                  onChange={(e) => toggleTitlePageField(key, e.target.checked)}
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
};
