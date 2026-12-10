import React, { useState, useEffect } from 'react';
import { Play, Square, AlertTriangle, Download, Trash2, Copy, CheckCircle } from 'lucide-react';
import {
  globalDiagnosticRecorder,
  DiagnosticSession,
} from '../../core/diagnostics/diagnosticRecorder';
import { globalUserDict } from '../../core/transliteration/defaultEngine';

export const DiagnosticsSection: React.FC = () => {
  const [session, setSession] = useState<DiagnosticSession | null>(() => globalDiagnosticRecorder.getSession());
  const [isRecording, setIsRecording] = useState<boolean>(() => globalDiagnosticRecorder.isRecording());
  const [issueNote, setIssueNote] = useState('');
  const [activeTab, setActiveTab] = useState<'timeline' | 'preview_report' | 'preview_fixtures' | 'preview_json'>('timeline');
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const refreshState = () => {
    setSession(globalDiagnosticRecorder.getSession());
    setIsRecording(globalDiagnosticRecorder.isRecording());
  };

  useEffect(() => {
    refreshState();
  }, []);

  const handleStartRecording = () => {
    const prefs = globalUserDict.getAllPreferences();
    globalDiagnosticRecorder.startRecording(prefs);
    refreshState();
  };

  const handleStopRecording = () => {
    globalDiagnosticRecorder.stopRecording();
    refreshState();
  };

  const handleMarkIssue = () => {
    const note = issueNote.trim() || 'Unspecified transliteration failure';
    globalDiagnosticRecorder.markIssue(note);
    setIssueNote('');
    refreshState();
  };

  const triggerDownload = (content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleCopy = async (content: string, label: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setCopyFeedback(`Copied ${label}`);
      setTimeout(() => setCopyFeedback(null), 2000);
    } catch {
      setCopyFeedback('Copy failed');
    }
  };

  const events = session?.events || [];
  const markedIssues = session?.markedIssues || [];

  return (
    <div>
      <p className="st-row__desc mb-4" style={{ fontSize: 'var(--text-sm)' }}>
        Offline transliteration diagnostic &amp; test session recorder. All diagnostic data stays local unless you explicitly export it.
      </p>

      {/* Controls */}
      <section className="st-section" aria-label="Diagnostic controls">
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b" style={{ borderColor: 'var(--line-separator)' }}>
          <div className="flex items-center gap-2">
            {!isRecording ? (
              <button type="button" className="ds-btn ds-btn--primary flex items-center gap-1.5" onClick={handleStartRecording}>
                <Play size={13} />
                <span>Start Recording</span>
              </button>
            ) : (
              <button type="button" className="ds-btn flex items-center gap-1.5" onClick={handleStopRecording}>
                <Square size={13} />
                <span>Stop Recording</span>
              </button>
            )}

            <button
              type="button"
              className="ds-btn flex items-center gap-1.5"
              disabled={!session || events.length === 0}
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 size={13} />
              <span>Clear</span>
            </button>
          </div>

          <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>
            {isRecording ? 'Recording active' : 'Idle'} · {events.length} event(s) · {markedIssues.length} issue(s)
          </div>
        </div>

        {confirmClear && (
          <div
            role="alert"
            className="mt-3 p-3 rounded flex items-center justify-between gap-3"
            style={{ background: 'var(--surface-panel)', border: '1px solid var(--line-edge)' }}
          >
            <span className="text-xs" style={{ color: 'var(--text-primary)' }}>
              Delete all recorded diagnostic session data? This cannot be undone.
            </span>
            <div className="flex items-center gap-2">
              <button type="button" className="ds-btn" onClick={() => setConfirmClear(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="ds-btn ds-btn--primary"
                onClick={() => {
                  globalDiagnosticRecorder.clearSession();
                  setConfirmClear(false);
                  refreshState();
                }}
              >
                Delete session
              </button>
            </div>
          </div>
        )}

        {/* Mark Issue */}
        <div className="flex items-center gap-2 mt-3">
          <input
            type="text"
            className="st-input flex-1"
            placeholder="Describe a transliteration issue to mark at the current timestamp…"
            value={issueNote}
            onChange={(e) => setIssueNote(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') handleMarkIssue();
            }}
          />
          <button type="button" className="ds-btn flex items-center gap-1.5" onClick={handleMarkIssue}>
            <AlertTriangle size={13} />
            <span>Mark Issue</span>
          </button>
        </div>
      </section>

      {/* Tabs */}
      <section className="st-section">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div className="ds-seg" role="tablist">
            {(
              [
                ['timeline', `Timeline (${events.length})`],
                ['preview_report', 'Markdown Report'],
                ['preview_fixtures', 'Vitest Fixtures'],
                ['preview_json', 'Raw JSON'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={activeTab === id}
                className="ds-seg__item"
                onClick={() => setActiveTab(id)}
              >
                {label}
              </button>
            ))}
          </div>

          {session && (
            <div className="flex items-center gap-1.5">
              {copyFeedback && (
                <span className="text-xs flex items-center gap-1" style={{ color: '#34d399' }}>
                  <CheckCircle size={12} /> {copyFeedback}
                </span>
              )}
              <button
                type="button"
                className="ds-btn flex items-center gap-1"
                onClick={() =>
                  triggerDownload(globalDiagnosticRecorder.exportReportMarkdown(), 'akhar-diagnostic-report.md', 'text/markdown')
                }
              >
                <Download size={12} /> Report
              </button>
              <button
                type="button"
                className="ds-btn flex items-center gap-1"
                onClick={() =>
                  triggerDownload(globalDiagnosticRecorder.exportSessionJSON(), 'akhar-diagnostic-session.json', 'application/json')
                }
              >
                <Download size={12} /> JSON
              </button>
            </div>
          )}
        </div>

        <div
          className="rounded p-3 overflow-y-auto font-mono text-xs"
          style={{
            background: 'var(--surface-sunken)',
            border: '1px solid var(--line-separator)',
            maxHeight: '300px',
            color: 'var(--text-secondary)',
          }}
        >
          {activeTab === 'timeline' && (
            events.length === 0 ? (
              <div>No diagnostic events recorded yet. Start recording and type in the editor to capture transliteration telemetry.</div>
            ) : (
              <div className="space-y-1.5">
                {events.slice(-100).map((ev, idx) => (
                  <div key={idx} className="pb-1 border-b" style={{ borderColor: 'var(--line-separator)' }}>
                    <span style={{ color: 'var(--text-disabled)' }}>[{ev.isoTime}]</span>{' '}
                    <strong style={{ color: 'var(--text-primary)' }}>{ev.eventType}</strong>{' '}
                    <span>{JSON.stringify(ev)}</span>
                  </div>
                ))}
              </div>
            )
          )}

          {activeTab === 'preview_report' && (
            <div>
              <div className="flex justify-end mb-2">
                <button
                  type="button"
                  className="ds-btn flex items-center gap-1"
                  onClick={() => handleCopy(globalDiagnosticRecorder.exportReportMarkdown(), 'Markdown report')}
                >
                  <Copy size={12} /> Copy
                </button>
              </div>
              <pre className="whitespace-pre-wrap">{globalDiagnosticRecorder.exportReportMarkdown()}</pre>
            </div>
          )}

          {activeTab === 'preview_fixtures' && (
            <div>
              <div className="flex justify-end mb-2">
                <button
                  type="button"
                  className="ds-btn flex items-center gap-1"
                  onClick={() => handleCopy(globalDiagnosticRecorder.exportRegressionFixturesJSON(), 'Vitest fixtures')}
                >
                  <Copy size={12} /> Copy
                </button>
              </div>
              <pre className="whitespace-pre-wrap">{globalDiagnosticRecorder.exportRegressionFixturesJSON()}</pre>
            </div>
          )}

          {activeTab === 'preview_json' && (
            <div>
              <div className="flex justify-end mb-2">
                <button
                  type="button"
                  className="ds-btn flex items-center gap-1"
                  onClick={() => handleCopy(globalDiagnosticRecorder.exportSessionJSON(), 'JSON bundle')}
                >
                  <Copy size={12} /> Copy
                </button>
              </div>
              <pre className="whitespace-pre-wrap">{globalDiagnosticRecorder.exportSessionJSON()}</pre>
            </div>
          )}
        </div>
      </section>
    </div>
  );
};
