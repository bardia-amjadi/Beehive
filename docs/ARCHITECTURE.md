# Architecture

    React UI -> Tauri command `rpc` -> Rust shell -> JSON lines over stdio -> Node sidecar -> provider -> database

| Path | Role |
|---|---|
| packages/contracts | Types shared by UI, backend and providers |
| packages/database-core | Provider contract, paginated browse and row-edit SQL, errors |
| providers/* | One folder per database, built into separate hashed components |
| apps/desktop/backend | RPC service, connection and history store (SQLite), component registry |
| apps/desktop/src-tauri | Window, credential storage, sidecar lifecycle |
| apps/desktop/src | Interface |
| apps/installer | Windows installer and uninstaller |

## Decisions
- **stdio, not HTTP:** nothing else on the machine can reach the backend. SSH tunnels open a local port while connected.
- **Passwords:** the UI sends one once when saving. Rust stores it in Credential Manager and injects it on connect.
- **SQLite in a child process:** `node:sqlite` is synchronous; cancel kills the process, which rolls back its transaction.
- **PostgreSQL values as text:** no precision loss for bigint and numeric.
- **Bounded results:** rows beyond the limit are discarded as they arrive.
- **Fewer packages than the suggested layout:** connection management, query execution and the registry live in the backend until a second consumer needs them.
