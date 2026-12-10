import { useState, useEffect } from 'react';

export const HIDE_HINTS_STORAGE_KEY = 'akhar.hidePersistentHints';

export function getHidePersistentHints(): boolean {
  if (typeof document !== 'undefined') {
    const attr = document.documentElement.getAttribute('data-hide-hints');
    if (attr === 'true') return true;
    if (attr === 'false') return false;
  }
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(HIDE_HINTS_STORAGE_KEY) === 'true';
    }
  } catch {
    // Ignore storage errors
  }
  return false;
}

export function applyHidePersistentHints(hide: boolean): void {
  if (typeof document !== 'undefined') {
    if (hide) {
      document.documentElement.setAttribute('data-hide-hints', 'true');
    } else {
      document.documentElement.removeAttribute('data-hide-hints');
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(HIDE_HINTS_STORAGE_KEY, hide ? 'true' : 'false');
    }
  } catch {
    // Ignore storage errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('akhar:hide-hints-changed', { detail: { hide } }));
  }
}

export function useHidePersistentHints(override?: boolean): boolean {
  const [hidden, setHidden] = useState<boolean>(() =>
    override !== undefined ? override : getHidePersistentHints()
  );

  useEffect(() => {
    if (override !== undefined) {
      setHidden(override);
      return;
    }
    setHidden(getHidePersistentHints());
    const handler = () => setHidden(getHidePersistentHints());
    window.addEventListener('akhar:hide-hints-changed', handler);
    window.addEventListener('storage', handler);
    return () => {
      window.removeEventListener('akhar:hide-hints-changed', handler);
      window.removeEventListener('storage', handler);
    };
  }, [override]);

  return override !== undefined ? override : hidden;
}
