# Database providers

A provider exports `provider: Provider` (see packages/database-core). To add one: create `providers/<id>/src/index.ts`,
add the id to `ProviderId` and to `KNOWN` in `registry.ts`, list it in `scripts/build-backend.mjs`, update the
connection dialog for its options, and add it to `tests/backend.test.mjs`.

## Current limitations
- A table needs a primary key to be editable.
- PostgreSQL runs a multi-statement script as one implicit transaction unless it contains its own BEGIN/COMMIT.
- PostgreSQL "require" SSL encrypts without verifying the certificate; use "verify-full" on untrusted networks.
- Explorer does not yet list functions, procedures, triggers or check constraints.
- SQL errors are reported after execution; the editor does not lint.
