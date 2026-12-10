import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { I18nProvider } from './context/I18nContext';
import './index.css';
// Phase 2: Run non-blocking Appwrite connectivity check through main-process IPC
if (typeof window !== 'undefined' && window.electronAPI?.cloudPing) {
  window.electronAPI.cloudPing()
    .then((result) => {
      if (result.success) {
        console.log(
          `%c[Appwrite Cloud IPC] Connected successfully! Ping response: ${result.message} (${result.durationMs}ms)`,
          'color: #10b981; font-weight: bold;'
        );
      } else {
        console.warn(
          `%c[Appwrite Cloud IPC] Connectivity check failed (${result.durationMs}ms): ${result.error}`,
          'color: #f59e0b; font-weight: bold;'
        );
      }
    })
    .catch((err) => {
      console.error('[Appwrite Cloud IPC] Unexpected error during connectivity test:', err);
    });
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <I18nProvider>
        <App />
      </I18nProvider>
    </ErrorBoundary>
  </React.StrictMode>
);
