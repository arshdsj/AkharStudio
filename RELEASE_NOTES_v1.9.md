# AkharStudio v1.9 Release Notes

Desktop-first, local-first Punjabi screenplay editor.

---

### What's New in v1.9:

#### 1. Local-First Database Preservation & Account Sync Safeguards
* **Zero-Loss Sign-In Reconciliation**: Local screenplays created while signed out (`owner_id IS NULL`) are preserved on sign-in, automatically uploaded to the authenticated account, verified against Appwrite, and claimed locally only after confirmed transfer.
* **Resumable & Idempotent Initial Sync**: Interrupted initial syncs (e.g., mid-batch network drop) resume cleanly on reconnect without duplicating or losing documents.
* **Strict Account Isolation**: Signing out preserves all local database records while hiding account-scoped cloud projects; switching between accounts enforces strict SQLite and sync-queue isolation.
* **Conflict Detection & Recovery**: Concurrent edits across devices preserve both versions in `cloud_conflicts` for explicit user resolution without silent overwrites.

#### 2. Scene Management, Character Highlighting & Dictionary Persistence
* **Unified Sidebar & Scene Panel**: Redesigned left sidebar with dedicated Scenes, Tools, and Settings tabs, scene search/reordering, character color-highlighting, and custom transliteration dictionary management.
* **Per-Character PDF Highlight Colors**: Unified PDF export preserves per-character highlight colors across dialogue and parentheticals.
* **Expanded Punjabi Spelling Corrections**: Added new Gurmukhi spelling correction entries and dictionary persistence hardening.

#### 3. UI/UX, Accessibility & Stability Improvements
* **Refined Welcome Screen & Modals**: Streamlined project library, account authentication modal (with password confirmation and human verification), initial sync manager, and export modal.
* **IPC & Session Security Hardening**: Strict sender frame validation, `safeStorage` encrypted session envelopes (`ENC2`), and crash-safe WAL recovery.

---

### Migration & Compatibility Notes
* Existing local SQLite databases (including pre-v1.9 schemas) upgrade automatically via idempotent transactional migrations without losing projects, drafts, or custom dictionary entries.
* Known limitations: Windows installer builds are generated via GitHub Actions `windows-latest` runner when releasing from macOS; macOS builds are unsigned unless Developer ID certificates are configured.
