/**
 * tabStorage.ts - Persistence for open project tabs, tab order, active tab,
 * and per-project active version, scroll position, and zoom across restarts.
 */

const STORAGE_KEY = 'akhar_open_tabs_v1';

export interface PerProjectTabState {
  activeDraftId?: string;
  scrollTop?: number;
  zoom?: number;
}

export interface PersistedTabsState {
  openProjectIds: string[];
  activeProjectId: string | null;
  perProjectState: Record<string, PerProjectTabState>;
}

const DEFAULT_STATE: PersistedTabsState = {
  openProjectIds: [],
  activeProjectId: null,
  perProjectState: {},
};

export function loadPersistedTabsState(): PersistedTabsState {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_STATE };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_STATE };
    const openProjectIds = Array.isArray(parsed.openProjectIds)
      ? parsed.openProjectIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
      : [];
    const activeProjectId =
      typeof parsed.activeProjectId === 'string' && openProjectIds.includes(parsed.activeProjectId)
        ? parsed.activeProjectId
        : openProjectIds[0] ?? null;
    const perProjectState =
      parsed.perProjectState && typeof parsed.perProjectState === 'object'
        ? parsed.perProjectState
        : {};
    return { openProjectIds, activeProjectId, perProjectState };
  } catch {
    return { ...DEFAULT_STATE };
  }
}

export function savePersistedTabsState(state: PersistedTabsState): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}
