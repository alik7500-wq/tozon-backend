# M04.4B — Manager Assignment & Per-Project SLA Report (VERIFIED)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Implementation:** `src/modules/marketing/leadAds/sandboxCrmIntake.service.js` (`SandboxCrmIntakeService`, `calculateAsiaDushanbeSlaDueAt`)

---

## 1. Exact Mathematical Reconciliation of Cloud `4–3–3` Distribution

During the controlled Cloud E2E run (`12` enqueued events):

| Batch | Events | Project | Intake Action | New Lead Created? | Round-Robin Turn? | Assigned Manager |
|---|---|---|---|---|---|---|
| `rr_1` .. `rr_9` | 9 independent leads | 101 | `CREATE_CONTACT_AND_LEAD` | **9 leads** | Yes (turns 1–9) | `SYNTH_P1_M1` (3), `SYNTH_P1_M2` (3), `SYNTH_P1_M3` (3) |
| `repeat_1` | 1 repeat inquiry (same phone as `rr_1`) | 101 | `APPEND_REPEAT_TOUCHPOINT` | **No (0)** | **No** (original manager preserved) | Preserved `SYNTH_P1_M1` |
| `cross_102` | 1 cross-project inquiry (same phone as `rr_1`) | 102 | `CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT` | **1 lead** | Yes (Project 102 pool) | Project 102 active manager |
| `bad_phone` | 1 invalid-phone lead (`123`) | 101 | `NEEDS_REVIEW` | **1 lead** | Yes (turn **10** in Project 101) | **`SYNTH_P1_M1`** (+1) |

### Totals Verified Against Cloud SQL
- **Total leads created:** `9 + 0 + 1 + 1 = 11` (`sandbox_leads_created = 11`) — **EXACT MATCH**.
- **Total touchpoints:** `12` (`touchpoints_recorded = 12`, including repeat inquiry) — **EXACT MATCH**.
- **Project 101 assignments (`10` leads total):**
  - `SYNTH_P1_M1`: **4** (`3` from `rr_1,4,7` + `1` from 10th lead `bad_phone` `NEEDS_REVIEW`)
  - `SYNTH_P1_M2`: **3** (`rr_2,5,8`)
  - `SYNTH_P1_M3`: **3** (`rr_3,6,9`)
  - `SYNTH_P1_OFF` (inactive): **0**
- **Conclusion:** Round-Robin behaved with 100% mathematical accuracy. Repeat inquiry (`APPEND_REPEAT_TOUCHPOINT`) was **NOT** counted as a new assignment and preserved the original manager (`SYNTH_P1_M1`), `first_campaign_id`, and `last_campaign_id`. **No change to the Round-Robin algorithm is needed.**

---

## 2. Configurable Per-Project Working Schedule & SLA (`Asia/Dushanbe`, UTC+5)

- Working hours (`workStartHour`, `workEndHour`), weekend days (`weekendDays`), and `slaFirstContactMinutes` are configurable per project (`setProjectSlaSchedule`, `mkt_lead_channel_bindings.sla_first_contact_minutes`).
- Default `09:00–18:00` (Sunday off) remains `DEFAULT_TEST_SLA_SCHEDULE` until the owner approves actual company working hours per project.
- Verified across all 4 calendar boundaries: working hours, after work end, before work start, and configured weekend days.

---

## 3. Status

- **`CLOUD_MANAGER_ASSIGNMENT_VERIFIED`**
