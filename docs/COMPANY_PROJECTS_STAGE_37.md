# Stage 37 — CRM history preserved in isolated test

Only isolated test `yaolkwbnhnacxxjpgiyu` was modified. This phase still uses the Stage 31 source snapshot from `yeslzrrcwgcqfxhgbrqk` at **2026-11-26 18:52:38 UTC**. Production and employee access were not changed.

Batch `59e0d7f8-53fc-40c6-b534-630f07f89c35` committed at **2026-12-05 16:45:37 UTC** (21:45:37 Asia/Karachi).

| Imported source table | Rows |
|---|---:|
| deal_audit_logs | 297 |
| deal_source_history | 92 |
| lead_assignment_history | 2 |
| lead_interested_units | 1 |
| lead_notes | 3 |
| lead_status_history | 2 |
| unit_status_history | 14 |
| **Total** | **411** |

Original event dates, authors, actions, status/source transitions, reasons, notes, interest priority and next-contact dates were preserved. Top-level FK links use the established source-to-test identity map. Nested `changes_json` remains immutable source evidence, including original nested source identities and numeric values. No historical event was replayed against a current lead, deal, unit or user. Inserting assignment history did not assign anyone, and inserting status history did not change current statuses. The interest row was imported without activating a reminder.

## Recovery and data handling

Earlier temporary files had been pruned by workspace maintenance. Code was re-cloned from the existing feature branch. The original saved `TOZON_CRM_staging_2026-11-26.zip` was recovered and verified against its retained SHA-256:

`aea0aef5e4401b30a04a161bdf421d454e02116c1ba88ed0a587a29975b17363`

The archive's 63 source tables passed their original MD5 checks and row counts. All 6,519 staged rows were rehydrated from the archived JSONL into PostgreSQL JSONB without parsing monetary payloads into JavaScript numbers. `company-project-staging-restore.mjs` performs this offline restoration and refuses an existing staging directory. It does not regenerate IDs or overwrite the archive. Current hosted ledger entries (5,956 before this phase) were checked rather than reconstructing previously committed batches.

## Import controls

Migration `20261205164522_company_project_legacy_crm_history_import.sql` adds a source-batch marker and immutable-history guard to the seven history tables. Verified imported INSERTs require PostgreSQL owner context, a matching transaction-local batch and a registered source batch through the existing Stage 34 invoker verifier. Service-role callers cannot forge source provenance. UPDATE cannot add/remove/change a marker, and imported rows cannot be changed or deleted. Ordinary native history writes retain their behavior.

All target types, type modifiers, defaults, identity columns, checks, unique/FK constraints and indexes were inspected. There were no existing INSERT triggers on these seven target tables. No trigger was disabled and no application status, assignment, notification or posting function was called. Identity-backed and serial IDs were preserved using `OVERRIDING SYSTEM VALUE`, then their sequences were advanced monotonically for future native records.

## Verification

- Four focused PGlite tests passed: time/author/snapshot preservation without deal replay or native-history changes, native audit numbering and imported immutability; atomic rejection after protected data drift; forged service-role import rejection while ordinary native audit writes still succeed; production-destination and unsafe-identifier rejection.
- A typed local rehearsal loaded all 411 real source history rows with the target history schemas and every target FK/check/unique constraint. It verified 110 required prior parent mappings. Parent tables were typed identity anchors; this was not a complete application clone. Hosted protection uses full real-table fingerprints, not those anchor fixtures.
- Before/after hosted fingerprints match for **42 existing tables / 6,063 rows**, including the previously imported business data, current deal/lead/unit/user records, roles, document/global settings, workspace registrations, memberships/access and project bindings.
- All 411 hosted payload hashes match their prepared projections. All non-null FK references resolve; missing foreign links=0. No business field or nested audit JSON drift was found in preparation.
- Existing native history had zero rows and remains unchanged. The PKO counter remains 1. SMS events=0, SMS messages=0, tasks=0 and notifications=1 remain unchanged; no historical task or message was generated.
- All 10 imported users remain inactive with disabled workspace registrations. No permissions or project access were enabled. All triggers remain enabled.
- Security advisors returned informational RLS-without-policy findings only; no warning/error-level security findings.

Only generic code, migration and non-personal verification summaries are committed. Real history payload SQL and baseline/verification snapshots stay outside the repository. No application deployment was required for this database-only phase.

## Remaining work

The ledger now covers **6,367 of 6,519 core snapshot rows**. The remaining 152 rows without ledger entries include resettlement, catalog/media/tour metadata, historical tasks and configuration/access data; some configuration has already been archived privately. This is not a launch-readiness percentage. Do not blindly copy role grants or activate historical tasks.

Next: resettlement and catalog/media dependencies, then configuration/access reconciliation and operational report integration. External file bytes were not in the core snapshot and have not been copied. The previously recorded unresolved cash-transfer master and cost-audit RKO reference remain unchanged. A fresh consistent delta after 2026-11-26 is required before working cutover, especially for resettlement changes performed later in other tasks. No production activation, director inference, employee activation or balance certification was performed.
