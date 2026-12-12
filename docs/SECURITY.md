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
