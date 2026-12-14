/**
 * settingsDefaults.ts - Default settings, backward-compatible normalization,
 * writer validation, and snapshot-only title-page metadata builder.
 */

import {
  AppSettings,
  BackupSettings,
  GeneralSettings,
  SettingsCategory,
  WriterDetails,
} from '../../types/settings';
import { BackupFrequency } from '../../types/backup';
import { TitleMetadata } from '../../types/screenplay';
import { DEFAULT_PROJECT_LANGUAGE, normalizeProjectLanguage } from '../model/ProjectModel';

export const VALID_SETTINGS_CATEGORIES: SettingsCategory[] = [
  'account',
  'general',
  'writer',
  'library',
  'backup',
  'shortcuts',
  'diagnostics',
  'about',
];

export const VALID_BACKUP_FREQUENCIES: BackupFrequency[] = [
  'disabled',
  'every_6_hours',
  'every_12_hours',
  'daily',
  'every_3_days',
  'weekly',
];

export const DEFAULT_BACKUP_SETTINGS: BackupSettings = {
  frequency: 'daily',
};

export const DEFAULT_WRITER_DETAILS: WriterDetails = {
  autoFill: true,
  fullName: '',
  professionalTitle: '',
  company: '',
  email: '',
  phone: '',
  website: '',
  address: {
    street: '',
    city: '',
    state: '',
    postal: '',
    country: '',
  },
  registration: '',
  representedBy: '',
  titlePage: {
    writtenBy: true,
    professionalTitle: false,
    email: true,
    phone: true,
    address: true,
    company: false,
    registration: false,
    copyright: true,
  },
};

export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  theme: 'dark',
  matchSystem: false,
  paperSize: 'a4',
  defaultLanguage: DEFAULT_PROJECT_LANGUAGE,
  showWordCount: true,
  hidePersistentHints: false,
  autosaveEnabled: true,
};

export const DEFAULT_APP_SETTINGS: AppSettings = {
  general: { ...DEFAULT_GENERAL_SETTINGS },
  writer: {
    ...DEFAULT_WRITER_DETAILS,
    address: { ...DEFAULT_WRITER_DETAILS.address },
    titlePage: { ...DEFAULT_WRITER_DETAILS.titlePage },
  },
  backup: { ...DEFAULT_BACKUP_SETTINGS },
  shortcuts: {
    overrides: {},
  },
  lastVisitedCategory: 'general',
};

/**
 * Safely normalizes persisted settings JSON into a valid AppSettings object.
 * Strips obsolete fields (reduceMotion, romanSuggest, fullNameGurmukhi) without
 * resetting or losing valid user preferences.
 */
export function normalizeAppSettings(raw: unknown): AppSettings {
  const input = (raw && typeof raw === 'object' ? raw : {}) as Record<string, any>;
  const rawGen = (input.general && typeof input.general === 'object' ? input.general : {}) as Record<string, any>;
  const rawWriter = (input.writer && typeof input.writer === 'object' ? input.writer : {}) as Record<string, any>;
  const rawAddr = (rawWriter.address && typeof rawWriter.address === 'object' ? rawWriter.address : {}) as Record<string, any>;
  const rawTitlePage = (rawWriter.titlePage && typeof rawWriter.titlePage === 'object' ? rawWriter.titlePage : {}) as Record<string, any>;
  const rawShortcuts = (input.shortcuts && typeof input.shortcuts === 'object' ? input.shortcuts : {}) as Record<string, any>;
  const rawBackup = (input.backup && typeof input.backup === 'object' ? input.backup : {}) as Record<string, any>;

  const backupFrequency: BackupFrequency = VALID_BACKUP_FREQUENCIES.includes(rawBackup.frequency)
    ? (rawBackup.frequency as BackupFrequency)
    : DEFAULT_BACKUP_SETTINGS.frequency;

  const theme = rawGen.theme === 'darker' || rawGen.theme === 'light' || rawGen.theme === 'dark'
    ? rawGen.theme
    : DEFAULT_GENERAL_SETTINGS.theme;

  const paperSize = rawGen.paperSize === 'letter' || rawGen.paperSize === 'a4'
    ? rawGen.paperSize
    : DEFAULT_GENERAL_SETTINGS.paperSize;

  const lastVisitedCategory = VALID_SETTINGS_CATEGORIES.includes(input.lastVisitedCategory)
    ? (input.lastVisitedCategory as SettingsCategory)
    : 'general';

  // Migrate legacy hideTooltips if present, preferring hidePersistentHints
  const hidePersistentHints =
    typeof rawGen.hidePersistentHints === 'boolean'
      ? rawGen.hidePersistentHints
      : typeof rawGen.hideTooltips === 'boolean'
      ? rawGen.hideTooltips
      : DEFAULT_GENERAL_SETTINGS.hidePersistentHints;

  const overrides: Record<string, string | null> = {};
  if (rawShortcuts.overrides && typeof rawShortcuts.overrides === 'object') {
    for (const [k, v] of Object.entries(rawShortcuts.overrides)) {
      if (typeof v === 'string' || v === null) {
        overrides[k] = v;
      }
    }
  }

  return {
    general: {
      theme,
      matchSystem: typeof rawGen.matchSystem === 'boolean' ? rawGen.matchSystem : DEFAULT_GENERAL_SETTINGS.matchSystem,
      paperSize,
      defaultLanguage: normalizeProjectLanguage(rawGen.defaultLanguage, DEFAULT_PROJECT_LANGUAGE),
      showWordCount: typeof rawGen.showWordCount === 'boolean' ? rawGen.showWordCount : DEFAULT_GENERAL_SETTINGS.showWordCount,
      hidePersistentHints,
      autosaveEnabled: typeof rawGen.autosaveEnabled === 'boolean' ? rawGen.autosaveEnabled : DEFAULT_GENERAL_SETTINGS.autosaveEnabled,
    },
    writer: {
      autoFill: typeof rawWriter.autoFill === 'boolean' ? rawWriter.autoFill : DEFAULT_WRITER_DETAILS.autoFill,
      fullName: typeof rawWriter.fullName === 'string' ? rawWriter.fullName : '',
      professionalTitle: typeof rawWriter.professionalTitle === 'string' ? rawWriter.professionalTitle : '',
      company: typeof rawWriter.company === 'string' ? rawWriter.company : '',
      email: typeof rawWriter.email === 'string' ? rawWriter.email : '',
      phone: typeof rawWriter.phone === 'string' ? rawWriter.phone : '',
      website: typeof rawWriter.website === 'string' ? rawWriter.website : '',
      address: {
        street: typeof rawAddr.street === 'string' ? rawAddr.street : '',
        city: typeof rawAddr.city === 'string' ? rawAddr.city : '',
        state: typeof rawAddr.state === 'string' ? rawAddr.state : '',
        postal: typeof rawAddr.postal === 'string' ? rawAddr.postal : '',
        country: typeof rawAddr.country === 'string' ? rawAddr.country : '',
      },
      registration: typeof rawWriter.registration === 'string' ? rawWriter.registration : '',
      representedBy: typeof rawWriter.representedBy === 'string' ? rawWriter.representedBy : '',
      titlePage: {
        writtenBy: typeof rawTitlePage.writtenBy === 'boolean' ? rawTitlePage.writtenBy : DEFAULT_WRITER_DETAILS.titlePage.writtenBy,
        professionalTitle: typeof rawTitlePage.professionalTitle === 'boolean' ? rawTitlePage.professionalTitle : DEFAULT_WRITER_DETAILS.titlePage.professionalTitle,
        email: typeof rawTitlePage.email === 'boolean' ? rawTitlePage.email : DEFAULT_WRITER_DETAILS.titlePage.email,
        phone: typeof rawTitlePage.phone === 'boolean' ? rawTitlePage.phone : DEFAULT_WRITER_DETAILS.titlePage.phone,
        address: typeof rawTitlePage.address === 'boolean' ? rawTitlePage.address : DEFAULT_WRITER_DETAILS.titlePage.address,
        company: typeof rawTitlePage.company === 'boolean' ? rawTitlePage.company : DEFAULT_WRITER_DETAILS.titlePage.company,
        registration: typeof rawTitlePage.registration === 'boolean' ? rawTitlePage.registration : DEFAULT_WRITER_DETAILS.titlePage.registration,
        copyright: typeof rawTitlePage.copyright === 'boolean' ? rawTitlePage.copyright : DEFAULT_WRITER_DETAILS.titlePage.copyright,
      },
    },
    shortcuts: {
      overrides,
    },
    backup: {
      frequency: backupFrequency,
    },
    lastVisitedCategory,
  };
}

export function validateWriterEmail(email: string): string | null {
  const trimmed = email.trim();
  if (!trimmed) return null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return 'Enter a valid email address.';
  }
  return null;
}

export function validateWriterPhone(phone: string): string | null {
  const trimmed = phone.trim();
  if (!trimmed) return null;
  const digits = trimmed.replace(/[^\d]/g, '');
  if (digits.length < 7 || !/^[+\d\s().-]+$/.test(trimmed)) {
    return 'Enter a valid phone number.';
  }
  return null;
}

export function validateWriterWebsite(website: string): string | null {
  const trimmed = website.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (!parsed.hostname.includes('.')) {
      return 'Enter a valid website or profile URL.';
    }
    return null;
  } catch {
    return 'Enter a valid website or profile URL.';
  }
}

/**
 * Builds a TitleMetadata snapshot for a NEW screenplay from WriterDetails.
 * Never mutates existing projects; copies values verbatim without transliteration.
 */
export function buildTitlePageMetadataFromWriter(
  writer: WriterDetails,
  year: number = new Date().getFullYear()
): Partial<TitleMetadata> {
  if (!writer.autoFill) {
    return {};
  }

  const author = writer.titlePage.writtenBy ? writer.fullName.trim() : '';

  const basedOnParts: string[] = [];
  if (writer.titlePage.professionalTitle && writer.professionalTitle.trim()) {
    basedOnParts.push(writer.professionalTitle.trim());
  }
  if (writer.titlePage.company && writer.company.trim()) {
    basedOnParts.push(writer.company.trim());
  }

  const contactLines: string[] = [];
  if (writer.titlePage.email && writer.email.trim() && !validateWriterEmail(writer.email)) {
    contactLines.push(writer.email.trim());
  }
  if (writer.titlePage.phone && writer.phone.trim() && !validateWriterPhone(writer.phone)) {
    contactLines.push(writer.phone.trim());
  }
  if (writer.titlePage.address) {
    const street = writer.address.street.trim();
    const cityState = [writer.address.city.trim(), writer.address.state.trim()].filter(Boolean).join(', ');
    const postalCountry = [writer.address.postal.trim(), writer.address.country.trim()].filter(Boolean).join(' ');
    if (street) contactLines.push(street);
    if (cityState) contactLines.push(cityState);
    if (postalCountry) contactLines.push(postalCountry);
  }
  if (writer.titlePage.registration && writer.registration.trim()) {
    contactLines.push(`Reg. ${writer.registration.trim()}`);
  }

  const rights =
    writer.titlePage.copyright && writer.fullName.trim()
      ? `© ${year} ${writer.fullName.trim()}`
      : writer.titlePage.copyright
      ? `© ${year}`
      : '';

  return {
    author,
    basedOn: basedOnParts.join(' · '),
    contact: contactLines.join('\n'),
    rights,
  };
}
