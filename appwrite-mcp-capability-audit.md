# Appwrite MCP Capability & Permission Audit (Phase MCP-2)

**Target Production Project:** `6b07d492000e1f198c79` (`Akhar Studio`, region `sgp`)  
**Target Database:** `akhar-main` (`Akhar Studio Database`, type `tablesdb`)  
**Target Function:** `commit-gatekeeper`  
**Audit Mode:** Strictly read-only (zero mutating calls invoked; no secrets or OAuth tokens exposed)

---

## Final Verdict

**PARTIALLY SUFFICIENT**

The official hosted Appwrite MCP server (`https://mcp.appwrite.io/`) provides full read-only inspection across projects, TablesDB, Functions, deployments, execution logs, environment variables, and API key metadata, and exposes REST wrappers for Function creation, configuration, variable management, and deployment activation. However, because it is a **remote hosted HTTP server**, it **cannot directly read local filesystem paths** to package and upload a local Function archive (`commit-gatekeeper`), making local CLI/script deployment safer and more reliable for code packaging and upload.

---

## A. Enabled MCP Tools Enumeration

> **Note on Tool Count:** Antigravity's UI reports **7** enabled items for the `appwrite` server; the local MCP schema directory (`/Users/arshdsj/.gemini/antigravity/mcp/appwrite/`) exposes **6** callable JSON tool schemas alongside `instructions.md` (which accounts for the 7th item or an internal server-side entry).

| # | Exact Tool Name | Description | Input Parameters | Supported Operations | Can Mutate Resources? | Additional Permissions Required? |
|---|---|---|---|---|---|---|
| 1 | `appwrite_get_context` | Adaptive Appwrite account/project context summary, including available projects, environments, and per-project service totals/samples. | `project_id`, `organization_id`, `environment_id`, `include_services` (bool), `service_detail` (`totals` \| `samples`), `sample_limit` (1–25) | Account, organization, project, environment, and service count/sample discovery | **No** (Read-only) | Uses existing OAuth console session |
| 2 | `appwrite_search_tools` | Natural-language search over the hidden Appwrite operator tool catalog (`appwrite://operator/catalog`). | `query` (required), `service_hints`, `argument_hints`, `include_mutating` (bool), `limit` (1–20) | Catalog discovery; returns parameter schemas and designates `appwrite_call_tool` vs `appwrite_call_write_tool` | **No** (Read-only catalog search) | None |
| 3 | `appwrite_call_tool` | Executes a read-only (`class=read`) hidden Appwrite tool (`list` / `get` operations) against the Appwrite REST API. | `tool_name` (required), `arguments`, `project_id`, `organization_id`, `environment_id`, `reveal_secrets` (bool, default `false`) | Any `class=read` REST operation (projects, TablesDB, rows, functions, deployments, executions, variables, keys, etc.) | **No** (Restricted to `class=read` catalog tools) | Target project/org OAuth scope; `reveal_secrets=true` unmasks secret fields |
| 4 | `appwrite_call_write_tool` | Executes a mutating (`create`, `update`, `delete`, `upsert`, etc.) hidden Appwrite tool against the Appwrite REST API. | `tool_name` (required), `reason` (required, max 256 chars), `confirm_write` (bool, required `true`), `arguments`, `project_id`, `organization_id`, `environment_id`, `reveal_secrets` | Any mutating REST operation (create/update/delete functions, variables, deployments, DBs, rows, API keys) | **Yes** (Full write/delete capability) | Requires `confirm_write=true`, audit `reason`, and matching write OAuth scopes |
| 5 | `appwrite_search_docs` | Searches official Appwrite documentation and returns relevant pages. | `query` (required), `limit` (1–10) | Documentation lookup (databases, auth, functions, sites, etc.) | **No** (Read-only) | None (no project/credentials required) |
| 6 | `appwrite_show` | Renders interactive Appwrite views in chat (`table`, `deployment`, `executions`, `files`, `users`, `usage`, `analytics`). | `view` (required), `project_id`, `environment_id`, `database_id`, `table_id`, `function_id`, `site_id`, `deployment_id`, `execution_id`, `bucket_id`, `file_id`, `user_id`, `property_id`, `cursor`, `search`, `status`, `range`, `panel`, `dimension`, `event`, `prop`, `filters`, `thumbnails` | Interactive browsing of rows, deployment build logs, execution logs, files, users, usage, and analytics | **Indirectly via UI** (`view=table` lets the user edit rows; `view=users` lets the user block/verify/label users; calling the tool itself only renders the view) | Target project OAuth scope |

---

## B. Capability Mapping (Read vs. Write)

| Domain | Read-Only Operations (`appwrite_call_tool` / `appwrite_get_context` / `appwrite_show`) | Mutating Operations (`appwrite_call_write_tool`) |
|---|---|---|
| **Project Inspection** | `appwrite_get_context`, `projects_list_stages`, `projects_list_schedules`, `project_list_environments`, `project_list_platforms`, `project_list_policies`, `project_list_o_auth2_providers` | `projects_update_status`, `project_delete_passwords`, etc. |
| **Database Inspection** | `tables_db_list`, `tables_db_get`, `tables_db_get_status`, `tables_db_get_replicas`, `tables_db_list_migrations`, `tables_db_get_migration`, `tables_db_list_operations`, `tables_db_list_specifications` | `tables_db_create`, `tables_db_create_migration`, `tables_db_create_cutover`, `tables_db_create_failover` |
| **TablesDB** | `tables_db_list_tables`, `tables_db_get_table`, `tables_db_list_columns`, `tables_db_get_column`, `tables_db_list_indexes`, `tables_db_get_index` | `tables_db_create_table`, `tables_db_create_enum_column`, `tables_db_create_index`, etc. |
| **Rows** | `tables_db_list_rows`, `tables_db_get_row`, `appwrite_show(view="table")` | `tables_db_create_row`, `tables_db_create_rows`, `tables_db_create_query` (plus UI row editing in `appwrite_show`) |
| **Functions** | `functions_list`, `functions_list_templates`, `functions_get_template` | `functions_create`, `functions_update` |
| **Function Deployments** | `functions_list_deployments`, `functions_get_deployment`, `functions_get_deployment_download`, `appwrite_show(view="deployment")` | `functions_create_deployment`, `functions_create_vcs_deployment`, `functions_create_template_deployment`, `functions_create_duplicate_deployment`, `functions_update_function_deployment`, `functions_update_deployment_status` |
| **Function Environment Variables** | `functions_list_variables` (and project-level `project_list_variables`) | `functions_create_variable`, `functions_update_variable` (and `project_create_variable`) |
| **Function Execution Logs** | `functions_list_executions`, `functions_get_execution`, `appwrite_show(view="executions")` | `functions_create_execution`, `functions_delete_execution` |
| **API Key Management** | `project_list_keys`, `organization_list_project_keys`, `organization_get_project_key`, `organization_get_key`, `account_get_key`, `console_list_project_scopes` | `project_create_key`, `project_create_ephemeral_key`, `project_update_key`, `project_delete_key`, `organization_create_project_key`, `organization_create_ephemeral_project_key`, `organization_update_project_key`, `organization_delete_project_key` |

---

## C. Production Project Access Verification (Read-Only)

All checks below were executed using `appwrite_get_context` and `appwrite_call_tool` only:

1. **Connection Mode:** `oauth_console` (endpoint reported by `appwrite_get_context`: `https://cloud.appwrite.io/v1`, project region `sgp`).
2. **Production Project Confirmed:**
   - **Project ID:** `6b07d492000e1f198c79`
   - **Name:** `Akhar Studio`
   - **Status:** `active`
   - **Region:** `sgp`
   - **Service Totals:** `tablesdb: 1`, `users: 36`, `storage: 1`, `functions: 0`, `sites: 0`, `analytics: 0`, `messaging: 0`, `teams: 0`
3. **Database `akhar-main` Confirmed:**
   - `tables_db_list` and `tables_db_get(database_id="akhar-main")` succeeded.
   - **Database ID:** `akhar-main` (`Akhar Studio Database`, `type: tablesdb`, `status: ready`, `enabled: true`).
   - `tables_db_list_tables(database_id="akhar-main")` succeeded and returned `total: 4` tables (starting with `projects`).
4. **Functions Confirmed:**
   - `functions_list` on `6b07d492000e1f198c79` succeeded and returned `total: 0` (`functions: []`), confirming `commit-gatekeeper` has not yet been created in production.

---

## D. Deployment Usefulness Assessment (`commit-gatekeeper`)

| Deployment Step | Supported by MCP? | Exact Tool / Caveat |
|---|---|---|
| Create a Function | **Yes** | `appwrite_call_write_tool` → `functions_create` (`function_id`, `name`, `runtime`, `scopes`, `execute`, `timeout`, `logging`, etc.) |
| Configure runtime & entrypoint | **Yes** | `functions_create` / `functions_update` (`runtime`, `entrypoint`, `commands`) |
| Configure environment variables | **Yes** | `functions_create_variable` / `functions_update_variable` |
| Upload a deployment archive | **Partial / Impractical for local files** | `functions_create_deployment` requires `code` (`url` or inline base64 `content`). Because `mcp.appwrite.io` is a **remote hosted server**, it cannot read a local filesystem directory on your machine. `instructions.md` restricts inline base64 to "very small files". |
| Activate a deployment | **Yes** | `activate: true` in `functions_create_deployment` or `functions_update_function_deployment` |
| Inspect deployment status | **Yes** | `functions_list_deployments`, `functions_get_deployment`, or `appwrite_show(view="deployment")` |
| Retrieve execution logs | **Yes** | `functions_list_executions`, `functions_get_execution`, or `appwrite_show(view="executions")` |

---

## E. Recommended Safest Workflow for Akhar Production Rollout

### Use Local CLI / Project Scripts For:
1. **Packaging & Uploading Function Code (`commit-gatekeeper`):** Use the Appwrite CLI (`appwrite push functions` / `appwrite functions create-deployment`) or a versioned local deployment script so the local directory is tarred/gzipped and streamed directly without needing public archive URLs or inline base64 workarounds.
2. **Idempotent Schema & Provisioning Changes:** Keep schema/function provisioning in reviewed, version-controlled scripts (`scripts/`) with dry-run support and explicit diffs.
3. **Secret / Environment Variable Injection:** Load secrets from local secure env files (never committed or pasted into chat) via CLI/script rather than passing secret values through LLM tool arguments.

### Use Appwrite MCP (Read-Only) For:
1. **Pre-flight & Post-deploy Verification:** Confirm project state (`appwrite_get_context`), TablesDB tables/columns/indexes (`tables_db_list_tables`, `tables_db_get_table`), and Function existence/configuration (`functions_list`).
2. **Deployment & Execution Debugging:** Inspect deployment build status (`functions_list_deployments`, `functions_get_deployment`, `appwrite_show(view="deployment")`) and execution logs/errors (`functions_list_executions`, `functions_get_execution`, `appwrite_show(view="executions")`).
3. **Safe Schema/Data Spot-Checks:** Read-only inspection of `akhar-main` tables and rows without needing to print or handle local API keys.
