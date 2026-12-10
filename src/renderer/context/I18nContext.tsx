import React, { createContext, useContext, useEffect, useCallback } from 'react';
import {
  UILanguage,
  TranslationKey,
  translate,
} from '../../core/i18n/translations';

interface I18nContextValue {
  language: UILanguage;
  setLanguage: (lang: UILanguage) => void;
  t: (key: TranslationKey, vars?: Record<string, string | number>) => string;
}

const I18nContext = createContext<I18nContextValue>({
  language: 'en',
  setLanguage: () => {},
  t: (key: TranslationKey, vars?: Record<string, string | number>) =>
    translate('en', key, vars),
});

export const I18nProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const language: UILanguage = 'en';

  const setLanguage = useCallback((_lang: UILanguage) => {
    // Application UI language is locked to English ('en')
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.lang = 'en';
    }
  }, []);

  const t = useCallback(
    (key: TranslationKey, vars?: Record<string, string | number>) => translate('en', key, vars),
    []
  );

  return (
    <I18nContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </I18nContext.Provider>
  );
};

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
