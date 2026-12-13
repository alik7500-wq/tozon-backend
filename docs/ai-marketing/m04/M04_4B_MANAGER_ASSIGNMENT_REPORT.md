# M04.4B — Manager Assignment & Per-Project SLA Report

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Implementation:** `src/modules/marketing/leadAds/sandboxCrmIntake.service.js` (`SandboxCrmIntakeService`, `calculateAsiaDushanbeSlaDueAt`)

---

## 1. Round-Robin Distribution Results

- **Algorithm:** Atomic PostgreSQL `SELECT ... FROM public.mkt_sandbox_managers WHERE project_id = $1 AND is_active = TRUE ORDER BY last_assigned_at ASC NULLS FIRST, id ASC FOR UPDATE SKIP LOCKED LIMIT 1` updating `last_assigned_at = NOW()` and `assigned_count = assigned_count + 1`.
- **9-Lead Fairness Test (Project 101 — 3 active + 1 inactive manager):**
  - `P1_M1` (active): **3 leads**
  - `P1_M2` (active): **3 leads**
  - `P1_M3` (active): **3 leads**
  - `P1_OFF` (inactive): **0 leads**
- **Repeat Touchpoint Retention:** When an existing active lead receives a repeat inquiry in the same project (`APPEND_REPEAT_TOUCHPOINT`), `assigned_manager_id` is strictly preserved (never reassigned away from the owning manager).
- **Zero-Manager Fallback:** When a project has 0 active managers (Project 103), the lead is safely stored with `assigned_manager_id = NULL` and `intake_status = 'UNASSIGNED_NO_MANAGER'` (zero lead loss).

---

## 2. Configurable Per-Project Working Schedule & SLA (`Asia/Dushanbe`, UTC+5)

- Working hours (`workStartHour`, `workEndHour`), weekend days (`weekendDays`), and `slaFirstContactMinutes` are configurable **per project** via `setProjectSlaSchedule(projectId, schedule)` and `mkt_lead_channel_bindings.sla_first_contact_minutes`.
- Default `09:00–18:00` (Sunday off) is explicitly marked as `DEFAULT_TEST_SLA_SCHEDULE` (a test default, NOT a hardcoded company policy).
- Verified across all 4 calendar boundaries: inside working hours, after work end, before work start, and configured weekend days (single-day and two-day weekends).
