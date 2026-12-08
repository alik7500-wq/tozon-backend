# R09.10 native Render gateway

Application base: `470e1bddf74fd213b74b25f96b1bb311afeeb61b` (no application source changes).
Pinned rollback: `53bd062274e239f7a9495da41a79a4f54458c033`.

- Build: `npm ci && bash ops/r09/build-native-gateway.sh`.
- Start: `node ops/r09/render-gateway.mjs`.
- Render readiness path: `/__gateway_health` (gateway only; never a substitute for application smoke).
- Public nginx listens on Render's existing `PORT`; application is preloaded to bind only `127.0.0.1:4101`.
- `CUTOVER_MAINTENANCE=true` creates `/tmp/tozon-r09-gateway/maintenance` on startup. Remove that file only after migrations, project access and smoke pass. Save `CUTOVER_MAINTENANCE=false` for future deploys before reopening.
- `GATEWAY_ROLLBACK_MODE=true` runs the pinned rollback artifact, includes the reviewed nginx rollback rules, and keeps the application behind the same loopback-only gateway. Never restore anonymous grants.
- `DISABLE_FINANCE_BOT=true` masks the bot token only in the child process; the stored Render secret is preserved.
- Keep Instagram Send, OAuth, ingest, live inbox, Call AI analysis/worker, outbox, pool, buyer notifications and autonomous automation disabled during release.

The installer downloads nginx from signed configured Debian repositories without root or a service-plan change. It stores the package SHA256 in `.render-gateway/nginx-package-sha256.txt`. Runtime binary must also pass `nginx -t` on the actual Render build.

Validated locally: real nginx candidate/maintenance/rollback smoke including loopback binding; targeted server access, rollback guard and Instagram gate tests (13/13). Production deploy state and migration results must be recorded separately.

Backup: `SKIPPED_BY_OWNER`, explicitly authorized for R09.10. No database backup is created by these scripts.
