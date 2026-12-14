# Beehive Database Management

A CloudPixel product: a desktop environment for managing databases on Windows 10 and 11.

**Status: 0.1.0, early development. Not a release.**

![Home](docs/screenshots/01-home.png)
![SQL editor](docs/screenshots/04-sql-editor.png)
![Data viewer](docs/screenshots/03-data-viewer.png)
![ER diagram](docs/screenshots/05-er-diagram.png)

## Works today
- **Databases:** SQLite, PostgreSQL, MariaDB and MySQL (MySQL is written but not yet tested against a MySQL server); JSON and Excel files you can query and edit with SQL or in the data grid
- **Query suggestions:** tables, columns with types, aliases, functions, snippets, join conditions from foreign keys, and grey inline completion from your query history
- **Connections:** create, edit, duplicate, delete, test, folders, colors, favorites; several at once
- **Explorer:** schemas, tables, views, columns, indexes, foreign keys
- **SQL editor:** tabs, highlighting, schema autocomplete, formatting, run selection or script, cancel, manual transactions, confirmation before destructive statements
- **Data viewer:** server-side pagination, sort, filter, hide/resize columns, edit/insert/delete in one transaction, copy rows
- **Table management:** create, rename and delete tables; columns, indexes, foreign keys and constraints, with the SQL shown before it runs (SQLite supports fewer changes)
- **Import and export:** export tables to CSV, JSON, Excel, SQL or XML and query results to CSV, JSON, Excel or XML; import CSV, TSV, JSON or Excel with preview and column mapping, all or nothing
- **Backup and restore:** SQLite built in; PostgreSQL, MySQL and MariaDB through the vendor dump tools installed on the computer
- **ER diagrams:** relationships per schema, drag, zoom, search, SVG export
- **Also:** query history and favorites, honeycomb home screen, command palette (Ctrl+K), record inspector, dark (default)/light/system themes, settings
- **Security:** passwords in Windows Credential Manager; no network port; provider files hash-checked before loading

## Not built yet
SQL Server, CockroachDB, DuckDB, Oracle, MongoDB and Redis; Parquet; editing the schema from the diagram; scheduled backups; migrations; monitoring and profiler; users and roles; SSH tunnels; advanced connection parameters; split views; custom installer; release automation; linting.

## Install
Download the `Beehive-Portable-Windows-x64` artifact from a successful **Beehive Database Management** run, unzip it and run `Beehive.exe`. It needs the Microsoft Edge WebView2 runtime (included in Windows 11 and most Windows 10 installs). The build is unsigned, so SmartScreen will warn.

IBM Plex fonts (SIL Open Font License) and Lucide icons (ISC) are bundled.

## Develop
Needs Node 22.16+, pnpm 10, Rust stable and the [Tauri prerequisites](https://tauri.app/start/prerequisites/).

    pnpm install
    pnpm typecheck
    pnpm test                                      # server tests need BEEHIVE_PG_PASSWORD, BEEHIVE_MARIADB_PASSWORD or BEEHIVE_MYSQL_PASSWORD
    node scripts/prepare-sidecar.mjs
    pnpm --filter @beehive/desktop tauri dev
