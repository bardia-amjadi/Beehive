# Database providers

A provider exports `provider: Provider` (see packages/database-core). To add one: create `providers/<id>/src/index.ts`,
add the id to `ProviderId` and to `KNOWN` in `registry.ts`, list it in `scripts/build-backend.mjs`, update the
connection dialog for its options, and add it to `tests/backend.test.mjs`.

## Current limitations
- CockroachDB, TiDB and Redshift reuse the PostgreSQL and MySQL drivers. They are untested against the real products. Backup and the query plan viewer are not offered for them, and TiDB and Redshift rely on Beehive's statement check for read-only.
- Redis shows the selected database's keys as one table (key, type, ttl, value). Strings, hashes, lists, sets and sorted sets can be edited as text or JSON; collections over 1000 elements and streams are read-only. The editor runs Redis commands, one per line; blocking commands and SELECT are refused. Keys are scanned up to 20000 at a time.
- Parquet files are rewritten whole on save. Files with dates, decimals, nested or other types Beehive cannot write back exactly open read-only.
- SQL Server has not yet been run against a real server outside the CI workflow. Backup and restore are not offered for it.
- MySQL tools cannot verify the server name through an SSH tunnel, so backup refuses that combination.
- JSON and Excel files are loaded into memory (100 MB and 50 MB at most). Each committed change is written back to the file; the first write in a session keeps a copy named `<name>.before-edit-<time>`.
- Changes made to the file by other programs are loaded on the next action and are never overwritten.
- Only data can change: no new tables or columns.
- JSON keeps value types, long numbers, indentation and keys outside the edited tables. The last row of a JSON table cannot be deleted.
- Excel edits are patched into the sheet, keeping styles and other formulas. Cached formula results stay old until Excel recalculates on next open. Rows cannot be deleted from workbooks with formulas, merged cells, tables, links, comments, drawings or named ranges.
- Number columns in these files are typed from their values, so `10.50` shows as `10.5`. Text with leading zeros stays text.
- Server backups need the vendor client tools (pg_dump and pg_restore, or mysqldump and mysql). Beehive does not ship them.
- MySQL shares the MariaDB implementation but has not been tested against a MySQL server.
- MySQL and MariaDB commit each schema statement on its own, so a failed multi-statement change is not rolled back.
- Table export reads page by page, not from one snapshot; rows changed during an export may be missed or repeated.
- JSON imports are limited to 100 MB and Excel imports to 50 MB; CSV is streamed.
- A table needs a primary key to be editable.
- PostgreSQL runs a multi-statement script as one implicit transaction unless it contains its own BEGIN/COMMIT.
- PostgreSQL "require" SSL encrypts without verifying the certificate; use "verify-full" on untrusted networks.
- Explorer does not yet list functions, procedures, triggers or check constraints.
- SQL errors are reported after execution; the editor does not lint.
