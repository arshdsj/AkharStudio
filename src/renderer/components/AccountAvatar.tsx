/**
 * AccountAvatar.tsx - Reusable, offline DiceBear avatar component for Akhar Studio.
 *
 * Renders a memoized `data:image/svg+xml` URI generated locally via @dicebear/core
 * inside a standard <img> element (never injecting raw SVG strings into the DOM).
 */

import React, { useEffect, useMemo, useState } from 'react';
import { User } from 'lucide-react';
import {
  AvatarDescriptor,
  normalizeAvatarDescriptor,
} from '../../core/avatar/avatarDescriptor';
import {
  getAvatarDataUriSync,
  renderAvatarDataUri,
} from '../../core/avatar/avatarRenderer';

export interface AccountAvatarProps {
  descriptor?: AvatarDescriptor | unknown;
  accountId?: string | null;
  size?: number;
  shape?: 'circle' | 'rounded';
  alt?: string;
  decorative?: boolean;
  className?: string;
  style?: React.CSSProperties;
}

const AccountAvatarInner: React.FC<AccountAvatarProps> = ({
  descriptor,
  accountId = null,
  size = 32,
  shape = 'circle',
  alt = 'Account avatar',
  decorative = false,
  className = '',
  style,
}) => {
  const normalized = useMemo(
    () => normalizeAvatarDescriptor(descriptor, accountId),
    [descriptor, accountId]
  );

  const renderSize = Math.max(24, Math.round(size * 2));

  const syncUri = useMemo(
    () => getAvatarDataUriSync(normalized, renderSize),
    [normalized, renderSize]
  );

  const [asyncUri, setAsyncUri] = useState<string | null>(syncUri);
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
    const immediate = getAvatarDataUriSync(normalized, renderSize);
    if (immediate) {
      setAsyncUri(immediate);
      return;
    }

    let cancelled = false;
    renderAvatarDataUri(normalized, renderSize)
      .then((uri) => {
        if (!cancelled) {
          setAsyncUri(uri);
          setHasError(false);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasError(true);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [normalized, renderSize]);

  const dataUri = syncUri ?? asyncUri;
  const borderRadius = shape === 'circle' ? '9999px' : 'var(--radius-md, 8px)';

  return (
    <span
      className={`akhar-avatar ${className}`.trim()}
      data-avatar-style={normalized.style}
      data-avatar-seed={normalized.seed}
      aria-hidden={decorative || undefined}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: `${size}px`,
        height: `${size}px`,
        borderRadius,
        overflow: 'hidden',
        flexShrink: 0,
        backgroundColor: 'var(--surface-control)',
        border: '1px solid var(--line-edge)',
        ...style,
      }}
    >
      {dataUri && !hasError ? (
        <img
          src={dataUri}
          alt={decorative ? '' : alt}
          width={size}
          height={size}
          draggable={false}
          onError={() => setHasError(true)}
          style={{
            width: '100%',
            height: '100%',
            display: 'block',
            objectFit: 'cover',
          }}
        />
      ) : (
        <User
          size={Math.max(12, Math.round(size * 0.52))}
          strokeWidth={1.75}
          aria-hidden="true"
          style={{ color: 'var(--text-secondary)' }}
        />
      )}
    </span>
  );
};

export const AccountAvatar = React.memo(AccountAvatarInner);
AccountAvatar.displayName = 'AccountAvatar';
