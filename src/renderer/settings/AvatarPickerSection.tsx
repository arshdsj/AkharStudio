/**
 * AvatarPickerSection.tsx - DiceBear Avatar Selection UI for Account Settings.
 */

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Shuffle } from 'lucide-react';
import {
  AVATAR_DESCRIPTOR_VERSION,
  AvatarDescriptor,
  areAvatarDescriptorsEqual,
  createRandomAvatarSeed,
  getGallerySeedsForStyle,
} from '../../core/avatar/avatarDescriptor';
import {
  AVATAR_STYLE_METADATA,
  CuratedAvatarStyleId,
  getAvatarStyleMetadata,
} from '../../core/avatar/avatarRegistry';
import { AccountAvatar } from '../components/AccountAvatar';

export interface AvatarPickerSectionProps {
  savedAvatar: AvatarDescriptor;
  accountId?: string | null;
  onSaveAvatar: (next: AvatarDescriptor) => Promise<AvatarDescriptor>;
}

export const AvatarPickerSection: React.FC<AvatarPickerSectionProps> = ({
  savedAvatar,
  accountId = null,
  onSaveAvatar,
}) => {
  const [draftAvatar, setDraftAvatar] = useState<AvatarDescriptor>(savedAvatar);
  const [isSaving, setIsSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const galleryRefs = useRef<(HTMLButtonElement | null)[]>([]);

  // Reset draft whenever the active account or saved avatar changes
  useEffect(() => {
    setDraftAvatar(savedAvatar);
    setSaveSuccess(false);
    setSaveError(null);
  }, [savedAvatar, accountId]);

  const activeStyleMeta = useMemo(
    () => getAvatarStyleMetadata(draftAvatar.style),
    [draftAvatar.style]
  );

  const gallerySeeds = useMemo(() => {
    const presets = getGallerySeedsForStyle(draftAvatar.style, 12);
    if (presets.includes(draftAvatar.seed)) {
      return presets;
    }
    return [draftAvatar.seed, ...presets.slice(0, 11)];
  }, [draftAvatar.style, draftAvatar.seed]);

  const hasUnsavedChanges = !areAvatarDescriptorsEqual(draftAvatar, savedAvatar);

  const handleSelectStyle = (styleId: CuratedAvatarStyleId) => {
    setSaveSuccess(false);
    setSaveError(null);
    const nextSeed =
      savedAvatar.style === styleId
        ? savedAvatar.seed
        : getGallerySeedsForStyle(styleId, 12)[0];
    setDraftAvatar({
      version: AVATAR_DESCRIPTOR_VERSION,
      style: styleId,
      seed: nextSeed,
    });
  };

  const handleSelectSeed = (seed: string) => {
    setSaveSuccess(false);
    setSaveError(null);
    setDraftAvatar((prev) => ({
      ...prev,
      version: AVATAR_DESCRIPTOR_VERSION,
      seed,
    }));
  };

  const handleRandomise = () => {
    setSaveSuccess(false);
    setSaveError(null);
    const seed = createRandomAvatarSeed();
    setDraftAvatar((prev) => ({
      ...prev,
      version: AVATAR_DESCRIPTOR_VERSION,
      seed,
    }));
  };

  const handleCancel = () => {
    setDraftAvatar(savedAvatar);
    setSaveSuccess(false);
    setSaveError(null);
  };

  const handleSave = async () => {
    if (isSaving || !hasUnsavedChanges) return;
    setIsSaving(true);
    setSaveError(null);
    try {
      await onSaveAvatar(draftAvatar);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2400);
    } catch {
      setSaveError('Could not save avatar selection. Please try again.');
    } finally {
      setIsSaving(false);
    }
  };

  const handleGalleryKeyDown = (e: React.KeyboardEvent, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextIdx = (idx + 1) % gallerySeeds.length;
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextIdx = (idx - 1 + gallerySeeds.length) % gallerySeeds.length;
    } else if (e.key === 'Home') {
      nextIdx = 0;
    } else if (e.key === 'End') {
      nextIdx = gallerySeeds.length - 1;
    }
    if (nextIdx !== null) {
      e.preventDefault();
      handleSelectSeed(gallerySeeds[nextIdx]);
      galleryRefs.current[nextIdx]?.focus();
    }
  };

  return (
    <section className="st-section" aria-labelledby="st-acc-avatar" id="setting-account-avatar">
      <h3 id="st-acc-avatar" className="st-section__label">
        Avatar
      </h3>

      {/* Current Preview & Actions */}
      <div className="st-avatar-preview-card">
        <div className="st-avatar-preview-left">
          <AccountAvatar
            descriptor={draftAvatar}
            accountId={accountId}
            size={64}
            shape="circle"
            alt={`Current avatar preview in ${activeStyleMeta.label} style`}
          />
          <div className="st-avatar-preview-meta">
            <div className="st-row__title">
              {activeStyleMeta.label}
              {hasUnsavedChanges && (
                <span className="st-avatar-unsaved-badge">Unsaved preview</span>
              )}
            </div>
            <div className="st-row__desc">
              {activeStyleMeta.description} · By {activeStyleMeta.creator} ({activeStyleMeta.licenseName})
            </div>
          </div>
        </div>

        <div className="st-avatar-actions">
          <button
            type="button"
            className="ds-btn"
            onClick={handleRandomise}
            aria-label="Randomise avatar"
          >
            <Shuffle size={13} strokeWidth={1.75} aria-hidden="true" />
            <span>Randomise</span>
          </button>

          {hasUnsavedChanges && (
            <button
              type="button"
              className="ds-btn"
              onClick={handleCancel}
              disabled={isSaving}
            >
              Cancel
            </button>
          )}

          <button
            type="button"
            className="ds-btn ds-btn--primary"
            onClick={handleSave}
            disabled={!hasUnsavedChanges || isSaving}
          >
            {isSaving ? 'Saving…' : 'Save avatar'}
          </button>
        </div>
      </div>

      {saveSuccess && (
        <div className="st-avatar-status st-avatar-status--ok" role="status">
          <Check size={13} strokeWidth={2} aria-hidden="true" />
          <span>Avatar saved</span>
        </div>
      )}

      {saveError && (
        <div className="st-avatar-status st-avatar-status--err" role="alert">
          <span>{saveError}</span>
        </div>
      )}

      {/* Style Selector */}
      <div className="st-avatar-block">
        <div className="st-avatar-sublabel" id="st-avatar-style-label">
          Style
        </div>
        <div
          className="st-avatar-styles"
          role="radiogroup"
          aria-labelledby="st-avatar-style-label"
        >
          {AVATAR_STYLE_METADATA.map((styleMeta) => {
            const isSelected = draftAvatar.style === styleMeta.id;
            return (
              <button
                key={styleMeta.id}
                type="button"
                role="radio"
                aria-checked={isSelected}
                className={`st-avatar-style-pill ${isSelected ? 'is-selected' : ''}`}
                onClick={() => handleSelectStyle(styleMeta.id)}
              >
                {styleMeta.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Avatar Gallery Grid */}
      <div className="st-avatar-block">
        <div className="st-avatar-sublabel" id="st-avatar-gallery-label">
          Choose an avatar
        </div>
        <div
          className="st-avatar-gallery"
          role="radiogroup"
          aria-labelledby="st-avatar-gallery-label"
        >
          {gallerySeeds.map((seed, idx) => {
            const candidate: AvatarDescriptor = {
              version: AVATAR_DESCRIPTOR_VERSION,
              style: draftAvatar.style,
              seed,
            };
            const isSelected = draftAvatar.seed === seed;
            return (
              <button
                key={`${draftAvatar.style}:${seed}`}
                ref={(el) => {
                  galleryRefs.current[idx] = el;
                }}
                type="button"
                role="radio"
                aria-checked={isSelected}
                aria-label={`${activeStyleMeta.label} avatar option ${idx + 1}`}
                className={`st-avatar-tile ${isSelected ? 'is-selected' : ''}`}
                onClick={() => handleSelectSeed(seed)}
                onKeyDown={(e) => handleGalleryKeyDown(e, idx)}
              >
                <AccountAvatar
                  descriptor={candidate}
                  accountId={accountId}
                  size={48}
                  shape="circle"
                  decorative
                />
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
};
