import { evaluateBusinessDeduplication } from './crmReuse.adapters.js';
import { maskEmail, maskFullName, maskPhone } from './leadAds.config.js';

const DUSHANBE_OFFSET_MS = 5 * 60 * 60 * 1000; // Asia/Dushanbe is strictly UTC+5 (no DST)

/**
 * Default TEST working schedule (NOT a hardcoded company policy — configurable per project).
 * weekendDays uses JS UTC day-of-week: 0=Sunday, 6=Saturday.
 */
export const DEFAULT_TEST_SLA_SCHEDULE = Object.freeze({
  workStartHour: 9,
  workEndHour: 18,
  weekendDays: Object.freeze([0]), // Sunday off by default in test calendar; configurable per project
});

/**
 * Calculates SLA first-contact due timestamp respecting configurable per-project
 * working hours and weekend calendar in Asia/Dushanbe (UTC+5).
 */
export function calculateAsiaDushanbeSlaDueAt(
  receivedAtIso = new Date().toISOString(),
  slaMinutes = 15,
  schedule = DEFAULT_TEST_SLA_SCHEDULE,
) {
  const baseMs = Number.isFinite(Date.parse(receivedAtIso)) ? Date.parse(receivedAtIso) : Date.now();
  const boundedMinutes = Math.max(1, Math.min(1440, Number(slaMinutes || 15)));
  const startHour = Math.max(0, Math.min(22, Number(schedule?.workStartHour ?? DEFAULT_TEST_SLA_SCHEDULE.workStartHour)));
  const endHour = Math.max(startHour + 1, Math.min(24, Number(schedule?.workEndHour ?? DEFAULT_TEST_SLA_SCHEDULE.workEndHour)));
  const weekendSet = new Set(
    Array.isArray(schedule?.weekendDays)
      ? schedule.weekendDays.map(Number).filter(d => d >= 0 && d <= 6)
      : DEFAULT_TEST_SLA_SCHEDULE.weekendDays,
  );
  // Safety guard: never infinite-loop if caller passes all 7 days as weekend
  if (weekendSet.size >= 7) weekendSet.clear();

  const advanceToWorkingDayStart = (localMs) => {
    let cursor = localMs;
    for (let i = 0; i < 14; i += 1) {
      const d = new Date(cursor);
      if (!weekendSet.has(d.getUTCDay())) return cursor;
      cursor = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, startHour, 0, 0, 0);
    }
    return cursor;
  };

  let cursorLocalMs = baseMs + DUSHANBE_OFFSET_MS;
  const initDate = new Date(cursorLocalMs);
  const initDayStart = Date.UTC(initDate.getUTCFullYear(), initDate.getUTCMonth(), initDate.getUTCDate(), startHour, 0, 0, 0);
  const initDayEnd = Date.UTC(initDate.getUTCFullYear(), initDate.getUTCMonth(), initDate.getUTCDate(), endHour, 0, 0, 0);

  if (weekendSet.has(initDate.getUTCDay())) {
    cursorLocalMs = advanceToWorkingDayStart(
      Date.UTC(initDate.getUTCFullYear(), initDate.getUTCMonth(), initDate.getUTCDate() + 1, startHour, 0, 0, 0),
    );
  } else if (cursorLocalMs < initDayStart) {
    cursorLocalMs = initDayStart;
  } else if (cursorLocalMs >= initDayEnd) {
    cursorLocalMs = advanceToWorkingDayStart(
      Date.UTC(initDate.getUTCFullYear(), initDate.getUTCMonth(), initDate.getUTCDate() + 1, startHour, 0, 0, 0),
    );
  }

  let remainingMs = boundedMinutes * 60 * 1000;
  while (remainingMs > 0) {
    cursorLocalMs = advanceToWorkingDayStart(cursorLocalMs);
    const d = new Date(cursorLocalMs);
    const dayEndMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), endHour, 0, 0, 0);
    const availableTodayMs = Math.max(0, dayEndMs - cursorLocalMs);
    if (remainingMs <= availableTodayMs) {
      cursorLocalMs += remainingMs;
      remainingMs = 0;
    } else {
      remainingMs -= availableTodayMs;
      cursorLocalMs = advanceToWorkingDayStart(
        Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1, startHour, 0, 0, 0),
      );
    }
  }

  return new Date(cursorLocalMs - DUSHANBE_OFFSET_MS).toISOString();
}

/**
 * Isolated Sandbox CRM Intake Service (M04.4A §4–§7).
 * - Writes ONLY to Marketing Sandbox tables (mkt_sandbox_contacts/managers/leads).
 * - NEVER touches Production TOZON CRM or POPUTKI.ONLINE.
 * - Reuses evaluateBusinessDeduplication() for Level-2 business deduplication.
 * - Atomic Round-Robin assignment (project-scoped, active managers only, Asia/Dushanbe SLA).
 * - Concurrency-safe against parallel workers via DB partial unique indexes.
 */
export class SandboxCrmIntakeService {
  constructor({ pgClient, projectSchedules = {} }) {
    if (!pgClient || typeof pgClient.query !== 'function') {
      throw new Error('SandboxCrmIntakeService requires a valid PostgreSQL/PGlite client');
    }
    this._pg = pgClient;
    this._projectSchedules = new Map(
      Object.entries(projectSchedules || {}).map(([pid, sched]) => [Number(pid), sched]),
    );
    this.mode = 'SANDBOX_CRM_INTAKE_M04_4A';
  }

  setProjectSlaSchedule(projectId, schedule) {
    this._projectSchedules.set(Number(projectId), schedule);
  }

  getProjectSlaSchedule(projectId) {
    return this._projectSchedules.get(Number(projectId)) || DEFAULT_TEST_SLA_SCHEDULE;
  }

  async addManager({ projectId, managerCode, displayName, isActive = true }) {
    const res = await this._pg.query(
      `INSERT INTO public.mkt_sandbox_managers (project_id, manager_code, display_name, is_active)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (project_id, manager_code)
       DO UPDATE SET display_name = EXCLUDED.display_name, is_active = EXCLUDED.is_active, updated_at = NOW()
       RETURNING *`,
      [Number(projectId), String(managerCode).trim(), String(displayName).trim(), Boolean(isActive)],
    );
    return res.rows[0] || null;
  }

  async _assignRoundRobinManager(projectId) {
    const res = await this._pg.query(
      `WITH candidate AS (
         SELECT id
         FROM public.mkt_sandbox_managers
         WHERE project_id = $1
           AND is_active = TRUE
         ORDER BY last_assigned_at ASC NULLS FIRST, id ASC
         FOR UPDATE SKIP LOCKED
         LIMIT 1
       )
       UPDATE public.mkt_sandbox_managers m
       SET last_assigned_at = NOW(),
           assigned_count = m.assigned_count + 1,
           updated_at = NOW()
       FROM candidate
       WHERE m.id = candidate.id
       RETURNING m.id, m.manager_code, m.display_name`,
      [Number(projectId)],
    );
    return res.rows[0] || null;
  }

  async _resolveOrCreateContact({ phoneE164, fullName, email, preferredLanguage }) {
    const existing = await this._pg.query(
      `SELECT id, phone_e164, full_name, is_archived
       FROM public.mkt_sandbox_contacts
       WHERE phone_e164 = $1 AND is_archived = FALSE`,
      [phoneE164],
    );
    if (existing.rows.length > 0) {
      return existing.rows;
    }

    const inserted = await this._pg.query(
      `INSERT INTO public.mkt_sandbox_contacts (phone_e164, full_name, email, preferred_language)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (phone_e164) WHERE is_archived = FALSE DO NOTHING
       RETURNING id, phone_e164, full_name, is_archived`,
      [phoneE164, fullName || null, email || null, preferredLanguage || null],
    );
    if (inserted.rows.length > 0) {
      return inserted.rows;
    }

    // Concurrent worker won the insert race — re-select the canonical active contact
    const afterRace = await this._pg.query(
      `SELECT id, phone_e164, full_name, is_archived
       FROM public.mkt_sandbox_contacts
       WHERE phone_e164 = $1 AND is_archived = FALSE`,
      [phoneE164],
    );
    return afterRace.rows;
  }

  /**
   * Implements LeadQueueWorkerService's crmIntakeAdapter.dryRunOrIntake() contract.
   */
  async dryRunOrIntake({
    projectId,
    externalLeadId,
    sourceCode = 'FACEBOOK_LEAD_ADS',
    normalizedLead = null,
    attribution = {},
    slaFirstContactMinutes = 15,
    receivedAt = new Date().toISOString(),
  }) {
    const pid = Number(projectId);
    const extId = String(externalLeadId);

    // 1. Idempotency guard: if this exact externalLeadId was already processed into a sandbox lead, return it untouched
    const alreadyProcessed = await this._pg.query(
      `SELECT id, contact_id, assigned_manager_id, intake_status, touchpoint_count
       FROM public.mkt_sandbox_leads
       WHERE project_id = $1
         AND (first_external_lead_id = $2 OR last_external_lead_id = $2)
       LIMIT 1`,
      [pid, extId],
    );
    if (alreadyProcessed.rows.length > 0) {
      const row = alreadyProcessed.rows[0];
      return {
        action: 'IDEMPOTENT_EXISTING_LEAD',
        crmLeadId: Number(row.id),
        contactId: row.contact_id ? Number(row.contact_id) : null,
        assignedManagerId: row.assigned_manager_id ? Number(row.assigned_manager_id) : null,
        intakeStatus: row.intake_status,
        dryRun: false,
      };
    }

    const slaDueAt = calculateAsiaDushanbeSlaDueAt(
      receivedAt,
      slaFirstContactMinutes,
      this.getProjectSlaSchedule(pid),
    );
    const intent = normalizedLead?.intent || {};
    const contactInput = normalizedLead?.contact || {};
    const phoneE164 = contactInput.phoneE164 || null;

    // 2. Incomplete / ambiguous phone -> NEEDS_REVIEW (never creates broken contact)
    if (!phoneE164 || normalizedLead?.status === 'NEEDS_REVIEW' && !phoneE164) {
      const reviewReason = normalizedLead?.reviewReasons?.[0] || 'MISSING_OR_INVALID_PHONE';
      const manager = await this._assignRoundRobinManager(pid);
      const inserted = await this._pg.query(
        `INSERT INTO public.mkt_sandbox_leads (
           project_id, contact_id, assigned_manager_id, source_code, stage, intake_status, review_reason,
           first_external_lead_id, last_external_lead_id,
           first_page_id, first_form_id, first_campaign_id, first_adset_id, first_ad_id,
           last_page_id, last_form_id, last_campaign_id, last_adset_id, last_ad_id,
           interested_rooms, budget_text, payment_method, down_payment_text, payment_term_text,
           extra_answers_json, received_at, assigned_at, sla_first_contact_minutes, sla_due_at
         )
         VALUES ($1, NULL, $2, $3, 'NEW', 'NEEDS_REVIEW', $4,
                 $5, $5, $6, $7, $8, $9, $10, $6, $7, $8, $9, $10,
                 $11, $12, $13, $14, $15, $16::jsonb, $17, $18, $19, $20)
         ON CONFLICT (project_id, first_external_lead_id) DO NOTHING
         RETURNING *`,
        [
          pid,
          manager ? Number(manager.id) : null,
          sourceCode,
          reviewReason,
          extId,
          attribution.pageId || null,
          attribution.formId || null,
          attribution.campaignId || null,
          attribution.adsetId || null,
          attribution.adId || null,
          intent.rooms || null,
          intent.budget || null,
          intent.paymentMethod || null,
          intent.downPayment || null,
          intent.paymentTerm || null,
          JSON.stringify(intent.extraAnswers || {}),
          receivedAt,
          manager ? new Date().toISOString() : null,
          slaFirstContactMinutes,
          slaDueAt,
        ],
      );
      const row = inserted.rows[0];
      return {
        action: 'NEEDS_REVIEW',
        crmLeadId: row ? Number(row.id) : null,
        contactId: null,
        assignedManagerId: row?.assigned_manager_id ? Number(row.assigned_manager_id) : null,
        intakeStatus: 'NEEDS_REVIEW',
        reviewReason,
        dryRun: false,
      };
    }

    // 3. Evaluate Level-2 business deduplication via existing crmReuse.adapters contract
    const existingContacts = await this._pg.query(
      `SELECT id, is_archived AS archived
       FROM public.mkt_sandbox_contacts
       WHERE phone_e164 = $1 AND is_archived = FALSE`,
      [phoneE164],
    );

    let existingActiveLeads = [];
    if (existingContacts.rows.length === 1) {
      const activeLeadsRes = await this._pg.query(
        `SELECT id, project_id, stage, assigned_manager_id
         FROM public.mkt_sandbox_leads
         WHERE contact_id = $1 AND stage NOT IN ('SIGNED', 'LOST')`,
        [Number(existingContacts.rows[0].id)],
      );
      existingActiveLeads = activeLeadsRes.rows;
    }

    const decision = evaluateBusinessDeduplication({
      projectId: pid,
      normalizedPhone: phoneE164,
      existingContactsByPhone: existingContacts.rows,
      existingActiveLeadsForProject: existingActiveLeads,
    });

    if (decision.action === 'HOLD_AMBIGUOUS_CONTACT') {
      const inserted = await this._pg.query(
        `INSERT INTO public.mkt_sandbox_leads (
           project_id, contact_id, assigned_manager_id, source_code, stage, intake_status, review_reason,
           first_external_lead_id, last_external_lead_id,
           first_page_id, first_form_id, first_campaign_id, first_adset_id, first_ad_id,
           last_page_id, last_form_id, last_campaign_id, last_adset_id, last_ad_id,
           extra_answers_json, received_at, sla_first_contact_minutes, sla_due_at
         )
         VALUES ($1, NULL, NULL, $2, 'NEW', 'HOLD_AMBIGUOUS_CONTACT', $3,
                 $4, $4, $5, $6, $7, $8, $9, $5, $6, $7, $8, $9,
                 $10::jsonb, $11, $12, $13)
         ON CONFLICT (project_id, first_external_lead_id) DO NOTHING
         RETURNING *`,
        [
          pid,
          sourceCode,
          decision.reason,
          extId,
          attribution.pageId || null,
          attribution.formId || null,
          attribution.campaignId || null,
          attribution.adsetId || null,
          attribution.adId || null,
          JSON.stringify(intent.extraAnswers || {}),
          receivedAt,
          slaFirstContactMinutes,
          slaDueAt,
        ],
      );
      return {
        action: 'HOLD_AMBIGUOUS_CONTACT',
        crmLeadId: inserted.rows[0] ? Number(inserted.rows[0].id) : null,
        contactId: null,
        assignedManagerId: null,
        intakeStatus: 'HOLD_AMBIGUOUS_CONTACT',
        dryRun: false,
      };
    }

    if (decision.action === 'APPEND_REPEAT_TOUCHPOINT') {
      // Preserve existing assigned_manager_id & first_* attribution; update last_* & touchpoint_count
      const updated = await this._pg.query(
        `UPDATE public.mkt_sandbox_leads
         SET last_external_lead_id = $2,
             last_page_id = COALESCE($3, last_page_id),
             last_form_id = COALESCE($4, last_form_id),
             last_campaign_id = COALESCE($5, last_campaign_id),
             last_adset_id = COALESCE($6, last_adset_id),
             last_ad_id = COALESCE($7, last_ad_id),
             touchpoint_count = touchpoint_count + 1,
             updated_at = NOW()
         WHERE id = $1
         RETURNING id, contact_id, assigned_manager_id, intake_status, touchpoint_count`,
        [
          Number(decision.existingLeadId),
          extId,
          attribution.pageId || null,
          attribution.formId || null,
          attribution.campaignId || null,
          attribution.adsetId || null,
          attribution.adId || null,
        ],
      );
      const row = updated.rows[0];
      return {
        action: 'APPEND_REPEAT_TOUCHPOINT',
        crmLeadId: Number(row.id),
        contactId: Number(row.contact_id),
        assignedManagerId: row.assigned_manager_id ? Number(row.assigned_manager_id) : null,
        intakeStatus: row.intake_status,
        touchpointCount: Number(row.touchpoint_count),
        dryRun: false,
      };
    }

    // 4. Create or resolve canonical contact, assign active project manager via Round-Robin, insert lead
    let contactId = decision.contactId ? Number(decision.contactId) : null;
    if (!contactId) {
      const contacts = await this._resolveOrCreateContact({
        phoneE164,
        fullName: contactInput.fullName,
        email: contactInput.email,
        preferredLanguage: contactInput.preferredLanguage,
      });
      contactId = Number(contacts[0].id);
    }

    const manager = await this._assignRoundRobinManager(pid);
    const hasMissingName = normalizedLead?.reviewReasons?.includes('MISSING_CLIENT_NAME');
    const intakeStatus = hasMissingName
      ? 'NEEDS_REVIEW'
      : (manager ? 'ASSIGNED' : 'UNASSIGNED_NO_MANAGER');
    const reviewReason = hasMissingName ? 'MISSING_CLIENT_NAME' : null;

    const insertedLead = await this._pg.query(
      `INSERT INTO public.mkt_sandbox_leads (
         project_id, contact_id, assigned_manager_id, source_code, stage, intake_status, review_reason,
         first_external_lead_id, last_external_lead_id,
         first_page_id, first_form_id, first_campaign_id, first_adset_id, first_ad_id,
         last_page_id, last_form_id, last_campaign_id, last_adset_id, last_ad_id,
         interested_rooms, budget_text, payment_method, down_payment_text, payment_term_text,
         extra_answers_json, received_at, assigned_at, sla_first_contact_minutes, sla_due_at
       )
       VALUES ($1, $2, $3, $4, 'NEW', $5, $6,
               $7, $7, $8, $9, $10, $11, $12, $8, $9, $10, $11, $12,
               $13, $14, $15, $16, $17, $18::jsonb, $19, $20, $21, $22)
       ON CONFLICT (project_id, contact_id) WHERE contact_id IS NOT NULL AND stage NOT IN ('SIGNED', 'LOST')
       DO NOTHING
       RETURNING *`,
      [
        pid,
        contactId,
        manager ? Number(manager.id) : null,
        sourceCode,
        intakeStatus,
        reviewReason,
        extId,
        attribution.pageId || null,
        attribution.formId || null,
        attribution.campaignId || null,
        attribution.adsetId || null,
        attribution.adId || null,
        intent.rooms || null,
        intent.budget || null,
        intent.paymentMethod || null,
        intent.downPayment || null,
        intent.paymentTerm || null,
        JSON.stringify(intent.extraAnswers || {}),
        receivedAt,
        manager ? new Date().toISOString() : null,
        slaFirstContactMinutes,
        slaDueAt,
      ],
    );

    if (insertedLead.rows.length > 0) {
      const row = insertedLead.rows[0];
      return {
        action: decision.action,
        crmLeadId: Number(row.id),
        contactId,
        assignedManagerId: row.assigned_manager_id ? Number(row.assigned_manager_id) : null,
        intakeStatus: row.intake_status,
        slaDueAt: row.sla_due_at,
        dryRun: false,
      };
    }

    // Concurrent worker won the active lead insert race for (project_id, contact_id) -> append repeat touchpoint
    const raceWinner = await this._pg.query(
      `UPDATE public.mkt_sandbox_leads
       SET last_external_lead_id = $3,
           last_page_id = COALESCE($4, last_page_id),
           last_form_id = COALESCE($5, last_form_id),
           last_campaign_id = COALESCE($6, last_campaign_id),
           last_adset_id = COALESCE($7, last_adset_id),
           last_ad_id = COALESCE($8, last_ad_id),
           touchpoint_count = touchpoint_count + 1,
           updated_at = NOW()
       WHERE project_id = $1 AND contact_id = $2 AND stage NOT IN ('SIGNED', 'LOST')
       RETURNING id, contact_id, assigned_manager_id, intake_status, touchpoint_count`,
      [
        pid,
        contactId,
        extId,
        attribution.pageId || null,
        attribution.formId || null,
        attribution.campaignId || null,
        attribution.adsetId || null,
        attribution.adId || null,
      ],
    );
    const winner = raceWinner.rows[0];
    return {
      action: 'APPEND_REPEAT_TOUCHPOINT',
      crmLeadId: Number(winner.id),
      contactId: Number(winner.contact_id),
      assignedManagerId: winner.assigned_manager_id ? Number(winner.assigned_manager_id) : null,
      intakeStatus: winner.intake_status,
      touchpointCount: Number(winner.touchpoint_count),
      dryRun: false,
    };
  }

  async listSandboxLeads({ projectIds = null, limit = 50 } = {}) {
    const conditions = [];
    const params = [];
    if (Array.isArray(projectIds)) {
      if (projectIds.length === 0) return [];
      params.push(projectIds.map(Number));
      conditions.push(`l.project_id = ANY($${params.length}::bigint[])`);
    }
    params.push(Math.max(1, Math.min(200, Number(limit || 50))));
    const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const res = await this._pg.query(
      `SELECT l.id, l.project_id, l.contact_id, l.assigned_manager_id, l.source_code,
              l.stage, l.intake_status, l.review_reason,
              l.first_external_lead_id, l.last_external_lead_id,
              l.first_campaign_id, l.first_adset_id, l.first_ad_id, l.first_form_id, l.first_page_id,
              l.last_campaign_id, l.last_adset_id, l.last_ad_id, l.last_form_id, l.last_page_id,
              l.touchpoint_count, l.interested_rooms, l.budget_text, l.payment_method,
              l.down_payment_text, l.payment_term_text, l.received_at, l.assigned_at,
              l.sla_first_contact_minutes, l.sla_due_at,
              c.full_name AS raw_full_name, c.phone_e164 AS raw_phone, c.email AS raw_email,
              m.manager_code, m.display_name AS manager_name
       FROM public.mkt_sandbox_leads l
       LEFT JOIN public.mkt_sandbox_contacts c ON c.id = l.contact_id
       LEFT JOIN public.mkt_sandbox_managers m ON m.id = l.assigned_manager_id
       ${where}
       ORDER BY l.received_at DESC
       LIMIT $${params.length}`,
      params,
    );
    // Return masked PII by default in technical Sandbox Lead list DTOs
    return (res.rows || []).map(({ raw_full_name, raw_phone, raw_email, ...rest }) => ({
      ...rest,
      masked_contact_preview: [
        raw_full_name ? maskFullName(raw_full_name) : null,
        raw_phone ? maskPhone(raw_phone) : null,
        raw_email ? maskEmail(raw_email) : null,
      ].filter(Boolean).join(' · ') || null,
    }));
  }
}
