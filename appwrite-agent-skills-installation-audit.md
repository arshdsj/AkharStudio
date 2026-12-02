# Appwrite Agent Skills Installation Audit

**Project:** `akhar-studio` (`/Users/arshdsj/Code/Punjabi Script Writer`)  
**Antigravity Version:** `2.36.0`  
**Installation Scope:** Project-level (`.agents/skills/`)  
**Status:** Installed and verified (zero source code, `package.json`, lockfile, or Appwrite API mutations performed)

---

## 1. Repository Appwrite SDK & CLI Inspection

| Component | Detected Package / Tool | Version / Usage | Locations |
|---|---|---|---|
| **Client SDK** | `appwrite` | `^29.4.0` (TypeScript, ESM) | `package.json`, `src/core/appwrite/client.ts` |
| **Server / Admin SDK** | `node-appwrite` | `^32.1.0` (TypeScript & Node.js ESM) | `package.json`, `src/main/cloud/AppwriteCloudManager.ts`, `src/main/cloud/AppwriteSyncManager.ts`, `scripts/appwrite-provision.mjs`, `scripts/appwrite-migrate-row-permissions.mjs`, `appwrite/functions/commit-gatekeeper/package.json`, `appwrite/functions/commit-gatekeeper/src/main.js` |
| **Appwrite CLI** | `appwrite` | Not currently installed globally (`appwrite not found`) | Planned for function deployment/CLI workflows |

---

## 2. Official Appwrite Skills Catalog (`npx skills add appwrite/skills --list`)

The repository `https://github.com/appwrite/skills.git` exposes **16** skills:
- **Relevant & Selected (2):**
  1. `appwrite-typescript` — TypeScript/JavaScript SDK skill (browser `appwrite`, server-side Node.js `node-appwrite`, auth, TablesDB queries, storage, functions).
  2. `appwrite-cli` — Appwrite CLI skill (`appwrite.config.json` vs `appwrite client`, pull/push, function/site deployments & variables, regional endpoints, CI auth).
- **Excluded (14):** `appwrite-dart`, `appwrite-dotnet`, `appwrite-go`, `appwrite-kotlin`, `appwrite-php`, `appwrite-python`, `appwrite-ruby`, `appwrite-rust`, `appwrite-swift`, and the 5 GitHub PR review skills (`appwrite-review-learn`, `appwrite-review-loop`, `appwrite-review-setup`, `appwrite-review-status`, `appwrite-review-threads`).

---

## 3. Antigravity 2.36.0 Compatibility & Scope Choice

- **Compatibility Confirmed:** Antigravity `2.36.0` (`agy-customizations`) automatically discovers workspace-scoped skills at `<workspace>/.agents/skills/*/SKILL.md` with highest precedence over global (`~/.gemini/config/skills/`) and built-in skills.
- **Project-Level Over Global:** Project-level installation (`.agents/skills/`) was used so the Appwrite TypeScript and CLI skills travel with the `akhar-studio` workspace without polluting unrelated projects or existing global skills (`~/.gemini/config/skills/agent-browser`, `~/.gemini/config/skills/impeccable`).
- **Symlink vs. Copy Behavior:** Default `npx skills add` symlink mode was used (`--copy` was omitted). Because `.agents/skills/` is Antigravity's canonical universal directory, the `skills` CLI installed the two skill directories directly into `.agents/skills/` without needing secondary agent symlinks.

---

## 4. Installation Command & Verification

**Command Executed:**
```bash
npx --yes skills add appwrite/skills --agent antigravity --skill appwrite-typescript appwrite-cli -y
```

**Installed Paths & Discovery Verification:**
- `.agents/skills/appwrite-cli/SKILL.md` (`16,635` bytes, valid YAML frontmatter `name: appwrite-cli`)
- `.agents/skills/appwrite-typescript/SKILL.md` (`26,063` bytes, valid YAML frontmatter `name: appwrite-typescript`)
- `npx --yes skills list` confirms both skills are registered as Project Skills for `Antigravity` from `appwrite/skills`.

---

## 5. Safety & Preservation Checks

- **Global skills preserved:** `~/.gemini/config/skills/agent-browser` and `~/.gemini/config/skills/impeccable` untouched.
- **MCP config preserved:** `~/.gemini/config/mcp_config.json` untouched.
- **Repo files preserved:** No edits to `package.json`, `package-lock.json`, `src/`, `scripts/`, or `appwrite/`.
- **No Appwrite mutations:** `appwrite init`, `appwrite zero`, and all Appwrite API calls were avoided.
