import React from 'react';
import { Loader2 } from 'lucide-react';

interface ExitProgressOverlayProps {
  isOpen: boolean;
  isSaving: boolean;
  isSyncing: boolean;
}

export const ExitProgressOverlay: React.FC<ExitProgressOverlayProps> = ({
  isOpen,
  isSaving,
  isSyncing,
}) => {
  if (!isOpen) return null;

  let message = 'Completing background work…';
  if (isSaving && isSyncing) {
    message = 'Saving and syncing your work…';
  } else if (isSaving) {
    message = 'Saving your work…';
  } else if (isSyncing) {
    message = 'Syncing your work…';
  }

  return (
    <div
      className="ds-scrim fixed inset-0 flex items-center justify-center"
      style={{ zIndex: 10000 }}
      role="status"
      aria-live="polite"
      aria-busy="true"
    >
      <div
        className="ds-dialog flex flex-col items-center text-center gap-3 p-6"
        style={{
          maxWidth: '340px',
          width: '90%',
          background: 'var(--surface-overlay)',
          boxShadow: 'var(--shadow-overlay), inset 0 1px 0 var(--line-edge)',
          borderRadius: 'var(--radius-lg)',
        }}
      >
        <Loader2
          size={22}
          className="animate-spin"
          style={{ color: 'var(--text-accent)' }}
          aria-hidden="true"
        />
        <div
          style={{
            color: 'var(--text-primary)',
            fontSize: 'var(--text-base)',
            fontWeight: 'var(--weight-medium)',
          }}
        >
          {message}
        </div>
        <div
          style={{
            color: 'var(--text-secondary)',
            fontSize: 'var(--text-xs)',
            lineHeight: 'var(--leading-body)',
          }}
        >
          Akhar Studio will close automatically when finished.
        </div>
      </div>
    </div>
  );
};
