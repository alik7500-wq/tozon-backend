# R09.10 production cutover — reopened

Status: DEPLOYED_PUBLIC_HTTP_VERIFIED. Maintenance disabled by owner; final authenticated browser smoke remains NOT_RUN.

## Authorization and versions
Owner authorized production cutover and explicitly skipped backup: SKIPPED_BY_OWNER. No backup was created.
Backend business candidate: 470e1bddf74fd213b74b25f96b1bb311afeeb61b.
Backend deployed gateway revision: a4a681af6bcaeb2529fa753d517316a6a6ed2868.
Render deploy dep-dcc6gefavr4c7388nk80: LIVE, finished 2026-12-08T20:28:34.266156Z.
Frontend production: 51794c0706db0bf8d5c32f04e82cf90ec6960183, Vercel dpl_FntbKc5J9bTL9agmXNhQvVascfKf.
Backend deployment branch codex/r09-10-production-cutover, auto deploy OFF. Main branches unchanged.
Rollback backend: 53bd062274e239f7a9495da41a79a4f54458c033; must remain behind nginx with no direct public backend route.

## Production changes and evidence
Applied R11-A, R10, R11-C, migrations 060–082 (23/23), then additional owned-sequence privilege closure preserving service_role. Production PostgREST schema cache reloaded.
Target tables and target-owned sequences closed to PUBLIC/anon/authenticated; service_role preserved. Ten checked CRM RPC signatures deny anon/authenticated EXECUTE and permit service_role.
Real anon HTTP probes for users/leads/deals/payments/projects/units/user_project_access returned 401, code 42501.
Server service_role access verified, public and secret keys distinct.
Before/after counts: leads 103, deals 112, payments 566. Final direct SQL recheck unchanged.
No real external sends or synthetic business records created.

## Approved project access
Owner specified global access only Admin, Sherali, and sales head (ROP).
Users 1, 2, 5 have all_projects_access=true. All seven remaining users have false and no approved explicit project grants.
Final SQL: global_users=3, unexpected_global_users=0, explicit_project_grants=0.
No project assignments were inferred. Restricted employees require explicit administrator approval.

## Read-only runtime smoke
On initial gateway revision 88b4b44, after production SQL changes: Admin auth/me, projects, leads, board, stats, performance, deals, finance income/cashflow/plan-fact returned 200. ROP and Sherali lead lists returned 200; restricted employee and restricted test ADMIN returned total 0.
These checks are not a final public smoke on a4a681a. Final clean build is LIVE; owner subsequently disabled Render platform Maintenance Mode. See final public verification below.
Outbox, lead pool, automation, Call AI, Instagram send/inbox/sync/OAuth/webhook, buyer notifications and finance bot disabled. CUTOVER_MAINTENANCE=false saved before final clean deploy; platform maintenance subsequently disabled by owner.
Security advisors: no ERROR; INFO server-only RLS tables and two mutable-search-path warnings observed, not silently remediated.

## Operational correction
An additional gateway smoke test used the live temporary directory. Platform maintenance stayed enabled, protecting external users. Fixed test isolation with GATEWAY_STATE_DIR (35d8b74), then fixed generated rollback build-cache recreation (a4a681a) and completed clean redeploy. Business app source unchanged.

## Final public verification after owner reopened service
Render get_service confirms maintenanceMode.enabled=false.
External HTTP checks on 2026-12-08T20:37Z:
- https://tozon-crm.vercel.app/ — 200 HTML.
- https://tozon-backend.onrender.com/api/health — 200, status ok, exact runtime SHA a4a681af6bcaeb2529fa753d517316a6a6ed2868.
- /__gateway_health — 200.
- /api/leads?limit=1 and /api/projects without credentials — 401, expected authentication denial.
Health confirms finance bot not configured/running, buyer portal and notifications disabled, round robin disabled.
Browser navigation still fails Chat API HTTP 401 even after retry; this is a browser-control failure, not the application's 401. Final authenticated production UI smoke on the clean deployment is NOT_RUN. Earlier in-process authorized read checks are recorded separately above; do not represent them as final browser acceptance.
No further production data changes or worker enablement in this verification.
