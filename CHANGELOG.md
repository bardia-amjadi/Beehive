# Changelog

## 0.1.0
### New features
- New sources: CockroachDB, TiDB and Amazon Redshift (through the PostgreSQL and MySQL drivers, untested against the real products), Redis (browse and edit keys, run commands), editable CSV/TSV and Parquet files.
- Custom installer and uninstaller: choose databases and folder, per-user install, no administrator rights.
- SSH tunnels with server fingerprint checking, and SSL/TLS verification modes with certificate files.
- Microsoft SQL Server provider.
- Automatic GitHub releases with a version file and checksums.
- Production safety: environment labels and enforced read-only connections.
- Query plan viewer.
- Update check on start.
- Context-aware query suggestions and history completion.
- JSON and Excel files can be edited.
- SQLite and PostgreSQL providers, connection manager, database explorer, SQL editor, data viewer,
  query history, themes and settings, Windows portable build workflow.
- MariaDB and MySQL providers.
- Table, column, index, foreign key and constraint management.
- Import (CSV, TSV, JSON, Excel) and export (CSV, JSON, Excel, SQL, XML).
- ER diagrams with SVG export.
- Backup and restore.
- JSON and Excel files as data sources.

### Bug fixes
- Long numbers in JSON imports are no longer rounded.

### Improvements
- Redesigned interface: honeycomb home, activity rail, command palette, record inspector, full-page history and settings.
