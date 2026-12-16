# Build and release

CI: `.github/workflows/build.yml` (workflow **Beehive Database Management**) checks versions, audits
dependencies, type checks, tests against SQLite, PostgreSQL and SQL Server Express, builds the application,
packages the portable zip, builds the installer, installs and uninstalls it once, and writes `version.json`
and `SHA256SUMS.txt`. If installing SQL Server fails, its test is skipped and the build continues.

## Releasing
1. Raise the version in every place `node scripts/check-version.mjs` checks.
2. Add a `## <version>` section at the top of `CHANGELOG.md`. It becomes the release notes.
3. Push to `main`. A release is created only if every step passed and that version is not released yet.

Installed copies read `version.json` from the newest release to learn about updates.

Local: see README. `pnpm desktop:build` copies the running Node binary in as the sidecar, so users need no Node.
`scripts/package-portable.ps1` then `scripts/build-installer.ps1` produce the downloads.

## Installer
`apps/installer` is a small Tauri application with the portable build embedded in it. It installs to
`%LOCALAPPDATA%\Programs\Beehive`, copies only the chosen providers, and adds shortcuts and an "Installed apps"
entry. Uninstalling removes only the files it wrote. `--silent [--dir=PATH]` and `--uninstall --silent` run
without a window.
