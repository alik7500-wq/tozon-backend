# Stage 36 — preserved cost allocations and material-cost history

Only isolated test `yaolkwbnhnacxxjpgiyu` was modified. Data came from the Stage 31 consistent snapshot of source `yeslzrrcwgcqfxhgbrqk` at 2026-11-26 18:52:38 UTC. No production changes or fresh source snapshot were made.

Batch `9c8ab48f-612d-414f-ac98-70d147435f0d` committed at **2026-11-29 10:24:11 UTC** (15:24:11 Asia/Karachi).

| Imported table | Rows |
|---|---:|
| cost_building_bases | 2 |
| cost_expense_allocations | 465 |
| cost_material_usages | 8 |
| cost_material_payment_links | 2 |
| cost_audit | 473 |
| cost_material_audit | 14 |
| **Total** | **964** |

All 141 DIRECT and 324 SHARED expense allocations, including **789 shares**, retain their historical weights and order. Shares were not recalculated using current areas. Original areas, versions, reasons, statuses, dates, authors, quantities, rates, material usage/payment amounts and immutable before/after JSON were preserved. Real monetary payloads remained PostgreSQL JSONB/numeric data and were not parsed into JavaScript numbers.

## Identity handling and source issue

Declared FK links and FK-backed primary keys (`building_id`, `expense_id`) use the prior catalog/cash/stock identity map. Building IDs inside live allocation `shares` are also remapped. Polymorphic audit IDs are resolved explicitly: BASIS to buildings, ALLOCATION to expenses, USAGE to material usages and PAYMENT to material payment links. Original IDs are retained in `source_entity_id`; nested audit snapshots remain original-source evidence.

One ALLOCATION audit row references a source RKO absent from the snapshot's current expense table. Its original reference and snapshot were retained, while its live `entity_id` is NULL. No expense or allocation was fabricated and no deletion reason was inferred. This is an unresolved source-history reference, separate from the active cash leg without a transfer master identified in Stage 34. All other live audit links resolve.

## Safeguards

Migration `20261129102401_company_project_legacy_cost_import.sql` adds source-batch markers and immutable-history guards to all six cost tables. Imported inserts require the existing owner-only verifier from Stage 34: PostgreSQL owner, a matching transaction-local batch and a registered batch from the known source. Service-role imports cannot forge the marker. Updates cannot attach, remove or change it; imported rows cannot be changed or deleted. Native rows keep their ordinary behavior.

Native `cost_audit.entity_id` remains logically non-null through a CHECK; NULL is allowed only with verified source provenance and an explicit original entity ID. Native rows cannot supply `source_entity_id`. Source material audit IDs all resolve, so their live-ID NOT NULL rule remains unchanged. Identity-backed audit IDs are imported with `OVERRIDING SYSTEM VALUE`, with monotonically advanced sequences afterward.

Direct history insertion does not call allocation/material-save RPCs or generate new audit events. All 487 audit records are copied source history. No trigger was disabled, no source weights were normalized and no new expense/payment/stock movement was posted.

## Verification

- Four focused PGlite tests passed: FK-backed primary keys and exact shares/snapshot preservation, source-only missing-entity provenance and native audit numbering; service-role forgery rejection while native writes remain possible; read-only source history and marker immutability; production-destination rejection.
- A typed local rehearsal loaded all 964 real rows using current target cost types, identity columns, checks, unique/FK constraints and the import guards. Prior user/building identities were parent anchors. The 1,316 protected cash/stock records were cloned for exact hash checks; this was not a full application clone.
- Hosted import was atomic, checking required prior mappings, all projected inserted values/counts, and the complete protected cash/stock hash set before and after insertion.
- Hosted post-check: **zero payload-hash mismatches**, all **789 building references** resolve, and all non-null cost/material audit links resolve. Exactly one source audit reference remains explicitly unresolved.
- Exact gross weighted expense totals by original building/currency/status match the source. Material-use quantities and amounts by building/kind/currency/status, plus linked payment/cash-USD amounts by status, match exactly. These checks preserve native-currency source values; they are **not** certification of the final operational USD cost report, its integer-cent rounding, or exclusion logic.
- All **1,316 pre-existing cash and construction rows** retain their hashes. Global construction settings, the PKO counter and background counts remain unchanged. No SMS, tasks or notifications were generated.
- All 10 imported users remain inactive with disabled workspace registrations. No permissions, project bindings or production activation were applied. All triggers remain enabled.
- The four cost-import tests and four stock-import tests passed together. Security advisors returned informational RLS-without-policy findings only; no warning/error-level security findings.

Generic scripts, migration and non-personal verification summaries are versioned. Real SQL payloads, snapshots, detailed financial totals and source issue identifiers stay outside the repository. No application deployment was required for this database-only phase.

## Remaining work

The import ledger now covers 5,956 of the 6,519 core snapshot rows. The remaining 563 rows without ledger entries include deal/lead histories, resettlement, media/tour metadata, historical tasks and access/configuration data. This count is not a launch-readiness percentage: construction settings were already archived privately, roles/grants require comparison rather than blind copying, and tasks must not activate historical reminders. External media file bytes and credentials were not part of this core snapshot.

The legacy finance/cost report contains source-specific IDs and AB/VG scope rules, so remapped identities and project dates must be integrated through the registry before operational reporting is enabled. Do not merge AB/VG balances, infer directors, activate source employees or certify balances from this copying exercise. Both unresolved source references require reconciliation. A final delta from the live CRM after 2026-11-26 is required before working cutover; later production edits in other tasks are not represented in this snapshot.
