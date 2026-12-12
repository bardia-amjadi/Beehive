# Beehive Database Management

A CloudPixel product: a desktop environment for managing databases on Windows 10 and 11.

**Status: 0.1.0, early development. Not a release.**

## Works today
- **Databases:** SQLite and PostgreSQL
- **Connections:** create, edit, duplicate, delete, test, folders, colors, favorites; several at once
- **Explorer:** schemas, tables, views, columns, indexes, foreign keys
- **SQL editor:** tabs, highlighting, schema autocomplete, formatting, run selection or script, cancel, manual transactions, confirmation before destructive statements
- **Data viewer:** server-side pagination, sort, filter, hide/resize columns, edit/insert/delete in one transaction, copy rows
- **Also:** query history and favorites, dark/light/system themes, settings
- **Security:** passwords in Windows Credential Manager; no network port; provider files hash-checked before loading

## Not built yet
MySQL, MariaDB, SQL Server, CockroachDB, DuckDB, Oracle, MongoDB, Redis, JSON and Excel sources; table/index designer; import/export; backup/restore; migrations; ER diagrams; monitoring and profiler; users and roles; SSH tunnels; advanced connection parameters; split views; custom installer; release automation; linting.

## Install
Download the `Beehive-Portable-Windows-x64` artifact from a successful **Beehive Database Management** run, unzip it and run `Beehive.exe`. It needs the Microsoft Edge WebView2 runtime (included in Windows 11 and most Windows 10 installs). The build is unsigned, so SmartScreen will warn.

## Develop
Needs Node 22.16+, pnpm 10, Rust stable and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

    pnpm install
    pnpm typecheck
    pnpm test                                      # PostgreSQL tests need BEEHIVE_PG_PASSWORD
    node scripts/prepare-sidecar.mjs
    pnpm --filter @beehive/desktop tauri dev
