# Security

- Credentials: Windows Credential Manager, never in the app database. Non-Windows builds cannot save passwords.
- Query history is stored unencrypted in the user's app data folder. `PASSWORD '...'` literals are masked,
  but other secrets written into SQL are not. Set history retention to 0 to keep only favorites.
- IPC is stdio only; the webview has a restrictive CSP and only the dialog-open permission.
- Component hashes detect corruption. They are not a defence against someone who can write to the install
  folder; that needs signed manifests and code signing (not yet done).

## Accepted advisory
`GHSA-hrxw-jjj6-2g2j` (DOMPurify, copied inside Monaco Editor) is ignored in the dependency audit. It needs the
`SAFE_FOR_TEMPLATES` option, which Monaco does not enable, and no Monaco release ships the fixed version yet.
Recheck on every Monaco upgrade.

## Import and export
- Files are chosen in the system dialog. The backend only writes files whose extension matches the format.
- Connection passwords are held in the backend's memory while connected, so a transfer can open its own session.
- CSV values are written unchanged. A spreadsheet may treat text starting with `=`, `+`, `-` or `@` as a formula;
  prefer the Excel format, which stores text as text, for data you do not trust.

## Backup and restore
- Dump tools are run only from PATH or the vendor install folders, never from a path the interface supplies.
- Passwords are passed in the environment, not on the command line.
- MySQL restores run with `--binary-mode`, which turns off client commands such as `\!`.
- Restore a backup only if you trust it: its SQL runs with your database permissions.
