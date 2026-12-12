# Build

CI: `.github/workflows/build-windows.yml` (workflow **Beehive Database Management**) checks versions, audits
dependencies, type checks, tests against SQLite and PostgreSQL, builds, smoke-tests the packaged backend and
uploads the portable zip with its checksum.

Local: see README. `pnpm desktop:build` copies the running Node binary in as the sidecar, so users need no Node.
The single authoritative version is in the root `package.json`.
