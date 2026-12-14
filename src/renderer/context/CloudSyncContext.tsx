/**
 * CloudSyncContext.tsx - React Context for Single-User Cloud Synchronisation
 * Baseline: Phase 4 Single-User Cloud Synchronisation
 */

import React, { createContext, useContext, useState, useEffect, useCallback, ReactNode } from 'react';
import {
  CloudSyncStatusReport,
  SyncConflict,
  InitialSyncOverview,
  ConflictResolutionChoice,
} from '../../types/sync';
import { useCloudAuth } from './CloudAuthContext';

export interface CloudSyncContextValue {
  status: CloudSyncStatusReport;
  conflicts: SyncConflict[];
  activeConflict: SyncConflict | null;
  isInitialSyncModalOpen: boolean;
  isConflictModalOpen: boolean;
  toggleSync: (enabled: boolean) => Promise<void>;
  triggerSyncNow: () => Promise<void>;
  getInitialComparison: () => Promise<InitialSyncOverview | null>;
  performInitialSync: (options: {
    uploadLocalIds?: string[];
    downloadCloudIds?: string[];
  }) => Promise<{ uploaded: number; downloaded: number; errors: string[] }>;
  resolveConflict: (
    conflictId: string,
    choice: ConflictResolutionChoice
  ) => Promise<{ success: boolean; queuedForUpload?: boolean; code?: string; error?: string }>;
  openInitialSyncModal: () => void;
  closeInitialSyncModal: () => void;
  openConflictModal: (conflict?: SyncConflict) => void;
  closeConflictModal: () => void;
}

const defaultStatus: CloudSyncStatusReport = {
  isEnabled: false,
  isSyncing: false,
  isOffline: false,
  deviceId: '',
  lastSyncedAt: null,
  pendingCount: 0,
  conflictCount: 0,
  lastError: null,
};

const defaultCloudSyncContext: CloudSyncContextValue = {
  status: defaultStatus,
  conflicts: [],
  activeConflict: null,
  isInitialSyncModalOpen: false,
  isConflictModalOpen: false,
  toggleSync: async () => {},
  triggerSyncNow: async () => {},
  getInitialComparison: async () => null,
  performInitialSync: async () => ({ uploaded: 0, downloaded: 0, errors: [] }),
  resolveConflict: async () => ({ success: false, error: 'Cloud sync is not available.' }),
  openInitialSyncModal: () => {},
  closeInitialSyncModal: () => {},
  openConflictModal: () => {},
  closeConflictModal: () => {},
};

const CloudSyncContext = createContext<CloudSyncContextValue>(defaultCloudSyncContext);

export const useCloudSync = (): CloudSyncContextValue => useContext(CloudSyncContext);

export const CloudSyncProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { authState, capabilities } = useCloudAuth();
  const supportsCloudSync = capabilities?.supportsCloudSync ?? capabilities?.providerId !== 'cloudflare';
  const [status, setStatus] = useState<CloudSyncStatusReport>(defaultStatus);
  const [conflicts, setConflicts] = useState<SyncConflict[]>([]);
  const [activeConflict, setActiveConflict] = useState<SyncConflict | null>(null);
  const [isInitialSyncModalOpen, setIsInitialSyncModalOpen] = useState(false);
  const [isConflictModalOpen, setIsConflictModalOpen] = useState(false);

  // Refresh status and conflicts from main process
  const refreshStatus = useCallback(async () => {
    if (!supportsCloudSync) {
      setStatus(defaultStatus);
      setConflicts([]);
      return;
    }
    if (!window.electronAPI?.syncGetStatus) return;
    try {
      const rep = await window.electronAPI.syncGetStatus();
      setStatus(rep);
      const confs = await window.electronAPI.syncGetConflicts();
      setConflicts(confs || []);
    } catch {
      // ignore
    }
  }, [supportsCloudSync]);

  // Listen to main process real-time status and conflict broadcasts
  useEffect(() => {
    refreshStatus();

    const unsubStatus = window.electronAPI?.onSyncStatusChanged?.((newStatus) => {
      setStatus(newStatus);
    });

    const unsubConflict = window.electronAPI?.onSyncConflictDetected?.((conflict) => {
      setConflicts((prev) => [conflict, ...prev.filter((c) => c.id !== conflict.id)]);
      setActiveConflict(conflict);
      setIsConflictModalOpen(true);
    });

    return () => {
      if (unsubStatus) unsubStatus();
      if (unsubConflict) unsubConflict();
    };
  }, [refreshStatus]);

  // Forward browser/OS network connectivity transitions to main-process sync lifecycle
  useEffect(() => {
    if (typeof window === 'undefined' || !window.electronAPI?.syncNotifyNetworkStatus) {
      return;
    }
    const handleOnline = () => {
      void window.electronAPI?.syncNotifyNetworkStatus?.(true);
    };
    const handleOffline = () => {
      void window.electronAPI?.syncNotifyNetworkStatus?.(false);
    };
    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, []);

  // When auth state changes, re-fetch status & conflicts for the active actor
  useEffect(() => {
    if (authState !== 'restoring') {
      refreshStatus();
    }
  }, [authState, refreshStatus]);

  const toggleSync = async (enabled: boolean) => {
    if (!supportsCloudSync || !window.electronAPI?.syncToggle) return;
    const newStatus = await window.electronAPI.syncToggle(enabled);
    setStatus(newStatus);
    refreshStatus();
  };

  const triggerSyncNow = async () => {
    if (!supportsCloudSync || !window.electronAPI?.syncTriggerNow) return;
    await window.electronAPI.syncTriggerNow();
    refreshStatus();
  };

  const getInitialComparison = async (): Promise<InitialSyncOverview | null> => {
    if (!supportsCloudSync || !window.electronAPI?.syncGetInitialComparison) return null;
    try {
      return await window.electronAPI.syncGetInitialComparison();
    } catch (err) {
      console.error('[CloudSyncContext] Comparison failed:', err);
      return null;
    }
  };

  const performInitialSync = async (options: {
    uploadLocalIds?: string[];
    downloadCloudIds?: string[];
  }) => {
    if (!supportsCloudSync) {
      return { uploaded: 0, downloaded: 0, errors: ['Cloud synchronization is not supported by this provider.'] };
    }
    if (!window.electronAPI?.syncPerformInitialSync) {
      return { uploaded: 0, downloaded: 0, errors: ['API unavailable'] };
    }
    const result = await window.electronAPI.syncPerformInitialSync(options);
    refreshStatus();
    return result;
  };

  const resolveConflict = async (
    conflictId: string,
    choice: ConflictResolutionChoice
  ): Promise<{ success: boolean; queuedForUpload?: boolean; code?: string; error?: string }> => {
    if (!supportsCloudSync || !window.electronAPI?.syncResolveConflict) {
      return { success: false, error: 'Cloud synchronization is unavailable.' };
    }
    try {
      const res = await window.electronAPI.syncResolveConflict(conflictId, choice);
      if (res.success) {
        setConflicts((prev) => prev.filter((c) => c.id !== conflictId));
        if (activeConflict?.id === conflictId) {
          setActiveConflict(null);
          setIsConflictModalOpen(false);
        }
        await refreshStatus();
        return res;
      }
      await refreshStatus();
      return {
        success: false,
        code: (res as any).code,
        error: res.error || 'Failed to resolve conflict. Please try again.',
      };
    } catch (err: any) {
      return {
        success: false,
        error: err?.message || 'Failed to resolve conflict due to an unexpected error.',
      };
    }
  };

  const openInitialSyncModal = () => {
    if (!supportsCloudSync) return;
    setIsInitialSyncModalOpen(true);
  };
  const closeInitialSyncModal = () => setIsInitialSyncModalOpen(false);

  const openConflictModal = (conflict?: SyncConflict) => {
    if (!supportsCloudSync) return;
    if (conflict) {
      setActiveConflict(conflict);
    } else if (conflicts.length > 0) {
      setActiveConflict(conflicts[0]);
    }
    setIsConflictModalOpen(true);
  };

  const closeConflictModal = () => {
    setIsConflictModalOpen(false);
    setActiveConflict(null);
  };

  return (
    <CloudSyncContext.Provider
      value={{
        status,
        conflicts,
        activeConflict,
        isInitialSyncModalOpen,
        isConflictModalOpen,
        toggleSync,
        triggerSyncNow,
        getInitialComparison,
        performInitialSync,
        resolveConflict,
        openInitialSyncModal,
        closeInitialSyncModal,
        openConflictModal,
        closeConflictModal,
      }}
    >
      {children}
    </CloudSyncContext.Provider>
  );
};
